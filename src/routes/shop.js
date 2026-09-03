// src/routes/shop.js
// Shop settings routes - manage shop configuration

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireOwner } = require('../middleware/auth');
const { localTodayStr } = require('../utils/date');

const router = express.Router();

// =============================================
// GET /api/shop/settings
// Get shop settings (public)
// =============================================
router.get('/settings', async (req, res) => {
  try {
    const result = await query(
      `SELECT shop_name, address, phone, email, working_hours, timezone, 
              loyalty_enabled, credibility_enabled, credibility_rules
       FROM shop_settings 
       WHERE id = 1`
    );

    if (result.rows.length === 0) {
      // Create default settings
      await query(
        `INSERT INTO shop_settings (id, shop_name, timezone)
         VALUES (1, 'Barber Shop', 'Africa/Tunis')`
      );
      
      const newResult = await query(
        `SELECT shop_name, address, phone, email, working_hours, timezone, 
                loyalty_enabled, credibility_enabled, credibility_rules
         FROM shop_settings 
         WHERE id = 1`
      );
      return res.json({
        success: true,
        data: newResult.rows[0]
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error fetching shop settings:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch shop settings: ' + error.message
    });
  }
});

// =============================================
// PUT /api/shop/settings
// Update shop settings (owner only)
// =============================================
router.put('/settings', authenticate, requireOwner, async (req, res) => {
  try {
    const {
      shop_name,
      address,
      phone,
      email,
      working_hours,
      timezone,
      loyalty_enabled,
      credibility_enabled
    } = req.body;

    // Build update query dynamically
    const updates = [];
    const values = [];
    let paramCount = 1;

    if (shop_name !== undefined) {
      updates.push(`shop_name = $${paramCount++}`);
      values.push(shop_name);
    }
    if (address !== undefined) {
      updates.push(`address = $${paramCount++}`);
      values.push(address);
    }
    if (phone !== undefined) {
      updates.push(`phone = $${paramCount++}`);
      values.push(phone);
    }
    if (email !== undefined) {
      updates.push(`email = $${paramCount++}`);
      values.push(email);
    }
    if (working_hours !== undefined) {
      updates.push(`working_hours = $${paramCount++}::jsonb`);
      values.push(JSON.stringify(working_hours));
    }
    if (timezone !== undefined) {
      updates.push(`timezone = $${paramCount++}`);
      values.push(timezone);
    }
    if (loyalty_enabled !== undefined) {
      updates.push(`loyalty_enabled = $${paramCount++}`);
      values.push(loyalty_enabled);
    }
    if (credibility_enabled !== undefined) {
      updates.push(`credibility_enabled = $${paramCount++}`);
      values.push(credibility_enabled);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No fields to update'
      });
    }

    updates.push(`updated_at = CURRENT_TIMESTAMP`);

    const queryText = `
      UPDATE shop_settings 
      SET ${updates.join(', ')} 
      WHERE id = 1
      RETURNING shop_name, address, phone, email, working_hours, timezone, 
                loyalty_enabled, credibility_enabled, credibility_rules
    `;

    const result = await query(queryText, values);

    res.json({
      success: true,
      data: result.rows[0],
      message: 'Shop settings updated successfully'
    });

  } catch (error) {
    console.error('Error updating shop settings:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update shop settings: ' + error.message
    });
  }
});

// =============================================
// GET /api/shop/working-hours
// Get formatted working hours (public)
// =============================================
router.get('/working-hours', async (req, res) => {
  try {
    const result = await query(
      `SELECT working_hours FROM shop_settings WHERE id = 1`
    );

    if (result.rows.length === 0 || !result.rows[0].working_hours) {
      const defaultHours = {
        monday: { enabled: true, open: '09:00', close: '18:00' },
        tuesday: { enabled: true, open: '09:00', close: '18:00' },
        wednesday: { enabled: true, open: '09:00', close: '18:00' },
        thursday: { enabled: true, open: '09:00', close: '18:00' },
        friday: { enabled: true, open: '09:00', close: '18:00' },
        saturday: { enabled: true, open: '09:00', close: '14:00' },
        sunday: { enabled: false, open: null, close: null }
      };
      
      return res.json({
        success: true,
        data: defaultHours
      });
    }

    res.json({
      success: true,
      data: result.rows[0].working_hours
    });

  } catch (error) {
    console.error('Error fetching working hours:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch working hours: ' + error.message
    });
  }
});

// =============================================
// GET /api/shop/info
// Get basic shop info for public display
// =============================================
router.get('/info', async (req, res) => {
  try {
    const result = await query(
      `SELECT shop_name, address, phone, email FROM shop_settings WHERE id = 1`
    );

    if (result.rows.length === 0) {
      return res.json({
        success: true,
        data: {
          shop_name: 'Barber Shop',
          address: null,
          phone: null,
          email: null
        }
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error fetching shop info:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch shop info: ' + error.message
    });
  }
});

// =============================================
// GET /api/shop/stats
// Get quick shop stats (owner only)
// =============================================
router.get('/stats', authenticate, requireOwner, async (req, res) => {
  try {
    const today = localTodayStr();
    
    const clientsResult = await query(
      'SELECT COUNT(*) as count FROM users WHERE role = $1',
      ['client']
    );
    
    const barbersResult = await query(
      'SELECT COUNT(*) as count FROM users WHERE role = $1 AND is_active = true',
      ['barber']
    );
    
    const todayAppointments = await query(
      `SELECT COUNT(*) as count FROM appointments WHERE date = $1 AND status != 'cancelled'`,
      [today]
    );
    
    const pendingAppointments = await query(
      'SELECT COUNT(*) as count FROM appointments WHERE status = $1',
      ['pending']
    );
    
    const todayRevenue = await query(
      `SELECT COALESCE(SUM(service_price), 0) as revenue 
       FROM appointments 
       WHERE date = $1 AND status = 'completed'`,
      [today]
    );
    
    const totalRevenue = await query(
      `SELECT COALESCE(SUM(service_price), 0) as revenue 
       FROM appointments 
       WHERE status = 'completed'`
    );

    res.json({
      success: true,
      data: {
        clients: parseInt(clientsResult.rows[0].count),
        barbers: parseInt(barbersResult.rows[0].count),
        today_appointments: parseInt(todayAppointments.rows[0].count),
        pending_appointments: parseInt(pendingAppointments.rows[0].count),
        today_revenue: parseFloat(todayRevenue.rows[0].revenue),
        total_revenue: parseFloat(totalRevenue.rows[0].revenue)
      }
    });

  } catch (error) {
    console.error('Error fetching shop stats:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch shop stats: ' + error.message
    });
  }
});

module.exports = router;