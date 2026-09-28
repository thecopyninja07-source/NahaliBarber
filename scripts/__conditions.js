#!/usr/bin/env node
// scripts/__conditions.js — one-off audit of every booking-system CONDITION.
//
//   node scripts/__conditions.js
//
// The other audit (__audit.js) walks the happy paths. This one walks the
// guards: every request below is designed to be REJECTED, because a rejected
// request writes nothing. Each expectation is the status code the handler is
// supposed to answer with, so a guard that has gone missing shows up as a
// non-rejection (and, if it slipped past into an INSERT, the row is counted
// before and after the run and reverted).
//
// Fixtures are read from the database so the suite skips (never guesses) when
// the data it needs is absent.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__conditions-audit';
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
const sql = (t, p) => pool.query(t, p);

const results = [];
const emit = (...a) => process.stderr.write(a.join(' ') + '\n');
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  emit(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
/** expect(status, allowed[], name, note) */
const expectStatus = (res, allowed, name, note = '') =>
  check(name, allowed.includes(res.status), `got ${res.status}${res.body && res.body.error ? ' "' + String(res.body.error).slice(0, 70) + '"' : ''} ${note}`);

async function call(role, method, path, body) {
  const init = { method, headers: {} };
  if (role && role !== 'public') init.headers.Authorization = `Bearer ${role}`;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(BASE + path, init);
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed };
  } catch (e) {
    return { status: 0, body: { error: e.message } };
  }
}

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD in the server's own zone
};

const addMinutes = (hhmm, minutes) => {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  const t = new Date(2000, 0, 1, h, m + minutes);
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};

/**
 * A date/time the given barber is actually rostered for, so a scheduling guard
 * can never be mistaken for the rule under test. The demo barbers do not share a
 * rota — Youssef works every day, Ahmed is off on Sundays — so a hard-coded
 * "in two days" date silently turns a service-ownership 400 into a 409.
 */
async function workingSlot(barberId, fromOffset = 1) {
  const rota = (await sql('SELECT day_of_week, is_working, start_time FROM barber_availability WHERE barber_id=$1', [barberId])).rows;
  for (let offset = fromOffset; offset <= fromOffset + 7; offset++) {
    const d = day(offset);
    const dow = new Date(d + 'T12:00:00').getDay();
    const shift = rota.find((r) => r.day_of_week === dow);
    if (shift && shift.is_working) return { d, time: addMinutes(shift.start_time, 30) };
  }
  throw new Error(`no working day found for barber ${barberId}`);
}

