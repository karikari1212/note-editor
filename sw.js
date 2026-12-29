/* オフラインでも開けるように、アプリのファイルを端末に置く。文章と画像はここでは扱わない */
const CACHE = 'note-editor-files';
const FILES = [
  './', 'app.css', 'app.js', 'config.js', 'drive.js', 'sync.js', 'sync-view.js', 'editor.js', 'export.js', 'images.js', 'storage.js', 'manifest.webmanifest',
  'vendor/quill.js', 'vendor/quill.snow.css', 'icons/icon-192.png', 'icons/icon-512.png',
];
const PATIENCE = 4000; // 電波が弱いときに、端末内のファイルへ切り替えるまでの時間

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })));
    await self.skipWaiting();
  })());
  // Word 用の部品は大きいので、取れなくてもアプリの準備は止めない
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add('vendor/docx.iife.js')).catch(() => {}));
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  const key = url.origin + url.pathname; // 「?v=数字」は外し、ファイルごとに最新の1つだけを持つ

  // つながるときは最新を取り、端末内の分も更新する
  const fresh = fetch(request.url, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(key, response.clone());
    }
    return response;
  });
  event.waitUntil(fresh.catch(() => {}));

  event.respondWith((async () => {
    const waited = new Promise((resolve) => { setTimeout(resolve, PATIENCE); });
    const response = await Promise.race([fresh, waited]).catch(() => null);
    if (response) return response;
    const stored = await caches.match(key);
    return stored ?? fresh;
  })());
});
