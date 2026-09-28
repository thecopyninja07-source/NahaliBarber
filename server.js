// server.js - Complete entry point
// Nahali Coiff Backend Server

// Override console methods to add timestamps + level labels globally
require('./src/utils/consoleOverride');

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');
const { v4: uuidv4 } = require('uuid');
const cron = require('node-cron');
const path = require('path'); // ✅ ADDED for file uploads

// Load environment variables
dotenv.config();

// Import database connection
const { query } = require('./src/config/database');

// Import authentication middleware
const { authenticate } = require('./src/middleware/auth');
const { requireUuid } = require('./src/middleware/validateUuid');

// Import request logger
const { requestLogger } = require('./src/middleware/requestLogger');
const { createLogger } = require('./src/utils/logger');
const log = createLogger('SERVER');

// Import routes
const authRoutes = require('./src/routes/auth');
const barberRoutes = require('./src/routes/barbers');
const serviceRoutes = require('./src/routes/services');
const appointmentRoutes = require('./src/routes/appointments');
const waitingListRoutes = require('./src/routes/waitingList');
const messageRoutes = require('./src/routes/messages');
const notificationRoutes = require('./src/routes/notifications');
const ownerRoutes = require('./src/routes/owner');
const shopRoutes = require('./src/routes/shop');
const pushRoutes = require('./src/routes/push');
const userRoutes = require('./src/routes/users');
const reviewRoutes = require('./src/routes/reviews');
const loyaltyRoutes = require('./src/routes/loyalty');
const clientErrorRoutes = require('./src/routes/errors');

// Import reminder service
const { sendReminders } = require('./src/services/reminderService');

// Scheduler heartbeat — proves the sweep job actually runs (see the watchdog below)
const schedulerState = require('./src/utils/schedulerState');

// Import waiting list sweep (expires offers, releases holds)
const { sweepExpiredOffers } = require('./src/services/waitingListService');
// Import proposal sweep (expires unanswered reschedule proposals, releasing
// the slot they were holding)
const { sweepExpiredProposals } = require('./src/services/rescheduleService');

// Import error handlers
const { errorHandler, notFound } = require('./src/middleware/errorHandler');

const app = express();
const PORT = process.env.PORT || 5000;

// =============================================
// MIDDLEWARE
// =============================================

// CORS: allow-list via CORS_ORIGIN (comma-separated). Falls back to open
// (any origin) for local development when unset.
const corsOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
// Rate-limit headers are not CORS-safelisted, so the browser cannot read them
// unless we expose them. The console uses them to show an accurate
// "try again in Ns" instead of a guessed window.
const exposedRateLimitHeaders = [
  'Retry-After',
  'RateLimit-Reset',
  'RateLimit-Remaining',
  'RateLimit-Limit',
  'RateLimit-Policy',
];
app.use(
  cors(
    corsOrigins.length > 0
      ? { origin: corsOrigins, credentials: true, exposedHeaders: exposedRateLimitHeaders }
      : { exposedHeaders: exposedRateLimitHeaders }
  )
);

// Security headers
app.use(helmet({
  contentSecurityPolicy: false, // Allow inline scripts (PWA, Next.js)
  crossOriginEmbedderPolicy: false,
}));

// =============================================
// RATE LIMITING
// =============================================

// Behind a reverse proxy (Render / Railway / nginx) req.ip is the proxy's own
// address unless we trust the forwarding header — which would put every user
// in a single bucket. TRUST_PROXY=0 disables it for a direct connection.
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

// Paths the general limiter must NOT touch. Each has its own limiter or must
// stay connected:
//   • SSE stream  — EventSource auto-reconnects on failure and every rejected
//                   retry consumes another slot, so throttling it can pin a
//                   user at the limit indefinitely
//   • login/register — owned by authLimiter
//   • client error reports — owned by errorReportLimiter; a page that is
//                   already throwing must not burn its own API budget
const UNTHROTTLED_PATHS = new Set([
  '/api/events',
  '/api/v1/events',
  '/api/auth/login',
  '/api/auth/register',
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/errors',
  '/api/v1/errors',
]);

const pathOf = (req) => (req.originalUrl || '').split('?')[0];
const isUnthrottled = (req) => UNTHROTTLED_PATHS.has(pathOf(req));

