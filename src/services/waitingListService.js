// src/services/waitingListService.js
// Waiting list engine — the heart of the "auto-refill" feature.
//
// When an appointment slot frees up (cancel / reschedule / barber cancel), the
// engine tries to refill it automatically:
//
//   MODE 1 (shop OPEN now)  — walk-in bump first (barber answers in 5 min),
//                             then sequential offers to waiting clients
//                             (5 min each, slot held by a pending appointment).
//   MODE 2 (shop CLOSED now) — broadcast to all waiting clients for that date;
//                             the slot is simply FREE (first to book wins).
//
// Holds are real "pending" appointments with booking_source 'walkin_hold' or
// 'waiting_offer'. They BLOCK the slot everywhere (isSlotAvailable), show on the
// barber calendar as "waiting reply", and are QUARANTINED from reminders,
// check-in prompts, no-show, analytics and the client appointments list.

const { query } = require('../config/database');
const { SHOP_TZ, shopClockParts } = require('../config/timezone');
const { v4: uuidv4 } = require('uuid');
const { localDateStr, localTodayStr } = require('../utils/date');
const Credibility = require('../models/Credibility');
const { notifyUser } = require('./notify');
const { createLogger } = require('../utils/logger');
const log = createLogger('WAITLIST');

// =============================================
// CONSTANTS
// =============================================
// Re-exported for the modules that already reach for it here; the definition
// (and the rule about when a hold stops being a hold) lives in one place.
const { HOLD_SOURCES } = require('../utils/appointmentHolds');

// Offer windows (configurable for testing)
const OFFER_WINDOW_MIN = parseInt(process.env.OFFER_WINDOW_MIN || '5', 10);
const MIN_LEAD_MIN = parseInt(process.env.OFFER_MIN_LEAD_MIN || '15', 10);
const MAX_LIST_PER_SLOT = parseInt(process.env.WAITING_MAX || '15', 10);

function timeToMinutes(timeStr) {
  if (!timeStr) return null;
  const [h, m] = String(timeStr).split(':').map(Number);
  if (h === undefined || m === undefined) return null;
  return h * 60 + m;
}

function minutesToTime(min) {
  const h = String(Math.floor(min / 60)).padStart(2, '0');
  const m = String(min % 60).padStart(2, '0');
  return `${h}:${m}`;
}

// =============================================
// SHOP-OPEN-NOW CHECK (barber availability, shop timezone)
// =============================================
/**
 * Is the shop open for this barber right now, on the SHOP's clock?
 *
 * Weekday and time come from ONE `shopClockParts` read of the configured shop
 * timezone (falling back to the pinned shop zone). The old version took the
 * weekday from the host clock (`new Date().getDay()`) and only the time from
 * the shop zone: for the first hour after shop midnight the host can still be
 * on the previous weekday, so the wrong day's rota row could decide whether
 * the freed slot is offered or merely broadcast. `now` is injectable so tests
 * can pin the boundary instant.
 */
async function isShopOpenNow(barberId, now = new Date()) {
  try {
    const tzRes = await query('SELECT timezone FROM shop_settings WHERE id = 1');
    const tz = tzRes.rows[0]?.timezone || SHOP_TZ;
    // One clock for both halves of the decision; if the configured zone is
    // unknown, fall back to the pinned shop zone rather than to the host.
    const clock = shopClockParts(now, tz) || shopClockParts(now, SHOP_TZ);
    if (!clock) return false;

    // Barbers have one availability row per day_of_week (0=Sun .. 6=Sat)
    const res = await query(
      `SELECT is_working, start_time, end_time
       FROM barber_availability
       WHERE barber_id = $1 AND day_of_week = $2`,
      [barberId, clock.dayOfWeek]
    );
    if (res.rows.length === 0) return false; // no schedule → treat as closed
    const row = res.rows[0];
    if (!row.is_working || !row.start_time || !row.end_time) return false;

    const startMin = timeToMinutes(row.start_time);
    const endMin = timeToMinutes(row.end_time);
    if (startMin === null || endMin === null) return false;
    return clock.minutes >= startMin && clock.minutes <= endMin;
  } catch (error) {
    log.error(`isShopOpenNow error: ${error.message}`);
    return false;
  }
}

function computeOfferExpiresAt() {
  return new Date(Date.now() + OFFER_WINDOW_MIN * 60 * 1000);
}

