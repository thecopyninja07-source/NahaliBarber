#!/usr/bin/env node
// scripts/fetch-retry-policy.test.js — the retry policy of frontend fetchWithRetry.
//
//   npm test            (from the repository root)
//   node scripts/fetch-retry-policy.test.js
//
// Regression guard for B7: a failed request may only be replayed automatically
// when replaying it cannot create a second record. GET/HEAD are always safe;
// every other method needs an explicit `retryNonIdempotent` opt-in from the
// call site. The 5xx path and the network-error path must BOTH honour that
// (a network error is the weakest proof of all that a POST did not land).
//
// The module is TypeScript, so the test loads the REAL source, transpiles it
// with the TypeScript compiler that ships with the frontend, and runs it in a
// vm with mocked `fetch` / offline queue / API-status reporter. That exercises
// the shipped code itself, not a re-implementation of its policy.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const SRC_PATH = path.join(__dirname, '..', 'frontend', 'src', 'lib', 'fetchWithRetry.ts');
const SOURCE = fs.readFileSync(SRC_PATH, 'utf8');
const TS = require(path.join(__dirname, '..', 'frontend', 'node_modules', 'typescript'));

const COMPILED = TS.transpileModule(SOURCE, {
  compilerOptions: {
    module: TS.ModuleKind.CommonJS,
    target: TS.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
  fileName: 'fetchWithRetry.ts',
}).outputText;

const okResponse = (status = 200, body = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: () => null },
  json: async () => body,
  // fetchWithRetry clones the response before reading a refusal `code`, so the
  // caller's own res.json() still works.
  clone: () => ({ json: async () => body }),
});

/**
 * Load the real module in a sandbox.
 * @param {Function} fetchImpl (attempt, url, init) => Response | throws
 * @param {boolean} online whether the (mocked) offline queue says we're online
 */
function loadModule(fetchImpl, { online = true } = {}) {
  const calls = [];
  const queued = [];
  const failures = [];
  const reachable = [];
  const state = { online };

  const offlineQueue = {
    isOnline: () => state.online,
    // Mirrors the real queue's GET-only rule so a queued mutation would show up
    // as a bug here instead of vanishing into a no-op.
    enqueue: (url, init) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method !== 'GET') return false;
      queued.push({ url, init });
      return true;
    },
  };
  const apiStatus = {
    reportApiFailure: (kind, extra) => failures.push({ kind, extra }),
    reportApiReachable: (info) => reachable.push(info),
  };
  const expired = [];
  const sessionExpiry = {
    reportAuthExpired: () => expired.push(true),
  };

  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (id) => {
      if (id === './offlineQueue') return offlineQueue;
      if (id === './apiStatus') return apiStatus;
      if (id === './sessionExpiry') return sessionExpiry;
      throw new Error(`unexpected require(${id})`);
    },
    fetch: async (url, init) => {
      calls.push({ url, method: (init?.method || 'GET').toUpperCase(), init });
      return fetchImpl(calls.length, url, init);
    },
    setTimeout,
    clearTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(COMPILED, sandbox, { filename: 'fetchWithRetry.ts' });

  return {
    fetchWithRetry: moduleObj.exports.fetchWithRetry,
    calls,
    queued,
    failures,
    reachable,
    expired,
    setOnline: (v) => { state.online = v; },
  };
}

// Every call in these tests uses baseDelayMs:1 so backoff sleeps resolve fast.
const OPTS = { baseDelayMs: 1, maxDelayMs: 2 };
const seq = (...outcomes) => (attempt) => {
  const outcome = outcomes[Math.min(attempt - 1, outcomes.length - 1)];
  if (outcome === 'network') throw new TypeError('Failed to fetch');
  return okResponse(outcome);
};

test('fetchWithRetry: GET and HEAD are retried on 5xx', async () => {
  const env = loadModule(seq(500, 500, 200));
  const res = await env.fetchWithRetry('/api/v1/thing', undefined, OPTS);
  assert.equal(res.status, 200);
  assert.equal(env.calls.length, 3, 'GET should have been sent 3 times (2 retries)');
  assert.equal(env.reachable.at(-1).loaded, true);

  const head = loadModule(seq(503, 200));
  const headRes = await head.fetchWithRetry('/api/v1/thing', { method: 'HEAD' }, OPTS);
  assert.equal(headRes.status, 200);
  assert.equal(head.calls.length, 2, 'HEAD should be treated exactly like GET');
});

