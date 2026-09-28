// src/routes/owner.js
// Owner routes - dashboard, analytics, client management, barber stats, credibility rules

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireOwner } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');
const { localDateStr } = require('../utils/date');

const { uuidParam } = require('../middleware/validateUuid');

const router = express.Router();

router.param('id', uuidParam('ID'));

// =============================================
// GET /api/owner/clients
// Get all clients with their credibility and loyalty data
// =============================================
router.get('/clients', authenticate, requireOwner, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const { search, sort } = req.query;

    let sql = `
      SELECT 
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
    `;
    const params = [];
    let paramCount = 1;

    if (search) {
      sql += ` AND (u.name ILIKE $${paramCount} OR u.email ILIKE $${paramCount} OR u.phone ILIKE $${paramCount})`;
      params.push(`%${search}%`);
      paramCount++;
    }

    const countSql = sql.replace(
      /SELECT .*? FROM/,
      'SELECT COUNT(*) FROM'
    );
    const countResult = await query(countSql, params);
    const total = parseInt(countResult.rows[0].count);

    if (sort === 'name') {
      sql += ` ORDER BY u.name ASC`;
    } else if (sort === 'newest') {
      sql += ` ORDER BY u.created_at DESC`;
    } else if (sort === 'credibility') {
      sql += ` ORDER BY c.score DESC NULLS LAST`;
    } else if (sort === 'loyalty') {
      sql += ` ORDER BY l.points DESC NULLS LAST`;
    } else {
      sql += ` ORDER BY u.created_at DESC`;
    }

    sql += ` LIMIT $${paramCount++} OFFSET $${paramCount++}`;
    params.push(limit, offset);

    const result = await query(sql, params);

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
    console.error('Error fetching clients:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch clients: ' + error.message
    });
  }
});

