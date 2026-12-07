import Sortable from '../vendor/sortable.esm.js';
import { track, newId } from './metrics.js';
import { PRESETS, FILTER_KINDS, gradeImage, addGrain, createMontage, exportVideo, extensionFor, insetRect, drawCover } from './engine.js';

const $ = id => document.getElementById(id);
const SIZES = [
  { key: '6:5', W: 864, H: 720, note: 'reference' },
  { key: '4:5', W: 1080, H: 1350, note: 'portrait post' },
  { key: '1:1', W: 1080, H: 1080, note: 'square' },
  { key: '9:16', W: 1080, H: 1920, note: 'story' },
];
const MAX_SOURCE = 3200;   // longest side kept per photo (the background is magnified ~13x)
const PREVIEW_SIDE = 1800; // longest side of graded preview copies
const STAGE_BG = '#1E241B';

const state = {
  photos: new Map(),
  manual: [],          // play order the user arranged
  shuffled: null,      // random order while the toggle is on
  sel: null,
  step: 0, maxStep: 0,
  size: SIZES[0],
  // kind: 'none' | a key of FILTER_KINDS; each kind remembers its own look.
  filter: { kind: 'none', preset: { film: 'gold200', bw: 'bw' }, strength: 1, grain: 1.2 },
  split: 0.5,
  perImage: 1, R: 13.5, loop: true, ease: 2, snapFps: 8, fps: 30,
};
const order = () => state.shuffled || state.manual;
const photoAt = i => state.photos.get(order()[i]);
let uid = 0;

// ---------------------------------------------------------------- helpers
const naturalKey = s => s.toLowerCase().split(/(\d+)/).map(t => (/^\d+$/.test(t) ? t.padStart(12, '0') : t)).join('');
const tick = () => new Promise(r => setTimeout(r, 0));
function busy(text) {
  $('busy').hidden = !text;
  if (text) $('busyText').textContent = text;
}
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
const errorToast = msg => toast(msg, 7000);
function shuffle(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  if (b.length > 2 && b.every((v, i) => v === a[i])) return shuffle(a);
  return b;
}
function prevIndex(i) {
  const N = order().length;
  if (i > 0) return i - 1;
  return state.loop && N > 1 ? N - 1 : -1;
}
const clampAnchor = v => { const m = 1 / (2 * state.R); return Math.min(1 - m, Math.max(m, v)); };

// ---------------------------------------------------------------- loading
async function loadPhoto(file) {
  let bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = MAX_SOURCE / Math.max(bmp.width, bmp.height);
  if (k < 1) {
    const small = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * k),
      resizeHeight: Math.round(bmp.height * k), resizeQuality: 'high' });
    bmp.close(); bmp = small;
  }
  const tk = 360 / Math.max(bmp.width, bmp.height);
  const thumb = document.createElement('canvas');
  thumb.width = Math.max(1, Math.round(bmp.width * tk)); thumb.height = Math.max(1, Math.round(bmp.height * tk));
  const tctx = thumb.getContext('2d');
  tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(bmp, 0, 0, thumb.width, thumb.height);
  return { id: ++uid, name: file.name, bmp, thumb, thumbUrl: thumb.toDataURL('image/jpeg', 0.85), anchor: { x: 0.5, y: 0.5 } };
}

async function addFiles(list) {
  const files = [...list].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif|heic|tiff?)$/i.test(f.name))
    .sort((a, b) => naturalKey(a.name).localeCompare(naturalKey(b.name)));
  if (!files.length) return toast('No images found in that selection.');
  let failed = 0;
  for (let i = 0; i < files.length; i++) {
    busy(`Loading photo ${i + 1} of ${files.length}…`);
    try {
      const p = await loadPhoto(files[i]);
      state.photos.set(p.id, p);
      state.manual.push(p.id);
      if (state.shuffled) state.shuffled.splice(Math.floor(Math.random() * (state.shuffled.length + 1)), 0, p.id);
    } catch (e) { failed++; }
  }
  busy(false);
  if (failed) errorToast(`${failed} file${failed > 1 ? 's' : ''} couldn't be read by this browser and ${failed > 1 ? 'were' : 'was'} skipped. HEIC photos may need converting to JPG first.`);
  if (!state.photos.size) return;
  if (!state.sel || !state.photos.has(state.sel)) state.sel = order()[0];
  if ($('editor').hidden) {
    $('landing').hidden = true; $('editor').hidden = false;
    goStep(0);
  } else {
    refreshAll();
  }
  layoutStage();
}

