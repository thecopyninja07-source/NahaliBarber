// src/seed-revenue.js
// Run: node src/seed-revenue.js
// Seeds realistic completed appointments for the current month so the
// barber dashboard charts (weekly line + monthly heatmap) have data.

require('dotenv').config();
const { Pool } = require('pg');
const crypto = require('crypto');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

const id = () => crypto.randomUUID();

// ── Barber names & services to seed if none exist ──
const FAKE_BARBERS = [
  { name: 'Ahmed', phone: '+212600000001' },
  { name: 'Youssef', phone: '+212600000002' },
];

const FAKE_SERVICES = [
  // Prices in Tunisian dinar (TND).
  { name: 'Haircut', price: 20, duration: 30 },
  { name: 'Beard Trim', price: 8, duration: 15 },
  { name: 'Hot Towel Shave', price: 15, duration: 20 },
  { name: 'Hair + Beard Combo', price: 30, duration: 40 },
  { name: 'Kids Haircut', price: 10, duration: 20 },
  { name: 'Premium Styling', price: 40, duration: 45 },
];

const FAKE_CLIENTS = [
  { name: 'Karim', phone: '+212610000001' },
  { name: 'Sara', phone: '+212610000002' },
  { name: 'Omar', phone: '+212610000003' },
  { name: 'Fatima', phone: '+212610000004' },
  { name: 'Ali', phone: '+212610000005' },
  { name: 'Nadia', phone: '+212610000006' },
  { name: 'Hassan', phone: '+212610000007' },
  { name: 'Leila', phone: '+212610000008' },
];

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // ── 1. Find or create barbers ──
    let barbers = (await client.query(`SELECT id, name FROM users WHERE role = 'barber' LIMIT 10`)).rows;
    if (barbers.length === 0) {
      console.log('No barbers found — creating test barbers...');
      for (const b of FAKE_BARBERS) {
        const res = await client.query(
          `INSERT INTO users (id, name, phone, role, password_hash) VALUES ($1, $2, $3, 'barber', '$2b$10$placeholder') RETURNING id, name`,
          [id(), b.name, b.phone]
        );
        barbers.push(res.rows[0]);
      }
    }
    console.log(`Barbers: ${barbers.map((b) => b.name).join(', ')}`);

    // ── 2. Find or create services for first barber ──
    const barberId = barbers[0].id;
    let services = (await client.query(`SELECT id, name, price FROM services WHERE barber_id = $1 AND is_active = true`, [barberId])).rows;
    if (services.length === 0) {
      console.log('No services found — creating test services...');
      for (const s of FAKE_SERVICES) {
        const res = await client.query(
          `INSERT INTO services (id, barber_id, name, description, price, duration_minutes, is_active) VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id, name, price`,
          [id(), barberId, s.name, s.name, s.price, s.duration]
        );
        services.push(res.rows[0]);
      }
    }
    console.log(`Services: ${services.map((s) => `${s.name} (${s.price} DT)`).join(', ')}`);

    // ── 3. Find or create clients ──
    let clients = (await client.query(`SELECT id, name FROM users WHERE role = 'client' LIMIT 10`)).rows;
    if (clients.length < 3) {
      console.log('Not enough clients — creating test clients...');
      for (const c of FAKE_CLIENTS) {
        const res = await client.query(
          `INSERT INTO users (id, name, phone, role, password_hash) VALUES ($1, $2, $3, 'client', '$2b$10$placeholder') RETURNING id, name`,
          [id(), c.name, c.phone]
        );
        clients.push(res.rows[0]);
      }
    }
    console.log(`Clients: ${clients.map((c) => c.name).join(', ')}`);

    // ── 4. Seed appointments for the current month ──
    const now = new Date();
    // Seed the last 30 days for rich chart data
    const seedDays = 30;

    // Probability of appointments per day (busier on weekends)
    // Mon=1 … Sun=0 (JS getDay). Weights:
    const dayWeights = [0.3, 0.5, 0.6, 0.7, 0.8, 1.0, 0.9]; // Sun, Mon, Tue, Wed, Thu, Fri, Sat

    let totalSeeded = 0;
    const times = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00'];

    for (let offset = seedDays; offset >= 0; offset--) {
      const date = new Date(now);
      date.setDate(now.getDate() - offset);
      const year = date.getFullYear();
      const month = date.getMonth();
      const day = date.getDate();
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dow = date.getDay();
      const weight = dayWeights[dow];

      // Random number of appointments based on day weight
      const baseCount = Math.floor(Math.random() * 6) + 1; // 1-6
      const count = Math.max(1, Math.round(baseCount * weight));

      // Check if appointments already exist for this date
      const existing = await client.query(
        `SELECT COUNT(*) FROM appointments WHERE barber_id = $1 AND date = $2`,
        [barberId, dateStr]
      );
      if (parseInt(existing.rows[0].count) > 0) continue;

      // Randomly pick services + clients
      const shuffledTimes = [...times].sort(() => Math.random() - 0.5);
      for (let j = 0; j < Math.min(count, times.length); j++) {
        const service = services[Math.floor(Math.random() * services.length)];
        const client_ = clients[Math.floor(Math.random() * clients.length)];
        const time = shuffledTimes[j];
        const status = Math.random() > 0.1 ? 'completed' : 'cancelled';

        await client.query(
          `INSERT INTO appointments (
            id, client_id, barber_id, service_id, service_name, service_price,
            date, time, duration_minutes, status, booking_source
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'client')`,
          [id(), client_.id, barberId, service.id, service.name, service.price, dateStr, time, 30, status]
        );
        totalSeeded++;
      }
    }

    await client.query('COMMIT');
    console.log(`\n✅ Seeded ${totalSeeded} appointments across ${seedDays + 1} days for barber "${barbers[0].name}"`);
    console.log(`   Revenue data is now available for the dashboard charts.`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('❌ Seed failed:', err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

seed();
