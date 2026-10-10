// src/utils/errorAlerts.js
// Tell the owner when a NEW kind of error appears — once.
//
// The error page records everything, but nobody watches a page at 3am. When a
// fault lands whose group (message + digest + severity + source — the same
// grouping the page uses, see routes/errors.js stats) has not been seen inside
// the inactivity window, the owners get an in-app notification and a push. A
// fault that is ALREADY active stays quiet: the first sighting spoke for it,
// and repeating the alert for every occurrence would make the channel useless
// within a day.
//
// Deliberate non-features:
//   · warnings never ring (429s and similar planned degradations live on the
//     page only) — the alarm sounds for fatal/error;
//   · the alert system's own push failures never ring (they are recorded with
//     a `backend:push:` digest; alerting on them would loop);
//   · a burst cap keeps a broken deploy from turning forty new groups into
//     forty pushes — the first few types ring, the rest wait on the page.
//
// "New" is decided against the database, because the rows ARE the state (see
// utils/errorGroups.js for why nothing is stored). A process restart therefore
// neither re-rings an active group nor loses one.

const { query } = require('../config/database');
const { activeWindowMs } = require('./errorGroups');

const ALERTABLE_SEVERITIES = new Set(['fatal', 'error']);
const DIGEST_OWN_FAILURES = /^backend:push:/;
const BURST_MAX = 6;
const BURST_WINDOW_MS = 10 * 60 * 1000;
const MESSAGE_LIMIT = 120;

// Environment is part of the group here for the same reason it is part of the
// page's grouping: a fault the owner hit on their own laptop must not silence
// the alert for the same fault happening to a customer. Without it, crashing a
// page locally once would mute the production alert for a day.
function groupKey({ message, digest, severity, source, environment }) {
  return JSON.stringify([
    message ?? '',
    digest ?? '',
    severity ?? '',
    source ?? '',
    environment ?? '',
  ]);
}

function shortMessage(message) {
  const text = String(message ?? 'Unknown error');
  return text.length > MESSAGE_LIMIT ? text.slice(0, MESSAGE_LIMIT) + '…' : text;
}

// The real notification pipeline (localized in-app row + push). Required
// lazily so this module can be loaded before notify/push without a cycle:
// notify → routes/push → utils/backendMonitor → utils/errorAlerts.
function defaultNotify(userId, key, params, url) {
  const { notifyUser } = require('../services/notify');
  return notifyUser(userId, key, params, url);
}

/**
 * Build an alerter. The dependency arguments exist so tests can drive the
 * decision table without a database or a push service; production uses the
 * singleton below.
 */
function createErrorAlerter({
  query: runQuery = query,
  notify = defaultNotify,
  now = Date.now,
  windowMs = activeWindowMs,
  maxAlerts = BURST_MAX,
  burstWindowMs = BURST_WINDOW_MS,
} = {}) {
  // Groups currently being decided. A burst of identical rows (same message,
  // digest, severity, source) must ring once — the DB check alone can race
  // when two rows land together, because neither sees the other yet.
  const evaluating = new Set();
  const recentAlerts = [];

  async function maybeAlertForNewError({
    id,
    message,
    digest = null,
    severity,
    source = null,
    environment = null,
  }) {
    if (id === undefined || id === null) return { alerted: false, reason: 'no_row' };
    if (!ALERTABLE_SEVERITIES.has(severity)) return { alerted: false, reason: 'severity' };
    if (typeof digest === 'string' && DIGEST_OWN_FAILURES.test(digest)) {
      return { alerted: false, reason: 'own_failure' };
    }

    const key = groupKey({ message, digest, severity, source, environment });
    if (evaluating.has(key)) return { alerted: false, reason: 'in_flight' };
    evaluating.add(key);

    try {
      const window = typeof windowMs === 'function' ? windowMs() : windowMs;

      // Already active? A prior sighting of this exact group inside the
      // window means the owner was already told — or the fault never stopped.
      const prior = await runQuery(
        `SELECT 1 FROM client_errors
         WHERE message IS NOT DISTINCT FROM $1
           AND digest IS NOT DISTINCT FROM $2
           AND severity IS NOT DISTINCT FROM $3
           AND source IS NOT DISTINCT FROM $4
           AND environment IS NOT DISTINCT FROM $5
           AND id <> $6
           AND created_at > NOW() - ($7 || ' milliseconds')::interval
         LIMIT 1`,
        [
          message ?? null,
          digest,
          severity,
          source,
          environment,
          id,
          String(Math.max(1, Number(window) || 0)),
        ]
      );
      if (prior.rows.length > 0) return { alerted: false, reason: 'already_active' };

      // Burst cap: count alert EVENTS (not recipients), so one error during a
      // storm is not silently rounded away. The slot is reserved SYNCHRONOUSLY:
      // several distinct groups can arrive in the same tick, and a reservation
      // made after an await would let every one of them pass a check none of
      // them would have passed together (caught by the push e2e burst).
      const cutoff = now() - burstWindowMs;
      while (recentAlerts.length > 0 && recentAlerts[0] < cutoff) recentAlerts.shift();
      if (recentAlerts.length >= maxAlerts) return { alerted: false, reason: 'burst_cap' };
      recentAlerts.push(now());

      const owners = await runQuery(
        "SELECT id FROM users WHERE role = 'owner' AND COALESCE(is_active, true)"
      );
      if (owners.rows.length === 0) return { alerted: false, reason: 'no_owner' };

      const body = shortMessage(message);
      const sent = await Promise.allSettled(
        owners.rows.map((owner) => notify(owner.id, 'error.alert', { message: body }, '/owner/errors'))
      );

      return { alerted: true, owners: owners.rows.length, delivered: sent.filter((s) => s.status === 'fulfilled').length };
    } catch (error) {
      // Alerting must never break the error pipeline it watches.
      return { alerted: false, reason: 'failed', error };
    } finally {
      evaluating.delete(key);
    }
  }

  return { maybeAlertForNewError };
}

const defaultAlerter = createErrorAlerter();

module.exports = {
  maybeAlertForNewError: (row) => defaultAlerter.maybeAlertForNewError(row),
  createErrorAlerter,
  ALERTABLE_SEVERITIES,
  BURST_MAX,
};
