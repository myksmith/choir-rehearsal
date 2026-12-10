// Tiny local server for the choir rehearsal app. No dependencies.
// Run:  node server.js          (then open http://localhost:8137)
// Options: PORT=9000 node server.js   HOST=127.0.0.1 node server.js (this computer only)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8137;
const HOST = process.env.HOST || '0.0.0.0'; // listen on the network; use HOST=127.0.0.1 for this computer only
const ROOT = __dirname;
const MUSIC = path.join(ROOT, 'music');
const PRIVATE = new Set(['server.js', 'deploy_key', 'deploy_key.pub', 'compose.yml', 'Dockerfile']);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mxl': 'application/vnd.recordare.musicxml',
  '.musicxml': 'application/vnd.recordare.musicxml+xml',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// Order and display titles from music/order.txt ("file name | optional title"), same rules as songlist.py.
function readOrder() {
  const order = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(MUSIC, 'order.txt'), 'utf8'); } catch { return order; }
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    const bar = line.indexOf('|');
    const name = (bar < 0 ? line : line.slice(0, bar)).trim();
    const title = bar < 0 ? '' : line.slice(bar + 1).trim();
    if (!order.has(name)) order.set(name, { pos: order.size, title });
  }
  return order;
}

function listSongs() {
  const order = readOrder();
  return fs.readdirSync(MUSIC)
    .filter(f => /\.(mxl|musicxml|xml)$/i.test(f) && !f.startsWith('.'))
    .sort((a, b) => {
      const oa = order.get(a), ob = order.get(b);
      if (oa && ob) return oa.pos - ob.pos;
      if (oa || ob) return oa ? -1 : 1;
      return a.localeCompare(b, undefined, { numeric: true });
    })
    .map(file => ({ file, title: order.get(file)?.title || file.replace(/\.(mxl|musicxml|xml)$/i, '') }));
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  // songs.json is generated live here, so Docker and Node installs never need songlist.py
  if (url.pathname === '/api/songs' || url.pathname === '/songs.json') {
    res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(listSongs()));
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(ROOT, rel));
  // only the app's own files: nothing outside this folder, no dot files (.git), no deploy key or server code
  const inside = path.relative(ROOT, file);
  if (inside.startsWith('..') || path.isAbsolute(inside) || inside.split(path.sep).some(s => s.startsWith('.'))
      || PRIVATE.has(path.basename(file))) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': rel.startsWith('/vendor/') ? 'max-age=86400' : 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  });
}).listen(PORT, HOST, () => {
  console.log(`Choir rehearsal app running at http://localhost:${PORT}` + (HOST === '0.0.0.0' ? ` (also http://${require('os').hostname()}:${PORT} on your network)` : ''));
  console.log(`Songs folder: ${MUSIC}`);
});
