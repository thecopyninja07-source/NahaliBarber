// src/services/reminderService.js
// Appointment reminder service - 24h, 2h, 30m before appointments

const { query } = require('../config/database');
const { localDateStr, localTodayStr } = require('../utils/date');
const Credibility = require('../models/Credibility');
const { notifyUser } = require('./notify');
const { createLogger } = require('../utils/logger');
const { isActiveHold, notAnActiveHoldSql } = require('../utils/appointmentHolds');
const log = createLogger('REMIND');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// =============================================
// BARBER HEADS-UP + CHECK-IN PROMPT
//  - ~5 min before start  → "appointment in 5 minutes" heads-up (barber_notified_at)
//  - at start (0..30 min)  → ask the barber whether the client showed up (check_in_sent_at)
// Each is only fired once per appointment (tracked in the DB).
// =============================================
async function sendCheckInPrompts() {
  try {
    const today = localTodayStr();
    const now = new Date();

    const result = await query(
      `SELECT a.*,
              u1.id as client_id, u1.name as client_name,
              u2.id as barber_id, u2.name as barber_name
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       WHERE a.date = $1
         AND a.status IN ('pending', 'confirmed')
         AND COALESCE(a.is_walkin, false) = false
         AND ${notAnActiveHoldSql('a')}`,
      [today]
    );

    let headsUp = 0;
    let prompted = 0;

    for (const appt of result.rows) {
      const startDateTime = new Date(`${localDateStr(appt.date)}T${String(appt.time).substring(0, 5)}`);
      if (isNaN(startDateTime.getTime())) continue;
      const msUntil = startDateTime.getTime() - now.getTime();

      // --- Barber heads-up ~5 minutes before start ---
      if (!appt.barber_notified_at && msUntil >= 2 * MIN && msUntil <= 8 * MIN) {
        await query(
          `UPDATE appointments SET barber_notified_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [appt.id]
        );
        notifyUser(
          appt.barber_id,
          'reminder.barber.5m',
          { client: appt.client_name || 'the client', service: appt.service_name, time: String(appt.time).substring(0, 5) },
          '/barber/calendar'
        );
        headsUp++;
      }

      // --- Check-in prompt once the slot has started (0..30 min after) ---
      if (!appt.check_in_sent_at && msUntil >= -30 * MIN && msUntil <= 0) {
        await query(
          `UPDATE appointments SET check_in_sent_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [appt.id]
        );
        notifyUser(
          appt.barber_id,
          'checkin.barber',
          { client: appt.client_name || 'the client', service: appt.service_name, time: String(appt.time).substring(0, 5) },
          '/barber/calendar'
        );
        prompted++;
      }
    }

    if (headsUp > 0) log.info(`Heads-ups: ${headsUp}`);
    if (prompted > 0) log.info(`Check-ins: ${prompted}`);
  } catch (error) {
    console.error('Check-in prompt error:', error.message);
  }
}

// =============================================
// STALE-APPOINTMENT SWEEP (fallback closer)
//
// A past appointment nobody closed used to sit there forever. The sweep only
// looked at `status = 'confirmed' AND check_in_sent_at IS NOT NULL`, and the
// check-in prompt is fired in a 30-minute window after the start — so if the
// process was down, the cron was silent, or the host clock was off, the prompt
// never went out and the row could never close. The audit found 30 confirmed
// and 32 pending appointments stranded exactly that way, not one of them
// prompted.
//
// Closing no longer depends on the prompt:
//
//   confirmed + the barber WAS asked (check_in_sent_at set) and never answered
//     → the client is held to it: cancelled, no-show penalty, notified
//       (unchanged from before).
//   confirmed + never asked → no evidence the client missed anything, so the
//     row is closed silently: no penalty, no notification. That also covers
//     walk-ins, which are never prompted by design.
//   pending (the barber never confirmed it) → closed silently.
//
// Unanswered offers are NOT here: they are holds, not bookings, and the offer
// sweep owns them (utils/appointmentHolds.js).
//
// Oldest-first, in bounded batches: after a long outage the backlog drains
// over a few ticks instead of one huge pass.
// =============================================
const STALE_AFTER_END_MS = 30 * 60 * 1000; // grace after the slot ends
const STALE_BATCH = 200;

