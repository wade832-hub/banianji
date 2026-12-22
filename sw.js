// 離線快取：有網路就拿最新版並存起來（最多等 4 秒），沒網路或太慢才用快取。
// 只處理本網站自己的檔案（白名單）；後台即時資料由 app.js 存在手機上。
// 改版時把 VERSION 加 1。
const VERSION = 2;
const PREFIX = 'banianji-trip-';
const CACHE = PREFIX + VERSION;
const CORE = [
  './', 'index.html', 'base.css', 'style.css', 'config.js', 'app.js', 'manifest.webmanifest',
  'content/trip.json', 'content/spots.json', 'content/passport.json', 'content/safety.json'
];
const EXTRA = [
  'content/audio.json', 'content/photo-tasks.json', 'content/checklist.json', 'content/handbook.md', 'content/audio-files.json', 'content/memories.json', 'content/archive.json'
];
const scope = new URL(self.registration.scope);
const ALLOWED = /^(index\.html|base\.css|style\.css|config\.js|app\.js|manifest\.webmanifest|content\/[\w.-]+\.(json|md))?$/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(async c => {
    await c.addAll(CORE);                                     // 核心檔一定要成功，否則不裝新版
    await Promise.all(EXTRA.map(u => c.add(u).catch(() => {})));
  }));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))));   // 只刪自己的舊快取
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (!ALLOWED.test(decodeURI(url.pathname.slice(scope.pathname.length)))) return;   // 音檔等其他檔案直接走網路
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => {
      if (r.ok) e.waitUntil(c.put(e.request, r.clone()).catch(() => {}));
      return r;
    });
    const first = await Promise.race([net.catch(() => null), new Promise(res => setTimeout(() => res(null), 4000))]);
    if (first && first.ok) return first;
    const hit = await c.match(e.request, { ignoreSearch: true });
    return hit || first || net;
  })());
});
