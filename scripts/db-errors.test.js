// scripts/db-errors.test.js
// Committed regression tests for the database-failure translation layer.
//
// What this protects: the Supabase pooler drops a connection now and then. That
// is an outage, not a bug — the API must answer 503 with a retry-able message
// and must NOT answer 500 with the pooler's raw text, and a genuine SQL error
// (a constraint, a syntax mistake) must never be mistaken for one.
//
// Pure functions only: no server, no database, so this runs in CI.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  postgresErrorResponse,
  isUniqueViolation,
  isTransientConnectionError,
  connectionErrorResponse,
  CONNECTION_ERROR_MESSAGE,
} = require('../src/utils/dbErrors');

test('postgres business errors map to their HTTP answers', () => {
  assert.deepEqual(postgresErrorResponse({ code: '23505' }), {
    status: 409,
    error: 'That time slot is already taken by another appointment',
  });
  assert.equal(postgresErrorResponse({ code: '23503' }).status, 400);
  assert.equal(postgresErrorResponse({ code: '23502' }).status, 400);
  assert.equal(postgresErrorResponse({ code: '22P02' }).status, 400);
  assert.equal(postgresErrorResponse({ code: '22007' }).status, 400);
  assert.equal(postgresErrorResponse({ code: '22008' }).status, 400);
});

test('an unrecognised code is left to the global handler', () => {
  assert.equal(postgresErrorResponse({ code: '42601' }), null);
  assert.equal(postgresErrorResponse({}), null);
  assert.equal(postgresErrorResponse(null), null);
});

test('a caller can name the real conflict', () => {
  const answer = postgresErrorResponse({ code: '23505' }, { 23505: 'That email is already registered' });
  assert.equal(answer.error, 'That email is already registered');
});

test('isUniqueViolation only trusts 23505', () => {
  assert.equal(isUniqueViolation({ code: '23505' }), true);
  assert.equal(isUniqueViolation({ code: '23503' }), false);
  assert.equal(isUniqueViolation(undefined), false);
});

test('the real pooler failure is recognised as transient', () => {
  // Exactly what the log showed: message only, no SQLSTATE.
  assert.equal(
    isTransientConnectionError({ message: 'Connection terminated unexpectedly' }),
    true
  );
  assert.equal(isTransientConnectionError({ message: 'Connection terminated due to connection timeout' }), true);
  assert.equal(isTransientConnectionError({ message: 'timeout exceeded when trying to connect' }), true);
  assert.equal(isTransientConnectionError({ message: 'Connection ended' }), true);
});

test('socket and connection-class codes are transient', () => {
  for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND']) {
    assert.equal(isTransientConnectionError({ code, message: 'boom' }), true, code);
  }
  for (const code of ['08000', '08001', '08003', '08004', '08006', '08007', '57P01', '57P02', '57P03', '53300']) {
    assert.equal(isTransientConnectionError({ code, message: 'server went away' }), true, code);
  }
});

test('real SQL errors are never transient — they must not be retried', () => {
  const realErrors = [
    { code: '23505', message: 'duplicate key value violates unique constraint "idx_appointments_slot_unique"' },
    { code: '22P02', message: 'invalid input syntax for type uuid: "abc"' },
    { code: '42601', message: 'syntax error at or near "SELCT"' },
    { code: '42P01', message: 'relation "appointments" does not exist' },
    { code: '23503', message: 'insert or update on table violates foreign key constraint' },
    { code: '22007', message: 'invalid input syntax for type date' },
  ];
  for (const err of realErrors) {
    assert.equal(isTransientConnectionError(err), false, err.message);
  }
  assert.equal(isTransientConnectionError(null), false);
  assert.equal(isTransientConnectionError({}), false);
});

test('the client is told 503 with a retry-able message, never the socket text', () => {
  const answer = connectionErrorResponse();
  assert.equal(answer.status, 503);
  assert.equal(answer.error, CONNECTION_ERROR_MESSAGE);
  assert.match(answer.error, /try again/i);
  assert.doesNotMatch(answer.error, /pooler|terminated|socket|ECONN/i);
  assert.doesNotMatch(answer.error, /supabase/i);
});

test('a connection loss is not reported as a 400 or 409', () => {
  // Guards the regression this fixes: an unrecognised code fell through to 500
  // ("Database error: <socket text>") instead of 503.
  const poolerDrop = { message: 'Connection terminated unexpectedly' };
  assert.equal(isTransientConnectionError(poolerDrop), true);
  assert.equal(connectionErrorResponse().status, 503);
  assert.equal(postgresErrorResponse(poolerDrop), null);
});