// =============================================
// GET /api/owner/clients/:id
// Get a specific client's full details
// =============================================
router.get('/clients/:id', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;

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
      WHERE u.id = $1 AND u.role = 'client'`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Client not found'
      });
    }

    const appointments = await query(
      `SELECT id, date, time, service_name, status, created_at
       FROM appointments
       WHERE client_id = $1
       ORDER BY date DESC, time DESC
       LIMIT 20`,
      [id]
    );

    res.json({
      success: true,
      data: {
        ...result.rows[0],
        appointments: appointments.rows.map(a => ({
          ...a,
          date: localDateStr(a.date),
          time: a.time ? String(a.time).substring(0, 5) : a.time
        }))
      }
    });

  } catch (error) {
    console.error('Error fetching client:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch client: ' + error.message
    });
  }
});

// =============================================
// GET /api/owner/barbers
// Get all barbers with performance metrics and review stats
// =============================================
router.get('/barbers', authenticate, requireOwner, async (req, res) => {
  try {
    const result = await query(
      `SELECT 
        u.id, 
        u.name, 
        u.email, 
        u.phone, 
        u.avatar_url, 
        u.created_at,
        u.is_active,
        COALESCE(COUNT(DISTINCT a.id), 0) as total_appointments,
        COALESCE(COUNT(DISTINCT a.id) FILTER (WHERE a.status = 'completed'), 0) as completed_appointments,
        COALESCE(SUM(a.service_price) FILTER (WHERE a.status = 'completed'), 0) as total_revenue,
        COALESCE(AVG(c.score), 0) as avg_credibility,
        COALESCE(AVG(r.rating), 0) as avg_rating,
        COALESCE(COUNT(DISTINCT r.id), 0) as total_reviews,
        COALESCE(COUNT(DISTINCT r.id) FILTER (WHERE r.rating >= 4), 0) as positive_reviews
      FROM users u
      LEFT JOIN appointments a ON u.id = a.barber_id
      LEFT JOIN credibility c ON a.client_id = c.client_id
      LEFT JOIN reviews r ON u.id = r.barber_id
      WHERE u.role = 'barber'
      GROUP BY u.id
      ORDER BY u.name ASC`
    );

    const formattedBarbers = result.rows.map(barber => ({
      id: barber.id,
      name: barber.name,
      email: barber.email,
      phone: barber.phone,
      avatar_url: barber.avatar_url,
      created_at: barber.created_at,
      is_active: barber.is_active,
      status: barber.is_active ? 'active' : 'inactive',
      appointments: parseInt(barber.total_appointments) || 0,
      completed: parseInt(barber.completed_appointments) || 0,
      revenue: parseFloat(barber.total_revenue) || 0,
      credibility: parseFloat(barber.avg_credibility) || 0,
      rating: parseFloat(barber.avg_rating) || 0,
      totalReviews: parseInt(barber.total_reviews) || 0,
      positiveReviews: parseInt(barber.positive_reviews) || 0,
    }));

    res.json({
      success: true,
      data: formattedBarbers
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
// GET /api/owner/barbers/:id/reviews
// Get detailed review analytics for a specific barber
// =============================================
router.get('/barbers/:id/reviews', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;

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

    const barber = barberResult.rows[0];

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

    const bestServices = await query(
      `SELECT 
        s.id as service_id,
        s.name as service_name,
        COUNT(r.id) as review_count,
        AVG(r.service_rating) as avg_rating,
        AVG(r.rating) as avg_barber_rating
       FROM reviews r
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1 AND r.service_id IS NOT NULL
       GROUP BY s.id, s.name
       HAVING COUNT(r.id) >= 3
       ORDER BY avg_rating DESC
       LIMIT 5`,
      [id]
    );

    const worstServices = await query(
      `SELECT 
        s.id as service_id,
        s.name as service_name,
        COUNT(r.id) as review_count,
        AVG(r.service_rating) as avg_rating,
        AVG(r.rating) as avg_barber_rating
       FROM reviews r
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1 AND r.service_id IS NOT NULL
       GROUP BY s.id, s.name
       HAVING COUNT(r.id) >= 3
       ORDER BY avg_rating ASC
       LIMIT 5`,
      [id]
    );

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
       LIMIT 10`,
      [id]
    );

    const trendResult = await query(
      `SELECT 
        DATE_TRUNC('month', created_at) as month,
        AVG(rating) as avg_rating,
        COUNT(*) as review_count
       FROM reviews
       WHERE barber_id = $1
       GROUP BY DATE_TRUNC('month', created_at)
       ORDER BY month DESC
       LIMIT 6`,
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
          minRating: parseFloat(stats.min_rating) || 0,
          maxRating: parseFloat(stats.max_rating) || 0,
          positiveReviews: parseInt(stats.positive_reviews) || 0,
          negativeReviews: parseInt(stats.negative_reviews) || 0,
          uniqueClients: parseInt(stats.unique_clients) || 0
        },
        bestServices: bestServices.rows.map(s => ({
          ...s,
          avg_rating: parseFloat(s.avg_rating) || 0,
          avg_barber_rating: parseFloat(s.avg_barber_rating) || 0,
          review_count: parseInt(s.review_count) || 0
        })),
        worstServices: worstServices.rows.map(s => ({
          ...s,
          avg_rating: parseFloat(s.avg_rating) || 0,
          avg_barber_rating: parseFloat(s.avg_barber_rating) || 0,
          review_count: parseInt(s.review_count) || 0
        })),
        distribution: distribution.rows.map(d => ({
          rating: parseInt(d.rating),
          count: parseInt(d.count)
        })),
        recentReviews: recentReviews.rows,
        trend: trendResult.rows.map(t => ({
          month: t.month,
          avg_rating: parseFloat(t.avg_rating) || 0,
          review_count: parseInt(t.review_count) || 0
        }))
      }
    });

  } catch (error) {
    console.error('Error fetching barber reviews:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch barber reviews: ' + error.message
    });
  }
});

// =============================================
// GET /api/owner/credibility/rules
// Get credibility rules (owner only)
// =============================================
router.get('/credibility/rules', authenticate, requireOwner, async (req, res) => {
  try {
    const result = await query(
      `SELECT credibility_rules FROM shop_settings WHERE id = 1`
    );

    if (result.rows.length === 0 || !result.rows[0].credibility_rules) {
      return res.json({
        success: true,
        data: {
          show_up_bonus: 5,
          no_show_penalty: 15,
          streak_bonus: 10,
          min_credibility: 30,
          late_cancellation_penalty: 8,
          free_cancellation_threshold: 100
        }
      });
    }

    const rules = result.rows[0].credibility_rules;
    res.json({
      success: true,
      data: {
        show_up_bonus: rules.show_up_bonus || 5,
        no_show_penalty: rules.no_show_penalty || 15,
        streak_bonus: rules.streak_bonus || 10,
        min_credibility: rules.min_credibility || 30,
        late_cancellation_penalty: rules.late_cancellation_penalty || 8,
        free_cancellation_threshold: rules.free_cancellation_threshold || 100
      }
    });

  } catch (error) {
    console.error('Error fetching credibility rules:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch credibility rules: ' + error.message
    });
  }
});

