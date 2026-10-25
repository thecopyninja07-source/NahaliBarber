// frontend/src/components/ServiceWorkerRegistration.tsx
// Service Worker Registration

'use client';

import { useEffect } from 'react';
import { ensureServiceWorker } from '@/lib/pwa';

/**
 * Registers the worker that carries push and the offline shell.
 *
 * It waits for the page's own load, and then for an idle moment, because on a
 * phone the registration is not free: the worker's install caches the shell —
 * the document again, the manifest and both icons — and that download competes
 * for the same link the landing page is still painting from.
 *
 * Nothing is lost by waiting. A portal page that needs the worker for push
 * calls ensureServiceWorker() itself before subscribing, and the offline shell
 * only matters to a navigation made after this one.
 */
export default function ServiceWorkerRegistration() {
  useEffect(() => {
    let cancelled = false;

    const register = () => {
      if (cancelled) return;
      // Registered in BOTH dev and production. Dev used to unregister every
      // worker "to avoid stale chunk caching", but sw.js now decides for itself:
      // on a local/LAN origin it never precaches and never intercepts a request,
      // so it cannot serve a stale chunk. Skipping registration in dev left
      // `navigator.serviceWorker.ready` pending forever, which hung the push
      // "Enable notifications" button.
      void ensureServiceWorker()
        .then((registration) => {
          if (!registration) {
            console.log('⚠️ Service Worker not active (unsupported or timed out)');
            return;
          }
          console.log('✅ Service Worker ready:', registration);
          // Dev: request an update check on every load. Browsers otherwise
          // throttle these (up to 24h), so an edited sw.js — say, a caching fix
          // — could sit unapplied for a day while the old worker keeps
          // controlling the page.
          if (process.env.NODE_ENV !== 'production') {
            registration.update().catch(() => {});
          }
        })
        .catch((error) => {
          console.log('❌ Service Worker registration failed:', error);
        });
    };

    const whenIdle = () => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(register, { timeout: 2000 });
      } else {
        window.setTimeout(register, 300);
      }
    };

    // `load` has already fired by the time this effect runs on a fast, cached
    // visit, and waiting for the next one would mean never registering.
    if (document.readyState === 'complete') {
      whenIdle();
      return () => {
        cancelled = true;
      };
    }

    window.addEventListener('load', whenIdle, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener('load', whenIdle);
    };
  }, []);

  return null;
}