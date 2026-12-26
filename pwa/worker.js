// Keeps the app itself on the phone so it opens without internet. It never
// touches /api or sign-in, and never holds anyone's costs.
// `offlineApp` in plugin.ts fills in the three values below at build time.
const BUILD = __BUILD__;
const FILES = __FILES__;
const PAGES = __PAGES__;

const PREFIX = "fairshare-";
const CACHE = PREFIX + BUILD;
const PAGE = "/";

async function download() {
  const cache = await caches.open(CACHE);
  await Promise.all(FILES.map(async (path) => {
    // Names under /assets change with their content, so an older copy is the same file.
    const kept = path.startsWith("/assets/") && await caches.match(path);
    const response = kept || await fetch(new Request(path, { cache: "reload" }));
    if (!response.ok || response.redirected) throw new Error(`${path} could not be saved.`);
    await cache.put(path, response);
  }));
  // While a release is going out, the page can belong to a different build.
  const page = await (await cache.match(PAGE)).text();
  if (!FILES.some((path) => path.endsWith(".js") && page.includes(path))) throw new Error("The page belongs to another build.");
}

async function removeOldCopies() {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE);
  // One earlier build stays, because a window that is still open may need its files.
  const earlier = names.map((name) => Number(name.slice(PREFIX.length))).sort((a, b) => a - b).slice(0, -1);
  await Promise.all(earlier.map((build) => caches.delete(PREFIX + build)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(download().catch(async (error) => {
    await caches.delete(CACHE);
    throw error;
  }));
});

self.addEventListener("activate", (event) => event.waitUntil(removeOldCopies()));

// Only a person tapping Update sends this. A new build otherwise waits until the app is closed.
self.addEventListener("message", (event) => {
  if (event.data === "update") event.waitUntil(self.skipWaiting());
});

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

// The text comes from our own server and never holds an amount.
self.addEventListener("push", (event) => {
  let notice = {};
  try { notice = event.data.json(); } catch { /* Something still has to be shown. */ }
  event.waitUntil(Promise.all([
    self.registration.showNotification(notice.title || "FairShare", {
      body: notice.body || "Something changed.",
      tag: notice.tag || "fairshare",
      renotify: true,
      icon: "/icon-192.png",
      data: { url: notice.url },
    }),
    windows().then((open) => open.forEach((client) => client.postMessage({ type: "news" }))),
  ]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const wanted = new URL(event.notification.data?.url || PAGE, self.location.origin);
  const url = wanted.origin === self.location.origin ? wanted.pathname + wanted.search : PAGE;
  // An open window moves by itself, so nothing half typed is lost to a reload.
  event.waitUntil(windows().then(async (open) => {
    if (!open.length) return self.clients.openWindow(url);
    open[0].postMessage({ type: "open", url });
    return open[0].focus();
  }));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin || pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    if (PAGES.test(pathname)) {
      event.respondWith(caches.open(CACHE).then((cache) => cache.match(PAGE)).then((page) => page || fetch(request)));
    }
    return;
  }
  if (pathname.startsWith("/assets/") || (pathname !== PAGE && FILES.includes(pathname))) {
    event.respondWith(caches.match(pathname).then((file) => file || fetch(request)));
  }
});
