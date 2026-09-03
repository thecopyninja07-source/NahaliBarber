// src/models/Appointment.js
// Appointment model - database operations for appointments

const { query } = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const { localTodayStr } = require('../utils/date');

// =============================================
// HELPER FUNCTIONS
// =============================================

/**
 * Convert time string to minutes
 */
function timeToMinutes(timeStr) {
  if (!timeStr) return 0;
  const [hours, minutes] = timeStr.split(':').map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}

/**
 * ✅ NEW: Check if a time overlaps with barber's break
 */
async function isTimeInBreak(barberId, date, time, durationMinutes) {
  const dayOfWeek = new Date(date + 'T00:00:00').getDay();
  
  const result = await query(
    `SELECT break_start, break_end 
     FROM barber_availability 
     WHERE barber_id = $1 AND day_of_week = $2 AND is_working = true`,
    [barberId, dayOfWeek]
  );
  
  if (result.rows.length === 0) {
    return false;
  }
  
  const { break_start, break_end } = result.rows[0];
  if (!break_start || !break_end) {
    return false;
  }
  
  const startMinutes = timeToMinutes(time);
  const endMinutes = startMinutes + durationMinutes;
  
  const breakStart = timeToMinutes(break_start);
  const breakEnd = timeToMinutes(break_end);
  
  // Check if the appointment overlaps with the break
  return startMinutes < breakEnd && endMinutes > breakStart;
}

// =============================================
// APPOINTMENT MODEL FUNCTIONS
// =============================================

/**
 * Create a new appointment
 * ✅ FIXED: Added break check before creation
 */
async function create(data) {
  const {
    client_id,
    barber_id,
    service_id,
    service_name,
    service_price,
    date,
    time,
    duration_minutes,
    status = 'pending',
    notes = null,
    is_walkin = false,
    booking_source = 'client'
  } = data;

  // ✅ NEW: Check if time overlaps with break
  const inBreak = await isTimeInBreak(barber_id, date, time, duration_minutes);
  if (inBreak) {
    throw new Error('This time overlaps with the barber\'s break time');
  }

  const id = uuidv4();

  const result = await query(
    `INSERT INTO appointments (
      id, client_id, barber_id, service_id, service_name, service_price,
      date, time, duration_minutes, status, notes, is_walkin, booking_source
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING *`,
    [
      id, client_id, barber_id, service_id, service_name, service_price,
      date, time, duration_minutes, status, notes, is_walkin, booking_source
    ]
  );

  return result.rows[0];
}

/**
 * Find an appointment by ID
 */
async function findById(id) {
  const result = await query(
    `SELECT a.*, 
            u1.name as client_name, u1.phone as client_phone, u1.email as client_email,
            u2.name as barber_name, u2.phone as barber_phone, u2.email as barber_email
     FROM appointments a
     LEFT JOIN users u1 ON a.client_id = u1.id
     LEFT JOIN users u2 ON a.barber_id = u2.id
     WHERE a.id = $1`,
    [id]
  );

  return result.rows[0] || null;
}

/**
 * Find appointments for a client
 */
async function findByClient(clientId, options = {}) {
  const { status, date, limit = 50, offset = 0 } = options;

  let sql = `
    SELECT a.*, 
           u1.name as client_name, u1.phone as client_phone,
           u2.name as barber_name, u2.phone as barber_phone
    FROM appointments a
    LEFT JOIN users u1 ON a.client_id = u1.id
    LEFT JOIN users u2 ON a.barber_id = u2.id
    WHERE a.client_id = $1
  `;
  const params = [clientId];
  let paramCount = 2;

  if (status) {
    sql += ` AND a.status = $${paramCount++}`;
    params.push(status);
  }

  if (date) {
    sql += ` AND a.date = $${paramCount++}`;
    params.push(date);
  }

  sql += ` ORDER BY a.date DESC, a.time DESC LIMIT $${paramCount++} OFFSET $${paramCount++}`;
  params.push(limit, offset);

  const result = await query(sql, params);
  return result.rows;
}

/**
 * Find appointments for a barber
 */
