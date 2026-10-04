#!/usr/bin/env node
// scripts/__time-guards.js — prove completed/no-show cannot be recorded before
// the appointment's scheduled time, and that the legitimate flow still works.
//
//   node scripts/__time-guards.js        # npm run audit:time-guards
//
// Reproduced before the fix, on a probe client: a 10-days-away appointment was
// marked no-show (credibility 50 → 35) and another completed (+5 credibility,
// +10 loyalty) with one request each. What this asserts, per case:
//
//   • far-future completion and no-show are refused with the API's own message;
//   • the refusal writes NOTHING — status, credibility, loyalty all unmoved;
//   • a slot that has begun completes normally, award included, exactly once;
//   • a passed slot can still be marked no-show, penalty included;
//   • staff cancelling a future appointment is untouched (that is how a phone
//     cancellation is recorded, and it must keep working).
//
// Everything runs against a throwaway barber and client, so no real calendar,
// score or notification is touched; both are deleted at the end and the row
// counts are compared.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__time-guards';
const REQUEST_TIMEOUT_MS = 15000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 10,
});
const sql = (text, params) => pool.query(text, params);

const results = [];
const emit = (...a) => process.stderr.write(a.join(' ') + '\n');
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  emit(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function api(method, path, token, body) {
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
    return { status: res.status, body: parsed };
  } catch (e) {
    return { status: 0, body: { error: e.name === 'AbortError' ? `timed out after ${REQUEST_TIMEOUT_MS}ms` : e.message } };
  } finally {
    clearTimeout(timer);
  }
}

const pad = (n) => String(n).padStart(2, '0');
const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeStr = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const shiftMinutes = (mins) => new Date(Date.now() + mins * 60000);

