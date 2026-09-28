// src/utils/userCache.js
// Short-lived cache for the authenticated user row.
//
// WHY THIS EXISTS
// The auth middleware runs `SELECT ... FROM users WHERE id = $1` on *every*
// authenticated request. Against the hosted Supabase pooler that read measures
// ~500 ms, so a dashboard firing ten parallel calls spent ~5 s waiting on ten
// identical lookups — long enough that pages looked "stuck on a skeleton".
//
// TWO THINGS ARE CACHED
//   1. A successful row for TTL_MS (default 20 s), so navigating around the app
//      doesn't pay ~500 ms per request.
//   2. The *in-flight* promise, so the ten parallel calls of a single page load
//      share one database read instead of issuing ten (single-flight).
// A failure is never cached, and the loader's own retry logic stays in charge.
//
// SAFETY
// The row decides authorization (`role`, `is_active`), so every write path that
// can change one of those columns calls invalidateUser(). A generation counter
// per user means a write that lands *while* a read is in flight wins: the stale
// result is discarded instead of being stored. Worst case for a write path that
// forgets to invalidate is stale data for TTL_MS, not indefinitely.
//
// Operationally: AUTH_CACHE_TTL_MS=0 disables the cache and the dedupe entirely.

const TTL_MS = Math.max(0, Number(process.env.AUTH_CACHE_TTL_MS ?? 20000) || 0);

// Bound the map so a burst of unique users can't grow memory without limit.
const MAX_ENTRIES = 1000;

/** userId -> { user, expiresAt } */
const entries = new Map();
/** userId -> Promise<user|null> — concurrent reads for one user await one query */
const inflight = new Map();
/** userId -> integer — bumped by invalidateUser() to discard in-flight results */
const generations = new Map();

let hits = 0;
let misses = 0;

function currentGeneration(userId) {
  return generations.get(userId) || 0;
}

function readFresh(userId) {
  const entry = entries.get(userId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    entries.delete(userId);
    return null;
  }
  // Refresh recency so a hot user isn't evicted before a cold one.
  entries.delete(userId);
  entries.set(userId, entry);
  return entry.user;
}

function store(userId, user) {
  entries.set(userId, { user, expiresAt: Date.now() + TTL_MS });
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value);
  }
}

/**
 * Resolve a user row, reusing a recent read and de-duplicating concurrent reads.
 *
 * @param {string} userId
 * @param {() => Promise<object|null>} loader  performs the real database read
 * @returns {Promise<object|null>} a fresh object per caller, safe to mutate
 */
async function lookup(userId, loader) {
  if (!userId) return loader();

  if (TTL_MS > 0) {
    const cached = readFresh(userId);
    if (cached) {
      hits++;
      return { ...cached };
    }
  }

  // Single-flight only matters when the cache is on; with TTL_MS=0 the caller
  // asked for plain pass-through behaviour.
  if (TTL_MS <= 0) return loader();

  const pending = inflight.get(userId);
  if (pending) {
    misses++;
    const shared = await pending;
    return shared ? { ...shared } : null;
  }

  misses++;
  const generation = currentGeneration(userId);
  const promise = (async () => {
    const user = await loader();
    // A write landed while we were reading — its value is newer than ours.
    if (user && currentGeneration(userId) === generation) store(userId, user);
    return user;
  })();

  inflight.set(userId, promise);
  try {
    const user = await promise;
    return user ? { ...user } : null;
  } finally {
    inflight.delete(userId);
  }
}

/**
 * Drop the cached row for a user. Call this from every write path that changes a
 * column the app reads from the token's user (role, is_active, name, phone,
 * locale, avatar_url).
 */
function invalidateUser(userId) {
  if (!userId) return;
  generations.set(userId, currentGeneration(userId) + 1);
  entries.delete(userId);
}

/** Test/ops visibility: what the cache is holding and how well it's working. */
function stats() {
  return { enabled: TTL_MS > 0, ttlMs: TTL_MS, size: entries.size, inflight: inflight.size, hits, misses };
}

/** Drop everything (used by tests and by manual operational resets). */
function clear() {
  entries.clear();
  inflight.clear();
  generations.clear();
  hits = 0;
  misses = 0;
}

module.exports = { lookup, invalidateUser, stats, clear, TTL_MS };
