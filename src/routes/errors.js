// src/routes/errors.js
// Client-side error reporting endpoint — receives JS errors from the frontend
// so the owner can monitor crashes without third-party analytics.

const express = require('express');
const { createLogger } = require('../utils/logger');
const log = createLogger('ERRORS');

const { authenticate, requireOwner } = require('../middleware/auth');

const router = express.Router();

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

    // Truncate long fields to keep logs readable
    const truncate = (s, max = 2048) =>
      typeof s === 'string' && s.length > max ? s.slice(0, max) + '…' : s;

    const report = {
      message: truncate(message, 500),
      stack: truncate(stack),
      digest,
      componentStack: truncate(componentStack),
      url,
      userAgent: truncate(userAgent, 300),
      userId,
      userRole,
      clientTimestamp: timestamp,
      severity,
      source: origin,
      receivedAt: new Date().toISOString(),
      ip: req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '',
    };

    // Keep in ring buffer for /api/errors/recent
    recentErrors.push(report);
    if (recentErrors.length > MAX_ERRORS) recentErrors.shift();

    // Log to server console (the existing logger formats it nicely)
    const label = severity === 'fatal' ? '🔴 FATAL' : severity === 'warning' ? '🟡 WARN' : '🔴 CLIENT';
    log.error(
      `[${label}] ${report.message}` +
      (userId ? ` (user:${userId} ${userRole})` : '') +
      (digest ? ` digest:${digest}` : '') +
      ` url:${report.url}`
    );

    // Optional: persist to database if the table exists
    try {
      const { query } = require('../config/database');
      await query(
        `INSERT INTO client_errors (message, stack, digest, component_stack, url, user_agent, user_id, user_role, client_timestamp, severity, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          report.message,
          report.stack,
          digest || null,
          report.componentStack || null,
          report.url,
          report.userAgent,
          userId || null,
          userRole || null,
          report.clientTimestamp,
          severity,
          origin,
        ]
      );
    } catch (dbErr) {
      // Table may not exist yet — silently fall back to console-only logging.
      // The in-memory buffer still holds the error for /recent.
      if (dbErr.code !== '42P01') { // 42P01 = undefined_table
        log.warn('Failed to persist client error to DB: ' + dbErr.message);
      }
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
      `SELECT severity, source, COUNT(*)::int AS count
       FROM client_errors
       WHERE created_at >= $1
       GROUP BY severity, source`,
      [since]
    );

    const totalErrors = severityRows.rows.reduce((sum, r) => sum + r.count, 0);
    const bySeverity = {};
    const bySource = { client: 0, api: 0, backend: 0 };
    for (const r of severityRows.rows) {
      bySeverity[r.severity] = (bySeverity[r.severity] || 0) + r.count;
      if (r.source === 'backend' || r.source === 'api') bySource[r.source] += r.count;
      else bySource.client += r.count;
    }

    // 2) Top recurring errors (grouped by message + digest, last N)
    const topRows = await query(
      `SELECT message, digest, severity, source, COUNT(*)::int AS count,
              MAX(created_at) AS last_seen,
              ARRAY_AGG(DISTINCT user_role) FILTER (WHERE user_role IS NOT NULL) AS affected_roles
       FROM client_errors
       WHERE created_at >= $1
       GROUP BY message, digest, severity, source
       ORDER BY count DESC
       LIMIT 20`,
      [since]
    );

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
        topErrors: topRows.rows.map((r) => ({
          message: r.message,
          digest: r.digest,
          severity: r.severity,
          source: r.source,
          count: r.count,
          lastSeen: r.last_seen,
          affectedRoles: r.affected_roles,
        })),
        timeline: timelineRows.rows.map((r) => ({
          hour: r.hour,
          severity: r.severity,
          count: r.count,
        })),
        affectedUsers: affectedRows.rows[0]?.count || 0,
        topUrls: urlRows.rows,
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
          topErrors: [],
          timeline: [],
          affectedUsers: 0,
          topUrls: [],
        },
      });
    }
    log.error('Stats query failed: ' + err.message);
    res.status(500).json({ success: false, error: 'Failed to load error stats' });
  }
});

module.exports = router;
