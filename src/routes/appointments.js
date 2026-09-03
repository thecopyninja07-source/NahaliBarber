// src/routes/appointments.js
// Appointment routes - book, cancel, reschedule, with review trigger

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireBarber, requireClient, requireBarberOrOwner } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { localDateStr } = require('../utils/date');
const { validateAppointment } = require('../utils/validation');
const { createLogger } = require('../utils/logger');
const log = createLogger('APPT');

// ✅ Import models for credibility and loyalty
const Credibility = require('../models/Credibility');
const Loyalty = require('../models/Loyalty');

// ✅ Waiting list engine — refills freed slots automatically
const { processFreedSlot, HOLD_SOURCES } = require('../services/waitingListService');

const router = express.Router();

// =============================================
// HELPER FUNCTIONS
// =============================================

/**
 * Format appointment rows for the API.
 * The `date` column is a DATE type — node-postgres serializes it as a JS Date
 * at LOCAL midnight (e.g. '2026-08-07T00:00:00+02:00'), which breaks every
 * frontend that displays or compares it against 'YYYY-MM-DD' strings.
 * `localDateStr` re-derives the exact stored day from local date parts (and
 * passes plain 'YYYY-MM-DD' strings through untouched) — never use
 * `toISOString().split('T')[0]`, which is off-by-one in UTC+ timezones.
 * `time` is trimmed from 'HH:MM:SS' to 'HH:MM'.
 */
function formatAppointmentRows(rows) {
  return rows.map((r) => ({
    ...r,
    date: localDateStr(r.date),
    time: r.time ? String(r.time).substring(0, 5) : r.time,
  }));
}

/**
 * Convert time string to minutes
 */
function timeToMinutes(timeStr) {
  if (!timeStr) return 0;
  const [hours, minutes] = timeStr.split(':').map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}

/**
 * Create a walk-in client user.
 * appointments.client_id is a NOT NULL FK to users, so walk-ins need a real
 * row. We create one flagged is_walkin=true with a throwaway email/password
 * (they can never log in) so bookings, credibility and loyalty work normally.
 */
async function getOrCreateWalkInClient(name, phone) {
  const id = uuidv4();
  const safeName = name && String(name).trim() ? String(name).trim() : 'Walk-in Client';
  const email = `walkin_${id}@local`;
  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(uuidv4(), salt);

  const result = await query(
    `INSERT INTO users (id, email, password_hash, name, phone, role, is_walkin)
     VALUES ($1, $2, $3, $4, $5, 'client', true)
     RETURNING id, name, phone, role`,
    [id, email, passwordHash, safeName, phone || null]
  );
  return result.rows[0];
}

/**
 * ✅ NEW: Check if an appointment has a review
 */
async function hasReview(appointmentId) {
  const result = await query(
    'SELECT id FROM reviews WHERE appointment_id = $1',
    [appointmentId]
  );
  return result.rows.length > 0;
}

/**
 * Check if a time slot is available
 */
async function isSlotAvailable(barberId, date, time, durationMinutes, excludeAppointmentId = null) {
  const [hours, minutes] = time.split(':').map(Number);
  const startMinutes = hours * 60 + minutes;
  const endMinutes = startMinutes + durationMinutes;
  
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
 * Check if a time overlaps with barber's break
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
  
  return startMinutes < breakEnd && endMinutes > breakStart;
}

/**
 * Get barber's working hours for a specific day
 */
async function getBarberWorkingHours(barberId, date) {
  const dayOfWeek = new Date(date + 'T00:00:00').getDay();
  
  const result = await query(
    `SELECT is_working, start_time, end_time, break_start, break_end
     FROM barber_availability 
     WHERE barber_id = $1 AND day_of_week = $2`,
    [barberId, dayOfWeek]
  );
  
  if (result.rows.length === 0) {
    return null;
  }
  
  return result.rows[0];
}

/**
 * Check if barber has time off on a specific date
 */
async function hasTimeOff(barberId, date) {
  const result = await query(
    'SELECT * FROM barber_time_off WHERE barber_id = $1 AND date = $2',
    [barberId, date]
  );
  return result.rows.length > 0;
}

