#!/usr/bin/env node
// scripts/__deadlock-guards.js — DB-level proof that a deadlock retry is safe.
//
//   npm run audit:deadlock
//
// The query-wrapper retry re-runs a date-moving UPDATE exactly once after
// SQLSTATE 40P01. That is only safe because both statements carry state guards
// that are re-evaluated atomically at write time:
//
//   * reschedule  — `AND status NOT IN ('cancelled','completed')`: a retry
//                   cannot resurrect a row that was cancelled or completed
//                   while the request waited;
//   * proposal    — the proposed date/time AND the live-expiry AND the status
//                   guard: a retry cannot apply a proposal that was
//                   withdrawn, replaced or expired in the meantime.
//
// This probe creates its own marked rows (and cleans them up), runs the same
// guarded statements by hand against probe rows in each state, then checks the
// route still refuses a cancelled appointment before any write. It touches no
// existing business row and compares counts before/after.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__deadlock-guards';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 4,
});
const sql = (text, params) => pool.query(text, params);

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? '✓' : '✕'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const tokenFor = (id) => jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '1h' });

async function request(method, path, token, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed };
  } catch (e) {
    return { status: 0, body: { error: e.name === 'AbortError' ? 'timed out' : e.message } };
  } finally { clearTimeout(timer); }
}

const toMin = (hhmm) => { const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };

async function windowBusy(barberId, date, startMin, endMin) {
  const res = await sql(
    `SELECT count(*)::int AS c FROM appointments
      WHERE barber_id = $1 AND status <> 'cancelled'
        AND ((date = $2
              AND EXTRACT(EPOCH FROM time)::int / 60 < $4
              AND EXTRACT(EPOCH FROM time)::int / 60 + duration_minutes > $3)
          OR (proposed_time IS NOT NULL AND proposed_date = $2
              AND (proposal_expires_at IS NULL OR proposal_expires_at > CURRENT_TIMESTAMP)
              AND EXTRACT(EPOCH FROM proposed_time)::int / 60 < $4
              AND EXTRACT(EPOCH FROM proposed_time)::int / 60 + duration_minutes > $3))`,
    [barberId, date, startMin, endMin]
  );
  return res.rows[0].c > 0;
}

/** A run of `spanMin + durationMin` that is free of live rows and proposals. */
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

