/* Service Worker PortalKelasDigital PRO
   - Shell statis: cache-first (aplikasi terbuka instan & tetap tampil saat offline)
   - config.js: jaringan dulu (URL backend baru langsung terbaca)
   - Panggilan ke Google Apps Script (POST) TIDAK pernah di-cache
   Naikkan VERSI setiap mengubah berkas statis agar HP mengambil versi baru. */
const VERSI = 'pkd-v3.0.0';
const SHELL = ['./', './index.html', './css/style.css', './js/config.js', './js/app.js', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSI).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSI).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'script.google.com' || url.hostname.endsWith('googleusercontent.com')) return;
  if (url.origin === location.origin) {
    if (url.pathname.endsWith('/config.js')) {
      e.respondWith(fetch(req).then((r) => { const cp = r.clone(); caches.open(VERSI).then((c) => c.put(req, cp)); return r; }).catch(() => caches.match(req)));
      return;
    }
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(VERSI).then((c) => c.put(req, cp)); } return r; }).catch(() => caches.match('./index.html'))));
    return;
  }
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.open(VERSI).then((c) => c.match(req).then((hit) => { const net = fetch(req).then((r) => { c.put(req, r.clone()); return r; }).catch(() => hit); return hit || net; })));
  }
});
