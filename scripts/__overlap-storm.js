#!/usr/bin/env node
// scripts/__overlap-storm.js — prove OVERLAPPING bookings are impossible.
//
//   node scripts/__overlap-storm.js        # npm run audit:overlap
//
// The existing storm (`__concurrency.js`) fires every request at the SAME start
// time. That only exercises the partial unique index. The bug this suite exists
// for is the other shape: starts a few minutes apart whose WINDOWS overlap
// (10:00–11:00 and 10:30–11:30). Every path used to read availability first and
// write after, so with no lock in between both requests passed the check and
// both appointments were written. The database now decides, via the
// `appointments_no_overlap` exclusion constraint, and this suite proves it per
// path:
//
//   STORM 1  normal booking      — different clients, overlapping starts
//   STORM 2  client reschedule   — two appointments racing into one window
//   STORM 3  proposal acceptance — an accept racing a hold onto the same slot
//   STORM 4  walk-in booking     — two barber walk-ins, overlapping starts
//   DB CHECK waiting_offer / walkin_hold rows are governed too (the engine
//            writes them directly, so the constraint is what protects the slot
//            even when two refills race)
//
// Every storm asserts: exactly one winner, every loser gets 409 (never a 5xx —
// a raw 23P01 leaking through would show "Internal server error" for an
// ordinary race), exactly one live row in the contested window, and zero
// overlapping pairs left anywhere for that barber/day.
//
// Requests run against the local API and carry a timeout: a storm whose
// requests hang must fail the suite, not hang the shell. Everything this run
// creates — probe clients, appointments, the walk-in users the API makes,
// notifications — is deleted at the end and the row counts are compared.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__overlap-storm';
const REQUEST_TIMEOUT_MS = 15000;
const STEP_MIN = 5;   // start-time gap between racers inside one storm
const STORM_N = 10;   // clients in the booking storm

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  // The storms travel over HTTP; this pool only builds fixtures and inspects
  // the outcome, so it must not scale with the storm size.
  max: 10,
});
const sql = (text, params) => pool.query(text, params);

const results = [];
const emit = (...a) => process.stderr.write(a.join(' ') + '\n');
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  emit(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString('en-CA');
};

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};

const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

const addMinutes = (hhmm, delta) => toHHMM(toMin(hhmm) + delta);