function removePhoto(id) {
  const p = state.photos.get(id);
  if (!p) return;
  const i = order().indexOf(id);
  state.photos.delete(id);
  state.manual = state.manual.filter(x => x !== id);
  if (state.shuffled) state.shuffled = state.shuffled.filter(x => x !== id);
  p.bmp.close?.();
  for (const k of [...cache.keys()]) if (k.startsWith(id + '|')) evict(k);
  if (!state.photos.size) return resetAll();
  if (state.sel === id) state.sel = order()[Math.min(i, order().length - 1)];
  invalidate();
  refreshAll();
}

function resetAll() {
  stopPlayer();
  for (const p of state.photos.values()) p.bmp.close?.();
  state.photos.clear(); state.manual = []; state.shuffled = null; state.sel = null;
  state.maxStep = 0; clearCache(); invalidate();
  $('randomToggle').checked = false;
  clearResult();
  $('editor').hidden = true; $('landing').hidden = false;
}

// ---------------------------------------------------------------- graded image cache
const cache = new Map();
/** Drop a graded copy and shrink its canvas so the pixel buffer is freed right away (iOS caps canvas memory). */
function evict(k) { const cv = cache.get(k); if (cv && 'width' in cv) cv.width = cv.height = 0; cache.delete(k); }
function clearCache() { for (const k of [...cache.keys()]) evict(k); }
const presetKey = () => state.filter.preset[state.filter.kind];
const filterActive = () => state.filter.kind !== 'none' && state.filter.strength > 0;
const filterLabel = () => `${FILTER_KINDS[state.filter.kind].label} · ${PRESETS[presetKey()].label}`;
const gradeKey = (p, q) => `${p.id}|${presetKey()}@${state.filter.strength}|${q}|${state.size.W}`;
function pruneCache() {
  const tag = `|${presetKey()}@${state.filter.strength}|`;
  for (const k of [...cache.keys()]) if (!k.includes(tag) || !k.endsWith('|' + state.size.W)) evict(k);
}
function graded(p, q) {
  if (!filterActive()) return p.bmp;
  const key = gradeKey(p, q);
  let cv = cache.get(key);
  if (!cv) {
    cv = gradeImage(p.bmp, { presetKey: presetKey(), strength: state.filter.strength,
      maxSide: q === 'export' ? MAX_SOURCE : PREVIEW_SIDE, frameWidth: state.size.W });
    cache.set(key, cv);
  }
  return cv;
}
async function gradeAll(q, onEach) {
  if (!filterActive()) return;
  const ids = order();
  for (let i = 0; i < ids.length; i++) {
    const p = state.photos.get(ids[i]);
    if (!cache.has(gradeKey(p, q))) { onEach?.(i, ids.length); await tick(); graded(p, q); }
  }
}

// ---------------------------------------------------------------- sequence
function sequence(images) {
  return { images, anchors: order().map(id => state.photos.get(id).anchor), R: state.R, ease: state.ease,
           loop: state.loop, snapFps: state.snapFps, perImage: state.perImage, fps: state.fps };
}

