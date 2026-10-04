// scripts/scheduler-state.test.js
// Committed tests for the scheduler heartbeat.
//
// What this protects: the sweep job (reminders + expired offers + expired
// reschedule proposals) can be triggered from outside the process. Nothing used
// to record whether it ever ran, so a dead trigger was indistinguishable from a
// quiet one and stayed dead for days. The rule these tests pin down is subtle:
// a watchdog or boot run proves the sweeps WORK, but it must never be allowed to
// look like the schedule is healthy — otherwise the cover-up hides the outage it
// is compensating for.

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const scheduler = require('../src/utils/schedulerState');

beforeEach(() => scheduler.reset());

test('never having run counts as stale', () => {
  assert.equal(scheduler.isStale(), true);
  const snap = scheduler.snapshot();
  assert.equal(snap.lastRunAt, null);
  assert.equal(snap.lastSource, null);
  assert.equal(snap.running, false);
  assert.equal(snap.runs, 0);
});

test('a real trigger clears staleness', () => {
  scheduler.setMode('external');
  scheduler.markRun({ source: 'external', durationMs: 42 });

  assert.equal(scheduler.isStale(), false);
  const snap = scheduler.snapshot();
  assert.equal(snap.mode, 'external');
  assert.equal(snap.running, true);
  assert.equal(snap.lastSource, 'external');
  assert.equal(snap.lastDurationMs, 42);
  assert.equal(snap.lastError, null);
  assert.equal(snap.externalRuns, 1);
  assert.match(snap.lastRunAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('the in-process loop counts as a real trigger too', () => {
  scheduler.setMode('in-process');
  scheduler.markRun({ source: 'in-process' });
  assert.equal(scheduler.isStale(), false);
  assert.equal(scheduler.snapshot().inProcessRuns, 1);
});

test('silence past the threshold is stale', () => {
  scheduler.setStaleAfterMs(1000);
  scheduler.markRun({ source: 'external' });

  const now = Date.now();
  assert.equal(scheduler.isStale(now + 500), false);
  assert.equal(scheduler.isStale(now + 1001), true);
  assert.equal(scheduler.snapshot(now + 1001).running, false);
});

test('a watchdog run must NOT be mistaken for the schedule working', () => {
  scheduler.setMode('external');
  scheduler.markRun({ source: 'external' });
  // The watchdog only fires because the external trigger went silent, so it
  // must leave the heartbeat flagged as stale.
  scheduler.markRun({ source: 'watchdog', durationMs: 7 });

  assert.equal(scheduler.isStale(), true);
  const snap = scheduler.snapshot();
  assert.equal(snap.running, false);
  assert.equal(snap.watchdogRuns, 1);
  assert.equal(snap.runs, 2, 'the run still counts as work done');
});

test('a boot sweep is not a heartbeat either', () => {
  scheduler.markRun({ source: 'boot' });
  assert.equal(scheduler.isStale(), true);
  assert.equal(scheduler.snapshot().bootRuns, 1);
});

test('a failed sweep is counted, surfaced, and not a healthy beat', () => {
  scheduler.markRun({ source: 'external', error: 'Connection terminated unexpectedly' });

  const snap = scheduler.snapshot();
  assert.equal(snap.failures, 1);
  assert.equal(snap.runs, 1);
  assert.match(snap.lastError, /terminated/);
});

test('snapshot reports the age of the last run', () => {
  scheduler.markRun({ source: 'external' });
  const now = Date.now();
  const snap = scheduler.snapshot(now + 12_345);
  assert.ok(Math.abs(snap.lastRunAgeMs - 12_345) < 50, `age was ${snap.lastRunAgeMs}`);
  assert.ok(snap.staleAfterMs > 0);
  assert.ok(snap.uptimeMs >= 0);
});

test('the failure message is exposed without leaking internals into status', () => {
  scheduler.markRun({ source: 'in-process', error: 'boom' });
  const snap = scheduler.snapshot();
  assert.equal(snap.running, true, 'a failed run is still a beat — the trigger is alive');
  assert.equal(snap.lastError, 'boom');
});

test('lastSuccessAt only advances on a run that did not fail', () => {
  assert.equal(scheduler.snapshot().lastSuccessAt, null);

  scheduler.markRun({ source: 'external' });
  const first = scheduler.snapshot().lastSuccessAt;
  assert.match(first, /^\d{4}-\d{2}-\d{2}T/);

  scheduler.markRun({ source: 'external', error: 'boom' });
  assert.equal(
    scheduler.snapshot().lastSuccessAt,
    first,
    'a failed run must not look like a successful one'
  );
});