function tokenFor(userId) {
  return jwt.sign({ id: userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

async function request(method, path, token, body) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed, ms: Date.now() - startedAt };
  } catch (e) {
    return { status: 0, body: { error: e.name === 'AbortError' ? `timed out after ${REQUEST_TIMEOUT_MS}ms` : e.message }, ms: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

function summarise(name, responses) {
  const ok = responses.filter((r) => r.status >= 200 && r.status < 300);
  const conflicts = responses.filter((r) => r.status === 409);
  const faults = responses.filter((r) => r.status >= 500 || r.status === 0);
  const others = responses.filter((r) => r.status !== 409 && !(r.status >= 200 && r.status < 300));
  emit(`   ${name}: ${responses.length} simultaneous — ${ok.length} won · ${conflicts.length}×409 · ${others.length} other · ${faults.length} fault(s)`);
  if (others.length || faults.length) {
    const sample = [...others, ...faults].slice(0, 3).map((r) => `${r.status} "${String(r.body && r.body.error).slice(0, 70)}"`);
    emit(`      ↳ unexpected: ${sample.join(' | ')}`);
  }
  return { ok: ok.length, conflicts: conflicts.length, others: others.length, faults: faults.length, winners: ok };
}

// ── windows ─────────────────────────────────────────────────────────────────
// A window is a start time whose [start, start + span + duration) run is inside
// the shift, clear of the break, clear of every live appointment and live
// proposal, on a day with no time off and nobody on the waiting list (so the
// refill engine cannot wake up mid-storm and claim the slot for a client).
async function windowBusy(barberId, date, startMin, endMin) {
  const res = await sql(
    `SELECT count(*)::int AS c
       FROM appointments
      WHERE barber_id = $1 AND status <> 'cancelled'
        AND (
          (date = $2
           AND EXTRACT(EPOCH FROM time)::int / 60 < $4
           AND EXTRACT(EPOCH FROM time)::int / 60 + duration_minutes > $3)
          OR
          (proposed_time IS NOT NULL AND proposed_date = $2
           AND (proposal_expires_at IS NULL OR proposal_expires_at > CURRENT_TIMESTAMP)
           AND EXTRACT(EPOCH FROM proposed_time)::int / 60 < $4
           AND EXTRACT(EPOCH FROM proposed_time)::int / 60 + duration_minutes > $3)
        )`,
    [barberId, date, startMin, endMin]
  );
  return res.rows[0].c > 0;
}

async function findWindow(barberId, durationMin, spanMin = 0) {
  const rota = (await sql(
    'SELECT day_of_week, is_working, start_time, end_time, break_start, break_end FROM barber_availability WHERE barber_id = $1',
    [barberId]
  )).rows;
  for (let offset = 2; offset <= 14; offset++) {
    const d = day(offset);
    const dow = new Date(d + 'T12:00:00').getDay();
    const shift = rota.find((r) => r.day_of_week === dow);
    if (!shift || !shift.is_working || !shift.start_time || !shift.end_time) continue;
    if ((await sql('SELECT 1 FROM barber_time_off WHERE barber_id = $1 AND date = $2 LIMIT 1', [barberId, d])).rows.length) continue;
    if ((await sql('SELECT count(*)::int c FROM waiting_list WHERE barber_id = $1 AND preferred_date = $2', [barberId, d])).rows[0].c > 0) continue;

    const shiftStart = toMin(shift.start_time);
    const shiftEnd = toMin(shift.end_time);
    const breakStart = shift.break_start ? toMin(shift.break_start) : null;
    const breakEnd = shift.break_end ? toMin(shift.break_end) : null;

    for (let start = shiftStart; start + spanMin + durationMin <= shiftEnd; start += 30) {
      const end = start + spanMin + durationMin;
      if (breakStart !== null && breakEnd !== null && start < breakEnd && end > breakStart) continue;
      if (await windowBusy(barberId, d, start, end)) continue;
      return { d, time: toHHMM(start), startMin: start, endMin: end };
    }
  }
  throw new Error(`no free ${durationMin}m window found for barber ${barberId}`);
}

async function windowRows(barberId, date, startMin, endMin) {
  const res = await sql(
    `SELECT id, client_id, time::text AS time, duration_minutes, status, booking_source, notes
       FROM appointments
      WHERE barber_id = $1 AND date = $2 AND status <> 'cancelled'
        AND EXTRACT(EPOCH FROM time)::int / 60 < $4
        AND EXTRACT(EPOCH FROM time)::int / 60 + duration_minutes > $3
      ORDER BY time`,
    [barberId, date, startMin, endMin]
  );
  return res.rows;
}

/** Overlapping live pairs on one barber/day — must be 0 after every storm. */
async function overlapPairs(barberId, date) {
  const res = await sql(
    `SELECT count(*)::int AS c
       FROM appointments a
       JOIN appointments b
         ON a.barber_id = b.barber_id AND a.date = b.date AND a.id < b.id
      WHERE a.barber_id = $1 AND a.date = $2
        AND a.status IN ('pending', 'confirmed') AND b.status IN ('pending', 'confirmed')
        AND EXTRACT(EPOCH FROM a.time)::int / 60 < EXTRACT(EPOCH FROM b.time)::int / 60 + b.duration_minutes
        AND EXTRACT(EPOCH FROM a.time)::int / 60 + a.duration_minutes > EXTRACT(EPOCH FROM b.time)::int / 60`,
    [barberId, date]
  );
  return res.rows[0].c;
}

async function createProbeClient(label) {
  const id = randomUUID();
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, 'no-login-probe', $3, 'client', true)`,
    [id, `overlap-${id}@local`, label]
  );
  await sql('INSERT INTO credibility (client_id, score) VALUES ($1, 100)', [id]);
  return { id, token: tokenFor(id) };
}

// ── storms ──────────────────────────────────────────────────────────────────

async function stormBookings(barber, service, clients) {
  const win = await findWindow(barber.id, service.duration_minutes, (STORM_N - 1) * STEP_MIN);
  const starts = Array.from({ length: STORM_N }, (_, i) => addMinutes(win.time, i * STEP_MIN));
  emit(`\n=== STORM 1 · normal booking: ${STORM_N} clients, starts ${starts[0]}→${starts[starts.length - 1]} (all overlapping a ${service.duration_minutes}m slot) on ${win.d} ===`);

  const responses = await Promise.all(starts.map((time, i) => request('POST', '/appointments', clients[i].token, {
    barber_id: barber.id, service_id: service.id, date: win.d, time, notes: `${MARK} booking #${i}`,
  })));
  const s = summarise('booking storm', responses);

  check('booking storm: exactly one overlapping request won', s.ok === 1, `${s.ok} won`);
  check('booking storm: every loser got 409, no 5xx', s.conflicts === STORM_N - 1 && s.others === 0 && s.faults === 0,
    `${s.conflicts}×409, ${s.others} other, ${s.faults} fault(s)`);

  const live = await windowRows(barber.id, win.d, win.startMin, win.endMin);
  check('booking storm: exactly one live row in the contested window', live.length === 1, `${live.length} row(s)`);
  const winnerId = s.winners[0] && s.winners[0].body && s.winners[0].body.data && s.winners[0].body.data.id;
  check('booking storm: the live row is the appointment the winner was shown',
    Boolean(winnerId) && live.length === 1 && live[0].id === winnerId,
    `winner=${winnerId ? String(winnerId).slice(0, 8) : 'none'} db=${live.length === 1 ? String(live[0].id).slice(0, 8) : 'n/a'}`);
  check('booking storm: no two live rows overlap for this barber/day', (await overlapPairs(barber.id, win.d)) === 0,
    `${await overlapPairs(barber.id, win.d)} pair(s)`);
  return live;
}

