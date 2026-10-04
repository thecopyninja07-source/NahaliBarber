// src/seed-day.js
// Run: npm run seed:day
//
// Tops up the shop calendar around *today* so the owner dashboard shows a
// believable working day: completed appointments this morning, clients in the
// chair right now, and bookings still coming in this afternoon.
//
// Why this exists: src/seed.js generates every date relative to the moment it
// runs, so a database seeded a week ago has an empty "today" — the Daily view
// is all zeroes. Re-running the full seed would DUPLICATE appointments (they
// are plain INSERTs with no conflict target), so this script is strictly
// additive: it never deletes or rewrites a row, and it never double-books a
// barber at the same time.
//
//   npm run seed:day
//   npm run seed:day -- --before=13 --after=7 --busy=1.4   (busier shop)

require('dotenv').config();
const { Pool } = require('pg');
const crypto = require('crypto');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

const id = () => crypto.randomUUID();

// ── Options ────────────────────────────────────────────────────────
const num = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  const value = hit ? Number(hit.split('=')[1]) : NaN;
  return Number.isFinite(value) ? value : fallback;
};

const DAYS_BEFORE = num('before', 13); // fill the fortnight behind today
const DAYS_AFTER = num('after', 7); // and the week ahead
const BUSY = num('busy', 1); // >1 = fuller days

// Shop hours from barber_availability: 09:00-18:00 with a 12:30-13:30 break.
const TIME_SLOTS = [
  '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
  '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00',
];

// Sun..Sat — how full each weekday runs at this shop (Sunday closed).
const DAY_WEIGHT = [0, 0.55, 0.7, 0.8, 0.9, 1, 1];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const rng = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

// Local calendar date — NOT toISOString(), which shifts to UTC and can land on
// the wrong day depending on the timezone.
const localDateStr = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};

function decideStatus(dateStr, time, todayStr, nowMinutes, duration) {
  const start = toMinutes(time);

  // Past day: the books are closed out, with the odd cancellation.
  if (dateStr < todayStr) return Math.random() < 0.9 ? 'completed' : 'cancelled';

  // Future day: still just bookings.
  if (dateStr > todayStr) return Math.random() < 0.65 ? 'pending' : 'confirmed';

  // Today — driven by the wall clock so the day reads as "in progress".
  if (start + duration <= nowMinutes) return Math.random() < 0.88 ? 'completed' : 'cancelled';
  if (start <= nowMinutes + 60) return 'confirmed'; // client arriving / in the chair
  return Math.random() < 0.6 ? 'pending' : 'confirmed';
}

