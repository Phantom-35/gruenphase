// Hält nur die App selbst vor, nie Daten von GitHub. Netz zuerst, damit Updates sofort ankommen.
const CACHE = 'gruenphase-18';
const FILES = ['./', 'styles.css', 'app.js', 'github.js', 'advice.js', 'demo.js', 'push.js', 'motion.js', 'diff.js', 'privacy.js', 'expiry.js', 'version.js', 'splash.js', 'icons/logo.svg', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gruenphase-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)));
      }
      return res;
    }).catch(async () => (await caches.match(e.request)) ?? Response.error()),
  );
});

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* ohne Inhalt: allgemeiner Text */ }
  const badge = typeof m.ready !== 'number' || !navigator.setAppBadge ? null
    : (m.ready ? navigator.setAppBadge(m.ready) : navigator.clearAppBadge());
  e.waitUntil(Promise.all([
    self.registration.showNotification(m.title ?? 'Grünphase', {
      body: m.body ?? 'Es gibt Neues bei deinen Pull Requests.', tag: m.tag, renotify: Boolean(m.tag), icon: 'icons/icon-192.png', badge: 'icons/badge.png', lang: 'de', data: m.open ?? null,
    }),
    Promise.resolve(badge).catch(() => {}),
    self.clients.matchAll({ type: 'window' }).then((all) => all.forEach((c) => c.postMessage('refresh'))),
  ]));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const token = e.notification.data === 'token';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((all) => {
    if (!all[0]) return self.clients.openWindow(token ? './#token' : './');
    if (token) all[0].postMessage('token');
    return all[0].focus();
  }));
});
