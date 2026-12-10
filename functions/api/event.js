// Cloudflare Pages Function: POST /api/event -> one row per event in the D1 database bound as DB.
// Anonymous usage log: a random device ID made by the browser, never an IP address or a name.
// Accepts one event or a small array. Only runs on Cloudflare Pages; other copies of the app get a 404
// and the app stops sending.
const EVENTS = new Set(['open', 'part', 'play', 'listen']);
const DEVICE = /^[a-z0-9-]{8,40}$/i;
const clip = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);

export async function onRequestPost({ request, env }) {
  if (!env.DB) return new Response('No database bound', { status: 503 });
  const host = new URL(request.url).hostname;
  // only accept events sent by this site's own pages
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).hostname !== host) return new Response('Forbidden', { status: 403 });

  let body;
  try { body = JSON.parse(await request.text()); } catch { return new Response('Bad JSON', { status: 400 }); }
  const list = (Array.isArray(body) ? body : [body]).slice(0, 20);

  const insert = env.DB.prepare(
    'INSERT INTO events (device, event, song, part, detail, site, screen) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const rows = [];
  for (const e of list) {
    if (!e || !EVENTS.has(e.event) || !DEVICE.test(e.device || '')) continue;
    const detail = e.detail && typeof e.detail === 'object' ? JSON.stringify(e.detail).slice(0, 500) : null;
    rows.push(insert.bind(e.device, e.event, clip(e.song, 200), clip(e.part, 60), detail, clip(host, 100), clip(e.screen, 20)));
  }
  if (rows.length) await env.DB.batch(rows);
  return new Response(null, { status: 204 });
}
