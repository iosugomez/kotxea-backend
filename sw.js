// Service Worker para Kotxea PWA
// Cachea archivos estaticos para funcionamiento offline
// Las peticiones a la API SIEMPRE van a red

const CACHE_NAME = 'kotxea-cache-v3';

// Obtener el path base desde el scope del Service Worker
// Si la app esta en /kotxea-backend/, el scope es /kotxea-backend/
const SW_SCOPE = self.registration.scope;

const STATIC_ASSETS = [
  SW_SCOPE,
  SW_SCOPE + 'index.html',
  SW_SCOPE + 'manifest.json',
  SW_SCOPE + 'icons/icon-192.png',
  SW_SCOPE + 'icons/icon-512.png',
  SW_SCOPE + 'icons/icon-apple.png',
  SW_SCOPE + 'icons/icon-favicon.ico'
];

// ===== INSTALACION: precarga archivos estaticos =====
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    }).catch((err) => {
      // Si falla la precarga, el SW aun se instala
      console.log('SW install: some assets not cached', err);
    })
  );
  // Forzar activacion inmediata
  self.skipWaiting();
});

// ===== ACTIVACION: limpia caches viejos =====
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
      );
    })
  );
  // Tomar control inmediato de las paginas abiertas
  self.clients.claim();
});

// ===== FETCH: estrategia inteligente =====
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // La API nunca se cachea: sus respuestas contienen datos compartidos.
  const apiPath = new URL('api/', SW_SCOPE).pathname;
  if (url.origin === self.location.origin && url.pathname.startsWith(apiPath)) {
    event.respondWith(
      fetch(event.request).catch(() => {
        // Si no hay red, devolver respuesta vacia de error
        return new Response(JSON.stringify({ error: 'Sin conexion' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    return;
  }

  // La pagina principal (HTML): red-first para que los cambios lleguen sin tocar el SW
  if (event.request.mode === 'navigate' || url.pathname.endsWith('index.html')) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }).then((response) => {
        // Actualizar la cache con la version fresca
        if (response && response.status === 200 && response.type === 'basic') {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      }).catch(() => {
        // Sin red: servir la version cacheada
        return caches.match(event.request).then((cached) => cached || caches.match(SW_SCOPE + 'index.html'));
      })
    );
    return;
  }

  // Otros archivos estaticos (manifest, iconos): cache-first con fallback a red
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        // Solo cachear respuestas validas y del mismo origen
        if (response && response.status === 200 && response.type === 'basic') {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      });
    }).catch(() => {
      // Si todo falla, servir la pagina principal para rutas SPA
      return caches.match(SW_SCOPE + 'index.html');
    })
  );
});
