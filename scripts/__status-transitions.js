#!/usr/bin/env node
// scripts/__status-transitions.js — the appointment status state machine.
//
//   node scripts/__status-transitions.js      (or: npm run audit:status)
//
// Runs against the live API with two throwaway accounts and a handful of
// throwaway appointments. Everything is deleted at the end and the table
// counts are asserted back to their baseline.
//
// Phase 5 Batch A contract:
//   · cancelled → completed / pending / confirmed   → 400, no rewards, no penalties
//   · completed → completed / cancelled / pending / confirmed → 400
//   · legitimate pending → completed and confirmed → completed → reward ONCE
//   · a repeated completion → 400 and no second reward / notification
//   · completion rewards only on the genuine transition
//   · cancellation penalties / refill / notifications only on a genuine transition
//   · pending → confirmed / cancelled, confirmed → cancelled still work, and
//     repeating a no-op status changes nothing (no duplicate notification)
//   · credibility/loyalty snapshots before and after every step

require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__status-transitions probe';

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

// Probe accounts are deleted by the run itself; these make sure a crash halfway
// through cannot leave them (and their cascaded rows) behind.
let probeIds = null;
let probeRemoved = false;
async function removeProbes() {
  if (!probeIds || probeRemoved) return;
  probeRemoved = true;
  await sql('DELETE FROM users WHERE id IN ($1, $2)', [probeIds.clientId, probeIds.barberId]);
}

