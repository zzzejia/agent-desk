// Keeps the page's own files on the phone, so a repeat visit paints at once and then updates. Answers of /api/ are never kept here.
const NAME = "agent-desk-1";
self.addEventListener("install", (e) => self.skipWaiting());
self.addEventListener("activate", (e) =>
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== NAME) await caches.delete(key);
    await self.clients.claim();
  })()),
);
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // saved copy first, and a fresh one fetched behind it for the next visit
  e.respondWith(
    caches.open(NAME).then(async (cache) => {
      const saved = await cache.match(e.request, { ignoreSearch: true });
      const fresh = fetch(e.request).then((res) => (res.ok && cache.put(e.request, res.clone()), res));
      if (saved) return e.waitUntil(fresh.catch(() => {})), saved;
      return fresh;
    }),
  );
});
