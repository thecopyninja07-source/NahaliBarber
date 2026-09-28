'use strict';
// scripts/user-cache.test.js
//
//   npm test
//
// The auth middleware resolves the token's user on every request through
// src/utils/userCache, which reuses a very recent read and collapses concurrent
// reads into one query. Both of those are easy to break in a way no page shows
// until a barber is deactivated and keeps working for another 20 seconds — or
// until a dashboard stalls behind ten identical lookups. So the semantics are
// pinned here, with no database and no server.
//
// A short TTL is set BEFORE the module is loaded: it reads AUTH_CACHE_TTL_MS once
// at require time, and this test needs to watch an entry actually expire.

process.env.AUTH_CACHE_TTL_MS = '120';

const test = require('node:test');
const assert = require('node:assert/strict');

const cache = require('../src/utils/userCache');

const USER = { id: 'u-1', name: 'Youssef', role: 'barber', is_active: true };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a recent read is reused instead of hitting the database again', async () => {
  cache.clear();
  let calls = 0;
  const load = async () => { calls += 1; return USER; };

  const first = await cache.lookup('u-1', load);
  const second = await cache.lookup('u-1', load);

  assert.equal(calls, 1, 'the second lookup must not touch the loader');
  assert.deepEqual(first, USER);
  assert.deepEqual(second, USER);
});

test('each caller gets its own object, so one route cannot mutate the cached row', async () => {
  cache.clear();
  const load = async () => USER;

  const a = await cache.lookup('u-1', load);
  a.name = 'mutated by a route';
  const b = await cache.lookup('u-1', load);

  assert.equal(b.name, 'Youssef');
  assert.equal(USER.name, 'Youssef', 'the loader result must not be mutated either');
});

test('concurrent reads for one user collapse into a single query', async () => {
  cache.clear();
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const load = async () => { calls += 1; await gate; return USER; };

  const all = Promise.all(Array.from({ length: 10 }, () => cache.lookup('u-1', load)));
  release();
  const rows = await all;

  assert.equal(calls, 1, 'ten parallel page loads must issue one query');
  assert.ok(rows.every((row) => row.name === 'Youssef'));
});

test('an entry expires once its TTL lapses', async () => {
  cache.clear();
  let calls = 0;
  const load = async () => { calls += 1; return USER; };

  await cache.lookup('u-1', load);
  await sleep(cache.TTL_MS + 80);
  await cache.lookup('u-1', load);

  assert.equal(calls, 2, 'the read after the TTL must go to the database');
});

test('invalidateUser makes the next read go to the database immediately', async () => {
  cache.clear();
  let calls = 0;
  const load = async () => { calls += 1; return USER; };

  await cache.lookup('u-1', load);
  cache.invalidateUser('u-1');
  await cache.lookup('u-1', load);
  await cache.lookup('u-1', load);

  assert.equal(calls, 2, 'one reload, then reuse again');
});

test('a write landing during a read wins over that read', async () => {
  cache.clear();
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });

  const inFlight = cache.lookup('u-race', async () => {
    calls += 1;
    await gate;
    return { ...USER, name: 'stale' };
  });

  cache.invalidateUser('u-race'); // deactivated/changed while the read was in flight
  release();
  await inFlight;

  const after = await cache.lookup('u-race', async () => {
    calls += 1;
    return { ...USER, name: 'fresh' };
  });

  assert.equal(calls, 2, 'the stale in-flight result must not be served from the cache');
  assert.equal(after.name, 'fresh');
});

test('a failed read is never cached', async () => {
  cache.clear();
  let calls = 0;
  const load = async () => {
    calls += 1;
    if (calls === 1) throw new Error('connection reset');
    return USER;
  };

  await assert.rejects(() => cache.lookup('u-1', load));
  const row = await cache.lookup('u-1', load);

  assert.equal(calls, 2);
  assert.equal(row.name, 'Youssef');
});

test('AUTH_CACHE_TTL_MS=0 disables caching and de-duplication entirely', async () => {
  const modulePath = require.resolve('../src/utils/userCache');
  const previous = process.env.AUTH_CACHE_TTL_MS;

  process.env.AUTH_CACHE_TTL_MS = '0';
  delete require.cache[modulePath];
  const uncached = require('../src/utils/userCache');

  let calls = 0;
  const load = async () => { calls += 1; return USER; };
  await uncached.lookup('u-1', load);
  await uncached.lookup('u-1', load);

  assert.equal(calls, 2, 'every lookup must hit the loader when the cache is off');
  assert.equal(uncached.stats().enabled, false);

  process.env.AUTH_CACHE_TTL_MS = previous;
  delete require.cache[modulePath];
});
