// frontend/src/lib/errorLogger.ts
// Frontend error reporting — sends JS crashes, React boundary catches and
// failed API calls to the backend POST /api/v1/errors endpoint for monitoring.
//
// Usage:
//   import { reportError, installGlobalHandlers, installFetchMonitor } from '@/lib/errorLogger';
//
//   // Manual report from an error boundary:
//   reportError(error, { digest, componentStack, severity: 'fatal' });
//
//   // One-time install of window.onerror + unhandledrejection,
//   // plus the failed-request watcher:
//   installGlobalHandlers();
//   installFetchMonitor();

import { isOnline } from './offlineQueue';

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
  /** What failed: the page itself, or a request it made. */
  source?: 'client' | 'api';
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
    source?: ErrorReport['source'];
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
      source: extra?.source ?? 'client',
    };

    // Fire-and-forget POST, `keepalive` so it survives an unload.
    //
    // DELIBERATELY NOT sendBeacon: the body is JSON, and a Blob typed
    // `application/json` is a non-safelisted content type, so the browser must
    // preflight it — and a beacon request cannot complete that handshake. The
    // request is dropped with net::ERR_FAILED while sendBeacon still reports
    // `true` ("queued", not "delivered"), which meant every browser crash was
    // reported into the void and the owner's error page stayed empty forever.
    // A keepalive fetch gets the same unload-safe delivery and is preflighted
    // properly. Verified against the running server: fetch → 200 + row stored,
    // beacon → queued true + nothing stored.
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => {
      // Silently swallow — error reporting must never throw
    });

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

// ── Failed API calls ──────────────────────────────────────
// window.onerror only ever sees the JS that crashes a page. A refused write or
// a dead backend is the other half of the story: the request resolves with a
// 5xx (or rejects), the app handles it, and it never reaches a boundary — so the
// owner's monitor never heard about it. A dashboard where *every* call failed
// reported zero errors.
//
// This wraps window.fetch exactly once, so every API call accounts for itself
// with no call-site change. It is deliberately conservative:
//
//   • 5xx and 429 are reported; other 4xx are NOT. A 409 "slot already booked"
//     or a 401 is a normal business answer that already has its own translated
//     notice — reporting those would bury real breakage under normal use.
//   • Deliberate cancellations are not failures: an AbortError, an aborted
//     signal, or a request cancelled as the page navigates away.
//   • Only this app's API is watched — Next.js internals, assets and third
//     parties are none of this monitor's business.
//   • The report endpoint itself is never watched, so a failing reporter cannot
//     report its own failure (no recursion).
//   • The happy path is untouched: no body is read, nothing is awaited, and the
//     response is handed back exactly as it arrived.

const API_BASE = API_URL.replace(/\/+$/, '');
const IGNORED_PATHS = ['/api/v1/errors'];

interface ApiFailure {
  kind: 'status' | 'network';
  method: string;
  path: string;
  status?: number;
  detail?: string;
}

/** Path of one of our API calls, or null if the URL isn't ours (or isn't watched). */
function watchedPath(url: string): string | null {
  let rest: string | null = null;
  if (url.startsWith(API_BASE)) rest = url.slice(API_BASE.length);
  else if (url.startsWith('/api/')) rest = url;
  if (rest === null) return null;
  // The base must end on a path boundary: `http://localhost:5000.evil.com` is
  // not our API, however promising its prefix looks.
  if (rest && rest[0] !== '/' && rest[0] !== '?') return null;
  // Query string dropped — it carries ids and dates, and the path is what makes
  // a failure groupable with the retry of the same call.
  const path = rest.split('?')[0].split('#')[0] || '/';
  if (IGNORED_PATHS.some((ignored) => path.startsWith(ignored))) return null;
  return path;
}

