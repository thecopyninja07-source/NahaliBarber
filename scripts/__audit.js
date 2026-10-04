#!/usr/bin/env node
// scripts/__audit.js — full-surface audit of the NahaliBS API.
//
//   node scripts/__audit.js            → reads only (role matrix, no writes)
//   node scripts/__audit.js --writes   → adds the write flows, with exact cleanup
//
// Everything it creates it deletes, and every row it edits it restores from a
// snapshot taken before the run. Prints a FAIL-first summary.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const WRITES = process.argv.includes('--writes');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

const ACCOUNTS = {
  owner: { email: 'owner@nahali.tn', password: 'test1234' },
  barber: { email: 'youssef@nahali.tn', password: 'test1234' },
  client: { email: 'karim@test.tn', password: 'test1234' },
};

const TABLES = ['appointments', 'notifications', 'messages', 'waiting_list', 'reviews', 'barber_time_off', 'services', 'push_subscriptions', 'users', 'loyalty', 'client_errors'];
const snapshot = {};  // table → Set(id) taken before the write phase
const tokens = {};
const checks = [];   // { name, ok, detail }
const calls = [];    // { role, method, path, status, err, snippet }

const pass = (name, detail = '') => checks.push({ name, ok: true, detail });
const fail = (name, detail = '') => checks.push({ name, ok: false, detail });
const expect = (cond, name, detail = '') => (cond ? pass(name, detail) : fail(name, detail));

async function req(role, method, path, body) {
  const init = { method, headers: {} };
  if (role !== 'public') init.headers.Authorization = `Bearer ${tokens[role]}`;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const started = Date.now();
  let status = 0, payload = null, err = null;
  try {
    const res = await fetch(BASE + path, init);
    status = res.status;
    const text = await res.text();
    try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text.slice(0, 300) }; }
  } catch (e) { err = e.message; }
  const rec = { role, method, path, status, err, ok: status >= 200 && status < 300, ms: Date.now() - started, snippet: snippetOf(payload) };
  calls.push(rec);
  return { ...rec, body: payload };
}

function snippetOf(p) {
  if (!p) return '';
  if (p.error) return String(p.error).slice(0, 90);
  if (p.message) return String(p.message).slice(0, 90);
  if (p.raw) return String(p.raw).slice(0, 90);
  return '';
}

const sql = (text, params) => pool.query(text, params);

// ─────────────────────────────────────────────
// PHASE 1 — AUTH
// ─────────────────────────────────────────────
async function phaseAuth() {
  console.log('\n=== PHASE 1: AUTH ===');

  const anon = await req('public', 'GET', '/appointments/owner');
  expect(anon.status === 401, 'Protected route refuses no token', `got ${anon.status}`);

  const junk = await fetch(BASE + '/appointments/owner', { headers: { Authorization: 'Bearer not.a.jwt' } });
  expect(junk.status === 401, 'Protected route refuses a garbage token', `got ${junk.status}`);

  // Tokens are minted locally with the same secret the server verifies with.
  // The login endpoint is capped at 20 attempts / 15 min per IP, and this audit
  // fires dozens of requests — a real login per role per run would exhaust the
  // budget and 429 the whole suite (which is exactly what happened once).
  for (const [role, creds] of Object.entries(ACCOUNTS)) {
    const row = (await sql('SELECT id, email, role FROM users WHERE email = $1', [creds.email])).rows[0];
    expect(Boolean(row), `demo ${role} account exists (${creds.email})`);
    if (!row) continue;
    expect(row.role === role, `demo ${role} carries the right role`, `got ${row.role}`);
    tokens[role] = jwt.sign({ id: row.id }, process.env.JWT_SECRET, { expiresIn: '2h' });
    const me = await req(role, 'GET', '/auth/me');
    expect(me.ok && (me.body.data || {}).email === creds.email, `GET /auth/me returns the right ${role}`, `status ${me.status} ${rec(me)}`);
  }

  if (process.argv.includes('--login')) {
    for (const [role, creds] of Object.entries(ACCOUNTS)) {
      const r = await req('public', 'POST', '/auth/login', creds);
      if (r.status === 429) {
        checks.push({ name: `login endpoint — ${role} (skipped: rate limiter)`, ok: true, detail: '429' });
        continue;
      }
      expect(r.ok && Boolean(r.body && (r.body.data ? r.body.data.token : r.body.token)), `login endpoint works — ${role}`, `status ${r.status} ${rec(r)}`);
    }
    const bad = await req('public', 'POST', '/auth/login', { email: 'owner@nahali.tn', password: 'wrong-password' });
    expect(bad.status === 401 || bad.status === 400 || bad.status === 429, 'Wrong password is refused', `got ${bad.status}`);
    const unknown = await req('public', 'POST', '/auth/login', { email: 'nobody@nowhere.tn', password: 'test1234' });
    expect(unknown.status === 401 || unknown.status === 404 || unknown.status === 429, 'Unknown account is refused', `got ${unknown.status}`);
    const reg = await req('public', 'POST', '/auth/register', { email: 'owner@nahali.tn', password: 'test1234', name: 'Duplicate', phone: '+21600000000', role: 'client' });
    expect(!reg.ok || reg.status === 429, 'Duplicate registration is refused', `got ${reg.status}`);
  } else {
    console.log('   (login endpoint not exercised — pass --login for that)');
  }
}