// Identify the caller by ACCOUNT where possible, so colleagues sharing one
// shop network each get their own budget instead of a single shared bucket.
// Anonymous traffic falls back to the IP — ipKeyGenerator keeps IPv6 callers
// from all sharing one /64 prefix.
const rateLimitKey = (req) => {
  const header = req.headers && req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(header.slice(7), process.env.JWT_SECRET);
      if (decoded && decoded.id) return `user:${decoded.id}`;
    } catch {
      // expired / malformed token — fall through to the IP
    }
  }
  return ipKeyGenerator(req.ip);
};

// Uniform 429: consistent JSON body plus Retry-After, and a server-side log
// line so a throttled client is visible instead of silently failing.
const rateLimited = (message) => (req, res) => {
  const resetAt = req.rateLimit && req.rateLimit.resetTime
    ? new Date(req.rateLimit.resetTime).getTime()
    : Date.now() + 60000;
  const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));

  res.setHeader('Retry-After', String(retryAfter));
  console.warn(`🚦 RATE LIMIT  ${req.method} ${pathOf(req)} → blocked, retry in ${retryAfter}s`);
  res.status(429).json({ success: false, error: message, retryAfter });
};

// Login / register: 20 attempts per 15 minutes
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimited('Too many attempts. Please try again in 15 minutes.'),
});

// General API: 200 requests per minute per account (per IP when anonymous).
// Measured usage is ~5 req/min on an idle tab and ~30 req/min while actively
// working, so this leaves roughly 6-7x headroom for a real user.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  skip: isUnthrottled,
  handler: rateLimited('Too many requests. Please slow down.'),
});

// Client error reports: public and unauthenticated by design, so keep it tight.
const errorReportLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  handler: rateLimited('Too many error reports.'),
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Response interceptor — watch every JSON answer and mirror the server faults
// (5xx, 429) into the owner's error page. Most routes answer errors inline
// with res.status(500).json(...) and never reach the global error handler, so
// without this an entire class of outages stayed invisible to monitoring.
// One hook at res.json covers every route at once — no call-site changes.
app.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const status = res.statusCode;
      if ((status >= 500 || status === 429) && !res.locals.backendRecorded) {
        res.locals.backendRecorded = true;
        const { recordBackendError } = require('./src/utils/backendMonitor');
        setImmediate(() =>
          recordBackendError({
            status,
            method: req.method,
            path: req.originalUrl,
            message: (body && (body.error || body.message)) || `HTTP ${status}`,
            stack: (body && body.stack) || null,
            severity: status === 429 ? 'warning' : 'error',
          })
        );
      }
    } catch { /* monitoring must never break the response */ }
    return originalJson(body);
  };
  next();
});

// Request/response logging — every request is logged with timing
app.use(requestLogger);

// ✅ ADDED - Serve uploaded files statically
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// =============================================
// REMINDER SCHEDULER (Runs every minute)
// Reminders fire within seconds of their due time — and appointments booked
// inside a reminder window are notified instantly via the booking route.
//
// Runs in-process by default. When deploying with an external trigger
// (cron-job.org → POST /api/v1/cron/run), set RUN_CRON=external so exactly
// ONE trigger owns the schedule. Both the loop and the endpoint are
// idempotent (reminder dedup via reminders_sent tags, offer expiry via
// timestamps), but a single owner keeps logs clean and load minimal.
// =============================================

// The three sweeps, run as one unit so every trigger is recorded the same way
// (see schedulerState.js). Idempotent by construction — reminders dedupe via
// reminders_sent, offers and proposals expire on their own timestamps — so
// running it twice in a minute is harmless.
async function runScheduledWork(source) {
  const startedAt = Date.now();
  try {
    await Promise.all([sendReminders(), sweepExpiredOffers(), sweepExpiredProposals()]);
    schedulerState.markRun({ source, durationMs: Date.now() - startedAt });
    return { ok: true };
  } catch (error) {
    console.error(`❌ Scheduled sweep failed (${source}):`, error.message);
    schedulerState.markRun({ source, durationMs: Date.now() - startedAt, error: error.message });
    return { ok: false, error: error.message };
  }
}

const CRON_EXTERNAL = process.env.RUN_CRON === 'external';
schedulerState.setMode(CRON_EXTERNAL ? 'external' : 'in-process');

