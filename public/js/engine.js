// Montage engine: a browser port of the zoom-photo-montage skill.
// Motion: stepped at 8 fps, ln(1/scale) = ln(R) * u^ease per photo, the next photo
// magnified R x behind the shrinking card, the previous photo nested as a 1/R inset.
// Generalisation: the inset sits at a per-photo anchor instead of the exact centre,
// and the zoom-out uses the fixed point that carries the card onto that anchor.

// ---------------------------------------------------------------- film grade
// (input value, offset) control points, green is the reference channel.
const GOLD200 = {
  r: [[0, 0], [24, 5.5], [48, 9], [72, 5], [96, 2.5], [120, 0],
      [144, -3.5], [168, -6], [192, -7], [216, -5], [240, -2], [255, 0]],
  g: [[0, 0], [255, 0]],
  b: [[0, 0], [24, -5.5], [48, -10], [72, -9.5], [96, -8], [120, -9],
      [144, -9.5], [168, -4.5], [192, -5], [216, -4], [240, -3.5], [255, -3]],
};
// Two colour layers stacked on top of the Gold 200 curves, in this order:
// 1. VIVID - an approximation of the iPhone "Vivid" filter. Apple doesn't publish its
//    settings; it reads as a moderate S-curve contrast boost plus richer colour, so it is
//    modelled as exactly that.
// 2. FINISH - the user's slider recipe, iPhone-Photos style (-100..100 each). "Vividness"
//    has no Photos slider of that name; it is read as the amount of the Vivid layer
//    (+10 = Vivid at 110%).
const VIVID = { contrast: 0.28, saturation: 0.10 };
const FINISH = {
  exposure: 10, vividness: 10, highlights: -20, shadows: 8, contrast: -15,
  brightness: 12, blacks: -6, saturation: 15, vibrance: -10, temperature: -20,
};

// ---------------------------------------------------------------- black and white
// Modelled on a neutral film-scan reference (BW_filter.jpg): R = G = B exactly, blacks
// lifted to a matte floor rather than crushed, highlights rolled off below 255, fine grain.
//   mix   - channel weights for the grey (a little extra red darkens skies and lifts skin)
//   curve - smooth monotone tone curve (input, output); the end points set the black floor
//           and white ceiling, and the slopes keep shadow and highlight detail
//   local - midtone local contrast, separating tones without clipping either end
const BW = { kind: 'bw', halation: 0 };
export const PRESETS = {
  'gold200-light':  { ...GOLD200, kind: 'film', scale: 0.65, grain: 0.6, halation: 0.6, label: 'Light' },
  'gold200':        { ...GOLD200, kind: 'film', scale: 1.0,  grain: 1.2, halation: 1.0, label: 'Gold 200' },
  'gold200-strong': { ...GOLD200, kind: 'film', scale: 2.0,  grain: 1.8, halation: 1.3, label: 'Strong' },
  'bw-soft':     { ...BW, label: 'Soft',     mix: [0.30, 0.59, 0.11], local: 0.18, grain: 1.0,
                   curve: [[0, 40], [64, 80], [128, 131], [192, 199], [255, 247]] },
  'bw':          { ...BW, label: 'Classic',  mix: [0.33, 0.56, 0.11], local: 0.28, grain: 0.9,
                   curve: [[0, 20], [64, 64], [128, 131], [192, 206], [255, 250]] },
  'bw-contrast': { ...BW, label: 'Contrast', mix: [0.40, 0.50, 0.10], local: 0.38, grain: 1.2,
                   curve: [[0, 8], [64, 50], [128, 128], [192, 213], [255, 252]] },
};
/** Filter families shown as cards; each lists its looks in order, the first is the default. */
export const FILTER_KINDS = {
  film: { label: 'Film', presets: ['gold200-light', 'gold200', 'gold200-strong'], default: 'gold200',
          blurb: 'Film look decoded from Kodak Gold 200 scans (warm shadows, cooler mids, a soft glow around highlights), with a Vivid colour boost and a bright, soft finish on top.' },
  bw:   { label: 'B/W', presets: ['bw-soft', 'bw', 'bw-contrast'], default: 'bw',
          blurb: 'Neutral black and white: tones separated in the midtones, matte blacks and soft highlights so detail survives at both ends.' },
};

function interp(x, pts) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}

function buildLUTs(preset, strength) {
  const k = strength * preset.scale;
  return ['r', 'g', 'b'].map(ch => {
    const lut = new Uint8ClampedArray(256);
    for (let x = 0; x < 256; x++) lut[x] = Math.round(x + k * interp(x, preset[ch]));
    return lut;
  });
}

