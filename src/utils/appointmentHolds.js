// src/utils/appointmentHolds.js
// The ONE definition of what counts as an unanswered offer hold.
//
// A waiting-list offer and a walk-in bump prompt are both stored as real rows in
// `appointments`, marked with `booking_source`:
//
//   waiting_offer — a freed slot held for a client who is deciding (client accepts)
//   walkin_hold   — a freed earlier slot held for a walk-in already in the shop
//                   (the BARBER accepts, which moves the walk-in forward)
//
// Such a row is a HOLD only while it is still waiting for that answer. Once it is
// accepted the row becomes the person's actual appointment — status 'confirmed' —
// and it KEEPS its booking_source as the record of where it came from.
//
// That last part is the trap. Four different places in the API used to test only
// `booking_source`, so an accepted offer could never be cancelled, completed or
// marked as a no-show: the barber's day filled up with appointments that refused
// to close, and loyalty/credibility were never awarded for them. `reminderService`
// had the rule right (and its comment even spelled out why), while the routes did
// not — which is exactly what happens when the same rule is written out twice.
// Everything now asks this module instead of re-implementing it.

const HOLD_SOURCES = ['walkin_hold', 'waiting_offer'];
const HOLD_STATUSES = ['pending', 'hold'];

/**
 * True while the row is still an offer nobody has answered.
 * @param {{ booking_source?: string|null, status?: string|null }} appointment
 */
function isActiveHold(appointment) {
  if (!appointment) return false;
  return (
    HOLD_SOURCES.includes(appointment.booking_source) &&
    HOLD_STATUSES.includes(appointment.status)
  );
}

/**
 * SQL fragment for the same rule, for queries that must ignore unanswered holds
 * (the waiting-list engine's "what is really on the books" questions). Expects
 * the appointments table to be aliased as `a` unless another alias is given.
 */
function notAnActiveHoldSql(alias = 'a') {
  return `NOT (COALESCE(${alias}.booking_source, '') IN ('${HOLD_SOURCES.join("', '")}')` +
    ` AND ${alias}.status IN ('${HOLD_STATUSES.join("', '")}'))`;
}

module.exports = { HOLD_SOURCES, HOLD_STATUSES, isActiveHold, notAnActiveHoldSql };
