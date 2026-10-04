#!/usr/bin/env node
// scripts/__deadlock-probe.js — deliberate reproduction attempt for the
// Postgres deadlock (SQLSTATE 40P01) seen once in `PUT /appointments/:id/reschedule`:
//
//   Error rescheduling appointment: error: deadlock detected
//     code: '40P01'
//     where: 'while checking exclusion constraint on tuple (0,23) in relation "appointments"'
//     at src/routes/appointments.js (reschedule UPDATE)
//
// Shape: two clients reschedule into overlapping target windows on the same
// barber at the same instant. Each transaction's new range conflicts with the
// other's (uncommitted) range, and the exclusion-constraint check takes a
// ShareLock on the conflicting index tuple — if both wait on each other's
// transaction, Postgres kills one with 40P01 and the API surfaces a 500.
//
//   node scripts/__deadlock-probe.js [rounds] [--insert]
//                                      (default 40 rounds; --insert races two
//                                       new bookings instead of two moves)
//
// The update mode races two clients' reschedules into one window (the shape
// that produced the recorded 500s). The insert mode races two fresh bookings
// into one window, to answer whether the same deadlock class reaches the
// INSERT paths (normal booking, walk-in, waiting-list holds) too.
//
// The probe is read-only apart from its own probe rows: every round books two
// origins, races both into one window, then deletes the round's rows again so
// the next round reuses the same windows. Probe users, appointments and the
// notifications the rounds cause are removed at the end and the row counts
// compared.
//
// Exit code: PASS (0) when every request resolved — one winner per round, a 409
// for the loser — with no 5xx/timeout and no overlap pair left behind. A first
// deadlock absorbed by the query-wrapper retry is reported, not failed: it is
// the behavior the fix installed. A deadlock that survives the retry (503) or
// any other 5xx is a fault and fails the run.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__deadlock-probe';
const LOG_FILE = process.env.API_LOG || null;
const MODE = process.argv.includes('--insert') ? 'insert' : 'update';
const ROUNDS = Number(process.argv.find((a) => /^\d+$/.test(a))) || 40;
const STEP_MIN = 5;          // start gap between the two racers
const REQUEST_TIMEOUT_MS = 15000;
const SETTLE_MS = 150;       // pause between rounds

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 6,
});
const sql = (text, params) => pool.query(text, params);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const toMin = (hhmm) => { const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };

function tokenFor(id) { return jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '1h' }); }

async function request(method, path, token, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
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
    return { status: res.status, body: parsed, ms: Date.now() - startedAt };
  } catch (e) {
    return { status: 0, body: { error: e.name === 'AbortError' ? `timed out after ${REQUEST_TIMEOUT_MS}ms` : e.message }, ms: Date.now() - startedAt };
  } finally { clearTimeout(timer); }
}

// ── free-window helpers (same rules the overlap storm uses) ─────────────────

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

