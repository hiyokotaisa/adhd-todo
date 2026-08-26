/* Service Worker。
 *
 * 目的はオフライン動作より「開いた瞬間に出ること」。
 * 思いつきを書き捨てるのに数百ミリ秒でも待たされると、
 * その間に何を書こうとしたか忘れる。これは実際に起きる。
 *
 * 方式は stale-while-revalidate。
 *   1. キャッシュがあれば即返す（ネットワークを待たない）
 *   2. 裏で取り直してキャッシュを更新する
 *   3. 新しい版が入ったらページ側に知らせ、再読込を促す
 *
 * ここを cache-first にすると更新が永久に届かず、
 * network-first にすると毎回待たされる。
 */

/* バージョンは version.js が唯一の出所。ここで別に持つとずれる。
   importScripts したファイルの中身も更新検知の対象になるので、
   version.js を上げれば Service Worker の更新も走る。 */
importScripts("./version.js");
const CACHE = "imakore-" + self.APP_VERSION;

/* 相対パスで書く。GitHub Pages では
   https://<user>.github.io/<repo>/ というサブパスに置かれるため。 */
const ASSETS = [
  "./",
  "./index.html",
  "./version.js",
  "./app.css",
  "./app.js",
  "./store.js",
  "./celebrate.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      // 1つ失敗しても全体を落とさない（アイコン差し替え中など）
      .then((c) => Promise.allSettled(ASSETS.map((a) => c.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;

  e.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(req).then((cached) => {
        const fresh = fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => cached); // オフライン
        // キャッシュがあれば待たずに返し、更新は裏で進める
        return cached || fresh;
      })
    )
  );
});

/* ページから「今すぐ切り替えろ」と言われたときのため */
self.addEventListener("message", (e) => {
  if (e.data === "skip-waiting") self.skipWaiting();
});
