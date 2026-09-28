// src/routes/notifications.js
// Notification routes - in-app notifications

const express = require('express');
const { query } = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const { uuidParam } = require('../middleware/validateUuid');

const router = express.Router();

router.param('id', uuidParam('notification ID'));

// =============================================
// GET /api/notifications
// Get all notifications for the current user
// =============================================
router.get('/', authenticate, async (req, res) => {
  try {
    const userId = req.userId;
    const { limit = 50, offset = 0, unread_only = false } = req.query;

    let sql = `
      SELECT id, title, message, type, is_read, data, created_at
      FROM notifications
      WHERE user_id = $1
    `;
    const params = [userId];
    let paramCount = 2;

    if (unread_only === 'true') {
      sql += ` AND is_read = false`;
    }

    sql += ` ORDER BY created_at DESC LIMIT $${paramCount++} OFFSET $${paramCount++}`;
    params.push(parseInt(limit), parseInt(offset));

    const result = await query(sql, params);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching notifications:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch notifications: ' + error.message
    });
  }
});

// =============================================
// GET /api/notifications/unread/count
// Get unread notification count
// =============================================
router.get('/unread/count', authenticate, async (req, res) => {
  try {
    const userId = req.userId;

    const result = await query(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = $1 AND is_read = false',
      [userId]
    );

    res.json({
      success: true,
      data: {
        unread: parseInt(result.rows[0].count)
      }
    });

  } catch (error) {
    console.error('Error getting unread count:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get unread count: ' + error.message
    });
  }
});

// =============================================
// PUT /api/notifications/:id/read
// Mark a notification as read
// =============================================
router.put('/:id/read', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId;

    const result = await query(
      `UPDATE notifications 
       SET is_read = true 
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found'
      });
    }

    res.json({
      success: true,
      message: 'Notification marked as read'
    });

  } catch (error) {
    console.error('Error marking notification as read:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to mark notification as read: ' + error.message
    });
  }
});

// =============================================
// PUT /api/notifications/read-all
// Mark all notifications as read
// =============================================
router.put('/read-all', authenticate, async (req, res) => {
  try {
    const userId = req.userId;

    await query(
      'UPDATE notifications SET is_read = true WHERE user_id = $1',
      [userId]
    );

    res.json({
      success: true,
      message: 'All notifications marked as read'
    });

  } catch (error) {
    console.error('Error marking all notifications as read:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to mark all notifications as read: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/notifications/:id
// Delete a notification
// =============================================
router.delete('/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId;

    const result = await query(
      'DELETE FROM notifications WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found'
      });
    }

    res.json({
      success: true,
      message: 'Notification deleted'
    });

  } catch (error) {
    console.error('Error deleting notification:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete notification: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/notifications
// Delete all notifications for the current user
// =============================================
router.delete('/', authenticate, async (req, res) => {
  try {
    const userId = req.userId;

    await query(
      'DELETE FROM notifications WHERE user_id = $1',
      [userId]
    );

    res.json({
      success: true,
      message: 'All notifications deleted'
    });

  } catch (error) {
    console.error('Error deleting all notifications:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete all notifications: ' + error.message
    });
  }
});

// =============================================
// POST /api/notifications/send
// Send a notification to a user (internal use)
// =============================================
async function sendNotification(userId, title, message, type = 'system', data = null) {
  try {
    const id = uuidv4();

    await query(
      `INSERT INTO notifications (id, user_id, title, message, type, data)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, userId, title, message, type, data ? JSON.stringify(data) : null]
    );

    // Live push to the bell badge: the row belongs to ONE user, so only that
    // user's screens update the instant it lands (no polling, no reload).
    const realtime = require('../services/realtime');
    realtime.emit(
      'notification:new',
      { userId, type, url: data?.url || '/' },
      { users: [userId] }
    );

    return true;
  } catch (error) {
    console.error('Error sending notification:', error);
    return false;
  }
}

// =============================================
// POST /api/notifications/send-to-role
// Send notification to all users with a specific role (owner only)
// =============================================
router.post('/send-to-role', authenticate, async (req, res) => {
  try {
    const userId = req.userId;
    const userRole = req.userRole;

    // Only owners can send broadcast notifications
    if (userRole !== 'owner') {
      return res.status(403).json({
        success: false,
        error: 'Only owners can send broadcast notifications'
      });
    }

    const { role, title, message, type = 'system', data } = req.body;

    if (!role || !title || !message) {
      return res.status(400).json({
        success: false,
        error: 'Role, title, and message are required'
      });
    }

    if (!['client', 'barber', 'owner'].includes(role)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid role. Must be client, barber, or owner'
      });
    }

    // Get all users with the specified role
    const users = await query(
      'SELECT id FROM users WHERE role = $1',
      [role]
    );

    if (users.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: `No users found with role: ${role}`
      });
    }

    // Send notification to each user
    let sent = 0;
    for (const user of users.rows) {
      const success = await sendNotification(
        user.id,
        title,
        message,
        type,
        data
      );
      if (success) sent++;
    }

    res.json({
      success: true,
      data: {
        total: users.rows.length,
        sent
      },
      message: `Notification sent to ${sent} ${role}(s)`
    });

  } catch (error) {
    console.error('Error sending broadcast notification:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to send broadcast notification: ' + error.message
    });
  }
});

// =============================================
// GET /api/notifications/types
// Get notification types (for reference)
// =============================================
router.get('/types', authenticate, async (req, res) => {
  try {
    const types = [
      { type: 'booking', description: 'Appointment bookings' },
      { type: 'reminder', description: 'Appointment reminders' },
      { type: 'credibility', description: 'Credibility score changes' },
      { type: 'loyalty', description: 'Loyalty points updates' },
      { type: 'message', description: 'New messages' },
      { type: 'waiting_list', description: 'Waiting list offers' },
      { type: 'system', description: 'System notifications' },
    ];

    res.json({
      success: true,
      data: types
    });

  } catch (error) {
    console.error('Error getting notification types:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get notification types: ' + error.message
    });
  }
});

// =============================================
// EXPORTS
// =============================================

module.exports = {
  router,
  sendNotification,
};