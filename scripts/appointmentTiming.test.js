'use strict';
// scripts/appointmentTiming.test.js
//
//   npm test
//
// The audit found that an appointment eleven days away could be marked
// completed (+5 credibility, +10 loyalty) or no-show (−15 credibility) by a
// single request. `src/utils/appointmentTiming.js` now owns the one answer to
// "has this appointment begun?", which the status routes, the no-show route and
// the cancellation classifier all ask — so the boundary is pinned here.
//
// Pure functions only: no server, no database, so this runs in CI.

const test = require('node:test');
const assert = require('node:assert/strict');

const { appointmentStartMs, hasAppointmentStarted } = require('../src/utils/appointmentTiming');

/** Epoch ms for a local wall-clock moment. */
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

// ── the boundary ───────────────────────────────────────────────────────────

test('a slot that has begun counts as started', () => {
  assert.equal(hasAppointmentStarted('2026-10-10', '10:00', at(2026, 10, 10, 10, 0)), true);
  assert.equal(hasAppointmentStarted('2026-10-10', '10:00', at(2026, 10, 10, 10, 1)), true);
  assert.equal(hasAppointmentStarted('2026-10-10', '10:00', at(2026, 10, 11, 9, 0)), true);
});

test('a slot that has not begun counts as not started', () => {
  assert.equal(hasAppointmentStarted('2026-10-10', '10:00', at(2026, 10, 10, 9, 59)), false);
  assert.equal(hasAppointmentStarted('2026-10-10', '10:00', at(2026, 10, 9, 23, 59)), false);
});

test('the exact start moment is open — the barber taps when the client is done', () => {
  assert.equal(hasAppointmentStarted('2026-10-10', '10:00', at(2026, 10, 10, 10, 0)), true);
});

// ── the database's own shapes ──────────────────────────────────────────────

test('a DATE as pg returns it (local midnight) and a TIME as HH:MM:SS both read', () => {
  const fromPg = new Date(2026, 9, 10); // local midnight on 2026-10-10
  assert.equal(appointmentStartMs(fromPg, '10:30:00'), at(2026, 10, 10, 10, 30));
  assert.equal(appointmentStartMs('2026-10-10', '10:30'), at(2026, 10, 10, 10, 30));
  assert.equal(appointmentStartMs('2026-10-10', '10:30:45'), at(2026, 10, 10, 10, 30));
});

// ── fail closed ────────────────────────────────────────────────────────────

test('an unreadable date or time is never a licence to write', () => {
  assert.equal(hasAppointmentStarted('not-a-date', '10:00', Date.now()), false);
  assert.equal(hasAppointmentStarted('2026-10-10', '', Date.now()), false);
  assert.equal(hasAppointmentStarted('2026-10-10', null, Date.now()), false);
  assert.equal(hasAppointmentStarted(null, '10:00', Date.now()), false);
  assert.equal(appointmentStartMs(undefined, '10:00'), null);
  assert.equal(appointmentStartMs('2026-10-10', 'later'), null);
});
