#!/usr/bin/env node
// scripts/__authz-regression.js — the Phase-1 authorization fixes, proved over HTTP.
//
//   node scripts/__authz-regression.js          (API must be running on :5000)
//
// The unit tests in scripts/authorization.test.js pin the RULES; this proves the
// WIRING — that each route actually asks for them, with real accounts, real
// tokens and the real database. Everything it creates it deletes, and every row
// it edits it restores from the value it read first. Exit code 0 = all good.
//
// What it asserts, per rule:
//   · registering a barber needs an owner session (public / client / stranger
//     tokens are refused, and the barber it does create cannot create more);
//   · owner signup still needs the configured secret;
//   · a conversation accepts a message from its members and refuses a stranger
//     even when they hold the conversation id;
//   · client→client messaging is still refused through the receiver path;
//   · a messaging search shows no private contact fields, and only the people
//     the caller may actually message;
//   · the barber list never offers a deactivated account;
//   · credibility and revenue follow owner/self/served-client rules;
//   · a barber cannot book on another barber's calendar (and still can on
//     their own);
//   · the old behaviours that must NOT change (401, 400 on a bad uuid, 404 on
//     somebody else's notification).

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const STAMP = Date.now();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 6,
});
const sql = (t, p) => pool.query(t, p).then((r) => r.rows);

const checks = [];
const pass = (name, detail = '') => { checks.push({ name, ok: true, detail }); console.log(`✓ ${name}${detail ? ' — ' + detail : ''}`); };
const fail = (name, detail = '') => { checks.push({ name, ok: false, detail }); console.log(`✗ ${name}${detail ? ' — ' + detail : ''}`); };
const expect = (ok, name, detail = '') => (ok ? pass(name, detail) : fail(name, detail));

const ACCOUNTS = {
  owner: 'owner@nahali.tn',
  barber: 'youssef@nahali.tn',      // has served clients
  barber2: 'ahmed@nahali.tn',       // the "somebody else's calendar" barber
  client: 'karim@test.tn',          // low-credibility client, is in conversations
  client2: 'omar@test.tn',          // the "another customer" client
};

// Tokens are minted from the same secret the server uses: logging in would only
// add the auth rate limiter to a test about authorization.
function tokenFor(user) {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

const users = {};
async function loadAccounts() {
  for (const [key, email] of Object.entries(ACCOUNTS)) {
    const row = (await sql('SELECT id, email, role, name FROM users WHERE email = $1', [email]))[0];
    if (!row) throw new Error(`fixture missing: ${email}`);
    users[key] = { ...row, token: tokenFor(row) };
  }
}

async function req(actor, method, path, body, rawToken) {
  const token = rawToken !== undefined ? rawToken : (actor ? users[actor]?.token : null);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw */ }
  return { status: res.status, json, text };
}

const cleanup = { users: [], appointments: [], messages: [], conversations: [], waiting: [] };