async function findByBarber(barberId, options = {}) {
  const { status, date, limit = 50, offset = 0 } = options;

  let sql = `
    SELECT a.*, 
           u1.name as client_name, u1.phone as client_phone,
           u2.name as barber_name, u2.phone as barber_phone
    FROM appointments a
    LEFT JOIN users u1 ON a.client_id = u1.id
    LEFT JOIN users u2 ON a.barber_id = u2.id
    WHERE a.barber_id = $1
  `;
  const params = [barberId];
  let paramCount = 2;

  if (status) {
    sql += ` AND a.status = $${paramCount++}`;
    params.push(status);
  }

  if (date) {
    sql += ` AND a.date = $${paramCount++}`;
    params.push(date);
  }

  sql += ` ORDER BY a.date ASC, a.time ASC LIMIT $${paramCount++} OFFSET $${paramCount++}`;
  params.push(limit, offset);

  const result = await query(sql, params);
  return result.rows;
}

/**
 * Get all appointments (owner only)
 */
async function findAll(options = {}) {
  const { status, date, limit = 20, offset = 0 } = options;

  let sql = `
    SELECT a.*, 
           u1.name as client_name, u1.phone as client_phone, u1.email as client_email,
           u2.name as barber_name, u2.phone as barber_phone, u2.email as barber_email
    FROM appointments a
    LEFT JOIN users u1 ON a.client_id = u1.id
    LEFT JOIN users u2 ON a.barber_id = u2.id
    WHERE 1=1
  `;
  const params = [];
  let paramCount = 1;

  if (status) {
    sql += ` AND a.status = $${paramCount++}`;
    params.push(status);
  }

  if (date) {
    sql += ` AND a.date = $${paramCount++}`;
    params.push(date);
  }

  sql += ` ORDER BY a.date DESC, a.time DESC LIMIT $${paramCount++} OFFSET $${paramCount++}`;
  params.push(limit, offset);

  const result = await query(sql, params);
  return result.rows;
}

/**
 * Count appointments with filters
 */
async function count(options = {}) {
  const { status, date, clientId, barberId } = options;

  let sql = 'SELECT COUNT(*) FROM appointments WHERE 1=1';
  const params = [];
  let paramCount = 1;

  if (status) {
    sql += ` AND status = $${paramCount++}`;
    params.push(status);
  }

  if (date) {
    sql += ` AND date = $${paramCount++}`;
    params.push(date);
  }

  if (clientId) {
    sql += ` AND client_id = $${paramCount++}`;
    params.push(clientId);
  }

  if (barberId) {
    sql += ` AND barber_id = $${paramCount++}`;
    params.push(barberId);
  }

  const result = await query(sql, params);
  return parseInt(result.rows[0].count);
}

/**
 * Update appointment status
 */
async function updateStatus(id, status) {
  const result = await query(
    `UPDATE appointments 
     SET status = $1, updated_at = CURRENT_TIMESTAMP 
     WHERE id = $2 
     RETURNING *`,
    [status, id]
  );

  return result.rows[0] || null;
}

/**
 * Update appointment date and time (reschedule)
 * ✅ FIXED: Added break check before rescheduling
 */
async function reschedule(id, date, time) {
  // Get the appointment first to check barber_id and duration
  const existing = await findById(id);
  if (!existing) {
    throw new Error('Appointment not found');
  }

  // ✅ NEW: Check if time overlaps with break
  const inBreak = await isTimeInBreak(
    existing.barber_id, 
    date, 
    time, 
    existing.duration_minutes
  );
  if (inBreak) {
    throw new Error('This time overlaps with the barber\'s break time');
  }

  const result = await query(
    `UPDATE appointments 
     SET date = $1, time = $2, status = 'pending', updated_at = CURRENT_TIMESTAMP 
     WHERE id = $3 
     RETURNING *`,
    [date, time, id]
  );

  return result.rows[0] || null;
}

/**
 * Cancel an appointment
 */
async function cancel(id) {
  return updateStatus(id, 'cancelled');
}

/**
 * Complete an appointment
 */
async function complete(id) {
  return updateStatus(id, 'completed');
}

/**
 * Confirm an appointment
 */
async function confirm(id) {
  return updateStatus(id, 'confirmed');
}

/**
 * Check if a time slot is available
 * ✅ FIXED: Added break check to slot availability
 */
