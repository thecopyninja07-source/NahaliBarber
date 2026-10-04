// src/routes/messages.js
// Message routes - chat between clients and barbers (FIXED - INSTANT NOTIFICATIONS WITH DEBUGGING)

const express = require('express');
const { query } = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const { uuidParam } = require('../middleware/validateUuid');
const { isConversationParticipant, messageSearchScope } = require('../utils/authorization');

const router = express.Router();

router.param('messageId', uuidParam('message ID'));
router.param('conversationId', uuidParam('conversation ID'));

// =============================================
// HELPER FUNCTIONS
// =============================================

/**
 * Get or create a conversation between two users
 */
async function getOrCreateConversation(user1Id, user2Id) {
  // Check if conversation exists
  let result = await query(
    `SELECT id FROM conversations 
     WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)`,
    [user1Id, user2Id]
  );

  if (result.rows.length > 0) {
    return result.rows[0].id;
  }

  // Create new conversation
  const id = uuidv4();
  await query(
    `INSERT INTO conversations (id, user1_id, user2_id)
     VALUES ($1, $2, $3)`,
    [id, user1Id, user2Id]
  );

  return id;
}

/**
 * Check if two users can message each other
 */
async function canMessage(senderId, receiverId, senderRole) {
  // Owner can message anyone
  if (senderRole === 'owner') {
    return true;
  }

  // Client can message any barber (they don't need a prior appointment)
  if (senderRole === 'client') {
    const result = await query(
      'SELECT id FROM users WHERE id = $1 AND role = $2',
      [receiverId, 'barber']
    );
    return result.rows.length > 0;
  }

  // Barber can message client (only if they have appointment together)
  if (senderRole === 'barber') {
    const result = await query(
      `SELECT id FROM appointments 
       WHERE (client_id = $2 AND barber_id = $1) 
       AND status != 'cancelled'`,
      [senderId, receiverId]
    );
    return result.rows.length > 0;
  }

  return false;
}

// =============================================
// GET /api/messages/conversations
// Get all conversations for the current user
// =============================================
router.get('/conversations', authenticate, async (req, res) => {
  try {
    const userId = req.userId;

    const result = await query(
      `SELECT 
        c.id,
        c.user1_id,
        c.user2_id,
        c.last_message,
        c.last_message_at,
        c.created_at,
        u.id as partner_id,
        u.name as partner_name,
        u.avatar_url as partner_avatar,
        u.phone as partner_phone,
        u.role as partner_role,
        COALESCE(
          (SELECT COUNT(*) 
           FROM messages m 
           WHERE m.conversation_id = c.id 
             AND m.receiver_id = $1 
             AND m.is_read = false
          ), 0
        ) as unread
      FROM conversations c
      LEFT JOIN users u ON (u.id = c.user1_id OR u.id = c.user2_id) AND u.id != $1
      WHERE c.user1_id = $1 OR c.user2_id = $1
      ORDER BY c.last_message_at DESC NULLS LAST
      LIMIT 50`,
      [userId]
    );

    const formatted = result.rows.map(row => ({
      id: row.id,
      partnerId: row.partner_id,
      partnerName: row.partner_name || 'Unknown',
      partnerAvatar: row.partner_avatar,
      partnerPhone: row.partner_phone,
      partnerRole: row.partner_role || 'client',
      lastMessage: row.last_message,
      lastMessageAt: row.last_message_at,
      unread: parseInt(row.unread || 0),
      created_at: row.created_at,
    }));

    res.json({
      success: true,
      data: formatted
    });

  } catch (error) {
    console.error('Error fetching conversations:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch conversations: ' + error.message
    });
  }
});

