// src/routes/push.js
// Push notification routes (FIXED - NON-BLOCKING)

const express = require('express');
const webpush = require('web-push');
const { query } = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { recordPushFailure } = require('../utils/backendMonitor');

const router = express.Router();

// =============================================
// CONFIGURE WEBPUSH
// =============================================

// Guard: only configure VAPID when keys exist, so a missing env var in
// production can't crash the whole server at boot. Without keys, push
// sends simply no-op until they are set.
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_EMAIL || 'admin@yourshop.com',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
} else {
  console.warn('⚠️ VAPID keys missing — push notifications are disabled until VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY are set');
}

// =============================================
// GET /api/push/public-key
// Get VAPID public key for frontend
// =============================================
router.get('/public-key', (req, res) => {
  res.json({
    success: true,
    data: {
      publicKey: process.env.VAPID_PUBLIC_KEY
    }
  });
});

// =============================================
// POST /api/push/subscribe
// Save user's push subscription
// =============================================
router.post('/subscribe', authenticate, async (req, res) => {
  try {
    const { subscription } = req.body;
    const userId = req.userId;

    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({
        success: false,
        error: 'Invalid subscription data'
      });
    }

    // A browser endpoint belongs to exactly ONE user — the last one who
    // enabled notifications on it. Without this cleanup, when a second
    // account enables on the same browser, the first account's notifications
    // keep arriving on that device (e.g. the barber would see the client's
    // reminders because both accounts share the same endpoint).
    await query(
      'DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id <> $2',
      [subscription.endpoint, userId]
    );

    await query(
      `INSERT INTO push_subscriptions (user_id, endpoint, keys_auth, keys_p256dh)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, endpoint) 
       DO UPDATE SET 
         keys_auth = EXCLUDED.keys_auth,
         keys_p256dh = EXCLUDED.keys_p256dh,
         updated_at = CURRENT_TIMESTAMP`,
      [
        userId,
        subscription.endpoint,
        subscription.keys?.auth || '',
        subscription.keys?.p256dh || ''
      ]
    );

    console.log(`✅ Push subscription saved for user: ${userId}`);

    res.json({
      success: true,
      message: 'Push notification enabled!'
    });

  } catch (error) {
    console.error('❌ Error saving push subscription:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to save push subscription: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/push/unsubscribe
// Remove user's push subscription
// =============================================
router.delete('/unsubscribe', authenticate, async (req, res) => {
  try {
    const { endpoint } = req.body;
    const userId = req.userId;

    if (!endpoint) {
      return res.status(400).json({
        success: false,
        error: 'Endpoint is required'
      });
    }

    await query(
      'DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
      [userId, endpoint]
    );

    console.log(`✅ Push subscription removed for user: ${userId}`);

    res.json({
      success: true,
      message: 'Push notifications disabled'
    });

  } catch (error) {
    console.error('❌ Error removing push subscription:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to remove push subscription: ' + error.message
    });
  }
});

// =============================================
// POST /api/push/test
// Send a test push notification
// =============================================
router.post('/test', authenticate, async (req, res) => {
  try {
    const userId = req.userId;
    const { title, body, url } = req.body;

    // Send push notification (non-blocking)
    if (title && body) {
      // Custom test text — send as-is
      sendPushNotification(userId, title, body, url || '/dashboard', 'en', 'push.test');
    } else {
      // Localized defaults in the user's language
      const { notifyUser } = require('../services/notify');
      notifyUser(userId, 'push.test', {}, url || '/dashboard');
    }

    res.json({
      success: true,
      message: 'Test notification sent!'
    });

  } catch (error) {
    console.error('❌ Error sending test push:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to send test push: ' + error.message
    });
  }
});

// =============================================
// ✅ NON-BLOCKING PUSH NOTIFICATION FUNCTION
// =============================================

/**
 * Send push notification to a user - NON-BLOCKING
 * Uses setImmediate to run in the background
 */
function sendPushNotification(userId, title, body, url = '/', locale = 'en', kind = 'generic') {
  // ✅ Use setImmediate to run in background without blocking
  setImmediate(() => {
    sendPushNotificationInternal(userId, title, body, url, locale, kind).catch((error) => {
      console.error('❌ Background push error:', error.message);
    });
  });
  
  // ✅ Return immediately, don't wait for the notification to send
  return { success: true, message: 'Notification queued' };
}

/**
 * Internal function that actually sends the push notification
 */
async function sendPushNotificationInternal(userId, title, body, url = '/', locale = 'en', kind = 'generic') {
  try {
    // Get user's subscriptions
    const result = await query(
      'SELECT endpoint, keys_auth, keys_p256dh FROM push_subscriptions WHERE user_id = $1',
      [userId]
    );

    if (result.rows.length === 0) {
      console.log(`📭 No push subscriptions found for user ${userId}`);
      return { success: false, message: 'No subscriptions found' };
    }

    // `lang` lets the service worker localize the notification's action
    // buttons (View / Dismiss) — the one part only the SW can render. Those
    // buttons appear on Android/desktop Chrome; iOS ignores notification
    // actions entirely and shows a plain notification.
    const payload = JSON.stringify({ title, body, url, lang: locale || 'en' });
    let sent = 0;
    let failed = 0;

    // Send to each subscription
    for (const sub of result.rows) {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              auth: sub.keys_auth,
              p256dh: sub.keys_p256dh
            }
          },
          payload
        );
        sent++;
      } catch (error) {
        failed++;
        console.error('❌ Push send error:', error.message);
        
        // If subscription expired, remove it
        if (error.statusCode === 410) {
          // Routine cleanup, not an outage — deliberately not recorded on the
          // owner's error page.
          await query('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]);
          console.log(`🗑️ Removed expired subscription: ${sub.endpoint}`);
        } else {
          // A genuine delivery failure (push service rejected the send or was
          // unreachable) — surface it to the owner's error monitoring. Records
          // once per kind+reason per minute; never includes the subscription.
          recordPushFailure({ userId, kind, category: 'send', error });
        }
      }
    }

    console.log(`📤 Push notification sent: ${sent} delivered, ${failed} failed`);
    return { success: sent > 0, sent, failed, total: result.rows.length };

  } catch (error) {
    console.error('❌ Error sending push notification:', error);
    // The lookup itself failed (usually the database) — same monitoring path,
    // different category so the two failure modes stay distinguishable.
    recordPushFailure({ userId, kind, category: 'lookup', error });
    return { success: false, error: error.message };
  }
}

// =============================================
// HELPER: Send push notification on appointment event
// =============================================
function sendAppointmentPush(clientId, title, body, appointmentId) {
  return sendPushNotification(
    clientId,
    title,
    body,
    `/appointments/${appointmentId}`,
    'en',
    'appointment'
  );
}

// =============================================
// HELPER: Send push notification on new message
// =============================================
function sendMessagePush(userId, senderName, message, conversationId) {
  return sendPushNotification(
    userId,
    `💬 New message from ${senderName}`,
    message.length > 100 ? message.substring(0, 100) + '...' : message,
    `/messages/${conversationId}`,
    'en',
    'message.new'
  );
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  router,
  sendPushNotification,        // ✅ Non-blocking
  sendPushNotificationInternal, // Internal (for testing)
  sendAppointmentPush,
  sendMessagePush,
};