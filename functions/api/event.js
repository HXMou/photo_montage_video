// POST /api/event  {"type": "generation" | "download" | "share" | "copy", "id": "<random id>"}
//
// Records one anonymous usage event in D1 (binding DB). The id comes from the browser
// and is the deduplication key: sending the same type + id again (a retry, a second
// click on the same video's Download) is accepted but not counted again.
// Stored per event: type, id and the UTC day. Nothing about the visitor or their media.

const TYPES = new Set(['generation', 'download', 'share', 'copy']);
const ID_RE = /^[A-Za-z0-9-]{16,64}$/;
const MAX_BODY = 512;

const reply = (status, body) =>
  new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export async function onRequestPost({ request, env }) {
  // Only the site's own pages may report events. (A determined script can still fake
  // this header; see "Limitations" in DEPLOY.md.)
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return reply(403, { error: 'origin' });

  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) return reply(413, { error: 'too large' });

  let data;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return reply(413, { error: 'too large' });
    data = JSON.parse(text);
  } catch {
    return reply(400, { error: 'bad json' });
  }
  const type = data?.type, id = data?.id;
  if (!TYPES.has(type) || typeof id !== 'string' || !ID_RE.test(id)) return reply(400, { error: 'bad event' });

  if (!env.DB) return reply(503, { error: 'metrics not configured' });

  const day = new Date().toISOString().slice(0, 10); // UTC
  try {
    const res = await env.DB
      .prepare('INSERT OR IGNORE INTO events (key, type, day) VALUES (?1, ?2, ?3)')
      .bind(`${type}:${id}`, type, day)
      .run();
    // 201 = counted now, 200 = already counted earlier (duplicate). Both mean "done".
    return reply(res.meta?.changes ? 201 : 200, { counted: !!res.meta?.changes });
  } catch (e) {
    console.error('metrics insert failed', e);
    return reply(503, { error: 'storage unavailable' });
  }
}

export const onRequest = () => reply(405, { error: 'method' });
