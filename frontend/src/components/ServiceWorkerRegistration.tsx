// frontend/src/components/ServiceWorkerRegistration.tsx
// Service Worker Registration

'use client';

import { useEffect } from 'react';
import { ensureServiceWorker } from '@/lib/pwa';

export default function ServiceWorkerRegistration() {
  useEffect(() => {
    // Register the worker in BOTH dev and production.
    //
    // Dev used to unregister every worker "to avoid stale chunk caching", but
    // sw.js now decides for itself: on a local/LAN origin it never precaches and
    // never intercepts a request, so it cannot serve a stale chunk. Skipping
    // registration in dev left `navigator.serviceWorker.ready` pending forever,
    // which hung the push "Enable notifications" button — and push can only be
    // exercised locally when a worker is actually present.
    void ensureServiceWorker()
      .then((registration) => {
        if (!registration) {
          console.log('⚠️ Service Worker not active (unsupported or timed out)');
          return;
        }
        console.log('✅ Service Worker ready:', registration);
        // Dev: request an update check on every load. Browsers otherwise throttle
        // these (up to 24h), so an edited sw.js — say, a caching fix — could sit
        // unapplied for a day while the old worker keeps controlling the page.
        if (process.env.NODE_ENV !== 'production') {
          registration.update().catch(() => {});
        }
      })
      .catch((error) => {
        console.log('❌ Service Worker registration failed:', error);
      });
  }, []);

  return null;
}