// ---------------------------------------------------------------- stage
const stage = $('stage'), canvas = $('stageCanvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
function layoutStage() {
  if ($('editor').hidden) return;
  const area = $('stageArea'), cs = getComputedStyle(area);
  const aw = area.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = area.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const a = state.size.W / state.size.H;
  let w = aw, h = aw / a;
  if (h > ah) { h = ah; w = ah * a; }
  w = Math.max(40, Math.floor(w)); h = Math.max(40, Math.floor(h));
  stage.style.width = w + 'px'; stage.style.height = h + 'px';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  ctx.imageSmoothingQuality = 'high';
  if (!player.running) drawStage();
}
new ResizeObserver(() => layoutStage()).observe($('stageArea'));

function clearCanvas() { ctx.fillStyle = STAGE_BG; ctx.fillRect(0, 0, canvas.width, canvas.height); }

function drawStage() {
  if (player.running || !state.sel) return;
  const p = state.photos.get(state.sel), W = canvas.width, H = canvas.height;
  clearCanvas();
  if (state.step === 3) { $('stageChip').hidden = true; ensureMontage(); paintStep(player.g); return; }
  drawCover(ctx, p.bmp, 0, 0, W, H, W, H);
  if (state.step === 2 && filterActive()) {
    const x0 = Math.round(state.split * W);
    ctx.save(); ctx.beginPath(); ctx.rect(x0, 0, W - x0, H); ctx.clip();
    drawCover(ctx, graded(p, 'preview'), 0, 0, W, H, W, H);
    ctx.restore();
    addGrain(ctx, W - x0, H, state.filter.grain, x0, 0);
  }
  updateChip();
}

function updateChip() {
  const ids = order(), i = ids.indexOf(state.sel), p = state.photos.get(state.sel), chip = $('stageChip');
  chip.hidden = false;
  if (state.step === 0) chip.textContent = `#${i + 1} · ${p.name}`;
  else if (state.step === 1) {
    const pi = prevIndex(i);
    chip.textContent = pi < 0 ? `#${i + 1} · first photo, nothing zooms into it while Loop is off`
                              : `#${i + 1} · tag where #${pi + 1} disappears`;
  } else if (state.step === 2) chip.textContent = `#${i + 1} · ${filterActive() ? filterLabel() : 'Original'}`;
  else chip.hidden = true;
}

// ---------------------------------------------------------------- player
const player = { running: false, montage: null, g: 0, t: 0, raf: 0, t0: 0, range: null, after: null };
function invalidate() { player.montage = null; player.g = 0; player.t = 0; updateSummary(); }
function ensureMontage() {
  if (!player.montage) player.montage = createMontage(sequence(order().map(id => graded(state.photos.get(id), 'preview'))));
  return player.montage;
}
function paintStep(g) {
  const m = player.montage || ensureMontage();
  clearCanvas();
  m.renderStep(ctx, g, canvas.width, canvas.height);
  if (filterActive()) addGrain(ctx, canvas.width, canvas.height, state.filter.grain);
  player.g = g;
}
function updatePlayerUI() {
  const m = player.montage;
  const d = m ? m.duration : 0;
  $('playerFill').style.width = d ? `${(player.t / d) * 100}%` : '0';
  $('playerTime').textContent = `${player.t.toFixed(1)} / ${d.toFixed(1)}s`;
  $('playBtn').classList.toggle('playing', player.running && !player.range);
  $('playBtn').setAttribute('aria-label', player.running ? 'Pause' : 'Play');
}
function runPlayer() {
  cancelAnimationFrame(player.raf);
  player.running = true;
  let last = -1;
  const loopFn = now => {
    const m = player.montage;
    let t = (now - player.t0) / 1000;
    if (player.range) {
      const [g0, g1] = player.range;
      const g = g0 + Math.floor(t * state.snapFps);
      if (g >= g1) { const done = player.after; stopPlayer(); done?.(); return; }
      if (g !== last) { m.renderStep(ctx, g % m.totalSteps, canvas.width, canvas.height); last = g; }
    } else {
      if (t >= m.duration) {
        if (state.loop) { player.t0 += m.duration * 1000; t -= m.duration; }
        else { player.t = m.duration; stopPlayer(); return; }
      }
      player.t = t;
      const g = m.stepAtTime(t);
      if (g !== last) { paintStep(g); last = g; }
      updatePlayerUI();
    }
    player.raf = requestAnimationFrame(loopFn);
  };
  player.raf = requestAnimationFrame(loopFn);
  updatePlayerUI();
}
function stopPlayer() {
  cancelAnimationFrame(player.raf);
  const wasRange = player.range;
  player.running = false; player.range = null; player.after = null;
  if (wasRange) { player.montage = null; }
  updatePlayerUI();
}
async function togglePlay() {
  if (player.running) { stopPlayer(); return; }
  if (filterActive()) {
    await gradeAll('preview', (i, n) => busy(`Developing film look ${i + 1} of ${n}…`));
    busy(false);
  }
  const m = ensureMontage();
  if (player.t >= m.duration - 1e-3) player.t = 0;
  player.t0 = performance.now() - player.t * 1000;
  runPlayer();
}
function seek(frac) {
  const m = ensureMontage();
  player.t = Math.max(0, Math.min(m.duration - 1e-3, frac * m.duration));
  player.t0 = performance.now() - player.t * 1000;
  if (!player.running) { paintStep(m.stepAtTime(player.t)); updatePlayerUI(); }
}

/** Step 2: play the 1-second zoom where the previous photo shrinks into this photo's tag. */
function playTransition() {
  const ids = order(), i = ids.indexOf(state.sel), pi = prevIndex(i);
  if (pi < 0) return toast('The first photo has no previous photo. Turn on Loop in step 4 to link it to the last one.');
  stopPlayer();
  player.montage = createMontage(sequence(ids.map(id => state.photos.get(id).bmp)));
  const spi = player.montage.spi;
  player.range = [pi * spi, pi * spi + spi];
  player.after = () => { $('tagLayer').hidden = state.step !== 1; drawStage(); };
  $('tagLayer').hidden = true;
  player.t0 = performance.now();
  runPlayer();
}

// ---------------------------------------------------------------- position tag
const tagLayer = $('tagLayer'), tagEl = $('tag');
function updateTag() {
  if (state.step !== 1 || !state.sel) return;
  const ids = order(), i = ids.indexOf(state.sel), p = state.photos.get(state.sel), pi = prevIndex(i);
  const r = insetRect(p.anchor, 1, 1, state.R);
  Object.assign(tagEl.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%',
    backgroundImage: pi >= 0 ? `url(${photoAt(pi).thumbUrl})` : 'none' });
  tagEl.classList.toggle('below', r.y < 0.16);
  tagEl.style.opacity = pi >= 0 ? '1' : '.45';
  $('tagLabel').textContent = pi >= 0 ? `#${pi + 1} lands here` : 'no previous photo';
  const ix = ids.indexOf(state.sel);
  $('selLabel').textContent = `Photo ${ix + 1} of ${ids.length}`;
  const pin = $('strip').querySelector(`.thumb[data-id="${state.sel}"] .pin`);
  if (pin) Object.assign(pin.style, { left: p.anchor.x * 100 + '%', top: p.anchor.y * 100 + '%' });
}
function setAnchor(p, x, y) {
  p.anchor = { x: clampAnchor(x), y: clampAnchor(y) };
  invalidate();
  updateTag();
}
let dragOffset = null;
tagLayer.addEventListener('pointerdown', e => {
  if (player.running) return;
  const p = state.photos.get(state.sel), box = tagLayer.getBoundingClientRect();
  const fx = (e.clientX - box.left) / box.width, fy = (e.clientY - box.top) / box.height;
  dragOffset = e.target.closest('.tag') ? { x: p.anchor.x - fx, y: p.anchor.y - fy } : { x: 0, y: 0 };
  setAnchor(p, fx + dragOffset.x, fy + dragOffset.y);
  tagLayer.setPointerCapture(e.pointerId);
  tagLayer.classList.add('dragging');
});
tagLayer.addEventListener('pointermove', e => {
  if (!dragOffset) return;
  const box = tagLayer.getBoundingClientRect();
  setAnchor(state.photos.get(state.sel), (e.clientX - box.left) / box.width + dragOffset.x,
            (e.clientY - box.top) / box.height + dragOffset.y);
});
const endDrag = () => { dragOffset = null; tagLayer.classList.remove('dragging'); };
tagLayer.addEventListener('pointerup', endDrag);
tagLayer.addEventListener('pointercancel', endDrag);
tagLayer.addEventListener('keydown', e => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d) return;
  e.preventDefault(); e.stopPropagation();
  const p = state.photos.get(state.sel), s = e.shiftKey ? 0.05 : 0.01;
  setAnchor(p, p.anchor.x + d[0] * s, p.anchor.y + d[1] * s);
});
tagLayer.tabIndex = 0;
tagLayer.setAttribute('aria-label', 'Position tag. Arrow keys move it.');

