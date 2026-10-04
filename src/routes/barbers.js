// src/routes/barbers.js
// Barber routes - list barbers, services, availability, and reviews

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireBarber, requireOwner } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');
const { localTodayStr } = require('../utils/date');
const realtime = require('../services/realtime');

const { uuidParam } = require('../middleware/validateUuid');
const userCache = require('../utils/userCache');
const { canViewBarberRevenue } = require('../utils/authorization');

const router = express.Router();

router.param('id', uuidParam('barber ID'));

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

// =============================================
// GET /api/barbers
// List all barbers (public)
// =============================================
router.get('/', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const offset = (page - 1) * limit;

    const countResult = await query(
      'SELECT COUNT(*) FROM users WHERE role = $1 AND is_active = true',
      ['barber']
    );
    const total = parseInt(countResult.rows[0].count);

    const result = await query(
      `SELECT id, name, email, phone, avatar_url, created_at
       FROM users 
       WHERE role = 'barber' AND is_active = true
       ORDER BY name 
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      data: result.rows,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });

  } catch (error) {
    console.error('Error fetching barbers:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch barbers: ' + error.message
    });
  }
});

// =============================================
// ✅ FIXED: SPECIFIC ROUTES FIRST (BEFORE PARAMETERIZED)
// =============================================

// =============================================
// GET /api/barbers/time-off
// List the authenticated barber's days off
// =============================================
router.get('/time-off', authenticate, requireBarber, async (req, res) => {
  try {
    const { rows } = await query(
      'SELECT id, date, reason FROM barber_time_off WHERE barber_id = $1 ORDER BY date ASC',
      [req.userId]
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('Error fetching time offs:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch time offs: ' + error.message });
  }
});

// =============================================
// POST /api/barbers/time-off
// Add a day off (barber only)
// =============================================
router.post('/time-off', authenticate, requireBarber, async (req, res) => {
  try {
    const { date, reason } = req.body;
    const barberId = req.userId;

    if (!date) {
      return res.status(400).json({
        success: false,
        error: 'Date is required (YYYY-MM-DD)'
      });
    }

    const id = uuidv4();
    await query(
      `INSERT INTO barber_time_off (id, barber_id, date, reason)
       VALUES ($1, $2, $3, $4)`,
      [id, barberId, date, reason || 'Time off']
    );

    // ⚡ Real-time: this barber's own calendar refreshes instantly — their days
    // off are nobody else's business (nobody else is looking at their rota)
    try {
      const realtime = require('../services/realtime');
      realtime.emit('timeoff:changed', { type: 'added', barberId, date }, { users: [barberId] });
    } catch (rtErr) { console.error('❌ Realtime emit failed (time-off add):', rtErr.message); }

    res.json({
      success: true,
      data: { id, barber_id: barberId, date, reason: reason || 'Time off' },
      message: 'Time off added successfully'
    });

  } catch (error) {
    console.error('Error adding time off:', error);
    
    if (error.code === '23505') {
      return res.status(409).json({
        success: false,
        error: 'You already have time off on this date'
      });
    }

    res.status(500).json({
      success: false,
      error: 'Failed to add time off: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/barbers/time-off/:id
// Remove a day off (barber only)
// =============================================
router.delete('/time-off/:id', authenticate, requireBarber, async (req, res) => {
  try {
    const { id } = req.params;
    const barberId = req.userId;

    const result = await query(
      'DELETE FROM barber_time_off WHERE id = $1 AND barber_id = $2 RETURNING id',
      [id, barberId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Time off entry not found'
      });
    }

    // ⚡ Real-time: this barber's own calendar refreshes instantly
    try {
      const realtime = require('../services/realtime');
      realtime.emit('timeoff:changed', { type: 'removed', barberId, timeOffId: id }, { users: [barberId] });
    } catch (rtErr) { console.error('❌ Realtime emit failed (time-off remove):', rtErr.message); }

    res.json({
      success: true,
      message: 'Time off removed successfully'
    });

  } catch (error) {
    console.error('Error removing time off:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to remove time off: ' + error.message
    });
  }
});

// =============================================
// GET /api/barbers/:id - PARAMETERIZED ROUTES (NOW AFTER SPECIFIC ROUTES)
// =============================================

// =============================================
// GET /api/barbers/:id
// Get a single barber (public)
// =============================================
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid barber ID format'
      });
    }

    const result = await query(
      `SELECT id, name, email, phone, avatar_url, created_at
       FROM users 
       WHERE id = $1 AND role = 'barber' AND is_active = true`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Barber not found'
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error fetching barber:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch barber: ' + error.message
    });
  }
});

// =============================================
// GET /api/barbers/:id/services
// Get a barber's services (public)
// =============================================
router.get('/:id/services', async (req, res) => {
  try {
    const { id } = req.params;

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid barber ID format'
      });
    }

    const result = await query(
      `SELECT id, name, description, price, duration_minutes, is_active
       FROM services 
       WHERE barber_id = $1 AND is_active = true
       ORDER BY name`,
      [id]
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching barber services:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch services: ' + error.message
    });
  }
});

// =============================================
// GET /api/barbers/:id/availability
// Get a barber's weekly availability (public)
// =============================================
router.get('/:id/availability', async (req, res) => {
  try {
    const { id } = req.params;

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid barber ID format'
      });
    }

    const result = await query(
      `SELECT day_of_week, is_working, start_time, end_time, break_start, break_end
       FROM barber_availability 
       WHERE barber_id = $1
       ORDER BY day_of_week`,
      [id]
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching availability:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch availability: ' + error.message
    });
  }
});

// =============================================
// GET /api/barbers/:id/available-slots
// Get available time slots for a specific date (public)
// =============================================
router.get('/:id/available-slots', async (req, res) => {
  try {
    const { id } = req.params;
    const { date, duration } = req.query;

    console.log('📅 Available slots request:', { barberId: id, date, duration });

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid barber ID format'
      });
    }

    if (!date) {
      return res.status(400).json({
        success: false,
        error: 'Date is required (YYYY-MM-DD)'
      });
    }

    if (!duration || isNaN(duration)) {
      return res.status(400).json({
        success: false,
        error: 'Duration is required (minutes)'
      });
    }

    const serviceDuration = parseInt(duration);
    const dayOfWeek = new Date(date + 'T00:00:00').getDay();

    // Get barber availability for this day
    const availabilityResult = await query(
      `SELECT * FROM barber_availability 
       WHERE barber_id = $1 AND day_of_week = $2`,
      [id, dayOfWeek]
    );

    if (availabilityResult.rows.length === 0) {
      return res.json({
        success: true,
        data: { slots: [] }
      });
    }

    const dayData = availabilityResult.rows[0];

    if (!dayData.is_working) {
      return res.json({
        success: true,
        data: { slots: [] }
      });
    }

    // Everything the day is committed to: real appointments, plus the slots
    // held by reschedule proposals still waiting on the client's answer. A time
    // being offered to one client is not free for another.
    const { bookedRanges } = require('../services/rescheduleService');
    const bookedTimes = await bookedRanges(id, date);

    console.log('📊 Booked/hold ranges found:', bookedTimes.length);

    console.log('📊 Booked time ranges:', bookedTimes);

    const startTime = timeToMinutes(dayData.start_time);
    const endTime = timeToMinutes(dayData.end_time);
    const interval = 15;

    const breakStart = dayData.break_start ? timeToMinutes(dayData.break_start) : null;
    const breakEnd = dayData.break_end ? timeToMinutes(dayData.break_end) : null;

    const slots = [];

    for (let time = startTime; time + serviceDuration <= endTime; time += interval) {
      const timeStr = minutesToTime(time);
      
      // Check if this slot overlaps with any booked appointment
      let isBooked = false;
      for (const booked of bookedTimes) {
        if (time < booked.end && time + serviceDuration > booked.start) {
          isBooked = true;
          break;
        }
      }

      // Check if slot is during break
      let isBreak = false;
      if (breakStart !== null && breakEnd !== null) {
        if (time < breakEnd && time + serviceDuration > breakStart) {
          isBreak = true;
        }
      }

      // Check if slot is in the past (for today)
      let isPast = false;
      const today = localTodayStr();
      if (date === today) {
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
        isBooked: isBooked,
        isBreak: isBreak,
        isPast: isPast
      });
    }

    const availableSlots = slots.filter(s => s.available);
    console.log('✅ Available slots:', availableSlots.length);

    res.json({
      success: true,
      data: {
        date: date,
        duration: serviceDuration,
        slots: slots,
        workingHours: {
          start: dayData.start_time,
          end: dayData.end_time,
          break: dayData.break_start && dayData.break_end ? {
            start: dayData.break_start,
            end: dayData.break_end
          } : null
        }
      }
    });

  } catch (error) {
    console.error('Error fetching available slots:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch available slots: ' + error.message
    });
  }
});

// =============================================
// PUT /api/barbers/availability
// Update barber's weekly availability (barber only)
// =============================================
router.put('/availability', authenticate, requireBarber, async (req, res) => {
  try {
    const { availability } = req.body;
    const barberId = req.userId;

    if (!availability || !Array.isArray(availability)) {
      return res.status(400).json({
        success: false,
        error: 'Availability array is required'
      });
    }

    for (const day of availability) {
      const { day_of_week, is_working, start_time, end_time, break_start, break_end } = day;

      await query(
        `INSERT INTO barber_availability 
         (id, barber_id, day_of_week, is_working, start_time, end_time, break_start, break_end)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (barber_id, day_of_week) 
         DO UPDATE SET 
           is_working = EXCLUDED.is_working,
           start_time = EXCLUDED.start_time,
           end_time = EXCLUDED.end_time,
           break_start = EXCLUDED.break_start,
           break_end = EXCLUDED.break_end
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
    }

    const result = await query(
      `SELECT day_of_week, is_working, start_time, end_time, break_start, break_end
       FROM barber_availability 
       WHERE barber_id = $1
       ORDER BY day_of_week`,
      [barberId]
    );

    // ⚡ Real-time: the rota (hours AND break) changed — dashboards and
    // calendars on other devices refetch instantly instead of waiting for
    // their next poll. Emitted after the write so a refetch can't race it.
    try {
      realtime.emit('availability:changed', { barberId }, { users: [barberId] });
    } catch (rtErr) {
      console.warn('Realtime emit failed (availability):', rtErr.message);
    }

    res.json({
      success: true,
      data: result.rows,
      message: 'Availability updated successfully'
    });

  } catch (error) {
    console.error('Error updating availability:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update availability: ' + error.message
    });
  }
});

