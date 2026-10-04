// src/services/rescheduleService.js
// Reschedule proposals — a barber's new time is offered, not imposed.
//
// Moving an appointment used to be silent and unilateral: the row's time
// changed, the status fell back to 'pending', and the client found out by
// turning up at the old time. A proposal keeps the client's commitment intact
// until they answer:
//
//   - the agreed slot stays in `date`/`time`, so the appointment never moves
//     on its own;
//   - the proposed slot is HELD (see `bookedRanges`, used by the booking and
//     availability checks) so the time being offered cannot be sold twice;
//   - the client is notified with Accept / Decline and a deadline;
//   - accepting, declining, withdrawing and expiring all either move the
//     appointment deliberately or leave it exactly where it was.
//
// A client moving their OWN appointment is not a proposal — they are the one
// whose commitment it is — so that path applies immediately and tells the
// barber instead.

const { query } = require('../config/database');
const { notifyUser } = require('./notify');
const realtime = require('./realtime');
const { localDateStr } = require('../utils/date');
const { isSlotConflict } = require('../utils/dbErrors');
const { createLogger } = require('../utils/logger');

const log = createLogger('RESCHED');

// How long the client has to answer, measured from now: never less than half
// an hour (a proposal for a slot ten minutes away still needs a moment), never
// more than a day (a proposal must not sit on a slot for a week).
const MIN_WINDOW_MS = 30 * 60 * 1000;
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;

function timeToMinutes(value) {
  if (!value) return 0;
  const [hours, minutes] = String(value).split(':').map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}

const clock = (value) => (value ? String(value).substring(0, 5) : '');

/**
 * When a proposal stops holding its slot.
 */
function proposalExpiry(date, time) {
  const start = new Date(`${localDateStr(date)}T${clock(time)}:00`);
  const window = start.getTime() - Date.now();
  return new Date(Date.now() + Math.min(Math.max(window, MIN_WINDOW_MS), MAX_WINDOW_MS));
}

/**
 * Everything occupying a barber's day: real appointments AND the slots that
 * live proposals are holding.
 *
 * Both the booking checks and the free-tick lookup go through this, which is
 * what makes a proposal a hold rather than a note. `excludeAppointmentId` is
 * the appointment being moved or answered — it must not block itself.
 */
async function bookedRanges(barberId, date, excludeAppointmentId = null) {
  const day = localDateStr(date);
  const params = [barberId, day];
  let exclude = '';
  if (excludeAppointmentId) {
    params.push(excludeAppointmentId);
    exclude = ' AND id != $3';
  }

  const result = await query(
    `SELECT date, time, duration_minutes, proposed_date, proposed_time
       FROM appointments
      WHERE barber_id = $1
        AND status != 'cancelled'
        AND (
          date = $2
          OR (proposed_date = $2 AND proposed_time IS NOT NULL
              AND (proposal_expires_at IS NULL OR proposal_expires_at > CURRENT_TIMESTAMP))
        )
        ${exclude}`,
    params
  );

  const ranges = [];
  for (const row of result.rows) {
    const duration = Number(row.duration_minutes) || 30;
    if (localDateStr(row.date) === day) {
      const start = timeToMinutes(row.time);
      ranges.push({ start, end: start + duration, kind: 'appointment' });
    }
    if (row.proposed_time && localDateStr(row.proposed_date) === day) {
      const start = timeToMinutes(row.proposed_time);
      ranges.push({ start, end: start + duration, kind: 'proposal' });
    }
  }
  return ranges;
}

/** The appointment plus the names the notification copy needs. */
async function loadAppointment(id) {
  const result = await query(
    `SELECT a.*,
            u1.name AS client_name, u1.locale AS client_locale,
            u2.name AS barber_name
       FROM appointments a
       LEFT JOIN users u1 ON a.client_id = u1.id
       LEFT JOIN users u2 ON a.barber_id = u2.id
      WHERE a.id = $1`,
    [id]
  );
  return result.rows[0] || null;
}

