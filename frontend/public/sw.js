// frontend/public/sw.js
// Service Worker for Push Notifications (FIXED)

// ============================================
// INSTALL & ACTIVATE
// ============================================

const CACHE_NAME = 'yourshop-v2';
const urlsToCache = [
  '/',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/notification-sound.wav',
];

// Install event - cache assets
self.addEventListener('install', (event) => {
  console.log('✅ Service Worker installed');
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => {
        console.log('📦 Caching assets');
        return cache.addAll(urlsToCache);
      })
      .catch((error) => {
        console.error('❌ Cache error:', error);
      })
  );
  self.skipWaiting();
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  console.log('✅ Service Worker activated');
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            console.log('🗑️ Removing old cache:', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// ============================================
// PUSH EVENT - Receive and show notification
// ============================================

// The backend sends `lang` in the push payload (the recipient's language), so
// the action buttons and fallback texts below render in the user's language
// instead of always English. Falls back to English when lang is missing.
const NOTIF_UI = {
  en: { fallback: 'You have a new notification', view: 'View', dismiss: 'Dismiss' },
  fr: { fallback: 'Vous avez une nouvelle notification', view: 'Voir', dismiss: 'Fermer' },
  ar: { fallback: 'لديك إشعار جديد', view: 'عرض', dismiss: 'إغلاق' },
};

function notifUi(lang) {
  return NOTIF_UI[lang] || NOTIF_UI.en;
}

self.addEventListener('push', (event) => {
  console.log('📤 Push event received');

  let data = {
    title: 'Your Shop Name',
    body: '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    url: '/',
    type: 'system',
    lang: 'en'
  };

  // Parse the push data
  if (event.data) {
    try {
      const parsedData = event.data.json();
      data = { ...data, ...parsedData };
      console.log('📨 Push data:', data);
    } catch (error) {
      console.error('❌ Failed to parse push data:', error);
      // Try as text
      try {
        const textData = event.data.text();
        data.body = textData;
      } catch (e) {
        console.error('❌ Failed to read push data:', e);
      }
    }
  } else {
    console.log('📭 Push event has no data');
  }

  const ui = notifUi(data.lang);

  // Show the notification
  const options = {
    body: data.body || ui.fallback,
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    // Custom chime — honored by Safari/iOS (and the spec). Chrome/Android
    // ignore the custom file and play their system sound instead.
    sound: '/notification-sound.wav',
    vibrate: [200, 100, 200],
    data: {
      url: data.url || '/',
      type: data.type || 'system',
      lang: data.lang || 'en'
    },
    actions: [
      {
        action: 'open',
        title: ui.view
      },
      {
        action: 'dismiss',
        title: ui.dismiss
      }
    ],
    requireInteraction: true,
    tag: data.type + '-' + Date.now(),
    renotify: true,
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'Your Shop Name', options)
      .then(() => {
        console.log('✅ Notification shown');
      })
      .catch((error) => {
        console.error('❌ Failed to show notification:', error);
      })
  );
});

// ============================================
// NOTIFICATION CLICK EVENT
// ============================================

self.addEventListener('notificationclick', (event) => {
  console.log('🖱️ Notification clicked:', event.notification);

  // Close the notification
  event.notification.close();

  // Handle action
  if (event.action === 'dismiss') {
    console.log('👋 Notification dismissed');
    return;
  }

  // Get the URL from notification data
  // The stored url is relative (e.g. '/client/appointments') — resolve it against
  // the SW scope so it matches the absolute client.url for tab-focusing.
  const url = new URL(event.notification.data?.url || '/', self.registration.scope).href;
  const type = event.notification.data?.type || 'system';

  console.log(`🔗 Opening URL: ${url} (type: ${type})`);

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        // 1) A tab is already open AT this exact URL → just focus it.
        for (const client of clientList) {
          if (client.url === url && 'focus' in client) {
            console.log('🔄 Focusing existing tab at target URL:', url);
            return client.focus();
          }
        }
        // 2) An app tab is open somewhere (same origin) → focus it and
        //    navigate it to the notification's page (no duplicate tabs).
        const appClient = clientList.find((c) => {
          try {
            return new URL(c.url).origin === new URL(self.registration.scope).origin;
          } catch {
            return false;
          }
        });
        if (appClient) {
          console.log('🎯 Navigating existing app tab to:', url);
          if ('navigate' in appClient) {
            return appClient
              .navigate(url)
              .then(() => appClient.focus())
              .catch(() => ('focus' in appClient ? appClient.focus() : null));
          }
          if ('focus' in appClient) return appClient.focus();
        }
        // 3) No app tab open → open a new window.
        if (clients.openWindow) {
          console.log('🆕 Opening new tab:', url);
          return clients.openWindow(url);
        }
      })
      .catch((error) => {
        console.error('❌ Failed to handle notification click:', error);
      })
  );
});

// ============================================
// ✅ FIXED: FETCH EVENT - Skip non-HTTP/HTTPS requests
// ============================================

self.addEventListener('fetch', (event) => {
  const request = event.request;

  // ✅ Skip non-HTTP/HTTPS requests (chrome-extension, file, blob, etc.)
  if (!request.url.startsWith('http://') && !request.url.startsWith('https://')) {
    return;
  }

  // Only handle GETs
  if (request.method !== 'GET') return;

  // Detect dev mode: Turbopack uses /_next/static/chunks/ with hashed filenames
  // that change on every rebuild. Caching these causes ChunkLoadError.
  const isDev = request.url.includes('localhost') || request.url.includes('127.0.0.1');

  // Next.js build artifacts (_next/*) — In dev, NEVER cache (network-only).
  // In production, network-first with offline fallback.
  if (request.url.includes('/_next/')) {
    if (isDev) {
      // Dev mode: always fetch fresh — chunk hashes change on every rebuild
      event.respondWith(fetch(request));
      return;
    }
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then(
            (cached) =>
              cached ||
              new Response('Offline', {
                status: 503,
                statusText: 'Service Unavailable',
              })
          )
        )
    );
    return;
  }

  // Network-first for page navigations: always serve fresh HTML when online,
  // fall back to the cached shell only when offline.
  // In dev mode, skip caching HTML to avoid stale chunk references.
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (!isDev) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then(
            (cached) =>
              cached ||
              new Response('Offline', {
                status: 503,
                statusText: 'Service Unavailable',
              })
          )
        )
    );
    return;
  }

  // API requests: ALWAYS network-first when online. The app is real-time now
  // (SSE push), so the server is the source of truth — a cache-first strategy
  // would serve stale data on the first push after a change. Fall back to the
  // cache only when offline (keeps the PWA usable).
  if (request.url.includes('/api/')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then(
            (cached) =>
              cached ||
              new Response('Offline', {
                status: 503,
                statusText: 'Service Unavailable',
              })
          )
        )
    );
    return;
  }

  // Cache-first for the remaining static assets, refreshed in the background.
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          cached ||
          new Response('Offline', {
            status: 503,
            statusText: 'Service Unavailable',
          })
        );
      return cached || networkFetch;
    })
  );
});

// ============================================
// MESSAGE EVENT - Handle messages from client
// ============================================

self.addEventListener('message', (event) => {
  console.log('💬 Message from client:', event.data);
  
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// ============================================
// ERROR HANDLING
// ============================================

self.addEventListener('error', (event) => {
  console.error('❌ Service Worker error:', event.message);
});

self.addEventListener('unhandledrejection', (event) => {
  console.error('❌ Service Worker unhandled rejection:', event.reason);
});

// ============================================
// LOG
// ============================================

console.log('✅ Service Worker loaded successfully');