#!/usr/bin/env node
// scripts/__error-alerts.js — prove the new-error alert end to end.
//
//   node scripts/__error-alerts.js
//
// Runs against the RUNNING api and the real database. Restart the API first if
// the alert code changed since it booted.
//
// What it proves:
//   · one POST /errors with a brand-new message files the error row and
//     creates exactly ONE owner notification of type 'error.alert', pointing
//     at /owner/errors;
//   · an identical second POST — the same error group — creates NO second
//     notification: the phone stays quiet while the fault is still active;
//   · cleanup deletes the probe rows again and reports the restored counts.
//
// The notification is delivered for real, so the owner's subscribed devices
// receive one clearly-labelled AUDIT-TEST push. That is the honest end-to-end
// path — the same thing scripts/__push-e2e.js does on purpose.

require('dotenv').config();
const { Pool } = require('pg');

const API = process.env.API_URL || 'http://localhost:5000';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let total = 0;

function check(name, ok, detail = '') {
  total += 1;
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}`);
    return true;
  }
  console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  return false;
}

async function postError(message) {
  const res = await fetch(`${API}/api/v1/errors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, severity: 'error', source: 'client', url: '/audit-test' }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function alertRows(body) {
  const { rows } = await pool.query(
    "SELECT id, user_id, title, message, type, data FROM notifications WHERE type = 'error.alert' AND message = $1 ORDER BY created_at",
    [body]
  );
  return rows;
}

(async () => {
  const probe = `AUDIT-TEST error alert probe ${Date.now()}`;
  const body = probe.slice(0, 120);

  const before = (
    await pool.query(
      `SELECT (SELECT count(*)::int FROM client_errors) AS errors,
              (SELECT count(*)::int FROM notifications) AS notifications`
    )
  ).rows[0];

  const owner = (
    await pool.query("SELECT id FROM users WHERE email = 'owner@nahali.tn'")
  ).rows[0];
  if (!owner) {
    console.error('Missing owner@nahali.tn — run: npm run seed');
    process.exit(1);
  }

  console.log(`Error alerts — api ${API}`);
  console.log(`probe: ${probe}\n`);

  try {
    // 1) A brand-new error type rings once.
    const first = await postError(probe);
    check('POST /errors answers 200', first.status === 200, `status ${first.status}`);

    let rings = [];
    for (let i = 0; i < 20 && rings.length === 0; i += 1) {
      await sleep(500);
      rings = await alertRows(body);
    }
    check('the new error type created exactly one owner notification', rings.length === 1, `found ${rings.length}`);
    if (rings.length > 0) {
      const ring = rings[0];
      const data = ring.data && typeof ring.data === 'object' ? ring.data : {};
      check('the notification went to the owner', ring.user_id === owner.id, `user_id ${ring.user_id}`);
      check('the notification points at the error page', String(data.url || '').includes('/owner/errors'), `data ${JSON.stringify(ring.data)}`);
      check('the notification is labelled as an error alert', ring.type === 'error.alert', `type ${ring.type}`);
    }

    // 2) The same group again — already active, no second ring.
    const second = await postError(probe);
    check('the repeat POST also answers 200', second.status === 200, `status ${second.status}`);
    await sleep(1500);
    const after = await alertRows(body);
    check('the repeat of an active group stays silent', after.length === 1, `found ${after.length}`);

    const stored = (
      await pool.query('SELECT count(*)::int AS n FROM client_errors WHERE message = $1', [probe])
    ).rows[0].n;
    check('both probe errors were still recorded on the page', stored === 2, `rows ${stored}`);
  } finally {
    // 3) Cleanup: probe rows out, baseline counts back.
    const removedErrors = (
      await pool.query('DELETE FROM client_errors WHERE message = $1', [probe])
    ).rowCount;
    const removedRings = (
      await pool.query("DELETE FROM notifications WHERE type = 'error.alert' AND message = $1", [body])
    ).rowCount;

    const afterCounts = (
      await pool.query(
        `SELECT (SELECT count(*)::int FROM client_errors) AS errors,
                (SELECT count(*)::int FROM notifications) AS notifications`
      )
    ).rows[0];

    console.log('\nCleanup:');
    check('probe error rows removed', removedErrors === 2, `removed ${removedErrors}`);
    check('probe notifications removed', removedRings === 1, `removed ${removedRings}`);
    check(
      'client_errors is back to its baseline',
      afterCounts.errors === before.errors,
      `before ${before.errors}, now ${afterCounts.errors}`
    );
    check(
      'notifications is back to its baseline',
      afterCounts.notifications === before.notifications,
      `before ${before.notifications}, now ${afterCounts.notifications}`
    );
  }

  await pool.end();
  console.log(`\n${passed}/${total} checks passed`);
  process.exit(passed === total ? 0 : 1);
})().catch(async (error) => {
  console.error(error);
  await pool.end().catch(() => {});
  process.exit(1);
});