// =============================================
// POST /api/appointments
// Book an appointment (client or barber)
// =============================================
router.post('/', authenticate, async (req, res) => {
  const { barber_id, service_id, date, time, notes } = req.body;
  const clientId = req.userId;
  const userRole = req.userRole;
  log.info(`Booking: barber=${barber_id} ${date} ${time}`);

  try {
    // Validate input: required fields, date/time format, no past bookings
    const validation = validateAppointment({ barber_id, service_id, date, time });
    if (!validation.valid) {
      log.warn(`Booking rejected: ${validation.errors.join('; ')}`);
      return res.status(400).json({
        success: false,
        error: validation.errors.join('; ')
      });
    }

    // Only clients and barbers can book
    if (!['client', 'barber'].includes(userRole)) {
      log.warn(`Booking denied: role ${userRole}`);
      return res.status(403).json({
        success: false,
        error: 'Only clients and barbers can book appointments'
      });
    }

    // Get service details
    const serviceResult = await query(
      'SELECT * FROM services WHERE id = $1 AND is_active = true',
      [service_id]
    );

    if (serviceResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Service not found or inactive'
      });
    }

    const service = serviceResult.rows[0];

    // Check if barber exists and is a barber
    const barberResult = await query(
      'SELECT * FROM users WHERE id = $1 AND role = $2 AND is_active = true',
      [barber_id, 'barber']
    );

    if (barberResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Barber not found or inactive'
      });
    }

    const barber = barberResult.rows[0];

    // ✅ MIN-CREDIBILITY ENFORCEMENT: clients below the configured minimum cannot book
    // (checked after service/barber existence so error messages stay accurate)
    if (userRole === 'client') {
      const hasStanding = await Credibility.hasGoodStanding(clientId);
      if (!hasStanding) {
        return res.status(403).json({
          success: false,
          error: 'Your credibility score is below the minimum required to book appointments'
        });
      }
    }

    // Check if barber has time off
    const timeOff = await hasTimeOff(barber_id, date);
    if (timeOff) {
      return res.status(409).json({
        success: false,
        error: 'Barber is not working on this date'
      });
    }

    // Check barber's working hours
    const workingHours = await getBarberWorkingHours(barber_id, date);
    if (!workingHours || !workingHours.is_working) {
      return res.status(409).json({
        success: false,
        error: 'Barber is not working on this date'
      });
    }

    // Check if time is within working hours
    const timeMinutes = timeToMinutes(time);
    const startMinutes = timeToMinutes(workingHours.start_time);
    const endMinutes = timeToMinutes(workingHours.end_time);
    
    if (timeMinutes < startMinutes || timeMinutes + service.duration_minutes > endMinutes) {
      return res.status(409).json({
        success: false,
        error: 'Time is outside working hours'
      });
    }

    // Check if time overlaps with break
    const isInBreak = await isTimeInBreak(barber_id, date, time, service.duration_minutes);
    if (isInBreak) {
      return res.status(409).json({
        success: false,
        error: 'This time overlaps with the barber\'s break time'
      });
    }

    // Check if slot is available
    const available = await isSlotAvailable(barber_id, date, time, service.duration_minutes);
    if (!available) {
      return res.status(409).json({
        success: false,
        error: 'This time slot is already booked'
      });
    }

    // Barber-initiated bookings are walk-ins: create a walk-in client row
    // instead of booking the appointment under the barber's own account.
    let bookingClientId = clientId;
    if (userRole === 'barber') {
      const walkInClient = await getOrCreateWalkInClient(req.body.client_name, req.body.client_phone);
      bookingClientId = walkInClient.id;
    }

    // Create the appointment
    const id = uuidv4();
    const isWalkin = userRole === 'barber';
    const status = isWalkin ? 'confirmed' : 'pending';
    const bookingSource = isWalkin ? 'barber' : 'client';

    await query(
      `INSERT INTO appointments (
        id, client_id, barber_id, service_id, service_name, service_price,
        date, time, duration_minutes, status, notes, is_walkin, booking_source
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id, bookingClientId, barber_id, service_id, service.name, service.price,
        date, time, service.duration_minutes, status, notes || null,
        isWalkin, bookingSource
      ]
    );

    // Get the full appointment details
    const result = await query(
      `SELECT a.*, 
              u1.name as client_name, u1.phone as client_phone,
              u1.avatar_url as client_avatar_url,
              u2.name as barber_name, u2.phone as barber_phone,
              u2.avatar_url as barber_avatar_url
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       WHERE a.id = $1`,
      [id]
    );

    // Push notifications (fire and forget, localized). Walk-ins have no
    // device to notify and the barber made the booking themselves, so skip.
    if (!isWalkin) {
      try {
        const { notifyUser } = require('../services/notify');
        
        notifyUser(
          bookingClientId,
          'appointment.booking.client',
          { service: service.name, barber: barber.name, date, time },
          '/client/appointments'
        );
        
        notifyUser(
          barber_id,
          'appointment.booking.barber',
          { service: service.name, date, time },
          '/barber/calendar'
        );
        
        console.log(`📤 Push notifications triggered for appointment ${id}`);
      } catch (pushError) {
        console.error('❌ Error triggering push notification:', pushError.message);
      }

      // ⚡ REAL-TIME REMINDER: if this appointment falls inside a reminder
      // window (e.g. booked less than 35 minutes before start), notify the
      // client NOW instead of waiting for the next cron run.
      try {
        const { checkAppointmentReminderNow } = require('../services/reminderService');
        checkAppointmentReminderNow(id).catch(() => {});
      } catch (reminderError) {
        console.error('❌ Error triggering real-time reminder:', reminderError.message);
      }
    }

    // ⚡ Real-time: tell every open screen an appointment was created
    try {
      const realtime = require('../services/realtime');
      realtime.emit('appointment:changed', { type: isWalkin ? 'walkin' : 'created', appointmentId: id, barberId: barber_id });
    } catch (rtErr) { log.warn(`Realtime emit failed: ${rtErr.message}`); }

    const booked = result.rows[0];
    log.info(`Booked: ${date} ${time} (barber ${barber_id}${isWalkin ? ', walk-in' : ''})`);

    res.status(201).json({
      success: true,
      data: formatAppointmentRows([result.rows[0]])[0],
      message: isWalkin ? 'Walk-in appointment booked successfully' : 'Appointment booked successfully'
    });

  } catch (error) {
    log.error(`Booking failed: ${error.message}`);
    res.status(500).json({
      success: false,
      error: 'Failed to book appointment: ' + error.message
    });
  }
});

// =============================================
// POST /api/appointments/walk-in
// Book an appointment for a walk-in client (barber only)
// =============================================
router.post('/walk-in', authenticate, requireBarber, async (req, res) => {
  try {
    const { service_id, date, time, notes, client_name, client_phone } = req.body;
    const barberId = req.userId;

    // Validate required fields
    if (!service_id || !date || !time) {
      return res.status(400).json({
        success: false,
        error: 'Service, date, and time are required'
      });
    }

    // Get service details
    const serviceResult = await query(
      'SELECT * FROM services WHERE id = $1 AND is_active = true',
      [service_id]
    );
    if (serviceResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Service not found or inactive'
      });
    }
    const service = serviceResult.rows[0];

    // Check barber exists and is active
    const barberResult = await query(
      'SELECT * FROM users WHERE id = $1 AND role = $2 AND is_active = true',
      [barberId, 'barber']
    );
    if (barberResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Barber not found or inactive'
      });
    }

    // Same availability rules as client bookings
    if (await hasTimeOff(barberId, date)) {
      return res.status(409).json({
        success: false,
        error: 'Barber is not working on this date'
      });
    }

    const workingHours = await getBarberWorkingHours(barberId, date);
    if (!workingHours || !workingHours.is_working) {
      return res.status(409).json({
        success: false,
        error: 'Barber is not working on this date'
      });
    }

    const timeMinutes = timeToMinutes(time);
    if (
      timeMinutes < timeToMinutes(workingHours.start_time) ||
      timeMinutes + service.duration_minutes > timeToMinutes(workingHours.end_time)
    ) {
      return res.status(409).json({
        success: false,
        error: 'Time is outside working hours'
      });
    }

    if (await isTimeInBreak(barberId, date, time, service.duration_minutes)) {
      return res.status(409).json({
        success: false,
        error: 'This time overlaps with the barber\'s break time'
      });
    }

    if (!(await isSlotAvailable(barberId, date, time, service.duration_minutes))) {
      return res.status(409).json({
        success: false,
        error: 'This time slot is already booked'
      });
    }

    // Create a walk-in client row (is_walkin=true, no-login email)
    const walkInClient = await getOrCreateWalkInClient(client_name, client_phone);

    const id = uuidv4();
    await query(
      `INSERT INTO appointments (
        id, client_id, barber_id, service_id, service_name, service_price,
        date, time, duration_minutes, status, notes, is_walkin, booking_source
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'confirmed', $10, true, 'barber')`,
      [
        id, walkInClient.id, barberId, service_id, service.name, service.price,
        date, time, service.duration_minutes, notes || null
      ]
    );

    // Get the full appointment details
    const result = await query(
      `SELECT a.*, 
              u1.name as client_name, u1.phone as client_phone,
              u1.avatar_url as client_avatar_url,
              u2.name as barber_name, u2.phone as barber_phone,
              u2.avatar_url as barber_avatar_url
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       WHERE a.id = $1`,
      [id]
    );

    console.log(`🚶 Walk-in appointment booked: ${service.name} at ${time} for ${walkInClient.name}`);

    // ⚡ Real-time: walk-in booked — barber & owner screens update instantly
    try {
      const realtime = require('../services/realtime');
      realtime.emit('appointment:changed', { type: 'walkin', appointmentId: id });
    } catch (rtErr) { console.error('❌ Realtime emit failed (walk-in):', rtErr.message); }

    res.status(201).json({
      success: true,
      data: formatAppointmentRows([result.rows[0]])[0],
      message: 'Walk-in appointment booked successfully'
    });

  } catch (error) {
    console.error('Error booking walk-in appointment:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to book walk-in: ' + error.message
    });
  }
});

// =============================================
// GET /api/appointments/client
// Get client's appointments (WITH AVATAR URLs)
// =============================================
router.get('/client', authenticate, requireClient, async (req, res) => {
  try {
    const clientId = req.userId;
    const { status, date } = req.query;

    let sql = `
      SELECT a.*, 
             u1.name as client_name, u1.phone as client_phone,
             u1.avatar_url as client_avatar_url,
             u2.name as barber_name, u2.phone as barber_phone,
             u2.avatar_url as barber_avatar_url,
             EXISTS (SELECT 1 FROM reviews WHERE appointment_id = a.id) as has_review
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

    // Quarantine holds only while the offer is still unanswered (pending).
    // Once a client accepts (confirmed), it is a real appointment and must show.
    sql += ` AND NOT (COALESCE(a.booking_source, '') IN ('walkin_hold', 'waiting_offer') AND a.status IN ('pending', 'hold'))`;
    sql += ` ORDER BY a.date DESC, a.time DESC`;

    const result = await query(sql, params);

    res.json({
      success: true,
      data: formatAppointmentRows(result.rows)
    });

  } catch (error) {
    console.error('Error fetching client appointments:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch appointments: ' + error.message
    });
  }
});

