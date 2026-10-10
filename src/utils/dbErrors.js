// src/utils/dbErrors.js
// Translate the Postgres errors a route can legitimately hit into an HTTP answer.
//
// The routes already pre-check what they can (slot availability, ownership, …),
// but two things slip past a pre-check by design:
//   * a race — two requests for the same slot both pass the check, and the
//     database refuses the second write: `idx_appointments_slot_unique` for an
//     identical start time (23505), `appointments_no_overlap` for any
//     overlapping window (23P01);
//   * a revive — that index only covers `status <> 'cancelled'`, so a cancelled
//     appointment can share a slot with a live one until something revives it.
// Both used to surface as a 500 that echoed the raw Postgres text (including the
// constraint name and the conflicting key) straight to the client.
//
// Messages are supplied per call site so the answer can name the real conflict.

// Keys are quoted on purpose: only `23505`-style all-digit codes are valid as
// bare object keys — `22P02` would be a syntax error.
const DEFAULT_MESSAGES = {
  '23505': 'That time slot is already taken by another appointment',
  // 23P01 is the overlap exclusion constraint — same meaning, same answer as
  // 23505. Which of the two objects refuses a write is an implementation detail
  // of the database, so the client must not be able to tell them apart.
  '23P01': 'That time slot is already taken by another appointment',
  '23503': 'Referenced record not found',
  '23502': 'Required field is missing',
  '22P02': 'Invalid data format',
  '22007': 'Invalid date or time format',
  '22008': 'Date or time out of range',
  // 40P01 is a deadlock: Postgres aborted ONE statement after detecting a
  // lock cycle. The statement was rolled back whole, so it wrote nothing and
  // the client can safely retry the request — a 409 would falsely claim the
  // slot was taken, so this is a 503 with retry wording.
  '40P01': 'The service was briefly busy (database contention). Please try again in a moment.',
};

/**
 * @param {Error & {code?: string}} error
 * @param {Record<string, string>} [messages] overrides keyed by Postgres error code
 * @returns {{status: number, error: string}|null} null when the error is not recognised
 */
function postgresErrorResponse(error, messages = {}) {
  const code = error && error.code;
  if (!code || !(code in DEFAULT_MESSAGES)) return null;
  const status = code === '23505' || code === '23P01' ? 409
    : code === '40P01' ? 503
    : 400;
  return {
    status,
    error: messages[code] || DEFAULT_MESSAGES[code],
  };
}

const isUniqueViolation = (error) => Boolean(error) && error.code === '23505';

/**
 * Postgres detected a deadlock and aborted this statement (SQLSTATE 40P01).
 * The statement was rolled back whole: it is safe to run again, but only as a
 * STANDALONE statement — inside an explicit transaction the transaction itself
 * is aborted and must be retried as a unit.
 */
const isDeadlock = (error) => Boolean(error) && error.code === '40P01';

/**
 * Did this write lose the slot race? Two database objects can refuse the same
 * booking — the partial unique index (an identical start time, 23505) and the
 * overlap exclusion constraint (any overlapping window, 23P01). Callers that
 * have their own half-finished work to unwind (a proposal whose hold just lost
 * the race) must ask this, not match one code: which index catches the write
 * first is not something the application can or should predict.
 */
const isSlotConflict = (error) => Boolean(error) && (error.code === '23505' || error.code === '23P01');

// =============================================
// CONNECTION LOSS
//
// The database lives behind a Supabase connection pooler, which drops sockets
// now and then: an idle client is reaped, a pooler node restarts, a network
// blip cuts a query in flight. None of that is the request's fault, and none of
// it is permanent — but without this it surfaces as a 500 "Connection
// terminated unexpectedly" (with the pooler's hostname in the body), which says
// "this app is broken" when the truth is "this request can be retried".
//
// Two answers are needed, and they are different questions:
//   • `isTransientConnectionError` — should the query layer try once more?
//   • `connectionErrorResponse`    — what should the caller be told if it still
//                                    fails? 503 + a retry-able message, never
//                                    the raw socket text.
// =============================================

// Socket-level failures (Node/libuv give these a string `code`).
const TRANSIENT_SOCKET_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

// SQLSTATE failures that mean "the connection is gone", not "the data is bad".
//   08xxx — connection exception (all of class 08 is unrecoverable on this
//           connection, so it is safe to treat the whole class as transient)
//   57P0x — the server/pooler shut down or is refusing new work
//   53300 — too many connections (the pooler's own limit, clears on its own)
const TRANSIENT_SQLSTATE_CODES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

// pg also reports some of these only as prose (notably the pooler's own
// "Connection terminated unexpectedly", and the pool's connect timeout).
const TRANSIENT_MESSAGE_PATTERNS = [
  /connection terminated unexpectedly/i,
  /connection terminated due to connection timeout/i,
  /client has encountered a connection error/i,
  /server closed the connection unexpectedly/i,
  /timeout exceeded when trying to connect/i,
  /connection ended/i,
  /terminating connection/i,
];

/**
 * Did this failure come from losing the database connection (rather than from
 * bad data, a constraint, or a bug in the statement)?
 *
 * Deliberately narrow: a real SQL error must never be retried, or a bad
 * statement would run twice and be reported as "temporary".
 *
 * @param {any} error
 * @returns {boolean}
 */