async function seedDay() {
  if (!process.env.DATABASE_URL) {
    console.error('✗ DATABASE_URL is not set — cannot seed.');
    process.exit(1);
  }

  const client = await pool.connect();
  try {
    const barbers = (
      await client.query(`SELECT id, name FROM users WHERE role = 'barber' AND is_active = true ORDER BY name`)
    ).rows;
    if (barbers.length === 0) {
      console.error('✗ No active barbers found — run `npm run seed` first.');
      process.exit(1);
    }

    const clients = (await client.query(`SELECT id, name FROM users WHERE role = 'client'`)).rows;
    if (clients.length === 0) {
      console.error('✗ No clients found — run `npm run seed` first.');
      process.exit(1);
    }

    const services = (
      await client.query(
        `SELECT id, barber_id, name, price, duration_minutes
         FROM services WHERE is_active = true`
      )
    ).rows;

    const servicesFor = new Map();
    for (const s of services) {
      if (!servicesFor.has(s.barber_id)) servicesFor.set(s.barber_id, []);
      servicesFor.get(s.barber_id).push(s);
    }

    const today = new Date();
    const todayStr = localDateStr(today);
    const nowMinutes = today.getHours() * 60 + today.getMinutes();

    const added = [];
    const todayByStatus = { pending: 0, confirmed: 0, completed: 0, cancelled: 0 };
    let todayRevenue = 0;

    for (let offset = -DAYS_BEFORE; offset <= DAYS_AFTER; offset++) {
      const d = new Date(today);
      d.setDate(today.getDate() + offset);
      if (d.getDay() === 0) continue; // Sunday — closed

      const dateStr = localDateStr(d);
      const isToday = dateStr === todayStr;

      // Occupied intervals already on the books, so we never double-book.
      const existing = (
        await client.query(
          `SELECT barber_id, time, duration_minutes FROM appointments WHERE date = $1`,
          [dateStr]
        )
      ).rows;

      const booked = new Map();
      for (const row of existing) {
        const start = toMinutes(row.time);
        const list = booked.get(row.barber_id) || [];
        list.push({ start, end: start + (row.duration_minutes || 30) });
        booked.set(row.barber_id, list);
      }

      for (const barber of barbers) {
        const barberServices = servicesFor.get(barber.id) || [];
        if (barberServices.length === 0) continue;

        const taken = booked.get(barber.id) || [];
        const slots = [...TIME_SLOTS].sort(() => Math.random() - 0.5);

        // A working day is full; shoulders of the week are lighter.
        const base = isToday ? rng(4, 7) : rng(2, 5);
        const target = Math.max(isToday ? 3 : 0, Math.round(base * DAY_WEIGHT[d.getDay()] * BUSY));

        let placed = 0;
        for (const time of slots) {
          if (placed >= target) break;

          const service = pick(barberServices);
          const start = toMinutes(time);
          const end = start + (service.duration_minutes || 30);

          // Skip anything that overlaps an existing appointment.
          if (taken.some((b) => start < b.end && end > b.start)) continue;

          const status = decideStatus(dateStr, time, todayStr, nowMinutes, service.duration_minutes || 30);
          const isWalkin = isToday && status === 'completed' && Math.random() > 0.8;

          await client.query(
            `INSERT INTO appointments (
               id, client_id, barber_id, service_id, service_name, service_price,
               date, time, duration_minutes, status, booking_source, is_walkin
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
              id(),
              pick(clients).id,
              barber.id,
              service.id,
              service.name,
              service.price,
              dateStr,
              time,
              service.duration_minutes || 30,
              status,
              isWalkin ? 'walkin' : 'client',
              isWalkin,
            ]
          );

          taken.push({ start, end });
          placed += 1;
          added.push({ date: dateStr, time, barber: barber.name, service: service.name, price: service.price, status });

          if (isToday) {
            todayByStatus[status] += 1;
            if (status === 'completed') todayRevenue += Number(service.price);
          }
        }
      }
    }

    // ── Report ─────────────────────────────────────────────────────
    console.log(`\n✅ Added ${added.length} appointments`);
    console.log(`   Window: ${localDateStr(new Date(today.getTime() - DAYS_BEFORE * 86400000))} → ${localDateStr(new Date(today.getTime() + DAYS_AFTER * 86400000))} (Sundays skipped)`);

    const todayRows = added.filter((a) => a.date === todayStr);
    console.log(`\n📅 Today (${todayStr}) — ${todayRows.length} appointments on the books`);
    console.log(`   pending: ${todayByStatus.pending}   confirmed: ${todayByStatus.confirmed}   completed: ${todayByStatus.completed}   cancelled: ${todayByStatus.cancelled}`);
    console.log(`   completed revenue: ${todayRevenue} DT`);

    if (todayRows.length) {
      console.log('\n   time   barber    service                  status');
      console.log('   ─────────────────────────────────────────────────────────');
      for (const r of todayRows.sort((a, b) => a.time.localeCompare(b.time))) {
        console.log(
          `   ${r.time}  ${r.barber.padEnd(9)} ${r.service.padEnd(24)} ${r.status}`
        );
      }
    }
    console.log('');
  } catch (err) {
    console.error('❌ seed:day failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

seedDay();