// =============================================
// GET /api/appointments/barber
// Get barber's appointments (WITH AVATAR URLs & CREDIBILITY)
// ✅ FIXED: Added credibility join to show latest score
// =============================================
router.get('/barber', authenticate, requireBarber, async (req, res) => {
  try {
    const barberId = req.userId;
    const { date, status } = req.query;

    let sql = `
      SELECT a.*, 
             u1.name as client_name, u1.phone as client_phone,
             u1.avatar_url as client_avatar_url,
             u2.name as barber_name, u2.phone as barber_phone,
             u2.avatar_url as barber_avatar_url,
             COALESCE(c.score, 50) as client_credibility,
             EXISTS (SELECT 1 FROM reviews WHERE appointment_id = a.id) as has_review
      FROM appointments a
      LEFT JOIN users u1 ON a.client_id = u1.id
      LEFT JOIN users u2 ON a.barber_id = u2.id
      LEFT JOIN credibility c ON a.client_id = c.client_id
      WHERE a.barber_id = $1
    `;
    const params = [barberId];
    let paramCount = 2;

    if (date) {
      sql += ` AND a.date = $${paramCount++}`;
      params.push(date);
    }

    if (status) {
      sql += ` AND a.status = $${paramCount++}`;
      params.push(status);
    }

    sql += ` ORDER BY a.date ASC, a.time ASC`;

    const result = await query(sql, params);

    res.json({
      success: true,
      data: formatAppointmentRows(result.rows)
    });

  } catch (error) {
    console.error('Error fetching barber appointments:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch appointments: ' + error.message
    });
  }
});