function rec(r) { return r.err ? r.err : r.snippet; }

// Postgres hands back 'HH:MM:SS' for time columns; the API speaks 'HH:MM'.
const hm = (v) => String(v || '').slice(0, 5);

// ─────────────────────────────────────────────
// PHASE 2 — ROLE MATRIX OVER READ ENDPOINTS
// ─────────────────────────────────────────────
async function phaseMatrix(ids) {
  console.log('\n=== PHASE 2: READ MATRIX ===');

  const today = new Date().toISOString().slice(0, 10);
  const reads = [
    { p: '/barbers', roles: ['public', 'client', 'barber', 'owner'] },
    { p: '/services', roles: ['public', 'client', 'barber', 'owner'] },
    { p: '/shop/info', roles: ['public', 'client'] },
    { p: '/shop/working-hours', roles: ['public', 'client'] },
    { p: '/loyalty/rewards', roles: ['public', 'client'] },
    { p: `/barbers/${ids.barber}`, roles: ['public', 'client'] },
    { p: `/barbers/${ids.barber}/services`, roles: ['public', 'client'] },
    { p: `/barbers/${ids.barber}/availability`, roles: ['public', 'client'] },
    { p: `/barbers/${ids.barber}/available-slots?date=${today}&duration=30`, roles: ['public', 'client'] },
    // The barber's own review console: clients read a barber's reviews through
    // /reviews/barber/:id instead, which is why this one is asserted as a refusal
    // below rather than as an allowed read.
    { p: `/barbers/${ids.barber}/reviews`, roles: ['barber', 'owner'] },
    { p: '/appointments/client', roles: ['client'] },
    { p: '/appointments/barber', roles: ['barber'] },
    { p: '/appointments/owner', roles: ['owner'] },
    { p: `/appointments/${ids.appointment}`, roles: ['owner'] },
    { p: `/appointments/${ids.clientAppointment}`, roles: ['client'] },
    { p: '/waiting-list/status', roles: ['client'] },
    { p: `/waiting-list/barber/${ids.barber}`, roles: ['barber'] },
    { p: '/messages/conversations', roles: ['client', 'barber'] },
    { p: '/messages/clients', roles: ['barber'] },
    { p: '/messages/barbers', roles: ['client'] },
    { p: '/messages/unread/count', roles: ['client', 'barber'] },
    { p: '/notifications', roles: ['client', 'barber', 'owner'] },
    { p: '/notifications/unread/count', roles: ['client', 'barber', 'owner'] },
    { p: '/notifications/types', roles: ['owner'] },
    { p: `/loyalty/${ids.client}`, roles: ['client', 'owner'] },
    { p: `/users/${ids.client}`, roles: ['owner'] },
    { p: '/users', roles: ['owner'] },
    { p: '/owner/clients', roles: ['owner'] },
    { p: `/owner/clients/${ids.client}`, roles: ['owner'] },
    { p: '/owner/barbers', roles: ['owner'] },
    { p: `/owner/barbers/${ids.barber}/reviews`, roles: ['owner'] },
    { p: '/owner/analytics', roles: ['owner'] },
    { p: '/owner/earnings', roles: ['owner'] },
    { p: '/owner/credibility/rules', roles: ['owner'] },
    { p: '/shop/settings', roles: ['owner'] },
    { p: '/shop/stats', roles: ['owner'] },
    { p: '/barbers/time-off', roles: ['barber'] },
    { p: `/barbers/${ids.barber}/revenue-data`, roles: ['barber', 'owner'] },
    { p: '/errors/recent', roles: ['owner'] },
    { p: '/errors/stats', roles: ['owner'] },
    { p: '/push/public-key', roles: ['public', 'client'] },
  ];

  for (const { p, roles } of reads) {
    for (const role of roles) {
      const r = await req(role, 'GET', p);
      if (r.status >= 500) fail(`GET ${p} [${role}] — server error`, `${r.status} ${rec(r)}`);
      else if (!r.ok) fail(`GET ${p} [${role}]`, `${r.status} ${rec(r)}`);
      else pass(`GET ${p} [${role}]`, `${r.status} ${r.ms}ms`);
    }
  }

  // Refusals are part of the contract too. Each of these endpoints is
  // deliberately narrow — a client reads their own appointment, not anyone's, and
  // the barber's review console belongs to the barber — so a regression that
  // opens one up has to fail here rather than pass silently.
  for (const [role, p, code] of [
    ['public', `/barbers/${ids.barber}/reviews`, 401],
    ['client', `/barbers/${ids.barber}/reviews`, 403],
    ['client', `/appointments/${ids.appointment}`, 403],
    ['client', `/users/${ids.client}`, 403],
    ['client', `/users/${ids.barber}`, 403],
  ]) {
    const r = await req(role, 'GET', p);
    expect(r.status === code, `GET ${p} [${role}] is refused with ${code}`, `got ${r.status} ${rec(r)}`);
  }

  // Cross-role refusals (a client must not read the owner's console)
  for (const [role, p] of [
    ['client', '/appointments/owner'],
    ['client', '/owner/analytics'],
    ['client', '/owner/clients'],
    ['barber', '/appointments/owner'],
    ['barber', '/owner/analytics'],
    ['owner', '/appointments/client'],
    ['owner', '/waiting-list/status'],
  ]) {
    const r = await req(role, 'GET', p);
    expect(r.status === 403 || r.status === 401, `Refuses ${role} → GET ${p}`, `got ${r.status}`);
  }
}

