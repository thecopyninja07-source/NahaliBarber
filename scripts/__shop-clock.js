#!/usr/bin/env node
// scripts/__shop-clock.js — availability must follow the SHOP clock.
//
//   npm run audit:shop-clock
//
// Regression for the midnight/day-boundary fix: `isShopOpenNow` now derives the
// weekday AND the time from one `shopClockParts` read of the configured shop
// timezone, instead of taking the weekday from the host clock. This probe
// re-runs itself with TZ=UTC so the host is deliberately on the wrong day, then
// asks the REAL `isShopOpenNow` at fixed instants around shop midnight:
//
//   2026-10-01T23:30:00Z  = Friday 00:30 in Tunis (host: Thursday 23:30 UTC)
//   2026-10-01T12:00:00Z  = Thursday 13:00 in Tunis — closed day
//   2026-10-02T10:00:00Z  = Friday 11:00 in Tunis — open
//   2026-10-02T23:30:00Z  = Saturday 00:30 in Tunis — no rota row at all
//
// It creates one marked probe barber with two availability rows (Thursday
// closed, Friday open all day) and deletes it again; counts are compared.

if (process.env.SHOP_CLOCK_CHILD !== '1') {
  // The parent's only job is to give the check a UTC host clock: the fix is
  // about the shop clock winning over the host, so the host must be wrong.
  const { spawnSync } = require('node:child_process');
  const res = spawnSync(process.execPath, [__filename], {
    stdio: 'inherit',
    env: { ...process.env, TZ: 'UTC', SHOP_CLOCK_CHILD: '1' },
  });
  process.exit(res.status === null ? 1 : res.status);
}

require('dotenv').config();
const { Pool } = require('pg');
const { randomUUID } = require('node:crypto');
const { isShopOpenNow } = require('../src/services/waitingListService');
const { shopClockParts, SHOP_TZ } = require('../src/config/timezone');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 3,
});
const sql = (text, params) => pool.query(text, params);

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? '✓' : '✕'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const AT = {
  boundary: new Date('2026-10-01T23:30:00Z'), // Fri 00:30 Tunis / Thu 23:30 UTC
  thursday: new Date('2026-10-01T12:00:00Z'), // Thu 13:00 Tunis
  friday: new Date('2026-10-02T10:00:00Z'),   // Fri 11:00 Tunis
  saturday: new Date('2026-10-02T23:30:00Z'), // Sat 00:30 Tunis
};

async function main() {
  console.log('shop clock: this process runs with TZ=' + (process.env.TZ || 'unset') + ` (shop zone ${SHOP_TZ})`);
  const zone = (await sql(`SELECT timezone FROM shop_settings WHERE id = 1`)).rows[0]?.timezone;
  check('the configured shop timezone is Africa/Tunis', zone === 'Africa/Tunis', `zone=${zone}`);

  const before = {
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    availability: (await sql('SELECT count(*)::int c FROM barber_availability')).rows[0].c,
  };

  const barberId = randomUUID();
  try {
    // ── the helper itself: one zone, both halves ────────────────────────────
    console.log('\n1. shopClockParts reads the day and the time from the shop zone');
    const boundary = shopClockParts(AT.boundary, 'Africa/Tunis');
    check('at 23:30Z the shop is Friday 00:30',
      boundary && boundary.dayOfWeek === 5 && boundary.minutes === 30,
      boundary ? `dayOfWeek=${boundary.dayOfWeek} minutes=${boundary.minutes}` : 'null');
    check('the host clock is still on Thursday (the drift being defended against)',
      AT.boundary.getDay() === 4, `host day=${AT.boundary.getDay()}`);
    check('a shop timezone different from the host is read from its own zone',
      JSON.stringify(shopClockParts(AT.boundary, 'America/New_York')) === JSON.stringify({ dayOfWeek: 4, minutes: 19 * 60 + 30 }),
      'New York: Thursday 19:30 — day and time both from that zone');

    // ── the real service, with a probe rota ─────────────────────────────────
    await sql(
      `INSERT INTO users (id, email, password_hash, name, role, is_active)
       VALUES ($1, $2, 'no-login-probe', 'Shop Clock Probe', 'barber', true)`,
      [barberId, `shop-clock-${barberId}@local`]
    );
    // day_of_week: 0=Sun .. 6=Sat. Thursday(4) closed, Friday(5) open all day.
    await sql(
      `INSERT INTO barber_availability (id, barber_id, day_of_week, is_working, start_time, end_time)
       VALUES ($1, $2, 4, false, NULL, NULL), ($3, $2, 5, true, '00:00', '23:59')`,
      [randomUUID(), barberId, randomUUID()]
    );

    console.log('\n2. isShopOpenNow decides on the shop clock, not the host clock');
    const boundaryOpen = await isShopOpenNow(barberId, AT.boundary);
    check('shop Friday 00:30 is OPEN (host thinks it is Thursday)', boundaryOpen === true, `open=${boundaryOpen}`);
    const thursdayOpen = await isShopOpenNow(barberId, AT.thursday);
    check('shop Thursday 13:00 is CLOSED (Thursday rota is off)', thursdayOpen === false, `open=${thursdayOpen}`);
    const fridayOpen = await isShopOpenNow(barberId, AT.friday);
    check('shop Friday 11:00 is OPEN', fridayOpen === true, `open=${fridayOpen}`);
    const saturdayOpen = await isShopOpenNow(barberId, AT.saturday);
    check('shop Saturday 00:30 is CLOSED (no rota row)', saturdayOpen === false, `open=${saturdayOpen}`);
  } finally {
    await sql('DELETE FROM barber_availability WHERE barber_id = $1', [barberId]);
    await sql(`DELETE FROM users WHERE email LIKE 'shop-clock-%@local'`);
  }

  const after = {
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    availability: (await sql('SELECT count(*)::int c FROM barber_availability')).rows[0].c,
  };
  const leftovers = (await sql(`SELECT count(*)::int c FROM users WHERE email LIKE 'shop-clock-%@local'`)).rows[0].c;
  console.log(`\ncleanup: probe rows removed (left ${leftovers}); users ${before.users} → ${after.users}, availability ${before.availability} → ${after.availability}`);
  check('no probe barber left behind', leftovers === 0);
  check('users count is back to where it started', after.users === before.users, `${before.users} → ${after.users}`);
  check('availability count is back to where it started', after.availability === before.availability, `${before.availability} → ${after.availability}`);

  const failed = results.filter((r) => !r).length;
  console.log(`\n================ ${results.length - failed}/${results.length} shop-clock conditions held ================`);
  await pool.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error('SHOP CLOCK PROBE CRASHED:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