// =============================================
// PUT /api/barbers/:id/status
// Update barber status (owner only)
// =============================================
router.put('/:id/status', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid barber ID format'
      });
    }

    const { status } = req.body;

    if (!status || !['active', 'inactive'].includes(status)) {
      return res.status(400).json({
        success: false,
        error: 'Status must be "active" or "inactive"'
      });
    }

    const userResult = await query(
      'SELECT id, name, role FROM users WHERE id = $1 AND role = $2',
      [id, 'barber']
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Barber not found'
      });
    }

    const barber = userResult.rows[0];
    const isActive = status === 'active';

    await query(
      // Deactivating revokes every token the barber holds (token_version + 1);
      // reactivating does not revive them — a fresh login is required.
      `UPDATE users
          SET is_active = $1,
              token_version = token_version + CASE WHEN $1 THEN 0 ELSE 1 END,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $2`,
      [isActive, id]
    );
    // Deactivating a barber must lock them out on their very next request, so
    // drop the cached row rather than waiting for its TTL to lapse.
    userCache.invalidateUser(id);

    // Real-time: owner barber list should reflect active/inactive instantly
    const realtime = require('../services/realtime');
    realtime.emit(
      'users:changed',
      { type: 'status', userId: barber.id, role: 'barber', status },
      { roles: ['owner'] }
    );

    res.json({
      success: true,
      data: {
        id: barber.id,
        name: barber.name,
        status: status
      },
      message: `${barber.name} is now ${status}`
    });

  } catch (error) {
    console.error('Error updating barber status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update barber status: ' + error.message
    });
  }
});