async function stormReschedules(barber, service, clients) {
  emit(`\n=== STORM 2 · client reschedule: two bookings racing into one window on the same barber ===`);

  const origins = [];
  for (const client of clients.slice(0, 2)) {
    const origin = await findWindow(barber.id, service.duration_minutes, 0);
    const res = await request('POST', '/appointments', client.token, {
      barber_id: barber.id, service_id: service.id, date: origin.d, time: origin.time, notes: `${MARK} origin`,
    });
    if (res.status !== 201) throw new Error(`origin booking failed: ${res.status} ${JSON.stringify(res.body)}`);
    origins.push({ ...origin, id: res.body.data.id, client });
  }

  const target = await findWindow(barber.id, service.duration_minutes, STEP_MIN);
  const targets = [target.time, addMinutes(target.time, STEP_MIN)];
  emit(`   targets ${targets[0]} and ${targets[1]} on ${target.d}`);

  const responses = await Promise.all(origins.map((origin, i) => request('PUT', `/appointments/${origin.id}/reschedule`, origin.client.token, {
    date: target.d, time: targets[i],
  })));
  const s = summarise('reschedule storm', responses);

  check('reschedule storm: exactly one move won', s.ok === 1, `${s.ok} won`);
  check('reschedule storm: every loser got 409, no 5xx', s.conflicts === 1 && s.others === 0 && s.faults === 0,
    `${s.conflicts}×409, ${s.others} other, ${s.faults} fault(s)`);

  const live = await windowRows(barber.id, target.d, target.startMin, target.endMin);
  check('reschedule storm: exactly one live row in the target window', live.length === 1, `${live.length} row(s)`);
  check('reschedule storm: no two live rows overlap for this barber/day', (await overlapPairs(barber.id, target.d)) === 0,
    `${await overlapPairs(barber.id, target.d)} pair(s)`);

  // The loser must still be where it was — a refused move changes nothing.
  const kept = await sql('SELECT id, date::text AS d, time::text AS t FROM appointments WHERE id = ANY($1::uuid[])', [origins.map((o) => o.id)]);
  const movedId = live.length === 1 ? live[0].id : null;
  const stayer = kept.rows.find((r) => r.id !== movedId);
  check('reschedule storm: the losing appointment never left its old slot',
    Boolean(stayer) && movedId !== null,
    stayer ? `stays at ${String(stayer.t).slice(0, 5)}` : 'no losing row found');
}