const hasLiveProposal = (appointment) =>
  Boolean(appointment?.proposed_time) &&
  (!appointment.proposal_expires_at || new Date(appointment.proposal_expires_at).getTime() > Date.now());

function emitChange(appointment, type) {
  try {
    realtime.emit(
      'appointment:changed',
      {
        type,
        appointmentId: appointment.id,
        barberId: appointment.barber_id,
        clientId: appointment.client_id,
      },
      // A proposed move concerns the two people who have to agree on it, plus
      // the owner console.
      { users: [appointment.client_id, appointment.barber_id], roles: ['owner'] }
    );
  } catch (err) {
    console.error('❌ Realtime emit failed (reschedule proposal):', err.message);
  }
}

/**
 * The proposal already on this appointment, as the pair a repeat has to match.
 * Null when there is none, or when its deadline has passed (an expired hold is
 * not a proposal, so offering that slot again would be real news).
 */
function heldProposal(appointment) {
  if (!hasLiveProposal(appointment)) return null;
  return {
    date: localDateStr(appointment.proposed_date),
    time: clock(appointment.proposed_time),
  };
}

/**
 * Offer `date`/`time` to the client in place of the appointment's own slot.
 *
 * IDEMPOTENT BY TARGET. Offering the slot that is already on the table is not
 * news, and this route is easy to reach twice with one intent: the same drag
 * repeated, a client retry, a proxy replaying the PUT, a double tap that sends
 * two requests at once. Every arrival used to rewrite the row AND notify the
 * client, so a single move produced two identical "your barber suggests…"
 * messages — the second one seconds later, long enough to read as a separate
 * offer. The hold is already in place and the deadline has not passed, so the
 * honest answer is the proposal that exists, not a second one.
 *
 * A *different* target is a real new offer and still goes out, which is how a
 * barber changes their mind before the client answers.
 *
 * Returns the proposal to send to the client, or null when the appointment is
 * no longer there to offer anything for.
 */
async function createProposal(appointment, date, time, proposedBy) {
  const expiresAt = proposalExpiry(date, time);

  // ONE STATEMENT, so two requests racing on the same gesture cannot both
  // believe they are the first: the row is written only when it is not already
  // offering exactly this slot. `rowCount === 0` is therefore not an error, it
  // is the repeat.
  const written = await query(
    `UPDATE appointments
        SET proposed_date = $1, proposed_time = $2, proposal_expires_at = $3,
            proposal_by = $4, updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
        AND NOT (
          proposed_date = $1
          AND proposed_time = $2
          AND proposal_expires_at IS NOT NULL
          AND proposal_expires_at > CURRENT_TIMESTAMP
        )
      RETURNING proposed_date, proposed_time, proposal_expires_at`,
    [date, time, expiresAt, proposedBy || null, appointment.id]
  );

  if (written.rowCount === 0) {
    // Nothing was written, so this exact offer is already on the table. Answer
    // with it — and above all do NOT notify again, which is what used to turn
    // one move into two identical "your barber suggests…" messages.
    const current = await loadAppointment(appointment.id);
    const held = heldProposal(current);

    if (held) {
      log.info(
        `Proposal unchanged: ${appointment.id} already offers ${held.time} on ${held.date} (repeat ignored)`
      );
      return {
        proposed_date: held.date,
        proposed_time: held.time,
        proposal_expires_at: new Date(current.proposal_expires_at).toISOString(),
        unchanged: true,
      };
    }

    // The appointment went away (deleted, cancelled) between the route's read
    // and this write, so there is nothing left to offer.
    log.warn(`Proposal skipped: ${appointment.id} is no longer reschedulable`);
    return null;
  }

  const stored = written.rows[0];

  notifyUser(
    appointment.client_id,
    'appointment.reschedule.proposed.client',
    {
      barber: appointment.barber_name || 'your barber',
      service: appointment.service_name,
      date: localDateStr(date),
      time: clock(time),
    },
    '/client/appointments'
  ).catch((err) => console.error('Proposal notification failed:', err.message));

  emitChange(appointment, 'proposed');

  log.info(`Proposal: ${appointment.id} ${clock(appointment.time)} → ${clock(time)} on ${localDateStr(date)} (expires ${expiresAt.toISOString()})`);

  // Read back from the row that was actually written, so what the client
  // receives is the stored offer rather than a second calculation of it.
  return {
    proposed_date: localDateStr(stored.proposed_date),
    proposed_time: clock(stored.proposed_time),
    proposal_expires_at: new Date(stored.proposal_expires_at).toISOString(),
  };
}