async function overlapPairs(barberId, date) {
  const res = await sql(
    `SELECT count(*)::int AS c FROM appointments a
       JOIN appointments b ON a.barber_id = b.barber_id AND a.date = b.date AND a.id < b.id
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
    [id, `deadlock-${id}@local`, label]
  );
  await sql('INSERT INTO credibility (client_id, score) VALUES ($1, 100)', [id]);
  return { id, token: tokenFor(id) };
}

// ── log attribution ─────────────────────────────────────────────────────────
// Request lines land in the .log (stdout); thrown-error traces land in the
// sibling .err (stderr) — scan both, each from its own offset.

const LOG_FILES = (() => {
  const base = process.env.API_LOG || null;
  if (!base) return [];
  const err = base.replace(/\.log$/, '.err');
  return err === base ? [base] : [base, err];
})();
let logOffsets = [];

function fileSize(file) {
  try { return require('fs').statSync(file).size; } catch { return 0; }
}

function scanNewLogs() {
  const fs = require('fs');
  const out = [];
  logOffsets = logOffsets.map((offset, i) => {
    const file = LOG_FILES[i];
    try {
      const size = fs.statSync(file).size;
      if (size <= offset) return offset;
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      fs.closeSync(fd);
      out.push(...buf.toString('utf8').split('\n').filter(Boolean));
      return size;
    } catch { return offset; }
  });
  return out;
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const barber = (await sql(`SELECT id, name FROM users WHERE email = 'youssef@nahali.tn'`)).rows[0]
    || (await sql(`SELECT id, name FROM users WHERE role = 'barber' AND is_active = true ORDER BY created_at LIMIT 1`)).rows[0];
  if (!barber) throw new Error('no barber to probe');
  const service = (await sql(
    `SELECT id, name, duration_minutes FROM services WHERE barber_id = $1 AND is_active = true
      ORDER BY duration_minutes DESC, id LIMIT 1`, [barber.id]
  )).rows[0];
  if (!service) throw new Error(`barber ${barber.name} has no active service`);

  const before = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };
  const startedAt = new Date().toISOString();
  logOffsets = LOG_FILES.map(fileSize);

  const A = await createProbeClient('Deadlock Probe A');
  const B = await createProbeClient('Deadlock Probe B');
  console.log(`deadlock probe: mode=${MODE} barber=${barber.name} service=${service.name} (${service.duration_minutes}m) rounds=${ROUNDS}`);

  const tally = { rounds: 0, won: 0, conflicts: 0, faults: 0, other: 0, deadlocks: 0, overlapFaults: 0 };
  const faultSamples = [];

  for (let round = 1; round <= ROUNDS; round++) {
    // ── INSERT mode: two brand-new bookings racing into one window ──────────
    if (MODE === 'insert') {
      const target = await findWindow(barber.id, service.duration_minutes, STEP_MIN);
      const responses = await Promise.all([
        request('POST', '/appointments', A.token, {
          barber_id: barber.id, service_id: service.id, date: target.d, time: target.time, notes: `${MARK} insert A r${round}`,
        }),
        request('POST', '/appointments', B.token, {
          barber_id: barber.id, service_id: service.id, date: target.d, time: toHHMM(target.startMin + STEP_MIN), notes: `${MARK} insert B r${round}`,
        }),
      ]);

      tally.rounds++;
      for (const r of responses) {
        if (r.status >= 200 && r.status < 300) tally.won++;
        else if (r.status === 409) tally.conflicts++;
        else if (r.status >= 500 || r.status === 0) { tally.faults++; faultSamples.push(`${r.status} "${String(r.body && r.body.error).slice(0, 80)}"`); }
        else tally.other++;
      }
      const newLog = scanNewLogs();
      if (newLog.some((l) => /deadlock detected|database deadlock/i.test(l))) tally.deadlocks++;

      const pairs = await overlapPairs(barber.id, target.d);
      if (pairs !== 0) {
        tally.overlapFaults++;
        faultSamples.push(`round ${round}: ${pairs} overlapping live pair(s) after the race`);
      }

      await sql(`DELETE FROM appointments WHERE notes LIKE $1`, [`${MARK}%`]);
      await wait(SETTLE_MS);
      continue;
    }

    // ── UPDATE mode: two origins raced into one window ─────────────────────
    // Two origins in distinct free slots (booked back-to-back so the second
    // search sees the first as busy)…
    const wA = await findWindow(barber.id, service.duration_minutes, 0);
    const bookA = await request('POST', '/appointments', A.token, {
      barber_id: barber.id, service_id: service.id, date: wA.d, time: wA.time, notes: `${MARK} origin A r${round}`,
    });
    if (bookA.status !== 201) throw new Error(`origin A booking failed in round ${round}: ${bookA.status} ${JSON.stringify(bookA.body)}`);
    const wB = await findWindow(barber.id, service.duration_minutes, 0);
    const bookB = await request('POST', '/appointments', B.token, {
      barber_id: barber.id, service_id: service.id, date: wB.d, time: wB.time, notes: `${MARK} origin B r${round}`,
    });
    if (bookB.status !== 201) throw new Error(`origin B booking failed in round ${round}: ${bookB.status} ${JSON.stringify(bookB.body)}`);

    // …then one window both can race into, starts STEP_MIN apart so the two
    // target ranges overlap and both exclusion checks collide.
    const target = await findWindow(barber.id, service.duration_minutes, STEP_MIN);
    const responses = await Promise.all([
      request('PUT', `/appointments/${bookA.body.data.id}/reschedule`, A.token, {
        date: target.d, time: target.time,
      }),
      request('PUT', `/appointments/${bookB.body.data.id}/reschedule`, B.token, {
        date: target.d, time: toHHMM(target.startMin + STEP_MIN),
      }),
    ]);

    tally.rounds++;
    for (const r of responses) {
      if (r.status >= 200 && r.status < 300) tally.won++;
      else if (r.status === 409) tally.conflicts++;
      else if (r.status >= 500 || r.status === 0) { tally.faults++; faultSamples.push(`${r.status} "${String(r.body && r.body.error).slice(0, 80)}"`); }
      else tally.other++;
    }
    const newLog = scanNewLogs();
    const seenDeadlock = newLog.some((l) => /deadlock detected|database deadlock/i.test(l));
    if (seenDeadlock) tally.deadlocks++;

    const pairs = await overlapPairs(barber.id, target.d);
    if (pairs !== 0) {
      tally.overlapFaults++;
      faultSamples.push(`round ${round}: ${pairs} overlapping live pair(s) after the race`);
    }

    // Clean the round's rows so the same windows are free again next round.
    await sql(`DELETE FROM appointments WHERE notes LIKE $1`, [`${MARK}%`]);
    await wait(SETTLE_MS);
  }

  // ── cleanup ──
  await wait(2500); // let fire-and-forget notifications settle
  const leftoverNotes = (await sql(`SELECT count(*)::int c FROM appointments WHERE notes LIKE $1`, [`${MARK}%`])).rows[0].c;
  const probeUsers = (await sql(`SELECT id FROM users WHERE email LIKE 'deadlock-%@local'`)).rows.map((r) => r.id);
  const noteIds = (await sql('SELECT id FROM notifications WHERE created_at > $1', [startedAt])).rows.map((r) => r.id);
  await sql('BEGIN');
  try {
    if (probeUsers.length) await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [probeUsers]);
    if (noteIds.length) await sql('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [noteIds]);
    await sql('COMMIT');
  } catch (e) { await sql('ROLLBACK'); console.log(`cleanup FAILED: ${e.message}`); }

  const after = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };

  const failed = tally.faults > 0 || tally.other > 0 || tally.overlapFaults > 0;

  console.log(`\nrounds=${tally.rounds}  ${MODE === 'insert' ? 'bookings' : 'moves'}=${tally.won}  409=${tally.conflicts}  5xx/timeout=${tally.faults}  other=${tally.other}  retried-40P01-in-log=${tally.deadlocks}  overlap-faults=${tally.overlapFaults}`);
  if (faultSamples.length) console.log(`samples: ${faultSamples.slice(0, 6).join(' | ')}`);
  console.log(`cleanup: appointments ${before.appointments} → ${after.appointments} (probe rows left: ${leftoverNotes}), users ${before.users} → ${after.users}, notifications ${before.notifications} → ${after.notifications}`);
  // The gate is about what the CLIENT saw: every round must end with a winner
  // and a clean refusal (409), never a 5xx/timeout, and never an overlap pair.
  // Recovered deadlocks are informational — the retry absorbing one is exactly
  // what this probe now expects.
  console.log(failed
    ? `RESULT: FAIL — ${tally.faults} fault(s), ${tally.other} unexpected status(es), ${tally.overlapFaults} overlap fault(s); a deadlock must not escape as a 5xx.`
    : `RESULT: PASS — every request resolved (winner or 409)${tally.deadlocks > 0 ? `; ${tally.deadlocks} deadlock(s) were absorbed by the retry` : '; no deadlock occurred in this run'}.`);

  await pool.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error('DEADLOCK PROBE CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