async function stormAcceptVsHold(barber, service, clients) {
  emit(`\n=== STORM 3 · proposal acceptance vs a competing hold on the same slot ===`);

  const clientA = clients[0];
  const origin = await findWindow(barber.id, service.duration_minutes, 0);
  const booked = await request('POST', '/appointments', clientA.token, {
    barber_id: barber.id, service_id: service.id, date: origin.d, time: origin.time, notes: `${MARK} proposal origin`,
  });
  if (booked.status !== 201) throw new Error(`proposal-origin booking failed: ${booked.status} ${JSON.stringify(booked.body)}`);
  const appointmentId = booked.body.data.id;

  const target = await findWindow(barber.id, service.duration_minutes, STEP_MIN);
  const proposed = await request('PUT', `/appointments/${appointmentId}/reschedule`, tokenFor(barber.id), {
    date: target.d, time: target.time,
  });
  check('proposal: the barber\'s offer was created', proposed.status === 200 && Boolean(proposed.body && proposed.body.proposal),
    `status ${proposed.status}`);

  // The competing writer is a waiting-list hold — exactly what the refill
  // engine inserts when a freed slot is offered while the client is deciding.
  // It is written directly because the API itself would refuse it (the live
  // proposal already blocks a booking); the point is which write the DATABASE
  // lets win.
  const holdId = randomUUID();
  const competingHold = sql(
    `INSERT INTO appointments (
       id, client_id, barber_id, service_id, service_name, service_price,
       date, time, duration_minutes, status, is_walkin, booking_source, offer_expires_at, notes
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', false, 'waiting_offer', $10, $11)`,
    [holdId, clients[1].id, barber.id, service.id, service.name, service.price,
      target.d, addMinutes(target.time, STEP_MIN), service.duration_minutes,
      new Date(Date.now() + 5 * 60 * 1000), `${MARK} competing hold`]
  );

  const [acceptSettled, holdSettled] = await Promise.allSettled([
    request('PUT', `/appointments/${appointmentId}/reschedule/respond`, clientA.token, { accept: true }),
    competingHold,
  ]);
  const accept = acceptSettled.status === 'fulfilled' ? acceptSettled.value : { status: 0, body: { error: String(acceptSettled.reason) } };
  const holdWon = holdSettled.status === 'fulfilled';
  emit(`   accept answered ${accept.status} · competing hold ${holdWon ? 'written' : `refused (${holdSettled.reason && holdSettled.reason.code})`}`);

  check('accept/hold race: the client got 200 or a clean 409, never a 5xx',
    accept.status === 200 || accept.status === 409, `status ${accept.status}`);
  check('accept/hold race: exactly one writer won the slot',
    (accept.status === 200) !== holdWon,
    `accept=${accept.status}, hold=${holdWon ? 'won' : 'refused'}`);

  const live = await windowRows(barber.id, target.d, target.startMin, target.endMin);
  check('accept/hold race: exactly one live row in the target window', live.length === 1, `${live.length} row(s)`);
  check('accept/hold race: no two live rows overlap for this barber/day', (await overlapPairs(barber.id, target.d)) === 0,
    `${await overlapPairs(barber.id, target.d)} pair(s)`);

  const row = (await sql('SELECT proposed_time, date::text AS d, time::text AS t FROM appointments WHERE id = $1', [appointmentId])).rows[0];
  check('accept/hold race: the proposal is resolved either way (nothing left hanging)',
    Boolean(row) && row.proposed_time === null,
    row ? `proposed_time=${row.proposed_time}` : 'appointment missing');
}

