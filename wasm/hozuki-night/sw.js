// P2: a Service Worker that adds the two headers cross-origin isolation needs (SharedArrayBuffer and Atomics.wait need it):
// Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy. For servers that cannot set headers (GitHub Pages, python -m
// http.server). The page registers it and reloads once.
// An export made an app (PwaExport, INPUT-TOUCH-PWA-SPEC-ja.md §5.2) fills in VERSION and FILES: the page's files are kept
// in a cache of that version and served from it (the page opens offline); an export put on the server later installs beside
// it and waits until the page says (its "new version" bar: {kind: "skipWaiting"}); the older caches go when it takes over.
const VERSION = "mxkkwwtu-826bcc54";
const FILES = ["CREDITS.txt", "Hozuki Night.hzb", "Licenses/license-1.txt", "TeaVM-LICENSE.txt", "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "index.html", "lang/de.po", "lang/es.po", "lang/fr.po", "lang/index.txt", "lang/it.po", "lang/ja.po", "lang/ko.po", "lang/pt.po", "lang/zh-Hans.po", "lang/zh-Hant.po", "manifest.webmanifest", "player.js", "player.wasm", "scene3d-gl.js", "scene3d.js", "wasm-gc-runtime.min.js", "worker.js", "xr.js"];
// Caches belong to the whole site (the origin), and one site may have several exports in folders of their own (GitHub Pages:
// …/wasm/starwell/, …/wasm/neon-rift/): a cache's name ends in its export's folder (the worker's scope), and a worker clears
// only its own export's older versions (it cleared every "hz-" cache: opening one stack emptied the others', 2026-12-12)
const SCOPE = self.registration.scope;
const CACHE = "hz-" + VERSION + " " + SCOPE;
const WANTED = new Set(FILES);

function isolated(res) {
  if (!res || res.status === 0 || res.type === "opaque") return res;
  const h = new Headers(res.headers);
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Embedder-Policy", "require-corp");
  h.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

/** One of the export's files (its name in FILES) as the cache keeps it: the same URL however the page asked for it */
function fileUrl(name) { return new URL(name, SCOPE).href; }

/** Whether the cache is one of this export's (any version): named for its folder, or one from before the folder was in the
 *  name ("hz-<version>"), whose page is this folder's */
async function ours(name) {
  if (!name.startsWith("hz-")) return false;
  if (name.endsWith(" " + SCOPE)) return true;
  if (name.includes(" ")) return false;
  return !!(await (await caches.open(name)).match(fileUrl("index.html")));
}

/** The export's files not in the cache yet, fetched one after another (asked by the page once it has started: the first
 *  visit does not wait for the whole export, tens of MB on a phone) */
async function fill() {
  const c = await caches.open(CACHE);
  for (const name of FILES) {
    const url = fileUrl(name);
    if (await c.match(url)) continue;
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (res.status === 200) await c.put(url, res);
    } catch (err) { return; } // (offline or the server gone: the next visit goes on)
  }
}

self.addEventListener("install", (e) => {
  // the first one takes over at once, with nothing downloaded: the page waits for it (cross-origin isolation, then a reload) and
  // gave up after 8 s while the whole export was going into the cache ("This browser cannot play the stack" on a slow line);
  // its files go into the cache as the page asks for them, the rest when the page has started (fill)
  if (!FILES.length || !self.registration.active) { self.skipWaiting(); return; }
  // a new version waits for the page (a game is not swapped under the player), with every file of it kept
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map(fileUrl))));
});
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  if (FILES.length) for (const k of await caches.keys()) if (k !== CACHE && await ours(k)) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("message", (e) => {
  const kind = e.data && e.data.kind;
  if (kind === "skipWaiting") self.skipWaiting();
  else if (kind === "fill" && FILES.length) e.waitUntil(fill());
});
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
  const url = new URL(r.url);
  if (FILES.length && r.method === "GET" && url.origin === self.location.origin) {
    // (the folder itself is its index.html; ?reset, ?touch=1 and the like ask for the same file)
    const path = r.mode === "navigate" && url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
    const base = new URL(SCOPE).pathname;
    let name = null;
    try { if (path.startsWith(base)) name = decodeURIComponent(path.slice(base.length)); } catch (err) {}
    const file = name !== null && WANTED.has(name);
    const key = file ? fileUrl(name) : r;
    // a file of the export fetched from the server (not in the cache yet) is kept as it comes
    let kept;
    e.waitUntil(new Promise((resolve) => { kept = resolve; }));
    e.respondWith((async () => {
      try {
        const c = await caches.open(CACHE);
        const hit = await c.match(key, { ignoreSearch: true });
        if (hit) { kept(); return isolated(hit); }
        const res = await fetch(r);
        if (file && res.status === 200 && !r.headers.has("range")) c.put(key, res.clone()).catch(() => {}).then(kept);
        else kept();
        return isolated(res);
      } catch (err) { kept(); throw err; }
    })());
    return;
  }
  e.respondWith(fetch(r).then(isolated));
});
