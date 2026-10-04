#!/usr/bin/env node
// scripts/__stale-sweep.js — prove the stale-appointment sweep closes the rows
// nothing else can, without punishing anyone it did not ask about.
//
//   node scripts/__stale-sweep.js        # npm run audit:stale
//
// The audit found 30 past `confirmed` + 32 past `pending` appointments that
// could never close: the sweep required `check_in_sent_at`, and the check-in
// prompt only fires in the 30 minutes after the start — so any gap (process
// down, cron silent, wrong host clock) stranded the row forever. None of the
// 62 had ever been prompted.
//
// What this asserts, by driving the REAL cron endpoint on seeded probe rows.
// Each case has its OWN probe client, so notification/credibility effects
// cannot be confused across cases:
//
//   prompted   confirmed, the barber was asked and never answered
//              → cancelled, −15 credibility, no_shows +1, one client notice
//   unprompted confirmed, never asked
//              → cancelled silently: no points, no notification
//   pending    the barber never confirmed it
//              → cancelled silently
//   justEnded  ended minutes ago (inside the 30-minute grace)
//              → untouched, no notification
//   later      today, later (a 2h reminder may fire — that is the reminder
//              path working, not the sweep) → untouched
//   future     tomorrow → untouched
//
// Everything runs on a throwaway barber and clients; all are deleted at the end
// and the row counts are compared.

