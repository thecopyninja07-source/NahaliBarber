'use strict';
// scripts/timezone.test.js
//
//   npm test
//
// The audit's host-timezone finding: every date in this API is shop wall-clock,
// but the runtime read it in the HOST's zone — on Render (UTC) every reminder
// band was shifted an hour and "today" was wrong for the first hour after shop
// midnight. `src/config/timezone.js` pins the process clock to the shop's, and
// this pins the pin: the offset math, the mismatch diagnostics, and the
// wall-clock property the whole app depends on.
//
// The pinning tests run in child processes, because the point is what a fresh
// boot does with a given TZ — the parent process cannot unpin itself.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const { utcOffsetMinutes, shopClockParts } = require('../src/config/timezone');

const PROJECT_ROOT = path.join(__dirname, '..');

/** Source with comments removed — guards must match code, not prose about code. */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Run a snippet in a fresh Node with a chosen TZ (undefined = unset). */
function child(script, tz) {
  const env = { ...process.env };
  if (tz === undefined) delete env.TZ;
  else env.TZ = tz;
  delete env.SHOP_TIMEZONE;
  return execFileSync(process.execPath, ['-e', script], { cwd: PROJECT_ROOT, env, encoding: 'utf8' }).trim();
}

// ── offset math ────────────────────────────────────────────────────────────

test('utcOffsetMinutes reads the real offset for a zone', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  const summer = new Date('2026-07-15T12:00:00Z');
  assert.equal(utcOffsetMinutes(winter, 'Africa/Tunis'), 60);
  assert.equal(utcOffsetMinutes(summer, 'Africa/Tunis'), 60); // Tunisia has no DST
  assert.equal(utcOffsetMinutes(winter, 'UTC'), 0);
  assert.equal(utcOffsetMinutes(winter, 'America/New_York'), -300);
  assert.equal(utcOffsetMinutes(summer, 'America/New_York'), -240);
});

test('an unknown timezone is null, not UTC', () => {
  assert.equal(utcOffsetMinutes(new Date(), 'Not/AZone'), null);
});

// ── the pin ────────────────────────────────────────────────────────────────

test('an unset TZ is pinned to the shop zone and the clock follows it', () => {
  const out = child(
    `const tz = require('./src/config/timezone');
     const wall = new Date('2026-10-10T10:00:00').getTime();
     console.log(JSON.stringify({ envTZ: process.env.TZ, matches: tz.timezoneDiagnostics().matches, wall }));`
  );
  const data = JSON.parse(out);
  assert.equal(data.envTZ, 'Africa/Tunis');
  assert.equal(data.matches, true);
  // 10:00 shop wall (Africa/Tunis, UTC+1, no DST) is 09:00 UTC — the property
  // every reminder band and day boundary relies on.
  assert.equal(data.wall, Date.parse('2026-10-10T09:00:00Z'));
});

test('an explicit TZ always wins', () => {
  const out = child(
    `const tz = require('./src/config/timezone');
     console.log(JSON.stringify({ envTZ: process.env.TZ, matches: tz.timezoneDiagnostics().matches }));`,
    'Africa/Tunis'
  );
  const data = JSON.parse(out);
  assert.equal(data.envTZ, 'Africa/Tunis');
  assert.equal(data.matches, true);
});

test('a host that disagrees with the shop is reported as a mismatch, not assumed correct', () => {
  const out = child(
    `const tz = require('./src/config/timezone');
     const d = tz.timezoneDiagnostics();
     console.log(JSON.stringify({ envTZ: process.env.TZ, matches: d.matches, host: d.hostOffsetMinutes, shop: d.shopOffsetMinutes }));`,
    'UTC'
  );
  const data = JSON.parse(out);
  assert.equal(data.envTZ, 'UTC');
  assert.equal(data.matches, false);
  assert.equal(data.host, 0);
  assert.equal(data.shop, 60);
});

// ── the shop clock: weekday AND time from one zone ───────────────────────────
// The availability check used to take the weekday from the host clock and only
// the time from the shop zone, which is the wrong day for the first hour after
// shop midnight whenever the host is not on the shop's offset. These pin the
// replacement: one `shopClockParts` read, one zone, both halves.

test('shopClockParts reads the shop day at the midnight boundary', () => {
  const instant = new Date('2026-10-01T23:30:00Z'); // Friday 00:30 in Tunis
  assert.deepEqual(shopClockParts(instant, 'Africa/Tunis'), { dayOfWeek: 5, minutes: 30 });
  assert.deepEqual(shopClockParts(instant, 'UTC'), { dayOfWeek: 4, minutes: 23 * 60 + 30 });
  assert.equal(shopClockParts(instant, 'Not/AZone'), null);
});

test('a UTC host clock cannot override the shop clock', () => {
  const out = JSON.parse(child(
    `const { shopClockParts } = require('./src/config/timezone');
     const t = new Date('2026-10-01T23:30:00Z');
     console.log(JSON.stringify({ shop: shopClockParts(t, 'Africa/Tunis'), hostDay: t.getDay(), hostTZ: process.env.TZ }));`,
    'UTC'
  ));
  assert.equal(out.hostTZ, 'UTC');
  assert.deepEqual(out.shop, { dayOfWeek: 5, minutes: 30 });
  assert.equal(out.hostDay, 4); // the host is still on Thursday; the shop is not
});

test('day and time always come from the SAME zone, never mixed', () => {
  const instant = new Date('2026-10-01T23:30:00Z');
  // A shop configured in New York sees Thursday 19:30 — both halves from that
  // zone, not Thursday's weekday with Tunis' 00:30 time.
  assert.deepEqual(shopClockParts(instant, 'America/New_York'), { dayOfWeek: 4, minutes: 19 * 60 + 30 });
  assert.deepEqual(shopClockParts(instant, 'Africa/Tunis'), { dayOfWeek: 5, minutes: 30 });
});

test('the stale-waiting cutoff follows the shop date, not the UTC date', () => {
  const out = JSON.parse(child(
    `require('./src/config/timezone'); // pins an unset TZ to the shop zone
     const { localDateStr } = require('./src/utils/date');
     const t = new Date('2026-10-01T23:30:00Z');
     console.log(JSON.stringify({ shopDate: localDateStr(t), utcDate: t.toISOString().slice(0, 10) }));`
  ));
  assert.equal(out.shopDate, '2026-10-02'); // the date the sweep must compare against
  assert.equal(out.utcDate, '2026-10-01');  // the date the pooler's CURRENT_DATE would give

  // And the sweep must actually use that value, never the database session date.
  const service = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'services', 'waitingListService.js'), 'utf8');
  assert.ok(!/preferred_date < CURRENT_DATE/.test(service), 'no UTC-date cutoff remains');
  assert.ok(/preferred_date < \$1/.test(service), 'the cutoff is a parameter');
  assert.ok(/localTodayStr\(\)/.test(service), 'the parameter is the shop-local date');
});

test('isShopOpenNow is wired to the one shop clock', () => {
  const service = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'services', 'waitingListService.js'), 'utf8');
  const code = stripComments(service);
  assert.ok(!/new Date\(\)\.getDay\(\)/.test(code), 'no host-clock weekday in the availability check');
  assert.ok(/shopClockParts\(now, tz\)/.test(code), 'weekday and time come from the same shop-zone read');
});