/** Monotone cubic (Fritsch-Carlson) through the points, sampled to a 256-entry LUT. */
function smoothLUT(pts) {
  const n = pts.length, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  const lut = new Float32Array(256);
  for (let x = 0, k = 0; x < 256; x++) {
    while (k < n - 2 && x > xs[k + 1]) k++;
    const hk = xs[k + 1] - xs[k], t = (x - xs[k]) / hk, t2 = t * t, t3 = t2 * t;
    lut[x] = (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * hk * m[k]
           + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * hk * m[k + 1];
  }
  return lut;
}

/**
 * Black and white. strength 1 = the look as designed; below 1 it blends back toward the
 * colour photo, above 1 it pushes the curve and local contrast further.
 */
function gradeBW(d, w, h, preset, strength, frameWidth) {
  const [wr, wg, wb] = preset.mix, curve = smoothLUT(preset.curve);
  const n = w * h, y = new Float32Array(n);
  for (let i = 0, p = 0; p < n; i += 4, p++) y[p] = wr * d[i] + wg * d[i + 1] + wb * d[i + 2];
  // Local contrast: unsharp mask with a wide radius, weighted toward the midtones so the
  // brightest and darkest areas keep their detail instead of clipping.
  const amt = preset.local * strength;
  const base = amt > 0 ? blurFloat(y, w, h, Math.max(2, 24 * w / frameWidth)) : null;
  const mono = Math.min(1, strength);
  for (let i = 0, p = 0; p < n; i += 4, p++) {
    let v = y[p];
    if (base) { const t = v / 255, mid = 1 - (2 * t - 1) ** 2; v += amt * mid * (v - base[p]); }
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    const c = curve[v | 0] + (curve[Math.min(255, (v | 0) + 1)] - curve[v | 0]) * (v - (v | 0));
    const g = y[p] + strength * (c - y[p]);           // strength scales the tonal shaping
    d[i]     = d[i]     + mono * (g - d[i]);
    d[i + 1] = d[i + 1] + mono * (g - d[i + 1]);
    d[i + 2] = d[i + 2] + mono * (g - d[i + 2]);
  }
}

// Three box passes approximate a gaussian of the given sigma.
function blurFloat(src, w, h, sigma) {
  const r = Math.max(1, Math.round(sigma * 0.95));
  const a = Float32Array.from(src), tmp = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) { boxH(a, tmp, w, h, r); boxV(tmp, a, w, h, r); }
  return a;
}
function boxH(src, dst, w, h, r) {
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[o + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      dst[o + x] = acc / n;
      acc += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
}
function boxV(src, dst, w, h, r) {
  const n = 2 * r + 1;
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc / n;
      acc += src[Math.min(h - 1, y + r + 1) * w + x] - src[Math.max(0, y - r) * w + x];
    }
  }
}

// ---------------------------------------------------------------- vivid + finish layers
const smooth01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const sCurve = (L, k) => L + k * (L * L * (3 - 2 * L) - L);   // k > 0 adds contrast, k < 0 flattens; 0 and 1 stay put
const toLin = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSRGB = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** Tone curve (0..1 -> 0..1) of the Vivid layer, as a 1024-entry table. */
function vividTone(amount) {
  const t = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) t[i] = sCurve(i / 1023, VIVID.contrast * amount);
  return t;
}
/** Tone curve of the finish layer: exposure, brightness, highlights, shadows, contrast, blacks. */
function finishTone(f, k) {
  const t = new Float32Array(1024);
  const gain = 2 ** (f.exposure / 100 * k);                 // +100 = one stop
  const gamma = 1 / (1 + 0.4 * f.brightness / 100 * k);     // midtone lift, ends fixed
  for (let i = 0; i < 1024; i++) {
    let L = toSRGB(Math.min(1, toLin(i / 1023) * gain));
    L = L ** gamma;
    L += 0.25 * f.highlights / 100 * k * smooth01(0.5, 0.88, L) * (1 - smooth01(0.88, 1, L)); // pure white stays white
    L += 0.25 * f.shadows / 100 * k * (1 - smooth01(0.05, 0.55, L)) * smooth01(0, 0.08, L);
    L = sCurve(Math.min(1, Math.max(0, L)), 1.5 * f.contrast / 100 * k);
    L += 0.15 * f.blacks / 100 * k * (1 - smooth01(0, 0.25, L));
    t[i] = Math.min(1, Math.max(0, L));
  }
  return t;
}
/** Per-channel colour temperature as 256-entry tables (gains in linear light; negative = cooler). */
function temperatureLUTs(temp, k) {
  const c = 0.12 * temp / 100 * k, gains = [1 + c, 1, 1 - c];
  return gains.map(g => {
    const lut = new Uint8ClampedArray(256);
    for (let x = 0; x < 256; x++) lut[x] = Math.round(255 * toSRGB(Math.min(1, toLin(x / 255) * g)));
    return lut;
  });
}
/** Applies a tone table to each channel (like an RGB curve in Photos), then saturation /
 *  vibrance around the pixel's luma. One pixel as 0..1 floats, changed in place. */
