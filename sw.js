// Pawfect Pricing service worker: makes reloads instant by serving the app from
// the browser's cache, and keeps that cache fresh in the background.
//
//   app files (page, scripts, card catalogues, logo)
//       stale-while-revalidate: answered from cache immediately, re-fetched in
//       the same breath. If the server's copy is different from what was
//       cached, every open page is told ("updated") so it can reload onto the
//       new code once it is safe to. So a deploy reaches a phone within one
//       visit, and the money rules can never run stale for longer than that.
//   Google Fonts
//       same, without the update message (a font change is not a deploy).
//   everything else (pokemontcg.io, tcgdex, the GitHub gist sync)
//       untouched: it goes straight to the network.
//
// Cache keys ignore the ?v= query string the pages put on script URLs, since
// this worker does the freshness work that the cache-buster existed for.
//
// Bump CACHE only to throw away everything cached (e.g. after renaming files).
const CACHE = "pawfect-v1";

const APP_FILES = [
  "./",
  "index.html",
  "money.js",
  "recents.js",
  "compsearch.js",
  "onepiece.js",
  "cards.js",
  "cards_jp.js",
  "cards_op.js",
  "cards_op_jp.js",
  "logo-transparent.png"
];

const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      // "reload" bypasses the HTTP cache so a new worker never precaches a
      // stale copy GitHub Pages served from its own 10-minute cache.
      .then(c => Promise.all(APP_FILES.map(f =>
        fetch(new Request(f, { cache: "reload" })).then(r => r.ok ? c.put(keyFor(new URL(f, self.location)), r) : null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The cache key for a URL: same address without the query string, with the
// bare directory URL treated as index.html.
function keyFor(url) {
  const u = new URL(url);
  u.search = "";
  u.hash = "";
  if (u.pathname.endsWith("/")) u.pathname += "index.html";
  return u.href;
}

// A cheap "did the file change?" test that needs no body read.
function versionOf(res) {
  return res.headers.get("etag") || res.headers.get("last-modified") || res.headers.get("content-length") || "";
}

async function notifyUpdated() {
  const all = await self.clients.matchAll({ type: "window" });
  all.forEach(c => c.postMessage({ type: "updated" }));
}

async function staleWhileRevalidate(request, { announce }) {
  const cache = await caches.open(CACHE);
  const key = keyFor(request.url);
  const cached = await cache.match(key);

  // "no-cache" = ask the server whether it changed (a tiny 304 if not), instead
  // of letting the browser's own HTTP cache answer. GitHub Pages marks files
  // fresh for 10 minutes, which would otherwise delay every update by that long.
  const fresh = announce ? new Request(request, { cache: "no-cache" }) : request;
  const refresh = fetch(fresh).then(async res => {
    if (res.ok || res.type === "opaque") {
      if (announce && cached && versionOf(res) && versionOf(res) !== versionOf(cached)) {
        await cache.put(key, res.clone());
        notifyUpdated();
      } else {
        await cache.put(key, res.clone());
      }
    }
    return res;
  });

  if (cached) {
    refresh.catch(() => {});   // offline or a failed refresh: the cache already answered
    return cached;
  }
  return refresh;              // first ever request for this file: network
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    // The test pages read index.html with a ?t=<now> cache-buster to get the
    // current source; that must reach the network, not this cache.
    if (url.searchParams.has("t")) return;
    // Only this site's own app files.
    const name = url.pathname.split("/").pop() || "index.html";
    const isApp = APP_FILES.some(f => f === "./" ? name === "index.html" : f === name);
    if (isApp) e.respondWith(staleWhileRevalidate(req, { announce: true }));
    return;
  }

  if (FONT_HOSTS.includes(url.hostname)) {
    e.respondWith(staleWhileRevalidate(req, { announce: false }));
  }
});