async function main() {
  const startedAt = new Date().toISOString();

  // Snapshot BEFORE the probe rows exist, so the final comparison proves the
  // run left nothing behind.
  const before = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };

  // A probe barber and client: the guards only read date/time, and this keeps
  // a real barber's day and a real client's score out of the test entirely.
  const barberId = randomUUID();
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, 'no-login-probe', 'Time Guard Probe Barber', 'barber', true)`,
    [barberId, `timeguard-barber-${barberId}@local`]
  );
  const clientId = randomUUID();
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, 'no-login-probe', 'Time Guard Probe Client', 'client', true)`,
    [clientId, `timeguard-client-${clientId}@local`]
  );
  await sql(
    `INSERT INTO credibility (client_id, score, total_completed, total_no_shows, current_streak)
     VALUES ($1, 50, 0, 0, 0)`,
    [clientId]
  );
  await sql(`INSERT INTO loyalty (id, client_id, points, tier) VALUES ($1, $2, 0, 'Bronze')`, [randomUUID(), clientId]);

  const barberToken = jwt.sign({ id: barberId }, process.env.JWT_SECRET, { expiresIn: '1h' });
  emit(`fixtures: probe barber + probe client (credibility 50, loyalty 0)`);

  const insert = async (when) => {
    const id = randomUUID();
    await sql(
      `INSERT INTO appointments (
         id, client_id, barber_id, service_name, service_price,
         date, time, duration_minutes, status, booking_source, notes
       ) VALUES ($1, $2, $3, 'Time Guard Probe', 10, $4, $5, 30, 'confirmed', 'client', $6)`,
      [id, clientId, barberId, dayStr(when), timeStr(when), `${MARK} ${when.toISOString()}`]
    );
    return id;
  };
  const statusOf = async (id) => (await sql('SELECT status FROM appointments WHERE id = $1', [id])).rows[0].status;
  const cred = async () => (await sql('SELECT score, total_completed, total_no_shows FROM credibility WHERE client_id = $1', [clientId])).rows[0];
  const loy = async () => (await sql('SELECT points FROM loyalty WHERE client_id = $1', [clientId])).rows[0];

  // ── 1. ten days away — both actions refused, nothing written ──────────────
  {
    const id = await insert(shiftMinutes(10 * 24 * 60));
    const c0 = await cred();
    const l0 = await loy();

    const complete = await api('PUT', `/appointments/${id}/status`, barberToken, { status: 'completed' });
    const c1 = await cred();
    const l1 = await loy();
    check('10 days away: completion refused', complete.status === 400, `HTTP ${complete.status}`);
    check('10 days away: completion wrote nothing (status, credibility, loyalty untouched)',
      (await statusOf(id)) === 'confirmed' && c1.score === c0.score && c1.total_completed === c0.total_completed && l1.points === l0.points,
      `status=${await statusOf(id)}, cred ${c0.score}→${c1.score}, loyalty ${l0.points}→${l1.points}`);

    const noShow = await api('PUT', `/appointments/${id}/no-show`, barberToken, {});
    const c2 = await cred();
    check('10 days away: no-show refused', noShow.status === 400, `HTTP ${noShow.status}`);
    check('10 days away: no-show wrote nothing (no penalty, no no-show count)',
      (await statusOf(id)) === 'confirmed' && c2.score === c0.score && c2.total_no_shows === c0.total_no_shows,
      `status=${await statusOf(id)}, cred ${c0.score}→${c2.score}, no_shows ${c0.total_no_shows}→${c2.total_no_shows}`);

    const explained = (r) => typeof r.body?.error === 'string' && r.body.error.length > 10;
    check('10 days away: both refusals explain themselves (the barber sees why)',
      explained(complete) && explained(noShow),
      [complete.body?.error, noShow.body?.error].map((e) => String(e).slice(0, 60)).join(' | '));
  }

  // ── 2. five minutes ahead — still not started ─────────────────────────────
  {
    const id = await insert(shiftMinutes(5));
    const complete = await api('PUT', `/appointments/${id}/status`, barberToken, { status: 'completed' });
    const noShow = await api('PUT', `/appointments/${id}/no-show`, barberToken, {});
    check('5 minutes ahead: both refused', complete.status === 400 && noShow.status === 400,
      `complete ${complete.status}, no-show ${noShow.status}`);
    check('5 minutes ahead: nothing written', (await statusOf(id)) === 'confirmed', `status=${await statusOf(id)}`);
  }

  // ── 3. the slot has begun — completion is the normal workflow ─────────────
  // (Probe rows on one barber must not overlap each other: the Phase 2
  // overlap constraint governs them too, and it refuses exactly that.)
  {
    const id = await insert(shiftMinutes(-45));
    const c0 = await cred();
    const l0 = await loy();
    const res = await api('PUT', `/appointments/${id}/status`, barberToken, { status: 'completed' });
    const c1 = await cred();
    const l1 = await loy();
    check('started 45 minutes ago: completion accepted', res.status === 200, `HTTP ${res.status}`);
    check('started 45 minutes ago: completed with the usual award, once',
      (await statusOf(id)) === 'completed' && c1.score === c0.score + 5 && c1.total_completed === c0.total_completed + 1 && l1.points === l0.points + 10,
      `cred +${c1.score - c0.score}, loyalty +${l1.points - l0.points}`);
  }

  // ── 4. a passed slot can still be marked no-show ──────────────────────────
  {
    const id = await insert(shiftMinutes(-180));
    const c0 = await cred();
    const res = await api('PUT', `/appointments/${id}/no-show`, barberToken, {});
    const c1 = await cred();
    check('started 3 hours ago: no-show accepted', res.status === 200, `HTTP ${res.status}`);
    check('started 3 hours ago: cancelled with the no-show penalty, once',
      (await statusOf(id)) === 'cancelled' && c1.score === c0.score - 15 && c1.total_no_shows === c0.total_no_shows + 1,
      `cred −${c0.score - c1.score}, no_shows +${c1.total_no_shows - c0.total_no_shows}`);
  }

  // ── 5. control: a phone cancellation of a future slot stays possible ─────
  {
    const id = await insert(shiftMinutes(12 * 24 * 60));
    const c0 = await cred();
    const l0 = await loy();
    const res = await api('PUT', `/appointments/${id}/status`, barberToken, { status: 'cancelled' });
    const c1 = await cred();
    const l1 = await loy();
    check('future cancellation still allowed (phone cancellations keep working)',
      res.status === 200 && (await statusOf(id)) === 'cancelled', `HTTP ${res.status}`);
    check('future cancellation moved no points',
      c1.score === c0.score && l1.points === l0.points, `cred ${c0.score}→${c1.score}, loyalty ${l0.points}→${l1.points}`);
  }

  // ── cleanup ───────────────────────────────────────────────────────────────
  emit('\nwaiting for fire-and-forget notifications to settle…');
  await new Promise((r) => setTimeout(r, 2500));

  const probeAppointments = (await sql('SELECT id FROM appointments WHERE barber_id = $1', [barberId])).rows.map((r) => r.id);
  const noteIds = (await sql('SELECT id FROM notifications WHERE created_at > $1', [startedAt])).rows.map((r) => r.id);

  await sql('BEGIN');
  try {
    if (probeAppointments.length) await sql('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [probeAppointments]);
    await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [[barberId, clientId]]);
    if (noteIds.length) await sql('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [noteIds]);
    await sql('COMMIT');
    emit(`cleanup: removed ${probeAppointments.length} probe appointment(s), 2 probe user(s), ${noteIds.length} notification(s)`);
  } catch (e) {
    await sql('ROLLBACK');
    emit(`cleanup FAILED (rolled back): ${e.message}`);
  }

  const after = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };
  check('cleanup: appointments count is back to where it started', after.appointments === before.appointments,
    `${before.appointments} → ${after.appointments}`);
  check('cleanup: users count is back to where it started', after.users === before.users,
    `${before.users} → ${after.users}`);
  check('cleanup: notifications count is back to where it started', after.notifications === before.notifications,
    `${before.notifications} → ${after.notifications}${after.notifications !== before.notifications ? ' (a scheduled reminder may have fired during the run)' : ''}`);

  const failed = results.filter((r) => !r.ok);
  emit(`\n================ ${results.length - failed.length}/${results.length} time-guard conditions held ================`);
  if (failed.length) for (const f of failed) emit(`  ✗ ${f.name} — ${f.detail}`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('TIME GUARD SUITE CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