if (CRON_EXTERNAL) {
  console.log('⏰ In-process scheduler disabled (RUN_CRON=external — cron-job.org calls /api/v1/cron/run)');
} else {
  cron.schedule('* * * * *', () => runScheduledWork('in-process'));
  console.log('⏰ Reminder scheduler started (runs every minute)');
}

// ── Watchdog: the external trigger is a promise nobody was checking ──
// With RUN_CRON=external the schedule lives on another machine entirely, so a
// paused cron job (an expired cron-job.org account, a changed URL, a bad
// CRON_SECRET) silently switched reminders and sweeps off. It went unnoticed for
// days — an expired proposal was still holding a slot five days later.
//
// So the app now watches its own heartbeat and covers the gap: if no real
// trigger has run for CRON_STALE_MS (default 3 minutes), it does the work
// itself and says so, loudly, in the log and in /health. This does not replace
// the external trigger — it holds the fort while the trigger is repaired, which
// is the difference between "reminders were late" and "reminders stopped
// working".
const CRON_WATCHDOG_ENABLED = process.env.CRON_WATCHDOG !== 'false';
if (CRON_EXTERNAL && CRON_WATCHDOG_ENABLED) {
  const watchdog = setInterval(async () => {
    if (!schedulerState.isStale()) return;
    const before = schedulerState.snapshot();
    console.warn(
      `⚠️  External cron looks dead (last healthy run: ${before.lastRunAt || 'never'} from ${before.lastSource || 'nobody'}) — running the sweep in-process so reminders do not stop`
    );
    await runScheduledWork('watchdog');
  }, 60 * 1000);
  watchdog.unref(); // housekeeping must not hold the process open
  console.log(`🐕 Cron watchdog armed (covers an external trigger silent for >${Math.round(schedulerState.staleAfterMs() / 1000)}s)`);
}

// ── Boot safety net ──
// Whatever happened while the process was down (deploy, crash, host reboot) is
// still going to happen: reminders that came due and offers that expired in the
// downtime are swept once at startup instead of waiting for the next tick.
setTimeout(() => {
  runScheduledWork('boot').catch(() => {});
}, 5000).unref();

// =============================================
// ✅ PUBLIC ROUTES - NO AUTH REQUIRED
// =============================================