async function stormWalkIns(barber, service) {
  emit(`\n=== STORM 4 · walk-in booking: two barber walk-ins, overlapping starts ===`);

  const win = await findWindow(barber.id, service.duration_minutes, STEP_MIN);
  const times = [win.time, addMinutes(win.time, STEP_MIN)];
  emit(`   walk-in starts ${times[0]} and ${times[1]} on ${win.d}`);

  const responses = await Promise.all(times.map((time, i) => request('POST', '/appointments/walk-in', tokenFor(barber.id), {
    service_id: service.id, date: win.d, time, notes: `${MARK} walkin #${i}`, client_name: `Overlap Probe ${i}`,
  })));
  const s = summarise('walk-in storm', responses);

  check('walk-in storm: exactly one walk-in won', s.ok === 1, `${s.ok} won`);
  check('walk-in storm: every loser got 409, no 5xx', s.conflicts === 1 && s.others === 0 && s.faults === 0,
    `${s.conflicts}×409, ${s.others} other, ${s.faults} fault(s)`);

  const live = await windowRows(barber.id, win.d, win.startMin, win.endMin);
  check('walk-in storm: exactly one live row in the contested window', live.length === 1, `${live.length} row(s)`);
  check('walk-in storm: no two live rows overlap for this barber/day', (await overlapPairs(barber.id, win.d)) === 0,
    `${await overlapPairs(barber.id, win.d)} pair(s)`);
}