test('fetchWithRetry: a GET that keeps failing stops after the retry budget', async () => {
  const env = loadModule(seq(500));
  const res = await env.fetchWithRetry('/api/v1/thing', undefined, OPTS);
  assert.equal(res.status, 500, 'the last response is returned, not thrown');
  assert.equal(env.calls.length, 3, 'default retries=2 means 3 attempts total');
  assert.ok(env.failures.some((f) => f.kind === 'server'));
});

test('fetchWithRetry: unsafe mutations are NOT retried on 5xx', async () => {
  const env = loadModule(seq(500, 200));
  const res = await env.fetchWithRetry('/api/v1/appointments', { method: 'POST', body: '{}' }, OPTS);
  assert.equal(res.status, 500);
  assert.equal(env.calls.length, 1, 'a creating POST must never be replayed automatically');
  assert.ok(env.failures.some((f) => f.kind === 'server'), 'the failure is still reported');
});

test('fetchWithRetry: a network error on an unsafe mutation is not retried (response may have been sent)', async () => {
  const env = loadModule(seq('network'));
  await assert.rejects(
    env.fetchWithRetry('/api/v1/messages', { method: 'POST', body: '{}' }, OPTS),
    /Failed to fetch/
  );
  assert.equal(env.calls.length, 1);
  assert.equal(env.queued.length, 0, 'a mutation is never queued for offline replay either');
  assert.ok(env.failures.some((f) => f.kind === 'unreachable'));
});

test('fetchWithRetry: a mutation while offline is neither sent twice nor queued', async () => {
  const env = loadModule(seq(200), { online: false });
  await assert.rejects(
    env.fetchWithRetry('/api/v1/services', { method: 'POST', body: '{}' }, OPTS),
    /offline/
  );
  assert.equal(env.calls.length, 0, 'the offline fast-fail fires before any request');
  assert.equal(env.queued.length, 0, 'only GETs belong in the offline queue');
});

test('fetchWithRetry: a GET while offline is queued for replay (existing behavior intact)', async () => {
  const env = loadModule(seq(200), { online: false });
  await assert.rejects(env.fetchWithRetry('/api/v1/barbers', undefined, OPTS));
  assert.equal(env.queued.length, 1);
  assert.equal(env.queued[0].url, '/api/v1/barbers');
  assert.ok(env.failures.some((f) => f.kind === 'offline'));
});

test('fetchWithRetry: retryNonIdempotent opts an idempotent write in', async () => {
  const put = loadModule(seq(500, 200));
  const putRes = await put.fetchWithRetry('/api/v1/services/1', { method: 'PUT' }, { ...OPTS, retryNonIdempotent: true });
  assert.equal(putRes.status, 200);
  assert.equal(put.calls.length, 2, 'an opted-in PUT is replayed');

  const del = loadModule(seq('network', 200));
  const delRes = await del.fetchWithRetry('/api/v1/services/1', { method: 'DELETE' }, { ...OPTS, retryNonIdempotent: true });
  assert.equal(delRes.status, 200);
  assert.equal(del.calls.length, 2, 'an opted-in DELETE recovers from a network error');
});

test('fetchWithRetry: 4xx and 429 are never retried, whatever the method', async () => {
  const notFound = loadModule(seq(404));
  const nf = await notFound.fetchWithRetry('/api/v1/thing', undefined, OPTS);
  assert.equal(nf.status, 404);
  assert.equal(notFound.calls.length, 1);
  assert.equal(notFound.reachable.at(-1).loaded, false);

  const throttled = loadModule(seq(429, 200));
  const t = await throttled.fetchWithRetry('/api/v1/thing', undefined, OPTS);
  assert.equal(t.status, 429);
  assert.equal(throttled.calls.length, 1, 'a 429 is a client-budget answer, not a server fault');
  assert.ok(throttled.failures.some((f) => f.kind === 'throttled'));
});

