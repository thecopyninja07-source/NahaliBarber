// frontend/src/components/ServiceWorkerRegistration.tsx
// Service Worker Registration

'use client';

import { useEffect } from 'react';

export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      const isDev = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

      if (isDev) {
        // In dev mode: unregister any existing SW and clear all caches.
        // Turbopack changes chunk hashes on every rebuild — a SW that caches
        // them causes persistent ChunkLoadError after every code edit.
        navigator.serviceWorker.getRegistrations().then((registrations) => {
          for (const reg of registrations) {
            reg.unregister();
          }
        });
        caches.keys().then((names) => {
          for (const name of names) caches.delete(name);
        });
        return;
      }

      // Production: register the SW normally
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          console.log('✅ Service Worker registered:', registration);
        })
        .catch((error) => {
          console.log('❌ Service Worker registration failed:', error);
        });
    }
  }, []);

  return null;
}