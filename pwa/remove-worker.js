// Published in place of worker.js to turn offline opening off. Phones that have
// the app saved fetch this, delete their copy of the app and stop using it.
// Unsent changes live in IndexedDB, which this never touches.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("fairshare-")).map((name) => caches.delete(name)));
    await self.registration.unregister();
  })());
});
