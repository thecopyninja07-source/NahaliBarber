// src/config/database.js
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: parseInt(process.env.DB_POOL_MAX || '10', 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 30000,
  keepAlive: true,
  family: 4,
});

// An idle client can emit an error (network blip, pooler restart). Without a
// listener pg re-throws it as an uncaught exception and the process exits.
pool.on('error', (err) => {
  console.error('⚠️  Idle database client error:', err.message);
});

// ── Warm the pool (first connection is always slow due to network) ──
let poolReady = false;
const poolReadyPromise = (async () => {
  try {
    const client = await pool.connect();
    await client.query('SELECT 1');
    client.release();
    poolReady = true;
    console.log('✅ Database connected');
  } catch (err) {
    console.error('❌ Database connection failed:', err.message);
  }
})();

// ── Run migrations AFTER pool is warm (non-blocking, no deadlock) ──
async function runMigrations() {
  await poolReadyPromise;
  if (!poolReady) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query("CREATE TABLE IF NOT EXISTS push_subscriptions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, endpoint TEXT NOT NULL, keys_auth TEXT NOT NULL, keys_p256dh TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, endpoint))");
    await client.query("ALTER TABLE credibility ADD COLUMN IF NOT EXISTS current_streak INTEGER DEFAULT 0");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS check_in_sent_at TIMESTAMP");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS barber_notified_at TIMESTAMP");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminders_sent TEXT DEFAULT ''");
    await client.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS locale TEXT DEFAULT 'en'");
    await client.query("ALTER TABLE waiting_list ADD COLUMN IF NOT EXISTS offer_expires_at TIMESTAMPTZ");
    await client.query("ALTER TABLE waiting_list ADD COLUMN IF NOT EXISTS offer_count INTEGER DEFAULT 0");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS offer_expires_at TIMESTAMPTZ");

    // Reschedule proposals: a barber's new time is offered, not imposed. The
    // agreed slot stays in `date`/`time` (the appointment never moves on its
    // own); the proposal lives alongside it and holds the slot it proposes.
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS proposed_date DATE");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS proposed_time TIME");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS proposal_expires_at TIMESTAMPTZ");
    await client.query("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS proposal_by UUID");
    // Looked up on every availability check for the day, so it needs an index.
    await client.query("CREATE INDEX IF NOT EXISTS idx_appointments_proposal ON appointments (barber_id, proposed_date) WHERE proposed_time IS NOT NULL");
    await client.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_slot_unique ON appointments (barber_id, date, time) WHERE status != 'cancelled'");

    // Client-side error reports (from frontend error boundaries)
    await client.query(`CREATE TABLE IF NOT EXISTS client_errors (
      id SERIAL PRIMARY KEY,
      message TEXT,
      stack TEXT,
      digest TEXT,
      component_stack TEXT,
      url TEXT,
      user_agent TEXT,
      user_id UUID,
      user_role TEXT,
      client_timestamp TIMESTAMPTZ,
      severity TEXT DEFAULT 'error',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);

    // What failed: 'client' (the page itself crashed) or 'api' (a request it
    // made came back 5xx/429 or never arrived). Lets the owner tell an app bug
    // from a backend outage at a glance.
    await client.query("ALTER TABLE client_errors ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'client'");
    // Every stats query on that table is time-windowed.
    await client.query('CREATE INDEX IF NOT EXISTS idx_client_errors_created_at ON client_errors (created_at DESC)');

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Migration failed:', err.message);
  } finally {
    client.release();
  }
}

runMigrations();

// ── Query wrapper: retries a lost connection once, logs slow queries ──
//
// The pooler reaps idle sockets and restarts nodes without warning, so a query
// occasionally dies on a connection that was fine a second ago. That is a
// transient fault, not a bad statement: one retry on a fresh pooled connection
// recovers it, and it is exactly the case where the user should never have seen
// an error at all.
//
// Only socket/SQLSTATE-class connection failures are retried (see dbErrors.js),
// so a genuine SQL error is never run twice. A retried write is the one
// judgement call: if the connection died before the server acknowledged the
// COMMIT the statement never happened, and if it died after, the retry hits the
// same unique index the booking race already depends on (or is naturally
// idempotent, like the sweeps). Retrying once is worth that; retrying twice is
// not, so there is no loop.
const { isTransientConnectionError } = require('../utils/dbErrors');
const DB_RETRY_DELAY_MS = parseInt(process.env.DB_RETRY_DELAY_MS || '', 10) || 150;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const query = async (text, params) => {
  const start = Date.now();
  let result;
  try {
    result = await pool.query(text, params);
  } catch (err) {
    if (!isTransientConnectionError(err)) throw err;
    const clean = text.replace(/\s+/g, ' ').trim().substring(0, 80);
    console.warn(`🔁 Database connection lost, retrying once (${err.message}) — ${clean}`);
    await sleep(DB_RETRY_DELAY_MS);
    result = await pool.query(text, params);
  }
  const duration = Date.now() - start;
  if (duration > 500) {
    const clean = text.replace(/\s+/g, ' ').trim().substring(0, 100);
    console.warn(`🐌 SLOW QUERY (${duration}ms): ${clean}`);
  }
  return result;
};

module.exports = { pool, query };
