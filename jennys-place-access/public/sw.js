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

// A notification from the gate. A visitor waiting is one quiet alert. A call
// is sent again every few seconds while it is unanswered, and each one alerts
// afresh, so the phone keeps ringing until someone answers or the call ends.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch { /* empty or unreadable message */ }
  const call = d.kind === "call";
  const over = d.kind === "call-over";
  const show = async () => {
    if (call || over) {
      // clear the previous ring so the next one sounds and buzzes again
      for (const n of await self.registration.getNotifications({ tag: "gate-call" })) n.close();
    }
    await self.registration.showNotification(d.title || "Jenny's Place", {
      body: d.body || "", tag: call || over ? "gate-call" : d.tag || "gate",
      renotify: !over, silent: over, requireInteraction: !over,
      icon: "/icon-192.png", badge: "/icon-192.png",
      vibrate: over ? [] : call ? [1000, 300, 1000, 300, 1000, 300, 1000] : [600, 200, 600, 200, 600],
      actions: call ? [{ action: "answer", title: "Answer" }] : [],
    });
  };
  e.waitUntil(show());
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
