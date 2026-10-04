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
const { postgresErrorResponse } = require('../utils/dbErrors');
const log = createLogger('APPT');

// ✅ Import models for credibility and loyalty
const Credibility = require('../models/Credibility');
const Loyalty = require('../models/Loyalty');

// ✅ Waiting list engine — refills freed slots automatically
const { processFreedSlot } = require('../services/waitingListService');
const { isActiveHold } = require('../utils/appointmentHolds');

const { uuidParam } = require('../middleware/validateUuid');
const { canBookForBarber } = require('../utils/authorization');
const { hasAppointmentStarted } = require('../utils/appointmentTiming');

const router = express.Router();

// Every appointment route below keys off a UUID; a malformed one is answered
// with 400 here instead of reaching Postgres and coming back as a 500.
router.param('id', uuidParam('appointment ID'));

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
    // A proposed slot is a slot like any other and needs the same treatment:
    // pg hands back a DATE as local midnight, and every screen that renders it
    // compares it against 'YYYY-MM-DD' strings.
    proposed_date: r.proposed_date ? localDateStr(r.proposed_date) : null,
    proposed_time: r.proposed_time ? String(r.proposed_time).substring(0, 5) : null,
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
/**
 * Is this booking a walk-in — i.e. is there nobody who could answer a
 * proposal about it?
 *
 * Two flags can say yes and both are honoured. The appointment's own
 * `is_walkin` marks a booking taken at the counter; the client account's
 * `is_walkin` marks a customer created at the counter with a throwaway email
 * and a random password, so anything sent to that inbox can never be answered.
 * Checking only one of the two would miss half the cases — the seeded history
 * flags the appointment while a live walk-in sets both.
 */
