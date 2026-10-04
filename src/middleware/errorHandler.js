// src/middleware/errorHandler.js
// Global error handling middleware

/**
 * Global error handler middleware
 */
const { createLogger, redactUrl } = require('../utils/logger');
const {
  isTransientConnectionError,
  connectionErrorResponse,
} = require('../utils/dbErrors');
const log = createLogger('ERROR');

function errorHandler(err, req, res, next) {
  // A dropped database connection is an outage, not a bug: answer 503 with a
  // message that invites a retry instead of a 500 carrying the pooler's own
  // "Connection terminated unexpectedly". The query layer already retried once
  // by the time we get here, so reaching this point means it really was down.
  //
  // Classified BEFORE the log line on purpose: the log used to print 500 for
  // these, which is half of why a database outage looked like an app bug while
  // it was happening.
  const connectionLost = isTransientConnectionError(err);
  if (connectionLost) {
    const outage = connectionErrorResponse();
    err.statusCode = outage.status; // 503
    err.message = outage.error;
    err.databaseUnavailable = true;
  }

  // Both halves are redacted: the URL in case a credential rides a path/query
  // segment, and the message because handlers embed the path in it (the 404
  // handler does exactly that).
  const line = `${req.method} ${redactUrl(req.originalUrl)} → ${err.statusCode || 500}: ${redactUrl(err.message || '')}`;
  // A lost connection is warning-level: the app is fine, the network is not.
  if (connectionLost) log.warn(line);
  else log.error(line);

  // Default error response
  let statusCode = err.statusCode || 500;
  let errorMessage = err.message || 'Internal server error';

  // Handle specific error types
  if (err.code) {
    // PostgreSQL errors
    switch (err.code) {
      case '23505': // Unique violation
        statusCode = 409;
        errorMessage = 'Duplicate entry: ' + (err.detail || '');
        break;
      case '23P01': // Exclusion violation — two overlapping appointments
        // The overlap guard (`appointments_no_overlap`) refusing a write is a
        // normal business answer, not a server fault: without this case it
        // would fall through to a 500 and land in the owner's error feed.
        statusCode = 409;
        errorMessage = 'That time slot is already taken by another appointment';
        break;
      case '23503': // Foreign key violation
        statusCode = 400;
        errorMessage = 'Referenced record not found';
        break;
      case '23502': // Not null violation
        statusCode = 400;
        errorMessage = 'Required field is missing';
        break;
      case '22P02': // Invalid text representation
        statusCode = 400;
        errorMessage = 'Invalid data format';
        break;
      default:
        // A connection-class code must not fall back to 500: it is already
        // answered as 503 above and its message must stay the friendly one.
        if (!connectionLost) {
          statusCode = 500;
          errorMessage = 'Database error: ' + err.message;
        }
    }
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    errorMessage = 'Invalid token. Please login again.';
  }

  if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    errorMessage = 'Token expired. Please login again.';
  }

  // Validation errors (Joi)
  if (err.name === 'ValidationError') {
    statusCode = 400;
    errorMessage = err.details ? err.details[0].message : err.message;
  }

  // Multer errors (file upload)
  if (err.code === 'LIMIT_FILE_SIZE') {
    statusCode = 413;
    errorMessage = 'File too large. Maximum size is 5MB.';
  }

  if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    statusCode = 400;
    errorMessage = 'Unexpected file field';
  }

  // Mirror real server faults into the owner's error page — but only when the
  // response really is a fault. The status is read AFTER the mapping above: a
  // PG unique violation answers 409, and recording it as a 500 put phantom
  // "server faults" on the owner's page.
  //
  // `res.locals.backendRecorded` marks the failure as already filed so the
  // response interceptor (src/middleware/backendFaultMirror.js) — which
  // mirrors inline `res.status(500).json(...)` answers — does not file a
  // second row for the same failure. Without the flag one thrown 500 produced
  // two rows whenever the mapped body differed from the raw message: the
  // recorder de-duplicates by digest + message, so 'Database error: …' and the
  // original message looked like two different faults.
  if (statusCode >= 500 || statusCode === 429) {
    res.locals.backendRecorded = true;
    const { recordBackendError } = require('../utils/backendMonitor');
    setImmediate(() =>
      recordBackendError({
        status: statusCode,
        method: req.method,
        path: req.originalUrl,
        message: err.message || 'Internal server error',
        stack: err.stack,
        // A lost connection is infrastructure flapping, not an app bug — keep
        // it on the owner's page but out of the "something is broken" bucket.
        severity: statusCode === 429 || err.databaseUnavailable ? 'warning' : 'error',
      })
    );
  }

  // Send error response
  res.status(statusCode).json({
    success: false,
    error: errorMessage,
    ...(err.databaseUnavailable && { retryable: true }),
    ...(process.env.NODE_ENV === 'development' && {
      stack: err.stack,
      code: err.code
    }),
    timestamp: new Date().toISOString()
  });
}

/**
 * Not found handler (404)
 */
function notFound(req, res, next) {
  // The path goes into the response body AND the log line, so a JWT-shaped
  // segment must not survive into either of them.
  const error = new Error(`Route not found: ${req.method} ${redactUrl(req.path)}`);
  error.statusCode = 404;
  next(error);
}

/**
 * Async wrapper to catch errors in async route handlers
 */
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Validation error formatter
 */
function formatValidationErrors(errors) {
  if (Array.isArray(errors)) {
    return {
      success: false,
      errors: errors.map(e => e.message || e),
      timestamp: new Date().toISOString()
    };
  }
  return {
    success: false,
    error: errors,
    timestamp: new Date().toISOString()
  };
}

/**
 * Create a custom error
 */
function createError(message, statusCode = 400, code = null) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (code) error.code = code;
  return error;
}

// =============================================
// COMMON ERRORS
// =============================================

function validationError(message) {
  return createError(message, 400);
}

function authenticationError(message = 'Authentication required') {
  return createError(message, 401);
}

function forbiddenError(message = 'Access denied') {
  return createError(message, 403);
}

function notFoundError(message = 'Resource not found') {
  return createError(message, 404);
}

function conflictError(message = 'Resource already exists') {
  return createError(message, 409);
}

function serverError(message = 'Internal server error') {
  return createError(message, 500);
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  // Middleware
  errorHandler,
  notFound,
  asyncHandler,

  // Helpers
  formatValidationErrors,
  createError,

  // Common error creators
  validationError,
  authenticationError,
  forbiddenError,
  notFoundError,
  conflictError,
  serverError,
};