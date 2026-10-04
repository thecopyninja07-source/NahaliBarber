// src/middleware/auth.js
// Authentication middleware - protects routes

const jwt = require('jsonwebtoken');
const User = require('../models/User');
const userCache = require('../utils/userCache');
const { tokenVersionAllows } = require('../utils/tokenVersion');
const { createLogger } = require('../utils/logger');
const log = createLogger('AUTH-MW');

// Transient database errors that Supabase's pooler can surface when it drops a
// connection that pg's own pool considers still valid (connection reset, pooler
// auth handshake failures, ECONNRESET, etc.). A single retry on these is safe
// because findById is read-only and idempotent.
const TRANSIENT_DB_ERRORS = new Set([
  'AggregateError',            // pg reraises multiple pool/connection errors together
  'ECONNRESET',                // underlying socket closed mid-handshake
  'PROTOCOL_CONNECTION_LOST',  // pg protocol error from a dead connection
  'PoolClosedError',
]);

function isTransientDbError(err) {
  if (!err) return false;
  if (TRANSIENT_DB_ERRORS.has(err.name)) return true;
  // pg-specific code paths seen from Supabase pooler drops
  if (err.code === 'ECONNRESET') return true;
  if (err.code === 'ERR_BAD_REQUEST' && /password must be a string/i.test(err.message)) return true;
  if (err.code === 'EPERM' && /sasl/i.test(err.message)) return true;
  // Fallback: anything whose message screams "connection" and isn't a lookup failure
  if (/connection/i.test(String(err.message)) && !/not found/i.test(String(err.message))) return true;
  return false;
}

async function findUserWithRetry(userId) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await User.findById(userId);
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isTransientDbError(err)) {
        log.warn(`AUTH-MW findById transient — retrying once: ${err.name} ${String(err).slice(0, 160)}`);
        // brief pause so a stale pooled connection has time to be replaced
        await new Promise((r) => setTimeout(r, 120));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Look up the token's user, reusing a very recent read.
 *
 * The row is stable for seconds at a time and this query is the single largest
 * cost in a request (~500 ms against the hosted pooler), so a page firing ten
 * calls paid it ten times in a row. The cache reuses a read for a few seconds
 * and collapses concurrent reads into one query; write paths invalidate.
 */
async function findUserCached(userId) {
  return userCache.lookup(userId, () => findUserWithRetry(userId));
}

/**
 * Middleware: Verify JWT token and attach user to request
 * Use this to protect routes that require authentication
 * ✅ FIXED: Added is_active check
 * ✅ FIXED: Retry transient DB errors on findById so pooler drops don't 500 the request
 */
async function authenticate(req, res, next) {
  try {
    // Get token from Authorization header
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      // No token — expected for public routes, silent
      return res.status(401).json({
        success: false,
        code: 'AUTH_REQUIRED',
        error: 'Authentication required. Please provide a valid token.'
      });
    }

    const token = authHeader.split(' ')[1];

    // Verify the token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Get user from database (with one retry on transient DB errors such as
    // Supabase pooler drops, so a stale pooled connection doesn't 500 the request)
    const user = await findUserCached(decoded.id);

    if (!user) {
      log.warn(`User not found: ${decoded.id}`);
      return res.status(401).json({
        success: false,
        code: 'USER_NOT_FOUND',
        error: 'User not found. Please login again.'
      });
    }

    // ✅ CHECK IF USER IS ACTIVE
    if (user.is_active === false) {
      log.warn(`Account deactivated: ${user.email}`);
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_DEACTIVATED',
        error: 'Your account has been deactivated. Please contact the administrator.'
      });
    }

    // Session revocation: the JWT carries the token version it was issued with
    // (`tv`). A bump — password change, deactivation — makes every older token
    // stale, and retrying can never fix that: the caller must log in again.
    // Tokens issued before this feature (no `tv`) stay valid only while the
    // account has never bumped (version 0), so deploying this does not log the
    // whole shop out.
    if (!tokenVersionAllows(user, decoded)) {
      log.warn(`Session revoked: tv=${decoded.tv ?? 'none'} vs account v${user.token_version ?? 0} (${user.email})`);
      return res.status(401).json({
        success: false,
        code: 'SESSION_REVOKED',
        error: 'Your session has ended. Please login again.'
      });
    }

    // Attach user to request object
    req.user = user;
    req.userId = user.id;
    req.userRole = user.role;
    req.userEmail = user.email;

    next();
  } catch (error) {
    log.warn(`Auth error: ${error.name} — ${error.message}`);

    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_INVALID',
        error: 'Invalid token. Please login again.'
      });
    }

    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_EXPIRED',
        error: 'Token expired. Please login again.'
      });
    }

    // Transient DB error after retry still means the request can't be served now.
    // Return 503 instead of a raw 500, and keep the stored error info off the response.
    if (isTransientDbError(error)) {
      log.error(`Auth-MW transient DB failure after retry: ${error.name} ${String(error).slice(0, 200)}`);
      return res.status(503).json({
        success: false,
        error: 'Service temporarily unavailable. Please try again in a moment.'
      });
    }

    // Anything that reaches here is a server-side fault, not a bad token.
    // Keep the detail in the log — never in the response.
    log.error(`Auth-MW unexpected failure: ${error.name} ${String(error && error.message).slice(0, 200)}`);
    res.status(500).json({
      success: false,
      error: 'Authentication failed. Please try again.'
    });
  }
}

/**
 * Middleware: Check if user has a specific role
 * Use this after authenticate() to restrict access by role
 */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required'
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}`
      });
    }

    next();
  };
}

/**
 * Middleware: Check if user is a client
 */
function requireClient(req, res, next) {
  return requireRole('client')(req, res, next);
}

/**
 * Middleware: Check if user is a barber
 */
function requireBarber(req, res, next) {
  return requireRole('barber')(req, res, next);
}

/**
 * Middleware: Check if user is an owner
 */
function requireOwner(req, res, next) {
  return requireRole('owner')(req, res, next);
}

/**
 * Middleware: Check if user is a barber or owner
 */
function requireBarberOrOwner(req, res, next) {
  return requireRole('barber', 'owner')(req, res, next);
}

/**
 * Middleware: Check if user is a client or barber
 */
function requireClientOrBarber(req, res, next) {
  return requireRole('client', 'barber')(req, res, next);
}

module.exports = {
  authenticate,
  // Exposed for tests and for ops endpoints that want cache visibility.
  userCache,
  requireRole,
  requireClient,
  requireBarber,
  requireOwner,
  requireBarberOrOwner,
  requireClientOrBarber,
};
