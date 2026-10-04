// src/models/User.js
// User model - handles all user-related database operations

const { query } = require('../config/database');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const userCache = require('../utils/userCache');

// =============================================
// USER MODEL FUNCTIONS
// =============================================

/**
 * Find a user by email
 */
async function findByEmail(email) {
  const result = await query(
    'SELECT id, email, password_hash, name, phone, role, avatar_url, is_walkin, is_active, locale, token_version, created_at FROM users WHERE email = $1',
    [email]
  );
  return result.rows[0] || null;
}

/**
 * Find a user by ID
 * ✅ FIXED: Added is_active to the SELECT query
 */
async function findById(id) {
  const result = await query(
    'SELECT id, email, name, phone, role, avatar_url, is_walkin, is_active, locale, token_version, created_at FROM users WHERE id = $1',
    [id]
  );
  return result.rows[0] || null;
}

/**
 * Create a new user
 */
async function create(userData) {
  const { email, password, name, phone, role } = userData;
  
  // Hash the password
  const salt = await bcrypt.genSalt(10);
  const password_hash = await bcrypt.hash(password, salt);
  
  const id = uuidv4();
  
  const result = await query(
    `INSERT INTO users (id, email, password_hash, name, phone, role)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, email, name, phone, role, created_at`,
    [id, email, password_hash, name, phone || null, role]
  );
  
  return result.rows[0];
}

/**
 * Update a user's profile
 */
async function update(id, data) {
  const { name, phone, avatar_url } = data;
  
  const result = await query(
    `UPDATE users 
     SET name = COALESCE($1, name),
         phone = COALESCE($2, phone),
         avatar_url = COALESCE($3, avatar_url),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $4
     RETURNING id, email, name, phone, role, avatar_url, locale`,
    [name, phone, avatar_url, id]
  );

  // The auth middleware serves this row from a short-lived cache.
  userCache.invalidateUser(id);

  return result.rows[0] || null;
}

/**
 * Clear a user's profile picture.
 *
 * `update()` writes avatar_url through COALESCE so a profile save that does not
 * mention the picture leaves it alone — which is also why passing `null` there
 * was a no-op: DELETE /auth/avatar removed the stored file and reported
 * success, yet the column kept its old value and the avatar came back (as a
 * broken image) on the next reload. Removing the picture needs its own
 * statement.
 */
async function clearAvatar(id) {
  const result = await query(
    `UPDATE users
     SET avatar_url = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING id, email, name, phone, role, avatar_url, locale`,
    [id]
  );

  // The auth middleware serves this row from a short-lived cache.
  userCache.invalidateUser(id);

  return result.rows[0] || null;
}

/**
 * Update a user's password
 */
async function updatePassword(id, newPassword) {
  const salt = await bcrypt.genSalt(10);
  const password_hash = await bcrypt.hash(newPassword, salt);
  
  // A password change revokes every token issued before it: the caller's own
  // token included, so other devices (and a stolen token) die immediately.
  // The client must log in again with the new password.
  await query(
    'UPDATE users SET password_hash = $1, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
    [password_hash, id]
  );

  userCache.invalidateUser(id);

  return true;
}

/**
 * Compare a plain text password with the hashed one
 */
async function comparePassword(plainPassword, hashedPassword) {
  return bcrypt.compare(plainPassword, hashedPassword);
}

/**
 * Check if a user exists by email
 */
async function exists(email) {
  const result = await query('SELECT id FROM users WHERE email = $1', [email]);
  return result.rows.length > 0;
}

/**
 * Get all users by role
 */
async function findByRole(role, limit = 50, offset = 0) {
  const result = await query(
    `SELECT id, email, name, phone, role, avatar_url, created_at
     FROM users 
     WHERE role = $1 
     ORDER BY name 
     LIMIT $2 OFFSET $3`,
    [role, limit, offset]
  );
  return result.rows;
}

/**
 * Count users by role
 */
async function countByRole(role) {
  const result = await query(
    'SELECT COUNT(*) FROM users WHERE role = $1',
    [role]
  );
  return parseInt(result.rows[0].count);
}

/**
 * Get all clients (with credibility and loyalty data)
 */
async function getAllClients(limit = 20, offset = 0) {
  const result = await query(
    `SELECT 
       u.id, u.name, u.email, u.phone, u.avatar_url, u.created_at,
       c.score as credibility_score,
       c.total_completed,
       c.total_no_shows,
       c.total_cancellations,
       l.points as loyalty_points,
       l.tier as loyalty_tier
     FROM users u
     LEFT JOIN credibility c ON u.id = c.client_id
     LEFT JOIN loyalty l ON u.id = l.client_id
     WHERE u.role = 'client'
     ORDER BY u.created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );
  return result.rows;
}

/**
 * Count total clients
 */
async function countClients() {
  const result = await query('SELECT COUNT(*) FROM users WHERE role = $1', ['client']);
  return parseInt(result.rows[0].count);
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  findByEmail,
  findById,
  create,
  update,
  clearAvatar,
  updatePassword,
  comparePassword,
  exists,
  findByRole,
  countByRole,
  getAllClients,
  countClients,
};