// Health check
app.get('/health', async (req, res) => {
  const scheduler = schedulerState.snapshot();
  try {
    await query('SELECT 1');
    // The scheduler is part of "healthy": a server that answers queries but has
    // stopped sending reminders is not serving its users. `degraded` stays a 200
    // so an uptime monitor can still see the distinction in the body.
    const status = scheduler.running ? 'healthy' : 'degraded';
    res.json({
      status,
      database: 'connected',
      scheduler,
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      database: 'disconnected',
      scheduler,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// =============================================
// EXTERNAL CRON TRIGGER (cron-job.org)
// When RUN_CRON=external, cron-job.org calls this endpoint every minute
// instead of the in-process loop. It runs the exact same work (reminders +
// offer sweep). Must respond fast with a tiny body — cron-job.org aborts
// after 30s and reads at most 64 KB of output.
// Guard: CRON_SECRET via x-cron-secret header or ?token= query param.
// =============================================

async function runExternalCron(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return res.status(503).json({ ok: false, error: 'CRON_SECRET not configured' });
  }
  const provided =
    req.headers['x-cron-secret'] || req.headers['cron-secret'] || req.query.token;
  if (provided !== secret) {
    return res.status(403).json({ ok: false, error: 'Unauthorized' });
  }
  // Same work as the in-process scheduler (both idempotent).
  const outcome = await runScheduledWork('external');
  if (!outcome.ok) {
    return res.status(500).json({ ok: false, ...outcome, at: new Date().toISOString() });
  }
  res.json({ ok: true, ran: 'reminders+offers+proposals', at: new Date().toISOString() });
}

app.post('/api/v1/cron/run', runExternalCron);
app.get('/api/v1/cron/run', runExternalCron);

// Root route
app.get('/', (req, res) => {
  res.json({
    message: '🚀 Nahali Coiff Backend is running!',
    version: '1.0.0',
    status: 'ok',
    endpoints: {
      auth: '/api/auth',
      barbers: '/api/barbers',
      services: '/api/services',
      appointments: '/api/appointments',
      waitingList: '/api/waiting-list',
      messages: '/api/messages',
      notifications: '/api/notifications',
      owner: '/api/owner',
      shop: '/api/shop',
      push: '/api/push',
      users: '/api/users',
      reviews: '/api/reviews',
      loyalty: '/api/loyalty',
      cron: '/api/v1/cron/run (external trigger, CRON_SECRET)',
      health: '/health'
    },
    timestamp: new Date().toISOString()
  });
});

// =============================================
// ✅ LOYALTY REWARDS - PUBLIC (NO AUTH)
// =============================================

app.get('/api/loyalty/rewards', async (req, res) => {
  console.log('D83DDCCA Loyalty rewards endpoint called (PUBLIC)');
  try {
    const result = await query(
      'SELECT * FROM loyalty_rewards WHERE is_active = true ORDER BY points_required ASC'
    );
    res.json({ success: true, data: result.rows || [] });
  } catch (error) {
    console.error('Error fetching loyalty rewards:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/v1/loyalty/rewards', async (req, res) => {
  console.log('D83DDCCA Loyalty rewards endpoint called (PUBLIC) - v1');
  try {
    const result = await query(
      'SELECT * FROM loyalty_rewards WHERE is_active = true ORDER BY points_required ASC'
    );
    res.json({ success: true, data: result.rows || [] });
  } catch (error) {
    console.error('Error fetching loyalty rewards:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

// =============================================
// API ROUTES
// =============================================

// Real-time events (SSE) — streamed data-change notifications.
// Registered BEFORE the general limiter so a stream can never be throttled
// (see UNTHROTTLED_PATHS).
const realtime = require('./src/services/realtime');
app.get('/api/v1/events', realtime.handleSSE);
app.get('/api/events', realtime.handleSSE);

// General API throttle. Mounted once at '/api' — which also covers '/api/v1'
// because Express prefix-matches. Mounting it at both paths would count every
// v1 request twice and halve the effective limit.
app.use('/api', apiLimiter);

// Authentication — rate limiter only on POST routes (login/register)
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/v1/auth/login', authLimiter);
app.use('/api/v1/auth/register', authLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/v1/auth', authRoutes);

// Barbers
app.use('/api/barbers', barberRoutes);
app.use('/api/v1/barbers', barberRoutes);

// Services
app.use('/api/services', serviceRoutes);
app.use('/api/v1/services', serviceRoutes);

// Appointments
app.use('/api/appointments', appointmentRoutes);
app.use('/api/v1/appointments', appointmentRoutes);

// Waiting List
app.use('/api/waiting-list', waitingListRoutes.router);
app.use('/api/v1/waiting-list', waitingListRoutes.router);

// Messages
app.use('/api/messages', messageRoutes);
app.use('/api/v1/messages', messageRoutes);

// Notifications
app.use('/api/notifications', notificationRoutes.router);
app.use('/api/v1/notifications', notificationRoutes.router);

// Owner
app.use('/api/owner', ownerRoutes);
app.use('/api/v1/owner', ownerRoutes);

// Shop
app.use('/api/shop', shopRoutes);
app.use('/api/v1/shop', shopRoutes);

// Push
app.use('/api/push', pushRoutes.router);
app.use('/api/v1/push', pushRoutes.router);

// Users (management routes)
app.use('/api/users', userRoutes);
app.use('/api/v1/users', userRoutes);

// Reviews
app.use('/api/reviews', reviewRoutes);
app.use('/api/v1/reviews', reviewRoutes);

// Loyalty (rewards management)
app.use('/api/loyalty', loyaltyRoutes);
app.use('/api/v1/loyalty', loyaltyRoutes);

// =============================================
// CREDIBILITY ROUTES
// =============================================

app.get('/api/credibility/:clientId', authenticate, requireUuid('clientId', 'client ID'), async (req, res) => {
  try {
    const { clientId } = req.params;
    let result = await query('SELECT * FROM credibility WHERE client_id = $1', [clientId]);
    if (result.rows.length === 0) {
      const id = uuidv4();
      await query(
        `INSERT INTO credibility (id, client_id, score, total_completed, total_no_shows, total_cancellations)
         VALUES ($1, $2, 50, 0, 0, 0)`,
        [id, clientId]
      );
      result = await query('SELECT * FROM credibility WHERE client_id = $1', [clientId]);
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/v1/credibility/:clientId', authenticate, requireUuid('clientId', 'client ID'), async (req, res) => {
  try {
    const { clientId } = req.params;
    let result = await query('SELECT * FROM credibility WHERE client_id = $1', [clientId]);
    if (result.rows.length === 0) {
      const id = uuidv4();
      await query(
        `INSERT INTO credibility (id, client_id, score, total_completed, total_no_shows, total_cancellations)
         VALUES ($1, $2, 50, 0, 0, 0)`,
        [id, clientId]
      );
      result = await query('SELECT * FROM credibility WHERE client_id = $1', [clientId]);
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// =============================================
// LOYALTY CLIENT ROUTES
// =============================================

app.get('/api/loyalty/:clientId', authenticate, requireUuid('clientId', 'client ID'), async (req, res) => {
  try {
    const { clientId } = req.params;
    let result = await query('SELECT * FROM loyalty WHERE client_id = $1', [clientId]);
    if (result.rows.length === 0) {
      const id = uuidv4();
      await query(
        `INSERT INTO loyalty (id, client_id, points, tier)
         VALUES ($1, $2, 0, 'Bronze')`,
        [id, clientId]
      );
      result = await query('SELECT * FROM loyalty WHERE client_id = $1', [clientId]);
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/v1/loyalty/:clientId', authenticate, requireUuid('clientId', 'client ID'), async (req, res) => {
  try {
    const { clientId } = req.params;
    let result = await query('SELECT * FROM loyalty WHERE client_id = $1', [clientId]);
    if (result.rows.length === 0) {
      const id = uuidv4();
      await query(
        `INSERT INTO loyalty (id, client_id, points, tier)
         VALUES ($1, $2, 0, 'Bronze')`,
        [id, clientId]
      );
      result = await query('SELECT * FROM loyalty WHERE client_id = $1', [clientId]);
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// =============================================
// MESSAGES BARBERS ALL ROUTE
// =============================================

app.get('/api/messages/barbers/all', authenticate, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, name, email, phone, avatar_url
       FROM users 
       WHERE role = 'barber' AND is_active = true
       ORDER BY name`
    );
    res.json({ success: true, data: result.rows });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/v1/messages/barbers/all', authenticate, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, name, email, phone, avatar_url
       FROM users 
       WHERE role = 'barber' AND is_active = true
       ORDER BY name`
    );
    res.json({ success: true, data: result.rows });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Client-side error reports (own tight limit — public and unauthenticated)
app.use('/api/errors', errorReportLimiter, clientErrorRoutes);
app.use('/api/v1/errors', errorReportLimiter, clientErrorRoutes);

// =============================================
// 404 & ERROR HANDLERS
// =============================================

app.use(notFound);
app.use(errorHandler);

// =============================================
// START THE SERVER
// =============================================

const server = app.listen(PORT, () => {
console.log("Nahali Coiff Backend on port " + PORT);
});

// =============================================
// GRACEFUL SHUTDOWN
// =============================================

process.on('SIGTERM', () => {
  console.log('📴 Received SIGTERM, shutting down gracefully...');
  server.close(() => {
    console.log('✅ Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('📴 Received SIGINT, shutting down gracefully...');
  server.close(() => {
    console.log('✅ Server closed');
    process.exit(0);
  });
});

// =============================================
// SAFETY NET
//
// Node treats an unhandled promise rejection as fatal and exits. One
// un-caught `await` (a transient database timeout in a route handler, say)
// would otherwise take down the entire API. Log loudly and stay up — the
// failing request still fails, but everything else keeps serving.
// =============================================

process.on('unhandledRejection', (reason) => {
  console.error('⚠️  Unhandled promise rejection:', reason);
  // The owner's error page must hear about escapes, not just the console.
  try {
    const { recordBackendError } = require('./src/utils/backendMonitor');
    const err = reason instanceof Error ? reason : new Error(String(reason));
    recordBackendError({
      status: null,
      method: null,
      path: 'process:unhandledRejection',
      message: err.message,
      stack: err.stack,
      severity: 'fatal',
    });
  } catch { /* monitoring must never escalate the fault */ }
});

process.on('uncaughtException', (err) => {
  console.error('⚠️  Uncaught exception:', err);
  try {
    const { recordBackendError } = require('./src/utils/backendMonitor');
    recordBackendError({
      status: null,
      method: null,
      path: 'process:uncaughtException',
      message: err.message || String(err),
      stack: err.stack,
      severity: 'fatal',
    });
  } catch { /* monitoring must never escalate the fault */ }
});

module.exports = app;