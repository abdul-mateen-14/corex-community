/* =====================================================================
 * COREX Terminal — sw.js (root scope service worker)
 * ---------------------------------------------------------------------
 * Installed PWA support + the receive side of CoreX push alerts:
 *   - iOS 16.4+/Android/desktop: an installed PWA with this SW may
 *     subscribe to web push from the chart Alerts panel.
 *   - Alert payloads are end-to-end encrypted by the browser
 *     (RFC 8291 aes128gcm) — this relay cloud only ever forwards
 *     opaque ciphertext and cannot read alert content.
 *
 * Caching policy (kept deliberately boring on purpose):
 *   - navigations: network-first (a trade terminal must never show a
 *     stale page; cache is only the offline fallback)
 *   - static assets: stale-while-revalidate (all versioned assets carry
 *     ?v= stamps, so a new deploy is always a new URL)
 *   - /api/* and cross-origin: never touched
 * ===================================================================== */
'use strict';

const CACHE = 'corex-pwa-v1';

self.addEventListener('install', function () {
  // No precache — the network-first navigation policy is the offline
  // story (first visit caches pages as it goes). Activate immediately.
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
      await self.clients.claim();
    } catch (e) { /* storage unavailable — SW still works for push */ }
  })());
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data — never cached

  if (req.mode === 'navigate') {
    event.respondWith((async function () {
      try {
        return await fetch(req);
      } catch (err) {
        try {
          const c = await caches.open(CACHE);
          return (await c.match(req, { ignoreSearch: false }))
            || (await c.match('/')) || Response.error();
        } catch (e) { return Response.error(); }
      }
    })());
    return;
  }

  // Static asset — stale-while-revalidate.
  event.respondWith((async function () {
    let c;
    try { c = await caches.open(CACHE); } catch (e) { return fetch(req); }
    const hit = await c.match(req);
    const net = fetch(req).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
        // v52.9 InfinityFree hardening: the hosting security layer answers
        // some requests with a 200 text/html challenge interstitial. Never
        // let one of those enter the asset cache — a poisoned entry would
        // serve that HTML as the asset until the next revalidation.
        let ct = '';
        try { ct = (res.headers.get('content-type') || '').toLowerCase(); } catch (e) {}
        if (ct.indexOf('text/html') === -1) c.put(req, res.clone()).catch(function () {});
      }
      return res;
    }).catch(function () { return hit || Response.error(); });
    return hit || net;
  })());
});

/* ------------------------- push notifications ------------------------- */

self.addEventListener('push', function (event) {
  let data = {};
  try { data = event.data ? event.data.json() : {}; }
  catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  const title = (data && data.title) || 'CoreX';
  event.waitUntil(self.registration.showNotification(title, {
    body: (data && data.body) || '',
    icon: (data && data.icon) || '/assets/img/corex-192.png',
    badge: '/assets/img/corex-192.png',
    tag: (data && data.tag) || 'corex-alert',
    renotify: !!(data && data.tag),
    data: { url: (data && data.url) || '/' }
  }).catch(function () { /* notification manager unavailable */ }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async function () {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      try { if (c.url === url && 'focus' in c) return c.focus(); } catch (e) { /* ignore */ }
    }
    for (let i = 0; i < list.length; i++) {
      if ('focus' in list[i]) { try { await list[i].focus(); } catch (e) { /* ignore */ } return; }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  })());
});
