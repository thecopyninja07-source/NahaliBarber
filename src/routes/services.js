// src/routes/services.js
// Service management routes - CRUD for barber services

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireBarber } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const { uuidParam } = require('../middleware/validateUuid');

const router = express.Router();

router.param('id', uuidParam('service ID'));
router.param('barberId', uuidParam('barber ID'));

// =============================================
// GET /api/services
// Get all services (public)
// =============================================
router.get('/', async (req, res) => {
  try {
    const result = await query(
      `SELECT s.*, u.name as barber_name
       FROM services s
       LEFT JOIN users u ON s.barber_id = u.id
       WHERE s.is_active = true
       ORDER BY s.name`
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching services:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch services: ' + error.message
    });
  }
});

// =============================================
// GET /api/services/:id
// Get a single service (public)
// =============================================
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const result = await query(
      `SELECT s.*, u.name as barber_name
       FROM services s
       LEFT JOIN users u ON s.barber_id = u.id
       WHERE s.id = $1 AND s.is_active = true`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Service not found'
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error fetching service:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch service: ' + error.message
    });
  }
});

// =============================================
// POST /api/services
// Create a new service (barber only)
// =============================================
router.post('/', authenticate, requireBarber, async (req, res) => {
  try {
    const { name, description, price, duration_minutes } = req.body;
    const barberId = req.userId;

    // Validate required fields
    if (!name || price === undefined || !duration_minutes) {
      return res.status(400).json({
        success: false,
        error: 'Name, price, and duration are required'
      });
    }

    if (price < 0) {
      return res.status(400).json({
        success: false,
        error: 'Price cannot be negative'
      });
    }

    if (duration_minutes < 5) {
      return res.status(400).json({
        success: false,
        error: 'Duration must be at least 5 minutes'
      });
    }

    const id = uuidv4();

    const result = await query(
      `INSERT INTO services (id, barber_id, name, description, price, duration_minutes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, description, price, duration_minutes, is_active, created_at`,
      [id, barberId, name, description || null, price, duration_minutes]
    );

    res.status(201).json({
      success: true,
      data: result.rows[0],
      message: 'Service created successfully'
    });

  } catch (error) {
    console.error('Error creating service:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create service: ' + error.message
    });
  }
});

// =============================================
// PUT /api/services/:id
// Update a service (barber only)
// =============================================
router.put('/:id', authenticate, requireBarber, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, price, duration_minutes, is_active } = req.body;
    const barberId = req.userId;

    // Check if service exists and belongs to this barber
    const existing = await query(
      'SELECT * FROM services WHERE id = $1 AND barber_id = $2',
      [id, barberId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Service not found or you do not have permission to edit it'
      });
    }

    // Build update query dynamically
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
      if (price < 0) {
        return res.status(400).json({
          success: false,
          error: 'Price cannot be negative'
        });
      }
      updates.push(`price = $${paramCount++}`);
      values.push(price);
    }
    if (duration_minutes !== undefined) {
      if (duration_minutes < 5) {
        return res.status(400).json({
          success: false,
          error: 'Duration must be at least 5 minutes'
        });
      }
      updates.push(`duration_minutes = $${paramCount++}`);
      values.push(duration_minutes);
    }
    if (is_active !== undefined) {
      updates.push(`is_active = $${paramCount++}`);
      values.push(is_active);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No fields to update'
      });
    }

    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(id);

    const result = await query(
      `UPDATE services SET ${updates.join(', ')} 
       WHERE id = $${paramCount}
       RETURNING id, name, description, price, duration_minutes, is_active, updated_at`,
      values
    );

    res.json({
      success: true,
      data: result.rows[0],
      message: 'Service updated successfully'
    });

  } catch (error) {
    console.error('Error updating service:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update service: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/services/:id
// Delete a service (barber only)
// =============================================
router.delete('/:id', authenticate, requireBarber, async (req, res) => {
  try {
    const { id } = req.params;
    const barberId = req.userId;

    // Check if service exists and belongs to this barber
    const existing = await query(
      'SELECT * FROM services WHERE id = $1 AND barber_id = $2',
      [id, barberId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Service not found or you do not have permission to delete it'
      });
    }

    // Check if service is used in any appointments
    const appointments = await query(
      'SELECT COUNT(*) FROM appointments WHERE service_id = $1 AND status != $2',
      [id, 'cancelled']
    );

    if (parseInt(appointments.rows[0].count) > 0) {
      // Instead of deleting, just deactivate it
      await query(
        'UPDATE services SET is_active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [id]
      );
      
      return res.json({
        success: true,
        message: 'Service has been deactivated because it has past appointments'
      });
    }

    // No appointments, safe to delete
    await query('DELETE FROM services WHERE id = $1', [id]);

    res.json({
      success: true,
      message: 'Service deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting service:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete service: ' + error.message
    });
  }
});

// =============================================
// GET /api/services/barber/:barberId
// Get all services for a specific barber (public)
// =============================================
router.get('/barber/:barberId', async (req, res) => {
  try {
    const { barberId } = req.params;

    const result = await query(
      `SELECT id, name, description, price, duration_minutes, is_active
       FROM services 
       WHERE barber_id = $1 AND is_active = true
       ORDER BY name`,
      [barberId]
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

module.exports = router;