// src/middleware/errorHandler.js
// Global error handling middleware

/**
 * Global error handler middleware
 */
const { createLogger } = require('../utils/logger');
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

  const line = `${req.method} ${req.originalUrl} → ${err.statusCode || 500}: ${err.message}`;
  // A lost connection is warning-level: the app is fine, the network is not.
  if (connectionLost) log.warn(line);
  else log.error(line);

  // Mirror real server faults into the owner's error page. Only 5xx/429 are
  // faults — a 400 validation miss or a 409 conflict is a normal business
  // answer, not an outage. `setImmediate` keeps recording off the response
  // path; the recorder itself is fire-and-forget and deduplicates per minute.
  const finalStatus = err.statusCode || 500;
  if (finalStatus >= 500 || finalStatus === 429) {
    const { recordBackendError } = require('../utils/backendMonitor');
    setImmediate(() =>
      recordBackendError({
        status: finalStatus,
        method: req.method,
        path: req.originalUrl,
        message: err.message || 'Internal server error',
        stack: err.stack,
        // A lost connection is infrastructure flapping, not an app bug — keep
        // it on the owner's page but out of the "something is broken" bucket.
        severity: finalStatus === 429 || err.databaseUnavailable ? 'warning' : 'error',
      })
    );
  }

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
  const error = new Error(`Route not found: ${req.method} ${req.path}`);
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