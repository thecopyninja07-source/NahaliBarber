// scripts/error-groups.test.js
// Active vs resolved classification — the rules that make the owner's error
// list behave like a monitor instead of a permanent archive.
//
// No database: last_seen is a value the stats query supplies, and these tests
// pin how it is interpreted (the companion error-groups-api.test.js drives the
// real route with fixture rows).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_ACTIVE_WINDOW_MS,
  activeWindowMs,
  isActive,
  splitGroups,
} = require('../src/utils/errorGroups');

const HOUR = 3_600_000;
const NOW = Date.parse('2026-10-03T12:00:00.000Z');

test('the default inactivity window is 24 hours', () => {
  assert.equal(DEFAULT_ACTIVE_WINDOW_MS, 24 * HOUR);
  assert.equal(activeWindowMs({}), 24 * HOUR);
});

test('the window is configurable by hours or ms; ms wins; junk falls back', () => {
  assert.equal(activeWindowMs({ ERROR_ACTIVE_WINDOW_HOURS: '6' }), 6 * HOUR);
  assert.equal(activeWindowMs({ ERROR_ACTIVE_WINDOW_HOURS: '1.5' }), 1.5 * HOUR);
  assert.equal(activeWindowMs({ ERROR_ACTIVE_WINDOW_MS: '90000' }), 90_000);
  assert.equal(
    activeWindowMs({ ERROR_ACTIVE_WINDOW_MS: '90000', ERROR_ACTIVE_WINDOW_HOURS: '6' }),
    90_000,
    'ms wins when both are set'
  );
  assert.equal(
    activeWindowMs({ ERROR_ACTIVE_WINDOW_MS: 'abc', ERROR_ACTIVE_WINDOW_HOURS: '2' }),
    2 * HOUR,
    'an invalid ms value falls through to hours'
  );
  assert.equal(activeWindowMs({ ERROR_ACTIVE_WINDOW_MS: '-5' }), 24 * HOUR);
  assert.equal(activeWindowMs({ ERROR_ACTIVE_WINDOW_HOURS: '0' }), 24 * HOUR);
});

test('a fresh group is active, an old one is resolved, and the boundary is resolved', () => {
  assert.equal(isActive(new Date(NOW - 5 * 60_000), NOW, 24 * HOUR), true);
  assert.equal(isActive(new Date(NOW - 25 * HOUR), NOW, 24 * HOUR), false);
  assert.equal(
    isActive(new Date(NOW - 24 * HOUR), NOW, 24 * HOUR),
    false,
    'the inactivity period must fully elapse'
  );
  assert.equal(isActive(new Date(NOW - 24 * HOUR + 1), NOW, 24 * HOUR), true);
});

test('a group without a usable last_seen is never active', () => {
  assert.equal(isActive(null, NOW, 24 * HOUR), false);
  assert.equal(isActive(undefined, NOW, 24 * HOUR), false);
  assert.equal(isActive('not-a-date', NOW, 24 * HOUR), false);
});

test('isActive reads the configured window when none is passed', () => {
  const saved = process.env.ERROR_ACTIVE_WINDOW_HOURS;
  process.env.ERROR_ACTIVE_WINDOW_HOURS = '1';
  try {
    assert.equal(isActive(new Date(Date.now() - 2 * HOUR)), false);
    assert.equal(isActive(new Date(Date.now() - 30 * 60_000)), true);
  } finally {
    if (saved === undefined) delete process.env.ERROR_ACTIVE_WINDOW_HOURS;
    else process.env.ERROR_ACTIVE_WINDOW_HOURS = saved;
  }
});

test('splitGroups partitions fresh from stale and never mutates the groups', () => {
  const groups = [
    { message: 'fresh', lastSeen: new Date(NOW - 60_000) },
    { message: 'stale', lastSeen: new Date(NOW - 25 * HOUR) },
    { message: 'also stale', lastSeen: new Date(NOW - 30 * HOUR) },
  ];
  const before = JSON.stringify(groups);

  const { active, resolved } = splitGroups(groups, { now: NOW, windowMs: 24 * HOUR });

  assert.deepEqual(active.map((g) => g.message), ['fresh']);
  assert.deepEqual(resolved.map((g) => g.message), ['stale', 'also stale']);
  assert.equal(JSON.stringify(groups), before, 'classification is read-only');
});

test('reactivation needs only a new occurrence — same group, refreshed last_seen', () => {
  const quiet = { message: 'flaky', count: 3, lastSeen: new Date(NOW - 30 * HOUR) };
  assert.equal(isActive(quiet.lastSeen, NOW, 24 * HOUR), false, 'resolved while quiet');

  const returned = { ...quiet, count: 4, lastSeen: new Date(NOW - 1_000) };
  assert.equal(isActive(returned.lastSeen, NOW, 24 * HOUR), true, 'active again after a new occurrence');
  assert.equal(returned.count, 4, 'the same group entry gains the occurrence — no second group');
});

test('a shorter configured window resolves a group a 24h window would keep', () => {
  const lastSeen = new Date(NOW - 6 * HOUR);
  assert.equal(isActive(lastSeen, NOW, 24 * HOUR), true);
  assert.equal(isActive(lastSeen, NOW, 2 * HOUR), false);
});
