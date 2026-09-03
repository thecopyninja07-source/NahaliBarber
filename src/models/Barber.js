// src/models/Barber.js
// Barber model - availability, time off, and barber-specific operations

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
 * Convert minutes to time string (HH:MM)
 */
function minutesToTime(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

/**
 * Get day of week from date string (0 = Sunday)
 */
function getDayOfWeek(dateStr) {
  return new Date(dateStr + 'T00:00:00').getDay();
}

/**
 * Check if a time range overlaps with break
 */
function isOverlappingBreak(startMinutes, endMinutes, breakStart, breakEnd) {
  if (!breakStart || !breakEnd) return false;
  return startMinutes < breakEnd && endMinutes > breakStart;
}

// =============================================
// BARBER MODEL FUNCTIONS
// =============================================

/**
 * Get all barbers with optional pagination
 */
async function findAll(limit = 50, offset = 0) {
  const result = await query(
    `SELECT id, name, email, phone, avatar_url, created_at
     FROM users 
     WHERE role = 'barber' 
     ORDER BY name 
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );
  return result.rows;
}

/**
 * Count total barbers
 */
async function countAll() {
  const result = await query('SELECT COUNT(*) FROM users WHERE role = $1', ['barber']);
  return parseInt(result.rows[0].count);
}

/**
 * Get a single barber by ID
 */
async function findById(id) {
  const result = await query(
    `SELECT id, name, email, phone, avatar_url, created_at
     FROM users 
     WHERE id = $1 AND role = 'barber'`,
    [id]
  );
  return result.rows[0] || null;
}

// =============================================
// AVAILABILITY
// =============================================

/**
 * Get a barber's weekly availability
 */
async function getAvailability(barberId) {
  const result = await query(
    `SELECT day_of_week, is_working, start_time, end_time, break_start, break_end
     FROM barber_availability 
     WHERE barber_id = $1
     ORDER BY day_of_week`,
    [barberId]
  );
  return result.rows;
}

/**
 * Get a barber's availability for a specific day
 */
async function getAvailabilityForDay(barberId, dayOfWeek) {
  const result = await query(
    `SELECT is_working, start_time, end_time, break_start, break_end
     FROM barber_availability 
     WHERE barber_id = $1 AND day_of_week = $2`,
    [barberId, dayOfWeek]
  );
  return result.rows[0] || null;
}

/**
 * Update a barber's weekly availability (upsert)
 */
async function updateAvailability(barberId, availability) {
  const results = [];

  for (const day of availability) {
    const { day_of_week, is_working, start_time, end_time, break_start, break_end } = day;

    const result = await query(
      `INSERT INTO barber_availability 
       (id, barber_id, day_of_week, is_working, start_time, end_time, break_start, break_end)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (barber_id, day_of_week) 
       DO UPDATE SET 
         is_working = EXCLUDED.is_working,
         start_time = EXCLUDED.start_time,
         end_time = EXCLUDED.end_time,
         break_start = EXCLUDED.break_start,
         break_end = EXCLUDED.break_end,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        uuidv4(),
        barberId,
        day_of_week,
        is_working || false,
        start_time || null,
        end_time || null,
        break_start || null,
        break_end || null
      ]
    );

    results.push(result.rows[0]);
  }

  return results;
}

/**
 * Check if a barber is working on a specific date
 */
async function isWorkingOnDate(barberId, date) {
  const dayOfWeek = getDayOfWeek(date);

  // Check time off first
  const timeOff = await hasTimeOff(barberId, date);
  if (timeOff) {
    return false;
  }

  // Check availability
  const availability = await getAvailabilityForDay(barberId, dayOfWeek);
  if (!availability || !availability.is_working) {
    return false;
  }

  return true;
}

/**
 * Get a barber's working hours for a specific date
 */
async function getWorkingHoursForDate(barberId, date) {
  const dayOfWeek = getDayOfWeek(date);

  // Check time off
  const timeOff = await hasTimeOff(barberId, date);
  if (timeOff) {
    return null;
  }

  // Get availability
  const availability = await getAvailabilityForDay(barberId, dayOfWeek);
  if (!availability || !availability.is_working) {
    return null;
  }

  return availability;
}

// =============================================
// TIME OFF
// =============================================

/**
 * Get all time off entries for a barber
 */
async function getTimeOff(barberId, startDate = null, endDate = null) {
  let sql = 'SELECT * FROM barber_time_off WHERE barber_id = $1';
  const params = [barberId];
  let paramCount = 2;

  if (startDate) {
    sql += ` AND date >= $${paramCount++}`;
    params.push(startDate);
  }

  if (endDate) {
    sql += ` AND date <= $${paramCount++}`;
    params.push(endDate);
  }

  sql += ` ORDER BY date`;

  const result = await query(sql, params);
  return result.rows;
}

/**
 * Check if a barber has time off on a specific date
 */
async function hasTimeOff(barberId, date) {
  const result = await query(
    'SELECT * FROM barber_time_off WHERE barber_id = $1 AND date = $2',
    [barberId, date]
  );
  return result.rows.length > 0;
}

/**
 * Add a time off entry
 */
