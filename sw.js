const prefix = 'boo-work:' + self.registration.scope + ':';
const version = '0.3.2';
const cacheName = prefix + version;
const assets = [
  'index.html', 'manifest.json', 'icon.png', 'style.css', 'app.js',
  'crypto.js', 'passkey.js', 'security.js', 'model.js', 'storage.js', 'photos.js', 'ui.js', 'forms.js'
].map(path => new URL(path, self.registration.scope).href);

// 認証画面やエラーページをアプリの代わりに保存しない。
async function loadAsset(url) {
  const response = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
  const index = url === assets[0];
  const sameFile = response.url === url || (index && response.url === self.registration.scope);
  const type = response.headers.get('Content-Type')?.split(';')[0].trim();
  const expected = {
    html: ['text/html'], css: ['text/css'], png: ['image/png'],
    js: ['text/javascript', 'application/javascript'],
    json: ['application/json', 'application/manifest+json']
  };
  if (!response.ok || !sameFile || !expected[url.split('.').pop()].includes(type)) {
    throw Error('アプリの配信内容を確認できません。');
  }
  if (index && !(await response.clone().text()).includes('<title>Boo WORK MASTER</title>')) {
    throw Error('アプリの画面を確認できません。');
  }
  // ブラウザはリダイレクトされた応答をナビゲーションに再利用できない。
  if (response.redirected) return new Response(response.body, { headers: response.headers });
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const responses = await Promise.all(assets.map(loadAsset));
    const cache = await caches.open(cacheName);
    await Promise.all(assets.map((url, i) => cache.put(url, responses[i])));
  })());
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