// =============================================
// SLOT HELPERS
// =============================================
async function isSlotFree(barberId, date, time) {
  const res = await query(
    `SELECT id FROM appointments
     WHERE barber_id = $1 AND date = $2 AND time = $3 AND status != 'cancelled'
     LIMIT 1`,
    [barberId, date, time]
  );
  return res.rows.length === 0;
}

// Free minutes at (barber, date, time): until the next non-hold appointment,
// else until end of the working day, else a 2h default.
async function computeFreeGap(barberId, date, time) {
  const slotMin = timeToMinutes(time);
  if (slotMin === null) return 0;

  const next = await query(
    `SELECT time FROM appointments
     WHERE barber_id = $1 AND date = $2 AND status != 'cancelled'
       AND COALESCE(booking_source, '') NOT IN ('walkin_hold', 'waiting_offer')
       AND time > $3
     ORDER BY time ASC LIMIT 1`,
    [barberId, date, time]
  );
  if (next.rows.length > 0) {
    const nextMin = timeToMinutes(next.rows[0].time);
    return Math.max(0, nextMin - slotMin);
  }

  const dow = new Date(date + 'T00:00:00').getDay();
  const hours = await query(
    `SELECT end_time FROM barber_availability
     WHERE barber_id = $1 AND day_of_week = $2 AND is_working = true`,
    [barberId, dow]
  );
  if (hours.rows.length > 0) {
    const endMin = timeToMinutes(hours.rows[0].end_time);
    if (endMin !== null) return Math.max(0, endMin - slotMin);
  }
  return 120;
}

// Pick the service for the offer: candidate's preferred service → cancelled
// appointment's service → barber's shortest active service that fits the gap.
// Returns null when nothing fits (candidate must be skipped).
async function chooseServiceForSlot(barberId, gapMin, preferredServiceId, cancelledServiceId) {
  const tryService = async (id) => {
    if (!id) return null;
    const res = await query(
      `SELECT * FROM services WHERE id = $1 AND is_active = true`,
      [id]
    );
    const s = res.rows[0];
    if (!s) return null;
    if ((s.duration_minutes || 30) > gapMin) return null;
    return s;
  };

  const preferred = await tryService(preferredServiceId);
  if (preferred) return preferred;
  const cancelled = await tryService(cancelledServiceId);
  if (cancelled) return cancelled;

  const fallback = await query(
    `SELECT * FROM services
     WHERE barber_id = $1 AND is_active = true
     ORDER BY duration_minutes ASC LIMIT 1`,
    [barberId]
  );
  const fb = fallback.rows[0];
  if (fb && (fb.duration_minutes || 30) <= gapMin) return fb;
  return null;
}

/**
 * The clients currently queued for one barber on one date (waiting or offered).
 *
 * They are the only clients whose POSITION on the list can move, so they are the
 * audience of a `waiting:changed` event — a join or a leave renumbers everyone
 * behind the newcomer/leaver, and telling the rest of the customer base about it
 * would be nothing but a refetch. A lookup failure must never cost the caller
 * its own emit, so this degrades to "nobody extra".
 */
async function queueClientIds(barberId, date) {
  if (!barberId || !date) return [];
  try {
    const res = await query(
      `SELECT DISTINCT client_id FROM waiting_list
       WHERE barber_id = $1 AND preferred_date = $2 AND status IN ('waiting', 'offered')`,
      [barberId, date]
    );
    return res.rows.map((row) => row.client_id);
  } catch (err) {
    log.warn(`queueClientIds failed: ${err.message}`);
    return [];
  }
}

// =============================================
// MODE 2 — BROADCAST (shop closed)
// =============================================
async function broadcastFreeSlot(barberId, date, time) {
  const res = await query(
    `SELECT client_id FROM waiting_list
     WHERE barber_id = $1 AND preferred_date = $2 AND status = 'waiting'`,
    [barberId, date]
  );
  let sent = 0;
  for (const row of res.rows) {
    notifyUser(
      row.client_id,
      'waitinglist.broadcast.client',
      { date, time: String(time).substring(0, 5) },
      '/client/waiting-list'
    );
    sent++;
  }
  if (sent > 0) log.info(`Broadcast: ${sent} client(s) notified for ${date} ${time}`);
  return sent;
}