async function addTimeOff(barberId, date, reason = null) {
  const id = uuidv4();

  const result = await query(
    `INSERT INTO barber_time_off (id, barber_id, date, reason)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [id, barberId, date, reason || 'Time off']
  );

  return result.rows[0];
}

/**
 * Remove a time off entry
 */
async function removeTimeOff(id, barberId) {
  const result = await query(
    'DELETE FROM barber_time_off WHERE id = $1 AND barber_id = $2 RETURNING id',
    [id, barberId]
  );
  return result.rows[0] || null;
}

// =============================================
// BARBER STATS
// =============================================

/**
 * Get barber statistics (appointments count, revenue, etc.)
 */
async function getStats(barberId, startDate = null, endDate = null) {
  let sql = `
    SELECT 
      COUNT(*) as total_appointments,
      COUNT(*) FILTER (WHERE status = 'completed') as completed_appointments,
      COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled_appointments,
      COUNT(*) FILTER (WHERE status = 'pending') as pending_appointments,
      COUNT(*) FILTER (WHERE status = 'confirmed') as confirmed_appointments,
      COALESCE(SUM(service_price) FILTER (WHERE status = 'completed'), 0) as total_revenue
    FROM appointments
    WHERE barber_id = $1
  `;
  const params = [barberId];
  let paramCount = 2;

  if (startDate) {
    sql += ` AND date >= $${paramCount++}`;
    params.push(startDate);
  }

  if (endDate) {
    sql += ` AND date <= $${paramCount++}`;
    params.push(endDate);
  }

  const result = await query(sql, params);
  return result.rows[0];
}

/**
 * Get barber's top services
 */
async function getTopServices(barberId, limit = 5) {
  const result = await query(
    `SELECT service_name, COUNT(*) as count, SUM(service_price) as revenue
     FROM appointments
     WHERE barber_id = $1 AND status = 'completed'
     GROUP BY service_name
     ORDER BY count DESC
     LIMIT $2`,
    [barberId, limit]
  );
  return result.rows;
}

/**
 * Get barber's daily appointments for a specific date
 */
async function getDailyAppointments(barberId, date) {
  const result = await query(
    `SELECT a.*, 
            u.name as client_name, u.phone as client_phone
     FROM appointments a
     LEFT JOIN users u ON a.client_id = u.id
     WHERE a.barber_id = $1 AND a.date = $2
     ORDER BY a.time ASC`,
    [barberId, date]
  );
  return result.rows;
}

// =============================================
// ✅ FIXED: Generate available time slots with proper break handling
// =============================================

/**
 * Generate available time slots for a barber on a specific date
 */
async function generateAvailableSlots(barberId, date, serviceDuration) {
  const dayOfWeek = getDayOfWeek(date);
  const today = localTodayStr();
  const isToday = date === today;

  // Get working hours
  const workingHours = await getWorkingHoursForDate(barberId, date);
  if (!workingHours) {
    return [];
  }

  // Get booked appointments
  const bookedResult = await query(
    `SELECT time, duration_minutes FROM appointments 
     WHERE barber_id = $1 AND date = $2 AND status != 'cancelled'`,
    [barberId, date]
  );

  const bookedTimes = bookedResult.rows.map(b => ({
    start: timeToMinutes(b.time),
    end: timeToMinutes(b.time) + (b.duration_minutes || 30)
  }));

  // Parse break times
  const breakStart = workingHours.break_start ? timeToMinutes(workingHours.break_start) : null;
  const breakEnd = workingHours.break_end ? timeToMinutes(workingHours.break_end) : null;

  // Generate slots
  const startTime = timeToMinutes(workingHours.start_time);
  const endTime = timeToMinutes(workingHours.end_time);
  const interval = 15;
  const slots = [];

  for (let time = startTime; time + serviceDuration <= endTime; time += interval) {
    const timeStr = minutesToTime(time);

    // Check if booked
    let isBooked = false;
    for (const booked of bookedTimes) {
      if (time < booked.end && time + serviceDuration > booked.start) {
        isBooked = true;
        break;
      }
    }

    // ✅ FIXED: Simplified break check - any overlap with break makes it unavailable
    let isBreak = false;
    if (breakStart !== null && breakEnd !== null) {
      if (time < breakEnd && time + serviceDuration > breakStart) {
        isBreak = true;
      }
    }

    // Check if past (for today)
    let isPast = false;
    if (isToday) {
      const now = new Date();
      const currentMinutes = now.getHours() * 60 + now.getMinutes();
      if (time < currentMinutes) {
        isPast = true;
      }
    }

    slots.push({
      time: timeStr,
      startMinutes: time,
      endMinutes: time + serviceDuration,
      available: !isBooked && !isBreak && !isPast,
      isBooked,
      isBreak,
      isPast
    });
  }

  return slots;
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  // Basic barber operations
  findAll,
  countAll,
  findById,

  // Availability
  getAvailability,
  getAvailabilityForDay,
  updateAvailability,
  isWorkingOnDate,
  getWorkingHoursForDate,

  // Time off
  getTimeOff,
  hasTimeOff,
  addTimeOff,
  removeTimeOff,

  // Stats
  getStats,
  getTopServices,
  getDailyAppointments,

  // Helpers
  timeToMinutes,
  minutesToTime,
  getDayOfWeek,
  generateAvailableSlots,
};