function clearProposal(id) {
  return query(
    `UPDATE appointments
        SET proposed_date = NULL, proposed_time = NULL,
            proposal_expires_at = NULL, proposal_by = NULL,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $1`,
    [id]
  );
}

/**
 * Apply the client's answer. Returns `{ ok, status, error }` so the route can
 * report a refusal in the API's own words (already translated on the client).
 */
async function respondToProposal(appointment, accept) {
  if (!hasLiveProposal(appointment)) {
    return { ok: false, status: 409, error: 'This time proposal is no longer open' };
  }

  if (!accept) {
    await clearProposal(appointment.id);
    notifyUser(
      appointment.barber_id,
      'appointment.reschedule.declined.barber',
      {
        client: appointment.client_name || 'Your client',
        service: appointment.service_name,
        date: localDateStr(appointment.date),
        time: clock(appointment.time),
      },
      '/barber/dashboard'
    ).catch((err) => console.error('Decline notification failed:', err.message));

    emitChange(appointment, 'proposal_declined');
    return { ok: true };
  }

  // Accept. The slot was held for the client, but a hold is a promise, not a
  // guarantee: re-check it under the same rules the booking path uses before
  // anything moves.
  const proposedDate = localDateStr(appointment.proposed_date);
  const proposedTime = clock(appointment.proposed_time);

  const runs = await bookedRanges(appointment.barber_id, proposedDate, appointment.id);
  const start = timeToMinutes(proposedTime);
  const end = start + (Number(appointment.duration_minutes) || 30);
  if (runs.some((range) => start < range.end && end > range.start)) {
    await clearProposal(appointment.id);
    emitChange(appointment, 'proposal_lost');
    return { ok: false, status: 409, error: 'This time slot is already booked' };
  }

  const proposedStart = new Date(`${proposedDate}T${proposedTime}:00`);
  if (proposedStart.getTime() < Date.now()) {
    await clearProposal(appointment.id);
    emitChange(appointment, 'proposal_lost');
    return { ok: false, status: 409, error: 'Cannot reschedule to a past time' };
  }

  const previousDate = localDateStr(appointment.date);
  const previousTime = clock(appointment.time);

  try {
    // Guarded against a stale proposal: if it was withdrawn, replaced, expired
    // or cleared — or the row was cancelled/completed — while this request
    // waited (including across a deadlock retry), the write must affect nothing
    // rather than apply consent that no longer exists. The WHERE is evaluated
    // atomically at write time, and zero rows is answered exactly like a lost
    // proposal: release nothing, tell the screens, 409.
    const moved = await query(
      `UPDATE appointments
          SET date = $1, time = $2, status = 'pending',
              proposed_date = NULL, proposed_time = NULL,
              proposal_expires_at = NULL, proposal_by = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
          AND proposed_date = $4
          AND proposed_time = $5
          AND status NOT IN ('cancelled', 'completed')
          AND (proposal_expires_at IS NULL OR proposal_expires_at > CURRENT_TIMESTAMP)`,
      [proposedDate, proposedTime, appointment.id, proposedDate, proposedTime]
    );
    if (moved.rowCount === 0) {
      await clearProposal(appointment.id);
      emitChange(appointment, 'proposal_lost');
      log.warn(`Proposal changed before the accept landed: ${appointment.id} stays at ${previousTime}`);
      return { ok: false, status: 409, error: 'This time proposal is no longer open' };
    }
  } catch (err) {
    // The re-check above READS; the write is what decides. A direct booking or
    // a waiting-list hold can commit inside that window, and the database's
    // overlap constraint then refuses the move. Losing that race must leave the
    // client exactly where losing the pre-check leaves them: the proposal is
    // dead (the slot is gone), so release it, tell the screens, and answer with
    // the same 409. Anything else is still a real error.
    if (!isSlotConflict(err)) throw err;
    await clearProposal(appointment.id);
    emitChange(appointment, 'proposal_lost');
    log.warn(`Proposal lost the slot race: ${appointment.id} stays at ${previousTime}`);
    return { ok: false, status: 409, error: 'This time slot is already booked' };
  }

  // The client let go of the old slot by accepting, so it is now free — hand it
  // to the waiting list, exactly as a plain reschedule does.
  try {
    const { processFreedSlot } = require('./waitingListService');
    await processFreedSlot(
      appointment.barber_id,
      previousDate,
      previousTime,
      appointment.service_id,
      appointment.duration_minutes,
      appointment.client_id
    );
  } catch (err) {
    console.error('❌ Waiting-list refill after accepted proposal failed:', err.message);
  }

  notifyUser(
    appointment.barber_id,
    'appointment.reschedule.accepted.barber',
    {
      client: appointment.client_name || 'Your client',
      service: appointment.service_name,
      date: proposedDate,
      time: proposedTime,
    },
    '/barber/dashboard'
  ).catch((err) => console.error('Accept notification failed:', err.message));

  emitChange(appointment, 'proposal_accepted');
  log.info(`Proposal accepted: ${appointment.id} → ${proposedTime} on ${proposedDate}`);

  return { ok: true };
}

