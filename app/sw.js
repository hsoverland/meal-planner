// Network first, with a saved copy for when the server can't be reached.
const CACHE = 'meals-v3';
const SHELL = ['/', '/app.js', '/style.css', '/seed.json', '/manifest.webmanifest', '/icon-192.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname === '/healthz' || url.pathname.endsWith('/rev')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = url.pathname;
    const live = fetch(e.request).then(r => { if (r.ok) cache.put(key, r.clone()); return r; });
    live.catch(() => {});
    const saved = await cache.match(key);
    if (!saved) return live;
    const slow = new Promise(r => setTimeout(() => r(null), 3000));
    const reply = await Promise.race([live.catch(() => null), slow]);
    // 502-504 come from the HTTPS proxy when the app itself is stopped.
    return reply && reply.status < 500 ? reply : saved;
  })());
});