function requestOf(
  input: RequestInfo | URL,
  init?: RequestInit
): { method: string; url: string } {
  const explicit = init?.method;
  if (typeof input === 'string') return { method: (explicit || 'GET').toUpperCase(), url: input };
  if (input instanceof URL) return { method: (explicit || 'GET').toUpperCase(), url: input.href };
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return { method: (explicit || input.method || 'GET').toUpperCase(), url: input.url };
  }
  return { method: (explicit || 'GET').toUpperCase(), url: String(input) };
}

function wasCancelled(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  err: unknown
): boolean {
  const signal =
    init?.signal ??
    (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
  if (signal?.aborted) return true;
  const name = (err as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/** The server's own words, when it sent any — the most useful part of the report. */
async function readDetail(clone: Response | null): Promise<string | undefined> {
  if (!clone) return undefined;
  try {
    const text = (await clone.text()).slice(0, 300);
    if (!text) return undefined;
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed?.error === 'string') return parsed.error.slice(0, 300);
      if (typeof parsed?.message === 'string') return parsed.message.slice(0, 300);
    } catch {
      // not JSON (an HTML error page from a proxy, say) — keep the raw snippet
    }
    return text;
  } catch {
    return undefined;
  }
}

/**
 * Report one failed API call. Fire-and-forget, and deduplicated through the
 * same 30s window as crashes — so a page polling a dead backend files a couple
 * of rows a minute instead of one per request.
 */
export function reportApiFailure(failure: ApiFailure): void {
  try {
    const { kind, method, path, status, detail } = failure;
    const headline =
      kind === 'network'
        ? `API unreachable · ${method} ${path}`
        : `API ${status} · ${method} ${path}`;
    reportError(detail ? `${headline} — ${detail}` : headline, {
      // Stable per endpoint+status: the owner's list groups on message+digest,
      // so retries of the same broken call collapse into one recurring row.
      digest: `api:${kind === 'network' ? 'network' : status}:${method} ${path}`,
      severity: kind === 'network' || (status ?? 0) >= 500 ? 'error' : 'warning',
      source: 'api',
    });
  } catch {
    // Monitoring must never break the request it is watching
  }
}

function reportStatusFailure(response: Response, method: string, path: string): void {
  let clone: Response | null = null;
  try {
    // Must be taken before the caller reads the body, which may be the very
    // next thing it does.
    clone = response.clone();
  } catch {
    clone = null; // body already gone — report without the detail
  }
  void readDetail(clone).then((detail) => {
    reportApiFailure({ kind: 'status', method, path, status: response.status, detail });
  });
}

let fetchMonitorInstalled = false;
let pageIsUnloading = false;

/**
 * Watch every API call this app makes and report the ones that break.
 * Safe to call multiple times — only installs once.
 */
export function installFetchMonitor(): void {
  if (fetchMonitorInstalled) return;
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  fetchMonitorInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  // Fetches cancelled by a navigation are not failures — the page is leaving.
  window.addEventListener('pagehide', () => {
    pageIsUnloading = true;
  });

  const monitoredFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const { method, url } = requestOf(input, init);

    let response: Response;
    try {
      response = await nativeFetch(input, init);
    } catch (err) {
      const path = url ? watchedPath(url) : null;
      // A browser that is offline is not the shop's outage. `fetchWithRetry`
      // already distinguishes the two ('offline' vs 'unreachable' in
      // lib/apiStatus — it decides with this same isOnline()), so without this
      // the owner's page got a server-fault row every time a phone lost signal
      // in a dead zone and the call failed before it ever left the device.
      if (path && isOnline() && !pageIsUnloading && !wasCancelled(input, init, err)) {
        reportApiFailure({
          kind: 'network',
          method,
          path,
          detail: err instanceof Error ? err.message : undefined,
        });
      }
      throw err; // the caller must still see the rejection
    }

    const path = watchedPath(url);
    if (path && (response.status >= 500 || response.status === 429)) {
      reportStatusFailure(response, method, path);
    }
    return response;
  };

  window.fetch = monitoredFetch as typeof window.fetch;
}
