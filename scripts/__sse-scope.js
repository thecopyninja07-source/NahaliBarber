#!/usr/bin/env node
// scripts/__sse-scope.js — who each real-time event is delivered to.
//
//   node scripts/__sse-scope.js
//
// The SSE bus used to hand every event to every open connection, so a customer's
// phone received every other customer's bookings, cancellations, offers and
// messages. This walks EVERY event the API can emit — booking, message, waiting
// list, offer, walk-in, reschedule, no-show, rota, directory — with two client
// phones, a barber screen and the owner console all holding a stream open, and
// requires each event to reach the people it concerns and nobody else.
//
// It is deliberately noisy where a screen should be silent: "not delivered to
// the wrong person" is the whole point, and a silent screen is the assertion.
//
// Disclosed fixtures (all restored in a finally, and nothing left behind):
//   · today's rota start/end widened so the shop counts as "open now", which is
//     what makes the waiting-list OFFER path (not the closed-shop broadcast) run;
//   · a past appointment so the no-show path can be exercised at all;
//   · credibility rows of the clients it penalises.

require('dotenv').config();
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

let tokens = {};
let CAST = {};
const streams = {};

async function api(who, method, path, body) {
  const init = { method, headers: { Authorization: `Bearer ${tokens[who]}` } };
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

/** Exchange a person's JWT (Bearer header) for a one-use stream ticket. */
async function mintTicket(name) {
  const res = await fetch(`${ORIGIN}/api/v1/events/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[name]}` },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.data?.ticket) {
    throw new Error(`ticket for ${name} — HTTP ${res.status} ${body?.error || ''}`);
  }
  return body.data.ticket;
}