async function main() {
  const shop = (await sql('SELECT credibility_rules FROM shop_settings WHERE id = 1')).rows[0] || {};
  const rules = shop.credibility_rules || {};
  const showUpBonus = Number(rules.show_up_bonus ?? 5);

  const count = async (table) => (await sql(`SELECT count(*)::int c FROM ${table}`)).rows[0].c;
  const before = {
    users: await count('users'),
    appointments: await count('appointments'),
    credibility: await count('credibility'),
    loyalty: await count('loyalty'),
    notifications: await count('notifications'),
    waiting_list: await count('waiting_list'),
    client_errors: await count('client_errors'),
  };
  console.log('baseline:', JSON.stringify(before));

  const clientId = uuidv4();
  const barberId = uuidv4();
  const stamp = Date.now();
  const clientEmail = `status-transitions-client-${stamp}@probe.test`;
  const barberEmail = `status-transitions-barber-${stamp}@probe.test`;
  const hash = await bcrypt.hash('ProbePass123', 10);
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, $3, 'Status Probe Client', 'client', true),
            ($4, $5, $3, 'Status Probe Barber', 'barber', true)`,
    [clientId, clientEmail, hash, barberId, barberEmail]
  );
  probeIds = { clientId, barberId };
  const barberToken = jwt.sign(
    { id: barberId, email: barberEmail, role: 'barber' },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const service = (await sql(
    `SELECT id, name FROM services WHERE is_active = true ORDER BY duration_minutes LIMIT 1`
  )).rows[0];
  const day = async (offset) =>
    (await sql(`SELECT to_char((now() AT TIME ZONE 'Africa/Tunis')::date + $1::int, 'YYYY-MM-DD') d`, [offset])).rows[0].d;
  const yesterday = await day(-1);
  const tomorrow = await day(1);

  const call = async (method, path, body) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${barberToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let parsed = null;
    try { parsed = await res.json(); } catch { /* empty body */ }
    return { status: res.status, body: parsed };
  };

  const makeAppt = async (status, date, time) => {
    const id = uuidv4();
    await sql(
      `INSERT INTO appointments (id, client_id, barber_id, service_id, service_name, service_price,
                                 date, time, duration_minutes, status, notes)
       VALUES ($1, $2, $3, $4, $5, 0, $6, $7::time, 30, $8, $9)`,
      [id, clientId, barberId, service.id, service.name, date, time, status, MARK]
    );
    return id;
  };

  const rewards = async () => {
    const row = (await sql(
      `SELECT (SELECT score FROM credibility WHERE client_id = $1) score,
              (SELECT total_completed FROM credibility WHERE client_id = $1) completed,
              (SELECT total_no_shows FROM credibility WHERE client_id = $1) no_shows,
              (SELECT points FROM loyalty WHERE client_id = $1) points`,
      [clientId]
    )).rows[0];
    return row;
  };
  const notifications = async () =>
    (await sql(
      `SELECT count(*)::int c FROM notifications WHERE user_id IN ($1, $2)`,
      [clientId, barberId]
    )).rows[0].c;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const setStatus = (id, status) => call('PUT', `/appointments/${id}/status`, { status });

  // ═══ 1. Cancelled is terminal ═════════════════════════════════════════════
  console.log('\n1. cancelled → completed / pending / confirmed are refused');
  const cancelled = await makeAppt('cancelled', yesterday, '09:00');
  const rewards0 = await rewards();
  const notif0 = await notifications();
  for (const next of ['completed', 'pending', 'confirmed']) {
    const r = await setStatus(cancelled, next);
    ok(`cancelled → ${next} is rejected`, r.status === 400, `HTTP ${r.status} ${r.body?.error || ''}`);
  }
  await wait(1500);
  const rewards1 = await rewards();
  ok('the refused transitions awarded nothing', same(rewards0, rewards1), JSON.stringify(rewards1));
  ok('the refused transitions changed no status', (await sql('SELECT status FROM appointments WHERE id = $1', [cancelled])).rows[0].status === 'cancelled');
  ok('the refused transitions sent no notification', (await notifications()) === notif0);

  // A second cancel is a no-op (the UI may double-tap; nothing may run twice).
  const recancel = await setStatus(cancelled, 'cancelled');
  await wait(1200);
  ok('re-cancelling a cancelled row stays a harmless no-op',
    recancel.status === 200 && same(rewards1, await rewards()) && (await notifications()) === notif0,
    `HTTP ${recancel.status}`);

  // ═══ 2. Genuine completion, exactly once ══════════════════════════════════
  console.log('\n2. confirmed → completed awards rewards exactly once');
  const done = await makeAppt('confirmed', yesterday, '10:00');
  const notifBeforeDone = await notifications();
  const rDone = await setStatus(done, 'completed');
  await wait(2500);
  const rewards2 = await rewards();
  ok('confirmed → completed succeeds', rDone.status === 200, `HTTP ${rDone.status} ${rDone.body?.error || ''}`);
  ok('completion awards exactly one credibility point (total_completed = 1)', rewards2.completed === 1, JSON.stringify(rewards2));
  ok('completion awards the configured credibility bonus',
    rewards2.score === 50 + showUpBonus, `score=${rewards2.score}, expected ${50 + showUpBonus}`);
  ok('completion awards loyalty points once', rewards2.points === 10, `points=${rewards2.points}`);
  ok('completion notifies the client and the barber', (await notifications()) === notifBeforeDone + 2,
    `${notifBeforeDone} → ${await notifications()}`);

  console.log('\n3. completed is terminal — and a repeated completion cannot re-award');
  for (const next of ['completed', 'cancelled', 'pending', 'confirmed']) {
    const r = await setStatus(done, next);
    ok(`completed → ${next} is rejected`, r.status === 400, `HTTP ${r.status} ${r.body?.error || ''}`);
  }
  await wait(1500);
  const rewards3 = await rewards();
  ok('the rejected attempts awarded nothing more', same(rewards2, rewards3), JSON.stringify(rewards3));
  ok('the rejected attempts sent no notification', (await notifications()) === notifBeforeDone + 2);
  ok('the row is still completed', (await sql('SELECT status FROM appointments WHERE id = $1', [done])).rows[0].status === 'completed');

  // ═══ 4. Valid workflows still work ════════════════════════════════════════
  console.log('\n4. valid transitions still work, and only a genuine one has side effects');
  const pendConfirm = await makeAppt('pending', tomorrow, '11:00');
  const notifBeforeConfirm = await notifications();
  const rConfirm = await setStatus(pendConfirm, 'confirmed');
  await wait(2500);
  const notifAfterConfirm = await notifications();
  ok('pending → confirmed succeeds', rConfirm.status === 200, `HTTP ${rConfirm.status} ${rConfirm.body?.error || ''}`);
  ok('confirming notifies the client and the barber', notifAfterConfirm === notifBeforeConfirm + 2,
    `${notifBeforeConfirm} → ${notifAfterConfirm}`);

  const rConfirmAgain = await setStatus(pendConfirm, 'confirmed');
  await wait(1500);
  ok('asking a confirmed row for "confirmed" is a no-op', rConfirmAgain.status === 200, `HTTP ${rConfirmAgain.status}`);
  ok('the no-op re-confirm sends no duplicate notification', (await notifications()) === notifAfterConfirm,
    `${notifAfterConfirm} → ${await notifications()}`);

  const pendCancel = await makeAppt('pending', tomorrow, '11:30');
  const rPendCancel = await setStatus(pendCancel, 'cancelled');
  ok('pending → cancelled succeeds', rPendCancel.status === 200, `HTTP ${rPendCancel.status} ${rPendCancel.body?.error || ''}`);

  const confCancel = await makeAppt('confirmed', tomorrow, '12:00');
  const rConfCancel = await setStatus(confCancel, 'cancelled');
  ok('confirmed → cancelled succeeds', rConfCancel.status === 200, `HTTP ${rConfCancel.status} ${rConfCancel.body?.error || ''}`);

  const pendDone = await makeAppt('pending', yesterday, '11:00');
  const rPendDone = await setStatus(pendDone, 'completed');
  await wait(1500);
  const rewards4 = await rewards();
  ok('pending → completed still works', rPendDone.status === 200, `HTTP ${rPendDone.status} ${rPendDone.body?.error || ''}`);
  ok('the second genuine completion counts once more (total_completed = 2)', rewards4.completed === 2, JSON.stringify(rewards4));
  ok('the second genuine completion adds another loyalty award', rewards4.points === 20, `points=${rewards4.points}`);
  ok('valid cancellations did not penalise the client (no-show stays 0)', rewards4.no_shows === 0, JSON.stringify(rewards4));

  // ═══ 4b. A genuine past cancellation penalises exactly once ══════════════
  console.log('\n4b. a genuine past cancellation records the no-show penalty exactly once');
  const pastCancel = await makeAppt('confirmed', yesterday, '13:00');
  const notifBeforePastCancel = await notifications();
  const rPastCancel = await setStatus(pastCancel, 'cancelled');
  await wait(1500);
  const rewards5 = await rewards();
  ok('confirmed → cancelled on a past slot is accepted', rPastCancel.status === 200,
    `HTTP ${rPastCancel.status} ${rPastCancel.body?.error || ''}`);
  ok('the no-show penalty is recorded exactly once (no_shows = 1)', rewards5.no_shows === 1, JSON.stringify(rewards5));
  ok('the cancellation did not touch completion rewards',
    rewards5.completed === 2 && rewards5.points === 20, JSON.stringify(rewards5));
  ok('the cancellation sent no notification of its own', (await notifications()) === notifBeforePastCancel);
  const rPastAgain = await setStatus(pastCancel, 'cancelled');
  await wait(1500);
  ok('re-cancelling the same row does not penalise a second time', (await rewards()).no_shows === 1,
    JSON.stringify(await rewards()));
  ok('the no-op re-cancel sent no notification', (await notifications()) === notifBeforePastCancel);

  // ═══ 5. Cleanup ═══════════════════════════════════════════════════════════
  console.log('\n5. cleanup');
  await removeProbes();
  await wait(2000);
  const after = {
    users: await count('users'),
    appointments: await count('appointments'),
    credibility: await count('credibility'),
    loyalty: await count('loyalty'),
    notifications: await count('notifications'),
    waiting_list: await count('waiting_list'),
    client_errors: await count('client_errors'),
  };
  const drift = Object.keys(before).filter((k) => before[k] !== after[k]);
  const leftovers = (await sql('SELECT count(*)::int c FROM appointments WHERE notes = $1', [MARK])).rows[0].c;
  ok('no probe appointment is left behind', leftovers === 0);
  ok('the database is back to its baseline', drift.length === 0,
    drift.length ? drift.map((k) => `${k}: ${before[k]} → ${after[k]}`).join(', ') : JSON.stringify(after));

  const passed = results.filter(Boolean).length;
  console.log(`\n================ ${passed}/${results.length} status-transition conditions held ================`);
  await pool.end();
  process.exit(passed === results.length ? 0 : 1);
}

main().catch(async (e) => {
  console.error('probe crashed:', e);
  try { await removeProbes(); } catch { /* best effort */ }
  try { await pool.end(); } catch { /* already closed */ }
  process.exit(1);
});
