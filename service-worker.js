// オフラインで動かすための簡易キャッシュ（アプリシェル）
const CACHE = "simple-todo-v10";
const ASSETS = [
  ".",
  "index.html",
  "style.css",
  "app.js",
  "config.js",
  "drive-sync.js",
  "manifest.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
      )
  );
  self.clients.claim();
});

// ネットワーク優先。オンライン時は常に最新を取得しつつキャッシュを更新し、
// オフライン時のみキャッシュにフォールバックする（git pull した変更がすぐ反映される）。
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  // 同一オリジンのみ対象。Google API / GIS 等の外部通信はそのまま素通し。
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // ページ以外（JS・CSS 等）は、ブラウザの HTTP キャッシュに古い版が残っていても
  // 毎回サーバーに更新の有無を確認する（変更がなければ 304 で軽く済む）。
  // これで公開した修正が、次に開いたときに確実に反映される。
  const req =
    event.request.mode === "navigate"
      ? event.request
      : new Request(url.href, { cache: "no-cache", credentials: "same-origin" });

  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