// =============================================
// GET /api/appointments/owner
// Get all appointments (owner only) (WITH AVATAR URLs)
// ✅ FIXED: Proper count query with separate WHERE clause
// =============================================
router.get('/owner', authenticate, requireBarberOrOwner, async (req, res) => {
  try {
    if (req.userRole !== 'owner') {
      return res.status(403).json({
        success: false,
        error: 'Only owners can view all appointments'
      });
    }

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const { status, date } = req.query;

    // ✅ Build WHERE clause separately to avoid regex issues
    // Holds (waiting-list offers) are quarantined from the owner's view while
    // still pending — once accepted (confirmed), they are real appointments.
    let whereClause = "WHERE 1=1 AND NOT (COALESCE(a.booking_source, '') IN ('walkin_hold', 'waiting_offer') AND a.status IN ('pending', 'hold'))";
    const params = [];
    let paramCount = 1;

    if (status) {
      whereClause += ` AND a.status = $${paramCount++}`;
      params.push(status);
    }

    if (date) {
      whereClause += ` AND a.date = $${paramCount++}`;
      params.push(date);
    }

    // ✅ Separate COUNT query with proper WHERE clause
    const countSql = `
      SELECT COUNT(*) as count
      FROM appointments a
      LEFT JOIN users u1 ON a.client_id = u1.id
      LEFT JOIN users u2 ON a.barber_id = u2.id
      LEFT JOIN credibility c ON a.client_id = c.client_id
      ${whereClause}
    `;

    const countResult = await query(countSql, params);
    const total = parseInt(countResult.rows[0]?.count || 0);

    // ✅ Main query with proper WHERE clause
    const mainSql = `
      SELECT a.*, 
             u1.name as client_name, u1.phone as client_phone, u1.email as client_email,
             u1.avatar_url as client_avatar_url,
             u2.name as barber_name, u2.phone as barber_phone, u2.email as barber_email,
             u2.avatar_url as barber_avatar_url,
             COALESCE(c.score, 50) as client_credibility,
             EXISTS (SELECT 1 FROM reviews WHERE appointment_id = a.id) as has_review
      FROM appointments a
      LEFT JOIN users u1 ON a.client_id = u1.id
      LEFT JOIN users u2 ON a.barber_id = u2.id
      LEFT JOIN credibility c ON a.client_id = c.client_id
      ${whereClause}
      ORDER BY a.date DESC, a.time DESC
      LIMIT $${paramCount++} OFFSET $${paramCount++}
    `;

    params.push(limit, offset);

    const result = await query(mainSql, params);

    res.json({
      success: true,
      data: formatAppointmentRows(result.rows),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });

  } catch (error) {
    console.error('Error fetching owner appointments:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch appointments: ' + error.message
    });
  }
});

