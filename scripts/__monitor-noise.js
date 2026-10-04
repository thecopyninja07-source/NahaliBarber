#!/usr/bin/env node
// scripts/__monitor-noise.js — the owner's error feed must not be spam-able.
//
//   node scripts/__monitor-noise.js
//
// B8 regression. Three noise sources were found in the error monitor:
//   1. an unknown credibility UUID answered 500 (and tried to insert a row with
//      a bad FK), so a stray id became a monitored fault and a raw DB error;
//   2. every request to the same failing route filed its own row (one per call,
//      unbounded) because de-duplication keyed on the raw URL, including ids;
//   3. the public error intake accepted `source:'backend'` from the wire, so a
//      script could forge server faults (and any severity/role) into the feed.
//
// This script checks all three against the RUNNING API and the REAL database:
//   · routeShape() normalisation (pure unit checks);
//   · owner GET /credibility/<unknown uuid> → 404, no client_errors row;
//   · the backend recorder files one row per route per minute, url route-shaped;
//   · the public intake still stores a real browser crash, with severity/role
//     normalisation and `source:'backend'` coerced to 'client';
//   · a disallowed Origin is silently dropped for `source:'api'` when
//     CORS_ORIGIN is configured (checked in-process, on the real router).
//
// Every row this probe writes is deleted again and the client_errors count is
// asserted back to its baseline.

require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const ORIGIN = BASE.replace(/\/api\/v1$/, '');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
const sql = (t, p) => pool.query(t, p);

