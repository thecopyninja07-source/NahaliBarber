// src/utils/appointmentTiming.js
// The ONE definition of when a booked slot begins — and the rule about what
// may happen before it does.
//
//   completed — the client was served. True from the moment the slot begins;
//               the barber taps whenever the client is actually done, whether
//               that is a few minutes into the slot or after it.
//   no-show   — the client never came. Cannot be answered truthfully before
//               the slot itself, so the same moment is the earliest either.
//
// The status routes used to trust the caller for that. A mis-tap (or a stale
// screen) could mark an appointment eleven days away as completed — awarding
// credibility and loyalty points for a haircut that had not happened — or as a
// no-show, taking 15 credibility points off a client who was simply booked for
// later. Both routes now ask this module instead of doing their own date math.
//
// The start is built from `date` + `time` as the API's wall-clock reading of
// shop time — the same construction `Credibility.getCancellationType` uses, and
// the classifier now takes it from here too, so "has this appointment started?"
// can never be answered two different ways.

const { localDateStr } = require('./date');

/**
 * The instant the slot begins, in epoch milliseconds.
 *
 * `date` may be 'YYYY-MM-DD' or a JS Date (pg hands a DATE back as local
 * midnight); `time` is 'HH:MM' or 'HH:MM:SS' as the TIME column returns it.
 *
 * @returns {number|null} null when the pair is not a usable date/time.
 */
function appointmentStartMs(date, time) {
  const day = localDateStr(date);
  const match = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  if (!day || !match) return null;
  const hh = String(match[1]).padStart(2, '0');
  const ms = new Date(`${day}T${hh}:${match[2]}:00`).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Has the appointment begun? Callers must refuse the action when this is
 * false — an unreadable date/time is not a licence to write, so this fails
 * closed.
 *
 * @param {string|Date} date
 * @param {string} time
 * @param {number} [now] epoch ms, injectable for tests
 */
function hasAppointmentStarted(date, time, now = Date.now()) {
  const start = appointmentStartMs(date, time);
  return start !== null && now >= start;
}

module.exports = {
  appointmentStartMs,
  hasAppointmentStarted,
};
