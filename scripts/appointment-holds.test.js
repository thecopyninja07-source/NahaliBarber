'use strict';
// scripts/appointment-holds.test.js
//
//   npm test
//
// A waiting-list offer and a walk-in bump prompt are stored as real rows in
// `appointments`, marked by `booking_source`. They are HOLDs only until somebody
// answers. Once accepted the row is the person's actual appointment — status
// 'confirmed' — and it keeps its booking_source as the record of where it came
// from.
//
// Four places in the API used to test only `booking_source`, so an ACCEPTED
// offer could never be cancelled, completed or marked no-show: appointments the
// barber could not close, and loyalty/credibility never awarded for them. That
// took a full simulated working day to surface, because nothing about the row
// looks wrong until you try to finish it. These tests pin the rule so the
// difference cannot quietly come back.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  HOLD_SOURCES, HOLD_STATUSES, isActiveHold, notAnActiveHoldSql,
} = require('../src/utils/appointmentHolds');

const appt = (booking_source, status) => ({ booking_source, status });

test('an unanswered waiting-list offer is a hold', () => {
  assert.equal(isActiveHold(appt('waiting_offer', 'pending')), true);
});

test('an unanswered walk-in prompt is a hold', () => {
  assert.equal(isActiveHold(appt('walkin_hold', 'pending')), true);
});

test('a hold still in the "hold" status counts too', () => {
  assert.equal(isActiveHold(appt('waiting_offer', 'hold')), true);
  assert.equal(isActiveHold(appt('walkin_hold', 'hold')), true);
});

test('an ACCEPTED waiting-list offer is NOT a hold — it is a real appointment', () => {
  // The regression: this row must be cancellable/completable/no-showable.
  assert.equal(isActiveHold(appt('waiting_offer', 'confirmed')), false);
});

test('an ACCEPTED walk-in prompt is NOT a hold', () => {
  assert.equal(isActiveHold(appt('walkin_hold', 'confirmed')), false);
});

test('once such an appointment is completed it is still not a hold', () => {
  assert.equal(isActiveHold(appt('waiting_offer', 'completed')), false);
  assert.equal(isActiveHold(appt('walkin_hold', 'cancelled')), false);
});

test('an ordinary booking is never a hold, whatever its status', () => {
  for (const source of ['client', 'barber', null, undefined, '']) {
    for (const status of ['pending', 'confirmed', 'completed', 'cancelled']) {
      assert.equal(isActiveHold(appt(source, status)), false, `${source}/${status}`);
    }
  }
});

test('a missing appointment is not a hold', () => {
  assert.equal(isActiveHold(null), false);
  assert.equal(isActiveHold(undefined), false);
});

test('the hold sources are exactly the two the database uses', () => {
  assert.deepEqual([...HOLD_SOURCES].sort(), ['waiting_offer', 'walkin_hold']);
  assert.deepEqual([...HOLD_STATUSES].sort(), ['hold', 'pending']);
});

test('the SQL fragment says what the rule says', () => {
  // Two reminder queries append this to decide which rows deserve reminders.
  // A wrong fragment silently changes that set, so the text is pinned.
  assert.equal(
    notAnActiveHoldSql('a'),
    "NOT (COALESCE(a.booking_source, '') IN ('walkin_hold', 'waiting_offer') AND a.status IN ('pending', 'hold'))"
  );
  assert.equal(notAnActiveHoldSql('x').includes('x.booking_source'), true);
});