// =============================================
// GET /api/barbers/:id/reviews
// Get reviews for a specific barber (barber can see their own)
// =============================================
router.get('/:id/reviews', authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid barber ID format'
      });
    }

    const userId = req.userId;
    const userRole = req.userRole;

    // Check if the barber exists
    const barberResult = await query(
      'SELECT id, name FROM users WHERE id = $1 AND role = $2',
      [id, 'barber']
    );

    if (barberResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Barber not found'
      });
    }

    // Check permissions: only the barber themselves or owner can view
    if (userRole === 'barber' && userId !== id) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own reviews'
      });
    }

    if (userRole === 'client') {
      return res.status(403).json({
        success: false,
        error: 'Clients cannot view barber reviews'
      });
    }

    const barber = barberResult.rows[0];

    // 1. Overall stats
    const statsResult = await query(
      `SELECT 
        COUNT(*) as total_reviews,
        AVG(rating) as avg_rating,
        AVG(service_rating) as avg_service_rating,
        MIN(rating) as min_rating,
        MAX(rating) as max_rating,
        COUNT(*) FILTER (WHERE rating >= 4) as positive_reviews,
        COUNT(*) FILTER (WHERE rating <= 2) as negative_reviews,
        COUNT(DISTINCT client_id) as unique_clients
       FROM reviews
       WHERE barber_id = $1`,
      [id]
    );

    const stats = statsResult.rows[0] || {
      total_reviews: 0,
      avg_rating: 0,
      avg_service_rating: 0,
      min_rating: 0,
      max_rating: 0,
      positive_reviews: 0,
      negative_reviews: 0,
      unique_clients: 0
    };

    // 2. Best services (at least 2 reviews)
    const bestServices = await query(
      `SELECT 
        s.id as service_id,
        s.name as service_name,
        COUNT(r.id) as review_count,
        AVG(r.service_rating) as avg_rating
       FROM reviews r
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1 AND r.service_id IS NOT NULL
       GROUP BY s.id, s.name
       HAVING COUNT(r.id) >= 2
       ORDER BY avg_rating DESC
       LIMIT 3`,
      [id]
    );

    // 3. Worst services (at least 2 reviews)
    const worstServices = await query(
      `SELECT 
        s.id as service_id,
        s.name as service_name,
        COUNT(r.id) as review_count,
        AVG(r.service_rating) as avg_rating
       FROM reviews r
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1 AND r.service_id IS NOT NULL
       GROUP BY s.id, s.name
       HAVING COUNT(r.id) >= 2
       ORDER BY avg_rating ASC
       LIMIT 3`,
      [id]
    );

    // 4. Recent reviews (last 5)
    const recentReviews = await query(
      `SELECT r.*, 
              u.name as client_name,
              u.avatar_url as client_avatar,
              s.name as service_name
       FROM reviews r
       LEFT JOIN users u ON r.client_id = u.id
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1
       ORDER BY r.created_at DESC
       LIMIT 5`,
      [id]
    );

    // 5. Rating distribution
    const distribution = await query(
      `SELECT 
        rating,
        COUNT(*) as count
       FROM reviews
       WHERE barber_id = $1
       GROUP BY rating
       ORDER BY rating DESC`,
      [id]
    );

    res.json({
      success: true,
      data: {
        barber: {
          id: barber.id,
          name: barber.name
        },
        stats: {
          totalReviews: parseInt(stats.total_reviews) || 0,
          averageRating: parseFloat(stats.avg_rating) || 0,
          averageServiceRating: parseFloat(stats.avg_service_rating) || 0,
          positiveReviews: parseInt(stats.positive_reviews) || 0,
          negativeReviews: parseInt(stats.negative_reviews) || 0,
          uniqueClients: parseInt(stats.unique_clients) || 0
        },
        bestServices: bestServices.rows.map(s => ({
          service_name: s.service_name,
          review_count: parseInt(s.review_count) || 0,
          avg_rating: parseFloat(s.avg_rating) || 0
        })),
        worstServices: worstServices.rows.map(s => ({
          service_name: s.service_name,
          review_count: parseInt(s.review_count) || 0,
          avg_rating: parseFloat(s.avg_rating) || 0
        })),
        recentReviews: recentReviews.rows,
        distribution: distribution.rows.map(d => ({
          rating: parseInt(d.rating),
          count: parseInt(d.count)
        }))
      }
    });

  } catch (error) {
    console.error('Error fetching barber reviews:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch reviews: ' + error.message
    });
  }
});

