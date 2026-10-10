// scripts/error-pipeline.test.js
// One real failure must produce ONE stored error row — and only a failure.
//
// The duplicate this pins down: a thrown 500 used to be filed twice, because
// the global error handler records it and the response interceptor (which
// mirrors inline 5xx answers) recorded it again. When the handler maps the
// error the two messages differ — the raw one from the handler, the mapped
// body ('Database error: …') from the interceptor — so the recorder's
// digest+message de-duplication does NOT collapse them. The
// `res.locals.backendRecorded` flag is what makes it one row.
//
// The real errorHandler, the real interceptor and the real recorder all run
// here. Only the SQL execution is replaced, so no database is touched.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// 1) Swap the database module BEFORE the recorder loads. It keeps calling
//    `query()` for real; the fake only captures INSERTs.
const dbPath = require.resolve('../src/config/database');
const inserts = [];
const fakeQuery = async (text, params) => {
  if (/INSERT\s+INTO\s+client_errors/i.test(text)) inserts.push(params);
  return { rows: [], rowCount: 1 };
};
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  children: [],
  exports: { query: fakeQuery, pool: { end: async () => {} } },
};

const { backendFaultMirror } = require('../src/middleware/backendFaultMirror');
const { errorHandler } = require('../src/middleware/errorHandler');

// 2) The real pipeline, wired exactly like server.js: the interceptor before
//    the routes, the global error handler last.
const app = express();
app.use(express.json());
app.use(backendFaultMirror);

app.get('/boom', (req, res, next) => next(new Error('pipeline probe boom')));
app.get('/boom-other', (req, res, next) => next(new Error('pipeline probe boom two')));
app.get('/pg', (req, res, next) => {
  const err = new Error('pipeline probe pg');
  err.code = '42601'; // unmapped PG code → 500 with a mapped 'Database error: …' body
  next(err);
});
app.get('/conflict', (req, res, next) => {
  const err = new Error('pipeline probe duplicate');
  err.code = '23505'; // unique violation → 409, a business answer, not a fault
  next(err);
});
app.get('/inline', (req, res) => res.status(500).json({ success: false, error: 'pipeline probe inline' }));
// Exactly the shape a route produces when it builds its body as
// `'Failed to X: ' + error.message` and the message is empty.
app.get('/inline-bare', (req, res) =>
  res.status(500).json({ success: false, error: 'Failed to get unread count: ' })
);
app.use(errorHandler);

let server;
let base;

before(async () => {
  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Recording is fire-and-forget (setImmediate + async query), so give the event
// loop a moment before asserting.
async function settle() {
  await sleep(30);
  await new Promise((r) => setImmediate(r));
  await sleep(5);
}

const digests = () => inserts.map((p) => p[2]);

test('one thrown 500 → exactly one stored row', async () => {
  const res = await fetch(`${base}/boom`);
  assert.equal(res.status, 500);
  await settle();
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][0], 'pipeline probe boom');
  assert.equal(inserts[0][2], 'backend:500:GET /boom');
  assert.equal(inserts[0][3], 'GET /boom');
});

test('a repeated identical error is still de-duplicated', async () => {
  const res = await fetch(`${base}/boom`);
  assert.equal(res.status, 500);
  await settle();
  assert.equal(inserts.length, 1, 'the second identical failure filed no new row');
});

test('a genuinely different error stays its own row', async () => {
  const res = await fetch(`${base}/boom-other`);
  assert.equal(res.status, 500);
  await settle();
  assert.deepEqual(digests(), [
    'backend:500:GET /boom',
    'backend:500:GET /boom-other',
  ]);
});

test('a 500 the handler maps to a friendly body is filed once, with the raw message', async () => {
  const res = await fetch(`${base}/pg`);
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.error, 'Database error: pipeline probe pg');
  await settle();
  const pgRows = inserts.filter((p) => p[2] === 'backend:500:GET /pg');
  assert.equal(pgRows.length, 1, 'interceptor must not add a second row for the same failure');
  assert.equal(pgRows[0][0], 'pipeline probe pg');
});

test('a mapped business conflict (409) files no row at all', async () => {
  const res = await fetch(`${base}/conflict`);
  assert.equal(res.status, 409);
  await settle();
  assert.equal(inserts.filter((p) => String(p[2]).includes('/conflict')).length, 0);
});

test('an inline 500 is mirrored exactly once by the interceptor', async () => {
  const res = await fetch(`${base}/inline`);
  assert.equal(res.status, 500);
  await settle();
  const inlineRows = inserts.filter((p) => p[2] === 'backend:500:GET /inline');
  assert.equal(inlineRows.length, 1);
  assert.equal(inlineRows[0][0], 'pipeline probe inline');
});

test('a 500 whose message carries no detail is still filed with something to read', async () => {
  const res = await fetch(`${base}/inline-bare`);
  assert.equal(res.status, 500);
  await settle();
  const bareRows = inserts.filter((p) => p[2] === 'backend:500:GET /inline-bare');
  assert.equal(bareRows.length, 1);
  // The prefix names the operation, so it is kept — and the missing half is
  // stated outright instead of leaving the owner's page a dangling colon.
  assert.equal(bareRows[0][0], 'Failed to get unread count: (no detail)');
});
