// frontend/public/sw.js
// Service Worker for Push Notifications (FIXED)

// ============================================
// INSTALL & ACTIVATE
// ============================================

// Bumped to v4: the old name may still hold Turbopack chunks cached by an
// earlier worker during a dev session. A new name purges them on next activate.
const CACHE_NAME = 'yourshop-v4';
// Shown for a navigation that was never visited while offline. Precache it so
// the very first offline visit already has something real to show.
const OFFLINE_URL = '/offline.html';
const urlsToCache = [
  '/',
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
];

// ── Development vs production ───────────────────────────────────────────────
// Decided from the WORKER'S OWN location, not from individual request URLs. The
// dev server may be reached as localhost, 127.0.0.1, ::1 or a private LAN
// address (testing on a phone); production is always HTTPS on a real domain.
// Getting this wrong is exactly what makes a worker cache part of the app and
// serve a stale chunk after a rebuild (ChunkLoadError).
function isPrivateHost(host) {
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

const IS_DEV =
  self.location.protocol !== 'https:' || isPrivateHost(self.location.hostname);

// Install event - cache assets
self.addEventListener('install', (event) => {
  console.log('✅ Service Worker installed');
  if (IS_DEV) {
    // No precache in dev: the shell HTML embeds chunk hashes that change on
    // every rebuild, so a cached copy goes stale immediately.
    console.log('🛠️ dev: skipping offline precache');
  } else {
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
  }
  self.skipWaiting();
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  console.log('✅ Service Worker activated');
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          // In dev every cache is dropped — including a previous worker's — so a
          // stale chunk can never survive a rebuild.
          if (IS_DEV || cacheName !== CACHE_NAME) {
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
// the action buttons and the empty-body fallback below render in the user's
// language instead of always English. Falls back to English when lang is
// missing. (The buttons only appear on Android/desktop Chrome — iOS ignores
// notification actions, but still uses the fallback text.)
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

  // Show the notification.
  //
  // Platforms silently ignore options they don't implement, so nothing below
  // branches per OS — but every option is annotated with where it actually
  // lands, so the code never implies support it doesn't have.
  const options = {
    body: data.body || ui.fallback,
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    // Deliberately NO `sound:` option. No shipping browser plays a custom file
    // from here — Chrome, Firefox and iOS all use the OS notification sound —
    // so the old `/notification-sound.wav` value never did anything.

    // Android only — desktop Chrome and iOS ignore it.
    vibrate: [200, 100, 200],
    data: {
      url: data.url || '/',
      type: data.type || 'system',
      lang: data.lang || 'en'
    },
    // Rendered as buttons on Android/desktop Chrome. iOS (WebKit) does not
    // implement notification actions: it shows a plain notification, and
    // tapping it opens `data.url` via notificationclick below.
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
    // Keeps the notification on screen until dismissed — desktop Chrome only;
    // Android and iOS ignore it.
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
// OFFLINE FALLBACK
// ============================================

/**
 * Last resort for a navigation the cache cannot answer: the precached offline
 * page, or — if even that is missing (install precache failed) — an inline
 * equivalent. Deliberately returns HTML, never the empty 503 this used to be,
 * so the user always lands somewhere they can act.
 */
async function offlinePage() {
  const cached = await caches.match(OFFLINE_URL);
  if (cached) return cached;

  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Offline</title>' +
      '<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0b1220;color:#e6ecf7;' +
      'font:15px/1.6 system-ui,sans-serif;text-align:center;padding:24px">' +
      '<div><h1 style="font-size:18px;margin:0 0 8px">You are offline</h1>' +
      '<p style="margin:0 0 20px;opacity:.75">Reconnect to the internet and try again.</p>' +
      '<button onclick="location.reload()" style="border:0;border-radius:12px;padding:10px 18px;' +
      'background:#2563eb;color:#fff;font:inherit;font-weight:600;cursor:pointer">Try again</button></div></body>',
    { status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

// ============================================
// ✅ FIXED: FETCH EVENT - Skip non-HTTP/HTTPS requests
// ============================================

self.addEventListener('fetch', (event) => {
  // 🛠️ In dev the worker still exists (push needs it registered and active)
  // but it must never touch the network stack: not one request is intercepted.
  // Turbopack rewrites chunk filenames on every rebuild, so anything served
  // from a cache here comes back as a ChunkLoadError on the next reload.
  // Passing straight through is the only safe dev behaviour.
  if (IS_DEV) return;

  const request = event.request;

  // ✅ Skip non-HTTP/HTTPS requests (chrome-extension, file, blob, etc.)
  if (!request.url.startsWith('http://') && !request.url.startsWith('https://')) {
    return;
  }

  // Only handle GETs
  if (request.method !== 'GET') return;

  // ⛔ The API and the realtime stream are NEVER intercepted.
  //
  //   · `/api/v1/events` is an endless SSE stream. Wrapping it in
  //     fetch(request).then(...) leaves that promise unresolved for the life of
  //     the tab and pins one of the browser's six connections to the API origin,
  //     so every later API call queues behind it and never comes back.
  //   · API responses are per-user (appointments, messages, notifications) and
  //     arrived with the caller's token; caching them grows Cache Storage
  //     without bound and leaves one user's data on the device after logout.
  //
  // Returning without respondWith() hands the request straight to the browser
  // as a plain network call — no interception, no wrapping, no cache.
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/') || request.url.includes('/api/v1/events')) return;

  // Anything that is not the app's own origin (the API host, uploaded avatars…)
  // is passed through for the same two reasons.
  if (url.origin !== self.location.origin) return;

  // ⛔ Next.js router payloads are NEVER intercepted either.
  //
  //   An App Router navigation or prefetch is an ordinary GET to the same URL
  //   with `RSC: 1` (plus `?_rsc=` / `Next-Router-Prefetch: 1`), carrying a
  //   serialised payload rather than a static asset. Left unhandled it fell
  //   into the cache-first branch below, so a payload could be served — and
  //   replayed to a different session — long after the server had moved on.
  if (
    request.headers.get('RSC') === '1' ||
    request.headers.get('Next-Router-Prefetch') === '1' ||
    url.searchParams.has('_rsc')
  ) return;

  // Next.js build artifacts (_next/*) — network-first with offline fallback.
  if (request.url.includes('/_next/')) {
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
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(async () => {
          // This page was visited before → hand back the copy we cached.
          const cached = await caches.match(request);
          if (cached) return cached;

          // Never visited while offline (first visit, or cache purged).
          // A bare "Offline" string — the old behaviour — left the user on a
          // dead end with no way back into the app; the offline page at least
          // explains the situation and offers a retry.
          return offlinePage();
        })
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