function isTransientConnectionError(error) {
  if (!error) return false;
  if (TRANSIENT_SOCKET_CODES.has(error.code)) return true;
  if (TRANSIENT_SQLSTATE_CODES.has(error.code)) return true;
  const message = String(error.message || '');
  return TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * A driver rejection that says nothing at all: no message, no SQLSTATE, no
 * socket code.
 *
 * Every statement error pg raises carries a message (`invalid input syntax for
 * type uuid: …`), and every error it maps carries a code — so a failure with
 * neither cannot be the statement's doing. What is left is a connection that
 * died before the driver could describe it. That is how a pooler socket torn
 * down mid-flight arrives: destroying a pooled socket during `pg_sleep` rejects
 * the in-flight query as a connection failure, and the variants where the
 * pooler closes without a reason (or the teardown is aggregated — an
 * `AggregateError` with an empty message) reach the application as an error
 * with nothing in it.
 *
 * These used to fall through the classification above, so the query layer did
 * not retry and the route answered 500 with a body built from `error.message`:
 * rows on the owner's page read `Failed to get unread count: ` — a dangling
 * colon, nothing to act on, and a real outage filed as an app bug.
 *
 * Only the query layer may use this: it is the one place where the rejection is
 * known to come from the driver rather than from application code.
 *
 * @param {any} error
 * @returns {boolean}
 */
function isSilentConnectionFailure(error) {
  if (!error) return false;
  // The driver (or the database) said *something* — a code, a severity, a
  // routine. That is a diagnosed failure, not a silent one.
  if (error.code || error.severity || error.routine || error.detail) return false;
  return String(error.message || '').trim() === '';
}

// What a reason-less connection failure is called once it reaches a route.
// Deliberately a sentence, not an empty string: routes embed this in their own
// message (`'Failed to X: ' + error.message`), and that message is what the
// owner's error page shows.
const CONNECTION_LOSS_WITHOUT_DETAIL =
  'Database connection lost (the driver reported no reason)';

/**
 * Give a reason-less connection failure a reason, so no route can render an
 * empty detail again.
 *
 * Returns the error untouched when it already says something (the common
 * case); otherwise a new Error carrying SQLSTATE class 08 (`connection
 * failure`), which the classifier above — and so the global handler — already
 * treats as an outage: 503, retry-able, warning severity, its message replaced
 * by the friendly wording before it reaches a client.
 *
 * @param {any} error
 * @returns {any}
 */
function describeConnectionLoss(error) {
  if (!error) return error;
  if (String(error.message || '').trim() !== '') return error;
  const described = new Error(CONNECTION_LOSS_WITHOUT_DETAIL);
  described.code = '08006';
  described.cause = error;
  described.databaseUnavailable = true;
  return described;
}

// What the client is told. Deliberately not the socket text or the pooler
// hostname — this is a temporary outage, so the wording invites a retry.
const CONNECTION_ERROR_MESSAGE =
  'The service is briefly unavailable (database connection). Please try again in a moment.';

/**
 * @returns {{status: number, error: string}} the 503 answer for a lost connection
 */
function connectionErrorResponse(message = CONNECTION_ERROR_MESSAGE) {
  return { status: 503, error: message };
}

// =============================================
// DEADLOCK RETRY
//
// The retry itself is deliberately tiny and lives here so it can be unit
// tested without importing the database module (which runs migrations on
// import): one attempt, one jittered pause, one re-run — never a loop.
// `statement` must be a standalone query; see `isDeadlock` above.
// =============================================

const DEADLOCK_RETRY_DELAY_MS = 100;
const DEADLOCK_RETRY_JITTER_MS = 100;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `statement`; if it fails with a deadlock, wait a small jittered moment
 * and run it exactly once more. A second deadlock is NOT retried again — it
 * surfaces to the caller (the routes answer 503 through
 * `postgresErrorResponse`).
 *
 * @param {() => Promise<any>} statement
 * @param {{label?: string, sleep?: (ms: number) => Promise<void>}} [options]
 * @returns {Promise<any>}
 */
async function retryOnDeadlock(statement, { label = '', sleep = defaultSleep } = {}) {
  try {
    return await statement();
  } catch (err) {
    if (!isDeadlock(err)) throw err;
    const waitMs = DEADLOCK_RETRY_DELAY_MS + Math.floor(Math.random() * (DEADLOCK_RETRY_JITTER_MS + 1));
    console.warn(
      `⚠️  Deadlock detected (40P01): retrying the statement once in ${waitMs}ms${label ? ` — ${label}` : ''}`
    );
    await sleep(waitMs);
    return statement();
  }
}

module.exports = {
  postgresErrorResponse,
  isUniqueViolation,
  isSlotConflict,
  isDeadlock,
  retryOnDeadlock,
  isTransientConnectionError,
  isSilentConnectionFailure,
  describeConnectionLoss,
  connectionErrorResponse,
  CONNECTION_ERROR_MESSAGE,
  CONNECTION_LOSS_WITHOUT_DETAIL,
};
