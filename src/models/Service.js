// src/models/Service.js
// Service model - database operations for services

const { query } = require('../config/database');
const { v4: uuidv4 } = require('uuid');

// =============================================
// SERVICE MODEL FUNCTIONS
// =============================================

/**
 * Create a new service
 */
async function create(data) {
  const { barber_id, name, description, price, duration_minutes } = data;

  const id = uuidv4();

  const result = await query(
    `INSERT INTO services (id, barber_id, name, description, price, duration_minutes)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [id, barber_id, name, description || null, price, duration_minutes]
  );

  return result.rows[0];
}

/**
 * Find a service by ID
 */
async function findById(id) {
  const result = await query(
    `SELECT s.*, u.name as barber_name
     FROM services s
     LEFT JOIN users u ON s.barber_id = u.id
     WHERE s.id = $1`,
    [id]
  );

  return result.rows[0] || null;
}

/**
 * Find all services for a barber
 */
async function findByBarber(barberId, includeInactive = false) {
  let sql = `
    SELECT * FROM services 
    WHERE barber_id = $1
  `;
  const params = [barberId];

  if (!includeInactive) {
    sql += ` AND is_active = true`;
  }

  sql += ` ORDER BY name`;

  const result = await query(sql, params);
  return result.rows;
}

/**
 * Find all active services (for public listing)
 */
async function findAllActive(limit = 50, offset = 0) {
  const result = await query(
    `SELECT s.*, u.name as barber_name
     FROM services s
     LEFT JOIN users u ON s.barber_id = u.id
     WHERE s.is_active = true
     ORDER BY s.name
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );

  return result.rows;
}

/**
 * Find all services (owner only, includes inactive)
 */
async function findAll(limit = 50, offset = 0) {
  const result = await query(
    `SELECT s.*, u.name as barber_name
     FROM services s
     LEFT JOIN users u ON s.barber_id = u.id
     ORDER BY s.name
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );

  return result.rows;
}

/**
 * Count services for a barber
 */
async function countByBarber(barberId, includeInactive = false) {
  let sql = 'SELECT COUNT(*) FROM services WHERE barber_id = $1';
  const params = [barberId];

  if (!includeInactive) {
    sql += ` AND is_active = true`;
  }

  const result = await query(sql, params);
  return parseInt(result.rows[0].count);
}

/**
 * Count all active services
 */
async function countActive() {
  const result = await query('SELECT COUNT(*) FROM services WHERE is_active = true');
  return parseInt(result.rows[0].count);
}

/**
 * Update a service
 */
async function update(id, data) {
  const { name, description, price, duration_minutes, is_active } = data;

  const updates = [];
  const values = [];
  let paramCount = 1;

  if (name !== undefined) {
    updates.push(`name = $${paramCount++}`);
    values.push(name);
  }
  if (description !== undefined) {
    updates.push(`description = $${paramCount++}`);
    values.push(description);
  }
  if (price !== undefined) {
    updates.push(`price = $${paramCount++}`);
    values.push(price);
  }
  if (duration_minutes !== undefined) {
    updates.push(`duration_minutes = $${paramCount++}`);
    values.push(duration_minutes);
  }
  if (is_active !== undefined) {
    updates.push(`is_active = $${paramCount++}`);
    values.push(is_active);
  }

  if (updates.length === 0) {
    return null;
  }

  updates.push(`updated_at = CURRENT_TIMESTAMP`);
  values.push(id);

  const result = await query(
    `UPDATE services SET ${updates.join(', ')} 
     WHERE id = $${paramCount}
     RETURNING *`,
    values
  );

  return result.rows[0] || null;
}

/**
 * Delete a service (only if no appointments exist)
 * NOTE: named `remove` — `delete` is a reserved word and a SyntaxError
 */
async function remove(id) {
  // Check if service has appointments
  const appointments = await query(
    'SELECT COUNT(*) FROM appointments WHERE service_id = $1 AND status != $2',
    [id, 'cancelled']
  );

  if (parseInt(appointments.rows[0].count) > 0) {
    // Deactivate instead of delete
    return update(id, { is_active: false });
  }

  // No appointments, safe to delete
  const result = await query(
    'DELETE FROM services WHERE id = $1 RETURNING id',
    [id]
  );

  return result.rows[0] || null;
}

/**
 * Check if a service exists and is active
 */
async function existsAndActive(id) {
  const result = await query(
    'SELECT id FROM services WHERE id = $1 AND is_active = true',
    [id]
  );
  return result.rows.length > 0;
}

/**
 * Get service by name for a barber (case insensitive)
 */
async function findByNameForBarber(barberId, name) {
  const result = await query(
    'SELECT * FROM services WHERE barber_id = $1 AND LOWER(name) = LOWER($2)',
    [barberId, name]
  );
  return result.rows[0] || null;
}

/**
 * Get all services with barber details
 */
async function findAllWithBarbers(limit = 50, offset = 0) {
  const result = await query(
    `SELECT s.*, 
            u.id as barber_id, u.name as barber_name, u.avatar_url as barber_avatar
     FROM services s
     LEFT JOIN users u ON s.barber_id = u.id
     WHERE s.is_active = true
     ORDER BY u.name, s.name
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );

  return result.rows;
}

/**
 * Count total active services
 */
async function countAll() {
  const result = await query('SELECT COUNT(*) FROM services WHERE is_active = true');
  return parseInt(result.rows[0].count);
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  create,
  findById,
  findByBarber,
  findAllActive,
  findAll,
  countByBarber,
  countActive,
  update,
  remove,
  existsAndActive,
  findByNameForBarber,
  findAllWithBarbers,
  countAll,
};