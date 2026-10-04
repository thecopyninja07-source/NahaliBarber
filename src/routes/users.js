// src/routes/users.js
// User management routes - delete, update, etc.

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireOwner } = require('../middleware/auth');

const { uuidParam } = require('../middleware/validateUuid');
const userCache = require('../utils/userCache');

const router = express.Router();

router.param('id', uuidParam('user ID'));

// =============================================
// DELETE /api/v1/users/:id
// Delete or deactivate a user (owner only)
// =============================================
router.delete('/:id', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;

    // 1. Check if user exists
    const userResult = await query(
      'SELECT id, name, email, role FROM users WHERE id = $1',
      [id]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    const user = userResult.rows[0];

    // 2. Prevent deleting yourself
    if (user.id === req.userId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot delete your own account'
      });
    }

    // 3. Prevent deleting owner accounts (safety)
    if (user.role === 'owner') {
      return res.status(403).json({
        success: false,
        error: 'Cannot delete owner accounts'
      });
    }

    // 4. Check if user has any appointments
    const appointmentsResult = await query(
      `SELECT COUNT(*) as count FROM appointments 
       WHERE barber_id = $1 OR client_id = $1
       AND status != 'cancelled'`,
      [id]
    );

    const hasAppointments = parseInt(appointmentsResult.rows[0].count) > 0;

    // 5. If user has appointments, soft delete (deactivate) instead of hard delete
    if (hasAppointments) {
      await query(
        // token_version + 1 revokes every token the account holds: a deactivated
        // user cannot keep calling the API with the session they already had.
        'UPDATE users SET is_active = false, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [id]
      );
      userCache.invalidateUser(id);

      // Real-time: owner lists should drop this user instantly
      const realtime = require('../services/realtime');
      realtime.emit(
        'users:changed',
        { type: 'deleted', userId: user.id, role: user.role },
        { roles: ['owner'] }
      );

      return res.json({
        success: true,
        message: `User ${user.name} has been deactivated (has existing appointments)`,
        data: {
          id: user.id,
          name: user.name,
          status: 'deactivated'
        }
      });
    }

    // 6. No appointments - hard delete
    // First, delete related data (if any)
    
    // Delete push subscriptions
    await query('DELETE FROM push_subscriptions WHERE user_id = $1', [id]);
    
    // Delete notifications
    await query('DELETE FROM notifications WHERE user_id = $1', [id]);
    
    // Delete credibility (if client)
    await query('DELETE FROM credibility WHERE client_id = $1', [id]);
    
    // Delete loyalty (if client)
    await query('DELETE FROM loyalty WHERE client_id = $1', [id]);
    
    // Delete waiting list entries
    await query('DELETE FROM waiting_list WHERE client_id = $1 OR barber_id = $1', [id]);
    
    // Delete barber availability (if barber)
    await query('DELETE FROM barber_availability WHERE barber_id = $1', [id]);
    
    // Delete barber time off (if barber)
    await query('DELETE FROM barber_time_off WHERE barber_id = $1', [id]);
    
    // Delete services (if barber)
    await query('DELETE FROM services WHERE barber_id = $1', [id]);
    
    // Delete messages and conversations
    const conversationsResult = await query(
      'SELECT id FROM conversations WHERE user1_id = $1 OR user2_id = $1',
      [id]
    );
    
    for (const conv of conversationsResult.rows) {
      await query('DELETE FROM messages WHERE conversation_id = $1', [conv.id]);
    }
    await query('DELETE FROM conversations WHERE user1_id = $1 OR user2_id = $1', [id]);
    
    // Delete appointments (should be handled by CASCADE, but just in case)
    await query('DELETE FROM appointments WHERE client_id = $1 OR barber_id = $1', [id]);

    // Finally, delete the user
    await query('DELETE FROM users WHERE id = $1', [id]);
    userCache.invalidateUser(id);

    // Real-time: owner lists should drop this user instantly
    const realtime = require('../services/realtime');
    realtime.emit(
      'users:changed',
      { type: 'deleted', userId: user.id, role: user.role },
      { roles: ['owner'] }
    );

    res.json({
      success: true,
      message: `User ${user.name} has been permanently deleted`,
      data: {
        id: user.id,
        name: user.name,
        status: 'deleted'
      }
    });

  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete user: ' + error.message
    });
  }
});

