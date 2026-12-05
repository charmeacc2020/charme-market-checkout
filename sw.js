/* 離線：把結帳頁的檔案存在手機上，斷網也開得起來。改版時把 VERSION 加一，手機下次有網路就換新版。 */
var VERSION = 'mc-0.1.9';
var FILES = ['./', 'index.html', 'style.css', 'core.js', 'mock.js', 'app.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'logo.png',
  'vendor/barcode-detector-ponyfill.js', 'vendor/zxing_reader.wasm'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // 紀錄表的請求不經過這裡
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
    return hit || fetch(e.request);
  }));
});
