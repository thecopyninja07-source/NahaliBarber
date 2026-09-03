// src/middleware/auth.js
// Authentication middleware - protects routes

const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { createLogger } = require('../utils/logger');
const log = createLogger('AUTH-MW');

/**
 * Middleware: Verify JWT token and attach user to request
 * Use this to protect routes that require authentication
 * ✅ FIXED: Added is_active check
 */
async function authenticate(req, res, next) {
  try {
    // Get token from Authorization header
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      // No token — expected for public routes, silent
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Please provide a valid token.'
      });
    }

    const token = authHeader.split(' ')[1];

    // Verify the token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Get user from database
    const user = await User.findById(decoded.id);
    
    if (!user) {
      log.warn(`User not found: ${decoded.id}`);
      return res.status(401).json({
        success: false,
        error: 'User not found. Please login again.'
      });
    }

    // ✅ CHECK IF USER IS ACTIVE
    if (user.is_active === false) {
      log.warn(`Account deactivated: ${user.email}`);
      return res.status(403).json({
        success: false,
        error: 'Your account has been deactivated. Please contact the administrator.'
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
        error: 'Invalid token. Please login again.'
      });
    }

    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        error: 'Token expired. Please login again.'
      });
    }

    res.status(500).json({
      success: false,
      error: 'Authentication failed: ' + error.message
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
  requireRole,
  requireClient,
  requireBarber,
  requireOwner,
  requireBarberOrOwner,
  requireClientOrBarber,
};