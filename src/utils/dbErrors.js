// src/utils/dbErrors.js
// Translate the Postgres errors a route can legitimately hit into an HTTP answer.
//
// The routes already pre-check what they can (slot availability, ownership, …),
// but two things slip past a pre-check by design:
//   * a race — two requests for the same slot both pass the check, and the
//     `idx_appointments_slot_unique` index refuses the second INSERT;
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
  '23503': 'Referenced record not found',
  '23502': 'Required field is missing',
  '22P02': 'Invalid data format',
  '22007': 'Invalid date or time format',
  '22008': 'Date or time out of range',
};

/**
 * @param {Error & {code?: string}} error
 * @param {Record<string, string>} [messages] overrides keyed by Postgres error code
 * @returns {{status: number, error: string}|null} null when the error is not recognised
 */
function postgresErrorResponse(error, messages = {}) {
  const code = error && error.code;
  if (!code || !(code in DEFAULT_MESSAGES)) return null;
  return { status: code === '23505' ? 409 : 400, error: messages[code] || DEFAULT_MESSAGES[code] };
}

const isUniqueViolation = (error) => Boolean(error) && error.code === '23505';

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

module.exports = {
  postgresErrorResponse,
  isUniqueViolation,
  isTransientConnectionError,
  connectionErrorResponse,
  CONNECTION_ERROR_MESSAGE,
};
