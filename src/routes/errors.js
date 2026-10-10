// src/routes/errors.js
// Client-side error reporting endpoint — receives JS errors from the frontend
// so the owner can monitor crashes without third-party analytics.

const express = require('express');
const { createLogger, redactUrl } = require('../utils/logger');
const log = createLogger('ERRORS');

const { authenticate, requireOwner } = require('../middleware/auth');
// The owner's page also reports whether the reminder scheduler is actually
// alive — a silently dead cron trigger used to be invisible there.
const schedulerState = require('../utils/schedulerState');
// Active vs resolved groups are derived from last_seen instead of a stored
// flag — no sweeper, instant reactivation (see utils/errorGroups.js).
const { activeWindowMs, splitGroups } = require('../utils/errorGroups');

const router = express.Router();

// Values a browser is allowed to claim. This endpoint is public on purpose (a
// page can crash before anyone logs in), so its fields are attacker-controlled
// until normalised — an unknown severity or a made-up user id must not shape
// the owner's monitoring stats.
const ALLOWED_SEVERITIES = new Set(['fatal', 'error', 'warning']);
const ALLOWED_ROLES = new Set(['client', 'barber', 'owner']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Whether an api-source report comes from an origin this API serves is decided
// by the CORS layer's own predicate, not by a second reading of the setting
// here. The copy that used to live in this file split CORS_ORIGIN the same way
// but knew nothing about "*" or a trailing slash, so with the production value
// ("*") it matched nothing and threw away every api-source report while
// answering 200 — the owner's page never saw a single failed request from a real
// user, and no local test could catch it because the setting is unset locally.
const { isOriginAllowed } = require('../config/cors');

// WHERE a report came from — the owner's own machine or the deployed site. Both
// servers write to this one table (a local `npm start` and Render share the
// DATABASE_URL), so each row answers for itself, and the owner's page can stop
// counting a laptop fault and a customer fault as the same thing.
const { environmentOf, UNKNOWN } = require('../utils/errorEnvironment');

// In-memory ring buffer for recent client errors (last 200).
// Persisted to the database when a client_errors table exists,
// but works without it — pure fallback logging.
const recentErrors = [];
const MAX_ERRORS = 200;

/**
 * POST /api/errors / POST /api/v1/errors
 * Receive a client-side error report.
 *
 * Body fields (all optional except message):
 *   message     – error.message
 *   stack       – error.stack (truncated to 2 KB)
 *   digest      – React error boundary digest id
 *   componentStack – React component stack (truncated to 2 KB)
 *   url         – window.location.href when the error occurred
 *   userAgent   – navigator.userAgent
 *   userId      – current user id (if logged in)
 *   userRole    – current user role
 *   timestamp   – client-side ISO timestamp
 *   severity    – 'fatal' | 'error' | 'warning'
 *   source      – 'client' (a browser crash) | 'api' (a failed request) |
 *                 'backend' (a server fault — written only by the backend
 *                 recorder, never accepted from the wire)
 */
router.post('/', async (req, res) => {
  try {
    const {
      message = 'Unknown error',
      stack = '',
      digest = '',
      componentStack = '',
      url = '',
      userAgent = '',
      userId = null,
      userRole = null,
      timestamp = new Date().toISOString(),
      severity = 'error',
      source = 'client',
    } = req.body || {};

    // Only the two browser origins are accepted from the wire — 'backend' rows
    // are written exclusively by the server's own recorder (which sets the
    // column directly), and anything else is a client bug or an attempt to
    // write junk into the owner's monitoring page.
    const origin = source === 'api' ? 'api' : 'client';

    // Normalise the claim: unknown severities drop to 'error', ids and roles
    // that aren't well-formed are dropped entirely.
    const severitySafe = ALLOWED_SEVERITIES.has(severity) ? severity : 'error';
    const userIdSafe = typeof userId === 'string' && UUID_RE.test(userId) ? userId : null;
    const userRoleSafe = ALLOWED_ROLES.has(userRole) ? userRole : null;

    // `source:'api'` means "a request this app made came back 5xx/429" — a
    // claim only the app itself can make. A direct API call has a well-formed
    // Origin header and one of our own front-ends; a script forging API
    // failures (and 'fatal' alerts) into the owner's page does not. Accepted
    // silently with a 200 so a legitimate reporter never retry-storms.
    if (origin === 'api' && !isOriginAllowed(req.headers.origin, process.env.CORS_ORIGIN)) {
      log.warn(`Dropped an api-source error report from a disallowed origin: ${req.headers.origin || 'none'}`);
      return res.json({ success: true });
    }

    // Truncate long fields to keep logs readable
    const truncate = (s, max = 2048) =>
      typeof s === 'string' && s.length > max ? s.slice(0, max) + '…' : s;

    // Classified from the address that is actually stored, so the column and the
    // url it was derived from can never disagree.
    const storedUrl = redactUrl(url);
    const environment = environmentOf(storedUrl);

    const report = {
      message: truncate(message, 500),
      stack: truncate(stack),
      digest,
      componentStack: truncate(componentStack),
      // A page can legitimately have a JWT in its URL (a verification link,
      // say) — the report must not copy it into the monitoring table. This is
      // how a real account token once ended up in client_errors.
      url: storedUrl,
      userAgent: truncate(userAgent, 300),
      userId: userIdSafe,
      userRole: userRoleSafe,
      clientTimestamp: timestamp,
      severity: severitySafe,
      source: origin,
      environment,
      receivedAt: new Date().toISOString(),
      ip: req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '',
    };

    // Keep in ring buffer for /api/errors/recent
    recentErrors.push(report);
    if (recentErrors.length > MAX_ERRORS) recentErrors.shift();

    // Log to server console (the existing logger formats it nicely)
    const label = severitySafe === 'fatal' ? '🔴 FATAL' : severitySafe === 'warning' ? '🟡 WARN' : '🔴 CLIENT';
    log.error(
      `[${label}] ${report.message}` +
      (userIdSafe ? ` (user:${userIdSafe} ${userRoleSafe})` : '') +
      (digest ? ` digest:${digest}` : '') +
      ` url:${report.url}`
    );

    // Optional: persist to database if the table exists
    let insertedId = null;
    try {
      const { query } = require('../config/database');
      const inserted = await query(
        `INSERT INTO client_errors (message, stack, digest, component_stack, url, user_agent, user_id, user_role, client_timestamp, severity, source, environment)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          report.message,
          report.stack,
          digest || null,
          report.componentStack || null,
          report.url,
          report.userAgent,
          userIdSafe,
          userRoleSafe,
          report.clientTimestamp,
          severitySafe,
          origin,
          environment,
        ]
      );
      insertedId = inserted?.rows?.[0]?.id ?? null;
      // The buffered copy is the same object, so /recent can name the row the
      // owner is about to delete from the page.
      if (insertedId !== null) report.id = insertedId;
    } catch (dbErr) {
      // Table may not exist yet — silently fall back to console-only logging.
      // The in-memory buffer still holds the error for /recent.
      if (dbErr.code !== '42P01') { // 42P01 = undefined_table
        log.warn('Failed to persist client error to DB: ' + dbErr.message);
      }
    }

    // A brand-new kind of error rings the owner's phone once — see
    // utils/errorAlerts.js. Never blocks the reporter's response.
    if (insertedId !== null) {
      require('../utils/errorAlerts')
        .maybeAlertForNewError({
          id: insertedId,
          message: report.message,
          digest: digest || null,
          severity: severitySafe,
          source: origin,
          environment,
        })
        .catch(() => {});
    }

    res.json({ success: true });
  } catch (err) {
    // Never let error reporting itself crash the server
    log.warn('Error reporting endpoint failed: ' + err.message);
    res.json({ success: true }); // still return 200 so the client doesn't retry
  }
});

/**
 * GET /api/errors/recent
 * Returns the last N client errors (for the owner dashboard / monitoring).
 * No auth required for now — tighten if the endpoint is exposed publicly.
 */
router.get('/recent', authenticate, requireOwner, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, MAX_ERRORS);
  res.json({
    success: true,
    data: recentErrors.slice(-limit).reverse(),
  });
});

/**
 * GET /api/errors/stats
 * Owner-only aggregated stats for the monitoring dashboard.
 *
 * Query params:
 *   days  – look-back window (default 7, max 90)
 */
router.get('/stats', authenticate, requireOwner, async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 90);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    const { query } = require('../config/database');

    // 1) Total count + counts by severity and by source
    const severityRows = await query(
      `SELECT severity, source, environment, COUNT(*)::int AS count
       FROM client_errors
       WHERE created_at >= $1
       GROUP BY severity, source, environment`,
      [since]
    );

    const totalErrors = severityRows.rows.reduce((sum, r) => sum + r.count, 0);
    const bySeverity = {};
    const bySource = { client: 0, api: 0, backend: 0 };
    // The same rows counted a second way. A fault seen forty times on the
    // owner's laptop and a fault seen once by a customer are not the same news,
    // and one shared total made the page shout about the wrong one.
    const byEnvironment = { production: 0, development: 0, unknown: 0 };
    for (const r of severityRows.rows) {
      bySeverity[r.severity] = (bySeverity[r.severity] || 0) + r.count;
      if (r.source === 'backend' || r.source === 'api') bySource[r.source] += r.count;
      else bySource.client += r.count;
      const env = r.environment || UNKNOWN;
      byEnvironment[env] = (byEnvironment[env] || 0) + r.count;
    }

    // 2) Error groups (message + digest + severity + source — the existing
    //    grouping). Both ends of each group's life are computed so the
    //    active/resolved split is derived without a second error system:
    //      firstSeen = MIN(created_at) — when this fault first appeared
    //      lastSeen  = MAX(created_at) — the existing "last seen" mechanism
    //    Nothing is updated or deleted here: a resolved group is just an old
    //    one, and its rows remain for history and statistics. The candidate
    //    set is the 100 most recently seen groups; reads only.
    const groupRows = await query(
      `SELECT message, digest, severity, source, environment, COUNT(*)::int AS count,
              MIN(created_at) AS first_seen,
              MAX(created_at) AS last_seen,
              ARRAY_AGG(DISTINCT user_role) FILTER (WHERE user_role IS NOT NULL) AS affected_roles
       FROM client_errors
       WHERE created_at >= $1
       GROUP BY message, digest, severity, source, environment
       ORDER BY MAX(created_at) DESC
       LIMIT 100`,
      [since]
    );

    // Active = last seen within the inactivity window
    // (ERROR_ACTIVE_WINDOW_HOURS, default 24 h). A group that stops occurring
    // ages out of the active list on its own; a new occurrence brings it back.
    const windowMs = activeWindowMs();
    const groups = groupRows.rows.map((r) => ({
      message: r.message,
      digest: r.digest,
      severity: r.severity,
      source: r.source,
      // Part of the grouping key, so a local fault and a live one are two rows
      // on the page rather than one row with a misleading count.
      environment: r.environment || UNKNOWN,
      count: r.count,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      affectedRoles: r.affected_roles,
    }));
    const { active, resolved } = splitGroups(groups, { windowMs });
    // Active keeps the familiar "most frequent first" order; resolved history
    // reads best newest-first.
    active.sort((a, b) => b.count - a.count || new Date(b.lastSeen) - new Date(a.lastSeen));
    resolved.sort((a, b) => new Date(b.lastSeen) - new Date(a.lastSeen));

    // 3) Hourly error timeline (last 24 hours)
    const timelineRows = await query(
      `SELECT date_trunc('hour', created_at) AS hour,
              severity, COUNT(*)::int AS count
       FROM client_errors
       WHERE created_at >= NOW() - INTERVAL '24 hours'
       GROUP BY date_trunc('hour', created_at), severity
       ORDER BY hour`,
      []
    );

    // 4) Unique users affected
    const affectedRows = await query(
      `SELECT COUNT(DISTINCT user_id)::int AS count
       FROM client_errors
       WHERE created_at >= $1 AND user_id IS NOT NULL`,
      [since]
    );

    // 5) Most affected pages (top URLs)
    const urlRows = await query(
      `SELECT url, COUNT(*)::int AS count
       FROM client_errors
       WHERE created_at >= $1 AND url != ''
       GROUP BY url
       ORDER BY count DESC
       LIMIT 10`,
      [since]
    );

    res.json({
      success: true,
      data: {
        period: `${days}d`,
        totalErrors,
        bySeverity,
        bySource,
        byEnvironment,
        // Active groups only in the main list; resolved ones stay separate
        // (and capped) so history never mixes into the active view.
        topErrors: active.slice(0, 20),
        resolvedTopErrors: resolved.slice(0, 10),
        activeGroupCount: active.length,
        resolvedGroupCount: resolved.length,
        activeWindowMs: windowMs,
        timeline: timelineRows.rows.map((r) => ({
          hour: r.hour,
          severity: r.severity,
          count: r.count,
        })),
        affectedUsers: affectedRows.rows[0]?.count || 0,
        topUrls: urlRows.rows,
        scheduler: schedulerState.snapshot(),
      },
    });
  } catch (err) {
    // If client_errors table doesn't exist yet, return empty stats
    if (err.code === '42P01') {
      return res.json({
        success: true,
        data: {
          period: '7d',
          totalErrors: 0,
          bySeverity: {},
          bySource: { client: 0, api: 0, backend: 0 },
          byEnvironment: { production: 0, development: 0, unknown: 0 },
          topErrors: [],
          resolvedTopErrors: [],
          activeGroupCount: 0,
          resolvedGroupCount: 0,
          activeWindowMs: activeWindowMs(),
          timeline: [],
          affectedUsers: 0,
          topUrls: [],
          scheduler: schedulerState.snapshot(),
        },
      });
    }
    log.error('Stats query failed: ' + err.message);
    res.status(500).json({ success: false, error: 'Failed to load error stats' });
  }
});

// ── Clearing the history ────────────────────────────────
// The owner's error history used to be append-only: nothing ever left the
// table, so old rows accumulated forever and competed with fresh signal on the
// page that is supposed to show what is going wrong NOW.
//
// Three scopes, deliberately not one:
//   resolved   — the rows of every group that stopped occurring (a group whose
//                most recent sighting is older than the inactivity window, the
//                same definition the page uses to call it resolved). This is
//                the everyday action: history goes, anything still happening
//                stays.
//   everything — every report. The only irreversible one, so it demands
//                confirm:true, and it is the one to reach for sparingly.
//   group      — one fault's rows, matched on the same five fields the page
//                groups by. "This one is noise, drop it."
//
// Owner-only, like the stats the page is looking at: nobody else has any
// business deleting the shop's monitoring history.

/** Drop buffered rows a clear just removed, so /recent agrees with the table. */
function forgetBuffered(predicate) {
  for (let i = recentErrors.length - 1; i >= 0; i--) {
    if (predicate(recentErrors[i])) recentErrors.splice(i, 1);
  }
}

/**
 * DELETE /api/errors/:id
 * Owner-only: remove one report.
 */
router.delete('/:id', authenticate, requireOwner, async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid error id' });
  }

  try {
    const { query } = require('../config/database');
    const deleted = await query('DELETE FROM client_errors WHERE id = $1 RETURNING id', [id]);
    if (deleted.rowCount === 0) {
      return res.status(404).json({ success: false, error: 'Error report not found' });
    }
    forgetBuffered((row) => row.id === id);
    log.info(`Deleted error report #${id} (by ${req.userEmail})`);
    res.json({ success: true, data: { deleted: deleted.rowCount } });
  } catch (err) {
    // No table yet means there was nothing to delete.
    if (err.code === '42P01') return res.json({ success: true, data: { deleted: 0 } });
    log.error('Failed to delete an error report: ' + err.message);
    res.status(500).json({ success: false, error: 'Failed to delete the error report' });
  }
});

/**
 * POST /api/errors/clear
 * Owner-only: remove resolved history, one fault, or everything.
 * Body: { scope: 'resolved' | 'group' | 'everything', confirm?, message?, … }
 */
router.post('/clear', authenticate, requireOwner, async (req, res) => {
  const body = req.body || {};
  const scope = String(body.scope || 'resolved');

  try {
    const { query } = require('../config/database');
    let removed = 0;

    if (scope === 'resolved') {
      // The DELETE's own predicate decides what a resolved group is, computed in
      // one statement against the same table: no ids are read into the process,
      // so a fault that arrives mid-clear is still judged on its own last
      // sighting rather than on a stale list.
      const windowMs = activeWindowMs();
      const result = await query(
        `DELETE FROM client_errors AS c
         USING (
           SELECT message, digest, severity, source, environment,
                  MAX(created_at) AS last_seen
           FROM client_errors
           GROUP BY message, digest, severity, source, environment
         ) AS g
         WHERE c.message IS NOT DISTINCT FROM g.message
           AND c.digest IS NOT DISTINCT FROM g.digest
           AND c.severity IS NOT DISTINCT FROM g.severity
           AND c.source IS NOT DISTINCT FROM g.source
           AND c.environment IS NOT DISTINCT FROM g.environment
           AND g.last_seen < NOW() - ($1 || ' milliseconds')::interval`,
        [String(windowMs)]
      );
      removed = result.rowCount ?? 0;
      const cutoff = Date.now() - windowMs;
      forgetBuffered((row) => Date.parse(row.receivedAt) < cutoff);
    } else if (scope === 'everything') {
      if (body.confirm !== true) {
        return res.status(400).json({
          success: false,
          error: 'Deleting every error report requires confirm: true',
        });
      }
      const result = await query('DELETE FROM client_errors');
      removed = result.rowCount ?? 0;
      recentErrors.length = 0;
    } else if (scope === 'group') {
      const message = typeof body.message === 'string' ? body.message : '';
      if (!message) {
        return res.status(400).json({ success: false, error: 'A group needs its message' });
      }
      const digest = body.digest ?? null;
      const severity = body.severity ?? null;
      const source = body.source ?? null;
      const environment = body.environment ?? null;
      const result = await query(
        `DELETE FROM client_errors
         WHERE message IS NOT DISTINCT FROM $1
           AND digest IS NOT DISTINCT FROM $2
           AND severity IS NOT DISTINCT FROM $3
           AND source IS NOT DISTINCT FROM $4
           AND environment IS NOT DISTINCT FROM $5`,
        [message, digest, severity, source, environment]
      );
      removed = result.rowCount ?? 0;
      forgetBuffered(
        (row) =>
          row.message === message &&
          (row.digest ?? null) === digest &&
          (row.severity ?? null) === severity &&
          (row.source ?? null) === source &&
          (row.environment ?? null) === environment
      );
    } else {
      return res.status(400).json({ success: false, error: `Unknown clear scope: ${scope}` });
    }

    // Say it out loud in the server log: a deletion has no undo, and this is the
    // only record that it was asked for.
    log.warn(`Error reports cleared (${scope}): ${removed} rows removed by ${req.userEmail}`);
    res.json({ success: true, data: { scope, deleted: removed } });
  } catch (err) {
    if (err.code === '42P01') return res.json({ success: true, data: { scope, deleted: 0 } });
    log.error('Failed to clear error reports: ' + err.message);
    res.status(500).json({ success: false, error: 'Failed to clear error reports' });
  }
});

module.exports = router;