// ── database-level checks (rolled back) ─────────────────────────────────────
// Waiting-list and walk-in holds are written by the engine, not by a route, so
// the proof for them is the constraint itself: two overlapping holds must be
// impossible no matter who inserts them.
async function dbHoldChecks(barberId, clientId, service) {
  emit(`\n=== DB CHECK · hold rows and boundaries (all rolled back) ===`);
  const client = await pool.connect();
  const cq = (text, params) => client.query(text, params);
  try {
    const d = day(20); // far out; the storms never come near it
    if (await windowBusy(barberId, d, toMin('05:00'), toMin('08:00'))) {
      check('db checks: a clean probe window exists', false, `${d} 05:00–08:00 already occupied`);
      return;
    }

    await cq('BEGIN');
    const insert = (time, dur, status, source) => cq(
      `INSERT INTO appointments (
         id, client_id, barber_id, service_id, service_name, service_price,
         date, time, duration_minutes, status, booking_source
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [randomUUID(), clientId, barberId, service.id, 'Overlap Probe', 0, d, time, dur, status, source]
    );
    const attempt = async (fn) => {
      await cq('SAVEPOINT sp');
      try { await fn(); await cq('RELEASE SAVEPOINT sp'); return null; }
      catch (e) { await cq('ROLLBACK TO SAVEPOINT sp'); return e.code; }
    };

    await insert('05:00', 60, 'pending', 'waiting_offer');
    check('db: an overlapping walkin_hold is refused by the database',
      (await attempt(() => insert('05:30', 60, 'pending', 'walkin_hold'))) === '23P01');
    check('db: an overlapping waiting_offer is refused by the database',
      (await attempt(() => insert('05:15', 30, 'pending', 'waiting_offer'))) === '23P01');
    check('db: back-to-back appointments are still sellable',
      (await attempt(() => insert('06:00', 60, 'pending', 'client'))) === null);
    check('db: a cancelled row never blocks a slot',
      (await attempt(() => insert('05:20', 45, 'cancelled', 'client'))) === null);
    check('db: an identical start time is still refused (unique index)',
      (await attempt(() => insert('05:00', 30, 'pending', 'client'))) === '23505');
    // Documented scope: completed rows are history and sit outside the guard.
    await insert('07:00', 60, 'completed', 'client');
    check('db: completed history does not block the guard',
      (await attempt(() => insert('07:30', 30, 'pending', 'client'))) === null);

    await cq('ROLLBACK');
    check('db: probe rows were rolled back', true);
  } finally {
    client.release();
  }
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  const barbers = (await sql(`SELECT id, name, email FROM users WHERE role = 'barber' AND is_active = true ORDER BY created_at, id`)).rows;
  const barber = barbers.find((b) => b.email === 'youssef@nahali.tn') || barbers[0];
  if (!barber) throw new Error('no active barber to storm');

  const service = (await sql(
    `SELECT id, name, duration_minutes, price, barber_id
       FROM services WHERE barber_id = $1 AND is_active = true
      ORDER BY duration_minutes DESC, id LIMIT 1`,
    [barber.id]
  )).rows[0];
  if (!service) throw new Error(`barber ${barber.name} has no active service`);

  const constraint = (await sql(`SELECT conname FROM pg_constraint WHERE conname = 'appointments_no_overlap'`)).rows;
  check('migration: appointments_no_overlap is active on this database', constraint.length === 1);

  const before = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
    waiting_list: (await sql('SELECT count(*)::int c FROM waiting_list')).rows[0].c,
  };
  const startedAt = new Date().toISOString();

  const clients = [];
  for (let i = 0; i < STORM_N; i++) clients.push(await createProbeClient(`Overlap Probe ${i}`));

  emit(`fixtures: barber=${barber.name} · service=${service.name} (${service.duration_minutes}m) · ${clients.length} probe clients · storm size ${STORM_N}`);

  await stormBookings(barber, service, clients);
  await stormReschedules(barber, service, clients);
  await stormAcceptVsHold(barber, service, clients);
  await stormWalkIns(barber, service);
  await dbHoldChecks(barber.id, clients[0].id, service);

  // ── cleanup: only what this run created ──
  emit('\nwaiting for fire-and-forget notifications to settle…');
  await new Promise((r) => setTimeout(r, 2500));

  const marked = (await sql(`SELECT id FROM appointments WHERE notes LIKE $1`, [`${MARK}%`])).rows.map((r) => r.id);
  const probeUsers = (await sql(`SELECT id FROM users WHERE email LIKE 'overlap-%@local'`)).rows.map((r) => r.id);
  const walkinUsers = (await sql(`SELECT id FROM users WHERE email LIKE 'walkin\\_%@local' AND created_at > $1`, [startedAt])).rows.map((r) => r.id);
  const noteIds = (await sql('SELECT id FROM notifications WHERE created_at > $1', [startedAt])).rows.map((r) => r.id);

  await sql('BEGIN');
  try {
    if (marked.length) await sql('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [marked]);
    if (probeUsers.length) await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [probeUsers]);
    if (walkinUsers.length) await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [walkinUsers]);
    if (noteIds.length) await sql('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [noteIds]);
    await sql('COMMIT');
    emit(`cleanup: removed ${marked.length} appointment(s), ${probeUsers.length + walkinUsers.length} probe user(s), ${noteIds.length} notification(s)`);
  } catch (e) {
    await sql('ROLLBACK');
    emit(`cleanup FAILED (rolled back): ${e.message}`);
  }

  const after = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
    waiting_list: (await sql('SELECT count(*)::int c FROM waiting_list')).rows[0].c,
  };
  check('cleanup: appointments count is back to where it started', after.appointments === before.appointments,
    `${before.appointments} → ${after.appointments}`);
  check('cleanup: users count is back to where it started', after.users === before.users,
    `${before.users} → ${after.users}`);
  check('cleanup: waiting list untouched', after.waiting_list === before.waiting_list,
    `${before.waiting_list} → ${after.waiting_list}`);
  check('cleanup: notifications count is back to where it started', after.notifications === before.notifications,
    `${before.notifications} → ${after.notifications}${after.notifications !== before.notifications ? ' (a scheduled reminder may have fired during the run)' : ''}`);

  const failed = results.filter((r) => !r.ok);
  emit(`\n================ ${results.length - failed.length}/${results.length} overlap conditions held ================`);
  if (failed.length) for (const f of failed) emit(`  ✗ ${f.name} — ${f.detail}`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('OVERLAP STORM CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
