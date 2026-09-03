// frontend/src/lib/errorLogger.ts
// Client-side error reporting — sends JS errors and React boundary catches
// to the backend POST /api/v1/errors endpoint for monitoring.
//
// Usage:
//   import { reportError, installGlobalHandlers } from '@/lib/errorLogger';
//
//   // Manual report from an error boundary:
//   reportError(error, { digest, componentStack, severity: 'fatal' });
//
//   // One-time install of window.onerror + unhandledrejection:
//   installGlobalHandlers();

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
const ENDPOINT = `${API_URL}/api/v1/errors`;

// ── Deduplication ─────────────────────────────────────────
// Avoid flooding the server with the same error repeated rapidly.
// A message is considered a duplicate if the same key was sent ≤30s ago.
const DEDUP_WINDOW_MS = 30_000;
const recentKeys = new Map<string, number>(); // key → lastSent timestamp

function isDuplicate(key: string): boolean {
  const now = Date.now();
  const last = recentKeys.get(key);
  if (last !== undefined && now - last < DEDUP_WINDOW_MS) return true;
  recentKeys.set(key, now);
  return false;
}

// Prune stale entries every 60s (only while the page is alive).
let pruneTimer: ReturnType<typeof setInterval> | null = null;
function ensurePruneTimer() {
  if (pruneTimer) return;
  pruneTimer = setInterval(() => {
    const cutoff = Date.now() - DEDUP_WINDOW_MS * 2;
    for (const [key, ts] of recentKeys) {
      if (ts < cutoff) recentKeys.delete(key);
    }
  }, 60_000);
}

// ── Report interface ──────────────────────────────────────
export interface ErrorReport {
  message: string;
  stack?: string;
  digest?: string;
  componentStack?: string;
  url?: string;
  userAgent?: string;
  userId?: string | null;
  userRole?: string | null;
  timestamp?: string;
  severity?: 'fatal' | 'error' | 'warning';
}

// ── Core reporter ─────────────────────────────────────────
/**
 * Send an error report to the backend. Fire-and-forget — never blocks
 * the caller or shows UI. Returns false if the report was deduplicated.
 */
export async function reportError(
  error: Error | string,
  extra?: {
    digest?: string;
    componentStack?: string;
    severity?: ErrorReport['severity'];
  }
): Promise<boolean> {
  try {
    const message =
      typeof error === 'string'
        ? error
        : error?.message || 'Unknown error';

    // Build dedup key from message + digest (stable across renders)
    const dedupKey = `${extra?.digest || ''}::${message}`;
    if (isDuplicate(dedupKey)) return false;

    ensurePruneTimer();

    // Best-effort: read user info from localStorage (same place the app stores it)
    let userId: string | null = null;
    let userRole: string | null = null;
    try {
      const raw = localStorage.getItem('user');
      if (raw) {
        const parsed = JSON.parse(raw);
        userId = parsed?.id ?? null;
        userRole = parsed?.role ?? null;
      }
    } catch {
      // corrupted storage — ignore
    }

    const report: ErrorReport = {
      message,
      stack: typeof error === 'object' ? error?.stack : undefined,
      digest: extra?.digest,
      componentStack: extra?.componentStack,
      url: typeof window !== 'undefined' ? window.location.href : '',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      userId,
      userRole,
      timestamp: new Date().toISOString(),
      severity: extra?.severity ?? 'error',
    };

    // Fire-and-forget POST — use sendBeacon when the page is unloading
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([JSON.stringify(report)], { type: 'application/json' });
      navigator.sendBeacon(ENDPOINT, blob);
    } else {
      fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
        keepalive: true,
      }).catch(() => {
        // Silently swallow — error reporting must never throw
      });
    }

    return true;
  } catch {
    // Never let reporting itself crash the app
    return false;
  }
}

// ── Global handlers ───────────────────────────────────────
let installed = false;

/**
 * Install window.onerror and unhandledrejection handlers that auto-report
 * uncaught errors. Safe to call multiple times — only installs once.
 */
export function installGlobalHandlers(): void {
  if (installed) return;
  installed = true;

  // Catch synchronous JS errors and uncaught runtime errors
  window.onerror = (
    message: string | Event,
    source?: string,
    lineno?: number,
    colno?: number,
    error?: Error
  ) => {
    const msg = typeof message === 'string' ? message : message.type;
    const detail = error
      ? error
      : new Error(`${msg} at ${source || '?'}:${lineno || '?'}:${colno || '?'}`);
    reportError(detail, { severity: 'error' });
    // Return false so the error also appears in the browser console
    return false;
  };

  // Catch unhandled promise rejections (async errors)
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (reason instanceof Error) {
      reportError(reason, { severity: 'error' });
    } else if (typeof reason === 'string') {
      reportError(reason, { severity: 'error' });
    } else {
      reportError(String(reason), { severity: 'error' });
    }
  });
}