test('fetchWithRetry: the shipped policy gates both retry paths on the method', () => {
  assert.match(SOURCE, /const method = \(init\?\.method \|\| 'GET'\)\.toUpperCase\(\);/);
  assert.match(SOURCE, /const mayRetry = retryNonIdempotent \|\| method === 'GET' \|\| method === 'HEAD';/);
  assert.match(SOURCE, /if \(res\.status >= 500 && mayRetry && attempt < retries\)/);
  assert.match(SOURCE, /if \(!mayRetry\) break;/);
});

test('fetchWithRetry: only the two idempotent service-settings calls opt in', () => {
  const root = path.join(__dirname, '..', 'frontend', 'src');
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      if (full === SRC_PATH) continue; // the library itself declares the option
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('retryNonIdempotent')) {
        hits.push({ rel: path.relative(path.join(__dirname, '..'), full).replace(/\\/g, '/'), text });
      }
    }
  };
  walk(root);

  assert.deepEqual(hits.map((h) => h.rel), ['frontend/src/app/barber/settings/page.tsx'],
    `only the settings page may opt into replaying writes; found: ${hits.map((h) => h.rel).join(', ') || 'none'}`);

  const page = hits[0].text;
  assert.match(page, /\{ retryNonIdempotent: !!editingService \}/,
    'the PUT (update) opts in only when editing an existing service; the POST (create) must not');
  assert.match(page, /\{ retryNonIdempotent: true \}/, 'the DELETE is idempotent and opts in');
  assert.equal((page.match(/retryNonIdempotent/g) || []).length, 2, 'exactly two call sites');
});

test('fetchWithRetry: the offline queue still refuses mutations (source guard)', () => {
  const queue = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'src', 'lib', 'offlineQueue.ts'), 'utf8');
  assert.match(queue, /if \(method !== 'GET'\) return false;/);
});

// ── Session expiry (Batch B, A2) ────────────────────────────────────────────

test('fetchWithRetry: a coded 401 on a token-carrying request reports the session expired, without retrying', async () => {
  const env = loadModule(() => okResponse(401, { success: false, code: 'TOKEN_EXPIRED', error: 'Token expired. Please login again.' }));
  const res = await env.fetchWithRetry('/api/v1/appointments', { headers: { Authorization: 'Bearer stale' } }, OPTS);
  assert.equal(res.status, 401);
  assert.equal(env.calls.length, 1, 'a refused session is never replayed');
  assert.equal(env.expired.length, 1, 'the session-expiry handler ran exactly once');
});

test('fetchWithRetry: a 401 WITHOUT the API code is a business answer and keeps the session', async () => {
  const env = loadModule(() => okResponse(401, { success: false, error: 'Current password is incorrect' }));
  const res = await env.fetchWithRetry('/api/v1/auth/password', {
    method: 'PUT',
    headers: { Authorization: 'Bearer valid' },
    body: '{}',
  }, { ...OPTS, retryNonIdempotent: true });
  assert.equal(res.status, 401);
  assert.equal(env.expired.length, 0, 'a wrong current password must not log the user out');
});

test('fetchWithRetry: a 401 on an anonymous request (bad login) leaves the session alone', async () => {
  const env = loadModule(() => okResponse(401, { success: false, code: 'TOKEN_EXPIRED', error: 'Invalid email or password' }));
  const res = await env.fetchWithRetry('/api/v1/auth/login', { method: 'POST', body: '{}' }, OPTS);
  assert.equal(res.status, 401);
  assert.equal(env.expired.length, 0, 'login has no session to expire');
});

test('fetchWithRetry: the session-expiry trigger is wired into the shipped source', () => {
  assert.match(SOURCE, /import \{ reportAuthExpired \} from '\.\/sessionExpiry';/);
  assert.match(SOURCE, /if \(res\.status === 401 && carriesAuthorization\(init\) && \(await refusedSession\(res\)\)\)/);
  assert.match(SOURCE, /reportAuthExpired\(\);/);
});
