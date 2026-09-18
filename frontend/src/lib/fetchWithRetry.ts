/**
 * fetchWithRetry — fetch with automatic retry + exponential backoff.
 *
 * Retries on network errors (Failed to fetch, DNS, TLS) and 5xx responses.
 * Does NOT retry 4xx client errors (401, 403, 404 etc.) — those won't self-heal.
 *
 * When all retries are exhausted on a network failure:
 *  - If offline → queues the GET request for automatic replay when back online.
 *  - If online but server is down → throws (server is unreachable).
 *
 * @param url       Request URL
 * @param init      Standard fetch options
 * @param options   Retry config override
 */
import { enqueue, isOnline } from './offlineQueue';
import { reportApiFailure, reportApiReachable } from './apiStatus';

export async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  options?: { retries?: number; baseDelayMs?: number; maxDelayMs?: number }
): Promise<Response> {
  const { retries = 2, baseDelayMs = 800, maxDelayMs = 8000 } = options ?? {};
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      // Fast-fail if we know we're offline — don't waste retries
      if (attempt === 0 && !isOnline()) {
        throw new TypeError('Failed to fetch (offline)');
      }

      const res = await fetch(url, init);

      // Rate limited: the app itself is fine, the client is over budget for
      // this window. Report it so the UI can explain the freeze instead of
      // rendering zeros as if the data were real.
      if (res.status === 429) {
        reportApiFailure('throttled', { retryAfterMs: throttleResetMs(res) });
        return res;
      }

      // Retry on 5xx (server errors that may self-heal)
      if (res.status >= 500 && attempt < retries) {
        await sleep(backoff(attempt, baseDelayMs, maxDelayMs));
        continue;
      }

      // Out of retries. Any response still proves the server is reachable —
      // a 401/404 is a working API, not an outage.
      if (res.status >= 500) {
        reportApiFailure('server');
      } else {
        reportApiReachable({ loaded: res.ok });
      }

      return res; // success or 4xx (don't retry client errors)
    } catch (err) {
      lastError = err;

      // Network-level failure (Failed to fetch, DNS, CORS, etc.)
      if (attempt < retries) {
        // If we're offline, don't waste time retrying — queue for later
        if (!isOnline()) {
          enqueue(url, init);
          reportApiFailure('offline');
          throw lastError;
        }
        await sleep(backoff(attempt, baseDelayMs, maxDelayMs));
        continue;
      }
    }
  }

  // All retries exhausted — if offline, queue for later replay
  if (!isOnline()) {
    enqueue(url, init);
  }

  // Give up loudly: this is what used to be a silent `console.error` in each
  // page while the page happily rendered empty data.
  reportApiFailure(isOnline() ? 'unreachable' : 'offline');

  throw lastError;
}

/**
 * Seconds until the rate-limit window resets, if the browser lets us read it.
 * Cross-origin responses only expose non-safelisted headers when the server
 * opts in via Access-Control-Expose-Headers; when we can't read it we return
 * null and the UI falls back to a sensible default window.
 */
function throttleResetMs(res: Response): number | null {
  const raw = res.headers.get('Retry-After') ?? res.headers.get('RateLimit-Reset');
  if (!raw) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

/** Exponential backoff with jitter: base * 2^attempt + random jitter */
function backoff(attempt: number, base: number, max: number): number {
  const exp = Math.min(base * Math.pow(2, attempt), max);
  const jitter = Math.random() * base; // up to one extra base delay
  return exp + jitter;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
