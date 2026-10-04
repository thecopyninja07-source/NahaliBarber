// src/routes/waitingList.js
// Waiting list routes — join, status, offers (accept/decline), walk-in bumps.

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireClient, requireBarber } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');
const { localDateStr, localTodayStr } = require('../utils/date');
const { notifyUser } = require('../services/notify');
const {
  acceptOffer,
  declineOffer,
  leaveWaitingList,
  acceptWalkIn,
  declineWalkIn,
  queueClientIds,
} = require('../services/waitingListService');

const { uuidParam } = require('../middleware/validateUuid');

const router = express.Router();

router.param('id', uuidParam('waiting-list entry ID'));
router.param('holdId', uuidParam('hold ID'));
router.param('barberId', uuidParam('barber ID'));

const MAX_LIST_PER_SLOT = parseInt(process.env.WAITING_MAX || '15', 10);

async function getPosition(waitingId) {
  const res = await query(
    `SELECT COUNT(*) as position FROM waiting_list
     WHERE barber_id = (SELECT barber_id FROM waiting_list WHERE id = $1)
       AND preferred_date = (SELECT preferred_date FROM waiting_list WHERE id = $1)
       AND status = 'waiting'
       AND created_at <= (SELECT created_at FROM waiting_list WHERE id = $1)`,
    [waitingId]
  );
  return parseInt(res.rows[0]?.position || 0, 10);
}

/**
 * Who a waiting-list event concerns: the barber whose queue it is, the owner
 * console, and — because joining or leaving renumbers everyone behind you — the
 * clients actually queued on that barber/date. No other customer is told.
 */
async function waitingAudience(barberId, date, ...userIds) {
  const queued = await queueClientIds(barberId, date);
  return {
    users: [...userIds, barberId, ...queued].filter(Boolean),
    roles: ['owner'],
  };
}

// =============================================
// POST /api/waiting-list/join
// Join the waiting list (client only)
// =============================================
router.post('/join', authenticate, requireClient, async (req, res) => {
  try {
    const { barber_id, preferred_date, preferred_time, service_id } = req.body;
    const clientId = req.userId;

    if (!barber_id || !preferred_date) {
      return res.status(400).json({ success: false, error: 'Barber and preferred date are required' });
    }

    // Date must be today or later
    if (String(preferred_date) < localTodayStr()) {
      return res.status(400).json({ success: false, error: 'The preferred date must be today or in the future' });
    }

    // Barber exists + active
    const barberResult = await query(
      `SELECT id, name FROM users WHERE id = $1 AND role = 'barber' AND is_active = true`,
      [barber_id]
    );
    if (barberResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Barber not found' });
    }

    // Barber works that day (block only when explicitly off that day)
    const dow = new Date(preferred_date + 'T00:00:00').getDay();
    const avail = await query(
      `SELECT is_working FROM barber_availability WHERE barber_id = $1 AND day_of_week = $2`,
      [barber_id, dow]
    );
    if (avail.rows.length > 0 && avail.rows[0].is_working === false) {
      return res.status(409).json({ success: false, error: 'The barber does not work on this day' });
    }
    const timeOff = await query(
      `SELECT id FROM barber_time_off WHERE barber_id = $1 AND date = $2`,
      [barber_id, preferred_date]
    );
    if (timeOff.rows.length > 0) {
      return res.status(409).json({ success: false, error: 'The barber is off on this date' });
    }

    // Service exists (if provided) and belongs to this barber — the offer that
    // follows would otherwise hold a slot for a service the barber does not
    // offer, with the other barber's duration and price.
    if (service_id) {
      const serviceResult = await query(
        'SELECT id, barber_id FROM services WHERE id = $1 AND is_active = true',
        [service_id]
      );
      if (serviceResult.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'Service not found or inactive' });
      }
      if (serviceResult.rows[0].barber_id && serviceResult.rows[0].barber_id !== barber_id) {
        return res.status(400).json({ success: false, error: 'This service is not offered by the selected barber' });
      }
    }

    // Already on the list for this barber + date
    const already = await query(
      `SELECT id FROM waiting_list
       WHERE client_id = $1 AND barber_id = $2 AND preferred_date = $3
         AND status IN ('waiting', 'offered')`,
      [clientId, barber_id, preferred_date]
    );
    if (already.rows.length > 0) {
      return res.status(409).json({ success: false, error: 'You are already on the waiting list for this barber on this date' });
    }

    // Clients who already have a same-day appointment CAN join — the point is
    // to catch a BETTER slot (e.g. move from 15:30 to a freed 15:00). When they
    // accept an offer, the engine cancels their old same-day appointment
    // (self-bump) and the freed old slot is refilled for the next client.

    // Cap the list
    const count = await query(
      `SELECT COUNT(*) as c FROM waiting_list
       WHERE barber_id = $1 AND preferred_date = $2 AND status = 'waiting'`,
      [barber_id, preferred_date]
    );
    if (parseInt(count.rows[0].c, 10) >= MAX_LIST_PER_SLOT) {
      return res.status(409).json({ success: false, error: 'The waiting list for this date is full' });
    }

    const id = uuidv4();
    await query(
      `INSERT INTO waiting_list (id, client_id, barber_id, preferred_date, preferred_time, service_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'waiting')`,
      [id, clientId, barber_id, preferred_date, preferred_time || null, service_id || null]
    );

    const position = await getPosition(id);
    notifyUser(clientId, 'waitinglist.joined.client', { position, date: preferred_date }, '/client/waiting-list');

    // ⚡ Real-time: the queue grew a place — the barber calendar refreshes and
    // everyone already queued that day sees their position move
    try {
      const realtime = require('../services/realtime');
      realtime.emit(
        'waiting:changed',
        { type: 'joined', barberId: barber_id, clientId },
        await waitingAudience(barber_id, preferred_date, clientId)
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (join):', rtErr.message); }

    res.status(201).json({
      success: true,
      data: { id, barber_id, preferred_date, preferred_time: preferred_time || null, position, status: 'waiting' },
      message: `You are #${position} on the waiting list`
    });
  } catch (error) {
    console.error('Error joining waiting list:', error);
    res.status(500).json({ success: false, error: 'Failed to join waiting list: ' + error.message });
  }
});

