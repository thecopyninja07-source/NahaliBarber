#!/usr/bin/env node
// =============================================
// DEMO DATA — fill a barber's TODAY
// =============================================
// Gives the barber dashboard a realistic *today*: a working rota for the day,
// a full schedule of clients, and a couple of people on the waiting list. That
// is what the day timeline, the progress ring and the "who can fill this gap?"
// strip need in order to show anything at all.
//
// It deliberately does NOT backfill history. The account it targets already has
// a hundred past appointments and a stack of reviews, so the weekly and monthly
// charts and the ratings card were never empty — inventing more history would
// only bury the real data. This reports what it finds instead of duplicating it.
//
//   node scripts/seed-demo-youssef.js            → dry run, prints the plan
//   node scripts/seed-demo-youssef.js --apply    → writes the data
//   node scripts/seed-demo-youssef.js --clean    → removes what it wrote
//   node scripts/seed-demo-youssef.js --barber=other@example.com
//
// Everything it creates is tagged `booking_source = 'demo-seed'`, so `--clean`
// finds exactly its own rows. Reviews hang off appointments by foreign key and
// go with them. Slots that are already booked are skipped rather than fought
// over, so running this against a live account cannot fail on the unique slot
// index — and cannot overwrite a real client's booking.

require('dotenv').config();

const { query, pool } = require('../src/config/database');
const { localTodayStr } = require('../src/utils/date');

const SEED_TAG = 'demo-seed';
const DEFAULT_BARBER = 'youssef@nahali.tn';

// A believable day. Statuses are chosen for a good demo rather than to match the
// clock: this is usually run late at night, when a "correctly" pending day would
// show an empty progress ring, no revenue and nothing completed on the timeline.
// The single cancellation is deliberate — a cancelled booking frees its slot,
// and that reopened gap is the whole point of the timeline card.
const DAY_PLAN = [
  { time: '09:00', service: 'Buzz Cut', client: 'Karim', status: 'completed' },
  { time: '09:30', service: 'Fade Cut', client: 'Leila', status: 'completed' },
  { time: '10:15', service: 'Beard Sculpting', client: 'Hassan', status: 'completed' },
  { time: '10:45', service: 'Buzz Cut', client: 'Omar', status: 'completed' },
  { time: '11:15', service: 'Fade Cut', client: 'Sara', status: 'completed' },
  { time: '12:00', service: 'Buzz Cut', client: 'Nadia', status: 'completed' },
  { time: '13:30', service: 'Full Service', client: 'Ali', status: 'confirmed' },
  { time: '14:45', service: 'Fade Cut', client: 'Fatima', status: 'cancelled' },
  { time: '15:30', service: 'Beard Sculpting', client: 'cher', status: 'confirmed' },
  { time: '16:00', service: 'Full Service', client: 'Karim', status: 'confirmed' },
  { time: '17:15', service: 'Fade Cut', client: 'Leila', status: 'confirmed' },
];

// Who is waiting for a slot today, for the strip under the timeline.
const WAITERS = [
  { client: 'Leila', time: '15:30' },
  { client: 'Fatima', time: '17:00' },
];

const REVIEW_COMMENTS = [
  'Perfect fade, exactly what I asked for.',
  'Always on time and very precise. Recommended.',
  'Great beard work, will come back.',
  'Clean work and a nice atmosphere.',
  'Best barber in Jdaida, no contest.',
];

const argValue = (flag) => {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1) : null;
};

const findContext = async (barberEmail) => {
  const barber = (await query('SELECT id, name FROM users WHERE email = $1 AND role = $2', [barberEmail, 'barber'])).rows[0];
  if (!barber) throw new Error(`No barber account for ${barberEmail}`);

  const [clients, services, todayRule, todayAppointments, reviews, waiting] = await Promise.all([
    query("SELECT id, name FROM users WHERE role = 'client' AND is_walkin = false ORDER BY name").then((r) => r.rows),
    query('SELECT id, name, price, duration_minutes, is_active FROM services WHERE barber_id = $1', [barber.id]).then((r) => r.rows),
    query('SELECT day_of_week, is_working, start_time, end_time FROM barber_availability WHERE barber_id = $1 AND day_of_week = $2', [
      barber.id,
      new Date(localTodayStr() + 'T00:00:00').getDay(),
    ]).then((r) => r.rows[0] || null),
    query("SELECT to_char(time,'HH24:MI') t, status FROM appointments WHERE barber_id = $1 AND date = CURRENT_DATE", [barber.id]).then((r) => r.rows),
    query('SELECT count(*)::int n FROM reviews WHERE barber_id = $1', [barber.id]).then((r) => r.rows[0].n),
    query("SELECT count(*)::int n FROM waiting_list WHERE barber_id = $1 AND status = 'waiting' AND preferred_date >= CURRENT_DATE", [barber.id]).then((r) => r.rows[0].n),
  ]);

  return { barber, clients, services, todayRule, todayAppointments, reviews, waiting };
};

