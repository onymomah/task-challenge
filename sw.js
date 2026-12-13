'use strict';
const SCOPE_KEY = encodeURIComponent(new URL(self.registration.scope).pathname);
const CACHE = 'task-challenge-app-' + SCOPE_KEY + '-6b07c48606e7d64c';
const SCANNER_CACHE = 'task-challenge-scanner-' + SCOPE_KEY + '-e9c2e20ca4ab63a4';
const SCANNER_HASHES = JSON.parse('{"vision-bundle.mjs":"40f4123dfcd75cfa58add046919cc6f52fde66f009ff582997c09ba54c6ba27c","scan-wasm.js":"927def7b465c51b86e4b3060f93646aca4e27121f4b8fc0483786e407ea9cf1f","scan-wasm.wasm":"3821ea9b1f7fb8c549ef2a064ef5c85750bf375c545a49fd6eea0df44a95f1f4","room-detector.tflite":"4b59100025bea1235a84c1038879a6cccc9f6c49f5e41144e91e74d99e780993","ort.wasm.min.js":"65e09376df69107e881b5c34d2d37aed333a366b6d941073ec518168e269b87d","ort-wasm-simd-threaded.mjs":"30dd851d9c00622940500f71ddd2ff8820c5cb65270816080175b958705385a8","ort-wasm-simd-threaded.wasm":"71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4","room-dfine-nano.onnx":"5dca767237986666c7ba4488c1ae839c2fe5bf0dbfa24c5238840a47eb496578","onnxruntime-LICENSE.txt":"2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c","onnxruntime-ThirdPartyNotices.txt":"e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc"}');
const SCANNER_GROUPS = JSON.parse('{"primary":["ort.wasm.min.js","ort-wasm-simd-threaded.mjs","ort-wasm-simd-threaded.wasm","room-dfine-nano.onnx"],"fallback":["vision-bundle.mjs","scan-wasm.js","scan-wasm.wasm","room-detector.tflite"]}');
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];
const URLs = FILES.map(file => new URL(file, self.registration.scope).href);
// Load the recognition software on demand. Photos never enter this cache.
const MODULE_URL = new URL('room-scan.mjs', self.registration.scope).href;
const SCANNER = Object.keys(SCANNER_HASHES)
  .map(file => new URL(file, self.registration.scope).href);
const RUNTIME_URLS = [...SCANNER_GROUPS.primary, ...SCANNER_GROUPS.fallback]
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
function supportsPrimary() {
  try {
    return WebAssembly.validate(Uint8Array.of(0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11));
  } catch { return false; }
}
async function warmScanner(previous) {
  const scanner = await caches.open(SCANNER_CACHE);
  const ready = new Set();
  const files = [...new Set([...SCANNER_GROUPS.primary, ...SCANNER_GROUPS.fallback])];
  // Keep every matching cached runtime, including an already usable fallback.
  for (const file of files) {
    const url = new URL(file, self.registration.scope).href;
    if (await verified(await scanner.match(url), url)) { ready.add(file); continue; }
    for (const name of previous) {
      const response = await (await caches.open(name)).match(url);
      if (await verified(response, url)) {
        await scanner.put(url, response);
        ready.add(file);
        break;
      }
    }
  }
  const selected = supportsPrimary() ? SCANNER_GROUPS.primary : SCANNER_GROUPS.fallback;
  for (const file of selected) {
    if (ready.has(file)) continue;
    const url = new URL(file, self.registration.scope).href;
    const response = await fetch(new Request(url, { cache: 'reload' }));
    if (!await verified(response, url)) throw new Error('Scanner update could not be verified.');
    await scanner.put(url, response);
  }
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES);
    // Warm only the supported runtime for existing scanner users. If download,
    // verification or storage fails, installation fails and the old app stays.
    // Fresh installs still fetch no scanner code until a photo is chosen.
    const previous = (await scopedCaches()).filter(name => name !== CACHE);
    for (const name of previous) {
      const old = await caches.open(name);
      const entries = await old.keys();
      if (entries.some(request => request.url === MODULE_URL || RUNTIME_URLS.includes(request.url))) {
        await cache.add(new Request(MODULE_URL, { cache: 'reload' }));
        await warmScanner(previous);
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
