// Shows notifications and opens the right day when one is tapped. It stores nothing.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
function pages() { return self.clients.matchAll({ type: 'window', includeUncontrolled: true }); }
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data.json(); } catch (x) {}
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'Something changed', { body: d.body || 'Open the calendar to see.', tag: d.tag || 'calendar', renotify: true, icon: 'icon-192.png', data: { day: d.day || '' } }),
    pages().then(function (l) { l.forEach(function (c) { c.postMessage({ type: 'fresh' }); }); })
  ]));
});
self.addEventListener('notificationclick', function (e) {
  var day = e.notification.data && e.notification.data.day || '';
  e.notification.close();
  e.waitUntil(pages().then(function (l) {
    if (l.length) { l[0].postMessage({ type: 'open', day: day }); return l[0].focus(); }
    return self.clients.openWindow('./' + (day ? '#day-' + day : ''));
  }));
});