// =============================================
// PUT /api/owner/credibility/rules
// Update credibility rules (owner only)
// =============================================
router.put('/credibility/rules', authenticate, requireOwner, async (req, res) => {
  try {
    const {
      show_up_bonus,
      no_show_penalty,
      streak_bonus,
      min_credibility,
      late_cancellation_penalty,
      free_cancellation_threshold
    } = req.body;

    if (show_up_bonus !== undefined && (show_up_bonus < 0 || show_up_bonus > 100)) {
      return res.status(400).json({
        success: false,
        error: 'Show up bonus must be between 0 and 100'
      });
    }

    if (no_show_penalty !== undefined && (no_show_penalty < 0 || no_show_penalty > 100)) {
      return res.status(400).json({
        success: false,
        error: 'No show penalty must be between 0 and 100'
      });
    }

    if (min_credibility !== undefined && (min_credibility < 0 || min_credibility > 100)) {
      return res.status(400).json({
        success: false,
        error: 'Minimum credibility must be between 0 and 100'
      });
    }

    if (late_cancellation_penalty !== undefined && (late_cancellation_penalty < 0 || late_cancellation_penalty > 100)) {
      return res.status(400).json({
        success: false,
        error: 'Late cancellation penalty must be between 0 and 100'
      });
    }

    if (free_cancellation_threshold !== undefined && (free_cancellation_threshold < 0 || free_cancellation_threshold > 100)) {
      return res.status(400).json({
        success: false,
        error: 'Free cancellation threshold must be between 0 and 100'
      });
    }

    const existingResult = await query(
      'SELECT credibility_rules FROM shop_settings WHERE id = 1'
    );
    const existing = (existingResult.rows[0] && existingResult.rows[0].credibility_rules) || {};

    const rules = {
      ...existing,
      show_up_bonus: show_up_bonus !== undefined ? show_up_bonus : (existing.show_up_bonus ?? 5),
      no_show_penalty: no_show_penalty !== undefined ? no_show_penalty : (existing.no_show_penalty ?? 15),
      streak_bonus: streak_bonus !== undefined ? streak_bonus : (existing.streak_bonus ?? 10),
      min_credibility: min_credibility !== undefined ? min_credibility : (existing.min_credibility ?? 30),
      late_cancellation_penalty: late_cancellation_penalty !== undefined ? late_cancellation_penalty : (existing.late_cancellation_penalty ?? 8),
      free_cancellation_threshold: free_cancellation_threshold !== undefined ? free_cancellation_threshold : (existing.free_cancellation_threshold ?? 100)
    };

    await query(
      `UPDATE shop_settings 
       SET credibility_rules = $1, updated_at = CURRENT_TIMESTAMP 
       WHERE id = 1`,
      [rules]
    );

    res.json({
      success: true,
      data: rules,
      message: 'Credibility rules updated successfully'
    });

  } catch (error) {
    console.error('Error updating credibility rules:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update credibility rules: ' + error.message
    });
  }
});

