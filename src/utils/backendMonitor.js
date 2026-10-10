// src/utils/backendMonitor.js
// Backend-side error recording — mirrors server faults into the same
// `client_errors` table the owner's error page reads, with source='backend'.
//
// Until now that page only ever saw what browsers sent it, so a broken backend
// was invisible to it: routes that answer `res.status(500).json(...)` inline
// never reach the global error handler, and process-level escapes (unhandled
// rejections, uncaught exceptions) reach nothing at all. This recorder is the
// single write path for all three.
//
// Deliberately conservative, same philosophy as the frontend's fetch monitor:
//   • 5xx and 429 are server faults; 4xx are normal business answers
//     (validation, auth, conflicts) that already have their own notices.
//   • One row per fault per minute (per status+route+message), so a hot route
//     failing on every request files one row, not thousands.
//   • Reports about /api/errors are skipped — the intake must never mirror
//     itself.
//   • If recording fails (DB down, say), the monitor goes quiet for 30 s
//     instead of retry-storming whatever is already broken.

const { query } = require('../config/database');
const { routeShape } = require('./routeShape');
const { redactUrl } = require('./logger');
const { environmentOf } = require('./errorEnvironment');

const DEDUP_MS = 60_000;
const recent = new Map(); // dedup key → last-recorded timestamp

const pruneTimer = setInterval(() => {
  const cutoff = Date.now() - DEDUP_MS * 2;
  for (const [key, ts] of recent) {
    if (ts < cutoff) recent.delete(key);
  }
}, 120_000);
pruneTimer.unref(); // never keep the process alive for housekeeping

let quietUntil = 0; // cooldown after a recording failure

/**
 * Record one backend fault. Fire-and-forget and safe to call from anywhere —
 * never throws, never blocks the response it is describing.
 *
 *   recordBackendError({ status: 500, method: 'GET', path: '/api/v1/x',
 *                        message: '...', stack: '...', severity: 'error' })
 */
async function recordBackendError({
  status,
  method,
  path,
  message,
  stack,
  severity,
  // Optional overrides for faults that are not an HTTP request of ours (push
  // sends, background jobs): `digest`/`url` replace the route-derived pair and
  // `userId` records the affected account. Everything else is unchanged.
  digest = null,
  url = null,
  userId = null,
}) {
  try {
    if (Date.now() < quietUntil) return;
    if (path && (path.startsWith('/api/v1/errors') || path.startsWith('/api/errors'))) return;

    const kind = status || 'fatal';
    const route = routeShape(method, path);
    const rowDigest = digest || `backend:${kind}:${route}`;
    const key = `${rowDigest}::${message}`;
    const now = Date.now();
    const last = recent.get(key);
    if (last && now - last < DEDUP_MS) return;
    recent.set(key, now);

    const sev =
      severity ||
      (status ? (status >= 500 ? 'error' : 'warning') : 'fatal');

    const storedMessage = String(redactUrl(message)).slice(0, 500);
    // A backend row stores a route shape (or "push:send"), not an address, so
    // utils/errorEnvironment.js answers with THIS server's own environment:
    // a fault filed by the owner's local server is not a fault filed by Render.
    const storedUrl = (url || route).trim();
    const environment = environmentOf(storedUrl);
    const inserted = await query(
      `INSERT INTO client_errors (message, stack, digest, url, user_id, user_role, client_timestamp, severity, source, environment)
       VALUES ($1, $2, $3, $4, $5, NULL, NOW(), $6, 'backend', $7)
       RETURNING id`,
      [
        // Same rule as the logs: a message that embeds a credential-shaped URL
        // (a 404 echoing the path, say) is redacted before it is stored.
        storedMessage,
        stack ? String(stack).slice(0, 2048) : null,
        rowDigest,
        storedUrl,
        userId,
        sev,
        environment,
      ]
    );

    // A brand-new kind of fault rings the owner's phone (see
    // utils/errorAlerts.js). Fire-and-forget: recording must never wait on
    // alerting, and the alerter never throws.
    const rowId = inserted?.rows?.[0]?.id;
    if (rowId !== undefined && rowId !== null) {
      require('./errorAlerts')
        .maybeAlertForNewError({
          id: rowId,
          message: storedMessage,
          digest: rowDigest,
          severity: sev,
          source: 'backend',
          environment,
        })
        .catch(() => {});
    }
  } catch {
    // Recording failed — go quiet instead of hammering whatever is broken.
    quietUntil = Date.now() + 30_000;
  }
}

/**
 * Record a genuine push-delivery failure (a push service that rejected the
 * send, or could not be reached). Background sends have no HTTP request behind
 * them, so this is their only path to the owner's error page.
 *
 * Safe by construction: the subscription (endpoint + auth/p256dh keys) is
 * never passed in, the reason is stripped of URLs and truncated, and no stack
 * is stored. An expired subscription (410) is deliberately NOT recorded — its
 * removal is routine housekeeping, not an outage.
 */
function recordPushFailure({ userId = null, kind = 'generic', category = 'send', error } = {}) {
  const raw = error && error.message ? String(error.message) : String(error || 'unknown failure');
  const reason = raw.replace(/https?:\/\/\S+/gi, '[endpoint]').slice(0, 300);
  const categorySafe = /^[a-z0-9._-]{1,40}$/i.test(String(category)) ? category : 'send';
  const kindSafe = /^[a-z0-9._-]{1,60}$/i.test(String(kind)) ? kind : 'generic';
  return recordBackendError({
    message: `Push ${categorySafe} failed: ${reason}`,
    severity: 'error',
    userId,
    digest: `backend:push:${categorySafe}:${kindSafe}`,
    url: `push:${categorySafe}`,
  });
}

module.exports = { recordBackendError, recordPushFailure };
