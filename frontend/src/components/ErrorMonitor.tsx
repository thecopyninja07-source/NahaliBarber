// frontend/src/components/ErrorMonitor.tsx
// Mounts once in the root layout to install global window.onerror +
// unhandledrejection handlers that auto-report to the backend.

'use client';

import { useEffect } from 'react';
import { installGlobalHandlers } from '@/lib/errorLogger';

export default function ErrorMonitor() {
  useEffect(() => {
    installGlobalHandlers();
  }, []);

  return null; // renders nothing — side-effect only
}
