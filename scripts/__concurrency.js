#!/usr/bin/env node
// scripts/__concurrency.js — prove the slot guard under REAL concurrency.
//
//   node scripts/__concurrency.js            # 25 simultaneous bookings of one slot
//   node scripts/__concurrency.js 60         # 60 simultaneously
//
// Every other suite in this repo is sequential, so it only ever proves the slot
// guard when requests arrive one at a time — which is the easy case. The hard
// case is two clients tapping the same slot inside the same few milliseconds:
// both read "free", both INSERT, and only the partial unique index
// `idx_appointments_slot_unique` stands between the shop and a double booking.
//
// What this asserts, per storm:
//   • exactly ONE request wins;
//   • every loser is refused 409 (a slot conflict), never a 500 — a raw 23505
//     leaking through would mean clients see "Internal server error" for a
//     perfectly ordinary race, and would also mean the guard is only cosmetic;
//   • the database holds exactly one live row for the slot;
//   • the row in the database IS the one the winner was told about;
//   • nothing else moved: no hold, no waiting-list entry, no phantom row.
//
// It cleans up after itself (everything it created, identified by id, deleted in
// one transaction) and re-checks that every count is back where it started.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const STORM = Math.max(2, parseInt(process.argv[2] || '25', 10) || 25);
const MARK = '__concurrency-storm';

// Notifications the scheduler can create on its own clock while a storm is
// running (reminders, check-in prompts, sweep notices). Those are the app
// working, not the storm leaving something behind — so the count comparison
// excludes them and only watches everything else.
const NOT_SCHEDULER_NOTIFICATION =
  `type NOT LIKE 'reminder.%' AND type NOT LIKE 'checkin.%' `+
  `AND type != 'noshow.sweep.client' AND type NOT LIKE 'waitinglist.expired.%' `+
  `AND type NOT LIKE 'appointment.reschedule.expired.%'`;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  // The storm is driven over HTTP; this pool only reads fixtures and verifies
  // the outcome, so it must NOT scale with the storm size — a harness that opens
  // one connection per simulated user would exhaust the pooler and blame the app
  // for the harness's own limit.
  max: 10,
});
const sql = (t, p) => pool.query(t, p);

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

const addMinutes = (hhmm, minutes) => {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  const t = new Date(2000, 0, 1, h, m + minutes);
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};

