// Local / self-hosted server: serves dist/ and the same API handlers used on Vercel.
// Usage: npm run build && npm start   (PORT defaults to 8787)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROUTES } from './handlers';
import { handleTracks } from './trafficRoute';
import { GET as weatherGet, POST as weatherPost } from './entries/wx';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = path.resolve(process.env.VIGIE_DIST ?? 'dist');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

// The same security headers as on Vercel, so that a page that works here works there too.
const HEADERS: Record<string, string> = (() => {
  try {
    const conf = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8')) as { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
    return Object.fromEntries((conf.headers.find(h => h.source === '/(.*)')?.headers ?? []).map(h => [h.key.toLowerCase(), h.value]));
  } catch (e) { console.warn('Security headers not applied: vercel.json could not be read', e); return {}; }
})();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const m = /^\/api\/([a-z-]+)$/.exec(url.pathname);
  if (m) {
    const handler = m[1] === 'tracks' ? handleTracks : m[1] === 'wx'
      ? (req.method === 'POST' ? weatherPost : weatherGet) : ROUTES[m[1]];
    if (!handler) { res.writeHead(404).end('not found'); return; }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const r = await handler(new Request(url, { method: req.method, headers, body: req.method === 'GET' ? undefined : body }));
    res.writeHead(r.status, { ...HEADERS, ...Object.fromEntries(r.headers.entries()) });
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!file.startsWith(DIST)) { res.writeHead(403).end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404).end('build the client first: npm run build'); return; }
  res.writeHead(200, { ...HEADERS, 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
server.listen(PORT, () => console.log(`Vigie on http://localhost:${PORT}`));
