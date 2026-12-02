// Offline-capable shell with network-first HTML navigation and self-healing cache
const CACHE = 'artex-control-v31';
const PRECACHE = ['/manifest.json', '/artex-logo.png', '/artex-icon-192.png', '/artex-icon-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      try {
        const rootRes = await fetch('/', { cache: 'no-store' });
        if (rootRes && rootRes.ok) await c.put('/', rootRes);
      } catch {
        /* ignore offline install */
      }
      for (const url of PRECACHE) {
        try {
          const r = await fetch(url, { cache: 'no-cache' });
          if (r && r.ok) await c.put(url, r);
        } catch {
          /* ignore */
        }
      }
    })
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // 1. HTML Navigation requests: ALWAYS fetch fresh from network (no-store) so chunk hashes never mismatch
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    e.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put('/', clone));
          }
          return res;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match('/')))
    );
    return;
  }

  // 2. Static Next.js hashed assets: only cache 200 OK responses (never cache 404s!)
  if (url.pathname.startsWith('/_next/static/')) {
    e.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(req, clone));
          }
          return res;
        });
      })
    );
    return;
  }

  // 3. Other local assets (icons, logo, manifest)
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