// =============================================
// ✅ FIXED: GET /api/owner/analytics
// Get full analytics dashboard data with proper period filtering
// =============================================
router.get('/analytics', authenticate, requireOwner, async (req, res) => {
  try {
    const { period = 'daily' } = req.query;

    const today = new Date();
    const todayStr = localDateStr(today);
    
    // =============================================
    // KPI PERIOD: Today/This Week/This Month
    // =============================================
    let kpiStartDate = new Date();
    let kpiDays = 1;
    
    if (period === 'daily') {
      // Today only
      kpiStartDate = new Date(today);
      kpiDays = 1;
    } else if (period === 'weekly') {
      // This week (Sunday to Saturday)
      const dayOfWeek = today.getDay(); // 0 = Sunday
      kpiStartDate = new Date(today);
      kpiStartDate.setDate(today.getDate() - dayOfWeek);
      kpiDays = 7;
    } else if (period === 'monthly') {
      // This month (1st to today)
      kpiStartDate = new Date(today.getFullYear(), today.getMonth(), 1);
      kpiDays = today.getDate();
    }

    const kpiStartDateStr = localDateStr(kpiStartDate);
    const kpiEndDateStr = todayStr;

    // =============================================
    // CHART PERIOD: Last 7 days/Last 4 weeks/January to December
    // =============================================
    let chartLabelFormat = 'day';
    
    if (period === 'daily') {
      chartLabelFormat = 'day';
    } else if (period === 'weekly') {
      chartLabelFormat = 'week';
    } else if (period === 'monthly') {
      chartLabelFormat = 'month';
    }

    console.log(`📊 Analytics: period=${period}`);
    console.log(`   KPIs: ${kpiStartDateStr} to ${kpiEndDateStr}`);

    // =============================================
    // 1. REVENUE (KPI - FILTERED BY PERIOD)
    // =============================================
    const revenueResult = await query(
      `SELECT 
        COALESCE(SUM(service_price), 0) as total
       FROM appointments
       WHERE date >= $1 AND date <= $2 AND status = 'completed'`,
      [kpiStartDateStr, kpiEndDateStr]
    );
    const totalRevenue = parseFloat(revenueResult.rows[0]?.total || 0);

    // =============================================
    // 2. APPOINTMENTS (KPI - FILTERED BY PERIOD)
    // =============================================
    const appointmentsResult = await query(
      `SELECT 
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'completed') as completed,
        COUNT(*) FILTER (WHERE status = 'pending') as pending,
        COUNT(*) FILTER (WHERE status = 'confirmed') as confirmed,
        COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled
       FROM appointments
       WHERE date >= $1 AND date <= $2`,
      [kpiStartDateStr, kpiEndDateStr]
    );
    const apptStats = appointmentsResult.rows[0] || { total: 0, completed: 0, pending: 0, confirmed: 0, cancelled: 0 };

    // =============================================
    // 3. BARBERS (GLOBAL - NOT PERIOD SPECIFIC)
    // =============================================
    const barbersResult = await query(
      `SELECT COUNT(*) as total FROM users WHERE role = $1 AND is_active = true`,
      ['barber']
    );
    const totalBarbers = parseInt(barbersResult.rows[0]?.total || 0);

    // =============================================
    // 4. CLIENTS (GLOBAL - NOT PERIOD SPECIFIC)
    // =============================================
    const clientsResult = await query(
      `SELECT COUNT(*) as total FROM users WHERE role = $1`,
      ['client']
    );
    const totalClients = parseInt(clientsResult.rows[0]?.total || 0);

    // =============================================
    // 5. OCCUPANCY (KPI - FILTERED BY PERIOD)
    // =============================================
    const bookedSlotsResult = await query(
      `SELECT COUNT(*) as booked
       FROM appointments
       WHERE date >= $1 AND date <= $2 AND status NOT IN ('cancelled', 'completed')`,
      [kpiStartDateStr, kpiEndDateStr]
    );
    const bookedSlots = parseInt(bookedSlotsResult.rows[0]?.booked || 0);
    
    const totalSlots = totalBarbers * 8 * kpiDays;
    const occupancyRate = totalSlots > 0 ? Math.round((bookedSlots / totalSlots) * 100) : 0;

    // =============================================
    // 6. BARBER PERFORMANCE (KPI - FILTERED BY PERIOD)
    // =============================================
    // NOTE: the review average is pre-aggregated in a subquery. Joining
    // `reviews` directly would multiply every appointment row by that
    // barber's review count, inflating appointments/completed/revenue.
    const barberPerformance = await query(
      `SELECT 
        u.id, u.name, u.avatar_url,
        COUNT(a.id) as appointments,
        COUNT(a.id) FILTER (WHERE a.status = 'completed') as completed,
        COALESCE(SUM(a.service_price) FILTER (WHERE a.status = 'completed'), 0) as revenue,
        COALESCE(r.rating, 0) as rating
      FROM users u
      LEFT JOIN appointments a ON u.id = a.barber_id AND a.date >= $1 AND a.date <= $2
      LEFT JOIN (
        SELECT barber_id, AVG(rating) as rating
        FROM reviews
        GROUP BY barber_id
      ) r ON u.id = r.barber_id
      WHERE u.role = 'barber'
      GROUP BY u.id, r.rating
      ORDER BY revenue DESC`,
      [kpiStartDateStr, kpiEndDateStr]
    );

    // =============================================
    // 7. TOP SERVICES (KPI - FILTERED BY PERIOD)
    // =============================================
    const topServices = await query(
      `SELECT service_name, COUNT(*) as count, COALESCE(SUM(service_price), 0) as revenue
       FROM appointments
       WHERE date >= $1 AND date <= $2 AND status = 'completed'
       GROUP BY service_name
       ORDER BY count DESC
       LIMIT 5`,
      [kpiStartDateStr, kpiEndDateStr]
    );

    // =============================================
    // 8. RECENT ACTIVITY (KPI - FILTERED BY PERIOD)
    // =============================================
    const recentActivity = await query(
      `SELECT a.id, a.client_id, a.barber_id, a.status, a.date, a.time, a.service_name,
              u1.name as client_name,
              u2.name as barber_name
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       WHERE a.date >= $1 AND a.date <= $2
       ORDER BY a.created_at DESC
       LIMIT 10`,
      [kpiStartDateStr, kpiEndDateStr]
    );

    // =============================================
    // 9. REVENUE CHART (CHART - FILTERED BY CHART PERIOD)
    // =============================================
    let chartData = [];
    
    if (chartLabelFormat === 'day') {
      // Daily: Last 7 days - Chronological order
      const chartStartDate = new Date(today);
      chartStartDate.setDate(today.getDate() - 6);
      
      for (let i = 0; i < 7; i++) {
        const d = new Date(chartStartDate);
        d.setDate(chartStartDate.getDate() + i);
        const dateStr = localDateStr(d);
        
        if (dateStr > todayStr) break;

        const dayResult = await query(
          `SELECT COALESCE(SUM(service_price), 0) as revenue
           FROM appointments
           WHERE date = $1 AND status = 'completed'`,
          [dateStr]
        );

        chartData.push({
          date: dateStr,
          revenue: parseFloat(dayResult.rows[0]?.revenue || 0)
        });
      }
    } else if (chartLabelFormat === 'week') {
      // Weekly: Last 4 weeks - Chronological order
      const chartStartDate = new Date(today);
      chartStartDate.setDate(today.getDate() - 27);
      const startOfWeek = new Date(chartStartDate);
      startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
      
      for (let i = 0; i < 4; i++) {
        const weekStart = new Date(startOfWeek);
        weekStart.setDate(startOfWeek.getDate() + (i * 7));
        const weekEnd = new Date(weekStart);
        weekEnd.setDate(weekStart.getDate() + 6);
        
        if (weekStart > today) break;
        
        const weekStartStr = localDateStr(weekStart);
        const weekEndStr = localDateStr(weekEnd);
        
        const weekResult = await query(
          `SELECT COALESCE(SUM(service_price), 0) as revenue
           FROM appointments
           WHERE date >= $1 AND date <= $2 AND status = 'completed'`,
          [weekStartStr, weekEndStr]
        );

        chartData.push({
          date: weekStartStr,
          revenue: parseFloat(weekResult.rows[0]?.revenue || 0)
        });
      }
    } else if (chartLabelFormat === 'month') {
      // Monthly: January to December of the current year
      const currentYear = today.getFullYear();
      
      for (let month = 0; month < 12; month++) {
        const monthDate = new Date(currentYear, month, 1);
        
        const year = monthDate.getFullYear();
        const monthNum = String(monthDate.getMonth() + 1).padStart(2, '0');
        const monthStartStr = `${year}-${monthNum}-01`;
        const lastDay = new Date(year, monthDate.getMonth() + 1, 0).getDate();
        const monthEndStr = `${year}-${monthNum}-${String(lastDay).padStart(2, '0')}`;
        
        const monthResult = await query(
          `SELECT COALESCE(SUM(service_price), 0) as revenue
           FROM appointments
           WHERE date >= $1 AND date <= $2 AND status = 'completed'`,
          [monthStartStr, monthEndStr]
        );

        chartData.push({
          date: monthStartStr,
          revenue: parseFloat(monthResult.rows[0]?.revenue || 0)
        });
      }
    }

    // =============================================
    // 10. CREDIBILITY & LOYALTY (GLOBAL STATS)
    // =============================================
    const credibilityStats = await query(
      `SELECT 
        AVG(score) as avg_score,
        MIN(score) as min_score,
        MAX(score) as max_score,
        COUNT(*) as total_clients
      FROM credibility`
    );

    const loyaltyStats = await query(
      `SELECT 
        SUM(points) as total_points,
        AVG(points) as avg_points,
        COUNT(*) FILTER (WHERE tier = 'Bronze') as bronze,
        COUNT(*) FILTER (WHERE tier = 'Silver') as silver,
        COUNT(*) FILTER (WHERE tier = 'Gold') as gold,
        COUNT(*) FILTER (WHERE tier = 'Platinum') as platinum
      FROM loyalty`
    );

    // =============================================
    // RESPONSE
    // =============================================
    res.json({
      success: true,
      data: {
        revenue: {
          total: totalRevenue,
          chart: chartData
        },
        appointments: {
          total: parseInt(apptStats.total || 0),
          completed: parseInt(apptStats.completed || 0),
          pending: parseInt(apptStats.pending || 0),
          confirmed: parseInt(apptStats.confirmed || 0),
          cancelled: parseInt(apptStats.cancelled || 0)
        },
        clients: {
          total: totalClients,
          newThisMonth: 0
        },
        barbers: {
          total: totalBarbers,
          performance: barberPerformance.rows.map(b => ({
            id: b.id,
            name: b.name,
            avatar_url: b.avatar_url,
            appointments: parseInt(b.appointments || 0),
            completed: parseInt(b.completed || 0),
            revenue: parseFloat(b.revenue || 0),
            rating: parseFloat(b.rating || 0)
          }))
        },
        occupancy: occupancyRate,
        topServices: topServices.rows.map(s => ({
          service_name: s.service_name,
          count: parseInt(s.count || 0),
          revenue: parseFloat(s.revenue || 0)
        })),
        recentActivity: recentActivity.rows.map(a => ({
          id: a.id,
          client_name: a.client_name || 'Unknown',
          barber_name: a.barber_name || 'Unknown',
          status: a.status || 'pending',
          date: localDateStr(a.date) || a.date,
          time: a.time,
          service_name: a.service_name || 'Unknown'
        })),
        credibility: credibilityStats.rows[0] || { avg_score: 0, min_score: 0, max_score: 0, total_clients: 0 },
        loyalty: loyaltyStats.rows[0] || { total_points: 0, avg_points: 0, bronze: 0, silver: 0, gold: 0, platinum: 0 }
      }
    });

  } catch (error) {
    console.error('❌ Error fetching analytics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch analytics: ' + error.message
    });
  }
});

