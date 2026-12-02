/* 听见课堂 · 离线缓存
 * 只在 https 或 localhost 下生效（file:// 打开时浏览器不允许注册 Service Worker）。
 *
 * 策略：同源 GET 一律先走网络，失败再回落到缓存。
 * 早期版本用的是 cache-first，结果重新部署后老用户永远看到旧页面——
 * 导航请求必须联网优先，缓存只负责「断网还能打开」。
 *
 * 改了任何静态文件，把 VERSION 加一，安装时才会预取新文件。
 */
var VERSION = 'v2';
var CACHE = 'ht-cache-' + VERSION;

var ASSETS = [
  './',
  './index.html',
  './core.js',
  './app.js',
  './live.js',
  './terms.js',
  './sample.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      // cache: 'reload' 绕过 HTTP 缓存，保证装进来的是这次发布的版本
      return Promise.all(ASSETS.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () { });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function put(request, res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return;
  var copy = res.clone();
  caches.open(CACHE).then(function (c) { c.put(request, copy); }).catch(function () { });
}

function fromCache(request) {
  return caches.match(request, { ignoreSearch: true }).then(function (hit) {
    return hit || caches.match('./index.html');
  });
}

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;           // 听写接口的 POST 直接放行
  var url = new URL(e.request.url);
  if (url.origin !== location.origin) return;       // 第三方接口不缓存

  e.respondWith(
    fetch(e.request).then(function (res) {
      put(e.request, res);
      return res;
    }).catch(function () {
      // 断网：优先给这条请求自己的缓存，没有就退到首页
      return fromCache(e.request).then(function (hit) {
        return hit || new Response('离线，且这份内容没有缓存。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      });
    })
  );
});
