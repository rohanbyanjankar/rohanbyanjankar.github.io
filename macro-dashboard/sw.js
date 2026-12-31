/*
 * Nepal Economic Observatory: keeps the page frame in the visitor's browser.
 *
 * The frame is index.html with its style sheet, script and icon. A repeat visit is answered from the copy kept here, at once,
 * and the copy is refreshed from the site in the background on every visit; when the site has a newer frame the open page is told.
 * Nothing else passes through here: data files and the database are always read from the network.
 */
const CACHE = "neo-frame-1";
const INDEX = self.registration.scope;                       // …/macro-dashboard/
const HOME = new URL(INDEX).pathname;
const ASSET = /\/(?:dashboard\.(?:css|js)|icon\.svg)$/;
const FONT = /\/fonts\/[\w.-]+\.woff2$/;              // a font file never changes under its name: kept once, read from the copy

/** Reads the frame from the site, keeps it, and says whether index.html differs from the copy kept before. */
async function refresh(cache) {
  const response = await fetch(INDEX, { cache: "no-cache" });
  if (!response.ok) return false;
  const text = await response.clone().text();
  const before = await cache.match(INDEX), old = before ? await before.text() : null;
  const wanted = [...text.matchAll(/(?:href|src)="(dashboard\.(?:css|js)\?v=[\w.-]+|icon\.svg)"/g)].map((m) => new URL(m[1], INDEX).href);
  await Promise.all(wanted.map(async (address) => {
    if (await cache.match(address)) return;
    const file = await fetch(address);
    if (file.ok) await cache.put(address, file);
  }));
  await cache.put(INDEX, response);                           // last, so the kept index never points at files that are not kept
  for (const key of await cache.keys()) if (key.url !== INDEX && !wanted.includes(key.url) && !FONT.test(new URL(key.url).pathname)) await cache.delete(key);
  return old !== null && old !== text;
}

async function tell() {
  for (const client of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) client.postMessage({ type: "neo-new-frame" });
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then(refresh).catch(() => {}));
});

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith("neo-frame-") && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(HOME)) return;
  const index = request.mode === "navigate" && (url.pathname === HOME || url.pathname === HOME + "index.html");
  const asset = ASSET.test(url.pathname), font = FONT.test(url.pathname);
  if (!index && !asset && !font) return;
  event.respondWith((async () => {
    try {
      const cache = await caches.open(CACHE);
      if (index) {
        const kept = await cache.match(INDEX);
        const fresh = refresh(cache).then((changed) => { if (changed) return tell(); }).catch(() => {});
        event.waitUntil(fresh);
        if (kept) return kept;
        await fresh;
        const now = await cache.match(INDEX);
        if (now) return now;
      } else {
        const kept = await cache.match(url.href);
        if (kept) return kept;
        if (font) {
          const file = await fetch(request);
          if (file.ok) await cache.put(url.href, file.clone());
          return file;
        }
      }
    } catch (e) { /* the browser's storage is closed or full: read from the site */ }
    return fetch(request);
  })());
});
