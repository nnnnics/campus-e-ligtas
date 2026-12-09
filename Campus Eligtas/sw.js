/*
 * E-LIGTAS service worker: shows push alerts while no page is open, opens the
 * right page when one is tapped, and shows a small offline page when there is
 * no connection. Pages and data are never cached (alerts must always be fresh).
 */
const OFFLINE_CACHE = "eligtas-offline-v1";
const OFFLINE_FILES = ["offline.html", "assets/icons/icon-192.png", "assets/icons/badge-96.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then(cache => cache.addAll(OFFLINE_FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name !== OFFLINE_CACHE).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

// Only page loads are touched: try the network, fall back to the offline page
self.addEventListener("fetch", event => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(async () =>
      (await caches.match("offline.html")) || new Response("Offline", { status: 503 })
    )
  );
});

self.addEventListener("push", event => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "E-LIGTAS alert";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "Open E-LIGTAS for details.",
    tag: data.tag || "eligtas",
    renotify: true,                // a newer update for the same incident still alerts
    requireInteraction: true,      // stays until someone looks at it
    icon: "assets/icons/icon-192.png",
    badge: "assets/icons/badge-96.png",
    vibrate: [300, 100, 300, 100, 600],
    timestamp: Date.now(),
    data: { url: data.url || "index.html", incident: data.incident || null }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "index.html", self.registration.scope);
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Reuse a tab already on that page, else any E-LIGTAS tab, else open one
    const same = open.find(client => new URL(client.url).pathname === target.pathname);
    if (same) return same.focus();
    const any = open.find(client => new URL(client.url).origin === target.origin);
    if (any && "navigate" in any) {
      await any.focus();
      return any.navigate(target.href);
    }
    return self.clients.openWindow(target.href);
  })());
});

// The browser renewed the subscription on its own: tell the open pages to re-register it
self.addEventListener("pushsubscriptionchange", event => {
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    pages.forEach(page => page.postMessage({ type: "eligtas-push-renew" }));
  })());
});
