const CACHE_NAME = 'tablegat-pwa-v20';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css?v=4',
  '/app.js?v=4',
  '/manifest.json?v=3',
  '/favicon.ico?v=3',
  '/icons/moys-logo.png',
  '/icons/moys-icon-180.png',
  '/icons/moys-icon-192.png',
  '/icons/moys-icon-512.png',
  '/icons/moys-icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // NEVER cache API requests or authenticated private files
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

// Background Web Push + Phone App Icon Badge (works even when app is completely closed!)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'بوابة التبليغات والكتب الرسمية',
    body: 'لديك تبليغ أو رسالة جديدة.',
    url: '/',
    tag: 'tablegat-push',
    unread_count: 1
  };
  try {
    if (event.data) {
      payload = { ...payload, ...event.data.json() };
    }
  } catch {
    if (event.data) payload.body = event.data.text();
  }

  const tasks = [];

  // Set numeric badge on the installed Phone / Desktop App Icon
  if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
    const count = Number(payload.unread_count || 1);
    tasks.push(self.navigator.setAppBadge(count).catch(() => {}));
  }

  // Display OS-level notification banner on phone lock screen & notification shade
  tasks.push(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icons/moys-icon-192.png',
      badge: '/icons/moys-icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      vibrate: [200, 100, 200],
      tag: payload.tag || 'tablegat-push',
      renotify: true,
      data: { url: payload.url || '/' }
    })
  );

  event.waitUntil(Promise.all(tasks));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
