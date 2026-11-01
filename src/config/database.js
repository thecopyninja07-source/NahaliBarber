// src/config/database.js
const { Pool, types } = require('pg');

// ── Timestamp reading: `timestamp without time zone` means UTC ──
//
// Every connection this app opens runs in UTC (the pooler's default), so the
// TIMESTAMP columns — created_at, updated_at, check_in_sent_at… — hold UTC
// wall-clock values. node-postgres, however, parses `timestamp without time
// zone` as the PROCESS's local time. This process runs with TZ=Africa/Tunis
// (see config/timezone.js), so a stored 06:34 was read back as 05:34Z: every
// such timestamp the API returned was one hour early, and the browser
// faithfully rendered it an hour behind. The storage convention is UTC, so
// read it back as UTC — no stored value is rewritten, and no display code
// needs to know about it.
types.setTypeParser(1114, (value) =>
  value === null ? null : new Date(`${value.replace(' ', 'T')}Z`)
);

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
    // Session revocation: a JWT's `tv` claim must equal this column, so bumping
    // it (password change, deactivation) invalidates every JWT issued before
    // the bump. Existing rows default to 0, and old tokens without `tv` stay
    // valid only while the column is 0 (see utils/tokenVersion.js).
    await client.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0");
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

    // This table is written by unauthenticated browsers (POST /api/v1/errors)
    // and PostgREST exposes every table in `public` to Supabase's anon key.
    // Without RLS that key could read the whole fault log: stacks, page URLs,
    // user ids. The API only ever reaches this table through `pg` as the table
    // owner, which RLS does not apply to, so the lock costs the app nothing —
    // and no policies are needed, because nothing should query it over REST.
    await client.query('ALTER TABLE client_errors ENABLE ROW LEVEL SECURITY');

    // What failed: 'client' (the page itself crashed) or 'api' (a request it
    // made came back 5xx/429 or never arrived). Lets the owner tell an app bug
    // from a backend outage at a glance.
    await client.query("ALTER TABLE client_errors ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'client'");
    // WHERE it came from: the owner's own machine or the deployed site. Both
    // servers write to this one table (local `npm start` and Render share the
    // DATABASE_URL), so without this column a laptop fault and a customer fault
    // are the same kind of row. See utils/errorEnvironment.js for how a value
    // is decided; existing rows are backfilled below, and rows whose address
    // cannot say (a backend recorder row stores a route shape, not an address)
    // stay 'unknown' rather than being guessed at.
    await client.query("ALTER TABLE client_errors ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'unknown'");
    // One-time, idempotent backfill of the rows that predate the column, from
    // the address they stored. Conditions mirror environmentFromUrl(): a
    // loopback/private host is the owner's machine, any other host is live. A
    // route shape matches neither and is left 'unknown'. After the first boot
    // this updates nothing.
    await client.query(`UPDATE client_errors SET environment = 'development'
      WHERE environment = 'unknown'
        AND (url ILIKE 'http://localhost%' OR url ILIKE 'https://localhost%'
          OR url ILIKE '%://127.0.0.1%' OR url ILIKE '%://[::1]%' OR url ILIKE '%://::1%'
          OR url ~* '://10\\.[0-9]+\\.[0-9]+\\.[0-9]+'
          OR url ~* '://192\\.168\\.[0-9]+\\.[0-9]+'
          OR url ~* '://172\\.(1[6-9]|2[0-9]|3[01])\\.[0-9]+\\.[0-9]+'
          OR url ~* '://169\\.254\\.[0-9]+\\.[0-9]+')
    `);
    await client.query(`UPDATE client_errors SET environment = 'production'
      WHERE environment = 'unknown' AND url ~* '^https?://[^/[:space:]]+'
    `);
    // Every stats query on that table is time-windowed.
    await client.query('CREATE INDEX IF NOT EXISTS idx_client_errors_created_at ON client_errors (created_at DESC)');

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Migration failed:', err.message);
  } finally {
    client.release();
  }

  // ── Overlap guard: the database refuses two live appointments that overlap ──
  //
  // `idx_appointments_slot_unique` only refuses an IDENTICAL start time; two
  // requests for different start times whose windows overlap (10:00–11:00 and
  // 10:30–11:30) both passed every read-then-write check and both got written.
  // Availability is read before the write in every booking path, so no amount
  // of care in the route can close that window — the database has to be the one
  // that decides.
  //
  // `btree_gist` gives a GiST index the `=` operator for the uuid, so one index
  // can say "same barber AND overlapping window". `date + time` is the
  // timestamp the window starts at and `duration_minutes * interval '1 minute'`
  // is how long it runs; half-open ranges keep back-to-back appointments
  // (10:00–11:00 then 11:00–12:00) sellable.
  //
  // The predicate is deliberate: pending/confirmed are the rows that can still
  // be served, and holds (waiting_offer / walkin_hold) are pending rows, so
  // they block too. Cancelled rows are free by definition; completed rows are
  // history — a few seeded ones already overlap each other from before the
  // guard existed, and they can never be re-served.
  //
  // Runs in its OWN transaction: if the extension or the constraint cannot be
  // created on this database, the migrations above must still stand and the app
  // must still boot with the old (unique-index-only) guard. To undo the guard:
  // ALTER TABLE appointments DROP CONSTRAINT appointments_no_overlap.
  const overlapClient = await pool.connect();
  try {
    await overlapClient.query('BEGIN');
    await overlapClient.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
    await overlapClient.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_no_overlap') THEN
          ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap
            EXCLUDE USING gist (
              barber_id WITH =,
              tsrange(date + time, date + time + duration_minutes * interval '1 minute') WITH &&
            ) WHERE (status IN ('pending', 'confirmed'));
        END IF;
      END $$;
    `);
    await overlapClient.query('COMMIT');
    console.log('✅ Overlap guard active (appointments_no_overlap)');
  } catch (err) {
    await overlapClient.query('ROLLBACK').catch(() => {});
    console.error('❌ Overlap guard migration failed:', err.message);
  } finally {
    overlapClient.release();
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
//
// A deadlock (40P01) is retried once as well, for a different reason: Postgres
// aborted the statement after a lock cycle (concurrent writes tripping the
// `appointments_no_overlap` exclusion check), and the statement was rolled back
// whole — it wrote nothing. Re-running it is therefore safe, and it either wins
// or loses cleanly (23P01/23505 → 409). This only holds for a STANDALONE
// statement: this wrapper always runs one statement per pooled query, so it is
// never inside an explicit transaction (begun via `pool.connect()` + BEGIN, as
// the migrations do). Never use `query()` after a manual BEGIN — an aborted
// transaction must be retried as a unit, which this wrapper cannot do.
//
// A driver rejection carrying neither a message nor a code (`isSilentConnection
// Failure`) takes the same path as a named connection loss: the pooler closed a
// socket without saying why, and a statement error can never look like that. If
// the retry fails too, the failure is given a reason before it is thrown
// (`describeConnectionLoss`) — routes build their 500 body out of
// `error.message`, and 'Failed to get unread count: ' with nothing after the
// colon is a row the owner can do nothing with.
const {
  isTransientConnectionError,
  isSilentConnectionFailure,
  describeConnectionLoss,
  isDeadlock,
  retryOnDeadlock,
} = require('../utils/dbErrors');
const DB_RETRY_DELAY_MS = parseInt(process.env.DB_RETRY_DELAY_MS || '', 10) || 150;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const query = async (text, params) => {
  const start = Date.now();
  let result;
  try {
    result = await pool.query(text, params);
  } catch (err) {
    if (isDeadlock(err)) {
      const clean = text.replace(/\s+/g, ' ').trim().substring(0, 80);
      result = await retryOnDeadlock(() => pool.query(text, params), { label: clean });
    } else if (isTransientConnectionError(err) || isSilentConnectionFailure(err)) {
      const clean = text.replace(/\s+/g, ' ').trim().substring(0, 80);
      // The reason-less variant is named when it is logged, so the operator
      // sees a connection loss rather than an empty console line.
      const reason = String(err.message || '').trim() || 'no detail from the driver';
      console.warn(`🔁 Database connection lost, retrying once (${reason}) — ${clean}`);
      await sleep(DB_RETRY_DELAY_MS);
      try {
        result = await pool.query(text, params);
      } catch (retryErr) {
        // Still down. Give the failure a reason before the route turns it into
        // a body — the reason-less case is exactly what produced rows reading
        // `Failed to get unread count: ` with nothing after the colon.
        throw describeConnectionLoss(retryErr);
      }
    } else {
      throw err;
    }
  }
  const duration = Date.now() - start;
  if (duration > 500) {
    const clean = text.replace(/\s+/g, ' ').trim().substring(0, 100);
    console.warn(`🐌 SLOW QUERY (${duration}ms): ${clean}`);
  }
  return result;
};

// ── Overlap-guard status: does THIS database actually have the guard? ──
// The migration above is deliberately best-effort — it logs and moves on so
// the app can boot on a database that cannot install the extension. The cost
// of that safety is that a failed guard is invisible after boot, which is
// exactly how the double-booking bug went unnoticed in the first place. This
// reads the catalog so /health can report it as a fact instead of a log line
// someone has to remember.
//
// Catalog reads only (no table scan) and safe on an empty database:
// `to_regclass` returns NULL when the table does not exist instead of throwing.
async function overlapGuardStatus() {
  const { rows } = await query(`
    SELECT
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'appointments_no_overlap'
          AND contype = 'x'
          AND conrelid = to_regclass('public.appointments')
      ) AS installed,
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') AS extension_installed
  `);
  const row = rows[0] || {};
  const installed = row.installed === true;
  return {
    status: installed ? 'active' : 'missing',
    constraint: 'appointments_no_overlap',
    extension: 'btree_gist',
    // The constraint cannot outlive the extension (dropping it CASCADEs), so
    // these agree in practice; the pair is reported to make drift diagnosable.
    extensionInstalled: row.extension_installed === true,
    // `missing` means two overlapping live appointments for the same barber can
    // be written again (the exact bug the constraint closes). See
    // docs/OVERLAP-GUARD.md for the migration and rollback steps.
  };
}

module.exports = { pool, query, overlapGuardStatus };