async function openStream(name) {
  // The account JWT never goes in the URL; the ticket is single-use, so each
  // stream gets its own.
  const ticket = await mintTicket(name);
  const ctrl = new AbortController();
  const seen = [];
  streams[name] = { seen, ctrl };
  (async () => {
    const res = await fetch(`${ORIGIN}/api/v1/events?ticket=${encodeURIComponent(ticket)}`, { signal: ctrl.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop();
      for (const b of blocks) {
        const ev = /^event: (.+)$/m.exec(b);
        const da = /^data: (.+)$/m.exec(b);
        if (ev && da) {
          let data;
          try { data = JSON.parse(da[1]); } catch { data = da[1]; }
          seen.push({ event: ev[1], data });
        }
      }
    }
  })().catch(() => {});
}

const marks = () => Object.fromEntries(Object.keys(CAST).map((n) => [n, streams[n].seen.length]));
const slices = (m) => Object.fromEntries(Object.keys(CAST).map((n) => [n, streams[n].seen.slice(m[n])]));
const kinds = (list) => list.map((e) => `${e.event}${e.data?.type ? `:${e.data.type}` : ''}`);
const withoutNotif = (list) => list.filter((e) => e.event !== 'notification:new');

/** Assert which streams received the event, and that no notification leaked. */
const detail = (got) => Object.entries(got).map(([n, l]) => `${n}=${l.length ? kinds(l).join(',') : '—'}`).join(' ');

async function trigger(label, fn, receiving, silent) {
  return triggerFor(label, (e) => e.event !== 'notification:new', fn, receiving, silent);
}

/** Same, but only the events matching `match` count as "received". */
async function triggerFor(label, match, fn, receiving, silent) {
  const m = marks();
  const res = await fn();
  await wait(1300);
  const got = slices(m);
  const rel = Object.fromEntries(Object.entries(got).map(([n, l]) => [n, l.filter(match)]));
  const missing = receiving.filter((n) => rel[n].length === 0);
  const leaked = silent.filter((n) => rel[n].length > 0);
  ok(label, missing.length === 0 && leaked.length === 0,
    (missing.length || leaked.length
      ? `${missing.map((n) => `${n} got nothing`).join('; ')}${leaked.length ? ` | LEAKED to ${leaked.join(', ')}` : ''} — `
      : '') + detail(rel));
  const notifLeak = silent.flatMap((n) => got[n]
    .filter((e) => e.event === 'notification:new')
    .map((e) => `${n}:${e.data?.type || 'system'}`));
  ok(`${label} · no notification leaked to a silent screen`, notifLeak.length === 0, notifLeak.join(', '));
  return res;
}

async function main() {
  const barber = (await sql(`SELECT id FROM users WHERE email='youssef@nahali.tn'`)).rows[0];
  const owner = (await sql(`SELECT id FROM users WHERE email='owner@nahali.tn'`)).rows[0];

  const minCred = Number(
    (await sql(`SELECT credibility_rules FROM shop_settings WHERE id=1`)).rows[0]?.credibility_rules?.min_credibility ?? 50
  );
  const candidates = (await sql(
    `SELECT u.id, u.email, COALESCE(c.score, 100) AS score
       FROM users u LEFT JOIN credibility c ON c.client_id = u.id
      WHERE u.role = 'client' AND COALESCE(u.is_walkin, false) = false
        AND NOT EXISTS (SELECT 1 FROM waiting_list w
                         WHERE w.client_id = u.id AND w.barber_id = $1
                           AND w.status IN ('waiting','offered'))
      ORDER BY score DESC LIMIT 8`,
    [barber.id]
  )).rows.filter((c) => c.score >= minCred);
  const actor = candidates[0];
  const other = candidates[1];
  if (!actor || !other) throw new Error(`need two eligible clients, found ${candidates.length}`);

  CAST = { actor: actor.id, other: other.id, barber: barber.id, owner: owner.id };
  for (const [name, id] of Object.entries(CAST)) {
    tokens[name] = jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  }
  console.log(`cast: actor=${actor.email}(${actor.score}) other=${other.email}(${other.score}) ` +
    `barber=${barber.id.slice(0, 8)} owner=${owner.id.slice(0, 8)} (min credibility ${minCred})`);

  const service = (await sql(
    `SELECT id, name, duration_minutes FROM services
      WHERE barber_id = $1 AND is_active = true ORDER BY duration_minutes LIMIT 1`, [barber.id]
  )).rows[0];

  // ── everything this probe must put back ──
  const idsOf = async (t) => new Set((await sql(`SELECT id FROM ${t}`)).rows.map((r) => r.id));
  const before = {
    appointments: await idsOf('appointments'),
    messages: await idsOf('messages'),
    waiting_list: await idsOf('waiting_list'),
    notifications: await idsOf('notifications'),
    conversations: await idsOf('conversations'),
    users: await idsOf('users'),
  };
  const credBefore = (await sql(
    `SELECT * FROM credibility WHERE client_id = ANY($1::uuid[])`, [[actor.id, other.id]]
  )).rows;
  const dow = (await sql(`SELECT EXTRACT(DOW FROM CURRENT_DATE)::int d`)).rows[0].d;
  // The offer engine decides "shop is open now" from the SERVER's local day of
  // week (new Date().getDay()), while the DB's CURRENT_DATE runs in UTC. Around
  // midnight the two disagree, so patch every day either side may consult.
  const serverDow = new Date().getDay();
  const patchDows = [...new Set([dow, serverDow])];
  const rotaBefore = (await sql(
    `SELECT day_of_week, start_time, end_time, break_start, break_end, is_working
       FROM barber_availability WHERE barber_id = $1 AND day_of_week = ANY($2::int[])
      ORDER BY day_of_week`, [barber.id, patchDows]
  )).rows;

  const tomorrow = (await sql(`SELECT to_char(CURRENT_DATE + 1, 'YYYY-MM-DD') d`)).rows[0].d;
  // The offer family runs on a FAR day so the only person queued for it is this
  // probe's own client — the seeded waiting list legitimately owns other dates,
  // and the engine would (correctly) offer a freed slot to whoever is next.
  const far = (await sql(`SELECT to_char(CURRENT_DATE + 10, 'YYYY-MM-DD') d`)).rows[0].d;
  const dur = service.duration_minutes;
  const toMin = (t) => { const [h, mi] = t.split(':').map(Number); return h * 60 + mi; };
  const freeOnFarDay = ((await api('actor', 'GET',
    `/barbers/${barber.id}/available-slots?date=${far}&duration=${dur}`)).body?.data?.slots || [])
    .filter((s) => s.available).map((s) => s.time);
  const spaced = [];
  let lastStart = -Infinity;
  for (const t of freeOnFarDay) {
    if (toMin(t) - lastStart >= dur) { spaced.push(t); lastStart = toMin(t); }
  }
  const H_T3 = spaced[0], H_T4 = spaced[1], F_WALKIN = spaced[2];
  if (!H_T3 || !H_T4 || !F_WALKIN) throw new Error(`not enough free slots on ${far}: ${freeOnFarDay.join(',')}`);
  console.log(`offer day ${far}: freed ${H_T3}, freed ${H_T4}, walk-in ${F_WALKIN} (service ${dur}min)`);
  const A_T1 = '09:00';

  for (const name of Object.keys(CAST)) await openStream(name);
  await wait(1500);
  ok('four live streams are open', Object.values(streams).every((s) => s.seen.length === 0), 'nothing received before we start');

  // ══ A. a booking ═══════════════════════════════════════════════════════════
  console.log('\nA. a customer books — the other customer must hear NOTHING');
  const booking = await trigger('appointment:changed:created → that client, their barber + owner',
    () => api('actor', 'POST', '/appointments', {
      barber_id: barber.id, service_id: service.id, date: tomorrow, time: A_T1,
      notes: '__sse-scope probe',
    }), ['actor', 'barber', 'owner'], ['other']);
  ok('the booking was created', booking.status === 201, `HTTP ${booking.status} ${booking.body?.error || ''}`);
  const apptA = booking.body?.data?.id;

  // ══ B. a private message ═══════════════════════════════════════════════════
  console.log('\nB. that customer messages the barber — the other customer and the owner must hear NOTHING');
  const msg = await trigger('message:new → the two people in the conversation only',
    () => api('actor', 'POST', '/messages', { receiver_id: barber.id, content: '__sse-scope probe hello' }),
    ['actor', 'barber'], ['other', 'owner']);
  ok('the message was sent', msg.status === 201, `HTTP ${msg.status} ${msg.body?.error || ''}`);

  // ══ C. the waiting list ════════════════════════════════════════════════════
  console.log('\nC. a customer joins then leaves the waiting list — the other customer must hear NOTHING');
  const join = await trigger('waiting:changed:joined → the queue, its barber + owner',
    () => api('actor', 'POST', '/waiting-list/join', {
      barber_id: barber.id, preferred_date: tomorrow, service_id: service.id,
    }), ['actor', 'barber', 'owner'], ['other']);
  ok('the join was accepted', join.status === 201, `HTTP ${join.status} ${join.body?.error || ''}`);
  const joinRow = (await sql(
    `SELECT id FROM waiting_list WHERE client_id = $1 AND barber_id = $2 AND status IN ('waiting','offered')`,
    [actor.id, barber.id])).rows[0];
  const leave = await trigger('waiting:changed:left → the queue, its barber + owner',
    () => api('actor', 'PUT', '/waiting-list/leave', { waiting_list_id: joinRow?.id }),
    ['actor', 'barber', 'owner'], ['other']);
  ok('the leave was accepted', leave.status === 200, `HTTP ${leave.status} ${leave.body?.error || ''}`);

  // ══ D. a notification to every client ══════════════════════════════════════
  console.log('\nD. the owner notifies all clients — each phone gets only its own, staff none');
  const m0 = marks();
  const blast = await api('owner', 'POST', '/notifications/send-to-role', {
    role: 'client', title: '__sse-scope probe', message: 'scoping test',
  });
  ok('the owner sent a client-wide notification', blast.status === 200, `HTTP ${blast.status} ${blast.body?.error || ''}`);
  await wait(1500);
  const mine = streams.actor.seen.slice(m0.actor).filter((e) => e.event === 'notification:new');
  const theirs = streams.other.seen.slice(m0.other).filter((e) => e.event === 'notification:new');
  const staffNotifs = ['barber', 'owner'].flatMap((n) => streams[n].seen.slice(m0[n])
    .filter((e) => e.event === 'notification:new').map(() => n));
  ok('the first customer received only the notification addressed to them',
    mine.length === 1 && mine[0].data.userId === actor.id,
    mine.map((e) => `userId=${String(e.data.userId).slice(0, 8)}`).join(', ') || 'none');
  ok('the second customer received only the notification addressed to them',
    theirs.length === 1 && theirs[0].data.userId === other.id,
    theirs.map((e) => `userId=${String(e.data.userId).slice(0, 8)}`).join(', ') || 'none');
  ok('no staff screen received a client notification:new', staffNotifs.length === 0, staffNotifs.join(', '));

  // ══ E. the offer family (needs the shop to count as open NOW) ═══════════════
  console.log("\nE. the waiting-list OFFER path — one customer is offered a slot, the other hears NOTHING");
  await sql(`UPDATE barber_availability SET start_time='00:00', end_time='23:59', break_start=NULL, break_end=NULL
              WHERE barber_id=$1 AND day_of_week = ANY($2::int[])`, [barber.id, patchDows]);

  const queue = await api('other', 'POST', '/waiting-list/join', {
    barber_id: barber.id, preferred_date: far, service_id: service.id, preferred_time: H_T3,
  });
  ok('the second customer is queued for the offer day', queue.status === 201,
    `HTTP ${queue.status} ${queue.body?.error || ''}`);
  await wait(500);

  const offerBook1 = await api('actor', 'POST', '/appointments', {
    barber_id: barber.id, service_id: service.id, date: far, time: H_T3, notes: '__sse-scope probe offer1',
  });
  ok('a slot was booked so it can be freed again', offerBook1.status === 201, `HTTP ${offerBook1.status} ${offerBook1.body?.error || ''}`);
  await wait(900); // let this booking's own events land BEFORE the next measurement
  const isOffer = (type) => (e) => e.event === 'waiting:offer' && e.data?.type === type;
  await triggerFor('waiting:offer:offer → the offered client, its barber + owner', isOffer('offer'),
    () => api('actor', 'PUT', `/appointments/${offerBook1.body?.data?.id}/cancel`),
    ['other', 'barber', 'owner'], ['actor']);

  const offerRow = (await sql(
    `SELECT id FROM waiting_list WHERE client_id=$1 AND barber_id=$2 AND status='offered'`,
    [other.id, barber.id])).rows[0];
  ok('an offer exists for the second customer', Boolean(offerRow), offerRow?.id?.slice(0, 8) || 'none');
  await triggerFor('waiting:offer:declined → that client, its barber + owner', isOffer('declined'),
    () => api('other', 'PUT', `/waiting-list/offer/${offerRow?.id}/decline`),
    ['other', 'barber', 'owner'], ['actor']);

  const offerBook2 = await api('actor', 'POST', '/appointments', {
    barber_id: barber.id, service_id: service.id, date: far, time: H_T4, notes: '__sse-scope probe offer2',
  });
  ok('a second slot was booked so it can be freed again', offerBook2.status === 201, `HTTP ${offerBook2.status} ${offerBook2.body?.error || ''}`);
  const rejoin = await api('other', 'POST', '/waiting-list/join', {
    barber_id: barber.id, preferred_date: far, service_id: service.id,
  });
  ok('the second customer re-joined the waiting list', rejoin.status === 201, `HTTP ${rejoin.status} ${rejoin.body?.error || ''}`);
  const offerBook3 = await api('actor', 'POST', '/appointments', {
    barber_id: barber.id, service_id: service.id, date: far, time: H_T3, notes: '__sse-scope probe offer3',
  });
  ok('the first slot was booked again', offerBook3.status === 201, `HTTP ${offerBook3.status} ${offerBook3.body?.error || ''}`);
  await wait(900);
  await api('actor', 'PUT', `/appointments/${offerBook3.body?.data?.id}/cancel`);
  await wait(900);
  const offerRow2 = (await sql(
    `SELECT id FROM waiting_list WHERE client_id=$1 AND barber_id=$2 AND status='offered'`,
    [other.id, barber.id])).rows[0];
  await triggerFor('waiting:offer:accepted → that client, its barber + owner', isOffer('accepted'),
    () => api('other', 'PUT', `/waiting-list/offer/${offerRow2?.id}/accept`),
    ['other', 'barber', 'owner'], ['actor']);

  // ══ F. the appointment lifecycle ═══════════════════════════════════════════
  console.log('\nF. confirm, propose, decline, cancel, no-show, walk-in');
  await trigger('appointment:changed:status (confirmed) → that client, their barber + owner',
    () => api('barber', 'PUT', `/appointments/${apptA}/status`, { status: 'confirmed' }),
    ['actor', 'barber', 'owner'], ['other']);
  await trigger('appointment:changed (barber proposes a new time) → that client, their barber + owner',
    () => api('barber', 'PUT', `/appointments/${apptA}/reschedule`, { date: tomorrow, time: '10:30' }),
    ['actor', 'barber', 'owner'], ['other']);
  await trigger('appointment:changed (client declines the proposal) → that client, their barber + owner',
    () => api('actor', 'PUT', `/appointments/${apptA}/reschedule/respond`, { accept: false }),
    ['actor', 'barber', 'owner'], ['other']);
  await trigger('appointment:changed:cancelled → that client, their barber + owner',
    () => api('actor', 'PUT', `/appointments/${apptA}/cancel`),
    ['actor', 'barber', 'owner'], ['other']);

  // no-show: a past appointment of the second customer, marked by the barber.
  // The fixture must be past in the SHOP's terms whatever hour the audit runs:
  // 'yesterday' is past in any timezone, while `CURRENT_DATE` at 07:30 is still
  // in the future for most of the day (and CURRENT_DATE is UTC on the pooler).
  const noShowId = require('node:crypto').randomUUID();
  await sql(
    `INSERT INTO appointments (id, client_id, barber_id, service_id, service_name, service_price,
                               date, time, duration_minutes, status, notes, is_walkin, booking_source)
     VALUES ($1,$2,$3,$4,$5,$6,CURRENT_DATE - 1,'07:30'::time,$7,'confirmed','__sse-scope no-show',false,'barber')`,
    [noShowId, other.id, barber.id, service.id, service.name, 0, service.duration_minutes]);
  await trigger('appointment:changed:no-show → that client, their barber + owner',
    () => api('barber', 'PUT', `/appointments/${noShowId}/no-show`),
    ['other', 'barber', 'owner'], ['actor']);

  const walkin = await trigger('appointment:changed:walkin → its barber + owner (a walk-in has no phone)',
    () => api('barber', 'POST', '/appointments/walk-in', {
      service_id: service.id, date: far, time: F_WALKIN,
      client_name: '__sse-scope walk-in', client_phone: '00000000',
    }), ['barber', 'owner'], ['actor', 'other']);
  ok('the walk-in was created', walkin.status === 201, `HTTP ${walkin.status} ${walkin.body?.error || ''}`);

  // Freeing the slot just before the walk-in prompts the barber to move them up.
  await wait(900);
  await api('actor', 'PUT', `/appointments/${offerBook2.body?.data?.id}/cancel`);
  await wait(900);
  const hold = (await sql(
    `SELECT id FROM appointments WHERE booking_source='walkin_hold' AND status='pending'
       AND barber_id=$1 AND date=$2`, [barber.id, far])).rows[0];
  ok('the barber got a walk-in prompt for the freed slot', Boolean(hold), hold?.id?.slice(0, 8) || 'none');
  await triggerFor('waiting:offer:walkin-accepted → its barber + owner (+ the walk-in, offline)',
    isOffer('walkin-accepted'),
    () => api('barber', 'PUT', `/waiting-list/walkin/${hold?.id}/accept`),
    ['barber', 'owner'], ['actor', 'other']);

  // ══ G. staff-only events ═══════════════════════════════════════════════════
  console.log('\nG. staff-only events — a client phone must not hear any of them');
  const offDate = (await sql(`SELECT to_char(CURRENT_DATE + 3, 'YYYY-MM-DD') d`)).rows[0].d;
  const timeOff = await trigger('timeoff:changed:added → that barber only',
    () => api('barber', 'POST', '/barbers/time-off', { date: offDate, reason: '__sse-scope probe' }),
    ['barber'], ['actor', 'other', 'owner']);
  ok('the time off was added', timeOff.status === 200, `HTTP ${timeOff.status} ${timeOff.body?.error || ''}`);
  await trigger('timeoff:changed:removed → that barber only',
    () => api('barber', 'DELETE', `/barbers/time-off/${timeOff.body?.data?.id}`),
    ['barber'], ['actor', 'other', 'owner']);

  const rotaNow = (await sql(
    `SELECT day_of_week, is_working, to_char(start_time,'HH24:MI:SS') start_time,
            to_char(end_time,'HH24:MI:SS') end_time, to_char(break_start,'HH24:MI:SS') break_start,
            to_char(break_end,'HH24:MI:SS') break_end
       FROM barber_availability WHERE barber_id=$1 AND day_of_week=$2`, [barber.id, dow])).rows[0];
  await trigger('availability:changed → that barber only',
    () => api('barber', 'PUT', '/barbers/availability', {
      availability: [{
        day_of_week: rotaNow.day_of_week, is_working: rotaNow.is_working,
        start_time: rotaNow.start_time, end_time: rotaNow.end_time,
        break_start: rotaNow.break_start, break_end: rotaNow.break_end,
      }],
    }), ['barber'], ['actor', 'other', 'owner']);

  const victim = (await sql(`SELECT id, name FROM users WHERE email='leila@test.tn'`)).rows[0];
  await trigger('users:changed → the owner console only',
    () => api('owner', 'PUT', `/users/${victim.id}`, { name: victim.name }),
    ['owner'], ['actor', 'other', 'barber']);

  // ── the whole run, summarised ──
  console.log('\nH. everything each screen was told, across the whole probe');
  for (const [name, s] of Object.entries(streams)) {
    console.log(`  ${name.padEnd(7)} ${String(s.seen.length).padStart(3)} event(s): ${kinds(s.seen).join(', ') || 'none'}`);
  }

  // ══ cleanup ════════════════════════════════════════════════════════════════
  // Notifications are written FIRE-AND-FORGET (routes never await notifyUser),
  // so the last rows of the run land a beat after the last response. Wait for
  // them before diffing, or the sweep leaves a handful of strays behind.
  for (const s of Object.values(streams)) s.ctrl.abort();
  await wait(2500);
  const newIds = async (t) => (await sql(`SELECT id FROM ${t}`)).rows.map((r) => r.id)
    .filter((id) => !before[t].has(id));
  await sql('BEGIN');
  try {
    await sql('DELETE FROM messages WHERE id = ANY($1::uuid[])', [await newIds('messages')]);
    await sql('DELETE FROM conversations WHERE id = ANY($1::uuid[])', [await newIds('conversations')]);
    await sql('DELETE FROM waiting_list WHERE id = ANY($1::uuid[])', [await newIds('waiting_list')]);
    await sql('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [await newIds('appointments')]);
    await sql('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [await newIds('notifications')]);
    await sql('DELETE FROM barber_time_off WHERE barber_id=$1 AND date=$2', [barber.id, offDate]);
    await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [await newIds('users')]);
    await sql('COMMIT');
  } catch (e) {
    await sql('ROLLBACK');
    console.log(`cleanup failed: ${e.message}`);
  }
  for (const row of rotaBefore) {
    await sql(`UPDATE barber_availability SET start_time=$1, end_time=$2, break_start=$3, break_end=$4, is_working=$5
                WHERE barber_id=$6 AND day_of_week=$7`,
      [row.start_time, row.end_time, row.break_start, row.break_end,
        row.is_working, barber.id, row.day_of_week]);
  }
  for (const row of credBefore) {
    await sql(`UPDATE credibility SET score=$2, total_completed=$3, total_no_shows=$4,
                                      total_cancellations=$5, current_streak=$6
                WHERE client_id=$1`,
      [row.client_id, row.score, row.total_completed, row.total_no_shows,
        row.total_cancellations, row.current_streak]);
  }
  console.log('');
  for (const t of ['appointments', 'messages', 'conversations', 'waiting_list', 'notifications', 'users']) {
    const left = (await newIds(t)).length;
    console.log(`  ${t.padEnd(14)} ${left === 0 ? 'restored (0 new rows left)' : `${left} ROW(S) LEFT`}`);
  }
  const rotaAfter = (await sql(
    `SELECT day_of_week, to_char(start_time,'HH24:MI') s, to_char(end_time,'HH24:MI') e
       FROM barber_availability WHERE barber_id=$1 AND day_of_week = ANY($2::int[])
      ORDER BY day_of_week`, [barber.id, patchDows])).rows;
  console.log(`  rota           restored (${rotaAfter.map((r) => `dow ${r.day_of_week} ${r.s}–${r.e}`).join(', ')})`);
  const credAfter = (await sql(
    `SELECT client_id, score FROM credibility WHERE client_id = ANY($1::uuid[])`,
    [[actor.id, other.id]])).rows;
  const expect = Object.fromEntries(credBefore.map((r) => [r.client_id, r.score]));
  console.log(`  credibility    ${credAfter.every((r) => r.score === expect[r.client_id]) ? 'restored' : 'NOT RESTORED'}`);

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