async function isSlotAvailable(barberId, date, time, durationMinutes, excludeAppointmentId = null) {
  const [hours, minutes] = time.split(':').map(Number);
  const startMinutes = hours * 60 + minutes;
  const endMinutes = startMinutes + durationMinutes;

  // ✅ NEW: Check if time overlaps with break
  const inBreak = await isTimeInBreak(barberId, date, time, durationMinutes);
  if (inBreak) {
    return false;
  }

  // Check for overlapping appointments
  let sql = `
    SELECT time, duration_minutes FROM appointments 
    WHERE barber_id = $1 AND date = $2 AND status != 'cancelled'
  `;
  const params = [barberId, date];

  if (excludeAppointmentId) {
    sql += ` AND id != $3`;
    params.push(excludeAppointmentId);
  }

  const result = await query(sql, params);

  for (const appt of result.rows) {
    const [h, m] = appt.time.split(':').map(Number);
    const apptStart = h * 60 + m;
    const apptEnd = apptStart + appt.duration_minutes;

    if (startMinutes < apptEnd && endMinutes > apptStart) {
      return false;
    }
  }

  return true;
}

/**
 * Get appointments for a specific date and barber
 */
async function getByDateAndBarber(barberId, date) {
  const result = await query(
    `SELECT a.*, 
            u1.name as client_name, u1.phone as client_phone
     FROM appointments a
     LEFT JOIN users u1 ON a.client_id = u1.id
     WHERE a.barber_id = $1 AND a.date = $2 AND a.status != 'cancelled'
     ORDER BY a.time ASC`,
    [barberId, date]
  );

  return result.rows;
}

/**
 * Get appointments for a date range
 */
async function getByDateRange(barberId, startDate, endDate) {
  const result = await query(
    `SELECT a.*, 
            u1.name as client_name, u1.phone as client_phone
     FROM appointments a
     LEFT JOIN users u1 ON a.client_id = u1.id
     WHERE a.barber_id = $1 
       AND a.date BETWEEN $2 AND $3
       AND a.status != 'cancelled'
     ORDER BY a.date ASC, a.time ASC`,
    [barberId, startDate, endDate]
  );

  return result.rows;
}

/**
 * Get upcoming appointments for a client
 */
async function getUpcomingForClient(clientId, limit = 10) {
  const today = localTodayStr();

  const result = await query(
    `SELECT a.*, 
            u1.name as client_name, u1.phone as client_phone,
            u2.name as barber_name, u2.phone as barber_phone
     FROM appointments a
     LEFT JOIN users u1 ON a.client_id = u1.id
     LEFT JOIN users u2 ON a.barber_id = u2.id
     WHERE a.client_id = $1 
       AND a.date >= $2 
       AND a.status NOT IN ('cancelled', 'completed')
     ORDER BY a.date ASC, a.time ASC
     LIMIT $3`,
    [clientId, today, limit]
  );

  return result.rows;
}

/**
 * Get upcoming appointments for a barber
 */
async function getUpcomingForBarber(barberId, limit = 20) {
  const today = localTodayStr();

  const result = await query(
    `SELECT a.*, 
            u1.name as client_name, u1.phone as client_phone
     FROM appointments a
     LEFT JOIN users u1 ON a.client_id = u1.id
     WHERE a.barber_id = $1 
       AND a.date >= $2 
       AND a.status NOT IN ('cancelled', 'completed')
     ORDER BY a.date ASC, a.time ASC
     LIMIT $3`,
    [barberId, today, limit]
  );

  return result.rows;
}

/**
 * Get today's appointments for a barber
 */
async function getTodayForBarber(barberId) {
  const today = localTodayStr();

  const result = await query(
    `SELECT a.*, 
            u1.name as client_name, u1.phone as client_phone
     FROM appointments a
     LEFT JOIN users u1 ON a.client_id = u1.id
     WHERE a.barber_id = $1 
       AND a.date = $2 
       AND a.status NOT IN ('cancelled')
     ORDER BY a.time ASC`,
    [barberId, today]
  );

  return result.rows;
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  create,
  findById,
  findByClient,
  findByBarber,
  findAll,
  count,
  updateStatus,
  reschedule,
  cancel,
  complete,
  confirm,
  isSlotAvailable,
  getByDateAndBarber,
  getByDateRange,
  getUpcomingForClient,
  getUpcomingForBarber,
  getTodayForBarber,
};