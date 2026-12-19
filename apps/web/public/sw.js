/*
 * SGK Growth Partner service worker (GP PRM Phase 1, installable app).
 * Deliberately small: pages and API answers are NEVER cached, because they hold personal and KYC data and must always
 * be current. It only keeps a tiny offline page, shown when a page cannot be reached at all.
 */
const CACHE = 'sgk-shell-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/icons/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only full page loads get the offline fallback; everything else (API calls, files, scripts) goes straight to the network.
  if (req.mode !== 'navigate' || req.method !== 'GET') return;
  event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
});