// =============================================
// MODE 1 — WALK-IN BUMP
// =============================================
async function offerWalkInBump(barberId, date, time) {
  try {
    const res = await query(
      `SELECT a.*, u.name as client_name
       FROM appointments a
       LEFT JOIN users u ON u.id = a.client_id
       WHERE a.barber_id = $1 AND a.date = $2
         AND a.is_walkin = true AND a.status = 'confirmed'
         AND a.time > $3
       ORDER BY a.time ASC LIMIT 1`,
      [barberId, date, time]
    );
    const walkIn = res.rows[0];
    if (!walkIn) return null;
    if (!(await isSlotFree(barberId, date, time))) return null;

    // Gap validation: the walk-in's service must fit the free gap, exactly like
    // waiting-list offers. Otherwise moving them up would overlap the next
    // appointment (e.g. a 60-min service bumped into a 30-min gap).
    const gapMin = await computeFreeGap(barberId, date, time);
    if (gapMin <= 0 || (walkIn.duration_minutes || 30) > gapMin) return null;

    // Loop guard: never re-prompt for a walk-in that already had a declined/
    // expired bump at THIS slot (otherwise a decline would prompt forever).
    const priorHold = await query(
      `SELECT id FROM appointments
       WHERE client_id = $1 AND date = $2 AND time = $3
         AND booking_source = 'walkin_hold' AND status = 'cancelled'
       LIMIT 1`,
      [walkIn.client_id, date, time]
    );
    if (priorHold.rows.length > 0) return null;

    const holdId = uuidv4();
    const expiresAt = computeOfferExpiresAt();
    await query(
      `INSERT INTO appointments (
        id, client_id, barber_id, service_id, service_name, service_price,
        date, time, duration_minutes, status, notes, is_walkin, booking_source, offer_expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10, true, 'walkin_hold', $11)`,
      [
        holdId, walkIn.client_id, barberId, walkIn.service_id,
        walkIn.service_name, walkIn.service_price,
        date, time, walkIn.duration_minutes,
        `Move walk-in up from ${String(walkIn.time).substring(0, 5)}`,
        expiresAt,
      ]
    );

    notifyUser(
      barberId,
      'waitinglist.walkin.barber',
      { name: walkIn.client_name || 'walk-in', time: String(time).substring(0, 5), oldTime: String(walkIn.time).substring(0, 5) },
      '/barber/calendar'
    );

    return { holdId, clientId: walkIn.client_id };
  } catch (error) {
    log.error(`offerWalkInBump error: ${error.message}`);
    return null;
  }
}

