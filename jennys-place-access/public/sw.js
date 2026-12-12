// Minimal service worker: makes the app installable and shows the app shell
// when the signal drops. Never caches data; all gate data is fetched live.
const SHELL = "jp-shell-v1";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.add("/")).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(SHELL).then((c) => c.put("/", copy));
      return r;
    }).catch(() => caches.match("/")));
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(SHELL).then((c) => c.put(e.request, copy));
      return r;
    })));
  }
});

// A notification from the gate: a visitor is waiting, or the gate is calling.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch { /* empty or unreadable message */ }
  e.waitUntil(self.registration.showNotification(d.title || "Jenny's Place", {
    body: d.body || "", tag: d.tag || "gate", renotify: true, requireInteraction: true,
    icon: "/icon-192.png", badge: "/icon-192.png",
    vibrate: d.kind === "call" ? [400, 200, 400, 200, 400, 200, 400] : [300, 150, 300],
  }));
});
// Tapping it opens the app on the Gate screen.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => {
    for (const c of open) {
      if ("focus" in c) { c.postMessage({ go: "home" }); return c.focus(); }
    }
    return self.clients.openWindow("/?tab=home");
  }));
});
