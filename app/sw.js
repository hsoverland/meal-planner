// Network first, with a saved copy for when the server can't be reached.
const CACHE = 'meals-v4';
const SHELL = ['/', '/app.js', '/style.css', '/theme.js', '/gabarito.woff2', '/seed.json', '/manifest.webmanifest', '/icon-192.png'];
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

// Update notices. Every push must show something, or phones withdraw the permission.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch { /* shown without details */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Meal planner', { body: d.body || 'Open the app to see what’s new.', icon: '/icon-192.png', tag: 'update', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const url = new URL(e.notification.data?.url || '/', location.origin).href;
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    open.postMessage({ go: new URL(url).hash });
  })());
});