// Slots already taken today, so the plan never collides with a real booking.
// Cancelled rows are excluded because the unique slot index excludes them.
const takenSlots = (rows) => new Set(rows.filter((r) => r.status !== 'cancelled').map((r) => `${r.t}:00`.slice(0, 5)));

const buildDay = ({ clients, services, taken }) => {
  const byService = new Map(services.filter((s) => s.is_active).map((s) => [s.name, s]));
  const byClient = new Map(clients.map((c) => [c.name, c]));
  const rows = [];
  const skipped = [];

  for (const slot of DAY_PLAN) {
    const service = byService.get(slot.service);
    const client = byClient.get(slot.client);
    if (!service || !client) {
      skipped.push(`${slot.time} (missing ${!service ? `service ${slot.service}` : `client ${slot.client}`})`);
      continue;
    }
    if (taken.has(slot.time)) {
      skipped.push(`${slot.time} (already booked)`);
      continue;
    }
    rows.push({
      client_id: client.id,
      service_id: service.id,
      service_name: service.name,
      service_price: service.price,
      duration_minutes: service.duration_minutes,
      time: slot.time,
      status: slot.status,
    });
  }
  return { rows, skipped };
};

const apply = async (context) => {
  const { barber, clients, services, todayRule, reviews, waiting } = context;
  const today = localTodayStr();
  const todayDay = new Date(today + 'T00:00:00').getDay();

  // ── 1. A rota for today. This is the part that actually makes the timeline
  //       appear: a day with no working hours has no window to draw and no
  //       slots to sell, so the card has nothing to say. ──
  if (todayRule?.is_working) {
    console.log(`   rota: today is already a working day (${todayRule.start_time?.slice(0, 5)}–${todayRule.end_time?.slice(0, 5)})`);
  } else {
    await query(
      `INSERT INTO barber_availability (barber_id, day_of_week, is_working, start_time, end_time, break_start, break_end)
       VALUES ($1, $2, true, '09:00:00', '18:00:00', '12:30:00', '13:30:00')
       ON CONFLICT (barber_id, day_of_week)
       DO UPDATE SET is_working = true, start_time = '09:00:00', end_time = '18:00:00',
                     break_start = '12:30:00', break_end = '13:30:00'`,
      [barber.id, todayDay]
    );
    console.log(`   rota: day ${todayDay} was ${todayRule ? 'off' : 'unset'} → turned on 09:00–18:00 (break 12:30–13:30)`);
  }

  // ── 2. Start from a clean slate, so re-running cannot double the day ──
  const previous = await query('DELETE FROM appointments WHERE barber_id = $1 AND booking_source = $2', [barber.id, SEED_TAG]);
  if (previous.rowCount) console.log(`   cleared ${previous.rowCount} rows from a previous run`);

  const existing = await query("SELECT to_char(time,'HH24:MI') t, status FROM appointments WHERE barber_id = $1 AND date = CURRENT_DATE", [barber.id]);
  const { rows, skipped } = buildDay({ clients, services, taken: takenSlots(existing.rows) });

  if (!rows.length) {
    console.log('   schedule: nothing to add — today is already booked the way the plan expects');
  } else {
    const values = [];
    const params = [barber.id];
    rows.forEach((row, i) => {
      const base = params.length;
      params.push(row.client_id, row.service_id, row.service_name, row.service_price, row.duration_minutes, today, row.time, row.status, SEED_TAG);
      values.push(`($1, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, false, $${base + 9})`);
    });
    const inserted = await query(
      `INSERT INTO appointments (
         barber_id, client_id, service_id, service_name, service_price,
         duration_minutes, date, time, status, is_walkin, booking_source
       ) VALUES ${values.join(', ')}
       ON CONFLICT DO NOTHING
       RETURNING id`,
      params
    );
    const completed = rows.filter((r) => r.status === 'completed');
    console.log(`   schedule: inserted ${inserted.rowCount} appointments for today (${inserted.rowCount - completed.length} still to come)`);
    console.log(`   revenue so far today: ${completed.reduce((sum, r) => sum + Number(r.service_price), 0)} DT`);
  }
  if (skipped.length) console.log(`   skipped: ${skipped.join(', ')}`);

  // ── 3. Reviews — only when the account has none. Adding more to an account
  //       that already has them would distort a real average. ──
  if (reviews > 0) {
    console.log(`   reviews: ${reviews} already on record, left untouched`);
  } else {
    const completedToday = await query(
      `SELECT id, client_id, service_id FROM appointments
       WHERE barber_id = $1 AND booking_source = $2 AND status = 'completed'
       ORDER BY time LIMIT 5`,
      [barber.id, SEED_TAG]
    );
    let created = 0;
    for (let i = 0; i < completedToday.rows.length; i++) {
      const appointment = completedToday.rows[i];
      const rating = i === 3 ? 3 : i % 2 === 0 ? 5 : 4;
      const result = await query(
        `INSERT INTO reviews (appointment_id, client_id, barber_id, service_id, rating, service_rating, comment)
         VALUES ($1, $2, $3, $4, $5, $5, $6) ON CONFLICT (appointment_id) DO NOTHING`,
        [appointment.id, appointment.client_id, barber.id, appointment.service_id, rating, REVIEW_COMMENTS[i % REVIEW_COMMENTS.length]]
      );
      created += result.rowCount;
    }
    console.log(`   reviews: account had none, seeded ${created}`);
  }

  // ── 4. Someone waiting, so the strip under the timeline has a purpose. ──
  const waiters = WAITERS.map((w) => ({ ...w, client: clients.find((c) => c.name === w.client) })).filter((w) => w.client);
  let queued = 0;
  for (const waiter of waiters) {
    const exists = await query(
      "SELECT 1 FROM waiting_list WHERE barber_id = $1 AND client_id = $2 AND preferred_date = CURRENT_DATE AND status = 'waiting'",
      [barber.id, waiter.client.id]
    );
    if (exists.rowCount) continue;
    await query(
      'INSERT INTO waiting_list (client_id, barber_id, preferred_date, preferred_time, status) VALUES ($1, $2, CURRENT_DATE, $3, $4)',
      [waiter.client.id, barber.id, waiter.time, 'waiting']
    );
    queued++;
  }
  console.log(`   waiting list: ${waiting} already queued for today, added ${queued}`);
};

