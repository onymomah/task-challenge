'use strict';
const CACHE = 'task-challenge-app-fd316e4b145043e4';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];
const URLs = FILES.map(file => new URL(file, self.registration.scope).href);
// Load the recognition software on demand. Photos never enter this cache.
const SCANNER = ['room-scan.mjs','vision-bundle.mjs','scan-wasm.js','scan-wasm.wasm','room-detector.tflite']
  .map(file => new URL(file, self.registration.scope).href);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)));
  // An update waits until the old app closes. It never reloads an active round.
});
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'APPLY_UPDATE') {
    event.waitUntil(self.skipWaiting());
  }
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('task-challenge-app-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  url.search = '';
  url.hash = '';
  const scannerFile = SCANNER.includes(url.href);
  if (!URLs.includes(url.href) && !scannerFile) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const saved = await cache.match(url.href);
    if (saved) return saved;
    const response = await fetch(event.request);
    if (scannerFile && response.ok && !response.redirected) {
      try { await cache.put(url.href, response.clone()); } catch { /* Online scans also work when storage is full. */ }
    }
    return response;
  }));
});
