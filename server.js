// server.js - Complete entry point
// Nahali Coiff Backend Server

// Override console methods to add timestamps + level labels globally
require('./src/utils/consoleOverride');

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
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

// Import waiting list sweep (expires offers, releases holds)
const { sweepExpiredOffers } = require('./src/services/waitingListService');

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
app.use(
  cors(
    corsOrigins.length > 0
      ? { origin: corsOrigins, credentials: true }
      : undefined
  )
);

// Security headers
app.use(helmet({
  contentSecurityPolicy: false, // Allow inline scripts (PWA, Next.js)
  crossOriginEmbedderPolicy: false,
}));

// Rate limiting — login/register: 20 requests per 15 min per IP
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, error: 'Too many attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// General API rate limit: 100 requests per minute
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  message: { success: false, error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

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

const CRON_EXTERNAL = process.env.RUN_CRON === 'external';
if (CRON_EXTERNAL) {
  console.log('⏰ In-process scheduler disabled (RUN_CRON=external — cron-job.org calls /api/v1/cron/run)');
} else {
  cron.schedule('* * * * *', () => {
    sendReminders();
    sweepExpiredOffers();
  });
  console.log('⏰ Reminder scheduler started (runs every minute)');
}

// =============================================
// ✅ PUBLIC ROUTES - NO AUTH REQUIRED
// =============================================

// Health check
app.get('/health', async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({
      status: 'healthy',
      database: 'connected',
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      database: 'disconnected',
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
  try {
    // Same work as the in-process scheduler (both idempotent).
    await Promise.all([sendReminders(), sweepExpiredOffers()]);
    res.json({ ok: true, ran: 'reminders+offers', at: new Date().toISOString() });
  } catch (error) {
    console.error('❌ External cron run error:', error.message);
    res.status(500).json({ ok: false, error: error.message });
  }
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

// Real-time events (SSE) — streamed data-change notifications
const realtime = require('./src/services/realtime');
app.get('/api/v1/events', realtime.handleSSE);
app.get('/api/events', realtime.handleSSE);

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

app.get('/api/credibility/:clientId', authenticate, async (req, res) => {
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

app.get('/api/v1/credibility/:clientId', authenticate, async (req, res) => {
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

app.get('/api/loyalty/:clientId', authenticate, async (req, res) => {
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

app.get('/api/v1/loyalty/:clientId', authenticate, async (req, res) => {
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

// Client-side error reports
app.use('/api/errors', clientErrorRoutes);
app.use('/api/v1/errors', clientErrorRoutes);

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

module.exports = app;