// =============================================
// GET /api/barbers/:id/revenue-data
// Returns weekly + monthly revenue for the barber dashboard charts.
// Avoids 28-31 individual API calls per page load.
// =============================================
router.get('/:id/revenue-data', authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    // A barber's takings are his own business — and the owner's. Any
    // authenticated account used to be able to read any barber's numbers just
    // by knowing the id: a client could price up the shop's week, and one
    // barber could read another's.
    if (!canViewBarberRevenue({ requesterId: req.userId, requesterRole: req.userRole, barberId: id })) {
      return res.status(403).json({
        success: false,
        error: 'Access denied'
      });
    }

    const today = new Date();
    const todayStr = localTodayStr();

    // ── Weekly: last 7 days ────────────────────────────────
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - 6);
    const weekStartStr = `${weekStart.getFullYear()}-${String(weekStart.getMonth()+1).padStart(2,'0')}-${String(weekStart.getDate()).padStart(2,'0')}`;

    const weekResult = await query(
      `SELECT date, COALESCE(SUM(service_price), 0)::int AS revenue
       FROM appointments
       WHERE barber_id = $1 AND date >= $2 AND date <= $3 AND status = 'completed'
       GROUP BY date ORDER BY date`,
      [id, weekStartStr, todayStr]
    );

    // Build full 7-day array (fill zeros for missing days)
    const weeklyData = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const ds = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      const found = weekResult.rows.find(r => {
        const rd = typeof r.date === 'string' ? r.date : `${r.date.getFullYear()}-${String(r.date.getMonth()+1).padStart(2,'0')}-${String(r.date.getDate()).padStart(2,'0')}`;
        return rd === ds;
      });
      weeklyData.push({ day: 6 - i, amount: found ? found.revenue : 0 });
    }

    // ── Monthly: all days of current month ──────────────────
    const year = today.getFullYear();
    const month = today.getMonth();
    const monthStartStr = `${year}-${String(month+1).padStart(2,'0')}-01`;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const monthEndStr = `${year}-${String(month+1).padStart(2,'0')}-${String(daysInMonth).padStart(2,'0')}`;

    const monthResult = await query(
      `SELECT EXTRACT(DAY FROM date)::int AS day_num, COALESCE(SUM(service_price), 0)::int AS revenue       FROM appointments WHERE barber_id = $1 AND date >= $2 AND date <= $3 AND status = 'completed'
       GROUP BY EXTRACT(DAY FROM date) ORDER BY day_num`,
      [id, monthStartStr, monthEndStr]
    );

    // Build full daysInMonth array (fill zeros for missing days)
    const monthlyMap = {};
    monthResult.rows.forEach((r) => { monthlyMap[r.day_num] = r.revenue; });
    const monthlyData = Array.from({ length: daysInMonth }, (_, i) => ({
      day: i + 1,
      amount: monthlyMap[i + 1] || 0
    }));

    res.json({
      success: true,
      data: { weekly: weeklyData, monthly: monthlyData }
    });
  } catch (error) {
    console.error('❌ Error fetching revenue data:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch revenue data: ' + error.message });
  }
});

module.exports = router;