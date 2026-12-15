const prefix = 'boo-work:' + self.registration.scope + ':';
const version = '0.3.0';
const cacheName = prefix + version;
const assets = [
  'index.html', 'manifest.json', 'icon.png', 'style.css', 'app.js',
  'crypto.js', 'security.js', 'model.js', 'storage.js', 'photos.js', 'ui.js', 'forms.js'
].map(path => new URL(path, self.registration.scope).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  url.hash = '';
  const key = url.href === self.registration.scope ? assets[0] : url.href;
  if (!assets.includes(key)) return;
  event.respondWith(caches.open(cacheName).then(async cache => (await cache.match(key)) || fetch(event.request)));
});

self.addEventListener('message', event => {
  if (event.data !== 'check-offline' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const keys = new Set((await cache.keys()).map(request => request.url));
    event.ports[0].postMessage(assets.every(url => keys.has(url)) ? version : null);
  })());
});