async function isWalkInAppointment(appointment) {
  if (!appointment) return false;
  if (appointment.is_walkin === true) return true;
  if (!appointment.client_id) return false;
  const result = await query('SELECT is_walkin FROM users WHERE id = $1', [appointment.client_id]);
  return result.rows[0]?.is_walkin === true;
}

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

  // Everything the day is committed to, including the slots that live
  // reschedule proposals are holding. A time offered to one client cannot be
  // sold to another, so the hold has to be visible to the booking path too.
  const { bookedRanges } = require('../services/rescheduleService');
  const ranges = await bookedRanges(barberId, date, excludeAppointmentId);

  for (const range of ranges) {
    if (startMinutes < range.end && endMinutes > range.start) {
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

    // A barber's bookings land on their OWN calendar. The barber portal takes
    // walk-ins against the signed-in barber's id and nothing in the app offers
    // "book for a colleague", so an arbitrary barber_id here was simply one
    // barber filling another's day with ghost walk-ins. This sits after the
    // barber lookup so an unknown/malformed id still answers exactly as before.
    if (!canBookForBarber({ requesterId: clientId, requesterRole: userRole, barberId: barber_id })) {
      log.warn(`Booking denied: ${userRole} ${clientId} tried to book on barber ${barber_id}'s calendar`);
      return res.status(403).json({
        success: false,
        error: 'You can only create appointments on your own calendar'
      });
    }

    // The service must belong to the barber being booked. Without this the
    // appointment carried another barber's name, duration and price (and landed
    // on a calendar for a service that barber does not offer).
    if (service.barber_id && service.barber_id !== barber_id) {
      log.warn(`Booking rejected: service ${service_id} belongs to another barber`);
      return res.status(400).json({
        success: false,
        error: 'This service is not offered by the selected barber'
      });
    }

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

    // ⚡ Real-time: the booking's own client, its barber and the owner console
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'appointment:changed',
        { type: isWalkin ? 'walkin' : 'created', appointmentId: id, barberId: barber_id, clientId: bookingClientId },
        { users: [bookingClientId, barber_id], roles: ['owner'] }
      );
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
    // Two clients can pass the availability check at the same instant; the slot
    // index is the thing that actually decides, and losing that race is a 409.
    const conflict = postgresErrorResponse(error);
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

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

    // Same ownership rule as a client booking: a barber may only book a walk-in
    // for a service he actually offers.
    if (service.barber_id && service.barber_id !== barberId) {
      return res.status(400).json({
        success: false,
        error: 'This service is not offered by the selected barber'
      });
    }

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

    // ⚡ Real-time: walk-in booked — the barber whose calendar it lands on, the
    // walk-in customer themself, and the owner console
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'appointment:changed',
        { type: 'walkin', appointmentId: id, barberId, clientId: walkInClient.id },
        { users: [walkInClient.id, barberId], roles: ['owner'] }
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (walk-in):', rtErr.message); }

    res.status(201).json({
      success: true,
      data: formatAppointmentRows([result.rows[0]])[0],
      message: 'Walk-in appointment booked successfully'
    });

  } catch (error) {
    console.error('Error booking walk-in appointment:', error);
    const conflict = postgresErrorResponse(error);
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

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
    if (isActiveHold(appointment)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer — respond to it from the waiting list screen'
      });
    }

    await query(
      'UPDATE appointments SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      ['cancelled', id]
    );

    // A cancellation also kills any proposal still riding on the appointment:
    // nobody should be asked to accept a time that no longer exists.
    await query(
      `UPDATE appointments
          SET proposed_date = NULL, proposed_time = NULL,
              proposal_expires_at = NULL, proposal_by = NULL
        WHERE id = $1`,
      [id]
    );

    // Whoever did NOT cancel gets told. Until now a barber could cancel a
    // booked client in silence, and a client could cancel without the barber
    // ever learning the slot had gone.
    try {
      const { notifyUser } = require('../services/notify');
      const who = await query(
        `SELECT u1.name AS client_name, u2.name AS barber_name
           FROM appointments a
           LEFT JOIN users u1 ON u1.id = a.client_id
           LEFT JOIN users u2 ON u2.id = a.barber_id
          WHERE a.id = $1`,
        [id]
      );
      const names = who.rows[0] || {};
      const when = {
        service: appointment.service_name,
        date: localDateStr(appointment.date),
        time: String(appointment.time).substring(0, 5),
      };

      if (userRole === 'client') {
        notifyUser(
          appointment.barber_id,
          'appointment.cancelled.barber',
          { ...when, client: names.client_name || 'Your client' },
          '/barber/dashboard'
        ).catch(() => {});
      } else {
        notifyUser(
          appointment.client_id,
          'appointment.cancelled.client',
          { ...when, barber: names.barber_name || 'the shop' },
          '/client/calendar'
        ).catch(() => {});
      }
    } catch (notifyError) {
      console.error('❌ Error notifying about the cancellation:', notifyError.message);
    }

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

    // ⚡ Real-time: slot freed + possibly refilled. The cancelled appointment's
    // own client and barber, plus the owner console. The clients still queued for
    // that day are NOT told here — a refill reaches them as an offer of their own
    // (waiting:offer) or not at all, which is the only part that concerns them.
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'appointment:changed',
        { type: 'cancelled', appointmentId: appointment.id, barberId: appointment.barber_id, clientId: appointment.client_id },
        { users: [appointment.client_id, appointment.barber_id], roles: ['owner'] }
      );
      realtime.emit(
        'waiting:changed',
        { type: 'refill', barberId: appointment.barber_id },
        { users: [appointment.barber_id], roles: ['owner'] }
      );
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

    // Holds must never be marked as no-shows — the client never accepted.
    // An ACCEPTED offer is a real booking, so a real no-show is possible.
    if (isActiveHold(appointment)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer, not a real booking'
      });
    }

    // A no-show means the client never came — that is not a fact before the
    // slot begins. Without this, any future appointment could be cancelled and
    // penalized 15 credibility points with one mis-tap.
    if (!hasAppointmentStarted(appointment.date, appointment.time)) {
      return res.status(400).json({
        success: false,
        error: 'This appointment has not started yet — a no-show can only be recorded from its scheduled time'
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

    // ⚡ Real-time: status changed — the client marked absent and their barber
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'appointment:changed',
        { type: 'no-show', appointmentId: id, barberId: appointment.barber_id, clientId: appointment.client_id },
        { users: [appointment.client_id, appointment.barber_id], roles: ['owner'] }
      );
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

    if (isActiveHold(appointment)) {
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

    // ── Who is moving it decides what "moving it" means ───────────────────
    // A client moving their own booking is the owner of that commitment, so it
    // applies at once (and the barber is told). A barber moving someone else's
    // booking is asking, not deciding: the new time is offered to the client,
    // who accepts or declines. Until they answer, the appointment keeps the
    // slot it has and the proposed slot is held for them.
    //
    // A walk-in is the exception, because there is nobody to ask. The customer
    // is standing in the shop, and the account behind the booking cannot log in
    // at all — so a proposal would not be an offer, it would be a dead end: the
    // appointment would stay where it was and the offered slot would sit
    // unsellable until it expired. The barber's new time is simply the time.
    const isWalkIn = await isWalkInAppointment(appointment);
    const proposedByBarber = userRole !== 'client' && !isWalkIn;

    if (proposedByBarber) {
      const { createProposal, loadAppointment } = require('../services/rescheduleService');
      const full = await loadAppointment(id);
      // Idempotent by target: a repeat of the offer already on the table comes
      // back as that proposal (`unchanged`), so one gesture cannot produce two
      // proposals or two client notifications. `null` means the appointment was
      // gone before anything could be offered.
      const proposal = await createProposal(full || appointment, date, time, userId);
      if (!proposal) {
        return res.status(409).json({
          success: false,
          error: 'The appointment changed before the new time could be offered',
        });
      }

      return res.json({
        success: true,
        message: 'New time sent to the client for approval',
        // The client's answer decides whether this becomes a move, so the
        // response says so explicitly — the console renders a proposal, not a
        // rescheduled appointment.
        proposal,
        data: {
          ...formatAppointmentRows([full || appointment])[0],
          ...proposal,
        },
      });
    }

    // A client's own move drops back to 'pending' so the barber re-confirms a
    // time they did not pick. A walk-in the barber moved themselves is already
    // confirmed and nothing about it is in question — it simply happens
    // somewhere else now, so it keeps the status it had.
    //
    // Any proposal still standing dies with the move: the client just chose
    // their own slot, so the old offer is meaningless — and its hold must be
    // released the same instant, or it would sit on the calendar as a phantom
    // until the sweep noticed. Same instant, same statement.
    // The guard on `status` is what makes a deadlock retry safe: the wrapper
    // re-runs this exact statement after a 40P01, and the WHERE is evaluated
    // atomically at write time, so a row that was cancelled or completed while
    // the request waited is refused instead of being resurrected back to
    // 'pending' at a new time.
    const moved = await query(
      `UPDATE appointments 
       SET date = $1, time = $2, status = $3,
           proposed_date = NULL, proposed_time = NULL,
           proposal_expires_at = NULL, proposal_by = NULL,
           updated_at = CURRENT_TIMESTAMP 
       WHERE id = $4
         AND status NOT IN ('cancelled', 'completed')`,
      [date, time, isWalkIn ? appointment.status : 'pending', id]
    );

    if (moved.rowCount === 0) {
      return res.status(409).json({
        success: false,
        error: 'The appointment changed before the new time could be applied'
      });
    }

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

    // The barber used to learn about a client's move by reading the calendar.
    // Only a client's own move is news: when the barber moves a walk-in they are
    // the actor, and telling them about their own change would be noise.
    if (userRole === 'client') {
      try {
        const full = await query(
          `SELECT u.name AS client_name FROM users u WHERE u.id = $1`,
          [appointment.client_id]
        );
        const { notifyUser } = require('../services/notify');
        notifyUser(
          appointment.barber_id,
          'appointment.reschedule.client',
          {
            client: full.rows[0]?.client_name || 'Your client',
            service: appointment.service_name,
            date: localDateStr(date),
            time: String(time).substring(0, 5),
          },
          '/barber/dashboard'
        ).catch(() => {});
      } catch (notifyError) {
        console.error('❌ Error notifying barber of client reschedule:', notifyError.message);
      }
    }

    // ⚡ Real-time: old slot freed, new slot taken — both ends of the move
    // concern the same two people (plus the owner console)
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'appointment:changed',
        { type: 'rescheduled', appointmentId: id, barberId: appointment.barber_id, clientId: appointment.client_id },
        { users: [appointment.client_id, appointment.barber_id], roles: ['owner'] }
      );
      realtime.emit(
        'waiting:changed',
        { type: 'refill', barberId: appointment.barber_id },
        { users: [appointment.barber_id], roles: ['owner'] }
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (reschedule):', rtErr.message); }

    res.json({
      success: true,
      message: 'Appointment rescheduled successfully'
    });

  } catch (error) {
    console.error('Error rescheduling appointment:', error);
    const conflict = postgresErrorResponse(error);
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

    res.status(500).json({
      success: false,
      error: 'Failed to reschedule appointment: ' + error.message
    });
  }
});