async function book(token, body) {
  const startedAt = Date.now();
  try {
    const res = await fetch(`${BASE}/appointments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed, ms: Date.now() - startedAt };
  } catch (e) {
    return { status: 0, body: { error: e.message }, ms: Date.now() - startedAt };
  }
}

/**
 * A slot nobody is using: a working day, inside the shift, clear of the break,
 * with no live appointment and no live proposal on it. Read from the database so
 * the storm is never "won" by a fixture that was already taken.
 */
async function freeSlot(barberId, durationMin, skip = []) {
  const rota = (await sql('SELECT day_of_week, is_working, start_time, end_time FROM barber_availability WHERE barber_id=$1', [barberId])).rows;
  for (let offset = 2; offset <= 12; offset++) {
    const d = day(offset);
    const dow = new Date(d + 'T12:00:00').getDay();
    const shift = rota.find((r) => r.day_of_week === dow);
    if (!shift || !shift.is_working || !shift.start_time) continue;
    const start = addMinutes(shift.start_time, 30);
    for (let step = 0; step < 6; step++) {
      const time = addMinutes(start, step * 30);
      if (skip.some((s) => s.d === d && s.time === time)) continue;
      const busy = (await sql(
        `SELECT count(*)::int c FROM appointments
          WHERE barber_id=$1 AND status <> 'cancelled'
            AND (date = $2 OR (proposed_date = $2 AND proposed_time IS NOT NULL))
            AND (time = $3::time OR proposed_time = $3::time)`,
        [barberId, d, time]
      )).rows[0].c;
      if (busy === 0) return { d, time };
    }
  }
  throw new Error(`no free slot found for barber ${barberId}`);
}

/** One storm: N requests on one slot, all in flight together. */
async function storm(name, slot, tokens, service, barberId, clientIdFor) {
  const t0 = Date.now();
  const calls = tokens.map((token, i) =>
    book(token, {
      barber_id: barberId,
      service_id: service.id,
      date: slot.d,
      time: slot.time,
      notes: `${MARK} ${name} #${i}`,
    })
  );
  const responses = await Promise.all(calls);
  const wallMs = Date.now() - t0;

  const ok = responses.filter((r) => r.status >= 200 && r.status < 300);
  const conflicts = responses.filter((r) => r.status === 409);
  const serverFaults = responses.filter((r) => r.status >= 500 || r.status === 0);
  const others = responses.filter((r) => r.status !== 409 && !(r.status >= 200 && r.status < 300));

  emit(`   ${name}: ${tokens.length} simultaneous requests in ${wallMs}ms — ` +
    `${ok.length} won · ${conflicts.length} × 409 · ${others.length} other · ${serverFaults.length} fault(s)`);
  if (others.length) {
    const sample = others.slice(0, 3).map((r) => `${r.status} "${String(r.body && r.body.error).slice(0, 50)}"`);
    emit(`      ↳ unexpected: ${sample.join(' | ')}`);
  }

  check(`${name}: exactly one booking won (of ${tokens.length})`, ok.length === 1, `${ok.length} won`);
  check(`${name}: every loser was told 409 (slot taken), not 500`, others.length === 0 && serverFaults.length === 0,
    `${others.length} other, ${serverFaults.length} fault(s)`);

  const live = (await sql(
    `SELECT id, client_id, status FROM appointments
      WHERE barber_id=$1 AND date=$2 AND time=$3::time AND status <> 'cancelled'`,
    [barberId, slot.d, slot.time]
  )).rows;
  check(`${name}: exactly one live row exists for the slot`, live.length === 1, `${live.length} row(s)`);

  const winnerId = ok[0] && ok[0].body && ok[0].body.data && ok[0].body.data.id;
  check(`${name}: the row in the database is the one the winner was shown`,
    Boolean(winnerId) && live.length === 1 && live[0].id === winnerId,
    `winner=${winnerId ? winnerId.slice(0, 8) : 'none'} db=${live.length === 1 ? live[0].id.slice(0, 8) : 'n/a'}`);

  // Only the winner's OWN client may hold the row — a cross-client mix-up here
  // would mean the guard let a request write under someone else's identity.
  const expectedClient = clientIdFor(ok.length === 1 ? ok[0] : null);
  check(`${name}: the winning row belongs to the client that actually succeeded`,
    live.length === 1 && (!expectedClient || live[0].client_id === expectedClient),
    expectedClient ? `expected ${String(expectedClient).slice(0, 8)}, got ${live.length === 1 ? String(live[0].client_id).slice(0, 8) : 'n/a'}` : 'no winner to check');

  const latencies = responses.map((r) => r.ms).sort((a, b) => a - b);
  emit(`      latency p50 ${latencies[Math.floor(latencies.length / 2)]}ms · p95 ${latencies[Math.floor(latencies.length * 0.95)]}ms · max ${latencies[latencies.length - 1]}ms`);

  return live;
}

