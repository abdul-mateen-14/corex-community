/* CoreX Terminal — service worker (browser-notification bridge)
 * -----------------------------------------------------------------
 * PASS-THROUGH ONLY. Every fetch() goes straight to the network and
 * the response is handed back untouched. NOTHING is ever written to
 * or read from Cache Storage — by design, so this worker can never
 * re-serve a stale, corrupted or error response. (The terminal's
 * live-data endpoints also send Cache-Control: no-store themselves.)
 *
 * Why it exists: mobile browsers (Android Chrome) only deliver web
 * notifications through a service worker registration. This worker
 * provides that bridge for price alerts and focuses the terminal
 * window when a notification is tapped.
 */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // pure pass-through — no Cache API, no storage, no rewriting.
  // v52.9 InfinityFree hardening: the hosting security layer (aes.js
  // challenge) can reset or intercept individual requests; without a
  // .catch that rejection surfaces in the console as
  // "sw.js:22 Uncaught (in promise) TypeError: Failed to fetch".
  // Fail that single request quietly instead — the page's own retry
  // and polling logic recovers on its own.
  event.respondWith(
    fetch(event.request).catch(() => Response.error())
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) return c.focus();
      }
      return self.clients.openWindow('./');
    })
  );
});
