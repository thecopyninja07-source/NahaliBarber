/**
 * fetchWithRetry — fetch with automatic retry + exponential backoff.
 *
 * Retries on network errors (Failed to fetch, DNS, TLS) and 5xx responses.
 * Does NOT retry 4xx client errors (401, 403, 404 etc.) — those won't self-heal.
 *
 * ONLY IDEMPOTENT REQUESTS ARE RETRIED (GET/HEAD) unless the call site opts in
 * with `retryNonIdempotent`. A request that returned 5xx is not proof the write
 * did not happen (the server can fail after the INSERT), and a network error is
 * even weaker proof: re-sending a POST can create the record twice. Call sites
 * may opt in for genuinely idempotent writes (a PUT that replaces by id, a
 * DELETE) and must leave it off for POSTs that create rows.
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
import { reportAuthExpired } from './sessionExpiry';

export async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  options?: {
    retries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    /** Opt in to replaying this request on 5xx/network failure. Only for
     *  requests that are safe to send twice (PUT/DELETE); never a creating POST. */
    retryNonIdempotent?: boolean;
  }
): Promise<Response> {
  const { retries = 2, baseDelayMs = 800, maxDelayMs = 8000, retryNonIdempotent = false } = options ?? {};
  const method = (init?.method || 'GET').toUpperCase();
  const mayRetry = retryNonIdempotent || method === 'GET' || method === 'HEAD';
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

      // The session itself was refused while this request carried a token:
      // no retry can fix that. Only a *coded* 401 counts (the API marks
      // expired / revoked / deleted sessions with a `code`); a plain 401 such
      // as "current password is incorrect" leaves the session alone.
      if (res.status === 401 && carriesAuthorization(init) && (await refusedSession(res))) {
        reportAuthExpired();
        return res;
      }

      // Retry on 5xx (server errors that may self-heal) — but only when this
      // request is safe to replay. A non-retryable one falls through and is
      // returned as-is.
      if (res.status >= 500 && mayRetry && attempt < retries) {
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
      // A mutation gets exactly one attempt: the request may have reached the
      // server even though the response did not come back.
      if (!mayRetry) break;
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
 * Did this request carry a Bearer token? A 401 on such a request is the API
 * answering about the session, not about the resource.
 */
function carriesAuthorization(init?: RequestInit): boolean {
  const headers = init?.headers as Headers | Record<string, string> | undefined;
  if (!headers) return false;
  if (typeof (headers as Headers).get === 'function') {
    return Boolean((headers as Headers).get('authorization'));
  }
  return Object.keys(headers).some((key) => key.toLowerCase() === 'authorization');
}

/**
 * Does the 401 body carry the API's session-failure marker? The body is cloned
 * because the caller still owns the original response. An unreadable body is
 * NOT treated as a session verdict (fail open — the portal shell's boot check
 * still catches a stale token).
 */
async function refusedSession(res: Response): Promise<boolean> {
  try {
    const body = await res.clone().json();
    return typeof body?.code === 'string' && body.code.length > 0;
  } catch {
    return false;
  }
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
