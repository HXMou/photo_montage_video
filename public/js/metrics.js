// Anonymous usage counting: fire-and-forget, never blocks or breaks the app.
//
// Each call sends {type, id} to /api/event. The id is the deduplication key on the
// server, so retries reuse it and can't count twice. Nothing else is sent: no photos,
// video, file names, location, cookies or device details.
//
// Failure handling: at most 3 attempts per event (immediately, then after ~1 s and
// ~4 s), each with a 5 s timeout, retried only for network errors, 429 and 5xx.
// After that the event is dropped. Every error is swallowed.

const ENDPOINT = '/api/event';
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [1000, 4000];
const TIMEOUT_MS = 5000;

// Local development (python -m http.server, file://) has no /api, so don't try.
const ENABLED = location.protocol === 'https:' &&
  !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/** A random event id (16+ chars of [A-Za-z0-9-]). */
export function newId() {
  try { return crypto.randomUUID(); }
  catch { return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); }
}

async function send(body, attempt) {
  let ctrl = null, timer = null;
  try {
    ctrl = new AbortController();
    timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(ENDPOINT, {
      method: 'POST', body, keepalive: true, signal: ctrl.signal,
      headers: { 'content-type': 'application/json' },
      credentials: 'omit', cache: 'no-store',
    });
    if (res.ok || (res.status < 500 && res.status !== 429)) return; // done, or not worth retrying
  } catch { /* network error or timeout: maybe retry */ }
  finally { clearTimeout(timer); }
  if (attempt + 1 < MAX_ATTEMPTS) setTimeout(() => send(body, attempt + 1), BACKOFF_MS[attempt]);
}

/** Count one event. `id` makes it idempotent; omit it for a fresh one-off event. */
export function track(type, id = newId()) {
  if (!ENABLED) return;
  try { send(JSON.stringify({ type, id }), 0); } catch { /* never surface */ }
}