/** The barber changes their mind before the client answers. */
async function withdrawProposal(appointment) {
  await clearProposal(appointment.id);
  emitChange(appointment, 'proposal_withdrawn');
}

/**
 * Proposals nobody answered. Runs on the same minute-by-minute sweep as the
 * waiting-list offers: the hold is released and the barber is told, so the slot
 * goes back on sale instead of quietly dying.
 */
async function sweepExpiredProposals() {
  try {
    const expired = await query(
      `SELECT id, barber_id, client_id, date, time, service_name, client_name
         FROM (
           SELECT a.id, a.barber_id, a.client_id, a.date, a.time, a.service_name, u.name AS client_name
             FROM appointments a
             LEFT JOIN users u ON u.id = a.client_id
            WHERE a.proposed_time IS NOT NULL
              AND a.proposal_expires_at IS NOT NULL
              AND a.proposal_expires_at < CURRENT_TIMESTAMP
              AND a.status != 'cancelled'
         ) AS due`
    );

    for (const row of expired.rows) {
      await clearProposal(row.id);
      notifyUser(
        row.barber_id,
        'appointment.reschedule.expired.barber',
        {
          client: row.client_name || 'Your client',
          service: row.service_name,
          date: localDateStr(row.date),
          time: clock(row.time),
        },
        '/barber/dashboard'
      ).catch((err) => console.error('Expiry notification failed:', err.message));
      emitChange(row, 'proposal_expired');
      log.info(`Proposal expired unanswered: ${row.id} (client ${row.client_id})`);
    }

    // Housekeeping: a proposal on an appointment that is already finished or
    // cancelled is dead weight — nothing should ever be waiting on it.
    await query(
      `UPDATE appointments
          SET proposed_date = NULL, proposed_time = NULL,
              proposal_expires_at = NULL, proposal_by = NULL
        WHERE proposed_time IS NOT NULL
          AND status IN ('cancelled', 'completed')`
    );

    return expired.rows.length;
  } catch (error) {
    console.error('Proposal sweep error:', error.message);
    return 0;
  }
}

module.exports = {
  bookedRanges,
  loadAppointment,
  hasLiveProposal,
  createProposal,
  respondToProposal,
  withdrawProposal,
  sweepExpiredProposals,
  proposalExpiry,
  MIN_WINDOW_MS,
  MAX_WINDOW_MS,
};