async function sweepMissedAppointments() {
  try {
    const today = localTodayStr();

    const result = await query(
      `SELECT a.*, u1.id as client_id
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       WHERE a.status IN ('pending', 'confirmed')
         AND a.date <= $1
         AND ${notAnActiveHoldSql('a')}
       ORDER BY a.date ASC, a.time ASC
       LIMIT ${STALE_BATCH}`,
      [today]
    );

    let closed = 0;
    let penalized = 0;

    for (const appt of result.rows) {
      const endDateTime = new Date(`${localDateStr(appt.date)}T${String(appt.time).substring(0, 5)}`);
      if (isNaN(endDateTime.getTime())) continue;
      endDateTime.setMinutes(endDateTime.getMinutes() + (appt.duration_minutes || 30));

      // Grace period: only close an appointment that ended 30+ minutes ago.
      if (endDateTime.getTime() >= Date.now() - STALE_AFTER_END_MS) continue;

      // Was the barber ever asked whether this client showed up? Only then is
      // "the client missed it" a fact rather than an assumption.
      const wasPrompted = appt.status === 'confirmed' && Boolean(appt.check_in_sent_at);

      await query(
        `UPDATE appointments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [appt.id]
      );

      if (wasPrompted) {
        await Credibility.recordNoShow(appt.client_id);

        // Let the client know their missed appointment affected their credibility (localized)
        const { notifyUser } = require('../services/notify');
        notifyUser(
          appt.client_id,
          'noshow.sweep.client',
          { service: appt.service_name },
          '/client/appointments'
        );
        penalized++;
      }
      closed++;
    }

    if (closed > 0) log.info(`Stale closed: ${closed} (${penalized} no-show${penalized === 1 ? '' : 's'})`);
  } catch (error) {
    console.error('Stale sweep error:', error.message);
  }
}

// =============================================
// MAIN REMINDER FUNCTION
// =============================================
async function sendReminders() {
  log.debug('Checking reminders...');

  try {
    await sendCheckInPrompts();
    await sweepMissedAppointments();

    const now = new Date();
    const today = localTodayStr();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = localDateStr(tomorrow);

    // Get appointments for today and tomorrow (for 24h reminder)
    const result = await query(
      `SELECT a.*, 
              u1.name as client_name, u1.id as client_id,
              u2.name as barber_name, u2.id as barber_id
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       WHERE (a.date = $1 OR a.date = $2)
         AND a.status NOT IN ('cancelled', 'completed')
         AND ${notAnActiveHoldSql('a')}`,
      [today, tomorrowStr]
    );

    if (result.rows.length === 0) return;

    let sent = 0;

    for (const appt of result.rows) {
      const { sent: s } = await sendDueClientReminders(appt, now, today, tomorrowStr);
      sent += s;
    }

    log.info(`Reminders: ${result.rows.length} checked, ${sent} sent`);
  } catch (error) {
    console.error('Reminder error:', error.message);
  }
}

// =============================================
// CLIENT REMINDER EVALUATOR
// Checks ONE appointment against every reminder window
// (24h / 2h / 1h / 30m / 15m / 5m) and sends whichever are due right now.
// Dedup via the reminders_sent tag list — each fires exactly once.
// Shared by the cron loop AND the real-time booking check.
// =============================================
async function sendDueClientReminders(appt, now, today, tomorrowStr) {
  // Walk-ins are created by the barber while the client is already in the
  // shop — no reminder needed.
  if (appt.is_walkin) {
    return { sent: 0, tags: [] };
  }

  // An unanswered hold is not a real booking — the client hasn't accepted yet.
  // Once accepted (status 'confirmed'), the offer BECOMES a real appointment and
  // the client must receive reminders like any other booking (see
  // utils/appointmentHolds.js — this is the rule the routes had got wrong).
  if (isActiveHold(appt)) {
    return { sent: 0, tags: [] };
  }

  // pg returns DATE columns as JS Date objects — always compare via localDateStr
  const apptDate = localDateStr(appt.date);
  const startDateTime = new Date(`${apptDate}T${String(appt.time).substring(0, 5)}`);
  if (isNaN(startDateTime.getTime())) return { sent: 0, tags: [] };
  const msUntil = startDateTime.getTime() - now.getTime();
  if (msUntil <= 0) return { sent: 0, tags: [] }; // appointment already started

  const timeStr = String(appt.time).substring(0, 5);
  const params = { service: appt.service_name, barber: appt.barber_name, time: timeStr };

  // Tags already sent for this appointment (dedup)
  const sentTags = new Set((appt.reminders_sent || '').split(',').filter(Boolean));

  // Atomic claim: only records the tag if it isn't already stored (exact,
  // delimiter-safe match). Closes the tiny race between the real-time booking
  // check and the 1-minute cron — returns false if another run already sent it.
  const markSent = async (tag) => {
    const result = await query(
      `UPDATE appointments
       SET reminders_sent = CASE
             WHEN reminders_sent IS NULL OR reminders_sent = '' THEN $2
             ELSE reminders_sent || ',' || $2
           END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND (reminders_sent IS NULL OR reminders_sent = ''
              OR position(',' || $2 || ',' IN ',' || reminders_sent || ',') = 0)`,
      [appt.id, tag]
    );
    if (result.rowCount > 0) sentTags.add(tag);
    return result.rowCount > 0;
  };

  let sent = 0;
  const tags = [];

  const windows = [
    // 24h — tomorrow's appointments, ~24h before start
    { tag: '24h', key: 'reminder.24h', due: () => apptDate === tomorrowStr && msUntil > 23 * HOUR && msUntil <= 25 * HOUR },
    // 2h
    { tag: '2h', key: 'reminder.2h', due: () => apptDate === today && msUntil > 110 * MIN && msUntil <= 125 * MIN },
    // 1h
    { tag: '1h', key: 'reminder.1h', due: () => apptDate === today && msUntil > 50 * MIN && msUntil <= 65 * MIN },
    // 30m
    { tag: '30m', key: 'reminder.30m', due: () => apptDate === today && msUntil > 20 * MIN && msUntil <= 35 * MIN },
    // 15m
    { tag: '15m', key: 'reminder.15m', due: () => apptDate === today && msUntil > 10 * MIN && msUntil <= 20 * MIN },
    // 5m
    { tag: '5m', key: 'reminder.5m', due: () => apptDate === today && msUntil > 2 * MIN && msUntil <= 10 * MIN },
  ];

  for (const w of windows) {
    if (sentTags.has(w.tag) || !w.due()) continue;
    const claimed = await markSent(w.tag);
    if (!claimed) continue; // already sent by another run — skip
    await notifyUser(appt.client_id, w.key, params, '/client/appointments');
    log.debug(`Sent: ${w.tag} → ${appt.client_name} for ${timeStr}`);
    sent++;
    tags.push(w.tag);
  }

  return { sent, tags };
}

// =============================================
// REAL-TIME REMINDER (called right after an appointment is booked)
// Immediately evaluates a freshly created appointment against all reminder
// windows and sends any that are due NOW — e.g. a client who books an
// appointment 15 minutes from now gets the 15m reminder instantly, no
// waiting for the cron.
// =============================================
async function checkAppointmentReminderNow(apptId) {
  try {
    const result = await query(
      `SELECT a.*, 
              u1.name as client_name, u1.id as client_id,
              u2.name as barber_name, u2.id as barber_id
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
       WHERE a.id = $1`,
      [apptId]
    );
    if (result.rows.length === 0) return false;
    const appt = result.rows[0];
    if (['cancelled', 'completed'].includes(appt.status)) return false;

    const now = new Date();
    const today = localTodayStr();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = localDateStr(tomorrow);

    const { sent, tags } = await sendDueClientReminders(appt, now, today, tomorrowStr);
    if (sent > 0) {
      log.info(`Real-time reminders: ${tags.join(', ')} (appt ${apptId})`);
    }
    return sent > 0;
  } catch (error) {
    console.error('Real-time reminder error:', error.message);
    return false;
  }
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  sendReminders,
  sendCheckInPrompts,
  sweepMissedAppointments,
  checkAppointmentReminderNow,
};