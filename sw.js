'use strict';
const SCOPE_KEY = encodeURIComponent(new URL(self.registration.scope).pathname);
const CACHE = 'task-challenge-app-' + SCOPE_KEY + '-243ec9774ea59fad';
const SCANNER_CACHE = 'task-challenge-scanner-' + SCOPE_KEY + '-aaad4f00f737573f';
const SCANNER_HASHES = JSON.parse('{"vision-bundle.mjs":"40f4123dfcd75cfa58add046919cc6f52fde66f009ff582997c09ba54c6ba27c","scan-wasm.js":"927def7b465c51b86e4b3060f93646aca4e27121f4b8fc0483786e407ea9cf1f","scan-wasm.wasm":"3821ea9b1f7fb8c549ef2a064ef5c85750bf375c545a49fd6eea0df44a95f1f4","room-detector.tflite":"4b59100025bea1235a84c1038879a6cccc9f6c49f5e41144e91e74d99e780993"}');
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];
const URLs = FILES.map(file => new URL(file, self.registration.scope).href);
// Load the recognition software on demand. Photos never enter this cache.
const MODULE_URL = new URL('room-scan.mjs', self.registration.scope).href;
const SCANNER = Object.keys(SCANNER_HASHES)
  .map(file => new URL(file, self.registration.scope).href);
function ownedCache(name) { return name.startsWith('task-challenge-app-') || name.startsWith('task-challenge-scanner-'); }
function ownedURL(url) { return URLs.includes(url) || url === MODULE_URL || SCANNER.includes(url); }
async function scopedCaches() {
  const names = [];
  for (const name of await caches.keys()) {
    if (!ownedCache(name)) continue;
    const entries = await (await caches.open(name)).keys();
    if (entries.some(request => ownedURL(request.url))) names.push(name);
  }
  return names;
}
async function clearOldScope(name) {
  const cache = await caches.open(name);
  for (const request of await cache.keys()) {
    if (ownedURL(request.url)) await cache.delete(request);
  }
  if (!(await cache.keys()).length) await caches.delete(name);
}
async function verified(response, url) {
  if (!response || !response.ok || response.redirected) return false;
  const bytes = await response.clone().arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  return hex === SCANNER_HASHES[url.slice(url.lastIndexOf('/') + 1)];
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES);
    // Existing scanner users get the new small client with this app update.
    // Fresh installs still fetch no scanner code until a photo is chosen.
    for (const name of await scopedCaches()) {
      if (name !== CACHE && await (await caches.open(name)).match(MODULE_URL)) {
        await cache.add(new Request(MODULE_URL, { cache: 'reload' }));
        break;
      }
    }
  })());
  // An update waits until the old app closes. It never reloads an active round.
});
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'APPLY_UPDATE') {
    event.waitUntil(self.skipWaiting());
  }
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await scopedCaches();
    const previous = keys.filter(name => ownedCache(name) && name !== CACHE && name !== SCANNER_CACHE);
    let scanner = null;
    for (const url of SCANNER) {
      if (keys.includes(SCANNER_CACHE) && await (await caches.open(SCANNER_CACHE)).match(url)) continue;
      for (const name of previous) {
        try {
          const response = await (await caches.open(name)).match(url);
          if (await verified(response, url)) {
            if (!scanner) scanner = await caches.open(SCANNER_CACHE);
            await scanner.put(url, response);
            break;
          }
        } catch { /* A missing or evicted asset can be downloaded on the next scan. */ }
      }
    }
    await Promise.all(previous.map(clearOldScope));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  url.search = '';
  url.hash = '';
  const scannerFile = SCANNER.includes(url.href);
  if (!URLs.includes(url.href) && url.href !== MODULE_URL && !scannerFile) return;
  event.respondWith(caches.open(scannerFile ? SCANNER_CACHE : CACHE).then(async cache => {
    const saved = await cache.match(url.href);
    if (saved) return saved;
    const response = await fetch(event.request);
    if (scannerFile && response.ok && !await verified(response, url.href)) return new Response('Scanner files are updating. Please try again.', { status: 502 });
    if ((scannerFile || url.href === MODULE_URL) && response.ok && !response.redirected) {
      try { await cache.put(url.href, response.clone()); } catch { /* Online scans also work when storage is full. */ }
    }
    return response;
  }));
});