// ---------------------------------------------------------------- split compare
const splitLayer = $('splitLayer');
let splitting = false;
function setSplit(e) {
  const box = splitLayer.getBoundingClientRect();
  state.split = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  $('splitLine').style.left = state.split * 100 + '%';
  drawStage();
}
splitLayer.addEventListener('pointerdown', e => { splitting = true; splitLayer.setPointerCapture(e.pointerId); setSplit(e); });
splitLayer.addEventListener('pointermove', e => splitting && setSplit(e));
splitLayer.addEventListener('pointerup', () => (splitting = false));
splitLayer.addEventListener('pointercancel', () => (splitting = false));

// ---------------------------------------------------------------- filmstrip
const strip = $('strip');
const sortable = new Sortable(strip, {
  animation: 160, draggable: '.thumb', filter: '.del', preventOnFilter: false,
  forceFallback: true, fallbackTolerance: 4, ghostClass: 'ghost', chosenClass: 'chosen',
  delay: 220, delayOnTouchOnly: true, touchStartThreshold: 6, // touch: press-and-hold to drag, swipe to scroll
  onEnd() {
    const ids = [...strip.querySelectorAll('.thumb')].map(el => +el.dataset.id);
    if (ids.join() === state.manual.join()) return;
    state.manual = ids;
    invalidate();
    renderStrip(); updateTag(); drawStage();
  },
});

function renderStrip() {
  const ids = order(), a = `${state.size.W} / ${state.size.H}`;
  strip.replaceChildren(...ids.map((id, i) => {
    const p = state.photos.get(id);
    const el = document.createElement('div');
    el.className = 'thumb' + (id === state.sel ? ' selected' : '');
    el.dataset.id = id; el.tabIndex = 0; el.setAttribute('role', 'button');
    el.setAttribute('aria-label', `Photo ${i + 1}: ${p.name}`);
    el.style.backgroundImage = `url(${p.thumbUrl})`; el.style.aspectRatio = a;
    el.innerHTML = `<span class="num">${i + 1}</span><button class="del" type="button" aria-label="Remove ${p.name}">✕</button>`;
    if (state.step === 1) {
      const pin = document.createElement('span');
      pin.className = 'pin';
      Object.assign(pin.style, { left: p.anchor.x * 100 + '%', top: p.anchor.y * 100 + '%' });
      el.append(pin);
    }
    return el;
  }), Object.assign(document.createElement('button'), { className: 'add-tile', type: 'button', textContent: '+',
    title: 'Add photos', onclick: () => $('fileInput').click() }));
  strip.classList.toggle('locked', !!state.shuffled);
  sortable.option('disabled', !!state.shuffled);
  $('stripHint').textContent = state.shuffled ? 'random order · turn off Random order to drag' : 'drag to rearrange';
  $('countLabel').textContent = `${ids.length} photo${ids.length === 1 ? '' : 's'}`;
}
strip.addEventListener('click', e => {
  const del = e.target.closest('.del');
  const th = e.target.closest('.thumb');
  if (del && th) { e.stopPropagation(); removePhoto(+th.dataset.id); return; }
  if (th) select(+th.dataset.id);
});
strip.addEventListener('keydown', e => {
  const th = e.target.closest('.thumb');
  if (th && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(+th.dataset.id); }
  if (th && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); removePhoto(+th.dataset.id); }
});