// =============================================
// GET /api/appointments/:id
// Get a single appointment (WITH AVATAR URLs)
// =============================================
router.get('/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    const result = await query(
      `SELECT a.*, 
              u1.name as client_name, u1.phone as client_phone, u1.email as client_email,
              u1.avatar_url as client_avatar_url,
              u2.name as barber_name, u2.phone as barber_phone, u2.email as barber_email,
              u2.avatar_url as barber_avatar_url,
              COALESCE(c.score, 50) as client_credibility,
              EXISTS (SELECT 1 FROM reviews WHERE appointment_id = a.id) as has_review
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       LEFT JOIN credibility c ON a.client_id = c.client_id
       WHERE a.id = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Appointment not found'
      });
    }

    const appointment = result.rows[0];

    if (userRole === 'client' && appointment.client_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own appointments'
      });
    }

    if (userRole === 'barber' && appointment.barber_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own appointments'
      });
    }

    res.json({
      success: true,
      data: formatAppointmentRows([appointment])[0]
    });

  } catch (error) {
    console.error('Error fetching appointment:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch appointment: ' + error.message
    });
  }
});

// =============================================
// PUT /api/appointments/:id/cancel
// Cancel an appointment
// =============================================
router.put('/:id/cancel', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    const result = await query(
      'SELECT * FROM appointments WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Appointment not found'
      });
    }

    const appointment = result.rows[0];

    if (userRole === 'client' && appointment.client_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only cancel your own appointments'
      });
    }

    if (userRole === 'barber' && appointment.barber_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only cancel appointments for yourself'
      });
    }

    if (appointment.status === 'cancelled') {
      return res.status(400).json({
        success: false,
        error: 'Appointment is already cancelled'
      });
    }

    if (appointment.status === 'completed') {
      return res.status(400).json({
        success: false,
        error: 'Cannot cancel a completed appointment'
      });
    }

    // Holds (waiting-list offers) are managed through the waiting list screen
    if (HOLD_SOURCES.includes(appointment.booking_source)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer — respond to it from the waiting list screen'
      });
    }

    await query(
      'UPDATE appointments SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      ['cancelled', id]
    );

    // ✅ CREDIBILITY IMPACT: no-show (time passed) / late / early cancellation
    // Only when the CLIENT cancels — barber/owner cancels don't penalize the client.
    if (userRole === 'client') {
      try {
        const cancelType = await Credibility.getCancellationType(appointment.date, appointment.time);
        if (cancelType === 'no-show') {
          await Credibility.recordNoShow(appointment.client_id);
        } else {
          await Credibility.recordCancellation(appointment.client_id, cancelType === 'late');
        }
      } catch (credError) {
        console.error('❌ Error recording cancellation credibility:', credError.message);
      }
    }

    // 🕐 The slot just freed up — the waiting list engine tries to refill it
    // (awaited so the response reflects the refill; never lets it crash the cancel)
    try {
      await processFreedSlot(
        appointment.barber_id,
        localDateStr(appointment.date),
        String(appointment.time).substring(0, 5),
        appointment.service_id,
        appointment.duration_minutes,
        appointment.client_id // never re-offer the slot to the person who cancelled it
      );
    } catch (refillError) {
      console.error('❌ Error triggering waiting-list refill:', refillError.message);
    }

    // ⚡ Real-time: slot freed + possibly refilled — refresh every open screen
    try {
      const realtime = require('../services/realtime');
      realtime.emit('appointment:changed', { type: 'cancelled', appointmentId: appointment.id, barberId: appointment.barber_id });
      realtime.emit('waiting:changed', { type: 'refill', barberId: appointment.barber_id });
    } catch (rtErr) { console.error('❌ Realtime emit failed (cancel):', rtErr.message); }

    res.json({
      success: true,
      message: 'Appointment cancelled successfully'
    });

  } catch (error) {
    console.error('Error cancelling appointment:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to cancel appointment: ' + error.message
    });
  }
});

// =============================================
// PUT /api/appointments/:id/no-show
// Barber/owner confirms the client did NOT show up
// =============================================
router.put('/:id/no-show', authenticate, requireBarberOrOwner, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    const result = await query(
      'SELECT * FROM appointments WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Appointment not found'
      });
    }

    const appointment = result.rows[0];

    if (userRole === 'barber' && appointment.barber_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only mark your own appointments as no-shows'
      });
    }

    if (appointment.status === 'cancelled' || appointment.status === 'completed') {
      return res.status(400).json({
        success: false,
        error: 'This appointment is already cancelled or completed'
      });
    }

    // Holds must never be marked as no-shows — the client never accepted
    if (HOLD_SOURCES.includes(appointment.booking_source)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer, not a real booking'
      });
    }

    // Mark as cancelled + record the no-show credibility penalty
    await query(
      'UPDATE appointments SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      ['cancelled', id]
    );

    await Credibility.recordNoShow(appointment.client_id);

    // Notify the client (localized)
    try {
      const { notifyUser } = require('../services/notify');
      notifyUser(
        appointment.client_id,
        'appointment.no_show.client',
        { service: appointment.service_name },
        '/client/appointments'
      );
    } catch (pushError) {
      console.error('❌ Error notifying no-show:', pushError.message);
    }

    // ⚡ Real-time: status changed
    try {
      const realtime = require('../services/realtime');
      realtime.emit('appointment:changed', { type: 'no-show', appointmentId: id });
    } catch (rtErr) { console.error('❌ Realtime emit failed (no-show):', rtErr.message); }

    res.json({
      success: true,
      message: 'Appointment marked as no-show'
    });

  } catch (error) {
    console.error('Error marking no-show:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to mark no-show: ' + error.message
    });
  }
});

// =============================================
// PUT /api/appointments/:id/reschedule
// Reschedule an appointment
// =============================================
router.put('/:id/reschedule', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { date, time } = req.body;
    const userId = req.userId;
    const userRole = req.userRole;

    // Validate date/time format and reject past dates (same rules as booking)
    const { isValidDate, isValidTime, isPastDate, isToday, isPastTime } = require('../utils/validation');
    if (!isValidDate(date) || !isValidTime(time)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid date or time format. Use YYYY-MM-DD and HH:MM'
      });
    }
    if (isPastDate(date) || (isToday(date) && isPastTime(time))) {
      return res.status(400).json({
        success: false,
        error: 'Cannot reschedule to a past time'
      });
    }

    const result = await query(
      'SELECT * FROM appointments WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Appointment not found'
      });
    }

    const appointment = result.rows[0];

    if (userRole === 'client' && appointment.client_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only reschedule your own appointments'
      });
    }

    if (userRole === 'barber' && appointment.barber_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only reschedule appointments for yourself'
      });
    }

    if (appointment.status === 'cancelled') {
      return res.status(400).json({
        success: false,
        error: 'Cannot reschedule a cancelled appointment'
      });
    }

    if (appointment.status === 'completed') {
      return res.status(400).json({
        success: false,
        error: 'Cannot reschedule a completed appointment'
      });
    }

    if (HOLD_SOURCES.includes(appointment.booking_source)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer — respond to it from the waiting list screen'
      });
    }

    const isInBreak = await isTimeInBreak(
      appointment.barber_id, 
      date, 
      time, 
      appointment.duration_minutes
    );
    if (isInBreak) {
      return res.status(409).json({
        success: false,
        error: 'This time overlaps with the barber\'s break time'
      });
    }

    const available = await isSlotAvailable(
      appointment.barber_id, 
      date, 
      time, 
      appointment.duration_minutes,
      id
    );

    if (!available) {
      return res.status(409).json({
        success: false,
        error: 'This time slot is already booked'
      });
    }

    await query(
      `UPDATE appointments 
       SET date = $1, time = $2, status = 'pending', updated_at = CURRENT_TIMESTAMP 
       WHERE id = $3`,
      [date, time, id]
    );

    // ⚡ Real-time reminder: if the rescheduled time is close (e.g. within
    // 15 minutes), the client gets the reminder instantly.
    try {
      const { checkAppointmentReminderNow } = require('../services/reminderService');
      checkAppointmentReminderNow(id).catch(() => {});
    } catch (reminderError) {
      console.error('❌ Error triggering real-time reminder on reschedule:', reminderError.message);
    }

    // ✅ Small credibility penalty for rescheduling (client-initiated only)
    if (userRole === 'client') {
      try {
        await Credibility.recordReschedule(appointment.client_id);
      } catch (credError) {
        console.error('❌ Error recording reschedule credibility:', credError.message);
      }
    }

    // 🕐 The OLD slot freed up — let the waiting list engine refill it
    try {
      await processFreedSlot(
        appointment.barber_id,
        localDateStr(appointment.date),
        String(appointment.time).substring(0, 5),
        appointment.service_id,
        appointment.duration_minutes,
        appointment.client_id
      );
    } catch (refillError) {
      console.error('❌ Error triggering waiting-list refill on reschedule:', refillError.message);
    }

    // ⚡ Real-time: old slot freed, new slot taken
    try {
      const realtime = require('../services/realtime');
      realtime.emit('appointment:changed', { type: 'rescheduled', appointmentId: id });
      realtime.emit('waiting:changed', { type: 'refill', barberId: appointment.barber_id });
    } catch (rtErr) { console.error('❌ Realtime emit failed (reschedule):', rtErr.message); }

    res.json({
      success: true,
      message: 'Appointment rescheduled successfully'
    });

  } catch (error) {
    console.error('Error rescheduling appointment:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to reschedule appointment: ' + error.message
    });
  }
});

// =============================================
// PUT /api/appointments/:id/status
// Update appointment status (barber/owner only)
// ✅ FIXED: Always update credibility/loyalty when status is 'completed'
// =============================================
router.put('/:id/status', authenticate, requireBarberOrOwner, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const userId = req.userId;
    const userRole = req.userRole;

    console.log('📥 [DEBUG] Status update request:', { id, status, userId, userRole });

    if (!status || !['pending', 'confirmed', 'completed', 'cancelled'].includes(status)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid status. Must be pending, confirmed, completed, or cancelled'
      });
    }

    const result = await query(
      'SELECT * FROM appointments WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Appointment not found'
      });
    }

    const appointment = result.rows[0];

    console.log('📥 [DEBUG] Appointment found:', { 
      id: appointment.id, 
      client_id: appointment.client_id,
      current_status: appointment.status,
      new_status: status
    });

    if (userRole === 'barber' && appointment.barber_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only update your own appointments'
      });
    }

    // Holds are managed via the waiting-list offer / walk-in prompt endpoints
    if (HOLD_SOURCES.includes(appointment.booking_source)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer — respond to it from the waiting list or the walk-in prompt'
      });
    }

    // ✅ FIXED: Always update credibility/loyalty when status is 'completed'
    const isCompleting = status === 'completed';

    // ✅ NO-SHOW: staff marking a past appointment as cancelled records a no-show
    const isCancelling = status === 'cancelled';

    console.log('📥 [DEBUG] Is completing?', isCompleting, '| Is cancelling?', isCancelling);

    // Update status
    await query(
      'UPDATE appointments SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [status, id]
    );

    console.log('📤 [DEBUG] Appointment status updated to:', status);

    // ✅ FIXED: Update credibility/loyalty if status is 'completed'
    if (isCompleting) {
      console.log('🔄 [DEBUG] Starting credibility & loyalty update...');
      
      try {
        console.log('📊 [DEBUG] Updating credibility for client:', appointment.client_id);
        const credResult = await Credibility.recordCompleted(appointment.client_id);
        console.log('📊 [DEBUG] Credibility updated:', credResult);
        
        console.log('🪙 [DEBUG] Updating loyalty for client:', appointment.client_id);
        const loyalResult = await Loyalty.recordCompletedAppointment(appointment.client_id);
        console.log('🪙 [DEBUG] Loyalty updated:', loyalResult);
        
        console.log(`✅ [DEBUG] Appointment ${id} marked as completed. Credibility & Loyalty updated.`);
        
      } catch (error) {
        console.error('❌ [DEBUG] Error updating loyalty/credibility:', error.message);
        console.error('📚 [DEBUG] Stack:', error.stack);
      }
    }

    // 🕐 Staff cancelled a real booking — the freed slot goes to the waiting list
    if (isCancelling && appointment.status !== 'cancelled') {
      try {
        processFreedSlot(
          appointment.barber_id,
          localDateStr(appointment.date),
          String(appointment.time).substring(0, 5),
          appointment.service_id,
          appointment.duration_minutes
        ).catch(() => {});
      } catch (refillError) {
        console.error('❌ Error triggering waiting-list refill on cancel:', refillError.message);
      }
    }

    // ✅ Record no-show credibility when a past-due appointment is cancelled by staff.
    // Guard: only record when the appointment was NOT already cancelled — otherwise a
    // second staff 'cancelled' update (e.g. after the no-show sweep already handled it)
    // would double-penalize the client.
    if (isCancelling && appointment.status !== 'cancelled') {
      try {
        const cancelType = await Credibility.getCancellationType(appointment.date, appointment.time);
        if (cancelType === 'no-show') {
          await Credibility.recordNoShow(appointment.client_id);
          console.log(`📵 No-show recorded for appointment ${id} (cancelled by ${userRole})`);
        }
        // Late/early cancellations by staff (future slots) don't penalize the client.
      } catch (credError) {
        console.error('❌ Error recording no-show credibility:', credError.message);
      }
    }

    // Push notifications for completion (review prompt, localized)
    if (isCompleting) {
      try {
        const { notifyUser } = require('../services/notify');
        
        const clientResult = await query('SELECT name FROM users WHERE id = $1', [appointment.client_id]);
        const barberResult = await query('SELECT name FROM users WHERE id = $1', [appointment.barber_id]);
        const clientName = clientResult.rows[0]?.name || 'Client';
        const barberName = barberResult.rows[0]?.name || 'Barber';
        
        const reviewExists = await hasReview(id);
        
        if (!reviewExists) {
          notifyUser(
            appointment.client_id,
            'appointment.completed.client',
            { service: appointment.service_name, barber: barberName },
            '/client/appointments'
          );
        }
        
        notifyUser(
          appointment.barber_id,
          'appointment.completed.barber',
          { client: clientName, service: appointment.service_name },
          '/barber/calendar'
        );
        
        console.log(`📤 [DEBUG] Push notifications sent for appointment ${id}`);
      } catch (pushError) {
        console.error('❌ [DEBUG] Error sending completion notifications:', pushError.message);
      }
    }

    // Push notifications for confirmation (localized)
    if (status === 'confirmed') {
      try {
        const { notifyUser } = require('../services/notify');
        
        const clientResult = await query('SELECT name FROM users WHERE id = $1', [appointment.client_id]);
        const barberResult = await query('SELECT name FROM users WHERE id = $1', [appointment.barber_id]);
        const clientName = clientResult.rows[0]?.name || 'Client';
        const barberName = barberResult.rows[0]?.name || 'Barber';
        
        const formattedDate = localDateStr(appointment.date);
        const formattedTime = String(appointment.time).substring(0, 5);
        
        notifyUser(
          appointment.client_id,
          'appointment.confirmed.client',
          { service: appointment.service_name, barber: barberName, date: formattedDate, time: formattedTime },
          '/client/appointments'
        );
        
        notifyUser(
          appointment.barber_id,
          'appointment.confirmed.barber',
          { client: clientName, service: appointment.service_name, date: formattedDate, time: formattedTime },
          '/barber/calendar'
        );
        
        console.log(`📤 [DEBUG] Push notifications triggered for confirmation of appointment ${id}`);
      } catch (pushError) {
        console.error('❌ [DEBUG] Error triggering push confirmation:', pushError.message);
      }

      // ⚡ Real-time reminder: if the confirmed appointment is close (e.g.
      // within 15 minutes), the client gets the reminder instantly.
      try {
        const { checkAppointmentReminderNow } = require('../services/reminderService');
        checkAppointmentReminderNow(id).catch(() => {});
      } catch (reminderError) {
        console.error('❌ Error triggering real-time reminder on confirm:', reminderError.message);
      }
    }

    const reviewExists = await hasReview(id);

    // ⚡ Real-time: status changed (confirmed / completed / cancelled)
    try {
      const realtime = require('../services/realtime');
      realtime.emit('appointment:changed', { type: 'status', appointmentId: id, status });
    } catch (rtErr) { console.error('❌ Realtime emit failed (status):', rtErr.message); }

    res.json({
      success: true,
      data: {
        hasReview: reviewExists,
        isCompleted: status === 'completed'
      },
      message: `Appointment status updated to ${status}`
    });

  } catch (error) {
    console.error('❌ [DEBUG] Error updating appointment status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update status: ' + error.message
    });
  }
});

module.exports = router;