const results = [];
const ok = (name, passed, detail = '') => {
  results.push(passed);
  console.log(`  ${passed ? '✓' : '✕'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const MARK = `__monitor-noise ${Date.now()}`;
const countRows = async (where = '', params = []) =>
  Number((await sql(`SELECT count(*)::int n FROM client_errors ${where}`, params)).rows[0].n);
const rowsByMessage = async (msg) =>
  (await sql(`SELECT * FROM client_errors WHERE message = $1`, [msg])).rows;
const deleteByMessage = async (msg) =>
  Number((await sql(`DELETE FROM client_errors WHERE message = $1`, [msg])).rowCount);

async function api(method, path, { token, body, headers } = {}) {
  const init = { method, headers: {} };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (headers) Object.assign(init.headers, headers);
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
  return { status: res.status, body: parsed };
}

async function main() {
  const liveCorsConfigured = Boolean((process.env.CORS_ORIGIN || '').trim());
  const baseline = await countRows();
  console.log(`client_errors baseline: ${baseline}`);

  // ══ 1. routeShape: ids never become part of the route ═════════════════════
  console.log('\n1. route shapes are stable, ids and query strings are not part of them');
  const { routeShape } = require('../src/utils/routeShape');
  const uuidA = '11111111-2222-4333-8444-555555555555';
  const uuidB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  ok('a path UUID collapses to :id',
    routeShape('GET', `/api/v1/credibility/${uuidA}`) === 'GET /api/v1/credibility/:id',
    routeShape('GET', `/api/v1/credibility/${uuidA}`));
  ok('two different ids produce the same shape',
    routeShape('GET', `/api/v1/credibility/${uuidA}`) === routeShape('GET', `/api/v1/credibility/${uuidB}`));
  ok('the query string is stripped',
    routeShape('PUT', `/api/v1/appointments/${uuidA}/reschedule?trace=1&x=2`) === 'PUT /api/v1/appointments/:id/reschedule',
    routeShape('PUT', `/api/v1/appointments/${uuidA}/reschedule?trace=1`));
  ok('a hash is stripped too', routeShape('GET', `/api/v1/x?id=1#frag`) === 'GET /api/v1/x');
  ok('a non-uuid id is left alone (it is part of the route)',
    routeShape('GET', '/api/v1/appointments/123') === 'GET /api/v1/appointments/123');

  // ══ 2. unknown credibility UUID → 404, nothing recorded ═══════════════════
  console.log('\n2. an unknown credibility UUID is a 404, not a monitored 500');
  const owner = (await sql(`SELECT id FROM users WHERE email='owner@nahali.tn'`)).rows[0];
  const ownerToken = jwt.sign({ id: owner.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const unknown = uuidA;
  const unknownExists = await countRows('WHERE user_id = $1 OR url = $2', [unknown, unknown]);
  ok('the probe uuid does not exist in client_errors', unknownExists === 0);
  const before = await countRows();
  const cred = await api('GET', `/credibility/${unknown}`, { token: ownerToken });
  await wait(600); // the recorder is fire-and-forget
  const after = await countRows();
  ok('unknown credibility uuid answers 404', cred.status === 404, `HTTP ${cred.status} ${JSON.stringify(cred.body).slice(0, 120)}`);
  ok('the 404 body is the normal error shape', cred.body?.success === false, JSON.stringify(cred.body).slice(0, 120));
  ok('no client_errors row was written', after === before, `count ${before} → ${after}`);

  // ══ 3. repeated identical-route faults collapse to one row ════════════════
  console.log('\n3. the backend recorder de-duplicates by route shape (one row per minute)');
  const { recordBackendError } = require('../src/utils/backendMonitor');
  const faultMsg = `${MARK} deadlock probe`;
  await recordBackendError({
    status: 500, method: 'PUT',
    path: `/api/v1/appointments/${uuidA}/reschedule?trace=one`,
    message: faultMsg, stack: 'Error: deadlock detected', severity: 'error',
  });
  await recordBackendError({
    status: 500, method: 'PUT',
    path: `/api/v1/appointments/${uuidB}/reschedule?trace=two`,
    message: faultMsg, stack: 'Error: deadlock detected', severity: 'error',
  });
  const faultRows = await rowsByMessage(faultMsg);
  ok('two calls to the same failing route file ONE row', faultRows.length === 1, `${faultRows.length} row(s)`);
  const fault = faultRows[0];
  ok('the stored url is the route shape, not the raw url',
    fault?.url === 'PUT /api/v1/appointments/:id/reschedule', String(fault?.url));
  ok('no query string reaches the feed', !String(fault?.url || '').includes('?'), String(fault?.url));
  ok('the row is a backend-source fault', fault?.source === 'backend' && fault?.severity === 'error',
    `source=${fault?.source} severity=${fault?.severity}`);
  ok('the stored digest keys on the route, not the id',
    String(fault?.digest || '').startsWith('backend:500:PUT /api/v1/appointments/:id/reschedule'), String(fault?.digest));

  // ══ 4. public intake: real crashes stored, wire claims normalised ═════════
  console.log('\n4. the public intake stores a real crash but not forged metadata');
  const legitMsg = `${MARK} client crash`;
  const legit = await api('POST', '/errors', {
    body: { message: legitMsg, stack: 'TypeError: x is undefined\n  at Page (app.js:1:1)',
      severity: 'fatal', userRole: 'barber', source: 'client', url: 'http://localhost:3000/client/dashboard' },
  });
  ok('a browser crash report is accepted', legit.status === 200 && legit.body?.success === true, `HTTP ${legit.status}`);
  await wait(600);
  const legitRow = (await rowsByMessage(legitMsg))[0];
  ok('it is persisted for the owner to read', Boolean(legitRow), legitRow ? `severity=${legitRow.severity}` : 'no row');
  ok('its severity stays fatal', legitRow?.severity === 'fatal', String(legitRow?.severity));
  ok('its role stays barber', legitRow?.user_role === 'barber', String(legitRow?.user_role));

  const forgedMsg = `${MARK} forged metadata`;
  const forged = await api('POST', '/errors', {
    body: { message: forgedMsg, severity: 'nuclear', userId: 'not-a-uuid', userRole: 'superadmin', source: 'backend' },
  });
  await wait(600);
  const forgedRow = (await rowsByMessage(forgedMsg))[0];
  ok('a wire report claiming source:backend is stored as client', forgedRow?.source === 'client', String(forgedRow?.source));
  ok('an unknown severity falls back to error', forgedRow?.severity === 'error', String(forgedRow?.severity));
  ok('a malformed user id is dropped', forgedRow?.user_id === null, String(forgedRow?.user_id));
  ok('an unknown role is dropped', forgedRow?.user_role === null, String(forgedRow?.user_role));
  ok('intake still reports success (no retry storm)', forged.status === 200);

  // ══ 5. api-source reports are gated by CORS_ORIGIN (in-process, real router)
  console.log('\n5. with CORS_ORIGIN configured, an unknown Origin cannot forge api faults');
  const ALLOWED = 'https://app.nahali.example';
  process.env.CORS_ORIGIN = ALLOWED;
  const errorsPath = require.resolve('../src/routes/errors');
  delete require.cache[errorsPath]; // read CORS_ORIGIN at load time
  const router = require(errorsPath);
  const app = express();
  app.use(express.json());
  app.use('/api/v1/errors', router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  const post = (origin, message) => fetch(`http://127.0.0.1:${port}/api/v1/errors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ message, source: 'api', severity: 'fatal' }),
  }).then((r) => r.status);

  const droppedMsg = `${MARK} dropped origin api fault`;
  const keptMsg = `${MARK} allowed origin api fault`;
  const droppedStatus = await post('https://evil.example', droppedMsg);
  const keptStatus = await post(ALLOWED, keptMsg);
  await wait(600);
  const droppedRows = await rowsByMessage(droppedMsg);
  const keptRows = await rowsByMessage(keptMsg);
  ok('the disallowed origin is answered 200 (silently dropped)', droppedStatus === 200, `HTTP ${droppedStatus}`);
  ok('the disallowed api report writes NO row', droppedRows.length === 0, `${droppedRows.length} row(s)`);
  ok('the allowed origin api report is still stored', keptRows.length === 1 && keptRows[0].source === 'api',
    `${keptRows.length} row(s), source=${keptRows[0]?.source}`);
  await new Promise((r) => server.close(r));

  // ══ 6. dev-open behavior, explicitly (this API has no CORS_ORIGIN set) ════
  console.log('\n6. dev default: no CORS_ORIGIN configured means api reports stay open');
  if (!liveCorsConfigured) {
    const devMsg = `${MARK} dev-open api fault`;
    const dev = await api('POST', '/errors', {
      body: { message: devMsg, source: 'api', severity: 'warning' }, headers: { Origin: 'https://whatever.example' },
    });
    await wait(600);
    const devRow = (await rowsByMessage(devMsg))[0];
    ok('unset CORS_ORIGIN accepts an api report from any origin (documented dev default)',
      dev.status === 200 && devRow?.source === 'api', `HTTP ${dev.status} source=${devRow?.source}`);
  } else {
    console.log('  · skipped: this API runs with CORS_ORIGIN configured');
  }
  delete process.env.CORS_ORIGIN; // do not leak the section-5 fixture

  // ══ 7. cleanup and baseline ═══════════════════════════════════════════════
  console.log('\n7. every probe row is removed again');
  const deleted = await countRows('WHERE message LIKE $1', [`${MARK}%`]);
  const n = Number((await sql(`DELETE FROM client_errors WHERE message LIKE $1`, [`${MARK}%`])).rowCount);
  ok('all probe rows deleted', n === deleted, `${n}/${deleted}`);
  const final = await countRows();
  ok('client_errors is back to its baseline', final === baseline, `baseline ${baseline}, now ${final}`);

  const passed = results.filter(Boolean).length;
  console.log(`\n================ ${passed}/${results.length} checks passed ================`);
  await pool.end();
  process.exit(passed === results.length ? 0 : 1);
}

main().catch(async (e) => {
  console.error('probe crashed:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
