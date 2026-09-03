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

      // Retry on 5xx (server errors that may self-heal)
      if (res.status >= 500 && attempt < retries) {
        await sleep(backoff(attempt, baseDelayMs, maxDelayMs));
        continue;
      }

      return res; // success or 4xx (don't retry client errors)
    } catch (err) {
      lastError = err;

      // Network-level failure (Failed to fetch, DNS, CORS, etc.)
      if (attempt < retries) {
        // If we're offline, don't waste time retrying — queue for later
        if (!isOnline()) {
          enqueue(url, init);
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

  throw lastError;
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
