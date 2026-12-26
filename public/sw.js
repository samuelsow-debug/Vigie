// Keeps the app's own files (not its data) so that Vigie can be opened again while the network is down.
// - pages: always from the network; the last good copy only when the network fails;
// - /assets/*: file names carry a hash of their content, so a kept copy is always the right one;
// - /api/* and other sites are never touched: weather, NOTAM or traffic shown offline can only be what the app itself
//   kept, which it labels with its age.
const CACHE = 'vigie-app-v1';
const MAX = 120;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('vigie-app-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
  // the page that installed this worker loaded before it: keep it and its files now
  const page = await fetch('/', { cache: 'no-cache' }).catch(() => null);
  if (!page || !page.ok) return;
  const cache = await caches.open(CACHE), html = await page.clone().text();
  await cache.put('/', page);
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) if (!(await cache.match(m[1]))) await cache.add(m[1]).catch(() => {});
})()));

async function asset(req) {
  const cache = await caches.open(CACHE), hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // a missing file can be answered with the page itself: never keep that under a script's name
  if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) {
    const copy = res.clone();
    await cache.put(req, copy).catch(() => {});
    const keys = (await cache.keys()).filter(k => new URL(k.url).pathname.startsWith('/assets/'));
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) await cache.delete(k);
  }
  return res;
}
async function page(req) {
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) await (await caches.open(CACHE)).put('/', res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const kept = await caches.match('/');
    if (kept) return kept;
    throw e;
  }
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin || u.pathname.startsWith('/api/')) return;
  if (u.pathname.startsWith('/assets/')) e.respondWith(asset(e.request));
  else if (e.request.mode === 'navigate' && u.pathname === '/') e.respondWith(page(e.request));
});
