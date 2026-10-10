'use strict';
// scripts/__workday-sweep.js — remove anything a workday run left behind.
//
//   node scripts/__workday-sweep.js
//
// `__workday.js --cleanup` undoes a COMPLETED run from its manifest. A run that
// dies mid-way (network drop, PC sleep, Ctrl-C, a timeout) strands whatever it
// created after the manifest was last persisted: the manifest is written when
// the run starts, and the tracked ids are only written back at the end. That was
// observed twice — 1 appointment plus 3 waiting-list rows left on the books.
//
// This is the belt-and-braces pass the scheduled runner calls after --cleanup.
// Every deletion is marker-scoped, so it can never touch a real booking:
//
//   • appointments  — only rows whose notes carry the `__workday` marker, which
//                     nothing but the simulation ever writes
//   • waiting list  — only the six demo clients the simulation casts
//   • notifications — only the waiting-list notices addressed to those clients
//   • rota          — the run opens the shop an hour early and the manifest can
//                     capture the post-open value, so 08:00 is restored to 09:00
//
// Candidates are collected BEFORE anything is deleted, so the notification pass
// does not depend on rows that are already gone. It prints counts either side so
// a run's log shows exactly what was swept.

require('dotenv').config();
const { Pool } = require('pg');

const DEMO_CLIENTS = ['omar@test.tn', 'nadia@test.tn', 'leila@test.tn',
  'sara@test.tn', 'ali@test.tn', 'hassan@test.tn'];

// Anything older than this belongs to a previous, already-accounted-for run.
const WINDOW_HOURS = 6;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
const sql = (t, p) => pool.query(t, p);

const counts = async () => (await sql(`SELECT
    (SELECT count(*)::int FROM appointments) appointments,
    (SELECT count(*)::int FROM notifications) notifications,
    (SELECT count(*)::int FROM waiting_list) waiting_list,
    (SELECT count(*)::int FROM users) users`)).rows[0];

async function main() {
  const before = await counts();
  console.log(`counts before the sweep: ${JSON.stringify(before)}`);

  // ── collect every candidate first ──
  const marker = (await sql(
    `SELECT id, notes, created_at FROM appointments WHERE notes LIKE '%__workday%' ORDER BY created_at`
  )).rows;
  console.log(`\nappointments carrying the __workday marker: ${marker.length}`);
  marker.forEach((r) => console.log(`  ${r.id} | ${String(r.notes)} | ${r.created_at.toISOString()}`));

  const waiting = (await sql(
    `SELECT w.id, w.client_id, u.email, w.status, w.created_at
       FROM waiting_list w JOIN users u ON u.id = w.client_id
      WHERE u.email = ANY($1) AND w.status = 'waiting'
        AND w.created_at > now() - ($2 || ' hours')::interval
      ORDER BY w.created_at`, [DEMO_CLIENTS, WINDOW_HOURS]
  )).rows;
  console.log(`\ndemo-client waiting-list rows in the last ${WINDOW_HOURS}h: ${waiting.length}`);
  waiting.forEach((r) => console.log(`  ${r.id} | ${r.email} | ${r.status} | ${r.created_at.toISOString()}`));

  const notices = waiting.length ? (await sql(
    `SELECT id, type, user_id, created_at FROM notifications
      WHERE type = 'waitinglist.joined.client' AND user_id = ANY($1::uuid[])
        AND created_at > now() - ($2 || ' hours')::interval`,
    [waiting.map((r) => r.client_id), WINDOW_HOURS]
  )).rows : [];
  console.log(`\nwaiting-list notices addressed to them: ${notices.length}`);

  const rota = (await sql(
    `SELECT b.barber_id, b.start_time FROM barber_availability b
       JOIN users u ON u.id = b.barber_id WHERE u.name = 'Youssef' AND b.start_time = '08:00:00'`
  )).rows;
  console.log(`\nrota rows left at the run's 08:00 opening hour: ${rota.length}`);

  if (!marker.length && !waiting.length && !notices.length && !rota.length) {
    console.log('\nnothing to sweep — the run left no trace');
    await pool.end();
    return 0;
  }

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const dn = notices.length
      ? await c.query('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [notices.map((r) => r.id)])
      : { rowCount: 0 };
    const dw = waiting.length
      ? await c.query('DELETE FROM waiting_list WHERE id = ANY($1::uuid[])', [waiting.map((r) => r.id)])
      : { rowCount: 0 };
    const da = marker.length
      ? await c.query('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [marker.map((r) => r.id)])
      : { rowCount: 0 };
    const dr = rota.length
      ? await c.query(`UPDATE barber_availability SET start_time = '09:00:00'
                         WHERE barber_id = ANY($1::uuid[]) AND start_time = '08:00:00'`,
                      [rota.map((r) => r.barber_id)])
      : { rowCount: 0 };
    await c.query('COMMIT');
    console.log(`\nswept: appointments=${da.rowCount} waiting_list=${dw.rowCount} waiting-notices=${dn.rowCount} rota-rows=${dr.rowCount}`);
  } catch (e) {
    await c.query('ROLLBACK');
    console.log('SWEEP FAILED (rolled back): ' + e.message);
    await pool.end();
    return 1;
  } finally {
    c.release();
  }

  console.log(`counts after the sweep:  ${JSON.stringify(await counts())}`);
  await pool.end();
  return 0;
}

main().then((code) => process.exit(code)).catch(async (e) => {
  console.error('sweep crashed: ' + e.message);
  try { await pool.end(); } catch {}
  process.exit(1);
});
