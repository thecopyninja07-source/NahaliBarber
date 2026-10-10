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
let fixtureGroups = [
  {
    // new: one sighting a minute ago → active
    message: 'api:new fault', digest: 'api:500:GET /b', severity: 'error', source: 'api',
    environment: 'production',
    count: 1, first_seen: new Date(NOW - 60_000), last_seen: new Date(NOW - 60_000), affected_roles: null,
  },
  {
    // repeated: the existing GROUP BY already merged 9 occurrences → one group, active
    message: 'client:repeated fault', digest: 'client:TypeError', severity: 'error', source: 'client',
    environment: 'development',
    count: 9, first_seen: new Date(NOW - 2 * HOUR), last_seen: new Date(NOW - 2 * HOUR), affected_roles: ['client'],
  },
  {
    // returned after being quiet: old first sighting, fresh last one → active again
    message: 'backend:returned fault', digest: 'backend:500:GET /c', severity: 'error', source: 'backend',
    environment: 'production',
    count: 2, first_seen: new Date(NOW - 30 * HOUR), last_seen: new Date(NOW - 5 * 60_000), affected_roles: ['barber'],
  },
  {
    // stopped occurring 25 h ago → resolved, history stays
    message: 'backend:old fault', digest: 'backend:500:GET /d', severity: 'warning', source: 'backend',
    environment: 'development',
    count: 7, first_seen: new Date(NOW - 72 * HOUR), last_seen: new Date(NOW - 25 * HOUR), affected_roles: ['owner'],
  },
];

// ── 3. Fake the SQL layer, capturing every statement ──
const statements = [];
// What the fake reports as deleted; a test that needs "nothing matched" sets 0.
let deleteRowCount = 3;
const fakeQuery = async (text, params) => {
  statements.push({ text: text.replace(/\s+/g, ' ').trim(), params });
  if (/GROUP BY severity, source/.test(text)) {
    return {
      rows: [
        { severity: 'error', source: 'backend', environment: 'production', count: 14 },
        { severity: 'warning', source: 'client', environment: 'development', count: 5 },
      ],
    };
  }
  if (/^\s*DELETE/i.test(text)) return { rows: [], rowCount: deleteRowCount };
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
  // The same rows, split by where they came from — a laptop fault is not news
  // about customers.
  assert.deepEqual(body.data.byEnvironment, { production: 14, development: 5, unknown: 0 });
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

// ── Where the fault happened ─────────────────────────────
// Both servers write to this table (a local `npm start` and Render share the
// DATABASE_URL), so the owner's page must keep the two apart.

test('the group query separates environments in the SQL itself', async () => {
  await getStats();
  const groupQuery = statements.find((s) => /GROUP BY message/.test(s.text));
  assert.match(
    groupQuery.text,
    /GROUP BY message, digest, severity, source, environment/,
    'a laptop fault and a live fault must not merge into one count'
  );
});

test('the same fault on the owner’s machine and on the live site is two rows', async () => {
  const saved = fixtureGroups;
  fixtureGroups = [
    {
      message: 'same fault', digest: 'client:TypeError', severity: 'error', source: 'client',
      environment: 'development',
      count: 40, first_seen: new Date(NOW - 3 * HOUR), last_seen: new Date(NOW - 60_000), affected_roles: null,
    },
    {
      message: 'same fault', digest: 'client:TypeError', severity: 'error', source: 'client',
      environment: 'production',
      count: 1, first_seen: new Date(NOW - 2 * HOUR), last_seen: new Date(NOW - 2 * HOUR), affected_roles: ['client'],
    },
  ];
  try {
    const body = await getStats();
    assert.equal(body.data.activeGroupCount, 2, 'one laptop fault and one customer fault are not one row');
    assert.deepEqual(
      body.data.topErrors.map((g) => [g.environment, g.count]),
      [['development', 40], ['production', 1]]
    );
  } finally {
    fixtureGroups = saved;
  }
});

test('a row whose address cannot say comes back as unknown, never as production', async () => {
  // Rows written before the column existed and whose url is a route shape: the
  // reading server's own NODE_ENV must not be used to guess, or the deployed API
  // would relabel every one of the owner's old local crashes as live.
  const saved = fixtureGroups;
  fixtureGroups = [
    {
      message: 'old backend fault', digest: 'backend:500:GET /e', severity: 'error', source: 'backend',
      environment: null,
      count: 1, first_seen: new Date(NOW - 60_000), last_seen: new Date(NOW - 60_000), affected_roles: null,
    },
  ];
  try {
    const body = await getStats();
    assert.equal(body.data.topErrors[0].environment, 'unknown');
  } finally {
    fixtureGroups = saved;
  }
});

// ── Clearing the history ─────────────────────────────────

async function clear(body) {
  statements.length = 0;
  const res = await fetch(`${base}/api/v1/errors/clear`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const deleteStatements = () => statements.filter((s) => /^DELETE/i.test(s.text));

test('clearing resolved history deletes only what stopped occurring', async () => {
  const { status, body } = await clear({ scope: 'resolved' });

  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.deleted, 3);
  const del = deleteStatements();
  assert.equal(del.length, 1, 'one statement, not one round trip per group');
  assert.match(del[0].text, /MAX\(created_at\) AS last_seen/, 'a group is resolved by its newest sighting');
  assert.deepEqual(del[0].params, [String(24 * HOUR)], 'the same inactivity window the page uses');
});

test('clearing everything refuses to run without an explicit confirmation', async () => {
  const refused = await clear({ scope: 'everything' });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.success, false);
  assert.equal(deleteStatements().length, 0, 'nothing may be deleted on an unconfirmed request');

  const confirmed = await clear({ scope: 'everything', confirm: true });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.deleted, 3);
  assert.match(deleteStatements()[0].text, /^DELETE FROM client_errors$/, 'every row, no predicate');
});