function toneSat(px, table, sat, vib) {
  const at = v => table[Math.round(Math.min(1, Math.max(0, v)) * 1023)];
  const R = at(px[0]), G = at(px[1]), B = at(px[2]);
  const L = 0.299 * R + 0.587 * G + 0.114 * B;
  const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
  const chroma = mx > 1e-4 ? (mx - mn) / mx : 0;              // 0 grey .. 1 fully saturated
  const s = 1 + sat + vib * (1 - chroma);                     // vibrance acts most on muted colours
  px[0] = L + (R - L) * s; px[1] = L + (G - L) * s; px[2] = L + (B - L) * s;
}

/** Returns a canvas holding `source` downscaled to maxSide and graded (film: curves + Vivid + finish + halation; B/W: gradeBW). */
export function gradeImage(source, { presetKey, strength, maxSide, frameWidth }) {
  const k = Math.min(1, maxSide / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * k)), h = Math.max(1, Math.round(source.height * k));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  const preset = PRESETS[presetKey];
  if (!preset || strength <= 0) return cv;

  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  if (preset.kind === 'bw') {
    gradeBW(d, w, h, preset, strength, frameWidth);
    ctx.putImageData(img, 0, 0);
    return cv;
  }
  const [lr, lg, lb] = buildLUTs(preset, strength);
  const amt = preset.halation * strength;
  const core = amt > 0 ? new Float32Array(w * h) : null;
  // Layers on top of the film curves follow the strength slider, not the Light/Strong choice.
  const vAmt = strength * (1 + FINISH.vividness / 100);
  const vTone = vividTone(vAmt), vSat = VIVID.saturation * vAmt;
  const fTone = finishTone(FINISH, strength);
  // +100 saturation = +60 % colour, like the Photos slider's gentle range.
  const fSat = 0.6 * FINISH.saturation / 100 * strength, fVib = 0.6 * FINISH.vibrance / 100 * strength;
  const [tr, tg, tb] = temperatureLUTs(FINISH.temperature, strength);
  const px = [0, 0, 0], to8 = v => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const r = lr[d[i]], g = lg[d[i + 1]], b = lb[d[i + 2]];
    if (core) {   // glow source: the film-graded highlights
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      core[p] = Math.min(1, Math.max(0, (l - 240) / 15));
    }
    px[0] = r / 255; px[1] = g / 255; px[2] = b / 255;
    toneSat(px, vTone, vSat, 0);                  // 1. Vivid
    toneSat(px, fTone, fSat, fVib);               // 2. finish
    d[i] = tr[to8(px[0])]; d[i + 1] = tg[to8(px[1])]; d[i + 2] = tb[to8(px[2])];
  }
  if (core) {
    // Warm glow that spills outward from blown highlights, never onto the core.
    const sigma = Math.max(1, 5 * w / frameWidth);
    const blur = blurFloat(core, w, h, sigma);
    const kr = 118 * amt, kg = 43 * amt;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const spill = blur[p] - core[p];
      if (spill > 0.002) { d[i] += kr * spill; d[i + 1] += kg * spill; }
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

// ---------------------------------------------------------------- grain
let seed = 0x9e3779b9;
function rand() { // xorshift32 -> [0,1)
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
}
/** Monochrome gaussian-ish grain, one value shared across channels. */
export function addGrain(ctx, w, h, sigma, x = 0, y = 0) {
  if (sigma <= 0 || w < 1 || h < 1) return;
  const img = ctx.getImageData(x, y, w, h), d = img.data, s = 2 * sigma;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() + rand() + rand() - 1.5) * s;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(img, x, y);
}

