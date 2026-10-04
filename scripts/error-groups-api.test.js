// scripts/error-groups-api.test.js
// The Owner Error stats endpoint must present the active-monitor view:
// active groups in the main list, resolved groups separately, history intact,
// and the inactivity window configurable.
//
// The real router runs. Only the owner-auth boundary and the SQL execution are
// replaced (the auth boundary has its own tests: scripts/authorization.test.js).
// Every statement the route issues is captured, which is also how this proves
// the route only reads — resolved is a view, never a state change.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const HOUR = 3_600_000;
const NOW = Date.now();

// ── 1. Stub the auth middleware: this test is about grouping, not auth ──
const authPath = require.resolve('../src/middleware/auth');
const pass = (req, res, next) => next();
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  children: [],
  exports: { authenticate: pass, requireOwner: pass },
};

// ── 2. Fixture groups exactly as the aggregate query returns them ──
const fixtureGroups = [
  {
    // new: one sighting a minute ago → active
    message: 'api:new fault', digest: 'api:500:GET /b', severity: 'error', source: 'api',
    count: 1, first_seen: new Date(NOW - 60_000), last_seen: new Date(NOW - 60_000), affected_roles: null,
  },
  {
    // repeated: the existing GROUP BY already merged 9 occurrences → one group, active
    message: 'client:repeated fault', digest: 'client:TypeError', severity: 'error', source: 'client',
    count: 9, first_seen: new Date(NOW - 2 * HOUR), last_seen: new Date(NOW - 2 * HOUR), affected_roles: ['client'],
  },
  {
    // returned after being quiet: old first sighting, fresh last one → active again
    message: 'backend:returned fault', digest: 'backend:500:GET /c', severity: 'error', source: 'backend',
    count: 2, first_seen: new Date(NOW - 30 * HOUR), last_seen: new Date(NOW - 5 * 60_000), affected_roles: ['barber'],
  },
  {
    // stopped occurring 25 h ago → resolved, history stays
    message: 'backend:old fault', digest: 'backend:500:GET /d', severity: 'warning', source: 'backend',
    count: 7, first_seen: new Date(NOW - 72 * HOUR), last_seen: new Date(NOW - 25 * HOUR), affected_roles: ['owner'],
  },
];

// ── 3. Fake the SQL layer, capturing every statement ──
const statements = [];
const fakeQuery = async (text, params) => {
  statements.push({ text: text.replace(/\s+/g, ' ').trim(), params });
  if (/GROUP BY severity, source/.test(text)) {
    return {
      rows: [
        { severity: 'error', source: 'backend', count: 14 },
        { severity: 'warning', source: 'client', count: 5 },
      ],
    };
  }
  if (/GROUP BY message, digest, severity, source/.test(text)) return { rows: fixtureGroups };
  if (/date_trunc\('hour'/.test(text)) return { rows: [] };
  if (/COUNT\(DISTINCT user_id\)/.test(text)) return { rows: [{ count: 2 }] };
  if (/GROUP BY url/.test(text)) return { rows: [] };
  return { rows: [] };
};

const dbPath = require.resolve('../src/config/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  children: [],
  exports: { query: fakeQuery, pool: { end: async () => {} } },
};

// ── 4. The real router ──
const router = require('../src/routes/errors');
const app = express();
app.use(express.json());
app.use('/api/v1/errors', router);

let server;
let base;
before(async () => {
  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

async function getStats() {
  statements.length = 0;
  const res = await fetch(`${base}/api/v1/errors/stats?days=7`);
  return res.json();
}

test('only active groups appear in the main list', async () => {
  const body = await getStats();
  assert.equal(body.success, true);
  const names = body.data.topErrors.map((g) => g.message);
  assert.deepEqual(names, ['client:repeated fault', 'backend:returned fault', 'api:new fault'], 'active only, most frequent first');
  assert.equal(names.includes('backend:old fault'), false, 'a quiet group is never shown as active');
});

test('the repeated error is one active group, not one per occurrence', async () => {
  const body = await getStats();
  const repeated = body.data.topErrors.find((g) => g.message === 'client:repeated fault');
  assert.ok(repeated, 'the repeated group is present');
  assert.equal(repeated.count, 9, 'all occurrences stay aggregated in one group');
  assert.equal(body.data.topErrors.filter((g) => g.digest === 'client:TypeError').length, 1);
});

test('last_seen reflects the newest occurrence and first_seen the oldest', async () => {
  const body = await getStats();
  const returned = body.data.topErrors.find((g) => g.message === 'backend:returned fault');
  assert.ok(returned);
  assert.ok(
    Math.abs(new Date(returned.lastSeen).getTime() - (NOW - 5 * 60_000)) < 5_000,
    'last seen is the fresh occurrence'
  );
  assert.ok(
    Math.abs(new Date(returned.firstSeen).getTime() - (NOW - 30 * HOUR)) < 5_000,
    'first seen is the original occurrence'
  );
});

test('a group quiet past the window moves to resolved and keeps its history', async () => {
  const body = await getStats();
  assert.deepEqual(body.data.resolvedTopErrors.map((g) => g.message), ['backend:old fault']);
  const old = body.data.resolvedTopErrors[0];
  assert.equal(old.count, 7, 'the historical occurrences are still counted');
  assert.equal(body.data.activeGroupCount, 3);
  assert.equal(body.data.resolvedGroupCount, 1);
  assert.equal(body.data.activeWindowMs, 24 * HOUR);
});

test('resolved and active never mix', async () => {
  const body = await getStats();
  const active = new Set(body.data.topErrors.map((g) => g.message));
  for (const g of body.data.resolvedTopErrors) {
    assert.equal(active.has(g.message), false, `${g.message} appears in both lists`);
  }
});

test('different errors stay separate groups', async () => {
  const body = await getStats();
  assert.equal(body.data.activeGroupCount, 3);
  assert.equal(new Set(body.data.topErrors.map((g) => g.digest)).size, 3);
});

test('existing statistics still work alongside the split', async () => {
  const body = await getStats();
  assert.equal(body.data.totalErrors, 19);
  assert.equal(body.data.bySeverity.error, 14);
  assert.equal(body.data.bySeverity.warning, 5);
  assert.equal(body.data.bySource.backend, 14);
  assert.equal(body.data.bySource.client, 5);
  assert.equal(body.data.affectedUsers, 2);
  assert.equal(body.data.period, '7d');
  assert.ok(body.data.scheduler, 'scheduler health still rides along');
  assert.ok(Array.isArray(body.data.timeline));
  assert.ok(Array.isArray(body.data.topUrls));
});

test('the classification is read-only — the route issues SELECTs only', async () => {
  await getStats();
  assert.ok(statements.length >= 5, `expected the stats queries, saw ${statements.length}`);
  for (const s of statements) {
    assert.match(s.text, /^SELECT/i, `non-read statement: ${s.text.slice(0, 60)}`);
  }
});

test('a longer configured window reactivates a recently quiet group', async () => {
  const saved = process.env.ERROR_ACTIVE_WINDOW_HOURS;
  process.env.ERROR_ACTIVE_WINDOW_HOURS = '48';
  try {
    const body = await getStats();
    assert.equal(body.data.activeWindowMs, 48 * HOUR);
    const names = body.data.topErrors.map((g) => g.message);
    assert.ok(names.includes('backend:old fault'), '25h of quiet is active under a 48h window');
    assert.equal(body.data.resolvedGroupCount, 0);
  } finally {
    if (saved === undefined) delete process.env.ERROR_ACTIVE_WINDOW_HOURS;
    else process.env.ERROR_ACTIVE_WINDOW_HOURS = saved;
  }
});
