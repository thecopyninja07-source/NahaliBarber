// src/utils/errorGroups.js
// Active vs resolved error groups — derived, never stored.
//
// A group is "active" while its MOST RECENT occurrence falls inside the
// inactivity window (default 24 h). When the fault stops happening, the group
// ages out of the window and leaves the owner's active list by itself; when it
// happens again, the new occurrence refreshes last_seen and the group is active
// again. The historical rows in client_errors are never updated or deleted —
// "resolved" is a view over them, not a state change.
//
// Deliberately derived rather than a stored `resolved` flag: a flag would need
// a sweeper to flip it, and this app's sweeps are driven by an external cron
// that has silently died before (see schedulerState.js). A resolution job that
// never runs would leave phantom "active" errors forever, and reactivation
// would need a second write path. Deriving is also what makes both transitions
// instant and free.
//
// last_seen is the existing one: MAX(created_at) per (message, digest,
// severity, source) group, computed by the owner stats query — the same
// grouping and the same de-duplicated rows the page already uses.
//
// The window is configurable, read at call time so config changes (and tests)
// apply without a restart of the module:
//   ERROR_ACTIVE_WINDOW_HOURS=12   → 12 h
//   ERROR_ACTIVE_WINDOW_MS=900000  → 15 min (wins when both are set)

const DEFAULT_ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The inactivity window in ms. Invalid or missing config falls back to 24 h. */
function activeWindowMs(env = process.env) {
  const ms = Number.parseInt(env.ERROR_ACTIVE_WINDOW_MS || '', 10);
  if (Number.isFinite(ms) && ms > 0) return ms;
  const hours = Number.parseFloat(env.ERROR_ACTIVE_WINDOW_HOURS || '');
  if (Number.isFinite(hours) && hours > 0) return Math.round(hours * 3_600_000);
  return DEFAULT_ACTIVE_WINDOW_MS;
}

function toEpochMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * Is this group still active? `lastSeen` is the group's most recent occurrence.
 * Age exactly at the window counts as inactive: "has not occurred for the
 * inactivity period" means the period has fully elapsed.
 */
function isActive(lastSeen, now = Date.now(), windowMs = activeWindowMs()) {
  const at = toEpochMs(lastSeen);
  if (at === null) return false; // no sighting → nothing to keep active
  const window = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : DEFAULT_ACTIVE_WINDOW_MS;
  return now - at < window;
}

/**
 * Split grouped rows (as the stats query returns them) into active / resolved.
 * Read-only: the group objects are partitioned, never modified.
 */
function splitGroups(groups, { now = Date.now(), windowMs = activeWindowMs() } = {}) {
  const active = [];
  const resolved = [];
  for (const group of groups) {
    if (isActive(group.lastSeen, now, windowMs)) active.push(group);
    else resolved.push(group);
  }
  return { active, resolved };
}

module.exports = {
  DEFAULT_ACTIVE_WINDOW_MS,
  activeWindowMs,
  isActive,
  splitGroups,
};