test('clearing one fault matches the five fields the page groups by', async () => {
  const { status, body } = await clear({
    scope: 'group',
    message: 'noisy fault',
    digest: null,
    severity: 'error',
    source: 'client',
    environment: 'development',
  });

  assert.equal(status, 200);
  assert.equal(body.data.deleted, 3);
  const del = deleteStatements()[0];
  assert.deepEqual(del.params, ['noisy fault', null, 'error', 'client', 'development']);
  // A null digest must match the null rows, not every row.
  assert.match(del.text, /IS NOT DISTINCT FROM/);
});

test('deleting one fault needs the message that names it', async () => {
  const { status, body } = await clear({ scope: 'group' });
  assert.equal(status, 400);
  assert.equal(body.success, false);
  assert.equal(deleteStatements().length, 0);
});

test('an unknown scope is refused rather than guessed at', async () => {
  const { status, body } = await clear({ scope: 'halfway' });
  assert.equal(status, 400);
  assert.equal(body.success, false);
  assert.equal(deleteStatements().length, 0);
});

test('deleting a single report needs a numeric id', async () => {
  statements.length = 0;
  const bad = await fetch(`${base}/api/v1/errors/not-an-id`, { method: 'DELETE' });
  assert.equal(bad.status, 400);
  assert.equal(deleteStatements().length, 0, 'a malformed id must not reach the database');

  const ok = await fetch(`${base}/api/v1/errors/42`, { method: 'DELETE' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).data.deleted, 3);
  assert.deepEqual(deleteStatements()[0].params, [42], 'the id is passed as a bound parameter');
});

test('a report that is already gone is a 404, not a silent success', async () => {
  deleteRowCount = 0;
  try {
    statements.length = 0;
    const res = await fetch(`${base}/api/v1/errors/43`, { method: 'DELETE' });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).success, false);
  } finally {
    deleteRowCount = 3;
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
