/* IgnitionAI Progressive Web App Service Worker */
const CACHE_VERSION = 'v1';
const STATIC_CACHE = `ignition-static-${CACHE_VERSION}`;
const PAGES_CACHE = `ignition-pages-${CACHE_VERSION}`;
const RUNTIME_CACHE = `ignition-runtime-${CACHE_VERSION}`;
const ACTIVE_CACHES = new Set([STATIC_CACHE, PAGES_CACHE, RUNTIME_CACHE]);

const PRECACHE_URLS = [
  '/offline',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/favicon.svg',
  '/llms.txt',
];

const IMMUTABLE_PATTERN =
  /\/_next\/static\/|\/fonts\/|\/icons\/|\.(?:jepa|onnx|wasm|glb|woff2?|ttf)$/i;

const VIDEO_PATTERN = /\/videos\/|\.(?:mp4|webm|mov)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('ignition-') && !ACTIVE_CACHES.has(key))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isCacheableResponse(response) {
  return Boolean(response && response.ok && response.status === 200 && response.type === 'basic');
}

async function networkFirstPage(request) {
  const cache = await caches.open(PAGES_CACHE);
  try {
    const response = await fetch(request);
    if (isCacheableResponse(response)) {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    const offline = await caches.match('/offline');
    if (offline) return offline;
    return new Response('Offline — please reconnect to load IgnitionAI.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    cache.put(request, response.clone());
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((response) => {
      if (isCacheableResponse(response)) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  if (cached) {
    return cached;
  }
  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;
  return Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.headers.has('range') || VIDEO_PATTERN.test(url.pathname)) return;
  if (url.pathname === '/sw.js') return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(request));
    return;
  }

  if (IMMUTABLE_PATTERN.test(url.pathname)) {
    event.respondWith(cacheFirstAsset(request));
    return;
  }

  if (
    url.pathname.startsWith('/demos/') ||
    url.pathname.startsWith('/images/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/llms.txt'
  ) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