function select(id) {
  if (!state.photos.has(id)) return;
  if (player.range) stopPlayer();
  state.sel = id;
  for (const el of strip.querySelectorAll('.thumb')) el.classList.toggle('selected', +el.dataset.id === id);
  strip.querySelector(`.thumb[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  if (state.step === 1) tagLayer.hidden = false;
  updateTag();
  if (state.step === 2) updateFilterCards();
  if (state.step !== 3) drawStage();
}
function selectOffset(d) {
  const ids = order(), i = ids.indexOf(state.sel);
  select(ids[(i + d + ids.length) % ids.length]);
}

// ---------------------------------------------------------------- steps
const steps = [...document.querySelectorAll('.step')];
function goStep(s) {
  stopPlayer();
  state.step = s; state.maxStep = Math.max(state.maxStep, s);
  steps.forEach((el, i) => {
    el.classList.toggle('active', i === s);
    el.classList.toggle('done', i !== s && i <= state.maxStep);
    el.querySelector('.step-head').setAttribute('aria-expanded', String(i === s));
  });
  tagLayer.hidden = s !== 1;
  splitLayer.hidden = !(s === 2 && filterActive());
  $('player').hidden = s !== 3;
  $('splitLine').style.left = state.split * 100 + '%';
  renderStrip();
  if (s === 1) updateTag();
  if (s === 2) updateFilterCards();
  if (s === 3) { $('stageChip').hidden = true; updateSummary(); prepareVideoStep(); return; }
  drawStage();
}
async function prepareVideoStep() {
  if (filterActive()) {
    await gradeAll('preview', (i, n) => busy(`Developing film look ${i + 1} of ${n}…`));
    busy(false);
  }
  if (state.step !== 3) return;
  ensureMontage();
  paintStep(player.montage.stepAtTime(player.t));
  updatePlayerUI();
}
steps.forEach((el, i) => {
  el.querySelector('.step-head').addEventListener('click', () => state.step !== i && goStep(i));
  el.querySelector('.next')?.addEventListener('click', () => goStep(i + 1));
  el.querySelector('.back')?.addEventListener('click', () => goStep(i - 1));
});

function refreshAll() {
  renderStrip();
  if (state.step === 1) updateTag();
  if (state.step === 2) updateFilterCards();
  if (state.step === 3) { updateSummary(); prepareVideoStep(); } else drawStage();
}

// ---------------------------------------------------------------- step 1 controls
$('randomToggle').addEventListener('change', e => {
  state.shuffled = e.target.checked ? shuffle(state.manual) : null;
  $('reshuffleBtn').hidden = !e.target.checked;
  invalidate(); refreshAll();
});
$('reshuffleBtn').addEventListener('click', () => { state.shuffled = shuffle(state.shuffled || state.manual); invalidate(); refreshAll(); });

function renderSeg(el, items, current, onPick) {
  el.replaceChildren(...items.map(it => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('aria-pressed', String(it.value === current));
    b.innerHTML = it.note ? `${it.label}<small>${it.note}</small>` : it.label;
    b.onclick = () => onPick(it.value);
    return b;
  }));
}
function renderSizeSeg() {
  renderSeg($('sizeSeg'), SIZES.map(s => ({ value: s.key, label: s.key, note: s.note })), state.size.key, key => {
    state.size = SIZES.find(s => s.key === key);
    pruneCache(); invalidate(); renderSizeSeg(); renderStrip(); layoutStage(); updateSummary();
  });
}
renderSizeSeg();

// ---------------------------------------------------------------- step 2 controls
$('selPrev').onclick = () => selectOffset(-1);
$('selNext').onclick = () => selectOffset(1);
$('playTransBtn').onclick = playTransition;
$('centerTagBtn').onclick = () => setAnchor(state.photos.get(state.sel), 0.5, 0.5);
$('copyTagBtn').onclick = () => {
  const a = state.photos.get(state.sel).anchor;
  for (const p of state.photos.values()) p.anchor = { ...a };
  invalidate(); renderStrip(); updateTag(); toast('Every photo now uses this tag position.');
};
$('scatterBtn').onclick = () => {
  for (const p of state.photos.values()) p.anchor = { x: clampAnchor(0.18 + Math.random() * 0.64), y: clampAnchor(0.18 + Math.random() * 0.64) };
  invalidate(); renderStrip(); updateTag();
};

// ---------------------------------------------------------------- step 3 controls
const cards = [...document.querySelectorAll('.filter-card')];
function updateFilterCards() {
  const p = state.photos.get(state.sel);
  if (!p) return;
  const kind = state.filter.kind;
  cards.forEach(card => {
    const k = card.dataset.kind;
    card.setAttribute('aria-pressed', String(k === kind));
    const c = card.querySelector('canvas'), cx = c.getContext('2d');
    const src = k !== 'none' ? gradeImage(p.thumb, { presetKey: state.filter.preset[k],
      strength: (k === kind && state.filter.strength) || 1, maxSide: 360, frameWidth: state.size.W }) : p.thumb;
    cx.imageSmoothingQuality = 'high';
    drawCover(cx, src, 0, 0, c.width, c.height, c.width, c.height);
  });
  $('filterOpts').classList.toggle('off', kind === 'none');
  $('filterBlurb').textContent = kind === 'none'
    ? 'Pick a look: Film for warm colour, B/W for black and white. Drag the line on the photo to compare.'
    : FILTER_KINDS[kind].blurb + ' Drag the line on the photo to compare.';
  const looks = FILTER_KINDS[kind === 'none' ? 'film' : kind].presets;
  renderSeg($('presetSeg'), looks.map(k => ({ value: k, label: PRESETS[k].label })), presetKey(), key => {
    state.filter.preset[state.filter.kind] = key;
    setGrain(PRESETS[key].grain);
    filterChanged();
  });
  $('strengthOut').textContent = Math.round(state.filter.strength * 100) + '%';
  $('grainOut').textContent = state.filter.grain.toFixed(1);
}
function setGrain(v) { state.filter.grain = v; $('grain').value = v; }
cards.forEach(card => card.addEventListener('click', () => {
  const k = card.dataset.kind;
  if (k === state.filter.kind) return;
  state.filter.kind = k;
  // Only the filter changes: order, frame shape, timing and tags stay as they are.
  if (k !== 'none') setGrain(PRESETS[presetKey()].grain);
  filterChanged();
}));
let filterTimer;
function filterChanged(debounce = 0) {
  updateFilterCards();
  splitLayer.hidden = !(state.step === 2 && filterActive());
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => { pruneCache(); invalidate(); if (state.step === 2) drawStage(); }, debounce);
}
$('strength').addEventListener('input', e => { state.filter.strength = +e.target.value; filterChanged(140); });
$('grain').addEventListener('input', e => { state.filter.grain = +e.target.value; $('grainOut').textContent = state.filter.grain.toFixed(1); drawStage(); });

// ---------------------------------------------------------------- step 4 controls
function updateSummary() {
  const n = order().length, d = n * state.perImage;
  $('perOut').textContent = state.perImage.toFixed(2).replace(/0$/, '') + 's';
  $('zoomOut').textContent = state.R.toFixed(1) + '×';
  $('summary').textContent = `${n} photos · ${d.toFixed(1)} s · ${state.size.W}×${state.size.H} · ${state.fps} fps · ` +
    (filterActive() ? `${filterLabel().toLowerCase()} ${Math.round(state.filter.strength * 100)}%` : 'no filter');
}
function settingChanged() {
  stopPlayer(); invalidate();
  if (state.step === 3) { ensureMontage(); paintStep(0); updatePlayerUI(); }
}
$('perImage').addEventListener('input', e => { state.perImage = +e.target.value; settingChanged(); });
$('zoomRatio').addEventListener('input', e => {
  state.R = +e.target.value;
  for (const p of state.photos.values()) p.anchor = { x: clampAnchor(p.anchor.x), y: clampAnchor(p.anchor.y) };
  settingChanged();
});
$('loopToggle').addEventListener('change', e => { state.loop = e.target.checked; settingChanged(); });
$('playBtn').addEventListener('click', togglePlay);
document.querySelector('.player-track').addEventListener('click', e => {
  const r = e.currentTarget.getBoundingClientRect();
  seek((e.clientX - r.left) / r.width);
});

let exportAbort = null, resultUrl = null, resultFile = null;
// Usage counting: each finished video is its own result; only its first download counts.
let resultId = null, resultDownloadCounted = false;

// ---------------------------------------------------------------- saving on phones
// iOS: a download goes to the Files app; the only way into Photos is the share sheet's
// "Save Video". Android: a download lands in Downloads, which Gallery / Google Photos show.
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
               (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const canShareFile = file => { try { return !!navigator.canShare?.({ files: [file] }); } catch (_) { return false; } };
function setupSave(file) {
  const btn = $('saveBtn'), hint = $('saveHint'), link = $('downloadLink');
  const share = (IS_IOS || IS_ANDROID) && canShareFile(file);
  btn.hidden = !share;
  btn.textContent = IS_IOS ? 'Save to Photos' : 'Share or save…';
  // iOS: sharing is the route into Photos, so it leads. Android: Download leads (it reaches Gallery).
  const shareLeads = share && IS_IOS;
  btn.className = `btn btn-block ${shareLeads ? 'btn-pink' : 'btn-ghost'}`;
  link.classList.toggle('btn-ghost', shareLeads); link.classList.toggle('btn-green', !shareLeads);
  // Leading action first, under the video; append() moves the existing nodes.
  if (shareLeads) $('result').append(btn, link, hint); else $('result').append(link, btn, hint);
  $('result').append($('shareTool')); // keep the share-the-tool box last
  hint.hidden = !(IS_IOS || IS_ANDROID);
  hint.textContent = IS_IOS
    ? (share ? 'Tap Save to Photos, then choose “Save Video” in the share sheet. Download keeps it in the Files app instead.'
             : 'Download saves the video to the Files app. Open it there and tap Share → Save Video to add it to Photos.')
    : 'Download saves the video to your Downloads folder, where Gallery and Google Photos show it.' +
      (share ? ' Share or save… also lets you send it straight to an app.' : '');
}
$('saveBtn').addEventListener('click', async () => {
  if (!resultFile) return;
  try {
    // Called straight from the tap, so the share sheet keeps the user gesture it needs.
    const shown = navigator.share({ files: [resultFile] });
    track('share');                       // the system share sheet was invoked
    await shown;
  } catch (e) {
    if (e.name === 'AbortError') return; // user closed the share sheet
    console.warn('Share failed, falling back to download:', e);
    errorToast('Couldn’t open the share sheet here, so the video is downloading instead.');
    $('downloadLink').click();
  }
});

// ---------------------------------------------------------------- share the tool
// Always the canonical production homepage, never location.href (which could be a
// preview deployment, localhost, or carry a blob URL / query string).
const SITE_URL = 'https://photo-montage-video.pages.dev/';
function setCopyStatus(msg, ok) {
  const s = $('copyStatus');
  s.textContent = msg; s.classList.toggle('ok', !!ok);
}
function selectShareUrl() {
  const input = $('shareUrl');
  input.value = SITE_URL;
  input.focus(); input.select(); input.setSelectionRange(0, SITE_URL.length);
}
async function copySiteUrl() {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard API');
    await navigator.clipboard.writeText(SITE_URL);
    return true;
  } catch (_) {
    // Older Safari / non-secure contexts: copy from the selected field.
    try { selectShareUrl(); return document.execCommand('copy'); } catch (_) { return false; }
  }
}
$('copyLinkBtn').addEventListener('click', async () => {
  if (await copySiteUrl()) { setCopyStatus('Link copied!', true); track('copy'); return; }
  selectShareUrl();
  setCopyStatus(IS_IOS || IS_ANDROID ? 'Couldn’t copy automatically. Press and hold the link to copy it.'
                                     : 'Couldn’t copy automatically. The link is selected: press Ctrl+C (⌘C on Mac).');
});
$('shareUrl').addEventListener('focus', () => $('shareUrl').select());

function clearResult() {
  const v = $('resultVideo');
  v.pause(); v.removeAttribute('src'); v.load();
  if (resultUrl) { URL.revokeObjectURL(resultUrl); resultUrl = null; }
  resultFile = null; resultId = null; $('saveBtn').hidden = true; $('saveHint').hidden = true;
  $('downloadLink').removeAttribute('href');
  setCopyStatus('');
  $('result').hidden = true;
}
$('exportBtn').addEventListener('click', async () => {
  stopPlayer();
  const btn = $('exportBtn'), fill = $('progressFill'), text = $('progressText');
  btn.disabled = true; $('progress').hidden = false; clearResult();
  exportAbort = new AbortController();
  const ids = order(), useFilter = filterActive(), gradeShare = useFilter ? 0.25 : 0;
  try {
    const images = [];
    for (let i = 0; i < ids.length; i++) {
      const p = state.photos.get(ids[i]);
      if (useFilter) {
        text.textContent = `Developing photo ${i + 1} of ${ids.length}…`;
        fill.style.width = `${(i / ids.length) * gradeShare * 100}%`;
        await tick();
        if (exportAbort.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      }
      images.push(graded(p, 'export'));
    }
    const blob = await exportVideo(sequence(images), {
      W: state.size.W, H: state.size.H, grain: useFilter ? state.filter.grain : 0, signal: exportAbort.signal,
      onFallback: () => toast('The fast encoder failed, so the video is being recorded in real time instead.', 6000),
      onProgress: f => {
        fill.style.width = `${(gradeShare + f * (1 - gradeShare)) * 100}%`;
        text.textContent = `Encoding video… ${Math.round(f * 100)}%`;
      },
    });
    resultUrl = URL.createObjectURL(blob);
    const ext = extensionFor(blob.type);
    $('resultVideo').src = resultUrl;
    $('downloadLink').href = resultUrl;
    $('downloadLink').download = `zoom-montage.${ext}`;
    resultFile = new File([blob], `zoom-montage.${ext}`, { type: blob.type || `video/${ext}` });
    setupSave(resultFile);
    const size = blob.size >= 1048576 ? `${(blob.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(blob.size / 1024))} KB`;
    $('downloadLink').textContent = `Download ${ext.toUpperCase()} · ${size}`;
    $('result').hidden = false;
    $('resultVideo').play().catch(() => {});
    toast('Your video is ready.');
    resultId = newId(); resultDownloadCounted = false;
    track('generation', resultId);
  } catch (e) {
    if (e.name === 'AbortError') toast('Export cancelled.');
    else {
      console.error(e);
      const mem = /memory|allocat/i.test(e.message || '');
      errorToast(mem ? 'Export ran out of memory. Try fewer photos or the 6:5 frame shape.'
                     : 'Export failed: ' + (e.message || e));
    }
  } finally {
    for (const k of [...cache.keys()]) if (k.includes('|export|')) evict(k);
    btn.disabled = false; $('progress').hidden = true; fill.style.width = '0'; exportAbort = null;
  }
});
$('cancelBtn').addEventListener('click', () => exportAbort?.abort());
// First download of each result only; the id ties retries and repeat clicks to that result.
$('downloadLink').addEventListener('click', () => {
  if (!resultId || resultDownloadCounted) return;
  resultDownloadCounted = true;
  track('download', 'dl-' + resultId);
});

// ---------------------------------------------------------------- global wiring
$('pickBtn').onclick = () => $('fileInput').click();
$('addMoreBtn').onclick = () => $('fileInput').click();
$('fileInput').addEventListener('change', e => { const f = e.target.files; if (f?.length) addFiles(f); e.target.value = ''; });

let resetArmed = null;
$('resetBtn').addEventListener('click', e => {
  const b = e.currentTarget;
  if (resetArmed) { clearTimeout(resetArmed); resetArmed = null; b.textContent = 'Start over'; resetAll(); return; }
  b.textContent = 'Click again to clear';
  resetArmed = setTimeout(() => { resetArmed = null; b.textContent = 'Start over'; }, 3000);
});

let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('dropVeil').hidden = false; });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('dropVeil').hidden = true; } });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('dropVeil').hidden = true;
  addFiles(e.dataTransfer.files);
});

// How it works / FAQ while editing: open the guide in a sheet over the editor
// instead of leaving the page, so photos, order, tags and the look all stay put.
let guideReturnFocus = null;
function openGuide(hash) {
  guideReturnFocus = document.activeElement;
  const frame = $('guideFrame');
  frame.src = 'guide.html?embed' + (hash || '');
  $('guideSheet').hidden = false;
  document.body.classList.add('sheet-open');
  frame.addEventListener('load', () => frame.focus(), { once: true });
}
function closeGuide() {
  if ($('guideSheet').hidden) return;
  $('guideSheet').hidden = true;
  document.body.classList.remove('sheet-open');
  $('guideFrame').src = 'about:blank';
  guideReturnFocus?.focus?.();
}
document.addEventListener('click', e => {
  const link = e.target.closest('a[href^="guide.html"]');
  if (!link || $('editor').hidden || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  openGuide(new URL(link.href).hash);
});
window.addEventListener('message', e => {
  if (e.origin === location.origin && e.data?.type === 'zm-guide-close') closeGuide();
});

document.addEventListener('keydown', e => {
  if (!$('guideSheet').hidden) { if (e.key === 'Escape') closeGuide(); return; }
  if ($('editor').hidden ||e.target.closest('input, textarea, select, .tag-layer')) return;
  if (e.key === 'ArrowLeft') selectOffset(-1);
  else if (e.key === 'ArrowRight') selectOffset(1);
  else if (e.key === ' ' && state.step === 3 && !e.target.closest('button')) { e.preventDefault(); togglePlay(); }
});
