// GET /api/stats?days=30   (developer only)
// Header:  Authorization: Bearer <STATS_TOKEN>
//
// Returns daily counts per metric for the last `days` UTC days (1-366, default 30)
// and cumulative totals since counting began. STATS_TOKEN is a Pages secret; with no
// secret set, the endpoint stays closed.

const TYPES = ['generation', 'download', 'share', 'copy'];

const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
  });

// Compare without leaking how many leading characters matched.
async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function onRequestGet({ request, env }) {
  const secret = env.STATS_TOKEN;
  if (!secret || secret.length < 16) return reply(503, { error: 'STATS_TOKEN not set' });
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !(await sameSecret(token, secret))) return reply(401, { error: 'unauthorized' });
  if (!env.DB) return reply(503, { error: 'metrics not configured' });

  const days = Math.min(366, Math.max(1, parseInt(new URL(request.url).searchParams.get('days'), 10) || 30));
  const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  try {
    const [daily, totals] = await env.DB.batch([
      env.DB.prepare('SELECT day, type, n FROM daily_counts WHERE day >= ?1 ORDER BY day DESC').bind(since),
      env.DB.prepare('SELECT type, SUM(n) AS n, MIN(day) AS first_day FROM daily_counts GROUP BY type'),
    ]);
    const byDay = new Map();
    for (const { day, type, n } of daily.results) {
      if (!byDay.has(day)) byDay.set(day, Object.fromEntries(TYPES.map(t => [t, 0])));
      byDay.get(day)[type] = n;
    }
    const total = Object.fromEntries(TYPES.map(t => [t, 0]));
    let since_day = null;
    for (const { type, n, first_day } of totals.results) {
      total[type] = n;
      if (!since_day || first_day < since_day) since_day = first_day;
    }
    return reply(200, {
      timezone: 'UTC',
      days,
      daily: [...byDay].map(([day, counts]) => ({ day, ...counts })),
      totals: total,
      counting_since: since_day,
    });
  } catch (e) {
    console.error('metrics read failed', e);
    return reply(503, { error: 'storage unavailable' });
  }
}

export const onRequest = () => reply(405, { error: 'method' });