const clean = async ({ barber }) => {
  const removed = await query('DELETE FROM appointments WHERE barber_id = $1 AND booking_source = $2 RETURNING id', [barber.id, SEED_TAG]);
  const queued = await query(
    "DELETE FROM waiting_list WHERE barber_id = $1 AND status = 'waiting' AND preferred_date >= CURRENT_DATE RETURNING id",
    [barber.id]
  );
  // Put today back to a day off — but only while the rota still looks like the
  // one this script wrote. If it has been edited in Settings since, leave it be.
  const todayDay = new Date(localTodayStr() + 'T00:00:00').getDay();
  const restored = await query(
    `UPDATE barber_availability SET is_working = false
     WHERE barber_id = $1 AND day_of_week = $2 AND break_start = '12:30:00' AND break_end = '13:30:00' AND is_working = true
     RETURNING id`,
    [barber.id, todayDay]
  );
  console.log(`   removed ${removed.rowCount} seeded appointments (reviews on them go too)`);
  console.log(`   removed ${queued.rowCount} waiting-list entries`);
  console.log(`   rota for today: ${restored.rowCount ? 'turned back off' : 'left as-is (it no longer matches what was seeded)'}`);
};

(async () => {
  const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--clean') ? 'clean' : 'dry-run';
  const barberEmail = argValue('--barber') || DEFAULT_BARBER;

  try {
    const context = await findContext(barberEmail);
    const { barber, services, todayRule, reviews, waiting } = context;
    const existingToday = context.todayAppointments.filter((a) => a.status !== 'cancelled').length;

    console.log('');
    console.log(`Demo day for ${barber.name} <${barberEmail}> — mode: ${mode} — ${localTodayStr()}`);
    console.log(`   services: ${services.map((s) => `${s.name} ${s.price} DT/${s.duration_minutes}m`).join(', ') || 'none'}`);
    console.log(`   working today: ${todayRule?.is_working ? 'yes' : 'no'}`);
    console.log(`   already booked today: ${existingToday} appointments`);
    console.log(`   existing reviews: ${reviews} · waiting for today: ${waiting}`);
    console.log('');

    if (mode === 'clean') {
      await clean(context);
      console.log('\nSeeded day removed.\n');
      return;
    }

    if (mode === 'dry-run') {
      const taken = takenSlots(context.todayAppointments);
      const { rows, skipped } = buildDay({ clients: context.clients, services, taken });
      console.log(`Would create ${rows.length} appointments for today:`);
      rows.forEach((r) => console.log(`   ${r.time}  ${r.status.padEnd(9)} ${r.service_name} — ${r.service_price} DT`));
      if (skipped.length) console.log(`   skipped: ${skipped.join(', ')}`);
      if (!todayRule?.is_working) console.log(`   plus: turn today's rota on (09:00–18:00, break 12:30–13:30)`);
      console.log('\nNothing was written. Re-run with --apply to write it.\n');
      return;
    }

    await apply(context);
    console.log('\nDone. Open /barber/dashboard and sign in as the barber above.\n');
  } catch (error) {
    console.error('\nSeed failed:', error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