(async () => {
  await loadAccounts();

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== A. only the owner creates barbers ===');
  // ═══════════════════════════════════════════════════════════════════════
  const barberEmail = `authz-barber-${STAMP}@audit.local`;

  let r = await req(null, 'POST', '/auth/register', {
    email: barberEmail, password: 'test1234', name: 'Authz Barber', role: 'barber',
  });
  expect(r.status === 403, 'an anonymous request cannot register a barber', `HTTP ${r.status}`);
  const leaked = await sql('SELECT id FROM users WHERE email = $1', [barberEmail]);
  expect(leaked.length === 0, '  …and no account was created', `${leaked.length} row(s)`);

  r = await req('client', 'POST', '/auth/register', {
    email: barberEmail, password: 'test1234', name: 'Authz Barber', role: 'barber',
  });
  expect(r.status === 403, 'a CLIENT cannot register a barber', `HTTP ${r.status}`);

  r = await req('barber', 'POST', '/auth/register', {
    email: barberEmail, password: 'test1234', name: 'Authz Barber', role: 'barber',
  });
  expect(r.status === 403, 'a BARBER cannot register another barber', `HTTP ${r.status}`);

  r = await req('owner', 'POST', '/auth/register', {
    email: barberEmail, password: 'test1234', name: 'Authz Barber', role: 'barber',
  });
  expect(r.status === 201, "the OWNER can register a barber (the owner portal's flow)", `HTTP ${r.status} ${r.json?.error || ''}`);
  const created = (await sql('SELECT id, role FROM users WHERE email = $1', [barberEmail]))[0];
  if (created) cleanup.users.push(created.id);
  expect(created?.role === 'barber', '  …and the account really is a barber', `role=${created?.role}`);

  if (created) {
    const barberToken = jwt.sign(
      { id: created.id, email: barberEmail, role: 'barber' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    r = await req(null, 'POST', '/auth/register', {
      email: `authz-barber2-${STAMP}@audit.local`, password: 'test1234', name: 'Nope', role: 'barber',
    }, barberToken);
    expect(r.status === 403, 'the newly created barber cannot create further barbers', `HTTP ${r.status}`);
  }

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== B. owner signup still needs the configured secret ===');
  // ═══════════════════════════════════════════════════════════════════════
  r = await req(null, 'POST', '/auth/register', {
    email: `authz-owner-${STAMP}@audit.local`, password: 'test1234', name: 'Authz Owner', role: 'owner',
  });
  expect(r.status === 403, 'owner signup without x-owner-secret is refused', `HTTP ${r.status}`);
  r = await req(null, 'POST', '/auth/register', {
    email: `authz-owner-${STAMP}@audit.local`, password: 'test1234', name: 'Authz Owner', role: 'owner',
  }, undefined);
  expect(r.status !== 201, '  …and no owner account was created',
    `${(await sql('SELECT count(*)::int AS n FROM users WHERE email = $1', [`authz-owner-${STAMP}@audit.local`]))[0].n} row(s)`);

  // The secret-configured path still works (proved by hash, never by printing it).
  r = await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-owner-secret': process.env.OWNER_REGISTRATION_SECRET || 'unset' },
    body: JSON.stringify({
      email: `authz-owner-ok-${STAMP}@audit.local`, password: 'test1234', name: 'Authz Owner OK', role: 'owner',
    }),
  });
  expect(r.status === 201, 'owner signup WITH the right secret still works', `HTTP ${r.status}`);
  const ownerOk = (await sql('SELECT id FROM users WHERE email = $1', [`authz-owner-ok-${STAMP}@audit.local`]))[0];
  if (ownerOk) cleanup.users.push(ownerOk.id);

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== C. messages: membership cannot be spoofed ===');
  // ═══════════════════════════════════════════════════════════════════════
  const mine = (await sql(
    `SELECT id, user1_id, user2_id, last_message, last_message_at
       FROM conversations
      WHERE user1_id = $1 OR user2_id = $1 LIMIT 1`, [users.client.id]))[0];
  const foreign = (await sql(
    `SELECT id, user1_id, user2_id FROM conversations
      WHERE user1_id <> $1 AND user2_id <> $1 LIMIT 1`, [users.client.id]))[0];

  if (foreign) {
    r = await req('client', 'POST', '/messages', { conversation_id: foreign.id, content: 'AUTHZ-INJECTION' });
    expect(r.status === 403, "a stranger cannot write into a conversation they are not in", `HTTP ${r.status} ${r.json?.error || ''}`);
    const injected = await sql('SELECT id FROM messages WHERE content = $1', ['AUTHZ-INJECTION']);
    expect(injected.length === 0, '  …and nothing was written', `${injected.length} row(s)`);
  }

  if (mine) {
    const receiver = mine.user1_id === users.client.id ? mine.user2_id : mine.user1_id;
    const before = { last_message: mine.last_message, last_message_at: mine.last_message_at };
    r = await req('client', 'POST', '/messages', { conversation_id: mine.id, content: `AUTHZ-OK-${STAMP}` });
    expect(r.status === 201, 'a participant can still send in their own conversation', `HTTP ${r.status}`);
    const sent = (await sql('SELECT id, sender_id, receiver_id FROM messages WHERE content = $1', [`AUTHZ-OK-${STAMP}`]))[0];
    if (sent) {
      cleanup.messages.push(sent.id);
      expect(sent.sender_id === users.client.id && sent.receiver_id === receiver,
        '  …addressed to the other member, untouched by the new check');
    }
    cleanup.conversations.push({ id: mine.id, ...before });

    r = await req('client', 'POST', '/messages', { receiver_id: users.client2.id, content: `AUTHZ-C2C-${STAMP}` });
    expect(r.status === 403, 'client → client direct messages are still refused', `HTTP ${r.status}`);
  } else {
    fail('found a conversation the client belongs to', 'no fixture');
  }

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== D. the customer directory is closed ===');
  // ═══════════════════════════════════════════════════════════════════════
  // A barber's own address contains 'nahali', a customer's contains 'test'.
  r = await req('client', 'GET', '/messages/search?q=nahali');
  const rows = r.json?.data || [];
  expect(r.status === 200 && rows.length > 0, 'a client can still search for somebody to message', `HTTP ${r.status}, ${rows.length} hit(s)`);
  expect(rows.every((u) => !('email' in u) && !('phone' in u)),
    '  …but the payload carries no email/phone', JSON.stringify(Object.keys(rows[0] || {})));
  expect(rows.every((u) => u.role === 'barber'), '  …and only barbers are returned to a client',
    [...new Set(rows.map((u) => u.role))].join(',') || 'none');

  r = await req('client', 'GET', '/messages/search?q=@test.tn');
  expect((r.json?.data || []).length === 0, '  …and no customer is reachable by a client search',
    `${(r.json?.data || []).length} hit(s)`);

  r = await req('barber', 'GET', '/messages/search?q=@test.tn');
  const barberHits = r.json?.data || [];
  const ownClients = await sql(
    `SELECT DISTINCT a.client_id AS id FROM appointments a
      WHERE a.barber_id = $1 AND a.status != 'cancelled'`, [users.barber.id]);
  const ownIds = new Set(ownClients.map((x) => x.id));
  expect(r.status === 200 && barberHits.length > 0 && barberHits.every((u) => ownIds.has(u.id)),
    'a barber only finds clients they have an appointment with',
    `HTTP ${r.status}, ${barberHits.length} hit(s), all served clients: ${barberHits.every((u) => ownIds.has(u.id))}`);

  r = await req('owner', 'GET', '/messages/search?q=@test.tn');
  expect(r.status === 200, 'the owner can still search', `HTTP ${r.status}, ${(r.json?.data || []).length} hit(s)`);

  r = await req('client', 'GET', '/messages/barbers/all');
  const listed = (r.json?.data || []).map((b) => b.id);
  const activeBarbers = await sql(`SELECT id FROM users WHERE role = 'barber' AND is_active = true`);
  const activeIds = new Set(activeBarbers.map((b) => b.id));
  expect(r.status === 200 && listed.every((id) => activeIds.has(id)),
    'the barber list offers no deactivated account', `${listed.length} listed, all active: ${listed.every((id) => activeIds.has(id))}`);

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== E. credibility follows owner / self / served-client ===');
  // ═══════════════════════════════════════════════════════════════════════
  r = await req('client', 'GET', `/credibility/${users.client.id}`);
  expect(r.status === 200, 'a client reads their own credibility', `HTTP ${r.status}`);
  r = await req('client', 'GET', `/credibility/${users.client2.id}`);
  expect(r.status === 403, "a client CANNOT read another customer's credibility", `HTTP ${r.status}`);
  r = await req('owner', 'GET', `/credibility/${users.client2.id}`);
  expect(r.status === 200, 'the owner reads anyone', `HTTP ${r.status}`);

  const served = await sql(
    `SELECT DISTINCT client_id AS id FROM appointments
      WHERE barber_id = $1 AND status != 'cancelled' LIMIT 1`, [users.barber.id]);
  if (served.length) {
    r = await req('barber', 'GET', `/credibility/${served[0].id}`);
    expect(r.status === 200, 'a barber reads a client he has served', `HTTP ${r.status}`);
    const stranger = await sql(
      `SELECT u.id FROM users u WHERE u.role = 'client' AND NOT EXISTS (
         SELECT 1 FROM appointments a WHERE a.barber_id = $1 AND a.client_id = u.id)
       LIMIT 1`, [users.barber.id]);
    if (stranger.length) {
      r = await req('barber', 'GET', `/credibility/${stranger[0].id}`);
      expect(r.status === 403, 'a barber CANNOT read a client he never served', `HTTP ${r.status}`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== F. revenue belongs to the barber and the owner ===');
  // ═══════════════════════════════════════════════════════════════════════
  r = await req('barber', 'GET', `/barbers/${users.barber.id}/revenue-data`);
  expect(r.status === 200, 'a barber reads their own revenue (their dashboard)', `HTTP ${r.status}`);
  r = await req('barber', 'GET', `/barbers/${users.barber2.id}/revenue-data`);
  expect(r.status === 403, "a barber CANNOT read a colleague's revenue", `HTTP ${r.status}`);
  r = await req('client', 'GET', `/barbers/${users.barber.id}/revenue-data`);
  expect(r.status === 403, 'a client CANNOT read any revenue', `HTTP ${r.status}`);
  r = await req('owner', 'GET', `/barbers/${users.barber.id}/revenue-data`);
  expect(r.status === 200, 'the owner reads any revenue', `HTTP ${r.status}`);

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== G. bookings land on your own calendar ===');
  // ═══════════════════════════════════════════════════════════════════════
  const svc = (await sql(
    `SELECT id, duration_minutes FROM services WHERE barber_id = $1 AND is_active = true ORDER BY duration_minutes ASC LIMIT 1`,
    [users.barber2.id]))[0]
    || (await sql(`SELECT id, duration_minutes FROM services WHERE is_active = true ORDER BY duration_minutes ASC LIMIT 1`))[0];
  const soon = new Date(Date.now() + 45 * 864e5).toLocaleDateString('en-CA');

  r = await req('barber', 'POST', '/appointments', {
    barber_id: users.barber2.id, service_id: svc.id, date: soon, time: '10:00', client_name: 'AUTHZ GHOST',
  });
  expect(r.status === 403, "a barber CANNOT book on another barber's calendar", `HTTP ${r.status} ${r.json?.error || ''}`);
  const ghosts = await sql(`SELECT id FROM appointments WHERE client_id IN (
      SELECT id FROM users WHERE name = 'AUTHZ GHOST')`);
  expect(ghosts.length === 0, '  …and no ghost walk-in client was created', `${ghosts.length} row(s)`);

  r = await req('barber', 'POST', '/appointments', {
    barber_id: users.barber.id, service_id: (await sql(
      `SELECT id FROM services WHERE barber_id = $1 AND is_active = true ORDER BY duration_minutes ASC LIMIT 1`,
      [users.barber.id]))[0].id,
    date: soon, time: '10:00', client_name: 'AUTHZ OWN WALKIN',
  });
  expect(r.status === 201, 'a barber can still book a walk-in on their OWN calendar', `HTTP ${r.status}`);
  if (r.status === 201) cleanup.appointments.push(r.json.data.id);

  // client2 (not the `client` fixture): the ordinary booking path enforces a
  // minimum credibility, and `client` sits below it on purpose.
  r = await req('client2', 'POST', '/appointments', {
    barber_id: users.barber.id, service_id: (await sql(
      `SELECT id FROM services WHERE barber_id = $1 AND is_active = true ORDER BY duration_minutes ASC LIMIT 1`,
      [users.barber.id]))[0].id,
    date: soon, time: '14:00',
  });
  expect(r.status === 201, 'a client can still book any barber (unchanged)', `HTTP ${r.status} ${r.json?.error || ''}`);
  if (r.status === 201) cleanup.appointments.push(r.json.data.id);

  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== H. nothing that used to work broke ===');
  // ═══════════════════════════════════════════════════════════════════════
  r = await req(null, 'GET', '/appointments/client', undefined, 'not-a-token');
  expect(r.status === 401, 'a garbage token is still 401', `HTTP ${r.status}`);
  r = await req('client', 'GET', '/appointments/not-a-uuid');
  expect(r.status === 400, 'a malformed uuid is still 400', `HTTP ${r.status}`);
  const otherNotif = await sql('SELECT id FROM notifications WHERE user_id <> $1 LIMIT 1', [users.client.id]);
  if (otherNotif.length) {
    r = await req('client', 'PUT', `/notifications/${otherNotif[0].id}/read`);
    expect(r.status === 404, "somebody else's notification is still 404", `HTTP ${r.status}`);
  }
  r = await req('client', 'GET', '/owner/clients');
  expect(r.status === 403, 'owner-only routes are still owner-only', `HTTP ${r.status}`);
  r = await req('client', 'GET', `/loyalty/${users.client2.id}`);
  expect(r.status === 403, "another client's loyalty is still refused", `HTTP ${r.status}`);
  r = await req('client', 'GET', `/appointments/${users.client2.id}`);
  expect(r.status === 400 || r.status === 403 || r.status === 404, 'appointment access unchanged', `HTTP ${r.status}`);

  // ═══════════════════════════════════════════════════════════════════════
  // CLEANUP
  // ═══════════════════════════════════════════════════════════════════════
  console.log('\n=== cleanup ===');
  for (const id of cleanup.appointments) {
    await sql('DELETE FROM notifications WHERE data::text LIKE $1', ['%' + id + '%']);
    await sql('DELETE FROM appointments WHERE id = $1', [id]);
  }
  // walk-in clients the barber-booking test created (if it succeeded)
  const walkins = await sql(`SELECT id FROM users WHERE name IN ('AUTHZ OWN WALKIN') AND email LIKE 'walkin_%'`);
  for (const w of walkins) { await sql('DELETE FROM users WHERE id = $1', [w.id]); cleanup.users.push(w.id); }
  for (const m of cleanup.messages) await sql('DELETE FROM messages WHERE id = $1', [m]);
  for (const c of cleanup.conversations) {
    await sql('UPDATE conversations SET last_message = $2, last_message_at = $3 WHERE id = $1',
      [c.id, c.last_message, c.last_message_at]);
  }
  for (const id of cleanup.users) {
    await sql('DELETE FROM notifications WHERE user_id = $1', [id]);
    await sql('DELETE FROM users WHERE id = $1', [id]);
  }
  const leftUsers = (await sql(`SELECT count(*)::int AS n FROM users WHERE email LIKE 'authz-%@audit.local'`))[0].n;
  const leftWalkins = (await sql(`SELECT count(*)::int AS n FROM users WHERE name LIKE 'AUTHZ%'`))[0].n;
  console.log(`removed ${cleanup.users.length} user(s), ${cleanup.appointments.length} appointment(s), ${cleanup.messages.length} message(s)`);
  expect(leftUsers === 0 && leftWalkins === 0, 'no probe rows left behind', `users=${leftUsers} walkins=${leftWalkins}`);

  const failures = checks.filter((c) => !c.ok);
  console.log(`\n================ ${checks.length - failures.length}/${checks.length} authorization checks passed ================`);
  if (failures.length) for (const f of failures) console.log(`  ✗ ${f.name} — ${f.detail}`);
  await pool.end();
  process.exit(failures.length ? 1 : 0);
})().catch(async (err) => {
  console.error('PROBE ERROR', err);
  await pool.end().catch(() => {});
  process.exit(1);
});
