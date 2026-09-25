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
async function recordBackendError({ status, method, path, message, stack, severity }) {
  try {
    if (Date.now() < quietUntil) return;
    if (path && (path.startsWith('/api/v1/errors') || path.startsWith('/api/errors'))) return;

    const kind = status || 'fatal';
    const route = `${method || '-'} ${path || '-'}`;
    const key = `${kind}::${route}::${message}`;
    const now = Date.now();
    const last = recent.get(key);
    if (last && now - last < DEDUP_MS) return;
    recent.set(key, now);

    const sev =
      severity ||
      (status ? (status >= 500 ? 'error' : 'warning') : 'fatal');

    await query(
      `INSERT INTO client_errors (message, stack, digest, url, user_id, user_role, client_timestamp, severity, source)
       VALUES ($1, $2, $3, $4, NULL, NULL, NOW(), $5, 'backend')`,
      [
        String(message).slice(0, 500),
        stack ? String(stack).slice(0, 2048) : null,
        `backend:${kind}:${route}`,
        route.trim(),
        sev,
      ]
    );
  } catch {
    // Recording failed — go quiet instead of hammering whatever is broken.
    quietUntil = Date.now() + 30_000;
  }
}

module.exports = { recordBackendError };
