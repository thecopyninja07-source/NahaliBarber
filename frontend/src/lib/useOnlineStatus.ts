'use client';

import { useSyncExternalStore } from 'react';
import { isOnline, onConnectivityChange, queueSize, flushQueue } from './offlineQueue';

// useSyncExternalStore avoids tearing across concurrent renders
const emptySubscribe = () => () => {};

export function useOnlineStatus() {
  const online = useSyncExternalStore(
    onConnectivityChange,
    () => isOnline(),
    () => true // SSR default
  );

  const pendingCount = queueSize();

  return {
    online,
    pendingCount,
    flush: flushQueue,
  };
}