// =============================================
// GET /api/waiting-list/status
// Client's waiting list status (with offer details)
// =============================================
router.get('/status', authenticate, requireClient, async (req, res) => {
  try {
    const clientId = req.userId;
    const { barber_id, date } = req.query;

    let sql = `
      SELECT w.*, u.name as barber_name,
             a.time as offer_time, a.service_name as offer_service,
             a.duration_minutes as offer_duration
      FROM waiting_list w
      LEFT JOIN users u ON w.barber_id = u.id
      LEFT JOIN appointments a ON a.id = w.offered_appointment_id AND a.status != 'cancelled'
      WHERE w.client_id = $1 AND w.status IN ('waiting', 'offered')
    `;
    const params = [clientId];
    let paramCount = 2;

    if (barber_id) {
      sql += ` AND w.barber_id = $${paramCount++}`;
      params.push(barber_id);
    }
    if (date) {
      sql += ` AND w.preferred_date = $${paramCount++}`;
      params.push(date);
    }

    sql += ` ORDER BY w.created_at ASC`;

    const result = await query(sql, params);
    const data = [];
    for (const entry of result.rows) {
      data.push({
        ...entry,
        preferred_date: localDateStr(entry.preferred_date),
        preferred_time: entry.preferred_time ? String(entry.preferred_time).substring(0, 5) : null,
        offer_time: entry.offer_time ? String(entry.offer_time).substring(0, 5) : null,
        position: await getPosition(entry.id),
      });
    }

    res.json({ success: true, data });
  } catch (error) {
    console.error('Error checking waiting list status:', error);
    res.status(500).json({ success: false, error: 'Failed to check waiting list status: ' + error.message });
  }
});

// =============================================
// GET /api/waiting-list/barber/:barberId
// Waiting list for a barber (barber or owner only)
// =============================================
router.get('/barber/:barberId', authenticate, async (req, res) => {
  try {
    const { barberId } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    if (userRole === 'barber' && userId !== barberId) {
      return res.status(403).json({ success: false, error: 'You can only view your own waiting list' });
    }
    if (userRole !== 'barber' && userRole !== 'owner') {
      return res.status(403).json({ success: false, error: 'Only barbers and owners can view waiting lists' });
    }

    const { date } = req.query;
    let sql = `
      SELECT w.*, u.name as client_name, u.phone as client_phone, u.email as client_email,
             a.time as offer_time, a.service_name as offer_service,
             a.status as offer_status
      FROM waiting_list w
      LEFT JOIN users u ON w.client_id = u.id
      LEFT JOIN appointments a ON a.id = w.offered_appointment_id
      WHERE w.barber_id = $1 AND w.status IN ('waiting', 'offered')
    `;
    const params = [barberId];
    let paramCount = 2;

    if (date) {
      sql += ` AND w.preferred_date = $${paramCount++}`;
      params.push(date);
    }

    sql += ` ORDER BY w.preferred_date ASC, w.created_at ASC`;

    const result = await query(sql, params);
    const data = [];
    for (const entry of result.rows) {
      data.push({
        ...entry,
        preferred_date: localDateStr(entry.preferred_date),
        preferred_time: entry.preferred_time ? String(entry.preferred_time).substring(0, 5) : null,
        offer_time: entry.offer_time ? String(entry.offer_time).substring(0, 5) : null,
        position: await getPosition(entry.id),
      });
    }

    res.json({ success: true, data });
  } catch (error) {
    console.error('Error fetching waiting list:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch waiting list: ' + error.message });
  }
});

