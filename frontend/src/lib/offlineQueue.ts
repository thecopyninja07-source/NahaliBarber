/**
 * offlineQueue — Automatically queues failed GET fetches when offline
 * and replays them when the browser comes back online.
 *
 * Rules:
 *  - Only GET requests are queued (mutations like POST/PUT are not retried).
 *  - Max queue size: 20 (oldest dropped first).
 *  - TTL: 5 minutes (stale requests are discarded).
 *  - Queue is drained with staggered delays to avoid thundering herd.
 *  - Safe to call from any module — the queue is a singleton.
 */

interface QueuedRequest {
  url: string;
  init?: RequestInit;
  addedAt: number;
}

const MAX_QUEUE = 20;
const TTL_MS = 5 * 60 * 1000; // 5 minutes
const DRAIN_DELAY_MS = 300; // stagger between replays

let queue: QueuedRequest[] = [];
let draining = false;
let drainTimer: ReturnType<typeof setTimeout> | null = null;
let listeners: Array<() => void> = [];

// ─── Online/offline state ──────────────────────────────────────────────────

let _isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    _isOnline = true;
    notifyListeners();
    drainQueue();
  });

  window.addEventListener('offline', () => {
    _isOnline = false;
    notifyListeners();
  });
}

export function isOnline(): boolean {
  return _isOnline;
}

/** Subscribe to online/offline changes. Returns unsubscribe function. */
export function onConnectivityChange(cb: () => void): () => void {
  listeners.push(cb);
  return () => {
    listeners = listeners.filter((fn) => fn !== cb);
  };
}

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

// ─── Queue management ──────────────────────────────────────────────────────

/**
 * Enqueue a failed GET request for later retry.
 * Returns true if the request was queued, false if it was rejected
 * (POST/PUT, queue full, etc.).
 */
export function enqueue(url: string, init?: RequestInit): boolean {
  const method = (init?.method || 'GET').toUpperCase();
  if (method !== 'GET') return false; // only queue GETs

  // Evict oldest if at capacity
  if (queue.length >= MAX_QUEUE) {
    queue.shift();
  }

  queue.push({ url, init, addedAt: Date.now() });
  return true;
}

/** Number of requests currently queued. */
export function queueSize(): number {
  return queue.length;
}

// ─── Drain logic ───────────────────────────────────────────────────────────

/**
 * Replay queued requests when back online.
 * Staggers them to avoid flooding the server.
 */
async function drainQueue() {
  if (draining || queue.length === 0) return;
  if (!navigator.onLine) return;

  draining = true;

  // Filter out stale requests
  const now = Date.now();
  queue = queue.filter((req) => now - req.addedAt < TTL_MS);

  const pending = [...queue];
  queue = [];

  for (const req of pending) {
    // Check if we went offline again during drain
    if (!navigator.onLine) {
      // Put remaining requests back in the queue
      queue.unshift(...pending.slice(pending.indexOf(req)));
      break;
    }

    try {
      await fetch(req.url, req.init);
    } catch {
      // If it fails again while online, discard (retryWithRetry already tried)
    }

    // Stagger next replay
    if (pending.indexOf(req) < pending.length - 1) {
      await new Promise((r) => {
        drainTimer = setTimeout(r, DRAIN_DELAY_MS);
      });
    }
  }

  draining = false;
  drainTimer = null;
}

// ─── Retry all queued requests immediately (for manual reconnect) ───────────

export async function flushQueue(): Promise<void> {
  // Force reset state
  draining = false;
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  await drainQueue();
}
