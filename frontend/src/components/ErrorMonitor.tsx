// frontend/src/components/ErrorMonitor.tsx
// Mounts once in the root layout to install global window.onerror +
// unhandledrejection handlers, and the watcher that reports failed API calls,
// so both crashes and broken requests reach the backend.

'use client';

import { useEffect } from 'react';
import { installGlobalHandlers, installFetchMonitor } from '@/lib/errorLogger';

export default function ErrorMonitor() {
  useEffect(() => {
    installGlobalHandlers();
    installFetchMonitor();
  }, []);

  return null; // renders nothing — side-effect only
}