// =============================================
// PUT /api/appointments/:id/reschedule/respond
// The client's answer to a proposed new time
// =============================================
router.put('/:id/reschedule/respond', authenticate, requireClient, async (req, res) => {
  try {
    const { id } = req.params;
    const accept = req.body?.accept === true;
    const { loadAppointment, respondToProposal } = require('../services/rescheduleService');

    const appointment = await loadAppointment(id);
    if (!appointment) {
      return res.status(404).json({ success: false, error: 'Appointment not found' });
    }
    if (appointment.client_id !== req.userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only answer proposals for your own appointments'
      });
    }

    const result = await respondToProposal(appointment, accept);
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, error: result.error });
    }

    const fresh = await loadAppointment(id);
    res.json({
      success: true,
      message: accept ? 'Appointment rescheduled successfully' : 'New time declined',
      data: formatAppointmentRows([fresh])[0],
    });

  } catch (error) {
    console.error('Error answering reschedule proposal:', error);
    const conflict = postgresErrorResponse(error);
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

    res.status(500).json({
      success: false,
      error: 'Failed to answer the new time: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/appointments/:id/reschedule
// The barber withdraws a proposal the client has not answered yet
// =============================================
router.delete('/:id/reschedule', authenticate, requireBarberOrOwner, async (req, res) => {
  try {
    const { id } = req.params;
    const { loadAppointment, withdrawProposal, hasLiveProposal } = require('../services/rescheduleService');

    const appointment = await loadAppointment(id);
    if (!appointment) {
      return res.status(404).json({ success: false, error: 'Appointment not found' });
    }
    if (req.userRole === 'barber' && appointment.barber_id !== req.userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only withdraw proposals for your own appointments'
      });
    }
    if (!hasLiveProposal(appointment)) {
      return res.status(409).json({ success: false, error: 'There is no open time proposal' });
    }

    await withdrawProposal(appointment);

    const fresh = await loadAppointment(id);
    res.json({
      success: true,
      message: 'Proposal withdrawn',
      data: formatAppointmentRows([fresh])[0],
    });

  } catch (error) {
    console.error('Error withdrawing reschedule proposal:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to withdraw the proposal: ' + error.message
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

    // Holds are managed via the waiting-list offer / walk-in prompt endpoints.
    // Once accepted they are ordinary appointments and must be completable.
    if (isActiveHold(appointment)) {
      return res.status(400).json({
        success: false,
        error: 'This is a pending offer — respond to it from the waiting list or the walk-in prompt'
      });
    }

    // ── State machine: a status change is one real step forward ──
    // The route used to accept ANY status for ANY row: a cancelled appointment
    // could be "completed" (awarding credibility/loyalty for a haircut that
    // never happened) and a completed one could be completed again on every
    // tap — farming rewards, notifications and waitlist refills. Invalid
    // transitions are refused here, before any write or side effect.
    //
    // Completed and cancelled are terminal for staff-driven changes: history
    // is not rewritten. Re-cancelling a cancelled row stays a harmless no-op
    // (idempotent for a double-tap), and asking a row for the status it
    // already has must not re-run any side effect.
    const current = appointment.status;

    if (current === 'completed') {
      return res.status(400).json({
        success: false,
        error: 'This appointment is already completed and cannot be changed'
      });
    }
    if (current === 'cancelled' && status !== 'cancelled') {
      return res.status(400).json({
        success: false,
        error: 'This appointment was cancelled and cannot be reopened or completed'
      });
    }

    // These flags are true only for a GENUINE transition into that value, so
    // rewards, penalties and notifications can never fire twice for one row.
    const isCompleting = status === 'completed';
    const isConfirming = status === 'confirmed' && current !== 'confirmed';

    // ✅ NO-SHOW: staff marking a past appointment as cancelled records a no-show
    const isCancelling = status === 'cancelled' && current !== 'cancelled';

    // "Completed" means the service happened; the slot begins at date+time, so
    // anything earlier is a mis-tap (a later slot today, a day next week) that
    // used to award +credibility/+loyalty for a haircut that had not happened.
    if (isCompleting && !hasAppointmentStarted(appointment.date, appointment.time)) {
      return res.status(400).json({
        success: false,
        error: 'This appointment has not started yet — it cannot be completed before its scheduled time'
      });
    }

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
    if (isCancelling) {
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
    if (isCancelling) {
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
    if (isConfirming) {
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

    // ⚡ Real-time: status changed (confirmed / completed / cancelled) — the
    // client whose appointment it is and the barber who serves it
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'appointment:changed',
        { type: 'status', appointmentId: id, status, barberId: appointment.barber_id, clientId: appointment.client_id },
        { users: [appointment.client_id, appointment.barber_id], roles: ['owner'] }
      );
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

    // The slot unique index skips cancelled rows, so a cancelled appointment can
    // share a slot with a live one. Reviving it is a conflict, not a server fault
    // — and the raw 23505 detail must not be echoed back to the client.
    const conflict = postgresErrorResponse(error, { 23505: 'That time slot is already taken by another appointment' });
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

    res.status(500).json({
      success: false,
      error: 'Failed to update status: ' + error.message
    });
  }
});

module.exports = router;