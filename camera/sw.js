const C = 'stillwell-v3';
const FILES = ['./', './index.html', './frame-worker.js', './manifest.webmanifest', './icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const big = e.request.url.includes('/vendor/');
  const fromNet = () => fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); } return r; });
  // the detector files never change: serve them from the cache. Everything else: newest first.
  e.respondWith(big ? caches.match(e.request).then(hit => hit || fromNet()) : fromNet().catch(() => caches.match(e.request)));
});
