/**
 * Chess Training Studio — Service Worker
 * - Network-first for HTML/navigation requests (never traps users on stale HTML)
 * - Cache-first for Stockfish WASM and lazy data bundles
 * - Stale-while-revalidate for CSS/JS app shell
 * - Refuses to cache redirected or wrong-MIME responses (prevents proxy/tunnel cache poisoning)
 * - Passes through external API requests directly to network
 */
const CACHE_NAME = 'chess-studio-v6';
const SHELL_URLS = [
  './',
  './index.html',
  './css/styles.css?v=36',
  './css/ios-ui.css?v=13',
  './js/i18n.js?v=3',
  './manifest.json',
  './icons/icon.svg'
];

function isCacheableResponse(req, resp) {
  if (!resp || !resp.ok || resp.redirected || resp.type === 'opaque') {
    return false;
  }
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  const pathname = new URL(req.url).pathname.toLowerCase();
  // Never cache an HTML warning/interstitial page under a JS/CSS/WASM/JSON URL
  if (
    ct.includes('text/html') &&
    (pathname.endsWith('.js') ||
      pathname.endsWith('.mjs') ||
      pathname.endsWith('.css') ||
      pathname.endsWith('.wasm') ||
      pathname.endsWith('.json'))
  ) {
    return false;
  }
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS)).catch(() => {})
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
  if (url.origin !== self.location.origin) return;

  const isNavigate =
    req.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname.toLowerCase().endsWith('.html');

  // 1. HTML / navigation: Network-First with fast 350ms cache fallback on repeat visits
  if (isNavigate) {
    event.respondWith(
      (async () => {
        const cached = (await caches.match(req)) || (await caches.match('./index.html'));
        const netPromise = fetch(req).then((resp) => {
          if (isCacheableResponse(req, resp)) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return resp;
        });

        if (cached) {
          event.waitUntil(netPromise.catch(() => {}));
          return Promise.race([
            netPromise.catch(() => cached),
            new Promise((resolve) => setTimeout(() => resolve(cached), 350))
          ]);
        }

        return netPromise;
      })()
    );
    return;
  }

  // 2. Heavy static assets (Stockfish WASM, lazy data bundles): Cache-First
  const isHeavyStatic =
    url.pathname.includes('/vendor/') ||
    url.pathname.endsWith('.wasm') ||
    url.pathname.endsWith('-data.js');

  if (isHeavyStatic) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (isCacheableResponse(req, resp)) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return resp;
        });
      })
    );
    return;
  }

  // 3. CSS / JS / icons / manifest: Stale-while-revalidate with MIME & redirect safety guard
  event.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req)
        .then((resp) => {
          if (isCacheableResponse(req, resp)) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);
      return cached || net;
    })
  );
});
