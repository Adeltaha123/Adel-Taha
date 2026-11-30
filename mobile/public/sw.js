// Lets browsers install My PA on the home screen, and shows push notifications (server/push.ts) even when the site is
// closed. Every request goes to the network as usual: nothing is cached, so the app always loads its newest version
// and the API is never served stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// A push from the API: { title, body, url, tag }. The same tag replaces an earlier notification instead of stacking.
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'My PA', {
    body: data.body || '', tag: data.tag, icon: '/icon-192.png', badge: '/icon-192.png', dir: 'auto', data: { url: data.url || '/' },
  }));
});
// Tapping it brings an open My PA tab to the front, or opens one.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const open = windows.find(w => w.url.startsWith(self.location.origin));
    return open ? open.focus() : self.clients.openWindow(url);
  }));
});
