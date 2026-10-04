#!/usr/bin/env node
// src/seed.js
// Run: node src/seed.js
// Seeds realistic test data for ALL tables — users, services, appointments,
// availability, conversations, messages, reviews, credibility, loyalty,
// waiting list, notifications, and shop settings.
//
// Usage:
//   node src/seed.js           # seed everything
//   node src/seed.js --clear   # wipe all test data first, then re-seed

require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const CLEAR_MODE = process.argv.includes('--clear');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

const id = () => crypto.randomUUID();
const rng = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rng(0, arr.length - 1)];
const pickN = (arr, n) => {
  const shuffled = [...arr].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, n);
};

// ─── TEST DATA ────────────────────────────────────────────────────

const PASSWORD_HASH = bcrypt.hashSync('test1234', 10);

const OWNER = {
  id: id(),
  email: 'owner@nahali.tn',
  name: 'Mehdi',
  phone: '+21620000000',
  role: 'owner',
};

const BARBERS = [
  { id: id(), email: 'ahmed@nahali.tn', name: 'Ahmed', phone: '+21620000001', role: 'barber' },
  { id: id(), email: 'youssef@nahali.tn', name: 'Youssef', phone: '+21620000002', role: 'barber' },
];

const CLIENTS = [
  { id: id(), email: 'karim@test.tn', name: 'Karim', phone: '+21621000001', role: 'client' },
  { id: id(), email: 'sara@test.tn', name: 'Sara', phone: '+21621000002', role: 'client' },
  { id: id(), email: 'omar@test.tn', name: 'Omar', phone: '+21621000003', role: 'client' },
  { id: id(), email: 'fatima@test.tn', name: 'Fatima', phone: '+21621000004', role: 'client' },
  { id: id(), email: 'ali@test.tn', name: 'Ali', phone: '+21621000005', role: 'client' },
  { id: id(), email: 'nadia@test.tn', name: 'Nadia', phone: '+21621000006', role: 'client' },
  { id: id(), email: 'hassan@test.tn', name: 'Hassan', phone: '+21621000007', role: 'client' },
  { id: id(), email: 'leila@test.tn', name: 'Leila', phone: '+21621000008', role: 'client' },
];

const SERVICES = {
  [BARBERS[0].id]: [
    // Prices are in Tunisian dinar (the shop trades in TND, not euros).
    { id: id(), name: 'Haircut', description: 'Classic men\'s haircut', price: 20, duration_minutes: 30 },
    { id: id(), name: 'Beard Trim', description: 'Precision beard shaping', price: 8, duration_minutes: 15 },
    { id: id(), name: 'Hot Towel Shave', description: 'Traditional hot towel shave', price: 15, duration_minutes: 20 },
    { id: id(), name: 'Hair + Beard Combo', description: 'Haircut and beard trim together', price: 30, duration_minutes: 40 },
    { id: id(), name: 'Kids Haircut', description: 'Haircut for children under 12', price: 10, duration_minutes: 20 },
    { id: id(), name: 'Premium Styling', description: 'Premium cut with styling products', price: 40, duration_minutes: 45 },
  ],
  [BARBERS[1].id]: [
    { id: id(), name: 'Buzz Cut', description: 'Quick and clean buzz cut', price: 10, duration_minutes: 15 },
    { id: id(), name: 'Fade Cut', description: 'Mid or high fade', price: 25, duration_minutes: 35 },
    { id: id(), name: 'Beard Sculpting', description: 'Detailed beard sculpting', price: 12, duration_minutes: 20 },
    { id: id(), name: 'Full Service', description: 'Cut, shave, and style', price: 55, duration_minutes: 60 },
  ],
};

// ─── CLEAR (optional) ─────────────────────────────────────────────

async function clear(client) {
  console.log('🧹 Clearing existing test data...');
  const tables = [
    'client_errors', 'reviews', 'notifications', 'messages', 'conversations',
    'waiting_list', 'push_subscriptions', 'loyalty', 'credibility',
    'appointments', 'services', 'barber_time_off', 'barber_availability',
    'users', 'shop_settings', 'loyalty_rewards',
  ];
  for (const t of tables) {
    await client.query(`DELETE FROM ${t}`);
  }
  // Reset sequences
  await client.query("ALTER SEQUENCE client_errors_id_seq RESTART WITH 1");
  console.log('✅ Cleared');
}

