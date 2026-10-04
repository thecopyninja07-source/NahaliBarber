// src/config/timezone.js
// Pin the process clock to the shop's timezone.
//
// Every date in this API is a wall-clock date in the shop's timezone — the
// reminder bands, "today", the working-hours check, every `getDay()` rota
// lookup. They are all built with `new Date('YYYY-MM-DDTHH:MM')`, and the
// runtime reads that in the HOST's zone. On a laptop that happens to sit in the
// same offset as the shop, that is invisible; on the deploy host it is not:
// Render runs UTC, so every reminder fired an hour off and "today" was the
// wrong day for the first hour after shop midnight (audit M5).
//
// The fix is one assignment, made before anything reads a date: the process
// clock IS the shop clock. This module is required immediately after dotenv in
// server.js for that reason. An explicit TZ in the environment always wins —
// render.yaml sets it at process start on the deploy host, where a runtime
// assignment would come too late for whatever was imported before it.
//
// Changing the shop timezone in the owner settings therefore needs TZ updated
// too (and a restart). `verifyShopTimezoneSetting()` compares the two at boot
// and says so loudly, instead of letting reminders drift in silence.

const DEFAULT_SHOP_TZ = 'Africa/Tunis';

// The shop's zone. TZ names the PROCESS clock; this names the SHOP. They are
// normally the same value, but keeping them separate is what lets the
// diagnostics say "the host clock says UTC while the shop is Tunis" instead of
// silently adopting whatever the host declares.
const SHOP_TZ = process.env.SHOP_TIMEZONE || DEFAULT_SHOP_TZ;

// An explicit TZ always wins (render.yaml sets it at process start); only an
// unset one is pinned to the shop's zone.
if (!process.env.TZ) process.env.TZ = SHOP_TZ;

/**
 * UTC offset (minutes east of UTC) that `timeZone` was using at `instant`.
 * 'GMT+01:00' → 60. Returns null for an unknown timezone, so callers can tell
 * "cannot tell" apart from "UTC".
 */
function utcOffsetMinutes(instant, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(instant);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    // 'GMT+01:00' / 'GMT-04:00' / 'GMT' (UTC itself)
    const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(name);
    if (!match) return null;
    if (!match[1]) return 0;
    const minutes = parseInt(match[2], 10) * 60 + parseInt(match[3], 10);
    return match[1] === '-' ? -minutes : minutes;
  } catch {
    return null; // unknown timezone
  }
}

// 'Sun'..'Sat' exactly as Intl renders them under `weekday: 'short'`.
const WEEKDAY_BY_NAME = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/**
 * The shop's wall clock at `instant`: the day of the week (0=Sun .. 6=Sat) and
 * the minutes since midnight, BOTH read from `zone` in the same Intl pass.
 *
 * Availability is decided against the shop's clock. Reading the weekday from
 * the host clock (`new Date().getDay()`) and the time from the shop zone is a
 * mixed clock: for the first hour after shop midnight the host can still be on
 * the previous weekday, and a rota row for the wrong day decides whether the
 * shop is open. Returning both values from one zone makes that impossible.
 *
 * @param {Date} [instant]
 * @param {string} [zone] IANA zone; defaults to the pinned shop zone
 * @returns {{dayOfWeek: number, minutes: number}|null} null for an unknown zone
 */
function shopClockParts(instant = new Date(), zone = SHOP_TZ) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(instant);
    const get = (type) => parts.find((p) => p.type === type)?.value;
    const dayOfWeek = WEEKDAY_BY_NAME[get('weekday')];
    // Some ICU builds render midnight as hour '24' with hour12:false.
    const rawHour = parseInt(get('hour'), 10);
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = parseInt(get('minute'), 10);
    if (dayOfWeek === undefined || Number.isNaN(hour) || Number.isNaN(minute)) return null;
    return { dayOfWeek, minutes: hour * 60 + minute };
  } catch {
    return null; // unknown timezone
  }
}

/**
 * What clock the process is actually on right now, and whether it is the
 * shop's. `hostOffsetMinutes` is the process's real behaviour (not the TZ
 * name), so a host that ignores the assignment is reported as a mismatch
 * instead of assumed correct.
 */
function timezoneDiagnostics(now = new Date()) {
  const hostOffsetMinutes = -now.getTimezoneOffset();
  const shopOffsetMinutes = utcOffsetMinutes(now, SHOP_TZ);
  return {
    shopTimezone: SHOP_TZ,
    configuredTimezone: process.env.TZ || null,
    hostOffsetMinutes,
    shopOffsetMinutes,
    matches: shopOffsetMinutes !== null && shopOffsetMinutes === hostOffsetMinutes,
  };
}

/**
 * Does the timezone stored in shop_settings agree with the pinned clock?
 * Called once at boot: if the owner changed the setting and TZ was not updated
 * to match, reminders and day boundaries follow the OLD zone — that is worth
 * one log line at startup, not a silent drift.
 *
 * @returns {Promise<string|null>} the configured zone, or null when unknown
 */
async function verifyShopTimezoneSetting() {
  const { query } = require('./database');
  try {
    const configured = (await query('SELECT timezone FROM shop_settings WHERE id = 1')).rows[0]?.timezone;
    if (!configured) return null;
    const configuredOffset = utcOffsetMinutes(new Date(), configured);
    const pinnedOffset = utcOffsetMinutes(new Date(), SHOP_TZ);
    if (configuredOffset !== null && configuredOffset !== pinnedOffset) {
      console.warn(
        `⚠️  Timezone mismatch: shop_settings.timezone is ${configured} but the process is on ${SHOP_TZ}. ` +
        `Reminders and day boundaries follow ${SHOP_TZ}. Set SHOP_TIMEZONE=${configured} and TZ=${configured}, then restart.`
      );
      return configured;
    }
    return configured;
  } catch {
    return null;
  }
}

module.exports = {
  DEFAULT_SHOP_TZ,
  SHOP_TZ,
  utcOffsetMinutes,
  shopClockParts,
  timezoneDiagnostics,
  verifyShopTimezoneSetting,
};