// ---------------------------------------------------------------- motion
/** The inset rectangle (in the frame of the photo that contains it), in pixels. */
export function insetRect(anchor, W, H, R) {
  const w = W / R, h = H / R;
  const cx = Math.min(W - w / 2, Math.max(w / 2, anchor.x * W));
  const cy = Math.min(H - h / 2, Math.max(h / 2, anchor.y * H));
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** Draw `img` cover-cropped to the frame aspect into dest rect, clipped to the canvas. */
export function drawCover(ctx, img, dx, dy, dw, dh, W, H) {
  const iw = img.width, ih = img.height, a = W / H;
  let sw, sh;
  if (iw / ih < a) { sw = iw; sh = iw / a; } else { sh = ih; sw = ih * a; }
  const sx = (iw - sw) / 2, sy = (ih - sh) / 2;
  const x0 = Math.max(dx, 0), y0 = Math.max(dy, 0);
  const x1 = Math.min(dx + dw, W), y1 = Math.min(dy + dh, H);
  if (x1 <= x0 || y1 <= y0) return;
  const kx = sw / dw, ky = sh / dh;
  ctx.drawImage(img, sx + (x0 - dx) * kx, sy + (y0 - dy) * ky, (x1 - x0) * kx, (y1 - y0) * ky,
                x0, y0, x1 - x0, y1 - y0);
}

/**
 * Create a renderer for a sequence.
 * seq = { images: [drawable], anchors: [{x,y}], R, ease, loop, snapFps, perImage, fps }
 */
export function createMontage(seq) {
  const N = seq.images.length;
  const R = seq.R, Z = Math.log(R);
  const spi = Math.max(2, Math.round(seq.perImage * seq.snapFps));
  const totalSteps = N * spi;
  const totalFrames = Math.round(N * seq.perImage * seq.fps);

  const prevOf = n => (n > 0 ? n - 1 : (seq.loop && N > 1 ? N - 1 : null));
  const nextOf = n => (N === 1 ? 0 : (n + 1 < N ? n + 1 : (seq.loop ? 0 : null)));

  function drawPhoto(ctx, n, rect, depth, W, H) {
    drawCover(ctx, seq.images[n], rect.x, rect.y, rect.w, rect.h, W, H);
    const p = prevOf(n);
    if (depth > 0 && p !== null && rect.w > 3) {
      const ir = insetRect(seq.anchors[n], W, H, R);
      const kx = rect.w / W, ky = rect.h / H;
      drawPhoto(ctx, p, { x: rect.x + ir.x * kx, y: rect.y + ir.y * ky, w: ir.w * kx, h: ir.h * ky },
                depth - 1, W, H);
    }
  }

  /** Render motion step g (0..totalSteps-1) onto ctx of size W x H. */
  function renderStep(ctx, g, W, H) {
    const n = Math.floor(g / spi) % N, k = g % spi;
    const s = Math.exp(-Z * Math.pow(k / spi, seq.ease));
    const nxt = nextOf(n);
    const full = { x: 0, y: 0, w: W, h: H };
    if (s >= 0.9995 || nxt === null) { drawPhoto(ctx, n, full, 3, W, H); return; }
    // Fixed point P: scaling the frame about P by 1/R lands exactly on the inset rect.
    const ir = insetRect(seq.anchors[nxt], W, H, R);
    const px = ir.x / (1 - 1 / R), py = ir.y / (1 - 1 / R);
    const card = { x: px * (1 - s), y: py * (1 - s), w: W * s, h: H * s };
    const m = R * s; // magnification of the next photo behind the card
    drawCover(ctx, seq.images[nxt], card.x - ir.x * m, card.y - ir.y * m, W * m, H * m, W, H);
    drawPhoto(ctx, n, card, 3, W, H);
  }

  const stepAtFrame = f => Math.min(totalSteps - 1, Math.floor(f / seq.fps * seq.snapFps + 1e-6));
  const stepAtTime = t => Math.min(totalSteps - 1, Math.floor(t * seq.snapFps + 1e-6));

  return { N, spi, totalSteps, totalFrames, duration: N * seq.perImage,
           renderStep, stepAtFrame, stepAtTime, drawPhoto,
           renderStill(ctx, n, W, H, depth = 3) { drawPhoto(ctx, n, { x: 0, y: 0, w: W, h: H }, depth, W, H); } };
}

// ---------------------------------------------------------------- export
/**
 * Encode the montage. Order of attempts:
 *   1. WebCodecs H.264 -> MP4 (mp4-muxer), faster than real time.
 *   2. If no H.264 config is supported, or the encoder fails mid-way, MediaRecorder
 *      in real time with the first container the browser supports (MP4, else WebM).
 * The returned Blob's type is the container actually produced, so callers can pick
 * the matching file extension with extensionFor().
 */
export async function exportVideo(seq, { W, H, grain, onProgress, signal, onFallback }) {
  const montage = createMontage(seq);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: grain > 0 });
  ctx.imageSmoothingQuality = 'high';
  const paint = g => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    montage.renderStep(ctx, g, W, H);
    addGrain(ctx, W, H, grain);
  };
  try {
    if ('VideoEncoder' in window && 'VideoFrame' in window) {
      const config = await pickCodec(W, H, seq.fps);
      if (config) {
        try {
          return await encodeWebCodecs(montage, seq, cv, paint, config, W, H, onProgress, signal);
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          console.warn('WebCodecs export failed, falling back to MediaRecorder:', e);
          onFallback?.(e);
        }
      }
    }
    return await encodeRecorder(montage, seq, cv, paint, onProgress, signal);
  } finally {
    cv.width = cv.height = 0; // release the frame buffer now (matters on iOS)
  }
}