// =============================================
// POST /api/messages
// Send a message - ✅ FIXED with instant notifications
// =============================================
router.post('/', authenticate, async (req, res) => {
  try {
    const { receiver_id, conversation_id, content } = req.body;
    const senderId = req.userId;
    const senderRole = req.userRole;

    console.log('📨 New message request:', { 
      senderId, 
      senderRole, 
      receiver_id, 
      conversation_id, 
      content: content?.substring(0, 50) 
    });

    // Validate required fields
    if (!content || content.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Message content is required'
      });
    }

    if (!receiver_id && !conversation_id) {
      return res.status(400).json({
        success: false,
        error: 'Either receiver_id or conversation_id is required'
      });
    }

    let convId = conversation_id;
    let actualReceiverId = receiver_id;

    // If no conversation_id, try to find or create one
    if (!convId) {
      // Check if receiver exists
      const receiverResult = await query(
        'SELECT id, role FROM users WHERE id = $1',
        [receiver_id]
      );

      if (receiverResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Receiver not found'
        });
      }

      const receiverRole = receiverResult.rows[0].role;

      // Check if users can message each other
      const canMsg = await canMessage(senderId, receiver_id, senderRole);
      if (!canMsg) {
        return res.status(403).json({
          success: false,
          error: 'You can only message people you have appointments with'
        });
      }

      // Get or create conversation
      convId = await getOrCreateConversation(senderId, receiver_id);
      actualReceiverId = receiver_id;
    } else {
      // If conversation_id is provided, get the other user's ID
      const convResult = await query(
        'SELECT user1_id, user2_id FROM conversations WHERE id = $1',
        [convId]
      );
      
      if (convResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Conversation not found'
        });
      }
      
      const conv = convResult.rows[0];

      // A conversation belongs to exactly two people, and the sender has to be
      // one of them. Without this the sender was simply ASSUMED to be a member:
      // anybody holding a conversation id could write into a private thread
      // (and the receiver was even guessed as user1), which bypassed the
      // canMessage policy below entirely.
      if (!isConversationParticipant(conv, senderId)) {
        console.warn(`📨 Message refused: ${senderId} is not part of conversation ${convId}`);
        return res.status(403).json({
          success: false,
          error: 'Access denied'
        });
      }

      actualReceiverId = conv.user1_id === senderId ? conv.user2_id : conv.user1_id;
      
      console.log(`📨 Conversation found: ${convId}, receiver is: ${actualReceiverId}`);
    }

    // Create the message
    const id = uuidv4();
    const messageContent = content.trim();

    await query(
      `INSERT INTO messages (id, conversation_id, sender_id, receiver_id, content)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, convId, senderId, actualReceiverId, messageContent]
    );

    // Update conversation's last message
    await query(
      `UPDATE conversations 
       SET last_message = $1, last_message_at = CURRENT_TIMESTAMP 
       WHERE id = $2`,
      [messageContent, convId]
    );

    // Get the message with sender info
    const result = await query(
      `SELECT m.*, u.name as sender_name, u.avatar_url as sender_avatar
       FROM messages m
       LEFT JOIN users u ON m.sender_id = u.id
       WHERE m.id = $1`,
      [id]
    );

    // ✅ INSTANT PUSH NOTIFICATIONS - FIRE AND FORGET (localized)
    try {
      const { notifyUser } = require('../services/notify');
      
      // Get sender name
      const senderResult = await query('SELECT name FROM users WHERE id = $1', [senderId]);
      const senderName = senderResult.rows[0]?.name || 'Someone';
      
      // Get receiver info for logging + role-aware click URL
      const receiverInfo = await query('SELECT id, name, role FROM users WHERE id = $1', [actualReceiverId]);
      const receiverName = receiverInfo.rows[0]?.name || 'User';
      const receiverRole = receiverInfo.rows[0]?.role || 'client';
      
      // Shorten message for notification
      const shortMessage = messageContent.length > 100 ? messageContent.substring(0, 100) + '...' : messageContent;
      
      console.log(`📤 Attempting to send push notification to: ${receiverName} (${actualReceiverId})`);
      
      // ✅ FIRE AND FORGET - No await!
      notifyUser(
        actualReceiverId,
        'message.new',
        { sender: senderName, snippet: shortMessage },
        receiverRole === 'barber' ? '/barber/messages' : '/client/messages'
      );
      
      console.log(`📤 Push notification triggered for message ${id} to ${receiverName}`);
    } catch (pushError) {
      console.error('❌ Error triggering push notification for message:', pushError.message);
      // Don't fail the request if push fails
    }

    // ⚡ Real-time: new message — only the two people in the conversation: the
    // receiver's chat/badge updates, and the sender's other open screens too
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'message:new',
        { messageId: id, conversationId: conversation_id, senderId, receiverId: actualReceiverId },
        { users: [senderId, actualReceiverId] }
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (message):', rtErr.message); }

    res.status(201).json({
      success: true,
      data: result.rows[0],
      message: 'Message sent'
    });

  } catch (error) {
    console.error('Error sending message:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to send message: ' + error.message
    });
  }
});

// =============================================
// PUT /api/messages/conversation/:conversationId/read
// Mark ALL messages in a conversation (received by me) as read
// =============================================
router.put('/conversation/:conversationId/read', authenticate, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const userId = req.userId;

    const result = await query(
      `UPDATE messages
       SET is_read = true
       WHERE conversation_id = $1 AND receiver_id = $2 AND is_read = false
       RETURNING id`,
      [conversationId, userId]
    );

    // Real-time: the nav unread badge should clear instantly — on the reader's
    // own screens, which is the only place that count lives
    const realtime = require('../services/realtime');
    realtime.emit(
      'message:read',
      { userId, conversationId, marked: result.rows.length },
      { users: [userId] }
    );

    res.json({
      success: true,
      marked: result.rows.length
    });
  } catch (error) {
    console.error('Error marking conversation as read:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to mark conversation as read: ' + error.message
    });
  }
});

// =============================================
// PUT /api/messages/:messageId/read
// Mark a message as read
// =============================================
router.put('/:messageId/read', authenticate, async (req, res) => {
  try {
    const { messageId } = req.params;
    const userId = req.userId;

    const result = await query(
      `UPDATE messages 
       SET is_read = true 
       WHERE id = $1 AND receiver_id = $2
       RETURNING id`,
      [messageId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Message not found or you are not the receiver'
      });
    }

    res.json({
      success: true,
      message: 'Message marked as read'
    });

  } catch (error) {
    console.error('Error marking message as read:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to mark message as read: ' + error.message
    });
  }
});

// =============================================
// GET /api/messages/unread/count
// Get unread message count
// =============================================
router.get('/unread/count', authenticate, async (req, res) => {
  try {
    const userId = req.userId;

    const result = await query(
      'SELECT COUNT(*) as count FROM messages WHERE receiver_id = $1 AND is_read = false',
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
// DELETE /api/messages/:messageId
// Delete a message (only the sender can delete)
// =============================================
router.delete('/:messageId', authenticate, async (req, res) => {
  try {
    const { messageId } = req.params;
    const userId = req.userId;

    const result = await query(
      'DELETE FROM messages WHERE id = $1 AND sender_id = $2 RETURNING id',
      [messageId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Message not found or you are not the sender'
      });
    }

    res.json({
      success: true,
      message: 'Message deleted'
    });

  } catch (error) {
    console.error('Error deleting message:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete message: ' + error.message
    });
  }
});

// =============================================
// GET /api/messages/clients
// Get all clients a barber has interacted with
// =============================================
router.get('/clients', authenticate, async (req, res) => {
  try {
    const userId = req.userId;
    const userRole = req.userRole;

    if (userRole !== 'barber') {
      return res.status(403).json({
        success: false,
        error: 'Only barbers can view their clients'
      });
    }

    const result = await query(
      `WITH client_appointments AS (
        SELECT DISTINCT u.id, u.name, u.email, u.phone, u.avatar_url,
               MAX(a.created_at) as last_interaction
        FROM appointments a
        JOIN users u ON a.client_id = u.id
        WHERE a.barber_id = $1 AND u.role = 'client'
        GROUP BY u.id
      ),
      client_messages AS (
        SELECT DISTINCT u.id, u.name, u.email, u.phone, u.avatar_url,
               MAX(m.created_at) as last_interaction
        FROM messages m
        JOIN users u ON m.sender_id = u.id
        WHERE m.receiver_id = $1 AND u.role = 'client'
        GROUP BY u.id
      ),
      all_clients AS (
        SELECT * FROM client_appointments
        UNION
        SELECT * FROM client_messages
      )
      SELECT id, MAX(name) as name, MAX(email) as email, MAX(phone) as phone,
             MAX(avatar_url) as avatar_url, MAX(last_interaction) as last_interaction
      FROM all_clients
      GROUP BY id
      ORDER BY last_interaction DESC`,
      [userId]
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching barber clients:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch clients: ' + error.message
    });
  }
});

// =============================================
// GET /api/messages/barbers
// Get all barbers a client has interacted with
// =============================================
router.get('/barbers', authenticate, async (req, res) => {
  try {
    const userId = req.userId;
    const userRole = req.userRole;

    if (userRole !== 'client') {
      return res.status(403).json({
        success: false,
        error: 'Only clients can view their barbers'
      });
    }

    const result = await query(
      `WITH barber_appointments AS (
        SELECT DISTINCT u.id, u.name, u.email, u.phone, u.avatar_url,
               MAX(a.created_at) as last_interaction
        FROM appointments a
        JOIN users u ON a.barber_id = u.id
        WHERE a.client_id = $1 AND u.role = 'barber'
        GROUP BY u.id
      ),
      barber_messages AS (
        SELECT DISTINCT u.id, u.name, u.email, u.phone, u.avatar_url,
               MAX(m.created_at) as last_interaction
        FROM messages m
        JOIN users u ON m.sender_id = u.id
        WHERE m.receiver_id = $1 AND u.role = 'barber'
        GROUP BY u.id
      ),
      all_barbers AS (
        SELECT * FROM barber_appointments
        UNION
        SELECT * FROM barber_messages
      )
      SELECT id, MAX(name) as name, MAX(email) as email, MAX(phone) as phone,
             MAX(avatar_url) as avatar_url, MAX(last_interaction) as last_interaction
      FROM all_barbers
      GROUP BY id
      ORDER BY last_interaction DESC`,
      [userId]
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching client barbers:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch barbers: ' + error.message
    });
  }
});

// =============================================
// GET /api/messages/barbers/all
// Get all barbers (public)
// =============================================
router.get('/barbers/all', authenticate, async (req, res) => {
  try {
    // `is_active = true` keeps this list in step with the public barber list
    // (GET /api/barbers): a deactivated staff account must not keep being
    // offered as somebody to start a chat with.
    const result = await query(
      `SELECT id, name, email, phone, avatar_url
       FROM users 
       WHERE role = 'barber' AND is_active = true
       ORDER BY name`
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching all barbers:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch barbers: ' + error.message
    });
  }
});

// =============================================
// GET /api/messages/search
// Search for users to message
// =============================================
router.get('/search', authenticate, async (req, res) => {
  try {
    const { q } = req.query;
    const userId = req.userId;

    if (!q || q.length < 2) {
      return res.status(400).json({
        success: false,
        error: 'Search query must be at least 2 characters'
      });
    }

    // Scoped to the people this caller is actually allowed to message — the
    // same rule `canMessage` enforces when a message is sent — and to the few
    // fields picking a chat partner needs. This used to return ANY user whose
    // name or email matched two characters, together with their email address
    // and phone number: an address book of the whole customer list for anyone
    // with an account.
    const scope = messageSearchScope(req.userRole);
    if (!scope) {
      return res.status(403).json({
        success: false,
        error: 'Access denied'
      });
    }

    const roleFilter =
      scope === 'barbers' ? `u.role = 'barber'` :
      scope === 'own-clients' ? `u.role = 'client'` :
      `u.role IN ('client', 'barber')`;

    // A barber may only find clients he has an appointment with (cancelled
    // appointments don't count — same rule as canMessage).
    const relationshipFilter = scope === 'own-clients'
      ? `AND EXISTS (
           SELECT 1 FROM appointments a
            WHERE a.barber_id = $1
              AND a.client_id = u.id
              AND a.status != 'cancelled'
         )`
      : '';

    const result = await query(
      `SELECT u.id, u.name, u.avatar_url, u.role
       FROM users u
       WHERE u.id != $1
         AND (u.name ILIKE $2 OR u.email ILIKE $2)
         AND ${roleFilter}
         ${relationshipFilter}
       LIMIT 20`,
      [userId, `%${q}%`]
    );

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error searching users:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to search users: ' + error.message
    });
  }
});

// =============================================
// GET /api/messages/:conversationId
// Get messages for a conversation
// ⚠️ MUST stay AFTER all static routes (/clients, /barbers,
//    /barbers/all, /search, /unread/count) or Express matches
//    those paths against :conversationId and breaks them.
// =============================================
router.get('/:conversationId', authenticate, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const userId = req.userId;

    const convResult = await query(
      'SELECT * FROM conversations WHERE id = $1 AND (user1_id = $2 OR user2_id = $2)',
      [conversationId, userId]
    );

    if (convResult.rows.length === 0) {
      return res.status(403).json({
        success: false,
        error: 'Access denied'
      });
    }

    const msgResult = await query(
      `SELECT m.*, u.name as sender_name, u.avatar_url as sender_avatar
       FROM messages m
       LEFT JOIN users u ON m.sender_id = u.id
       WHERE m.conversation_id = $1
       ORDER BY m.created_at ASC
       LIMIT 100`,
      [conversationId]
    );

    await query(
      'UPDATE messages SET is_read = true WHERE conversation_id = $1 AND receiver_id = $2',
      [conversationId, userId]
    );

    res.json({
      success: true,
      data: msgResult.rows
    });

  } catch (error) {
    console.error('Error fetching messages:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch messages: ' + error.message
    });
  }
});

module.exports = router;