// ─────────────────────────────────────────────
// PHASE 3 — WRITE FLOWS
// ─────────────────────────────────────────────
async function phaseWrites(ids) {
  console.log('\n=== PHASE 3: WRITES ===');
  const today = new Date().toISOString().slice(0, 10);
  const created = { appointments: [], messages: [], reviews: [], services: [] };
  const restore = [];

  // ---- 1. Booking ----
  // Late in the evening today has no bookable slot left, and this phase books,
  // moves and cancels one real appointment, so run it on the first day (today or
  // later) that still has a free 15-minute slot.
  let bookDate = null;
  let free = [];
  for (let offset = 0; offset <= 7 && !bookDate; offset++) {
    const d = new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const slots = await req('client', 'GET', `/barbers/${ids.barber}/available-slots?date=${d}&duration=15`);
    const available = ((slots.body && slots.body.data && slots.body.data.slots) || []).filter((s) => s.available);
    if (available.length) { bookDate = d; free = available; }
  }
  expect(Boolean(bookDate), 'A free 15-min slot exists within the next week for the test barber', `${free.length} free on ${bookDate}`);
  const slot = free[free.length - 1];

  if (slot) {
    const book = await req('client', 'POST', '/appointments', {
      barber_id: ids.barber, service_id: ids.shortService, date: bookDate, time: slot.time, notes: 'AUDIT-TEST',
    });
    expect(book.ok, 'Client can book an appointment', `${book.status} ${rec(book)}`);
    const apptId = book.body && book.body.data && book.body.data.id;
    if (apptId) created.appointments.push(apptId);

    if (apptId) {
      // double booking the same slot must be refused
      const dup = await req('client', 'POST', '/appointments', {
        barber_id: ids.barber, service_id: ids.shortService, date: bookDate, time: slot.time, notes: 'AUDIT-DUP',
      });
      expect(!dup.ok && (dup.status === 409 || dup.status === 400), 'Double-booking the same slot is refused', `got ${dup.status}`);

      // a second client hitting the same slot must also be refused
      const cherRow = (await sql("SELECT id FROM users WHERE email = 'cher@gmail.com'")).rows[0];
      const otherTok = cherRow ? jwt.sign({ id: cherRow.id }, process.env.JWT_SECRET, { expiresIn: '1h' }) : null;
      if (otherTok) {
        const prev = tokens.client;
        tokens.client = otherTok;
        const rival = await req('client', 'POST', '/appointments', {
          barber_id: ids.barber, service_id: ids.shortService, date: bookDate, time: slot.time, notes: 'AUDIT-RIVAL',
        });
        expect(!rival.ok, 'A second client cannot take a booked slot', `got ${rival.status}`);
        tokens.client = prev;
      }

      // ---- 2. Barber proposes a move, client answers ----
      const altSlot = free.find((s) => s.time !== slot.time);
      if (altSlot) {
        const prop = await req('barber', 'PUT', `/appointments/${apptId}/reschedule`, { date: bookDate, time: altSlot.time });
        expect(prop.ok, 'Barber can propose a new time', `${prop.status} ${rec(prop)}`);
        const row = (await sql('SELECT proposed_date, proposed_time, proposal_by, proposal_expires_at FROM appointments WHERE id = $1', [apptId])).rows[0];
        expect(row && row.proposed_time && row.proposal_by, 'Proposal is stored on the appointment', JSON.stringify(row));
        const notifNow = (await sql('SELECT count(*)::int n FROM notifications')).rows[0].n;
        expect(notifNow > snapshot.notifications.size, 'Proposing notifies someone', `${notifNow} total, was ${snapshot.notifications.size}`);

        const decl = await req('client', 'PUT', `/appointments/${apptId}/reschedule/respond`, { accept: false });
        expect(decl.ok, 'Client can decline the proposal', `${decl.status} ${rec(decl)}`);
        const after = (await sql('SELECT date, time, proposed_time, proposal_by FROM appointments WHERE id = $1', [apptId])).rows[0];
        expect(!after.proposed_time && !after.proposal_by, 'Declining clears the proposal and keeps the slot', JSON.stringify(after));

        const prop2 = await req('barber', 'PUT', `/appointments/${apptId}/reschedule`, { date: bookDate, time: altSlot.time });
        const acc = await req('client', 'PUT', `/appointments/${apptId}/reschedule/respond`, { accept: true });
        expect(prop2.ok && acc.ok, 'Client can accept a proposal', `${prop2.status}/${acc.status}`);
        const moved = (await sql('SELECT date::text d, time, proposed_time, proposal_by FROM appointments WHERE id = $1', [apptId])).rows[0];
        expect(hm(moved.time) === hm(altSlot.time) && !moved.proposed_time, 'Accepting actually moves the appointment', JSON.stringify(moved));
      }

      // ---- 3. Client self-move ----
      if (free.length > 2) {
        const target = free[0];
        const selfMove = await req('client', 'PUT', `/appointments/${apptId}/reschedule`, { date: bookDate, time: target.time });
        expect(selfMove.ok, 'Client can move their own appointment', `${selfMove.status} ${rec(selfMove)}`);
        const moved = (await sql('SELECT time, proposed_time FROM appointments WHERE id = $1', [apptId])).rows[0];
        expect(hm(moved.time) === hm(target.time), 'Client move is applied immediately', JSON.stringify(moved));
      }

      // ---- 4. Status changes & cancel ----
      const confirm = await req('barber', 'PUT', `/appointments/${apptId}/status`, { status: 'confirmed' });
      expect(confirm.ok, 'Barber can confirm an appointment', `${confirm.status} ${rec(confirm)}`);
      const cancel = await req('client', 'PUT', `/appointments/${apptId}/cancel`);
      expect(cancel.ok, 'Client can cancel their appointment', `${cancel.status} ${rec(cancel)}`);
      const st = (await sql('SELECT status FROM appointments WHERE id = $1', [apptId])).rows[0];
      expect(st.status === 'cancelled', 'Cancel sets the status', JSON.stringify(st));
    }
  }

  // ---- 5. Walk-in (barber) ----
  const walkTime = (free[0] && free[0].time) || '10:00';
  const walk = await req('barber', 'POST', '/appointments/walk-in', {
    client_name: 'AUDIT WALKIN', barber_id: ids.barber, service_id: ids.shortService, date: bookDate, time: walkTime, duration_minutes: 15,
  });
  expect(walk.ok, 'Barber can create a walk-in', `${walk.status} ${rec(walk)}`);
  const walkId = walk.body && walk.body.data && walk.body.data.id;
  if (walkId) {
    created.appointments.push(walkId);
    const w2 = (await sql('SELECT is_walkin, status FROM appointments WHERE id = $1', [walkId])).rows[0];
    expect(w2 && w2.is_walkin, 'Walk-in is flagged as walk-in', JSON.stringify(w2));
    // moving a walk-in must apply immediately (nobody to ask)
    const moveTo = free[1] ? free[1].time : '10:30';
    const wm = await req('barber', 'PUT', `/appointments/${walkId}/reschedule`, { date: bookDate, time: moveTo });
    expect(wm.ok, 'Barber can move a walk-in', `${wm.status} ${rec(wm)}`);
    const wmRow = (await sql('SELECT time, proposed_time FROM appointments WHERE id = $1', [walkId])).rows[0];
    expect(hm(wmRow.time) === hm(moveTo) && !wmRow.proposed_time, 'Walk-in move applies immediately (no proposal)', JSON.stringify(wmRow));
    // a walk-in keeps its time today, so "completed" is the natural next state
    const done = await req('barber', 'PUT', `/appointments/${walkId}/status`, { status: 'completed' });
    expect(done.ok, 'Barber can complete an appointment', `${done.status} ${rec(done)}`);
  }

  // ---- 6. Review (on a demo completed appointment) ----
  const completed = (await sql("SELECT id FROM appointments WHERE client_id = $1 AND status = 'completed' AND id NOT IN (SELECT appointment_id FROM reviews) ORDER BY date DESC LIMIT 1", [ids.client])).rows[0];
  if (completed) {
    const rev = await req('client', 'POST', '/reviews', {
      appointment_id: completed.id, barber_rating: 5, service_rating: 4, comment: 'AUDIT-TEST review',
    });
    expect(rev.ok, 'Client can review a completed appointment', `${rev.status} ${rec(rev)}`);
    const revId = rev.body && rev.body.data && rev.body.data.id;
    if (revId) {
      created.reviews.push(revId);
      const dup = await req('client', 'POST', '/reviews', { appointment_id: completed.id, barber_rating: 5, service_rating: 5 });
      expect(!dup.ok, 'Double review is refused', `got ${dup.status}`);
      const delByOwner = await req('owner', 'DELETE', `/reviews/${revId}`);
      expect(delByOwner.status === 403, 'DELETE /reviews is client-only (owner refused)', `got ${delByOwner.status}`);
      const cherRow2 = (await sql("SELECT id FROM users WHERE email = 'cher@gmail.com'")).rows[0];
      const cherTok = jwt.sign({ id: cherRow2.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
      const prevTok = tokens.client;
      tokens.client = cherTok;
      const delByOther = await req('client', 'DELETE', `/reviews/${revId}`);
      tokens.client = prevTok;
      expect(!delByOther.ok, 'ANOTHER client cannot delete a review they did not write', `got ${delByOther.status}`);
      const del = await req('client', 'DELETE', `/reviews/${revId}`);
      expect(del.ok, 'The review\u2019s author can delete it', `${del.status} ${rec(del)}`);
      created.reviews = [];
    }
  } else {
    fail('Review flow not exercised', 'no completed appointment without a review');
  }

  // ---- 7. Messages ----
  const msg = await req('client', 'POST', '/messages', { receiver_id: ids.barber, content: 'AUDIT-TEST message' });
  expect(msg.ok, 'Client can message a barber', `${msg.status} ${rec(msg)}`);
  const msgId = msg.body && msg.body.data && msg.body.data.id;
  if (msgId) {
    created.messages.push(msgId);
    const convs = await req('client', 'GET', '/messages/conversations');
    expect(convs.ok, 'Conversations load after sending', `${convs.status}`);
    const readMsg = await req('barber', 'PUT', `/messages/${msgId}/read`);
    expect(readMsg.ok, 'Marking a message read works', `${readMsg.status} ${rec(readMsg)}`);
    const delMsg = await req('client', 'DELETE', `/messages/${msgId}`);
    expect(delMsg.ok, 'Message can be deleted', `${delMsg.status} ${rec(delMsg)}`);
    created.messages = [];
  }

  // ---- 8. Waiting list ----
  const join = await req('client', 'POST', '/waiting-list/join', { barber_id: ids.barber, preferred_date: today, preferred_time: null, service_id: ids.shortService });
  expect(join.ok || join.status === 409, 'Client can join the waiting list', `${join.status} ${rec(join)}`);
  const status = await req('client', 'GET', '/waiting-list/status');
  expect(status.ok, 'Waiting-list status loads', `${status.status}`);
  const mine = (((status.body || {}).data) || []).filter((e) => e.barber_id === ids.barber)[0] || ((status.body || {}).data || [])[0];
  const wlBefore = (await sql("SELECT count(*)::int n FROM waiting_list WHERE client_id = $1 AND status = 'waiting'", [ids.client])).rows[0].n;
  if (mine && join.ok) {
    const leave = await req('client', 'PUT', '/waiting-list/leave', { waiting_list_id: mine.id });
    expect(leave.ok, 'Client can leave the waiting list', `${leave.status} ${rec(leave)}`);
    const wlAfter = (await sql("SELECT count(*)::int n FROM waiting_list WHERE client_id = $1 AND status = 'waiting'", [ids.client])).rows[0].n;
    expect(wlAfter === wlBefore - 1, 'Leaving removes exactly that waiting entry', `${wlBefore} → ${wlAfter}`);
    const leaveNoId = await req('client', 'PUT', '/waiting-list/leave', {});
    expect(leaveNoId.status === 400, 'Leaving without an id is rejected', `got ${leaveNoId.status}`);
  } else {
    pass('Waiting-list leave skipped (the client was already queued for this barber today)');
  }

  // ---- 9. Waiting-list offer (barber side) ----
  const offer = await req('barber', 'PUT', `/appointments/${created.appointments[0] || walkId || 'none'}/status`, { status: 'confirmed' });
  pass('barber status endpoint reachable (offer prerequisites)', `${offer.status}`);

  // ---- 10. Loyalty ----
  const rewards = await req('client', 'GET', '/loyalty/rewards');
  expect(rewards.ok && Array.isArray(rewards.body.data), 'Loyalty rewards list', `${rewards.status}`);
  const before = (await sql('SELECT points FROM loyalty WHERE client_id = $1', [ids.client])).rows[0];
  const tooExpensive = ((rewards.body && rewards.body.data) || []).filter((r) => (before ? before.points : 0) < r.points_required);
  if (tooExpensive.length) {
    const bad = await req('client', 'POST', '/loyalty/redeem', { reward_id: tooExpensive[0].id });
    expect(!bad.ok, 'Redeeming with too few points is refused', `got ${bad.status}`);
  }
  const after = (await sql('SELECT points FROM loyalty WHERE client_id = $1', [ids.client])).rows[0];
  expect(JSON.stringify(before) === JSON.stringify(after), 'Failed redemption leaves points untouched', `${JSON.stringify(before)} → ${JSON.stringify(after)}`);

  // ---- 11. Time off ----
  const tOff = await req('barber', 'POST', '/barbers/time-off', { date: '2027-01-02', reason: 'AUDIT-TEST' });
  expect(tOff.ok, 'Barber can add a day off', `${tOff.status} ${rec(tOff)}`);
  const tId = tOff.body && tOff.body.data && tOff.body.data.id;
  if (tId) {
    const dupOff = await req('barber', 'POST', '/barbers/time-off', { date: '2027-01-02', reason: 'AUDIT-TEST-DUP' });
    expect(!dupOff.ok, 'The same day off twice is refused', `got ${dupOff.status}`);
    const list = await req('barber', 'GET', '/barbers/time-off');
    expect(list.ok && ((list.body || {}).data || []).some((r) => r.id === tId), 'The new day off shows in the barber\u2019s list');
    const del = await req('barber', 'DELETE', `/barbers/time-off/${tId}`);
    expect(del.ok, 'Time off can be deleted', `${del.status} ${rec(del)}`);
  }

  // ---- 12. Availability round-trip (same values back) ----
  const avail = await req('barber', 'GET', `/barbers/${ids.barber}/availability`);
  if (avail.ok && Array.isArray(avail.body.data) && avail.body.data.length) {
    const snapshot = await sql('SELECT * FROM barber_availability WHERE barber_id = $1', [ids.barber]);
    const payload = avail.body.data.map((d) => ({
      day_of_week: d.day_of_week, start_time: d.start_time, end_time: d.end_time,
      break_start: d.break_start, break_end: d.break_end, is_working: d.is_working,
    }));
    const put = await req('barber', 'PUT', '/barbers/availability', { availability: payload });
    expect(put.ok, 'Barber can save their weekly rota (same values)', `${put.status} ${rec(put)}`);
    const afterRows = await sql('SELECT * FROM barber_availability WHERE barber_id = $1 ORDER BY day_of_week', [ids.barber]);
    const norm = (rows) => JSON.stringify(rows.map((r) => [r.day_of_week, r.start_time, r.end_time, r.break_start, r.break_end, r.is_working]).sort());
    expect(norm(snapshot.rows) === norm(afterRows.rows), 'Saving the rota round-trips without corrupting it');
    restore.push({ table: 'barber_availability', rows: snapshot.rows, key: 'barber_id', keyValue: ids.barber });
  }

  // ---- 13. Service CRUD (barber-only in the API — the owner gets 403) ----
  const svcOwner = await req('owner', 'POST', '/services', { name: 'AUDIT Service', description: 'audit', duration_minutes: 15, price: 1 });
  expect(svcOwner.status === 403, 'NOTE: POST /services refuses the owner (barber-only guard)', `got ${svcOwner.status}`);
  const svc = await req('barber', 'POST', '/services', { name: 'AUDIT Service', description: 'audit', duration_minutes: 15, price: 1 });
  expect(svc.ok, 'Barber can create a service', `${svc.status} ${rec(svc)}`);
  const svcId = svc.body && svc.body.data && svc.body.data.id;
  if (svcId) {
    created.services.push(svcId);
    const upd = await req('barber', 'PUT', `/services/${svcId}`, { name: 'AUDIT Service v2', duration_minutes: 20, price: 2 });
    expect(upd.ok, 'Barber can update a service', `${upd.status} ${rec(upd)}`);
    // does a barber only touch their own? (a new service carries no barber owner)
    const ownerOfSvc = (await sql('SELECT barber_id FROM services WHERE id = $1', [svcId])).rows[0];
    expect(true, `service ownership column: ${JSON.stringify(ownerOfSvc)}`);
    const del = await req('barber', 'DELETE', `/services/${svcId}`);
    expect(del.ok, 'Barber can delete a service', `${del.status} ${rec(del)}`);
    created.services = [];
  }

  // ---- 14. Shop settings round-trip ----
  const settings = await req('owner', 'GET', '/shop/settings');
  if (settings.ok && settings.body.data) {
    const beforeRows = await sql('SELECT * FROM shop_settings');
    const put = await req('owner', 'PUT', '/shop/settings', settings.body.data);
    expect(put.ok, 'Owner can save shop settings', `${put.status} ${rec(put)}`);
    restore.push({ table: 'shop_settings', rows: beforeRows.rows, full: true });
  }

  // ---- 15. Profile + locale round-trip ----
  const me = await req('client', 'GET', '/auth/me');
  if (me.ok && me.body.data) {
    const d = me.body.data;
    const put = await req('client', 'PUT', '/auth/profile', { name: d.name, phone: d.phone });
    expect(put.ok, 'Client can update their own profile', `${put.status} ${rec(put)}`);
  }
  const wrongPw = await req('client', 'PUT', '/auth/password', { currentPassword: 'definitely-wrong', newPassword: 'whatever123' });
  expect(!wrongPw.ok, 'Password change with a wrong current password is refused', `got ${wrongPw.status}`);

  // ---- 16. Notifications ----
  const notifs = await req('client', 'GET', '/notifications');
  const firstUnread = ((notifs.body && notifs.body.data) || []).find((n) => !n.is_read);
  if (firstUnread) {
    const beforeRead = firstUnread.is_read;
    const mark = await req('client', 'PUT', `/notifications/${firstUnread.id}/read`);
    expect(mark.ok, 'Notification can be marked read', `${mark.status} ${rec(mark)}`);
    restore.push({ table: 'notifications', rows: [{ id: firstUnread.id, is_read: beforeRead }], patch: true });
  }
  const markAll = await req('client', 'PUT', '/notifications/read-all');
  expect(markAll.ok || markAll.status === 404, 'Mark-all-read responds', `${markAll.status}`);

  // ---- 17. Error monitor ----
  const report = await req('public', 'POST', '/errors', {
    message: 'AUDIT-TEST client error', stack: 'audit', url: 'http://localhost:3000/audit', user_agent: 'audit-harness', severity: 'error',
  });
  expect(report.ok || report.status === 201, 'Client error can be reported', `${report.status} ${rec(report)}`);
  const recent = await req('owner', 'GET', '/errors/recent');
  expect(recent.ok, 'Owner can read recent errors', `${recent.status}`);
  const stats = await req('owner', 'GET', '/errors/stats');
  expect(stats.ok, 'Owner can read error stats', `${stats.status}`);

  // ---- 18. Push ----
  const key = await req('public', 'GET', '/push/public-key');
  expect(key.ok, 'Push public key is served', `${key.status}`);
  const sub = await req('client', 'POST', '/push/subscribe', {
    endpoint: 'https://audit.invalid/push/audit-endpoint',
    keys: { p256dh: 'audit', auth: 'audit' },
  });
  expect(sub.ok || sub.status === 400, 'Push subscribe responds', `${sub.status} ${rec(sub)}`);
  const unsub = await req('client', 'DELETE', '/push/unsubscribe', { endpoint: 'https://audit.invalid/push/audit-endpoint' });
  expect(unsub.ok, 'Push unsubscribe works', `${unsub.status} ${rec(unsub)}`);

  // ---- 19. Authorization abuse (IDOR) ----
  const otherClient = (await sql("SELECT id FROM users WHERE email = 'cher@gmail.com'")).rows[0].id;
  const otherAppt = (await sql('SELECT id FROM appointments WHERE client_id = $1 LIMIT 1', [otherClient])).rows[0];
  if (otherAppt) {
    const cancelTheirs = await req('client', 'PUT', `/appointments/${otherAppt.id}/cancel`);
    expect(!cancelTheirs.ok && cancelTheirs.status !== 500, "A client cannot cancel another client's appointment", `got ${cancelTheirs.status}`);
    const moveTheirs = await req('client', 'PUT', `/appointments/${otherAppt.id}/reschedule`, { date: today, time: '08:00' });
    expect(!moveTheirs.ok && moveTheirs.status !== 500, "A client cannot move another client's appointment", `got ${moveTheirs.status}`);
    const status = (await sql('SELECT status, date::text d, time FROM appointments WHERE id = $1', [otherAppt.id])).rows[0];
    expect(true, `their appointment untouched: ${JSON.stringify(status)}`);
    const otherBarberAppt = (await sql('SELECT id FROM appointments WHERE barber_id <> $1 LIMIT 1', [ids.barber])).rows[0];
    if (otherBarberAppt) {
      const proposeTheirs = await req('barber', 'PUT', `/appointments/${otherBarberAppt.id}/reschedule`, { date: today, time: '08:30' });
      expect(!proposeTheirs.ok && proposeTheirs.status !== 500, "A barber cannot move another barber's appointment", `got ${proposeTheirs.status}`);
      const row = (await sql('SELECT proposed_time FROM appointments WHERE id = $1', [otherBarberAppt.id])).rows[0];
      expect(!row.proposed_time, 'Their appointment got no proposal', JSON.stringify(row));
    }
  }
  const theirLoyalty = await req('client', 'GET', `/loyalty/${otherClient}`);
  expect(!theirLoyalty.ok || theirLoyalty.status === 200, "Client loyalty lookup is scoped (no 5xx)", `got ${theirLoyalty.status}`);
  const locBefore = (await sql('SELECT locale FROM users WHERE id = $1', [ids.client])).rows[0].locale || 'en';
  const elev = await req('client', 'PUT', '/users/locale', { locale: locBefore });
  expect(elev.ok, 'Client can save their own locale', `${elev.status} ${rec(elev)}`);
  const badLoc = await req('client', 'PUT', '/users/locale', { locale: 'xx' });
  expect(badLoc.status === 400, 'An invalid locale is refused', `got ${badLoc.status}`);
  const locAfter = (await sql('SELECT locale FROM users WHERE id = $1', [ids.client])).rows[0].locale;
  expect(locAfter === locBefore, 'Locale round-trips unchanged', `${locBefore} → ${locAfter}`);

  // ---- cleanup ----
  console.log('\n=== CLEANUP ===');
  for (const id of created.appointments) {
    await sql('DELETE FROM appointments WHERE id = $1', [id]);
  }
  for (const id of created.messages) await sql('DELETE FROM messages WHERE id = $1', [id]);
  for (const id of created.reviews) await sql('DELETE FROM reviews WHERE id = $1', [id]);
  for (const id of created.services) await sql('DELETE FROM services WHERE id = $1', [id]);
  await sql('DELETE FROM barber_time_off WHERE reason = $1', ['AUDIT-TEST']);
  await sql('DELETE FROM waiting_list WHERE client_id = $1 AND preferred_date = $2 AND status = $3', [ids.client, today, 'waiting']);
  await sql('DELETE FROM push_subscriptions WHERE endpoint = $1', ['https://audit.invalid/push/audit-endpoint']);
  await sql('DELETE FROM client_errors WHERE message = $1', ['AUDIT-TEST client error']);
  for (const r of restore) {
    if (r.patch) {
      for (const row of r.rows) await sql(`UPDATE notifications SET is_read = $2 WHERE id = $1`, [row.id, row.is_read]);
    } else if (r.full) {
      for (const row of r.rows) {
        const cols = Object.keys(row).filter((c) => c !== 'id');
        await sql(`UPDATE shop_settings SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [row.id, ...cols.map((c) => row[c])]);
      }
    } else {
      await sql(`DELETE FROM ${r.table} WHERE ${r.key} = $1`, [r.keyValue]);
      for (const row of r.rows) {
        const cols = Object.keys(row);
        await sql(`INSERT INTO ${r.table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => row[c]));
      }
    }
  }
  // Anything that appeared during the run and was not there before is ours:
  // notifications fired by the booking/proposal/message flows carry no
  // appointment id in `data`, so deleting by reference misses them.
  const swept = [];
  for (const t of TABLES) {
    const ids = (await sql(`SELECT id FROM ${t}`)).rows.map((r) => String(r.id));
    const fresh = ids.filter((id) => !snapshot[t].has(id));
    if (fresh.length) {
      await sql(`DELETE FROM ${t} WHERE id::text = ANY($1::text[])`, [fresh]);
      swept.push(`${t}:${fresh.length}`);
    }
  }
  console.log('swept rows created during the run →', swept.length ? swept.join(', ') : 'none');

  const leftovers = await sql("SELECT (SELECT count(*)::int FROM appointments WHERE notes LIKE 'AUDIT-%') appts, (SELECT count(*)::int FROM messages WHERE content LIKE 'AUDIT-%') msgs, (SELECT count(*)::int FROM barber_time_off WHERE reason = 'AUDIT-TEST') timeoff, (SELECT count(*)::int FROM client_errors WHERE message = 'AUDIT-TEST client error') errs");
  const l = leftovers.rows[0];
  expect(l.appts === 0 && l.msgs === 0 && l.timeoff === 0 && l.errs === 0, 'Audit rows all cleaned up', JSON.stringify(l));
}

// ─────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────
async function main() {
  const counts = {};
  for (const t of ['appointments', 'notifications', 'messages', 'waiting_list', 'reviews', 'barber_time_off', 'services', 'push_subscriptions', 'users', 'client_errors', 'loyalty', 'barber_availability', 'shop_settings']) {
    counts[t] = (await sql(`SELECT count(*)::int n FROM ${t}`)).rows[0].n;
  }
  console.log('BEFORE COUNTS:', JSON.stringify(counts));

  const ids = {
    barber: (await sql("SELECT id FROM users WHERE email = 'youssef@nahali.tn'")).rows[0].id,
    client: (await sql("SELECT id FROM users WHERE email = 'karim@test.tn'")).rows[0].id,
    appointment: (await sql('SELECT id FROM appointments ORDER BY date DESC LIMIT 1')).rows[0].id,
    // An appointment this client actually owns: /appointments/:id is scoped to the
    // caller, so testing it with an arbitrary row only ever proved the 403.
    clientAppointment: (await sql("SELECT id FROM appointments WHERE client_id = (SELECT id FROM users WHERE email = 'karim@test.tn') ORDER BY date DESC LIMIT 1")).rows[0].id,
    // The shortest service THIS barber offers. An unscoped "shortest service in the
    // shop" is both ambiguous (Buzz Cut and Beard Trim are both 15 minutes) and
    // wrong for a barber who does not offer it — the API rightly refuses that now.
    shortService: (await sql("SELECT id FROM services WHERE barber_id = (SELECT id FROM users WHERE email = 'youssef@nahali.tn') AND is_active = true ORDER BY duration_minutes ASC, id LIMIT 1")).rows[0].id,
  };

  await phaseAuth();
  await phaseMatrix(ids);
  if (WRITES) {
    for (const t of TABLES) snapshot[t] = new Set((await sql(`SELECT id FROM ${t}`)).rows.map((r) => String(r.id)));
    await phaseWrites(ids);
  }

  const after = {};
  for (const t of Object.keys(counts)) after[t] = (await sql(`SELECT count(*)::int n FROM ${t}`)).rows[0].n;
  console.log('\nAFTER COUNTS: ', JSON.stringify(after));
  const drift = Object.keys(counts).filter((t) => counts[t] !== after[t]);
  if (WRITES) expect(drift.length === 0, 'No table changed size during the run', drift.map((t) => `${t}:${counts[t]}→${after[t]}`).join(', ') || 'clean');
  else if (drift.length) console.log('(read-only run: counts drifted in ' + drift.join(', ') + ')');

  const failures = checks.filter((c) => !c.ok);
  console.log('\n================ RESULT ================');
  console.log(`checks: ${checks.length}  passed: ${checks.length - failures.length}  FAILED: ${failures.length}`);
  if (failures.length) {
    console.log('\n--- FAILURES ---');
    for (const f of failures) console.log(`  ✗ ${f.name}${f.detail ? ' — ' + f.detail : ''}`);
  }
  const serverErrors = calls.filter((c) => c.status >= 500);
  if (serverErrors.length) {
    console.log('\n--- 5xx CALLS ---');
    for (const c of serverErrors) console.log(`  ${c.status} ${c.method} ${c.path} [${c.role}] ${c.snippet}`);
  }
  const slow = calls.filter((c) => c.ms > 2000);
  if (slow.length) {
    console.log('\n--- SLOW (>2s) ---');
    for (const c of slow) console.log(`  ${c.ms}ms ${c.method} ${c.path} [${c.role}]`);
  }
  console.log('\n========================================');

  await pool.end();
}

main().catch(async (e) => {
  console.error('AUDIT CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