// =============================================
// PUT /api/v1/users/locale
// Save the user's notification language (en/fr/ar)
// =============================================
router.put('/locale', authenticate, async (req, res) => {
  try {
    const { locale } = req.body;

    if (!['en', 'fr', 'ar'].includes(locale)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid locale. Must be one of: en, fr, ar'
      });
    }

    await query(
      'UPDATE users SET locale = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [locale, req.userId]
    );
    // Own row changed: don't serve the previous locale from the auth cache.
    userCache.invalidateUser(req.userId);

    res.json({
      success: true,
      message: 'Locale saved'
    });

  } catch (error) {
    console.error('Error saving locale:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to save locale: ' + error.message
    });
  }
});

// =============================================
// PUT /api/v1/users/:id
// Update another user's profile (owner only)
//
// Declared AFTER /locale on purpose: an earlier `/:id` handler would have
// swallowed `PUT /users/locale` as id="locale".
// =============================================
router.put('/:id', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, phone } = req.body;

    const existing = await query(
      'SELECT id, email, role, name, phone FROM users WHERE id = $1',
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    const target = existing.rows[0];

    // Same safety rule as the DELETE route below: this endpoint manages other
    // people, and an owner's own details are edited through /auth/profile.
    if (target.role === 'owner') {
      return res.status(403).json({
        success: false,
        error: 'Cannot edit owner accounts'
      });
    }

    // A blank name would silently erase the person's identity from every list
    // and every message thread they appear in.
    if (name !== undefined && !String(name).trim()) {
      return res.status(400).json({
        success: false,
        error: 'Name is required'
      });
    }

    const result = await query(
      `UPDATE users
       SET name = COALESCE($1, name),
           phone = COALESCE($2, phone),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3
       RETURNING id, email, name, phone, role, avatar_url, is_active`,
      [
        name !== undefined ? String(name).trim() : null,
        phone !== undefined ? String(phone).trim() : null,
        id,
      ]
    );
    userCache.invalidateUser(id);

    // Real-time: the owner's client/barber lists reflect the new name without a
    // reload. (The edited user's own portal does not show a directory listing.)
    const realtime = require('../services/realtime');
    realtime.emit(
      'users:changed',
      { type: 'updated', userId: id, role: target.role },
      { roles: ['owner'] }
    );

    res.json({
      success: true,
      data: result.rows[0],
      message: 'User updated successfully'
    });

  } catch (error) {
    console.error('Error updating user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update user: ' + error.message
    });
  }
});

// =============================================
// GET /api/v1/users/:id
// Get user details (owner only)
// =============================================
router.get('/:id', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;

    const result = await query(
      `SELECT id, email, name, phone, role, avatar_url, is_active, created_at
       FROM users 
       WHERE id = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error fetching user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user: ' + error.message
    });
  }
});

// =============================================
// GET /api/v1/users
// Get all users with pagination (owner only)
// =============================================
router.get('/', authenticate, requireOwner, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const { role, search } = req.query;

    // One WHERE clause feeds both the count and the page query so the two can
    // never drift apart. (The previous version rewrote the page query into a
    // count with a regex that no longer matched this multi-line SQL: `total`
    // came back NaN on every request, and a search matching nothing threw on
    // `rows[0].count` and answered 500.)
    const conditions = ['1=1'];
    const params = [];

    if (role) {
      params.push(role);
      conditions.push(`role = $${params.length}`);
    }

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(name ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }

    const where = `WHERE ${conditions.join(' AND ')}`;

    const countResult = await query(
      `SELECT COUNT(*)::int AS count FROM users ${where}`,
      params
    );
    const total = countResult.rows[0] ? countResult.rows[0].count : 0;

    const result = await query(
      `SELECT id, email, name, phone, role, avatar_url, is_active, created_at
       FROM users
       ${where}
       ORDER BY created_at DESC, id ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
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
    console.error('Error fetching users:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch users: ' + error.message
    });
  }
});

module.exports = router;