// =============================================
// GET /api/owner/earnings
// Get earnings breakdown by period
// =============================================
router.get('/earnings', authenticate, requireOwner, async (req, res) => {
  try {
    const { period = 'daily' } = req.query;

    let dateRange = 7;
    if (period === 'weekly') {
      dateRange = 28;
    } else if (period === 'monthly') {
      dateRange = 180;
    }

    const chartData = [];
    for (let i = dateRange - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = localDateStr(d);

      const result = await query(
        `SELECT 
          COALESCE(SUM(service_price), 0) as revenue,
          COUNT(*) as appointments
        FROM appointments
        WHERE date = $1 AND status = 'completed'`,
        [dateStr]
      );

      chartData.push({
        date: dateStr,
        revenue: parseFloat(result.rows[0].revenue),
        appointments: parseInt(result.rows[0].appointments)
      });
    }

    const totalRevenue = chartData.reduce((sum, d) => sum + d.revenue, 0);
    const totalAppointments = chartData.reduce((sum, d) => sum + d.appointments, 0);

    const byBarber = await query(
      `SELECT u.name, COALESCE(SUM(a.service_price), 0) as revenue
       FROM users u
       LEFT JOIN appointments a ON u.id = a.barber_id AND a.status = 'completed'
       WHERE u.role = 'barber'
       GROUP BY u.id
       ORDER BY revenue DESC`
    );

    res.json({
      success: true,
      data: {
        total_revenue: totalRevenue,
        total_appointments: totalAppointments,
        chart: chartData,
        by_barber: byBarber.rows
      }
    });

  } catch (error) {
    console.error('Error fetching earnings:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch earnings: ' + error.message
    });
  }
});

module.exports = router;