// =============================================
// MODE 1 — WAITING LIST OFFER (Reading A ordering)
// =============================================
async function offerNextWaitingClient(barberId, date, time, cancelledServiceId, cancelledDuration, excludeClientId) {
  try {
    if (!(await isSlotFree(barberId, date, time))) return null;

    // Lead-time rule: don't offer slots that are too close
    const slotStart = new Date(`${date}T${String(time).substring(0, 5)}`);
    if (isNaN(slotStart.getTime())) return null;
    if (slotStart.getTime() - Date.now() < MIN_LEAD_MIN * 60 * 1000) return null;

    const gapMin = await computeFreeGap(barberId, date, time);
    if (gapMin <= 0) return null;

    // Reading A: closest preferred time to the slot first, ties → joined first,
    // no preferred time → last. Skip candidates below min credibility.
    // Also skip anyone already served that day (completed/no-show) — instant
    // guard on top of the every-minute sweep, so a slot freeing right after a
    // client was marked done can never be offered to him again.
    const candidates = await query(
      `SELECT w.*, u.name as client_name
       FROM waiting_list w
       LEFT JOIN users u ON u.id = w.client_id
       WHERE w.barber_id = $1 AND w.preferred_date = $2 AND w.status = 'waiting'
         AND NOT EXISTS (
           SELECT 1 FROM appointments a
           WHERE a.client_id = w.client_id
             AND a.barber_id = w.barber_id
             AND a.date = w.preferred_date
             AND a.status = 'completed'
         )
       ORDER BY
         CASE WHEN w.preferred_time IS NULL THEN 1 ELSE 0 END ASC,
         ABS(EXTRACT(EPOCH FROM (COALESCE(w.preferred_time, $3::time) - $3::time))) ASC,
         w.created_at ASC
       LIMIT 20`,
      [barberId, date, time]
    );

    for (const candidate of candidates.rows) {
      // Never re-offer the slot to the person who just freed it
      if (excludeClientId && candidate.client_id === excludeClientId) continue;

      // Credibility guard: skip clients below the min (checked again at accept)
      try {
        const ok = await Credibility.hasGoodStanding(candidate.client_id);
        if (!ok) continue;
      } catch (e) {
        continue;
      }

      // Service must fit the free gap
      const service = await chooseServiceForSlot(
        barberId, gapMin, candidate.service_id, cancelledServiceId
      );
      if (!service) continue;

      const holdId = uuidv4();
      const expiresAt = computeOfferExpiresAt();
      await query(
        `INSERT INTO appointments (
          id, client_id, barber_id, service_id, service_name, service_price,
          date, time, duration_minutes, status, is_walkin, booking_source, offer_expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', false, 'waiting_offer', $10)`,
        [
          holdId, candidate.client_id, barberId, service.id,
          service.name, service.price, date, time, service.duration_minutes, expiresAt,
        ]
      );

      // Atomic claim: only one offer per waiting entry
      const claim = await query(
        `UPDATE waiting_list
         SET status = 'offered', offer_sent_at = CURRENT_TIMESTAMP,
             offer_expires_at = $2, offered_appointment_id = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'waiting'`,
        [candidate.id, expiresAt, holdId]
      );
      if (claim.rowCount === 0) {
        // Someone else already claimed this entry — cancel our hold and continue
        await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [holdId]);
        continue;
      }

      // ⚡ Real-time: an offer was just made — the barber calendar and the
      // client's waiting-list screen update INSTANTLY (no waiting for a poll)
      try {
        const realtime = require('./realtime');
        realtime.emit(
          'waiting:offer',
          {
            type: 'offer',
            clientId: candidate.client_id,
            barberId,
            date,
            time: String(time).substring(0, 5),
          },
          // The offered client is the only client this concerns; the barber sees
          // the held slot appear on their calendar.
          { users: [candidate.client_id, barberId], roles: ['owner'] }
        );
      } catch (rtErr) {    log.warn(`Realtime emit failed: ${rtErr.message}`); }

      notifyUser(
        candidate.client_id,
        'waitinglist.offer.client',
        { time: String(time).substring(0, 5), date, window: OFFER_WINDOW_MIN },
        '/client/waiting-list'
      );
      log.info(`Offer sent to ${candidate.client_name} for ${date} ${time}`);
      return { clientId: candidate.client_id, appointmentId: holdId };
    }
    return null;
  } catch (error) {
    log.error(`offerNextWaitingClient error: ${error.message}`);
    return null;
  }
}

// =============================================
// MAIN TRIGGER — a slot just became free
// =============================================
async function processFreedSlot(barberId, date, time, cancelledServiceId, cancelledDuration, excludeClientId) {

  try {
    const slotStart = new Date(`${date}T${String(time).substring(0, 5)}`);
    if (isNaN(slotStart.getTime()) || slotStart.getTime() <= Date.now()) {
      log.info(`Freed slot: ${date} ${time} (barber ${barberId})`);
      return { mode: 'past' };
    }

    const open = await isShopOpenNow(barberId);
    if (!open) {
      log.info(`Shop closed — broadcasting to waiting clients`);
      await broadcastFreeSlot(barberId, date, time);
      return { mode: 'broadcast' };
    }

    // Mode 1 — walk-in bump first
    const bumped = await offerWalkInBump(barberId, date, time);
    if (bumped) { log.info(`Walk-in bump offered`); return { mode: 'walkin_prompt' }; }

    // Then sequential waiting-list offers
    const offered = await offerNextWaitingClient(barberId, date, time, cancelledServiceId, cancelledDuration, excludeClientId);
    if (offered) { log.info(`Waiting-list offer sent`); return { mode: 'offer' }; }

    log.info(`Slot open — no waiting clients`);

    return { mode: 'open' };
  } catch (error) {
    log.error(`processFreedSlot error: ${error.message}`);
    return { mode: 'error' };
  }
}