// =============================================
// PUT /api/waiting-list/offer/:id/accept
// Client accepts a waiting-list offer
// =============================================
router.put('/offer/:id/accept', authenticate, requireClient, async (req, res) => {
  try {
    const result = await acceptOffer(req.params.id, req.userId);
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    // ⚡ Real-time: offer accepted — the appointment is now booked, and the
    // clients still queued behind it move up a place
    try {
      const realtime = require('../services/realtime');
      const { clientId, barberId, date } = result.audience || {};
      const audience = await waitingAudience(barberId, date, clientId);
      realtime.emit('waiting:offer', { type: 'accepted', offerId: req.params.id }, audience);
      realtime.emit(
        'appointment:changed',
        { type: 'created', source: 'offer-accepted', clientId, barberId },
        audience
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (offer accept):', rtErr.message); }
    res.json({ success: true, data: result.data, message: 'Offer accepted! Your appointment has been booked.' });
  } catch (error) {
    console.error('Error accepting offer:', error);
    res.status(500).json({ success: false, error: 'Failed to accept offer: ' + error.message });
  }
});

// =============================================
// PUT /api/waiting-list/offer/:id/decline
// Client declines a waiting-list offer
// =============================================
router.put('/offer/:id/decline', authenticate, requireClient, async (req, res) => {
  try {
    const result = await declineOffer(req.params.id, req.userId);
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    // ⚡ Real-time: offer declined — the barber sees the hold go, and the client
    // who said no sees their screen settle. Nobody moves up a place.
    try {
      const realtime = require('../services/realtime');
      const { clientId, barberId } = result.audience || {};
      realtime.emit(
        'waiting:offer',
        { type: 'declined', offerId: req.params.id, clientId, barberId },
        { users: [clientId, barberId], roles: ['owner'] }
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (offer decline):', rtErr.message); }
    res.json({ success: true, message: 'Offer declined' });
  } catch (error) {
    console.error('Error declining offer:', error);
    res.status(500).json({ success: false, error: 'Failed to decline offer: ' + error.message });
  }
});

// =============================================
// PUT /api/waiting-list/walkin/:holdId/accept
// Barber accepts moving a walk-in into the freed slot
// =============================================
router.put('/walkin/:holdId/accept', authenticate, requireBarber, async (req, res) => {
  try {
    const result = await acceptWalkIn(req.params.holdId, req.userId);
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    // ⚡ Real-time: walk-in accepted — the barber's calendar, the walk-in's own
    // appointment moving, and the owner console
    try {
      const realtime = require('../services/realtime');
      const { clientId, barberId } = result.audience || {};
      const audience = { users: [clientId, barberId], roles: ['owner'] };
      realtime.emit('waiting:offer', { type: 'walkin-accepted', holdId: req.params.holdId }, audience);
      realtime.emit(
        'appointment:changed',
        { type: 'status', source: 'walkin-accepted', clientId, barberId },
        audience
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (walk-in accept):', rtErr.message); }
    res.json({ success: true, data: result.data, message: 'Walk-in moved into the slot' });
  } catch (error) {
    console.error('Error accepting walk-in bump:', error);
    res.status(500).json({ success: false, error: 'Failed to accept walk-in: ' + error.message });
  }
});

// =============================================
// PUT /api/waiting-list/walkin/:holdId/decline
// Barber declines moving a walk-in into the freed slot
// =============================================
router.put('/walkin/:holdId/decline', authenticate, requireBarber, async (req, res) => {
  try {
    const result = await declineWalkIn(req.params.holdId, req.userId);
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    // ⚡ Real-time: walk-in declined — the search continues; the barber sees the
    // prompt clear and the walk-in keeps the slot they already had
    try {
      const realtime = require('../services/realtime');
      const { clientId, barberId } = result.audience || {};
      realtime.emit(
        'waiting:offer',
        { type: 'walkin-declined', holdId: req.params.holdId, clientId, barberId },
        { users: [clientId, barberId], roles: ['owner'] }
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (walk-in decline):', rtErr.message); }
    res.json({ success: true, message: 'Walk-in prompt declined — continuing the search' });
  } catch (error) {
    console.error('Error declining walk-in bump:', error);
    res.status(500).json({ success: false, error: 'Failed to decline walk-in: ' + error.message });
  }
});

// =============================================
// PUT /api/waiting-list/leave
// Leave the waiting list
// =============================================
router.put('/leave', authenticate, requireClient, async (req, res) => {
  try {
    const { waiting_list_id } = req.body;
    if (!waiting_list_id) {
      return res.status(400).json({ success: false, error: 'Waiting list ID is required' });
    }
    const result = await leaveWaitingList(waiting_list_id, req.userId);
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    // ⚡ Real-time: someone left the list — positions refresh for the queue they
    // were standing in (not for every connected phone)
    try {
      const realtime = require('../services/realtime');
      const { clientId, barberId, date } = result.audience || {};
      realtime.emit(
        'waiting:changed',
        { type: 'left', barberId, clientId },
        await waitingAudience(barberId, date, clientId)
      );
    } catch (rtErr) { console.error('❌ Realtime emit failed (leave):', rtErr.message); }
    res.json({ success: true, message: 'You have been removed from the waiting list' });
  } catch (error) {
    console.error('Error leaving waiting list:', error);
    res.status(500).json({ success: false, error: 'Failed to leave waiting list: ' + error.message });
  }
});

module.exports = { router };
