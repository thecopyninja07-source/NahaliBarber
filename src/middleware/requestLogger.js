// src/middleware/requestLogger.js
// One clean line per request: +0s ✓ GET /api/v1/auth/me → 200 (12ms)

const { createLogger, redactUrl } = require('../utils/logger');

const log = createLogger('HTTP');

// Fields to strip from request bodies
const REDACT = ['password', 'password_hash', 'token', 'secret'];

function sanitize(body) {
  if (!body || typeof body !== 'object') return undefined;
  const clean = { ...body };
  for (const key of Object.keys(clean)) {
    if (REDACT.some(f => key.toLowerCase().includes(f))) {
      clean[key] = '***';
    }
  }
  return clean;
}

function requestLogger(req, res, next) {
  const start = Date.now();

  // Capture res.json to log after response
  const originalJson = res.json.bind(res);
  res.json = function (body) {
    const ms = Date.now() - start;
    const status = res.statusCode;
    const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';

    const msg = `${req.method} ${redactUrl(req.originalUrl || req.url)} → ${status} (${ms}ms)`;

    // Only log extra details for errors
    if (status >= 400 && body?.message) {
      log[level](msg, body.message);
    } else {
      log[level](msg);
    }

    return originalJson(body);
  };

  next();
}

module.exports = { requestLogger };