// =============================================
// CLIENT OFFER — ACCEPT
// =============================================
async function acceptOffer(waitingId, clientId) {
  const entryRes = await query(
    `SELECT w.*, a.barber_id, a.date, a.time, a.service_name, a.id as hold_id
     FROM waiting_list w
     LEFT JOIN appointments a ON a.id = w.offered_appointment_id
     WHERE w.id = $1 AND w.client_id = $2 AND w.status = 'offered'`,
    [waitingId, clientId]
  );
  const entry = entryRes.rows[0];
  if (!entry) return { ok: false, status: 404, error: 'Offer not found or already processed' };

  // Expiry check — same skip-after-2 treatment as the sweep: the client stays
  // on the waiting list (offer_count++), moved to the back after 2 expiries.
  if (entry.offer_expires_at && new Date(entry.offer_expires_at).getTime() < Date.now()) {
    await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [entry.hold_id]);
    const upd = await query(
      `UPDATE waiting_list SET status = 'expired', offer_count = offer_count + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 RETURNING offer_count`,
      [waitingId]
    );
    if (parseInt(upd.rows[0]?.offer_count || 0, 10) >= 2) {
      await query(`UPDATE waiting_list SET created_at = CURRENT_TIMESTAMP WHERE id = $1`, [waitingId]);
    }
    await query(
      `UPDATE waiting_list SET status = 'waiting', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'expired'`,
      [waitingId]
    );
    return { ok: false, status: 409, error: 'This offer has expired' };
  }

  // Credibility check — same rule as booking
  const goodStanding = await Credibility.hasGoodStanding(clientId);
  if (!goodStanding) {
    await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [entry.hold_id]);
    await query(
      `UPDATE waiting_list SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       WHERE client_id = $1 AND barber_id = $2 AND status IN ('waiting', 'offered')`,
      [clientId, entry.barber_id]
    );
    return { ok: false, status: 403, error: 'Your credibility score is below the minimum required to book appointments' };
  }

  // Atomic accept
  const acceptRes = await query(
    `UPDATE waiting_list SET status = 'accepted', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'offered'`,
    [waitingId]
  );
  if (acceptRes.rowCount === 0) return { ok: false, status: 409, error: 'This offer has already been processed' };

  const holdRes = await query(
    `UPDATE appointments SET status = 'confirmed', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'pending' AND booking_source = 'waiting_offer'`,
    [entry.hold_id]
  );
  if (holdRes.rowCount === 0) {
    await query(`UPDATE waiting_list SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [waitingId]);
    return { ok: false, status: 409, error: 'This slot is no longer available' };
  }

  // Expire the client's OTHER entries for the SAME barber and release their other holds
  await query(
    `UPDATE waiting_list SET status = 'expired', updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $1 AND barber_id = $2 AND status IN ('waiting', 'offered') AND id != $3`,
    [clientId, entry.barber_id, waitingId]
  );
  await query(
    `UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $1 AND booking_source = 'waiting_offer'
       AND status = 'pending' AND id != $2`,
    [clientId, entry.hold_id]
  );

  // SELF-BUMP: the client accepted an offer while already holding a same-day
  // appointment with this barber (allowed since the join-route change). Accepting
  // REPLACES the old appointment — e.g. moving from 15:30 to a freed 15:00 — and
  // the old slot frees up, so the engine refills it for the next client.
  // Client bookings start as 'pending' (until the barber confirms), so cover
  // both pending and confirmed; never touch offer/walk-in holds (already handled
  // above) and never the slot just accepted.
  const replaced = await query(
    `SELECT id, date, time, service_id, duration_minutes FROM appointments
     WHERE client_id = $1 AND barber_id = $2 AND date = $3
       AND status IN ('pending', 'confirmed')
       AND COALESCE(booking_source, '') NOT IN ('walkin_hold', 'waiting_offer')
       AND id != $4`,
    [clientId, entry.barber_id, entry.date, entry.hold_id]
  );
  for (const old of replaced.rows) {
    await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [old.id]);
    log.info(`Self-bump: replaced appointment ${String(old.time).substring(0,5)} with offer slot`);
    // The old slot now frees — cascade the refill (walk-in bump / next waiting client)
    await processFreedSlot(old.barber_id, localDateStr(old.date), String(old.time).substring(0, 5), old.service_id, old.duration_minutes, clientId).catch(() => {});
  }

  // The slot is now a real appointment — fire the real-time reminder check so
  // the client instantly gets any reminder whose window is already open
  // (e.g. accepting an offer 20 min before start triggers the 30m reminder).
  try {
    const { checkAppointmentReminderNow } = require('./reminderService');
    await checkAppointmentReminderNow(entry.hold_id);
  } catch (e) {
    log.warn(`Reminder after accept failed: ${e.message}`);
  }

  // Notifications
  const barberRes = await query('SELECT name FROM users WHERE id = $1', [entry.barber_id]);
  const barberName = barberRes.rows[0]?.name || 'Barber';
  notifyUser(
    clientId,
    'waitinglist.accepted.client',
    { time: String(entry.time).substring(0, 5), date: localDateStr(entry.date), service: entry.service_name },
    '/client/appointments'
  );
  notifyUser(
    entry.barber_id,
    'waitinglist.filled.barber',
    { time: String(entry.time).substring(0, 5), date: localDateStr(entry.date), barber: barberName },
    '/barber/calendar'
  );

  log.info(`Offer accepted: ${localDateStr(entry.date)} ${String(entry.time).substring(0,5)}`);
  return {
    ok: true,
    data: { appointment_id: entry.hold_id, date: localDateStr(entry.date), time: String(entry.time).substring(0, 5) },
    // Who the route's real-time emits concern (not part of the HTTP response).
    audience: { clientId, barberId: entry.barber_id, date: localDateStr(entry.date) },
  };
}

// =============================================
// CLIENT OFFER — DECLINE
// =============================================
async function declineOffer(waitingId, clientId) {
  const entryRes = await query(
    `SELECT w.*, a.id as hold_id, a.barber_id, a.date, a.time, a.service_id, a.duration_minutes
     FROM waiting_list w
     LEFT JOIN appointments a ON a.id = w.offered_appointment_id
     WHERE w.id = $1 AND w.client_id = $2 AND w.status = 'offered'`,
    [waitingId, clientId]
  );
  const entry = entryRes.rows[0];
  if (!entry) return { ok: false, status: 404, error: 'Offer not found or already processed' };

  const declineRes = await query(
    `UPDATE waiting_list SET status = 'declined', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'offered'`,
    [waitingId]
  );
  if (declineRes.rowCount === 0) return { ok: false, status: 409, error: 'This offer has already been processed' };

  await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [entry.hold_id]);

  // Move to the next client immediately
  await processFreedSlot(entry.barber_id, localDateStr(entry.date), String(entry.time).substring(0, 5), entry.service_id, entry.duration_minutes).catch(() => {});

  return { ok: true, audience: { clientId, barberId: entry.barber_id, date: localDateStr(entry.date) } };
}

// =============================================
// CLIENT OFFER — LEAVE
// =============================================
async function leaveWaitingList(waitingId, clientId) {
  const res = await query(
    `UPDATE waiting_list SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND client_id = $2 AND status IN ('waiting', 'offered')
     RETURNING id, offered_appointment_id, barber_id, preferred_date`,
    [waitingId, clientId]
  );
  if (res.rows.length === 0) return { ok: false, status: 404, error: 'Waiting list entry not found or already processed' };
  if (res.rows[0].offered_appointment_id) {
    await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [res.rows[0].offered_appointment_id]);
  }
  return {
    ok: true,
    audience: { clientId, barberId: res.rows[0].barber_id, date: localDateStr(res.rows[0].preferred_date) },
  };
}

// =============================================
// WALK-IN BUMP — BARBER ACCEPT
// =============================================
async function acceptWalkIn(holdId, barberId) {
  const holdRes = await query(
    `SELECT * FROM appointments WHERE id = $1 AND barber_id = $2
       AND booking_source = 'walkin_hold' AND status = 'pending'`,
    [holdId, barberId]
  );
  const hold = holdRes.rows[0];
  if (!hold) return { ok: false, status: 404, error: 'Walk-in prompt not found or already processed' };

  // The walk-in's original (later) appointment
  const original = await query(
    `SELECT * FROM appointments WHERE client_id = $1 AND id != $2 AND status = 'confirmed'
     ORDER BY time ASC LIMIT 1`,
    [hold.client_id, holdId]
  );

  await query(
    `UPDATE appointments SET status = 'confirmed', notes = NULL, offer_expires_at = NULL, updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [holdId]
  );

  if (original.rows.length > 0) {
    const old = original.rows[0];
    await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [old.id]);
    // Cascade: the walk-in's old slot now frees
    await processFreedSlot(old.barber_id, localDateStr(old.date), String(old.time).substring(0, 5), old.service_id, old.duration_minutes).catch(() => {});
  }

  log.info(`Walk-in bump accepted: ${holdId}`);
  return {
    ok: true,
    data: { appointment_id: holdId },
    audience: { clientId: hold.client_id, barberId, date: localDateStr(hold.date) },
  };
}

