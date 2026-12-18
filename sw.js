// Service worker: lets the app open offline.
// Bump CACHE when adding or removing files in SHELL.
const CACHE = 'gp-shell-v2';
const FONTS = 'gp-fonts-v1';
const SHELL = [
  './',
  './index.html',
  './config.js',
  './merge.js',
  './sync.js',
  './manifest.webmanifest',
  './vendor/chart.umd.min.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== FONTS).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Stale-while-revalidate: answer from cache right away, refresh the cache in the background.
async function swr(cacheName, req, fallbackKey) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req, { ignoreSearch: true }) || (fallbackKey && await cache.match(fallbackKey));
  const network = fetch(req)
    .then(res => {
      if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
      return res;
    })
    .catch(() => cached);
  return cached || network;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    e.respondWith(swr(CACHE, req, req.mode === 'navigate' ? './index.html' : null));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(swr(FONTS, req));
  }
  // Everything else (Google sign-in, Drive API) goes straight to the network — never cached.
});
