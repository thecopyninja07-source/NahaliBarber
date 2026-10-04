'use strict';
// scripts/deadlock-retry.test.js
//
//   npm test
//
// The 40P01 fix has three parts that must hold independently:
//
//   * `retryOnDeadlock` re-runs a standalone statement exactly once after a
//     deadlock — never twice, never for another error (a non-deadlock write
//     could have been applied already, so re-running it would be a bug);
//   * the query wrapper wires that retry in as a standalone-statement policy,
//     documented as never applying to explicit transactions;
//   * the two date-moving UPDATEs carry state guards, so a retry can neither
//     resurrect a cancelled/completed appointment nor apply a proposal that
//     was withdrawn/expired while the request waited;
//   * a 40P01 that survives the retry is answered 503 with retry wording — not
//     a raw 500, and not a fake 409 slot conflict.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  isDeadlock,
  retryOnDeadlock,
  postgresErrorResponse,
} = require('../src/utils/dbErrors');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });

test('isDeadlock recognises 40P01 and nothing else', () => {
  assert.equal(isDeadlock(deadlock()), true);
  assert.equal(isDeadlock(Object.assign(new Error('overlap'), { code: '23P01' })), false);
  assert.equal(isDeadlock(Object.assign(new Error('duplicate'), { code: '23505' })), false);
  assert.equal(isDeadlock(new Error('no code')), false);
  assert.equal(isDeadlock(null), false);
});

test('a statement that deadlocks once runs twice and succeeds', async () => {
  let calls = 0;
  const slept = [];
  const result = await retryOnDeadlock(async () => {
    calls += 1;
    if (calls === 1) throw deadlock();
    return 'ok';
  }, { sleep: async (ms) => { slept.push(ms); }, label: 'test statement' });

  assert.equal(result, 'ok');
  assert.equal(calls, 2, 'the statement ran exactly twice');
  assert.equal(slept.length, 1, 'it waited exactly once, before the retry');
  assert.ok(slept[0] >= 100 && slept[0] <= 200, `the delay is small and jittered (got ${slept[0]}ms)`);
});

test('a statement that deadlocks twice is not retried a third time', async () => {
  let calls = 0;
  await assert.rejects(
    retryOnDeadlock(async () => { calls += 1; throw deadlock(); }, { sleep: async () => {} }),
    (err) => err.code === '40P01'
  );
  assert.equal(calls, 2, 'no infinite retry — the second deadlock surfaces');
});

test('a non-deadlock error is never retried', async () => {
  let calls = 0;
  const conflict = Object.assign(new Error('overlap'), { code: '23P01' });
  await assert.rejects(
    retryOnDeadlock(async () => { calls += 1; throw conflict; }, { sleep: async () => {} }),
    (err) => err === conflict
  );
  assert.equal(calls, 1, 'a slot conflict is answered, not replayed');
});

test('a 40P01 that survives the retry is a controlled 503 — not a raw 500, not a fake 409', () => {
  const response = postgresErrorResponse(deadlock());
  assert.equal(response.status, 503);
  assert.ok(!/deadlock detected/i.test(response.error), 'must not leak the Postgres text');
  assert.ok(!/slot/i.test(response.error), 'must not pretend a slot conflict');

  // The legitimate conflicts keep their answers.
  assert.equal(postgresErrorResponse(Object.assign(new Error('x'), { code: '23P01' })).status, 409);
  assert.equal(postgresErrorResponse(Object.assign(new Error('x'), { code: '23505' })).status, 409);
  assert.equal(postgresErrorResponse(new Error('unrecognised')), null);
});

test('the query wrapper retries 40P01 once and documents the autocommit-only contract', () => {
  const database = read('src/config/database.js');
  assert.ok(/isDeadlock\(err\)/.test(database), 'the wrapper classifies 40P01');
  assert.ok(/retryOnDeadlock\(\(\) => pool\.query\(text, params\)/.test(database), 'the same standalone statement is retried');
  assert.ok(/Never use `query\(\)` after a manual BEGIN/.test(database), 'the explicit-transaction limit is documented');
  assert.ok(!/while\s*\([^)]*isDeadlock/.test(database), 'there is no retry loop');
});

test('the reschedule UPDATE cannot resurrect a cancelled/completed row', () => {
  const route = read('src/routes/appointments.js');
  assert.ok(/AND status NOT IN \('cancelled', 'completed'\)/.test(route), 'state guard present');
  assert.ok(/moved\.rowCount === 0/.test(route), 'zero-row outcome is handled');
  assert.ok(/The appointment changed before the new time could be applied/.test(route), 'zero rows answers a 409, not a success');
});

test('proposal acceptance cannot apply a stale proposal after a retry', () => {
  const service = read('src/services/rescheduleService.js');
  assert.ok(/AND proposed_date = \$4/.test(service), 'the proposal date being applied is part of the guard');
  assert.ok(/AND proposed_time = \$5/.test(service), 'the proposal time being applied is part of the guard');
  assert.ok(/AND status NOT IN \('cancelled', 'completed'\)/.test(service), 'state guard present');
  assert.ok(/moved\.rowCount === 0/.test(service), 'zero rows is answered like a lost proposal');
});