async function main() {
  // ── tokens (minted locally: /auth/login is rate limited to 20 per 15 min) ──
  const users = (await sql(`SELECT id, email, role FROM users WHERE email IN ('youssef@nahali.tn','karim@test.tn','owner@nahali.tn','ahmed@nahali.tn')`)).rows;
  // Keyed by EMAIL, never by role: there are two barbers, and a role-keyed map
  // silently keeps only the last one — which makes "barber A cancels barber B's
  // appointment" pass for the wrong reason.
  const T = {};
  T.karim = jwt.sign({ id: users.find((u) => u.email === 'karim@test.tn').id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  T.owner = jwt.sign({ id: users.find((u) => u.email === 'owner@nahali.tn').id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  T.youssef = jwt.sign({ id: users.find((u) => u.email === 'youssef@nahali.tn').id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  T.ahmed = jwt.sign({ id: users.find((u) => u.email === 'ahmed@nahali.tn').id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const karim = users.find((u) => u.email === 'karim@test.tn');

  // ── a client who can actually BOOK ──
  // The schedule guards below only run for a client in good standing: below
  // `min_credibility` the request is refused 403 before the schedule is looked
  // at, so the rule under test never runs and the check reports a credibility
  // message instead of the refusal it asserts. Karim's score drifted below the
  // minimum, and four schedule checks went red for that reason alone. Read the
  // booker from the database rather than assuming any one demo client can book.
  const minCredibility = Number(
    (await sql(`SELECT credibility_rules FROM shop_settings WHERE id = 1`)).rows[0]
      ?.credibility_rules?.min_credibility ?? 0
  );
  const booker = (
    await sql(
      `SELECT u.id, u.email, u.name, c.score
         FROM users u LEFT JOIN credibility c ON c.client_id = u.id
        WHERE u.role = 'client' AND COALESCE(c.score, 100) >= $1
        ORDER BY COALESCE(c.score, 100) DESC, u.email
        LIMIT 1`,
      [minCredibility]
    )
  ).rows[0];
  T.booker = booker ? jwt.sign({ id: booker.id }, process.env.JWT_SECRET, { expiresIn: '1h' }) : T.karim;
  emit(
    `booker: ${booker ? `${booker.name} <${booker.email}> score=${booker.score ?? 'no record'} (minimum ${minCredibility})` : `NONE at or above the minimum (${minCredibility}) — schedule checks fall back to Karim and will report 403`}`
  );

  // ── fixtures ──
  // The demo barbers are resolved BY EMAIL. `ORDER BY created_at` is not an
  // identity here: both were seeded inside one transaction, so the tie can break
  // either way and the whole suite silently retargets itself to the other barber
  // — who has different services and a different rota (Ahmed is off on Sundays).
  const barbers = (await sql(`SELECT id, name, email FROM users WHERE role='barber' AND is_active=true ORDER BY created_at, id`)).rows;
  const youssef = barbers.find((b) => b.email === 'youssef@nahali.tn') || barbers[0];
  const otherBarber = barbers.find((b) => b.email === 'ahmed@nahali.tn') || barbers.find((b) => b.id !== youssef.id);
  const svcYoussef = (await sql(`SELECT id, duration_minutes, name FROM services WHERE barber_id=$1 AND is_active=true ORDER BY duration_minutes, id LIMIT 1`, [youssef.id])).rows[0];
  const svcOther = (await sql(`SELECT id, duration_minutes, name FROM services WHERE barber_id=$1 AND is_active=true ORDER BY duration_minutes, id LIMIT 1`, [otherBarber.id])).rows[0];
  // `future` must belong to the barber we book with, or "this slot is taken"
  // quietly becomes a successful booking for a different barber's calendar.
  const future = (await sql(`SELECT id, client_id, to_char(date,'YYYY-MM-DD') d, time, duration_minutes, service_name, booking_source
     FROM appointments WHERE date >= CURRENT_DATE AND status<>'cancelled' AND time IS NOT NULL AND barber_id=$1
     ORDER BY date, time, id LIMIT 1`, [youssef.id])).rows[0];
  const youssefSlot = await workingSlot(youssef.id, 1);
  const otherSlot = await workingSlot(otherBarber.id, 1);
  // Every "owned" fixture is scoped to the principal the test signs in as, so a
  // 403 from the ownership guard cannot be mistaken for the rule under test.
  const complete = (await sql(`SELECT id, client_id, barber_id FROM appointments WHERE status='completed' AND barber_id=$1 ORDER BY id LIMIT 1`, [youssef.id])).rows[0];
  const cancelled = (await sql(`SELECT id, client_id FROM appointments WHERE status='cancelled' AND barber_id=$1 ORDER BY id LIMIT 1`, [youssef.id])).rows[0];
  const foreign = (await sql(`SELECT id, client_id FROM appointments WHERE client_id<>$1 AND status IN ('pending','confirmed') ORDER BY id LIMIT 1`, [karim.id])).rows[0];
  const otherBarbersAppt = (await sql(`SELECT id FROM appointments WHERE barber_id=$1 AND status IN ('pending','confirmed') ORDER BY id LIMIT 1`, [youssef.id])).rows[0];
  const stale = (await sql(`SELECT id, client_id FROM appointments WHERE proposed_time IS NOT NULL AND proposal_expires_at < now() LIMIT 1`)).rows[0];
  const waiting = (await sql(`SELECT id, barber_id, to_char(preferred_date,'YYYY-MM-DD') d, service_id FROM waiting_list WHERE status='waiting' AND preferred_date >= CURRENT_DATE AND client_id=$1 LIMIT 1`, [karim.id])).rows[0];
  const notifies = (await sql(`SELECT count(*)::int c FROM notifications`)).rows[0].c;

  emit(`fixtures: ${barbers.length} barbers · subject=${youssef.name} (${youssef.email}) service=${svcYoussef.name}(${svcYoussef.duration_minutes}m) · other=${otherBarber.name} service=${svcOther.name} · future appt ${future ? future.d + ' ' + String(future.time).slice(0, 5) : 'none'} · slots ${youssefSlot.d} ${youssefSlot.time} / ${otherSlot.d} ${otherSlot.time} · stale proposal ${stale ? 'yes' : 'no'} · waiting row ${waiting ? 'yes' : 'no'}`);
  const before = (await sql(`SELECT count(*)::int c FROM appointments`)).rows[0].c;
  const beforeWL = (await sql(`SELECT count(*)::int c FROM waiting_list`)).rows[0].c;

  // ═══ AUTH on protected booking routes ═══
  expectStatus(await call('public', 'POST', '/appointments', { barber_id: youssef.id, service_id: svcYoussef.id, date: day(1), time: '10:00' }), [401], 'book: no token is refused');
  expectStatus(await call('not.a.jwt', 'POST', '/appointments', { barber_id: youssef.id, service_id: svcYoussef.id, date: day(1), time: '10:00' }), [401], 'book: garbage token is refused');
  expectStatus(await call('public', 'GET', '/appointments/client'), [401], 'client list: no token is refused');
  expectStatus(await call(T.karim, 'GET', '/appointments/owner'), [403], 'owner list: a client is refused');
  expectStatus(await call(T.owner, 'GET', '/appointments/barber'), [403], 'barber list: an owner is refused');

  // ═══ BOOKING input validation ═══
  const bookBase = { barber_id: youssef.id, service_id: svcYoussef.id, date: day(1), time: '10:00' };
  expectStatus(await call(T.karim, 'POST', '/appointments', {}), [400], 'book: empty body is refused');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, date: 'not-a-date' }), [400], 'book: malformed date is refused');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, time: '25:99' }), [400], 'book: malformed time is refused');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, date: day(-1) }), [400], 'book: yesterday is refused (past date)');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, date: day(0), time: '00:05' }), [400, 409], 'book: an earlier hour today is refused (past time)');
  expectStatus(await call(T.owner, 'POST', '/appointments', bookBase), [403], 'book: an owner cannot book');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, barber_id: '00000000-0000-4000-8000-000000000000' }), [404], 'book: unknown barber is refused');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, barber_id: karim.id }), [404], 'book: a client id as barber is refused');
  expectStatus(await call(T.karim, 'POST', '/appointments', { ...bookBase, service_id: '00000000-0000-4000-8000-000000000000' }), [404], 'book: unknown service is refused');

  // ═══ BOOKING schedule guards (youssef: every day 09:00–18:00, break 12:30–13:30) ═══
  expectStatus(await call(T.booker, 'POST', '/appointments', { ...bookBase, time: '03:00' }), [409], 'book: before opening is refused');
  expectStatus(await call(T.booker, 'POST', '/appointments', { ...bookBase, time: '17:55' }), [409], 'book: a service that runs past closing is refused');
  expectStatus(await call(T.booker, 'POST', '/appointments', { ...bookBase, time: '12:45' }), [409], 'book: inside the barber break is refused');
  if (future && future.time) {
    expectStatus(await call(T.booker, 'POST', '/appointments', { ...bookBase, date: future.d, time: String(future.time).slice(0, 5) }),
      [409], `book: the exact slot already booked (${future.d} ${String(future.time).slice(0, 5)}) is refused`);
    // overlap with a DIFFERENT start time — this is what a "same time only" check would miss
    const [hh, mm] = String(future.time).slice(0, 5).split(':').map(Number);
    const ovStart = new Date(2000, 0, 1, hh, mm + 10);
    const ovTime = `${String(ovStart.getHours()).padStart(2, '0')}:${String(ovStart.getMinutes()).padStart(2, '0')}`;
    expectStatus(await call(T.booker, 'POST', '/appointments', { ...bookBase, date: future.d, time: ovTime, notes: MARK }),
      [409], `book: a slot overlapping the 30m booking at ${String(future.time).slice(0, 5)} (${ovTime}) is refused`);
  }

  // ═══ CANCEL ═══
  expectStatus(await call(T.karim, 'PUT', '/appointments/00000000-0000-4000-8000-000000000000/cancel'), [404], 'cancel: unknown id is refused');
  expectStatus(await call('public', 'PUT', `/appointments/${future ? future.id : '00000000-0000-4000-8000-000000000000'}/cancel`), [401], 'cancel: no token is refused');
  if (foreign) expectStatus(await call(T.karim, 'PUT', `/appointments/${foreign.id}/cancel`), [403], 'cancel: a client cannot cancel someone else’s appointment');
  if (otherBarbersAppt) expectStatus(await call(T.ahmed, 'PUT', `/appointments/${otherBarbersAppt.id}/cancel`), [403], 'cancel: a barber cannot cancel another barber’s appointment');
  if (complete) expectStatus(await call(T.youssef, 'PUT', `/appointments/${complete.id}/cancel`), [400], 'cancel: a completed appointment is refused');
  if (cancelled) expectStatus(await call(T.youssef, 'PUT', `/appointments/${cancelled.id}/cancel`), [400], 'cancel: cancelling twice is refused');

  // ═══ NO-SHOW ═══
  expectStatus(await call(T.karim, 'PUT', `/appointments/${complete ? complete.id : '00000000-0000-4000-8000-000000000000'}/no-show`), [403], 'no-show: a client cannot mark a no-show');
  if (complete) expectStatus(await call(T.youssef, 'PUT', `/appointments/${complete.id}/no-show`), [400], 'no-show: a completed appointment is refused');

  // ═══ RESCHEDULE ═══
  const target = future ? future.id : '00000000-0000-4000-8000-000000000000';
  expectStatus(await call(T.youssef, 'PUT', `/appointments/${target}/reschedule`, { date: 'nope', time: 'nope' }), [400], 'reschedule: malformed date/time is refused');
  expectStatus(await call(T.youssef, 'PUT', `/appointments/${target}/reschedule`, { date: day(-1), time: '10:00' }), [400], 'reschedule: a past time is refused');
  expectStatus(await call(T.owner, 'PUT', '/appointments/00000000-0000-4000-8000-000000000000/reschedule', { date: day(1), time: '10:00' }), [400, 404], 'reschedule: an unknown appointment is refused');
  if (cancelled) expectStatus(await call(T.youssef, 'PUT', `/appointments/${cancelled.id}/reschedule`, { date: day(1), time: '10:00' }), [400], 'reschedule: a cancelled appointment is refused');
  expectStatus(await call(T.youssef, 'PUT', `/appointments/${target}/reschedule/respond`, { action: 'accept' }), [403], 'reschedule: a barber cannot answer for the client');
  expectStatus(await call(T.karim, 'DELETE', `/appointments/${target}/reschedule`), [403], 'reschedule: a client cannot withdraw a barber’s proposal');
  if (stale) {
    const r = await call(T.karim, 'PUT', `/appointments/${stale.id}/reschedule/respond`, { action: 'accept' });
    expectStatus(r, [400, 404, 409, 410], 'reschedule: answering an EXPIRED proposal is refused');
  }

  // ═══ WAITING LIST ═══
  expectStatus(await call(T.karim, 'POST', '/waiting-list/join', {}), [400], 'waiting list: join with no barber/date is refused');
  expectStatus(await call(T.karim, 'POST', '/waiting-list/join', { barber_id: youssef.id, preferred_date: day(-3) }), [400], 'waiting list: join for a past date is refused');
  expectStatus(await call(T.karim, 'POST', '/waiting-list/join', { barber_id: '00000000-0000-4000-8000-000000000000', preferred_date: day(1) }), [404], 'waiting list: join with an unknown barber is refused');
  expectStatus(await call(T.owner, 'POST', '/waiting-list/join', { barber_id: youssef.id, preferred_date: day(1) }), [403], 'waiting list: an owner cannot join (client-only)');
  expectStatus(await call(T.youssef, 'GET', '/waiting-list/status'), [403], 'waiting list: /status is client-only');
  if (waiting) {
    expectStatus(await call(T.karim, 'POST', '/waiting-list/join', { barber_id: waiting.barber_id, preferred_date: waiting.d, service_id: waiting.service_id }),
      [409], 'waiting list: joining the same barber/date twice is refused');
  }
  expectStatus(await call(T.karim, 'PUT', '/waiting-list/offer/00000000-0000-4000-8000-000000000000/accept'), [404], 'waiting list: accepting an unknown offer is refused');
  expectStatus(await call(T.karim, 'PUT', '/waiting-list/offer/00000000-0000-4000-8000-000000000000/decline'), [404], 'waiting list: declining an unknown offer is refused');
  expectStatus(await call(T.karim, 'PUT', '/waiting-list/leave', {}), [400], 'waiting list: leaving without an id is refused');
  expectStatus(await call(T.youssef, 'PUT', '/waiting-list/walkin/00000000-0000-4000-8000-000000000000/accept'), [404], 'waiting list: accepting an unknown walk-in hold is refused');
  expectStatus(await call(T.karim, 'PUT', '/waiting-list/walkin/00000000-0000-4000-8000-000000000000/decline'), [403], 'waiting list: a client cannot answer a walk-in hold');

  // ═══ MALFORMED PATH PARAMS (a non-uuid must not reach Postgres) ═══
  // The guard runs through router.param, so it answers before the route's own
  // auth middleware: 400 is the only acceptable code here, with or without a
  // token, and it must never be a 500.
  const badId = 'not-a-uuid';
  const malformed = [
    [T.youssef, 'GET', `/appointments/${badId}`],
    [T.youssef, 'PUT', `/appointments/${badId}/cancel`],
    [T.youssef, 'PUT', `/appointments/${badId}/no-show`],
    [T.youssef, 'PUT', `/appointments/${badId}/reschedule`],
    [T.karim, 'PUT', `/appointments/${badId}/reschedule/respond`],
    [T.youssef, 'DELETE', `/appointments/${badId}/reschedule`],
    [T.youssef, 'PUT', `/appointments/${badId}/status`],
    [T.youssef, 'GET', `/services/${badId}`],
    [T.youssef, 'PUT', `/services/${badId}`],
    [T.youssef, 'DELETE', `/services/${badId}`],
    [T.youssef, 'GET', `/services/barber/${badId}`],
    [T.youssef, 'GET', `/barbers/${badId}`],
    [T.youssef, 'GET', `/barbers/${badId}/services`],
    [T.youssef, 'GET', `/barbers/${badId}/availability`],
    [T.youssef, 'GET', `/barbers/${badId}/available-slots?date=${day(1)}&duration=30`],
    [T.youssef, 'GET', `/barbers/${badId}/reviews`],
    [T.youssef, 'GET', `/barbers/${badId}/revenue-data`],
    [T.owner, 'PUT', `/barbers/${badId}/status`],
    [T.owner, 'DELETE', `/barbers/time-off/${badId}`],
    [T.owner, 'GET', `/users/${badId}`],
    [T.owner, 'GET', `/owner/clients/${badId}`],
    [T.owner, 'GET', `/owner/barbers/${badId}/reviews`],
    [T.youssef, 'GET', `/reviews/barber/${badId}`],
    [T.youssef, 'GET', `/reviews/barber/${badId}/stats`],
    [T.youssef, 'GET', `/reviews/appointment/${badId}`],
    [T.karim, 'GET', `/messages/${badId}`],
    [T.karim, 'PUT', `/messages/${badId}/read`],
    [T.karim, 'DELETE', `/messages/${badId}`],
    [T.karim, 'PUT', `/messages/conversation/${badId}/read`],
    [T.karim, 'PUT', `/notifications/${badId}/read`],
    [T.karim, 'DELETE', `/notifications/${badId}`],
    [T.karim, 'GET', `/loyalty/${badId}`],
    [T.karim, 'PUT', `/loyalty/rewards/${badId}`],
    [T.karim, 'DELETE', `/loyalty/rewards/${badId}`],
    [T.karim, 'GET', `/credibility/${badId}`],
    [T.karim, 'GET', `/waiting-list/barber/${badId}`],
    [T.karim, 'PUT', `/waiting-list/offer/${badId}/accept`],
    [T.karim, 'PUT', `/waiting-list/offer/${badId}/decline`],
    [T.youssef, 'PUT', `/waiting-list/walkin/${badId}/accept`],
    [T.youssef, 'PUT', `/waiting-list/walkin/${badId}/decline`],
  ];
  for (const [role, method, path] of malformed) {
    const r = await call(role, method, path);
    const shown = path.replace(/\?.*/, '').replace(/not-a-uuid/g, ':id');
    check(`${method} ${shown} answers 400, not 500`, r.status === 400,
      `got ${r.status}${r.body && r.body.error ? ' "' + String(r.body.error).slice(0, 50) + '"' : ''}`);
  }

  // ═══ VALID ids are still accepted (the guard must not reject real uuids) ═══
  const valid = [
    [T.youssef, 'GET', `/barbers/${youssef.id}`],
    [T.youssef, 'GET', `/barbers/${youssef.id}/services`],
    [T.youssef, 'GET', `/barbers/${youssef.id}/availability`],
    [T.youssef, 'GET', `/services/barber/${youssef.id}`],
    [T.owner, 'GET', `/users/${karim.id}`],
    [T.karim, 'GET', `/credibility/${karim.id}`],
    [T.karim, 'GET', `/loyalty/${karim.id}`],
    [T.youssef, 'GET', `/appointments/${future ? future.id : youssef.id}`],
  ];
  for (const [role, method, path] of valid) {
    const r = await call(role, method, path);
    const shown = path.replace(/\?.*/, '').replace(new RegExp('(' + youssef.id + '|' + karim.id + '|' + (future ? future.id : '') + ')', 'g'), ':uuid');
    check(`${method} ${shown} accepts a real uuid`, r.status !== 400 && r.status < 500,
      `got ${r.status}${r.body && r.body.error ? ' "' + String(r.body.error).slice(0, 50) + '"' : ''}`);
  }

  // ═══ SERVICE OWNERSHIP (booking a service the barber does not offer) ═══
  // Both requests use a slot the acting barber actually works, so ownership is
  // the only thing that can reject them.
  expectStatus(await call(T.karim, 'POST', '/appointments', { barber_id: youssef.id, service_id: svcOther.id, date: youssefSlot.d, time: youssefSlot.time, notes: MARK }),
    [400], `book: ${youssef.name} cannot be booked for ${otherBarber.name}’s “${svcOther.name}”`);
  expectStatus(await call(T.ahmed, 'POST', '/appointments/walk-in', { service_id: svcYoussef.id, date: otherSlot.d, time: otherSlot.time, client_name: 'Audit Walk-in', notes: MARK }),
    [400], `walk-in: ${otherBarber.name} cannot book ${youssef.name}’s “${svcYoussef.name}”`);

  // Positive control, and it needs no write: the barber’s OWN service must clear
  // the ownership check and then be refused for a different reason (03:00 is
  // outside working hours). Ownership leaking into a 400 here would show up as
  // “not offered by the selected barber”, which is what we must not see.
  const ownService = await call(T.booker, 'POST', '/appointments',
    { barber_id: youssef.id, service_id: svcYoussef.id, date: youssefSlot.d, time: '03:00', notes: MARK });
  check(`book: ${youssef.name}’s own service still passes the ownership check`,
    ownService.status === 409 && !/not offered/i.test(String(ownService.body && ownService.body.error)),
    `got ${ownService.status} "${ownService.body && ownService.body.error}"`);

  const wlBefore = (await sql(`SELECT count(*)::int c FROM waiting_list WHERE client_id=$1`, [karim.id])).rows[0].c;
  expectStatus(await call(T.karim, 'POST', '/waiting-list/join',
    { barber_id: youssef.id, preferred_date: day(3), service_id: svcOther.id }),
    [400], 'waiting list: joining with another barber’s service is refused');
  const wlAfter = (await sql(`SELECT count(*)::int c FROM waiting_list WHERE client_id=$1`, [karim.id])).rows[0].c;
  if (wlAfter > wlBefore) {
    await sql(`DELETE FROM waiting_list WHERE client_id=$1 AND created_at > now() - interval '2 minutes'`, [karim.id]);
    emit('   ↳ rolled back a waiting-list row this audit created');
  }

  // ═══ SCHEDULER BOOKKEEPING (read-only invariants) ═══
  // The sweep job releases offers and proposals whose deadline has passed. When
  // it stops running, nothing complains — the damage is silent and permanent:
  //
  //   • `waiting_list.offered_appointment_id` is ON DELETE SET NULL, so deleting
  //     an appointment leaves status='offered' with no hold. The sweep used an
  //     INNER JOIN, so those rows were invisible to it and stayed 'offered'
  //     forever — taking that client out of the offering pool for good.
  //   • an unanswered reschedule proposal keeps holding its slot past its
  //     deadline (one sat there for five days).
  //
  // Both are checked with a grace window of a couple of minutes, because a row
  // that was just created/expired is legitimately mid-sweep, not stuck.
  const orphanOffers = (await sql(
    `SELECT count(*)::int c FROM waiting_list w
       LEFT JOIN appointments a ON a.id = w.offered_appointment_id
      WHERE w.status = 'offered' AND a.id IS NULL
        AND w.updated_at < now() - interval '2 minutes'`
  )).rows[0].c;
  check('no waiting-list offer is orphaned (status=offered with no hold appointment)',
    orphanOffers === 0, `${orphanOffers} stuck row(s)`);

  const staleProposals = (await sql(
    `SELECT count(*)::int c FROM appointments
      WHERE proposed_time IS NOT NULL AND proposal_expires_at IS NOT NULL
        AND proposal_expires_at < now() - interval '2 minutes'
        AND status <> 'cancelled'`
  )).rows[0].c;
  check('no reschedule proposal is still holding a slot past its deadline',
    staleProposals === 0, `${staleProposals} stuck row(s)`);

  const deadProposals = (await sql(
    `SELECT count(*)::int c FROM appointments
      WHERE proposed_time IS NOT NULL AND status IN ('cancelled', 'completed')`
  )).rows[0].c;
  check('no proposal is attached to a finished or cancelled appointment',
    deadProposals === 0, `${deadProposals} leftover row(s)`);

  // And the scheduler must be able to SAY whether it is running — the whole
  // reason a silent cron went unnoticed for days.
  const health = await fetch(BASE.replace(/\/api\/v1$/, '') + '/health')
    .then((r) => r.json())
    .catch(() => null);
  check('/health reports the scheduler heartbeat (mode, last run, staleness)',
    Boolean(health && health.scheduler && 'running' in health.scheduler && 'lastRunAt' in health.scheduler),
    health && health.scheduler ? `mode=${health.scheduler.mode} source=${health.scheduler.lastSource}` : 'no scheduler block');

  // ═══ nothing was written ═══
  const after = (await sql(`SELECT count(*)::int c FROM appointments`)).rows[0].c;
  const afterWL = (await sql(`SELECT count(*)::int c FROM waiting_list`)).rows[0].c;
  const notifiesAfter = (await sql(`SELECT count(*)::int c FROM notifications`)).rows[0].c;
  const leaked = (await sql(`SELECT id, to_char(date,'YYYY-MM-DD') d, time FROM appointments WHERE notes = $1`, [MARK])).rows;
  check('the service-ownership probe created nothing', leaked.length === 0, leaked.map((r) => `${r.d} ${r.time}`).join(', '));
  for (const row of leaked) {
    emit(`   ↳ rolling back a row this audit created: ${row.d} ${row.time}`);
    await sql(`DELETE FROM appointments WHERE id = $1`, [row.id]);
  }
  const finalCount = (await sql(`SELECT count(*)::int c FROM appointments`)).rows[0].c;
  check('no appointment was created by any refusal path', finalCount === before, `${before} → ${finalCount}`);
  check('no waiting-list entry was created', afterWL === beforeWL, `${beforeWL} → ${afterWL}`);
  check('no notification was sent by a refused request', notifiesAfter === notifies, `${notifies} → ${notifiesAfter}`);

  const failed = results.filter((r) => !r.ok);
  emit(`\n================ ${results.length - failed.length}/${results.length} conditions behaved as specified ================`);
  if (failed.length) for (const f of failed) emit(`  ✗ ${f.name} — ${f.detail}`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('CONDITION AUDIT CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
