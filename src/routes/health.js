// src/routes/health.js
// Health route — public liveness probe.

const express = require('express');
const { version } = require('../../package.json');

const router = express.Router();

// =============================================
// GET /api/health and /api/v1/health
// Liveness check for load balancers and monitoring: the process answers, its
// version, and how long it has been up. Deliberately does NOT touch the
// database — a probe must stay cheap enough to poll every few seconds, and a
// slow or stalled pool is diagnosed by the DB's own checks rather than by this
// endpoint hanging with it.
// =============================================
router.get('/', (req, res) => {
  res.json({
    success: true,
    data: {
      status: 'ok',
      version,
      uptime_seconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});

module.exports = router;