/** File extension that matches a Blob/MIME type produced by exportVideo. */
export function extensionFor(type) {
  if (/webm/i.test(type)) return 'webm';
  if (/mp4/i.test(type)) return 'mp4';
  if (/quicktime/i.test(type)) return 'mov';
  return 'mp4';
}

async function pickCodec(W, H, fps) {
  // High -> Main -> Baseline. isConfigSupported rejects levels too low for W x H.
  for (const codec of ['avc1.640033', 'avc1.4d0033', 'avc1.640028', 'avc1.42003e', 'avc1.42001f']) {
    const cfg = { codec, width: W, height: H, bitrate: Math.round(Math.min(16e6, W * H * fps * 0.35)),
                  framerate: fps, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (_) {}
  }
  return null;
}

async function encodeWebCodecs(montage, seq, cv, paint, config, W, H, onProgress, signal) {
  const { Muxer, ArrayBufferTarget } = await import('../vendor/mp4-muxer.mjs');
  const muxer = new Muxer({ target: new ArrayBufferTarget(), fastStart: 'in-memory',
                            video: { codec: 'avc', width: W, height: H, frameRate: seq.fps } });
  let failure = null, chunks = 0;
  const enc = new VideoEncoder({
    output: (c, m) => { chunks++; muxer.addVideoChunk(c, m); },
    error: e => { failure = e; },
  });
  try {
    enc.configure(config);
    let last = -1;
    const dur = Math.round(1e6 / seq.fps);
    for (let f = 0; f < montage.totalFrames; f++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (failure) throw failure;
      const g = montage.stepAtFrame(f);
      if (g !== last) { paint(g); last = g; }
      const frame = new VideoFrame(cv, { timestamp: Math.round(f * 1e6 / seq.fps), duration: dur });
      try { enc.encode(frame, { keyFrame: f % (seq.fps * 2) === 0 }); } finally { frame.close(); }
      while (enc.encodeQueueSize > 6 && !failure) await new Promise(r => setTimeout(r, 4));
      if (f % 6 === 0) { onProgress?.(f / montage.totalFrames); await new Promise(r => setTimeout(r, 0)); }
    }
    await enc.flush();
    if (failure) throw failure;
    if (!chunks) throw new Error('The encoder produced no video data.');
    muxer.finalize();
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
  onProgress?.(1);
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

/** First MediaRecorder type this browser supports, MP4 preferred (Safari), else WebM. */
export function recorderType() {
  if (!window.MediaRecorder?.isTypeSupported) return null;
  return ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(t => MediaRecorder.isTypeSupported(t)) || null;
}

async function encodeRecorder(montage, seq, cv, paint, onProgress, signal) {
  const type = recorderType();
  if (!type || !cv.captureStream) throw new Error('This browser cannot encode video. Try a recent Chrome, Edge or Safari.');
  const stream = cv.captureStream(seq.fps);
  const chunks = [];
  let rec;
  try {
    rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12e6 });
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const stopped = new Promise((resolve, reject) => {
      rec.onstop = resolve;
      rec.onerror = e => reject(e.error || new Error('Recording failed.'));
    });
    paint(0);
    rec.start(1000);
    const t0 = performance.now();
    let last = 0;
    await new Promise((resolve, reject) => {
      const tick = () => {
        if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
        const t = (performance.now() - t0) / 1000;
        if (t >= montage.duration) return resolve();
        const g = montage.stepAtTime(t);
        if (g !== last) { paint(g); last = g; }
        onProgress?.(t / montage.duration);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    rec.stop();
    await stopped;
  } finally {
    if (rec && rec.state !== 'inactive') rec.stop();
    stream.getTracks().forEach(t => t.stop());
  }
  if (!chunks.length) throw new Error('The recording came out empty.');
  onProgress?.(1);
  // Use the container the recorder actually produced, not just the one requested.
  const actual = (rec.mimeType || chunks[0].type || type).split(';')[0];
  return new Blob(chunks, { type: actual });
}
