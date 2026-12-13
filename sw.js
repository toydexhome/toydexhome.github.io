// ToyDex service worker — keeps the app shell fresh.
// GitHub Pages lets browsers cache pages ~10 min, so a reopened home-screen app could show an old version.
// Here the page and version.json always come from the network (bypassing that cache);
// a copy is kept only for opening the app offline.
const CACHE = "toydex-shell-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Firebase etc. untouched

  const isPage = req.mode === "navigate";
  const isVersion = url.pathname.endsWith("/version.json");
  const isAsset = /\.(js|css|png|webmanifest)$/.test(url.pathname);
  if (!isPage && !isVersion && !isAsset) return;

  const key = isPage ? new URL("./", self.location).href : req.url;
  e.respondWith(
    fetch(isPage ? url.href : req, { cache: isAsset ? "default" : "no-store", credentials: "same-origin" })
      .then((res) => {
        if (res.ok && !isVersion) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
        return res;
      })
      .catch(() => caches.match(key, { ignoreSearch: isPage }).then((r) => r || Response.error()))
  );
});