// ─── SEED ──────────────────────────────────────────────────────────

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (CLEAR_MODE) {
      await clear(client);
    }

    // ── 1. USERS ──────────────────────────────────────────────────
    console.log('👤 Seeding users...');
    const allUsers = [OWNER, ...BARBERS, ...CLIENTS];
    for (const u of allUsers) {
      await client.query(
        `INSERT INTO users (id, email, password_hash, name, phone, role)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name`,
        [u.id, u.email, PASSWORD_HASH, u.name, u.phone, u.role]
      );
    }
    console.log(`   ${allUsers.length} users (1 owner, ${BARBERS.length} barbers, ${CLIENTS.length} clients)`);

    // ── 2. SERVICES ───────────────────────────────────────────────
    console.log('💇 Seeding services...');
    let serviceCount = 0;
    for (const [barberId, svcs] of Object.entries(SERVICES)) {
      for (const s of svcs) {
        await client.query(
          `INSERT INTO services (id, barber_id, name, description, price, duration_minutes, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, true)
           ON CONFLICT DO NOTHING`,
          [s.id, barberId, s.name, s.description, s.price, s.duration_minutes]
        );
        serviceCount++;
      }
    }
    console.log(`   ${serviceCount} services`);

    // ── 3. BARBER AVAILABILITY (Mon-Sat 09:00-18:00, break 12:30-13:30, Sun off) ──
    console.log('📅 Seeding barber availability...');
    for (const barber of BARBERS) {
      for (let day = 0; day <= 6; day++) {
        const isWorking = day !== 0; // Sunday off
        await client.query(
          `INSERT INTO barber_availability (id, barber_id, day_of_week, is_working, start_time, end_time, break_start, break_end)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id(), barber.id, day, isWorking, '09:00', '18:00', isWorking ? '12:30' : null, isWorking ? '13:30' : null]
        );
      }
    }
    console.log('   Mon-Sat 09:00-18:00 (break 12:30-13:30), Sunday off');

    // ── 4. BARBER TIME OFF ────────────────────────────────────────
    console.log('🏖️  Seeding barber time off...');
    const now = new Date();
    const nextWeek = new Date(now);
    nextWeek.setDate(now.getDate() + 10);
    await client.query(
      `INSERT INTO barber_time_off (id, barber_id, date, reason)
       VALUES ($1, $2, $3, $4)`,
      [id(), BARBERS[0].id, nextWeek.toISOString().slice(0, 10), 'Personal day']
    );
    console.log(`   ${BARBERS[0].name}: off on ${nextWeek.toISOString().slice(0, 10)}`);

    // ── 5. APPOINTMENTS (last 30 days + some upcoming) ────────────
    console.log('📆 Seeding appointments...');
    const allServices = [...SERVICES[BARBERS[0].id], ...SERVICES[BARBERS[1].id]];
    const timeSlots = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
                        '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00'];
    const dayWeights = [0.2, 0.5, 0.6, 0.7, 0.8, 1.0, 0.9]; // Sun..Sat

    let apptCount = 0;
    const completedAppointments = []; // track {apptId, barber, client, service, dateStr, time}
    const allAppointmentIds = []; // track all inserted appointment IDs

    // --- Past appointments (last 30 days) ---
    for (let offset = 30; offset >= 0; offset--) {
      const date = new Date(now);
      date.setDate(now.getDate() - offset);
      if (date.getDay() === 0) continue; // skip Sundays
      const dateStr = date.toISOString().slice(0, 10);
      const dow = date.getDay();
      const weight = dayWeights[dow];
      const count = Math.max(1, Math.round((rng(1, 5) * weight)));

      const shuffledTimes = [...timeSlots].sort(() => Math.random() - 0.5);

      for (let j = 0; j < Math.min(count, shuffledTimes.length); j++) {
        const barber = pick(BARBERS);
        const barberServices = SERVICES[barber.id];
        const service = pick(barberServices);
        const client_ = pick(CLIENTS);
        const time = shuffledTimes[j];

        // 85% completed, 10% cancelled, 5% no-show-ish
        const statusRoll = Math.random();
        const status = statusRoll > 0.15 ? 'completed' : statusRoll > 0.05 ? 'cancelled' : 'completed';

        const apptId = id();
        await client.query(
          `INSERT INTO appointments (
            id, client_id, barber_id, service_id, service_name, service_price,
            date, time, duration_minutes, status, booking_source, is_walkin
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [apptId, client_.id, barber.id, service.id, service.name, service.price,
           dateStr, time, service.duration_minutes, status,
           Math.random() > 0.8 ? 'walkin' : 'client',
           Math.random() > 0.85]
        );
        apptCount++;
        allAppointmentIds.push(apptId);

        if (status === 'completed') {
          completedAppointments.push({ apptId, barber, client: client_, service, dateStr, time });
        }
      }
    }

    // --- Upcoming appointments (next 7 days) ---
    for (let offset = 1; offset <= 7; offset++) {
      const date = new Date(now);
      date.setDate(now.getDate() + offset);
      if (date.getDay() === 0) continue;
      const dateStr = date.toISOString().slice(0, 10);
      const count = rng(1, 4);
      const shuffledTimes = [...timeSlots].sort(() => Math.random() - 0.5);

      for (let j = 0; j < Math.min(count, shuffledTimes.length); j++) {
        const barber = pick(BARBERS);
        const service = pick(SERVICES[barber.id]);
        const client_ = pick(CLIENTS);
        const time = shuffledTimes[j];
        const status = pick(['pending', 'pending', 'confirmed']);

        const apptId2 = id();
        await client.query(
          `INSERT INTO appointments (
            id, client_id, barber_id, service_id, service_name, service_price,
            date, time, duration_minutes, status, booking_source, is_walkin
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [apptId2, client_.id, barber.id, service.id, service.name, service.price,
           dateStr, time, service.duration_minutes, status, 'client', false]
        );
        apptCount++;
        allAppointmentIds.push(apptId2);
      }
    }
    console.log(`   ${apptCount} appointments (past + upcoming)`);

    // ── 6. CONVERSATIONS & MESSAGES ───────────────────────────────
    console.log('💬 Seeding conversations & messages...');
    let msgCount = 0;
    let convoCount = 0;

    // A few client<->barber conversations
    const sampleClients = pickN(CLIENTS, 4);
    for (const client_ of sampleClients) {
      const barber = pick(BARBERS);
      const convoId = id();
      const msgs = [
        { from: client_.id, to: barber.id, text: 'Hi! Do you have any slots this week?' },
        { from: barber.id, to: client_.id, text: 'Hey! Yes, I have Thursday at 10:00 available.' },
        { from: client_.id, to: barber.id, text: 'Perfect, I\'ll book that. Thanks!' },
      ];

      const lastMsg = msgs[msgs.length - 1];
      await client.query(
        `INSERT INTO conversations (id, user1_id, user2_id, last_message, last_message_at)
         VALUES ($1, $2, $3, $4, NOW())`,
        [convoId, client_.id, barber.id, lastMsg.text]
      );
      convoCount++;

      for (const m of msgs) {
        await client.query(
          `INSERT INTO messages (id, conversation_id, sender_id, receiver_id, content, is_read)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id(), convoId, m.from, m.to, m.text, Math.random() > 0.3]
        );
        msgCount++;
      }
    }

    // A client<->client conversation (if supported)
    if (CLIENTS.length >= 2) {
      const convoId = id();
      await client.query(
        `INSERT INTO conversations (id, user1_id, user2_id, last_message, last_message_at)
         VALUES ($1, $2, $3, $4, NOW())`,
        [convoId, CLIENTS[0].id, CLIENTS[1].id, 'See you there!']
      );
      convoCount++;
      await client.query(
        `INSERT INTO messages (id, conversation_id, sender_id, receiver_id, content, is_read)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id(), convoId, CLIENTS[0].id, CLIENTS[1].id, 'Hey, are you going tomorrow?', true]
      );
      await client.query(
        `INSERT INTO messages (id, conversation_id, sender_id, receiver_id, content, is_read)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id(), convoId, CLIENTS[1].id, CLIENTS[0].id, 'See you there!', true]
      );
      msgCount += 2;
    }
    console.log(`   ${convoCount} conversations, ${msgCount} messages`);

    // ── 7. CREDIBILITY ────────────────────────────────────────────
    console.log('🎯 Seeding credibility scores...');
    for (const client_ of CLIENTS) {
      const completed = rng(5, 30);
      const noShows = rng(0, 3);
      const cancellations = rng(0, 5);
      const streak = rng(0, completed);
      const score = Math.max(10, Math.min(100, 50 + completed * 3 - noShows * 15 - cancellations * 8));

      await client.query(
        `INSERT INTO credibility (id, client_id, score, total_completed, total_no_shows, total_cancellations, current_streak)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id(), client_.id, score, completed, noShows, cancellations, streak]
      );
    }
    console.log(`   ${CLIENTS.length} credibility records`);

    // ── 8. LOYALTY ────────────────────────────────────────────────
    console.log('🪙 Seeding loyalty...');
    const tierThresholds = [
      { tier: 'Bronze', min: 0 },
      { tier: 'Silver', min: 100 },
      { tier: 'Gold', min: 200 },
      { tier: 'Platinum', min: 500 },
    ];

    for (const client_ of CLIENTS) {
      const points = rng(0, 350);
      const tier = [...tierThresholds].reverse().find((t) => points >= t.min).tier;

      await client.query(
        `INSERT INTO loyalty (id, client_id, points, tier)
         VALUES ($1, $2, $3, $4)`,
        [id(), client_.id, points, tier]
      );
    }
    console.log(`   ${CLIENTS.length} loyalty records`);

    // ── 9. REVIEWS ────────────────────────────────────────────────
    console.log('⭐ Seeding reviews...');
    const reviewComments = [
      'Great service, very professional!',
      'Always a pleasure coming here.',
      'Best haircut I\'ve had in a while.',
      'Friendly staff, clean shop.',
      'Will definitely come back.',
      'Solid work, exactly what I asked for.',
      'A bit pricey but worth it.',
      'Amazing fade, highly recommend.',
      'Quick and efficient, loved it!',
      'First time here, very impressed.',
    ];

    let reviewCount = 0;
    const reviewableAppts = pickN(completedAppointments, Math.min(25, completedAppointments.length));
    for (const appt of reviewableAppts) {
      await client.query(
        `INSERT INTO reviews (id, appointment_id, client_id, barber_id, service_id, rating, service_rating, comment)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id(), appt.apptId, appt.client.id, appt.barber.id, appt.service.id,
         rng(3, 5), rng(3, 5), pick(reviewComments)]
      );
      reviewCount++;
    }
    console.log(`   ${reviewCount} reviews`);

    // ── 10. WAITING LIST ──────────────────────────────────────────
    console.log('⏳ Seeding waiting list...');
    let waitCount = 0;
    for (let i = 0; i < 5; i++) {
      const client_ = pick(CLIENTS);
      const barber = pick(BARBERS);
      const preferredDate = new Date(now);
      preferredDate.setDate(now.getDate() + rng(1, 14));
      const preferredDateStr = preferredDate.toISOString().slice(0, 10);

      await client.query(
        `INSERT INTO waiting_list (id, client_id, barber_id, preferred_date, preferred_time, service_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id(), client_.id, barber.id, preferredDateStr, pick(timeSlots),
         pick(SERVICES[barber.id]).id, pick(['waiting', 'waiting', 'offered'])]
      );
      waitCount++;
    }
    console.log(`   ${waitCount} waiting list entries`);

    // ── 11. NOTIFICATIONS ─────────────────────────────────────────
    console.log('🔔 Seeding notifications...');
    const notifTemplates = [
      { title: 'Appointment Confirmed', message: 'Your appointment for {service} has been confirmed.', type: 'appointment' },
      { title: 'Booking Reminder', message: 'You have an appointment tomorrow at {time}.', type: 'reminder' },
      { title: 'Appointment Cancelled', message: 'Your appointment on {date} has been cancelled.', type: 'appointment' },
      { title: 'New Review', message: 'You received a new 5-star review!', type: 'review' },
      { title: 'Loyalty Points Earned', message: 'You earned 10 loyalty points for your visit!', type: 'loyalty' },
      { title: 'Special Offer', message: 'Get 20% off your next haircut this weekend!', type: 'promotion' },
      { title: 'New Message', message: 'You have a new message from Ahmed.', type: 'message' },
      { title: 'Check-in Available', message: 'Your appointment is in 30 minutes. Tap to check in.', type: 'checkin' },
    ];

    let notifCount = 0;
    for (const user of [...BARBERS, ...CLIENTS]) {
      const count = rng(2, 5);
      for (let i = 0; i < count; i++) {
        const tmpl = pick(notifTemplates);
        const service = pick(allServices);
        const message = tmpl.message
          .replace('{service}', service.name)
          .replace('{time}', pick(timeSlots))
          .replace('{date}', new Date(now.getTime() - rng(1, 7) * 86400000).toISOString().slice(0, 10));

        await client.query(
          `INSERT INTO notifications (id, user_id, title, message, type, is_read)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id(), user.id, tmpl.title, message, tmpl.type, Math.random() > 0.4]
        );
        notifCount++;
      }
    }
    console.log(`   ${notifCount} notifications`);

    // ── 12. SHOP SETTINGS ─────────────────────────────────────────
    console.log('⚙️  Seeding shop settings...');
    await client.query(
      `INSERT INTO shop_settings (id, shop_name, address, phone, email, working_hours, timezone, loyalty_enabled, credibility_enabled)
       VALUES (1, 'Nahali Coiff', 'Avenue Habib Bourguiba, Tunis', '+21671000000', 'info@nahali.tn',
               '{"monday":"09:00-18:00","tuesday":"09:00-18:00","wednesday":"09:00-18:00","thursday":"09:00-18:00","friday":"09:00-18:00","saturday":"09:00-16:00","sunday":"closed"}',
               'Africa/Tunis', true, true)
       ON CONFLICT (id) DO UPDATE SET
         shop_name = EXCLUDED.shop_name,
         address = EXCLUDED.address,
         phone = EXCLUDED.phone,
         email = EXCLUDED.email,
         working_hours = EXCLUDED.working_hours`
    );
    console.log('   Shop settings configured');

    // ── 13. LOYALTY REWARDS ───────────────────────────────────────
    console.log('🎁 Seeding loyalty rewards...');
    const rewards = [
      { name: '10% Discount', description: 'Get 10% off your next service', points_required: 100, reward_type: 'discount', value: '10%' },
      { name: 'Free Haircut', description: 'Get one free haircut', points_required: 500, reward_type: 'free_service', value: 'Free Haircut' },
      { name: 'Free Beard Trim', description: 'Get a free beard trim', points_required: 250, reward_type: 'free_service', value: 'Free Beard Trim' },
      { name: 'Free Hot Towel Shave', description: 'Complimentary hot towel shave', points_required: 350, reward_type: 'free_service', value: 'Free Hot Towel Shave' },
      { name: '20% Discount', description: 'Get 20% off your next combo', points_required: 300, reward_type: 'discount', value: '20%' },
      { name: 'Premium Product Gift', description: 'Free premium hair product', points_required: 400, reward_type: 'gift', value: 'Premium Hair Product' },
    ];
    for (const r of rewards) {
      await client.query(
        `INSERT INTO loyalty_rewards (id, name, description, points_required, reward_type, value, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, true)`,
        [id(), r.name, r.description, r.points_required, r.reward_type, r.value]
      );
    }
    console.log(`   ${rewards.length} loyalty rewards`);

    await client.query('COMMIT');

    // ── SUMMARY ───────────────────────────────────────────────────
    console.log('\n✅ Seed complete!');
    console.log('─────────────────────────────────────');
    console.log(`👤 Users:       ${allUsers.length} (1 owner, ${BARBERS.length} barbers, ${CLIENTS.length} clients)`);
    console.log(`💇 Services:    ${serviceCount}`);
    console.log(`📆 Appointments: ${apptCount}`);
    console.log(`💬 Messages:    ${msgCount} in ${convoCount} conversations`);
    console.log(`⭐ Reviews:     ${reviewCount}`);
    console.log(`🎯 Credibility: ${CLIENTS.length} records`);
    console.log(`🪙 Loyalty:     ${CLIENTS.length} records`);
    console.log(`⏳ Waiting:     ${waitCount} entries`);
    console.log(`🔔 Notifications: ${notifCount}`);
    console.log('─────────────────────────────────────');
    console.log('\n📋 TEST ACCOUNTS (all passwords: test1234):');
    console.log(`   Owner:   ${OWNER.email}`);
    console.log(`   Barbers: ${BARBERS.map((b) => b.email).join(', ')}`);
    console.log(`   Clients: ${CLIENTS.map((c) => c.email).join(', ')}`);
    console.log('');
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