async function main() {
  const barbers = (await sql(`SELECT id, name, email FROM users WHERE role='barber' AND is_active=true ORDER BY created_at, id`)).rows;
  const barber = barbers.find((b) => b.email === 'youssef@nahali.tn') || barbers[0];
  const service = (await sql(
    `SELECT id, name, duration_minutes FROM services WHERE barber_id=$1 AND is_active=true ORDER BY duration_minutes, id LIMIT 1`,
    [barber.id]
  )).rows[0];
  const minCredibility = Number(
    (await sql(`SELECT credibility_rules FROM shop_settings WHERE id = 1`)).rows[0]?.credibility_rules?.min_credibility ?? 0
  );
  const clients = (await sql(
    `SELECT u.id, u.email, u.name, COALESCE(c.score, 100) AS score
       FROM users u LEFT JOIN credibility c ON c.client_id = u.id
      WHERE u.role = 'client' AND COALESCE(c.score, 100) >= $1
      ORDER BY c.score DESC NULLS LAST, u.email`,
    [minCredibility]
  )).rows;
  if (!clients.length) throw new Error('no client is above min_credibility — cannot storm the booking route');

  const tokenFor = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  emit(`fixtures: barber=${barber.name} service=${service.name}(${service.duration_minutes}m) · ` +
    `${clients.length} client(s) in good standing (min ${minCredibility}) · storm size ${STORM}`);

  const before = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    notifications: (await sql(`SELECT count(*)::int c FROM notifications WHERE ${NOT_SCHEDULER_NOTIFICATION}`)).rows[0].c,
    waiting_list: (await sql('SELECT count(*)::int c FROM waiting_list')).rows[0].c,
    notificationIds: new Set((await sql('SELECT id FROM notifications')).rows.map((r) => r.id)),
  };

  const slotA = await freeSlot(barber.id, service.duration_minutes);
  emit(`\n=== STORM A: one client, ${STORM} taps on the same slot (${slotA.d} ${slotA.time}) ===`);
  const oneClient = tokenFor(clients[0]);
  const liveA = await storm('one client', slotA, Array.from({ length: STORM }, () => oneClient), service, barber.id,
    () => clients[0].id);

  // Round B is the shape that actually hurts a shop: DIFFERENT clients, one slot.
  let slotB = null;
  let liveB = [];
  if (clients.length >= 3) {
    slotB = await freeSlot(barber.id, service.duration_minutes, [slotA]);
    const tokens = clients.slice(0, Math.min(STORM, clients.length)).map(tokenFor);
    emit(`\n=== STORM B: ${tokens.length} different clients, same slot (${slotB.d} ${slotB.time}) ===`);
    liveB = await storm('many clients', slotB, tokens, service, barber.id,
      (winner) => (winner && winner.body && winner.body.data ? winner.body.data.client_id : null));
  } else {
    emit(`\n=== STORM B skipped: only ${clients.length} client(s) in good standing, need 3 ===`);
    check('many-clients storm ran', false, 'not enough clients above min_credibility');
  }

  // ── nothing else moved ──
  const holdsAtSlots = (await sql(
    `SELECT count(*)::int c FROM appointments
      WHERE booking_source IN ('walkin_hold', 'waiting_offer')
        AND date IN ($1::date, $2::date) AND time IN ($3::time, $4::time)`,
    [slotA.d, slotB ? slotB.d : slotA.d, slotA.time, slotB ? slotB.time : slotA.time]
  )).rows[0].c;
  check('the storm left no hold behind (no walk-in/offer rows on the stormed slots)', holdsAtSlots === 0, `${holdsAtSlots} row(s)`);

  const wlAfter = (await sql('SELECT count(*)::int c FROM waiting_list')).rows[0].c;
  check('the storm did not touch the waiting list', wlAfter === before.waiting_list, `${before.waiting_list} → ${wlAfter}`);

  const marked = (await sql(`SELECT id, notes, status FROM appointments WHERE notes LIKE $1`, [`${MARK}%`])).rows;
  const expectedRows = (liveA.length ? 1 : 0) + (liveB.length ? 1 : 0);
  check(`the storm created exactly ${expectedRows} row(s) — one per storm, no strays`,
    marked.length === expectedRows, `${marked.length} marked row(s)`);

  // ── cleanup: only what this run created, in one transaction ──
  const created = marked.map((r) => r.id);
  const noteIds = (await sql('SELECT id, type FROM notifications WHERE created_at > now() - interval \'10 minutes\'')).rows
    .filter((r) => !before.notificationIds.has(r.id) && /^appointment\.booking\./.test(r.type))
    .map((r) => r.id);

  await sql('BEGIN');
  try {
    if (created.length) await sql(`DELETE FROM appointments WHERE id = ANY($1::uuid[])`, [created]);
    if (noteIds.length) await sql(`DELETE FROM notifications WHERE id = ANY($1::uuid[])`, [noteIds]);
    await sql('COMMIT');
    emit(`\ncleanup: removed ${created.length} appointment(s) and ${noteIds.length} notification(s) created by this run`);
  } catch (e) {
    await sql('ROLLBACK');
    emit(`\ncleanup FAILED (rolled back): ${e.message}`);
  }

  const after = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    notifications: (await sql(`SELECT count(*)::int c FROM notifications WHERE ${NOT_SCHEDULER_NOTIFICATION}`)).rows[0].c,
    waiting_list: (await sql('SELECT count(*)::int c FROM waiting_list')).rows[0].c,
  };
  check('appointments count is back to where it started', after.appointments === before.appointments,
    `${before.appointments} → ${after.appointments}`);
  check('notifications count is back to where it started (scheduler notices excluded)', after.notifications === before.notifications,
    `${before.notifications} → ${after.notifications}`);

  const failed = results.filter((r) => !r.ok);
  emit(`\n================ ${results.length - failed.length}/${results.length} concurrency conditions held (storm of ${STORM}) ================`);
  if (failed.length) for (const f of failed) emit(`  ✗ ${f.name} — ${f.detail}`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('CONCURRENCY STORM CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