// =============================================
// WALK-IN BUMP — BARBER DECLINE
// =============================================
async function declineWalkIn(holdId, barberId) {
  const holdRes = await query(
    `SELECT * FROM appointments WHERE id = $1 AND barber_id = $2
       AND booking_source = 'walkin_hold' AND status = 'pending'`,
    [holdId, barberId]
  );
  const hold = holdRes.rows[0];
  if (!hold) return { ok: false, status: 404, error: 'Walk-in prompt not found or already processed' };

  await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [holdId]);

  // Continue the search → waiting list
  await processFreedSlot(hold.barber_id, localDateStr(hold.date), String(hold.time).substring(0, 5), hold.service_id, hold.duration_minutes).catch(() => {});
  return {
    ok: true,
    audience: { clientId: hold.client_id, barberId, date: localDateStr(hold.date) },
  };
}

// =============================================
// SWEEP (runs every minute with the reminder cron)
// =============================================
async function sweepExpiredOffers() {
  log.debug(`Sweep: checking for expired offers...`);
  try {
    // 1. Offers that have to be released. Two shapes, ONE rule: a client must
    //    never be left holding an offer they cannot use.
    //      a) ORPHANED — the hold appointment is gone, so nothing is holding the
    //         slot and there is no deadline left to wait for. `offered_appointment_id`
    //         is ON DELETE SET NULL, so deleting an appointment silently turns a
    //         live offer into this. The INNER JOIN this used to be made those
    //         rows invisible: they stayed status='offered' forever, and since
    //         candidate selection only looks at status='waiting', that client
    //         was quietly removed from the offering pool for good.
    //      b) EXPIRED — a real hold whose deadline has passed.
    const expired = await query(
      `SELECT w.id, w.client_id, w.offered_appointment_id,
              a.barber_id, a.date, a.time, a.service_id, a.duration_minutes
       FROM waiting_list w
       LEFT JOIN appointments a ON a.id = w.offered_appointment_id
       WHERE w.status = 'offered'
         AND (
           (
             a.id IS NULL
             AND (w.offer_expires_at IS NULL OR w.offer_expires_at < CURRENT_TIMESTAMP)
             AND w.updated_at < CURRENT_TIMESTAMP - INTERVAL '1 minute'
           )
           OR (
             a.id IS NOT NULL
             AND w.offer_expires_at IS NOT NULL
             AND w.offer_expires_at < CURRENT_TIMESTAMP
           )
         )`
    );
    if (expired.rows.length > 0)    for (const row of expired.rows) {
      // Only a real offer has a hold to cancel, a slot to refill and a time the
      // client could be told about. An orphaned row has none of those: release
      // it quietly rather than notifying about a slot that never existed.
      const hasHold = Boolean(row.offered_appointment_id);
      if (hasHold) {
        await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND status = 'pending'`, [row.offered_appointment_id]);
      }
      const upd = await query(
        `UPDATE waiting_list SET status = 'expired', offer_count = offer_count + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'offered' RETURNING offer_count`,
        [row.id]
      );
      if (upd.rows.length === 0) continue;
      const offerCount = parseInt(upd.rows[0].offer_count, 10);
      if (hasHold) {
        notifyUser(row.client_id, 'waitinglist.expired.client', { time: String(row.time).substring(0, 5) }, '/client/waiting-list');
      } else {
        // The hold is already gone and no deadline is being waited on. Put the
        // client back in the pool so the next freed slot can reach them; do not
        // count it against them as an ignored offer.
        await query(`UPDATE waiting_list SET offer_count = GREATEST(offer_count - 1, 0) WHERE id = $1`, [row.id]);
        log.info(`Released orphaned offer ${row.id} (hold appointment no longer exists) — client back in the pool`);
      }
      // Re-offer the slot to the NEXT candidate. The just-expired client is
      // still status='expired' here, so they can't be re-offered the same slot.
      if (hasHold) {
        await offerNextWaitingClient(row.barber_id, localDateStr(row.date), String(row.time).substring(0, 5), row.service_id, row.duration_minutes);
      }
      // Skip-after-2 (real): the client stays ON the waiting list — the expired
      // notification says "you stay on the waiting list". After 2 expiries in a
      // row they're moved to the back of the line so they can't block it. An
      // orphaned offer was never ignored, so it does not count as one.
      if (hasHold && offerCount >= 2) {
        await query(`UPDATE waiting_list SET created_at = CURRENT_TIMESTAMP WHERE id = $1`, [row.id]);
      }
      await query(
        `UPDATE waiting_list SET status = 'waiting', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'expired'`,
        [row.id]
      );
    }

    // 2. Expired walk-in prompts → treat as decline
    const expiredWalkins = await query(
      `SELECT * FROM appointments
       WHERE booking_source = 'walkin_hold' AND status = 'pending'
         AND offer_expires_at IS NOT NULL AND offer_expires_at < CURRENT_TIMESTAMP`
    );
    for (const hold of expiredWalkins.rows) {
      await query(`UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [hold.id]);
      await offerNextWaitingClient(hold.barber_id, localDateStr(hold.date), String(hold.time).substring(0, 5), hold.service_id, hold.duration_minutes);
    }

    // 3. Stale entries for past dates — "past" is the SHOP's date. The
    //    database session's CURRENT_DATE runs in UTC on the pooler, which is
    //    still yesterday for the first hour after shop midnight; the cutoff is
    //    passed in from the same shop-local clock everything else uses.
    await query(
      `UPDATE waiting_list SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       WHERE status = 'waiting' AND preferred_date < $1`,
      [localTodayStr()]
    );

    // 3b. Clients already served (or whose own appointment time fully passed):
    // expire their waiting entries so they're never offered a SECOND slot that
    // day. This is the self-bump safety net — a client who already got his
    // haircut (or no-showed, or whose confirmed/pending appointment is over)
    // must not stay in the queue. Self-bump clients with a REAL upcoming
    // appointment are untouched (their offer path still works), and rows with
    // an active offer (status='offered') are never yanked mid-decision — the
    // offer window + steps 1/6/7 clean those up.
    const servedRows = await query(
      `SELECT w.id, a.status AS appt_status, a.date AS appt_date, a.time AS appt_time, a.duration_minutes
       FROM waiting_list w
       JOIN appointments a
         ON a.client_id = w.client_id AND a.barber_id = w.barber_id AND a.date = w.preferred_date
       WHERE w.status = 'waiting'
         AND a.status IN ('pending', 'confirmed', 'completed')`
    );
    const servedNow = Date.now();
    for (const row of servedRows.rows) {
      let done = row.appt_status === 'completed';
      if (!done) {
        const start = new Date(`${localDateStr(row.appt_date)}T${String(row.appt_time).substring(0, 5)}`);
        if (!isNaN(start.getTime())) {
          done = start.getTime() + (row.duration_minutes || 30) * 60 * 1000 <= servedNow;
        }
      }
      if (done) {
        await query(
          `UPDATE waiting_list SET status = 'expired', updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND status = 'waiting'`,
          [row.id]
        );
      }
    }

    // 4. Barber time-off on the preferred date
    await query(
      `UPDATE waiting_list w SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       FROM barber_time_off t
       WHERE t.barber_id = w.barber_id AND t.date = w.preferred_date AND w.status = 'waiting'`
    );

    // 5. Barber deactivated
    await query(
      `UPDATE waiting_list w SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       FROM users u
       WHERE u.id = w.barber_id AND u.is_active = false AND w.status IN ('waiting', 'offered')`
    );

    // 6. Offered rows whose hold vanished (orphaned → re-offer at the real slot)
    const orphans = await query(
      `SELECT w.*, a.date as hold_date, a.time as hold_time, a.service_id as hold_service, a.duration_minutes as hold_duration
       FROM waiting_list w
       LEFT JOIN appointments a ON a.id = w.offered_appointment_id
       WHERE w.status = 'offered' AND (a.id IS NULL OR a.status = 'cancelled')`
    );
    for (const row of orphans.rows) {
      await query(`UPDATE waiting_list SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND status = 'offered'`, [row.id]);
      if (!row.hold_date || !row.hold_time) continue;
      await offerNextWaitingClient(
        row.barber_id,
        localDateStr(row.hold_date),
        String(row.hold_time).substring(0, 5),
        row.hold_service || row.service_id,
        row.hold_duration || row.duration_minutes
      );
    }

    // 7. Orphan holds (waiting_offer) without an offered row → cancel
    await query(
      `UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE booking_source = 'waiting_offer' AND status = 'pending'
         AND NOT EXISTS (
           SELECT 1 FROM waiting_list w
           WHERE w.offered_appointment_id = appointments.id AND w.status = 'offered'
         )`
    );
  } catch (error) {
    log.error(`sweepExpiredOffers error: ${error.message}`);
  }
}

module.exports = {
  HOLD_SOURCES,
  processFreedSlot,
  offerNextWaitingClient,
  offerWalkInBump,
  broadcastFreeSlot,
  acceptOffer,
  declineOffer,
  leaveWaitingList,
  acceptWalkIn,
  declineWalkIn,
  sweepExpiredOffers,
  isShopOpenNow,
  computeFreeGap,
  queueClientIds,
};
