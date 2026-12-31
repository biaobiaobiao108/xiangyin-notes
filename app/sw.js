// 最小 Service Worker：只满足安装条件，在线时直接走网络，不缓存应用数据。
self.addEventListener("fetch", (event) => {
  event.respondWith(fetch(event.request));
});