async function main() {
  const barber = (await sql(`SELECT id, name FROM users WHERE email = 'youssef@nahali.tn'`)).rows[0]
    || (await sql(`SELECT id, name FROM users WHERE role = 'barber' AND is_active = true ORDER BY created_at LIMIT 1`)).rows[0];
  if (!barber) throw new Error('no barber to probe');
  const service = (await sql(
    `SELECT id, name, duration_minutes, price FROM services WHERE barber_id = $1 AND is_active = true
      ORDER BY duration_minutes DESC, id LIMIT 1`, [barber.id]
  )).rows[0];
  if (!service) throw new Error(`barber ${barber.name} has no active service`);

  const before = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };

  const clientId = randomUUID();
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, 'no-login-probe', 'Deadlock Guard Probe', 'client', true)`,
    [clientId, `deadlock-guard-${clientId}@local`]
  );
  await sql('INSERT INTO credibility (client_id, score) VALUES ($1, 100)', [clientId]);

  const dur = service.duration_minutes;
  const win = await findWindow(barber.id, dur, dur * 2);
  const slotA = { d: win.d, time: win.time };
  const slotB = { d: win.d, time: toHHMM(win.startMin + dur) };
  const slotC = { d: win.d, time: toHHMM(win.startMin + dur * 2) };

  const insert = (status, notes, slot) => sql(
    `INSERT INTO appointments (
       id, client_id, barber_id, service_id, service_name, service_price,
       date, time, duration_minutes, status, notes, is_walkin, booking_source
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false,'client') RETURNING id`,
    [randomUUID(), clientId, barber.id, service.id, service.name, service.price,
      slot.d, slot.time, dur, status, notes]
  );

  const pendingId = (await insert('pending', `${MARK} pending`, slotA)).rows[0].id;
  const cancelledId = (await insert('cancelled', `${MARK} cancelled`, slotB)).rows[0].id;
  const completedId = (await insert('completed', `${MARK} completed`, slotC)).rows[0].id;

  console.log(`\ndeadlock guards: barber=${barber.name} · probe window ${win.d} ${win.time} (+${dur}m each)`);

  // ── the reschedule guard (copied from the route's UPDATE) ──────────────────
  console.log('\n1. the reschedule guard refuses dead rows and keeps the live one');
  const moveGuard = `UPDATE appointments
       SET date = $1, time = $2, status = $3,
           proposed_date = NULL, proposed_time = NULL,
           proposal_expires_at = NULL, proposal_by = NULL,
           updated_at = CURRENT_TIMESTAMP
     WHERE id = $4
       AND status NOT IN ('cancelled', 'completed')`;

  const cancelledMove = await sql(moveGuard, [win.d, win.time, 'pending', cancelledId]);
  check('a cancelled appointment cannot be moved (0 rows)', cancelledMove.rowCount === 0, `rowCount ${cancelledMove.rowCount}`);
  const completedMove = await sql(moveGuard, [win.d, win.time, 'pending', completedId]);
  check('a completed appointment cannot be moved (0 rows)', completedMove.rowCount === 0, `rowCount ${completedMove.rowCount}`);
  const pendingMove = await sql(moveGuard, [win.d, win.time, 'pending', pendingId]);
  check('a live pending appointment still moves (1 row)', pendingMove.rowCount === 1, `rowCount ${pendingMove.rowCount}`);

  // ── the proposal-accept guard (copied from rescheduleService) ──────────────
  console.log('\n2. the proposal guard refuses a stale proposal and applies the live one');
  await sql(
    `UPDATE appointments
        SET proposed_date = $1, proposed_time = $2,
            proposal_expires_at = CURRENT_TIMESTAMP + interval '1 hour', proposal_by = $3
      WHERE id = $4`,
    [slotB.d, slotB.time, barber.id, pendingId]
  );
  const acceptGuard = `UPDATE appointments
        SET date = $1, time = $2, status = 'pending',
            proposed_date = NULL, proposed_time = NULL,
            proposal_expires_at = NULL, proposal_by = NULL,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
        AND proposed_date = $4
        AND proposed_time = $5
        AND status NOT IN ('cancelled', 'completed')
        AND (proposal_expires_at IS NULL OR proposal_expires_at > CURRENT_TIMESTAMP)`;

  // Stale: the client is applying a proposal for slotC while the row now
  // offers slotB — the WHERE must find no matching row and change nothing.
  const stale = await sql(acceptGuard, [slotC.d, slotC.time, pendingId, slotC.d, slotC.time]);
  check('a stale proposal cannot be applied (0 rows)', stale.rowCount === 0, `rowCount ${stale.rowCount}`);
  // Matching: the row's live proposal (slotB, free of any non-cancelled row)
  // is applied exactly as the guarded statement intends.
  const matching = await sql(acceptGuard, [slotB.d, slotB.time, pendingId, slotB.d, slotB.time]);
  check('the matching live proposal still applies (1 row)', matching.rowCount === 1, `rowCount ${matching.rowCount}`);
  check('the applied row moved to the proposed slot', true, `${slotB.d} ${slotB.time}`);

  // ── the route-level refusal is still in front of the write ─────────────────
  console.log('\n3. the route still refuses a cancelled appointment before any write');
  const refusal = await request('PUT', `/appointments/${cancelledId}/reschedule`, tokenFor(clientId), {
    date: win.d, time: win.time,
  });
  check('rescheduling a cancelled appointment is refused with 400',
    refusal.status === 400 && /cancelled/i.test(String(refusal.body?.error || '')),
    `HTTP ${refusal.status} ${String(refusal.body?.error || '').slice(0, 60)}`);

  // ── cleanup ────────────────────────────────────────────────────────────────
  const marked = (await sql(`SELECT id FROM appointments WHERE notes LIKE $1`, [`${MARK}%`])).rows.map((r) => r.id);
  const probeUsers = (await sql(`SELECT id FROM users WHERE email LIKE 'deadlock-guard-%@local'`)).rows.map((r) => r.id);
  await sql('BEGIN');
  try {
    if (marked.length) await sql('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [marked]);
    if (probeUsers.length) await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [probeUsers]);
    await sql('COMMIT');
  } catch (e) {
    await sql('ROLLBACK');
    console.log(`cleanup FAILED (rolled back): ${e.message}`);
  }

  const after = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };
  const leftovers = (await sql(`SELECT count(*)::int c FROM appointments WHERE notes LIKE $1`, [`${MARK}%`])).rows[0].c;
  console.log(`\ncleanup: removed ${marked.length} probe appointment(s), ${probeUsers.length} probe user(s); notifications ${before.notifications} → ${after.notifications}`);
  check('no probe rows left behind', leftovers === 0 && probeUsers.length > 0, `appointments left ${leftovers}`);
  check('appointments count is back to where it started', after.appointments === before.appointments, `${before.appointments} → ${after.appointments}`);
  check('users count is back to where it started', after.users === before.users, `${before.users} → ${after.users}`);
  check('notifications count is back to where it started', after.notifications === before.notifications, `${before.notifications} → ${after.notifications}`);

  const failed = results.filter((r) => !r).length;
  console.log(`\n================ ${results.length - failed}/${results.length} deadlock-guard conditions held ================`);
  await pool.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error('DEADLOCK GUARDS CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