require('dotenv').config();
const { Pool } = require('pg');
const { randomUUID } = require('crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const MARK = '__stale-sweep';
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

async function cron() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}/cron/run`, {
      method: 'POST',
      headers: { 'x-cron-secret': process.env.CRON_SECRET || '' },
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed };
  } catch (e) {
    return { status: 0, body: { error: e.name === 'AbortError' ? 'timed out' : e.message } };
  } finally {
    clearTimeout(timer);
  }
}

const pad = (n) => String(n).padStart(2, '0');
const dstr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const tstr = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const minutesFromNow = (mins) => new Date(Date.now() + mins * 60000);

async function main() {
  const startedAt = new Date().toISOString();

  const before = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };

  const barberId = randomUUID();
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, 'no-login-probe', 'Stale Sweep Probe Barber', 'barber', true)`,
    [barberId, `stale-barber-${barberId}@local`]
  );

  // One client per case: notification and credibility effects stay isolated.
  const makeClient = async (name) => {
    const id = randomUUID();
    await sql(
      `INSERT INTO users (id, email, password_hash, name, role, is_active)
       VALUES ($1, $2, 'no-login-probe', $3, 'client', true)`,
      [id, `stale-client-${id}@local`, name]
    );
    await sql(
      `INSERT INTO credibility (client_id, score, total_completed, total_no_shows, current_streak)
       VALUES ($1, 50, 0, 0, 0)`,
      [id]
    );
    return id;
  };

  const clients = {
    prompted: await makeClient('Stale Probe Prompted'),
    unprompted: await makeClient('Stale Probe Unprompted'),
    pending: await makeClient('Stale Probe Pending'),
    justEnded: await makeClient('Stale Probe Just Ended'),
    later: await makeClient('Stale Probe Later'),
  };

  // Probe rows, spaced so they never overlap each other (the Phase 2 exclusion
  // constraint governs these rows too).
  const insert = async ({ when, status, prompted = false, clientId, notes }) => {
    const id = randomUUID();
    await sql(
      `INSERT INTO appointments (
         id, client_id, barber_id, service_name, service_price,
         date, time, duration_minutes, status, booking_source, notes, check_in_sent_at
       ) VALUES ($1, $2, $3, 'Stale Sweep Probe', 10, $4, $5, 30, $6, 'client', $7, $8)`,
      [id, clientId, barberId, dstr(when), tstr(when), status, `${MARK} ${notes}`,
        prompted ? new Date().toISOString() : null]
    );
    return id;
  };

  const cases = {
    prompted: await insert({ when: minutesFromNow(-180), status: 'confirmed', prompted: true, clientId: clients.prompted, notes: 'prompted' }),
    unprompted: await insert({ when: minutesFromNow(-240), status: 'confirmed', clientId: clients.unprompted, notes: 'unprompted' }),
    pending: await insert({ when: minutesFromNow(-300), status: 'pending', clientId: clients.pending, notes: 'pending' }),
    justEnded: await insert({ when: minutesFromNow(-5), status: 'confirmed', clientId: clients.justEnded, notes: 'just-ended' }),
    later: await insert({ when: minutesFromNow(120), status: 'pending', clientId: clients.later, notes: 'later-today' }),
    tomorrow: await insert({ when: minutesFromNow(26 * 60), status: 'confirmed', clientId: clients.later, notes: 'tomorrow' }),
  };
  emit('fixtures: probe barber + 5 probe clients, 6 probe rows');

  const statuses = async () => {
    const rows = (await sql('SELECT id, status FROM appointments WHERE barber_id = $1', [barberId])).rows;
    return Object.fromEntries(Object.entries(cases).map(([name, id]) => [name, rows.find((r) => r.id === id)?.status]));
  };
  const creditOf = async (clientId) => (await sql('SELECT score, total_no_shows FROM credibility WHERE client_id = $1', [clientId])).rows[0];
  const noticesOf = async (clientId) => (await sql(
    `SELECT type FROM notifications WHERE user_id = $1 AND created_at > $2`,
    [clientId, startedAt]
  )).rows.map((r) => r.type);

  const creditBefore = Object.fromEntries(
    await Promise.all(Object.entries(clients).map(async ([name, id]) => [name, await creditOf(id)]))
  );

  // ── run the real scheduled work ───────────────────────────────────────────
  const run = await cron();
  check('cron endpoint ran the sweep', run.status === 200 && run.body?.ok === true, `HTTP ${run.status}`);

  emit('waiting for fire-and-forget notifications to settle…');
  await new Promise((r) => setTimeout(r, 2000));

  const after = await statuses();

  // The one case the client is held to: the barber was asked and never answered.
  const promptedCredit = await creditOf(clients.prompted);
  const promptedNotices = await noticesOf(clients.prompted);
  check('prompted + unanswered: closed as cancelled', after.prompted === 'cancelled', `status=${after.prompted}`);
  check('prompted + unanswered: no-show recorded once',
    promptedCredit.score === creditBefore.prompted.score - 15 && promptedCredit.total_no_shows === creditBefore.prompted.total_no_shows + 1,
    `cred ${creditBefore.prompted.score}→${promptedCredit.score}, no_shows +${promptedCredit.total_no_shows - creditBefore.prompted.total_no_shows}`);
  check('prompted + unanswered: the client is told exactly once',
    promptedNotices.filter((t) => t === 'noshow.sweep.client').length === 1,
    `notifications: ${promptedNotices.join(', ') || 'none'}`);

  // The silent cases: closed, but nobody was asked, so nobody is blamed.
  check('never prompted: closed', after.unprompted === 'cancelled', `status=${after.unprompted}`);
  check('stale pending: closed', after.pending === 'cancelled', `status=${after.pending}`);
  for (const name of ['unprompted', 'pending']) {
    const credit = await creditOf(clients[name]);
    check(`${name}: no points moved`, credit.score === creditBefore[name].score && credit.total_no_shows === creditBefore[name].total_no_shows,
      `cred ${creditBefore[name].score}→${credit.score}`);
    const notices = await noticesOf(clients[name]);
    check(`${name}: no notification sent`, notices.length === 0, `notifications: ${notices.join(', ') || 'none'}`);
  }

  // Untouched rows.
  check('inside the grace: untouched', after.justEnded === 'confirmed', `status=${after.justEnded}`);
  const justEndedNotices = await noticesOf(clients.justEnded);
  check('inside the grace: nothing sent', justEndedNotices.length === 0, `notifications: ${justEndedNotices.join(', ') || 'none'}`);
  check('later today: untouched', after.later === 'pending', `status=${after.later}`);
  check('future day: untouched', after.tomorrow === 'confirmed', `status=${after.tomorrow}`);

  // ── cleanup ───────────────────────────────────────────────────────────────
  const noteIds = (await sql('SELECT id FROM notifications WHERE created_at > $1', [startedAt])).rows.map((r) => r.id);
  const probeUserIds = [barberId, ...Object.values(clients)];
  await sql('BEGIN');
  try {
    await sql('DELETE FROM appointments WHERE barber_id = $1', [barberId]);
    await sql('DELETE FROM users WHERE id = ANY($1::uuid[])', [probeUserIds]);
    if (noteIds.length) await sql('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [noteIds]);
    await sql('COMMIT');
    emit(`cleanup: removed 6 probe appointment(s), ${probeUserIds.length} probe user(s), ${noteIds.length} notification(s)`);
  } catch (e) {
    await sql('ROLLBACK');
    emit(`cleanup FAILED (rolled back): ${e.message}`);
  }

  const end = {
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };
  check('cleanup: appointments count is back to where it started', end.appointments === before.appointments,
    `${before.appointments} → ${end.appointments}`);
  check('cleanup: users count is back to where it started', end.users === before.users,
    `${before.users} → ${end.users}`);
  check('cleanup: notifications count is back to where it started', end.notifications === before.notifications,
    `${before.notifications} → ${end.notifications}${end.notifications !== before.notifications ? ' (a scheduled reminder may have fired during the run)' : ''}`);

  const failed = results.filter((r) => !r.ok);
  emit(`\n================ ${results.length - failed.length}/${results.length} stale-sweep conditions held ================`);
  if (failed.length) for (const f of failed) emit(`  ✗ ${f.name} — ${f.detail}`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('STALE SWEEP SUITE CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
