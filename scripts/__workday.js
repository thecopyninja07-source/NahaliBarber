#!/usr/bin/env node
// scripts/__workday.js — simulate ONE REAL WORKING DAY in the barbershop.
//
//   node scripts/__workday.js              # run the day (writes real data)
//   node scripts/__workday.js --dry-run    # print the plan, touch nothing
//   node scripts/__workday.js --cleanup    # undo the last run exactly
//   node scripts/__workday.js --keep-open  # don't touch the rota fixture
//
// Everything is done the way the product does it: real clients book real slots
// from their own sessions, the barber confirms, drags, completes and records a
// no-show, the waiting list catches a cancellation, a walk-in is bumped into a
// freed slot, and the scheduled sweeps are invoked through the same endpoint
// cron-job.org calls. Nothing is mocked and no route is called that the UI
// does not call.
//
// TWO DISCLOSED FIXTURES, both restored in a `finally` (so they come back even
// if a check throws) and undone by --cleanup:
//   1. The shop is opened at 08:00 for today only, so the run happens inside a
//      working day instead of waiting for 09:00 wall-clock. This is also what
//      makes the shop "open now" for the waiting-list offer path.
//   2. One appointment from earlier this morning (07:30, already past) so the
//      no-show path can be exercised at all.
//
// It verifies the DATABASE (not just the HTTP response) after every step, and
// records the notifications each person received and the realtime events each
// open screen saw.
//
// CLOCK NOTE: `created_at` is `timestamp without time zone` written by the
// database's own clock, while this process runs in the shop's local timezone
// (+01:00 in Tunis). Comparing the two from JavaScript is an off-by-one-hour
// trap, so every watermark here is taken FROM THE DATABASE
// (SELECT to_char(now(),...)) and compared IN SQL.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const ORIGIN = BASE.replace(/\/api\/v1$/, '');
const LOG_FILE = process.env.API_LOG || '/tmp/api.log';
const MANIFEST = path.join(__dirname, '.workday-manifest.json');
const DRY = process.argv.includes('--dry-run');
const CLEANUP = process.argv.includes('--cleanup');
const KEEP_OPEN = process.argv.includes('--keep-open');
const SHOP_OPEN_EARLY = '08:00';

// The manifest is what --cleanup undoes, so it has to exist BEFORE the run can
// strand anything. It used to be written once, at the very end of the day, which
// meant an interrupted run — a SIGTERM from a timeout, a crash mid-step — left
// its rows in the database with no manifest left to undo them. Now it is
// persisted as soon as the run knows what it is about to touch, and again on
// every signal that would otherwise kill it silently.
let currentManifest = null;
function persistManifest() {
  if (!currentManifest) return;
  // A dry run must leave no manifest: --cleanup acts on whatever it finds, and
  // a manifest from a run that never happened would delete real notifications.
  if (DRY) return;
  try {
    fs.writeFileSync(MANIFEST, JSON.stringify(currentManifest, null, 1));
  } catch (e) {
    emit(`   ! could not write the manifest: ${e.message}`);
  }
}
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(sig, () => {
    persistManifest();
    emit(`\n   ! ${sig} - run interrupted. The manifest was saved; undo with:`);
    emit('     node scripts/__workday.js --cleanup');
    process.exit(code);
  });
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
const sql = (t, p) => pool.query(t, p);

// ── reporting ──
const results = [];
const emit = (...a) => process.stdout.write(a.join(' ') + '\n');
const step = (n, title) => emit(`\n${'─'.repeat(72)}\n${String(n).padStart(2, '0')}. ${title}\n${'─'.repeat(72)}`);
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  emit(`   ${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const note = (msg) => emit(`   · ${msg}`);
// A check that cannot be honestly run is reported as SKIPPED — never as a pass.
const skip = (name, reason) => {
  results.push({ name, skipped: true });
  emit(`   ⏭ ${name} — not run: ${reason}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Shop LOCAL wall-clock, not toISOString(): this used to print UTC under the
// word "local", so the 09:30 run reported "clock: 08:30" and looked an hour
// off every time the log was read.
const H = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const nowMs = () => Date.now();
const today = () => new Date().toLocaleDateString('en-CA');
const clock5 = (v) => String(v || '').substring(0, 5);
const hhmmToMin = (hhmm) => {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};
const minToHhmm = (min) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Round up to the next 5-minute boundary, N minutes from now. */
function slotIn(minutes) {
  const t = new Date(nowMs() + minutes * 60_000);
  t.setMinutes(Math.ceil((t.getMinutes() + 1) / 5) * 5, 0, 0);
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
}
const minusMinutes = (hhmm, m) => {
  const [h, mi] = hhmm.split(':').map(Number);
  const t = new Date(2000, 0, 1, h, mi - m);
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
const msUntilTime = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.getTime() - nowMs();
};
/**
 * Wait until a slot has actually started. "Completed" is only a fact once the
 * appointment's time has passed — the API refuses it before then, on purpose —
 * so any check that completes a booking has to let the clock walk. Capped: a
 * slot far away is reported as skipped rather than slept through.
 */
async function waitForStart(hhmm, capMs = 30 * 60_000) {
  const left = msUntilTime(hhmm);
  if (left <= 0) return { started: true, left: 0 };
  if (left > capMs) return { started: false, left };
  emit(`   ⏳ ${hhmm} has not started yet — waiting ${Math.ceil(left / 60_000)} minute(s) so the slot can be worked for real`);
  await wait(left + 3000);
  return { started: true, left };
}

// ── HTTP ──
const tokens = {};
async function api(who, method, p, body) {
  const started = nowMs();
  const init = { method, headers: {} };
  if (who && tokens[who]) init.headers.Authorization = `Bearer ${tokens[who]}`;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(BASE + p, init);
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed, ms: nowMs() - started };
  } catch (e) {
    return { status: 0, body: { error: e.message }, ms: nowMs() - started };
  }
}
const why = (r) => `HTTP ${r.status} ${r.body?.error || r.body?.message || ''}`.trim();

// ── the database clock (see CLOCK NOTE above) ──
async function watermark() {
  return (await sql(`SELECT to_char(now(),'YYYY-MM-DD HH24:MI:SS') AS t`)).rows[0].t;
}
/** Notifications delivered to one person since a DATABASE watermark. */
async function inboxSince(userId, since) {
  const r = await sql(
    `SELECT id, type, is_read, created_at FROM notifications
      WHERE user_id = $1 AND created_at >= $2::timestamp
      ORDER BY created_at`,
    [userId, since]
  );
  return r.rows;
}
const types = (rows) => rows.map((n) => n.type);

/**
 * Notifications are written FIRE-AND-FORGET by the API (the route calls
 * notifyUser without awaiting it, so the response is not held up by locale
 * lookups, inserts, SSE and push). The row therefore lands a beat AFTER the
 * HTTP response — reading the inbox once, immediately, finds nothing and looks
 * like a missing notification. Poll until the expected row shows up.
 */
async function awaitNotifs(userId, since, expect, timeoutMs = 5000) {
  const deadline = nowMs() + timeoutMs;
  let rows = [];
  do {
    rows = await inboxSince(userId, since);
    if (typeof expect !== 'function' || expect(rows)) return rows;
    await wait(250);
  } while (nowMs() < deadline);
  return rows;
}

// ── server log tailing: what did the app actually say? ──
let logCursor = 0;
let runStartOffset = 0;
function logStart() {
  try { logCursor = fs.statSync(LOG_FILE).size; } catch { logCursor = 0; }
  runStartOffset = logCursor;
}
function logSince(label, filter) {
  let chunk = '';
  try {
    const size = fs.statSync(LOG_FILE).size;
    if (size <= logCursor) return [];
    const fd = fs.openSync(LOG_FILE, 'r');
    const buf = Buffer.alloc(size - logCursor);
    fs.readSync(fd, buf, 0, buf.length, logCursor);
    fs.closeSync(fd);
    logCursor = size;
    chunk = buf.toString('utf8');
  } catch { return []; }
  const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => l.replace(/^\d{2}:\d{2}:\d{2}\s+[^\s]*\s*•\s*/, ''))
    .filter((l) => !/GET \/api\/v1\/(notifications|messages|events|credibility|loyalty)/.test(l));
  const picked = filter ? lines.filter((l) => filter.test(l)) : lines;
  if (picked.length) emit(`   ⌁ server log (${label}):`);
  for (const l of picked.slice(0, 10)) emit(`       ${l.slice(0, 150)}`);
  return picked;
}
/** Every 5xx the server answered in the log window (its own request line). */
function fiveHundreds() {
  let text = '';
  try {
    const stat = fs.statSync(LOG_FILE);
    const fd = fs.openSync(LOG_FILE, 'r');
    const size = Math.min(stat.size, 400_000);
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, Math.max(0, stat.size - size));
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return []; }
  return text.split('\n').filter((l) => /→ 5\d\d/.test(l)).map((l) => l.trim().slice(0, 140));
}
function errorLines() {
  let text = '';
  try {
    const stat = fs.statSync(LOG_FILE);
    // Only this run's window: a stale fault from an earlier session is not a
    // finding, and reporting one would be misleading.
    const from = Math.max(runStartOffset, stat.size - 300_000);
    const size = stat.size - from;
    if (size <= 0) return [];
    const fd = fs.openSync(LOG_FILE, 'r');
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, from);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return []; }
  return text.split('\n')
    .filter((l) => /✕|❌|Error|error:|ECONN|terminated|deadlock/.test(l))
    .filter((l) => !/SLOW QUERY|retrying once|0 errors/i.test(l))
    .slice(-10);
}

// ── realtime: open a stream per person and record what THEY receive ──
const streams = [];
async function openStream(name, token, id, role) {
  // The account JWT goes in the Bearer header of the ticket request; only the
  // short-lived single-use ticket goes in the stream URL.
  const ticketRes = await fetch(`${ORIGIN}/api/v1/events/ticket`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  });
  const ticketBody = await ticketRes.json().catch(() => null);
  const ticket = ticketBody?.data?.ticket;
  if (!ticket) throw new Error(`ticket for ${name} — HTTP ${ticketRes.status} ${ticketBody?.error || ''}`);
  const ctrl = new AbortController();
  const seen = [];
  streams.push({ name, seen, ctrl, id, role });
  (async () => {
    try {
      const res = await fetch(`${ORIGIN}/api/v1/events?ticket=${encodeURIComponent(ticket)}`, { signal: ctrl.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const blocks = buf.split('\n\n');
        buf = blocks.pop();
        for (const block of blocks) {
          const ev = /^event: (.+)$/m.exec(block);
          const da = /^data: (.+)$/m.exec(block);
          if (ev && da) {
            try { seen.push({ event: ev[1], data: JSON.parse(da[1]) }); }
            catch { seen.push({ event: ev[1], data: da[1] }); }
          }
        }
      }
    } catch { /* aborted at the end of the run */ }
  })();
  await wait(400);
  return streams.find((s) => s.name === name);
}
const markOf = (s) => s.seen.length;

// ═══════════════════════════════════════════════════════════════════════════
// CLEANUP — undo the last run exactly, from its manifest
// ═══════════════════════════════════════════════════════════════════════════
async function cleanup() {
  if (!fs.existsSync(MANIFEST)) {
    emit(`no manifest at ${MANIFEST} — nothing to undo`);
    return;
  }
  const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  emit(`undoing the day run at ${m.startedAt} (${m.runDate}):`);
  emit(`  it created ${m.created.appointments.length} appointments, ${m.created.waiting.length} waiting-list rows, ${m.created.users.length} user(s)`);
  await sql('BEGIN');
  try {
    const n = await sql(
      `DELETE FROM notifications WHERE created_at >= $1::timestamp AND user_id = ANY($2::uuid[])`,
      [m.watermarkStart, [...new Set([...m.castIds, ...m.created.users])]]
    );
    emit(`  notifications removed: ${n.rowCount}`);
    if (m.created.appointments.length) {
      await sql(`DELETE FROM appointments WHERE id = ANY($1::uuid[])`, [m.created.appointments]);
    }
    if (m.created.waiting.length) {
      await sql(`DELETE FROM waiting_list WHERE id = ANY($1::uuid[])`, [m.created.waiting]);
    }
    if (m.created.users.length) {
      await sql(`DELETE FROM credibility WHERE client_id = ANY($1::uuid[])`, [m.created.users]);
      await sql(`DELETE FROM loyalty WHERE client_id = ANY($1::uuid[])`, [m.created.users]);
      await sql(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [m.created.users]);
    }
    if (m.rota) {
      await sql(
        `UPDATE barber_availability SET start_time = $1 WHERE barber_id = $2 AND day_of_week = $3`,
        [m.rota.start_time, m.rota.barber_id, m.rota.day_of_week]
      );
      emit(`  rota restored to ${clock5(m.rota.start_time)}`);
    }
    for (const [clientId, snap] of Object.entries(m.preState.credibility || {})) {
      await sql(
        `UPDATE credibility SET score = $1, total_completed = $2, total_no_shows = $3,
             total_cancellations = $4, current_streak = $5, updated_at = CURRENT_TIMESTAMP
          WHERE client_id = $6`,
        [snap.score, snap.total_completed, snap.total_no_shows, snap.total_cancellations, snap.current_streak, clientId]
      );
    }
    for (const [clientId, snap] of Object.entries(m.preState.loyalty || {})) {
      await sql(`UPDATE loyalty SET points = $1, tier = $2, updated_at = CURRENT_TIMESTAMP WHERE client_id = $3`,
        [snap.points, snap.tier, clientId]);
    }
    emit(`  credibility/loyalty restored for ${Object.keys(m.preState.credibility || {}).length} client(s)`);
    await sql('COMMIT');
  } catch (e) {
    await sql('ROLLBACK');
    throw e;
  }
  const c = (await sql(`SELECT
      (SELECT count(*)::int FROM appointments) appointments,
      (SELECT count(*)::int FROM notifications) notifications,
      (SELECT count(*)::int FROM waiting_list) waiting_list,
      (SELECT count(*)::int FROM users) users`)).rows[0];
  emit(`  counts now: ${JSON.stringify(c)}`);
  if (m.baselineCounts) emit(`  before the run: ${JSON.stringify(m.baselineCounts)}`);
  fs.unlinkSync(MANIFEST);
  emit('done — the manifest is gone, so this is not repeatable (nothing left to undo)');
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DAY
// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  if (CLEANUP) return cleanup();

  // ═══ 0. PREFLIGHT ═══
  step(0, 'PREFLIGHT — who is working, what is on the books, what is about to change');
  const health = await fetch(`${ORIGIN}/health`).then((r) => r.json()).catch(() => null);
  check('the API answers /health', Boolean(health && health.database === 'connected'), health ? health.status : 'no answer');
  check('the scheduler is healthy enough to run a day', Boolean(health?.scheduler), JSON.stringify(health?.scheduler || {}).slice(0, 120));

  const barbers = (await sql(`SELECT id, name, email FROM users WHERE role='barber' AND is_active=true ORDER BY email`)).rows;
  const barber = barbers.find((b) => b.email === 'youssef@nahali.tn') || barbers[0];
  const dow = new Date().getDay();
  const rota = (await sql(
    `SELECT day_of_week, is_working, start_time, end_time, break_start, break_end
       FROM barber_availability WHERE barber_id=$1 AND day_of_week=$2`, [barber.id, dow]
  )).rows[0];
  const services = (await sql(
    `SELECT id, name, duration_minutes, price FROM services WHERE barber_id=$1 AND is_active=true
      ORDER BY duration_minutes, id`, [barber.id]
  )).rows;
  const clientRows = (await sql(
    `SELECT u.id, u.email, u.name, COALESCE(c.score,100) AS score
       FROM users u LEFT JOIN credibility c ON c.client_id = u.id
      WHERE u.role='client' AND u.email IN
        ('omar@test.tn','nadia@test.tn','leila@test.tn','sara@test.tn','ali@test.tn','hassan@test.tn')
      ORDER BY score DESC`
  )).rows;
  const minCred = Number(
    (await sql(`SELECT credibility_rules FROM shop_settings WHERE id=1`)).rows[0]?.credibility_rules?.min_credibility ?? 0
  );
  const byEmail = Object.fromEntries(clientRows.map((c) => [c.email.split('@')[0], c]));

  if (!rota || !rota.is_working) throw new Error(`${barber.name} is not rostered today — pick another day`);
  if (!services.length) throw new Error('no services for the barber');
  if (clientRows.length < 6) throw new Error(`need 6 demo clients, found ${clientRows.length}`);

  emit(`   barber: ${barber.name} (${barber.email})`);
  emit(`   rota today (dow ${dow}): ${clock5(rota.start_time)}–${clock5(rota.end_time)}, break ${clock5(rota.break_start)}–${clock5(rota.break_end)}`);
  emit(`   services: ${services.map((s) => `${s.name}(${s.duration_minutes}m/${s.price}DT)`).join(', ')}`);
  emit(`   clients: ${clientRows.map((c) => `${c.name}=${c.score}`).join(', ')} (booking minimum ${minCred})`);
  emit(`   clock: ${today()} ${H(nowMs())} local · process TZ ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);

  // The day is simulated in real time, so the steps that need the clock to move
  // (the reminder window, a lapsed offer, the closing sweep) cannot pass outside
  // the rota. Say so up front instead of reporting them later as failures.
  const nowHm = new Date().toTimeString().substring(0, 5);
  if (nowHm < clock5(rota.start_time) || nowHm > clock5(rota.end_time)) {
    emit(`   WARNING: the shop clock is ${nowHm}, outside today's rota ${clock5(rota.start_time)}-${clock5(rota.end_time)}.`);
    emit('     Clock-dependent steps (reminder window, lapsed offers, the closing sweep) will');
    emit('     be skipped or reported as failures. Re-run during shop hours for a real result.');
  }

  const baselineCounts = (await sql(`SELECT
      (SELECT count(*)::int FROM appointments) appointments,
      (SELECT count(*)::int FROM notifications) notifications,
      (SELECT count(*)::int FROM waiting_list) waiting_list,
      (SELECT count(*)::int FROM users) users,
      (SELECT count(*)::int FROM client_errors) client_errors`)).rows[0];
  emit(`   baseline: ${JSON.stringify(baselineCounts)}`);

  const owner = (await sql(`SELECT id, email FROM users WHERE email='owner@nahali.tn'`)).rows[0];
  for (const [key, person] of Object.entries({
    barber, owner, omar: byEmail.omar, nadia: byEmail.nadia, leila: byEmail.leila,
    sara: byEmail.sara, ali: byEmail.ali, hassan: byEmail.hassan,
  })) {
    if (person) tokens[key] = jwt.sign({ id: person.id }, process.env.JWT_SECRET, { expiresIn: '3h' });
  }

  // ── pre-state to restore, and the manifest to undo ──
  const watermarkStart = await watermark();
  const preState = { credibility: {}, loyalty: {} };
  for (const c of clientRows) {
    const cr = (await sql(`SELECT score, total_completed, total_no_shows, total_cancellations, current_streak
                             FROM credibility WHERE client_id=$1`, [c.id])).rows[0];
    if (cr) preState.credibility[c.id] = cr;
    const lo = (await sql(`SELECT points, tier FROM loyalty WHERE client_id=$1`, [c.id])).rows[0];
    if (lo) preState.loyalty[c.id] = lo;
  }
  const createdIds = { appointments: [], waiting: [], users: [] };
  const trackAppt = async () => (await sql(`SELECT id FROM appointments`)).rows.map((r) => r.id);
  const trackWait = async () => (await sql(`SELECT id FROM waiting_list`)).rows.map((r) => r.id);
  const trackUser = async () => (await sql(`SELECT id FROM users`)).rows.map((r) => r.id);
  const apptsBefore = new Set(await trackAppt());
  const waitBefore = new Set(await trackWait());
  const usersBefore = new Set(await trackUser());

  const manifest = {
    startedAt: new Date().toString(), runDate: today(), watermarkStart,
    barberId: barber.id, baselineCounts,
    rota: KEEP_OPEN ? null : { barber_id: barber.id, day_of_week: dow, start_time: rota.start_time },
    castIds: [...new Set([barber.id, owner?.id, ...clientRows.map((c) => c.id)].filter(Boolean))],
    created: createdIds, preState,
  };
  currentManifest = manifest;
  persistManifest(); // undoable from this moment on, even if the day never finishes

  // ── the day plan ──────────────────────────────────────────────────────────
  // Every slot is allocated from the run's start, in time order, and pushed
  // CLEAR OF THE LUNCH BREAK: a slot that would run into it starts when the
  // break ends instead. Anchoring the plan to "now + N minutes" alone — what
  // this did before — meant a later start slid EVERY slot onto the break. The
  // 09:30 run put Leila's move at 12:45 and the walk-in at 12:15 + 20m = 12:35,
  // and the API refused both with "overlaps with the barber's break time".
  // Refusing was correct; the plan was wrong.
  //
  // Order matters: each slot is checked against the ones allocated before it,
  // so allocate in time order. lateTime must stay a free slot ~40 minutes out
  // (the reminder-window step books into it) and lateFree must stay LATER than
  // the walk-in so only the waiting list can take it.
  //
  // s1 (the slot handed to the waiting list) and s4 (the slot a walk-in is
  // bumped into) are the two EARLIEST because both end in a completion check,
  // and a booking can only be completed once its slot has started.
  const buzz = services[0].duration_minutes;
  const beard = services[1].duration_minutes;
  const breakS = rota.break_start ? hhmmToMin(rota.break_start) : null;
  const breakE = rota.break_end ? hhmmToMin(rota.break_end) : null;
  const closeMin = hhmmToMin(rota.end_time);
  const planBase = (() => {                            // now, on the 5-minute lattice
    const t = new Date(nowMs());
    t.setSeconds(0, 0);
    t.setMinutes(Math.ceil((t.getMinutes() + 1) / 5) * 5);
    return t.getHours() * 60 + t.getMinutes();
  })();
  const planned = [];                                   // [startMin, endMin) spoken for
  const pushedSlots = [];
  /** Offset `mins` from the plan's start → 'HH:MM', clear of the break and of
   *  every slot allocated before it. */
  function slotAt(mins, dur, label) {
    const wanted = Math.ceil((planBase + Math.max(0, mins)) / 5) * 5;
    let m = wanted;
    for (let guard = 0; guard < 40; guard += 1) {
      let bumped = false;
      if (breakS !== null && breakE !== null && m < breakE && m + dur > breakS) { m = breakE; bumped = true; }
      for (const [s, e] of planned) if (m < e && m + dur > s) { m = e; bumped = true; }
      if (!bumped) break;
      m = Math.ceil(m / 5) * 5;
    }
    if (m + dur > closeMin) {
      throw new Error(`the day plan does not fit before closing: ${label} lands at ${minToHhmm(m)}+${dur}m, past ${clock5(rota.end_time)} — run it earlier in the day`);
    }
    planned.push([m, m + dur]);
    if (m !== wanted) pushedSlots.push(`${label} ${minToHhmm(wanted)}→${minToHhmm(m)}`);
    return minToHhmm(m);
  }
  // Three app rules pin these offsets, and each one cost a run to find:
  //   · a freed slot is offered to the WAITING LIST only when it starts at
  //     least OFFER_MIN_LEAD_MIN minutes away (15 — MIN_LEAD_MIN in
  //     waitingListService). s1 frees at ~+1m, so s1 must be ≥16m out.
  //   · a booking is inside the 30-minute reminder band only while it is
  //     20–35 minutes away, so s1 — the booking that must fire an INSTANT
  //     reminder — has to sit in that window at booking time.
  //   · the walk-in BUMP has no lead rule at all (offerWalkInBump only checks
  //     the slot, the gap and the loop guard), so s4 can be close in.
  // Both freed slots are completed in step 13b, which waits for each slot to
  // start — s1 at ~+25m is what makes this run ~30 minutes long.
  const P = {
    s1: slotAt(24, buzz, 'omar'),                      // confirmed, then cancelled → the waiting list
    s4: slotAt(3, buzz, 'sara'),                       // cancelled by staff → a walk-in is bumped into it
    lateTime: slotAt(40, buzz, 'late booking'),        // stays ~40m out and free: the reminder window
    s2: slotAt(60, buzz, 'nadia'),
    proposeTo: slotAt(78, buzz, 'proposed time'),
    s3: slotAt(95, beard, 'leila'),
    s5: slotAt(120, buzz, 'walk-in'),
    lateFree: slotAt(140, buzz, 'late freed slot'),
    newForLeila: slotAt(160, beard, 'leila accepts'),
  };
  const S = { s1: P.s1, s2: P.s2, s3: P.s3, s4: P.s4, s5: P.s5 };
  const serviceOf = { omar: services[0], nadia: services[0], leila: services[1], sara: services[0], ali: services[0] };
  emit(`\n   day plan: ${Object.entries(S).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  emit(`   sweep slots: late booking ${P.lateTime} · late freed slot ${P.lateFree} · leila accepts ${P.newForLeila}`);
  note(pushedSlots.length ? `moved clear of the break / the slots before them: ${pushedSlots.join(', ')}`
                          : 'no slot needed moving — the plan already clears the lunch break');

  // Only in a dry run: the plan above is the thing most likely to be wrong, so
  // print it and stop before a single write. (The manifest write is suppressed
  // in persistManifest, so a dry run leaves nothing behind.)
  if (DRY) {
    emit('\n   (dry run — stopping before any write)');
    await pool.end();
    return;
  }

  let failed = 0;
  let noShowFixtureId = null;
  let aliHold = null;        // the accepted waiting-list offer, completed in 13b
  let bumpHoldId = null;     // the bumped walk-in, completed in 13b
  logStart(); // only read log lines this run produces
  try {
    // ═══ 1. OPEN THE SHOP (fixture) ═══
    step(1, `FIXTURE — open the shop at ${SHOP_OPEN_EARLY} so the run happens inside a working day`);
    if (KEEP_OPEN) {
      note('skipped (--keep-open)');
    } else {
      await sql(`UPDATE barber_availability SET start_time=$1 WHERE barber_id=$2 AND day_of_week=$3`,
        [SHOP_OPEN_EARLY, barber.id, dow]);
      const nowRota = (await sql(`SELECT to_char(start_time,'HH24:MI') s FROM barber_availability WHERE barber_id=$1 AND day_of_week=$2`,
        [barber.id, dow])).rows[0];
      check(`rota start is now ${SHOP_OPEN_EARLY} (was ${clock5(rota.start_time)}, restored at the end)`, nowRota.s === SHOP_OPEN_EARLY);
      logSince('rota change', /availability|rota/i);
    }

    noShowFixtureId = randomUUID();
    const service0 = services[0];
    // 12 minutes ago. Three constraints make this exact spot work:
    //   · it has STARTED, or the no-show route refuses it (by design);
    //   · its slot ended ~3 minutes from now, and the app's own stale sweep
    //     closes an appointment only once its slot ended 30+ minutes ago — so
    //     the every-minute cron cannot race this step and close it first;
    //   · it is behind the first booked slot, so it cannot overlap the day plan.
    // The old 07:30 fixture was swept by the cron within a minute of being
    // planted, so the barber's own no-show call hit "already cancelled".
    const pastTime = minusMinutes(H(nowMs()).slice(0, 5), 12);
    await sql(
      `INSERT INTO appointments (id, client_id, barber_id, service_id, service_name, service_price,
                                 date, time, duration_minutes, status, notes, is_walkin, booking_source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::time,$9,'confirmed',$10,false,'barber')`,
      [noShowFixtureId, byEmail.hassan.id, barber.id, service0.id, service0.name, service0.price,
        today(), pastTime, service0.duration_minutes, '__workday no-show fixture']
    );
    createdIds.appointments.push(noShowFixtureId);
    check(`fixture: a ${pastTime} appointment exists for ${byEmail.hassan.name} (the "walked out" client)`, true, noShowFixtureId.slice(0, 8));

    // ═══ 2. THE DOORS OPEN — the live streams the portals keep open ═══
    step(2, 'OPEN THE PORTALS — barber screen, client handsets, owner console (live SSE)');
    const opened = [
      await openStream('barber', tokens.barber, barber.id, 'barber'),
      await openStream('omar', tokens.omar, byEmail.omar.id, 'client'),
      await openStream('nadia', tokens.nadia, byEmail.nadia.id, 'client'),
      await openStream('owner', tokens.owner, owner.id, 'owner'),
    ];
    const ownerStream = opened.find((s) => s.name === 'owner');
    const omarStream = opened.find((s) => s.name === 'omar');
    check('every portal holds a live event stream', opened.length === 4);

    // ═══ 3. MORNING — four clients book ═══
    step(3, 'MORNING — four clients book from their own phones');
    const booked = {};
    for (const [who, slotKey, service] of [
      ['omar', 's1', serviceOf.omar], ['nadia', 's2', serviceOf.nadia],
      ['leila', 's3', serviceOf.leila], ['sara', 's4', serviceOf.sara],
    ]) {
      const mark = await watermark();
      const res = await api(who, 'POST', '/appointments', {
        barber_id: barber.id, service_id: service.id, date: today(), time: S[slotKey], notes: `__workday ${who}`,
      });
      booked[who] = res.body?.data?.id || res.body?.data?.appointment?.id || null;
      const row = booked[who]
        ? (await sql('SELECT status, to_char(time,\'HH24:MI\') t FROM appointments WHERE id=$1', [booked[who]])).rows[0]
        : null;
      check(`${who} books ${S[slotKey]} ${service.name} (${res.ms}ms)`,
        res.status === 201 && row?.status === 'pending',
        `${why(res)}${row ? ` → ${row.status} at ${row.t}` : ''}`);
      const wantReminder = slotKey === 's1';
      const mine = booked[who]
        ? await awaitNotifs(byEmail[who].id, mark, (r) =>
            r.some((n) => n.type === 'appointment.booking.client') && (!wantReminder || r.some((n) => n.type === 'reminder.30m')))
        : [];
      const theirs = await awaitNotifs(barber.id, mark, (r) => r.some((n) => n.type === 'appointment.booking.barber'));
      note(`${who}'s phone: ${types(mine).join(', ') || 'nothing'} · barber's phone: ${types(theirs).join(', ') || 'nothing'}`);
      if (wantReminder) {
        // s1 is 25–30 minutes away, inside the 30m band (20–35 min), so the
        // real-time path must fire the reminder on booking — no cron involved.
        check(`${who} books inside the 30-minute band → reminder fires at once, no cron`,
          mine.some((n) => n.type === 'reminder.30m'), types(mine).join(', ') || 'nothing');
      }
      await wait(200);
    }

    // ═══ 4. the calendar as a client and as the barber sees it ═══
    step(4, 'CHECKING THE CALENDAR — a client looks for a free slot, the barber opens his day');
    const slotRes = await api('omar', 'GET',
      `/barbers/${barber.id}/available-slots?date=${today()}&duration=${service0.duration_minutes}&service_id=${service0.id}`);
    const slots = slotRes.body?.data?.slots || [];
    const toMin = (s) => Number(String(s).slice(0, 2)) * 60 + Number(String(s).slice(3, 5));
    // The grid is every 15 minutes but a booking may start on any 5-minute mark,
    // so an off-grid booking never appears as a tick of its own — what matters is
    // that every tick OVERLAPPING a booking is marked unavailable.
    const bookedInfo = (await sql(
      `SELECT to_char(time,'HH24:MI') t, duration_minutes d, service_name FROM appointments
        WHERE id = ANY($1::uuid[])`, [Object.values(booked).filter(Boolean)])).rows;
    const offeredButTaken = slots.filter((x) => x.available && bookedInfo.some((b) =>
      toMin(x.time) < toMin(b.t) + b.d && toMin(x.time) + service0.duration_minutes > toMin(b.t)));
    check('no tick overlapping a booking is offered as free', offeredButTaken.length === 0,
      offeredButTaken.map((x) => `${clock5(x.time)} is inside a booked slot`).join(', ')
      || `${bookedInfo.length} bookings, ${slots.filter((x) => x.available).length} of ${slots.length} ticks bookable`);
    check('each booked appointment really does block its own start tick or the one covering it',
      bookedInfo.every((b) => slots.some((x) => x.available === false &&
        toMin(x.time) <= toMin(b.t) && toMin(x.time) + service0.duration_minutes > toMin(b.t))),
      bookedInfo.map((b) => b.t).join(', '));
    const beforeBreak = slots.find((x) => clock5(x.time) === '12:30');
    check('the lunch break is not bookable either', !beforeBreak || beforeBreak.available === false,
      beforeBreak ? `12:30 available=${beforeBreak.available}` : '12:30 not generated');
    const past = slots.find((x) => clock5(x.time) === minusMinutes(SHOP_OPEN_EARLY, 15));
    note(`early-morning tick ${past ? clock5(past.time) : 'n/a'}: ${past ? `available=${past.available} isPast=${past.isPast}` : 'not generated'}`);
    const cal = await api('barber', 'GET', `/appointments/barber?date=${today()}`);
    const calRows = cal.body?.data || [];
    check("the barber's calendar shows the whole day", [S.s1, S.s2, S.s3, S.s4].every((s) => calRows.some((a) => clock5(a.time) === s)),
      `${calRows.length} appointments on his day`);
    const ownerCal = await api('owner', 'GET', `/appointments/owner?page=1&limit=20`);
    const ownerRows = ownerCal.body?.data || ownerCal.body?.appointments || [];
    check('the owner console can list the same day', ownerCal.status === 200,
      `${why(ownerCal)} · ${Array.isArray(ownerRows) ? ownerRows.length : 'n/a'} rows in the first page`);

    // ═══ 5. confirm ═══
    step(5, 'THE BARBER WORKS THE DAY — confirms the first client');
    let mark = await watermark();
    const confirm = await api('barber', 'PUT', `/appointments/${booked.omar}/status`, { status: 'confirmed' });
    const row = (await sql('SELECT status FROM appointments WHERE id=$1', [booked.omar])).rows[0];
    check('the booking becomes confirmed', confirm.status === 200 && row.status === 'confirmed', `${why(confirm)} → ${row?.status}`);
    const omarNotifs = await awaitNotifs(byEmail.omar.id, mark, (r) => r.some((n) => n.type === 'appointment.confirmed.client'));
    const barberNotifs = await awaitNotifs(barber.id, mark, (r) => r.some((n) => n.type === 'appointment.confirmed.barber'));
    check('the client is told it is confirmed', omarNotifs.some((n) => n.type === 'appointment.confirmed.client'), types(omarNotifs).join(', ') || 'nothing');
    check('the barber gets his own confirmation record', barberNotifs.some((n) => n.type === 'appointment.confirmed.barber'), types(barberNotifs).join(', ') || 'nothing');
    note(`omar's open screen has received: ${omarStream.seen.slice(1).map((e) => e.event).join(', ') || 'nothing'}`);

    // ═══ 6. the drag ═══
    step(6, 'DRAGGING ON THE TIMELINE — Nadia is moved, which becomes a PROPOSAL to her');
    mark = await watermark();
    const proposeTo = P.proposeTo; // allocated with the day plan: clear of s2, s3 and the break
    const drag = await api('barber', 'PUT', `/appointments/${booked.nadia}/reschedule`, { date: today(), time: proposeTo });
    const nadiaRow = (await sql(
      `SELECT to_char(time,'HH24:MI') t, to_char(proposed_time,'HH24:MI') pt, proposal_expires_at FROM appointments WHERE id=$1`,
      [booked.nadia])).rows[0];
    check('the drag proposes instead of moving the appointment',
      drag.status === 200 && nadiaRow.pt === proposeTo && nadiaRow.t === S.s2,
      `${why(drag)} — still at ${nadiaRow?.t}, proposing ${nadiaRow?.pt}`);
    const nadiaNotifs = await awaitNotifs(byEmail.nadia.id, mark, (r) => r.some((n) => n.type === 'appointment.reschedule.proposed.client'));
    check('Nadia is asked to answer the new time', nadiaNotifs.some((n) => n.type === 'appointment.reschedule.proposed.client'),
      types(nadiaNotifs).join(', ') || 'nothing');
    const held = await api('leila', 'POST', '/appointments', {
      barber_id: barber.id, service_id: service0.id, date: today(), time: proposeTo, notes: '__workday hold probe',
    });
    check('the proposed time is HELD — another client cannot book it', held.status === 409, why(held));

    // ═══ 7. decline ═══
    step(7, 'NADIA SAYS NO — the proposal is dropped and her original time stands');
    mark = await watermark();
    // The route reads a boolean `accept` — the same body the client portal sends.
    const decline = await api('nadia', 'PUT', `/appointments/${booked.nadia}/reschedule/respond`, { accept: false });
    const afterDecline = (await sql(`SELECT to_char(time,'HH24:MI') t, proposed_time FROM appointments WHERE id=$1`, [booked.nadia])).rows[0];
    check('the appointment never moved', decline.status === 200 && afterDecline.t === S.s2 && afterDecline.proposed_time === null,
      `${why(decline)} — at ${afterDecline?.t}`);
    const barberAfterDecline = await awaitNotifs(barber.id, mark, (r) => r.some((n) => n.type === 'appointment.reschedule.declined.barber'));
    check('the barber is told the client declined', barberAfterDecline.some((n) => n.type === 'appointment.reschedule.declined.barber'),
      types(barberAfterDecline).join(', ') || 'nothing');

    // ═══ 8. accept ═══
    step(8, 'ANOTHER MOVE, ACCEPTED — Leila takes a later time; her old slot is freed');
    // Move her LATER and clear of everything else: a 5-minute nudge (what run 1
    // did) leaves the old slot overlapping the new one, so it never really frees.
    //
    // Her time is a 5-minute mark, but the availability grid is a 15-minute
    // lattice anchored to the rota start — so an off-grid booking is covered by
    // the ticks that OVERLAP it, and there is no tick carrying its exact time.
    // Ask those ticks, not one exact time, or the freed slot looks "missing".
    const coveredBy = (list) => (list || []).filter((x) =>
      toMin(x.time) < toMin(S.s3) + service0.duration_minutes &&
      toMin(x.time) + service0.duration_minutes > toMin(S.s3));
    const availability = async () => (await api('sara', 'GET',
      `/barbers/${barber.id}/available-slots?date=${today()}&duration=${service0.duration_minutes}&service_id=${service0.id}`)).body?.data?.slots;
    const ticksWhileBooked = coveredBy(await availability());
    const newForLeila = P.newForLeila;
    await api('barber', 'PUT', `/appointments/${booked.leila}/reschedule`, { date: today(), time: newForLeila });
    const acceptMove = await api('leila', 'PUT', `/appointments/${booked.leila}/reschedule/respond`, { accept: true });
    const leilaRow = (await sql(`SELECT to_char(time,'HH24:MI') t, status FROM appointments WHERE id=$1`, [booked.leila])).rows[0];
    check('the appointment moved for real', acceptMove.status === 200 && leilaRow.t === newForLeila, `${why(acceptMove)} — now at ${leilaRow?.t} (was ${S.s3})`);
    await wait(500);
    logSince('after the accepted move', /Waiting|Freed|Offer|refill/i);
    const freedTicks = coveredBy(await availability());
    check('the abandoned slot is bookable again',
      ticksWhileBooked.length > 0 && ticksWhileBooked.every((x) => x.available === false) && freedTicks.some((x) => x.available === true),
      ticksWhileBooked.length
        ? `${S.s3} blocked while booked (${ticksWhileBooked.map((x) => `${clock5(x.time)}=${x.available}`).join(' ')}), now ${freedTicks.map((x) => `${clock5(x.time)}=${x.available}`).join(' ')} (she moved to ${newForLeila})`
        : `${S.s3} is not covered by any tick`);

    // ═══ 9. waiting list catches a cancellation ═══
    step(9, 'THE WAITING LIST — a client waiting for today gets the slot Omar hands back');
    mark = await watermark();
    const join = await api('ali', 'POST', '/waiting-list/join', {
      barber_id: barber.id, preferred_date: today(), preferred_time: S.s1, service_id: service0.id,
    });
    check('Ali joins the waiting list for today', [200, 201].includes(join.status), why(join));
    const cancelOmar = await api('omar', 'PUT', `/appointments/${booked.omar}/cancel`);
    const omarRow = (await sql('SELECT status FROM appointments WHERE id=$1', [booked.omar])).rows[0];
    check('Omar cancels his confirmed appointment', cancelOmar.status === 200 && omarRow.status === 'cancelled', why(cancelOmar));
    await wait(800);
    logSince('after the cancellation', /Waiting|Freed|Offer|refill/i);
    const offer = (await sql(
      `SELECT w.id, w.status, w.offer_expires_at, w.offered_appointment_id hold, a.status hold_status,
              to_char(a.time,'HH24:MI') t, a.booking_source
         FROM waiting_list w LEFT JOIN appointments a ON a.id = w.offered_appointment_id
        WHERE w.client_id = $1 AND w.status = 'offered' ORDER BY w.updated_at DESC LIMIT 1`, [byEmail.ali.id]
    )).rows[0];
    check('the freed slot is offered to Ali automatically', Boolean(offer && offer.hold && offer.t === S.s1),
      offer ? `offer on ${offer.t} (${offer.booking_source}), hold ${offer.hold_status}` : 'no offer created');
    if (offer) createdIds.appointments.push(offer.hold);
    const aliNotifs = await awaitNotifs(byEmail.ali.id, mark, (r) => r.some((n) => n.type === 'waitinglist.offer.client'));
    check('Ali is told a spot opened, with a deadline', aliNotifs.some((n) => n.type === 'waitinglist.offer.client'),
      types(aliNotifs).join(', ') || 'nothing');
    const blocked = await api('sara', 'POST', '/appointments', {
      barber_id: barber.id, service_id: service0.id, date: today(), time: S.s1, notes: '__workday offer probe',
    });
    check('while Ali decides, nobody else can take the slot', blocked.status === 409, why(blocked));
    const accept = offer ? await api('ali', 'PUT', `/waiting-list/offer/${offer.id}/accept`) : { status: 0 };
    const aliAppt = offer ? (await sql('SELECT status, booking_source FROM appointments WHERE id=$1', [offer.hold])).rows[0] : null;
    check('Ali accepts — the hold becomes his real appointment',
      accept.status === 200 && aliAppt?.status === 'confirmed', `${why(accept)} → ${aliAppt?.status}`);
    const barberFilled = await awaitNotifs(barber.id, mark, (r) => r.some((n) => n.type === 'waitinglist.filled.barber'));
    check('the barber is told the gap was filled', barberFilled.some((n) => n.type === 'waitinglist.filled.barber'),
      types(barberFilled).join(', ') || 'nothing');

    // ═══ 9b. REGRESSION: an accepted offer is a real appointment again ═══
    step('9b', 'AN ACCEPTED OFFER IS WORKABLE — the bug this run found');
    // The completion itself runs in step 13b, after the clock has walked past
    // s1. Completing a slot that has NOT started is refused by the API on
    // purpose, so calling it here only ever tested the time guard — the check
    // could never reach the accepted-offer path it exists to guard.
    aliHold = offer ? offer.hold : null;
    note(aliHold ? `Ali's accepted offer sits at ${S.s1} — worked in step 13b, once the slot has started`
                 : 'no accepted offer was created — nothing to work');

    // ═══ 10. walk-in + bump ═══
    step(10, 'A WALK-IN ARRIVES — and is bumped forward when an earlier slot frees');
    mark = await watermark();
    // Buzz Cut (the shortest service): the bump's gap check requires the walk-in's
    // service to FIT the freed slot's gap, and s4→s1 is a 20-minute gap.
    const walkin = await api('barber', 'POST', '/appointments/walk-in', {
      service_id: services[0].id, date: today(), time: S.s5, client_name: 'Momo Walkin',
      client_phone: '+21655000123', notes: '__workday walk-in',
    });
    const walkinRow = (await sql(
      `SELECT id, is_walkin, status, client_id, to_char(time,'HH24:MI') t FROM appointments WHERE notes='__workday walk-in'`
    )).rows[0];
    check('the barber takes a walk-in for later today',
      walkin.status === 201 && walkinRow?.is_walkin && walkinRow?.status === 'confirmed', `${why(walkin)} — at ${walkinRow?.t}`);
    if (walkinRow) {
      createdIds.appointments.push(walkinRow.id);
      createdIds.users.push(walkinRow.client_id);
    }
    const cancelSara = await api('barber', 'PUT', `/appointments/${booked.sara}/status`, { status: 'cancelled' });
    check('the barber cancels Sara (she phoned in)', cancelSara.status === 200, why(cancelSara));
    await wait(800);
    logSince('after the staff cancellation', /Waiting|Freed|Walk-in|bump|Offer/i);
    const bumpHold = (await sql(
      `SELECT id, status, notes, to_char(time,'HH24:MI') t FROM appointments
        WHERE booking_source='walkin_hold' AND status='pending' AND notes LIKE 'Move walk-in%'
        ORDER BY created_at DESC LIMIT 1`
    )).rows[0];
    check('the walk-in is OFFERED the freed earlier slot', bumpHold?.t === S.s4,
      bumpHold ? `prompt on ${bumpHold.t}: "${bumpHold.notes}" — expected ${S.s4}` : 'no bump offered');
    const walkinNotifs = await awaitNotifs(barber.id, mark, (r) => r.some((n) => n.type === 'waitinglist.walkin.barber'));
    check('the barber is asked whether to move the walk-in up',
      walkinNotifs.some((n) => n.type === 'waitinglist.walkin.barber'), types(walkinNotifs).join(', ') || 'nothing');
    if (bumpHold) {
      createdIds.appointments.push(bumpHold.id);
      const bumpAccept = await api('barber', 'PUT', `/waiting-list/walkin/${bumpHold.id}/accept`);
      const holdAfter = (await sql(`SELECT status FROM appointments WHERE id=$1`, [bumpHold.id])).rows[0];
      const originalAfter = walkinRow ? (await sql(`SELECT status FROM appointments WHERE id=$1`, [walkinRow.id])).rows[0] : null;
      check('accepting moves the walk-in into the earlier slot and releases his old one',
        bumpAccept.status === 200 && holdAfter?.status === 'confirmed' && originalAfter?.status === 'cancelled',
        `${why(bumpAccept)} — held row ${holdAfter?.status}, original ${originalAfter?.status}`);
      // The completion runs in step 13b: same reason as 9b — a booking whose
      // slot has not started cannot be completed, and s4 is minutes away.
      bumpHoldId = bumpHold.id;
      note(`the bumped walk-in sits at ${S.s4} — worked in step 13b, once the slot has started`);
    }
    await wait(400);

    // ═══ 11. no-show ═══
    step(11, `NO-SHOW — a client who was due at ${pastTime} never turned up`);
    mark = await watermark();
    const credBefore = (await sql('SELECT score FROM credibility WHERE client_id=$1', [byEmail.hassan.id])).rows[0]?.score;
    const noShow = await api('barber', 'PUT', `/appointments/${noShowFixtureId}/no-show`);
    const nsRow = (await sql('SELECT status FROM appointments WHERE id=$1', [noShowFixtureId])).rows[0];
    const credAfter = (await sql('SELECT score FROM credibility WHERE client_id=$1', [byEmail.hassan.id])).rows[0]?.score;
    check('the appointment is closed as a no-show', noShow.status === 200 && nsRow.status === 'cancelled', `${why(noShow)} → ${nsRow?.status}`);
    check('the client takes the credibility penalty', Number(credAfter) < Number(credBefore), `${credBefore} → ${credAfter}`);
    const hassanNotifs = await awaitNotifs(byEmail.hassan.id, mark, (r) => r.some((n) => n.type === 'appointment.no_show.client'));
    check('the client is told they were marked no-show', hassanNotifs.some((n) => n.type === 'appointment.no_show.client'),
      types(hassanNotifs).join(', ') || 'nothing');
    note('a no-show happens AFTER the slot has passed, so there is nothing left to re-offer');

    // ═══ 12. two sweep-only outcomes, then the clock has to do the work ═══
    step(12, 'THE CLOCK DOES ITS PART — two things only the minute-by-minute sweep can do');
    const joinNadia = await api('nadia', 'POST', '/waiting-list/join', {
      barber_id: barber.id, preferred_date: today(), preferred_time: slotIn(175), service_id: service0.id,
    });
    const joinSara = await api('sara', 'POST', '/waiting-list/join', {
      barber_id: barber.id, preferred_date: today(), preferred_time: slotIn(185), service_id: service0.id,
    });
    check('two clients queue for the rest of the day', [joinNadia.status, joinSara.status].every((s) => [200, 201].includes(s)),
      `${joinNadia.status}/${joinSara.status} ${why(joinSara)}`);
    // Free a slot LATER than the walk-in's place in the queue, so it cannot be
    // bumped into by the walk-in and must reach the waiting list.
    const lateFree = P.lateFree; // later than the walk-in, so only the waiting list can take it
    const bookLeila = await api('leila', 'POST', '/appointments', {
      barber_id: barber.id, service_id: service0.id, date: today(), time: lateFree, notes: '__workday late cancel',
    });
    if (bookLeila.body?.data?.id) createdIds.appointments.push(bookLeila.body.data.id);
    const cancelLeila = await api('leila', 'PUT', `/appointments/${bookLeila.body?.data?.id}/cancel`);
    check('a late slot is freed so an offer goes out', cancelLeila.status === 200, `${why(cancelLeila)} at ${lateFree}`);
    await wait(700);
    const ignoredOffer = (await sql(
      // w.client_id is REQUIRED: step 13 looks for the "your offer lapsed" notice
      // in the inbox of whoever held the offer. Without it the lookup silently
      // fell back to Nadia, so the notice the app did send to Sara was reported
      // as missing.
      `SELECT w.id, w.client_id, w.offer_expires_at, u.name, to_char(a.time,'HH24:MI') t, a.id hold
         FROM waiting_list w LEFT JOIN appointments a ON a.id = w.offered_appointment_id
         LEFT JOIN users u ON u.id = w.client_id
        WHERE w.status='offered' ORDER BY w.updated_at DESC LIMIT 1`
    )).rows[0];
    check('the offer went to the first waiting client', Boolean(ignoredOffer),
      ignoredOffer ? `${ignoredOffer.name} for ${ignoredOffer.t}, expires ${new Date(ignoredOffer.offer_expires_at).toISOString().substring(11, 19)}Z` : 'no offer');
    if (ignoredOffer?.hold) {
      createdIds.appointments.push(ignoredOffer.hold);
      // Guard intact: a hold nobody answered must still refuse to be completed
      const notYet = await api('barber', 'PUT', `/appointments/${ignoredOffer.hold}/status`, { status: 'completed' });
      check('an UNANSWERED hold still refuses to be completed', notYet.status === 400, why(notYet));
    }
    // A booking 37 minutes out is OUTSIDE the 30-minute reminder window, so the
    // instant path must NOT fire — only the sweep can, once the clock walks it in.
    const lateTime = P.lateTime; // ~40 min out: too early for the instant 30m reminder
    const lateBooking = await api('hassan', 'POST', '/appointments', {
      barber_id: barber.id, service_id: service0.id, date: today(), time: lateTime, notes: '__workday late booking',
    });
    if (lateBooking.body?.data?.id) createdIds.appointments.push(lateBooking.body.data.id);
    const lateRow = (await sql(`SELECT id, reminders_sent, to_char(time,'HH24:MI') t FROM appointments WHERE notes='__workday late booking'`)).rows[0];
    const minutesAway = Math.round(msUntilTime(lateTime) / 60000);
    check(`a booking ${minutesAway} min out gets no instant reminder (outside the 30m window)`,
      Boolean(lateRow) && !String(lateRow.reminders_sent || '').includes('30m'),
      `${why(lateBooking)} at ${lateTime}, reminders_sent="${lateRow?.reminders_sent || ''}"`);

    const offerExpiryMs = ignoredOffer?.offer_expires_at ? new Date(ignoredOffer.offer_expires_at).getTime() : 0;
    // The 30m reminder is due only while the appointment is 20–35 minutes away,
    // so wait until it is 34 minutes out: still too early for the instant path on
    // booking, already inside the band for the sweep.
    const waitUntil = Math.max(offerExpiryMs + 30_000, nowMs() + msUntilTime(lateTime) - 34 * 60_000);
    const waitMin = Math.max(0, Math.round((waitUntil - nowMs()) / 60000));
    emit(`\n   ⏳ real clock: the offer lapses at ${offerExpiryMs ? new Date(offerExpiryMs).toISOString().substring(11, 19) + 'Z' : 'n/a'},`);
    emit(`      the reminder window opens at ${H(nowMs() + msUntilTime(lateTime) - 35 * 60_000)}.`);
    emit(`      waiting ${waitMin} minute(s) — nothing but the sweep can send either.`);
    let last = -1;
    // The wait is ~6–11 minutes in practice (the offer's 5-minute window and
    // the reminder band set it). The guard only exists to stop an absurd sleep;
    // at 12 it sat close enough to a real wait to silently skip the step.
    while (nowMs() < waitUntil && waitMin <= 20) {
      await wait(15_000);
      const left = Math.ceil((waitUntil - nowMs()) / 1000);
      if (Math.floor(left / 30) !== last) { last = Math.floor(left / 30); process.stdout.write(`      … ${left}s to go\n`); }
    }

    step(13, "THE CRON TICK — the same endpoint cron-job.org calls, doing the minute's work");
    const cron = await fetch(`${ORIGIN}/api/v1/cron/run`, { method: 'POST', headers: { 'x-cron-secret': process.env.CRON_SECRET } });
    const cronBody = await cron.json().catch(() => ({}));
    check('the scheduled sweep runs on demand', cron.status === 200 && cronBody.ok === true, `HTTP ${cron.status} ${JSON.stringify(cronBody).slice(0, 110)}`);
    logSince('the sweep', /Proposal expired|Offer|expired|reminder|Waiting/i);
    const lateAfter = (await sql('SELECT reminders_sent FROM appointments WHERE id=$1', [lateRow.id])).rows[0];
    check('the 30-minute reminder was sent BY THE SWEEP', String(lateAfter.reminders_sent || '').includes('30m'),
      `reminders_sent="${lateAfter.reminders_sent}"`);
    const hassanReminders = (await sql(
      `SELECT type FROM notifications WHERE user_id=$1 AND type LIKE 'reminder.%' AND created_at >= $2::timestamp ORDER BY created_at`,
      [byEmail.hassan.id, watermarkStart])).rows;
    note(`hassan's reminders this run: ${hassanReminders.map((r) => r.type).join(', ') || 'none'}`);
    const expired = ignoredOffer
      ? (await sql('SELECT status, offer_count FROM waiting_list WHERE id=$1', [ignoredOffer.id])).rows[0]
      : null;
    check('the unanswered offer is released instead of blocking the slot',
      Boolean(expired) && expired.status !== 'offered', expired ? `status=${expired.status} offer_count=${expired.offer_count}` : 'no offer to expire');
    const reOffered = ignoredOffer
      ? (await sql(
        `SELECT w.status, u.name FROM waiting_list w LEFT JOIN users u ON u.id=w.client_id
          WHERE w.barber_id=$1 AND w.status='offered' AND w.id <> $2`, [barber.id, ignoredOffer.id])).rows[0]
      : null;
    check('the slot moves on to the next client in line', Boolean(reOffered), reOffered ? `offered to ${reOffered.name}` : 'nobody left in the queue');
    const lapsedNotifs = ignoredOffer
      ? await awaitNotifs(ignoredOffer.client_id || byEmail.nadia.id, watermarkStart, (r) => r.some((n) => n.type === 'waitinglist.expired.client'))
      : [];
    check('the client whose offer lapsed is told they stay on the list',
      lapsedNotifs.some((n) => n.type === 'waitinglist.expired.client'), types(lapsedNotifs).join(', ') || 'nothing');

    // ═══ 13b. work the bookings the day produced ═══
    // Both of these complete a booking whose SOURCE is the interesting part: an
    // accepted waiting-list offer, and a walk-in the barber bumped forward.
    // Completing either is only meaningful once its slot has started, so both
    // wait for the clock (bounded) instead of failing on the time guard.
    step('13b', 'WORKING THE BOOKINGS THE DAY PRODUCED — completable only after their slot starts');
    if (aliHold) {
      const w = await waitForStart(S.s1);
      if (!w.started) {
        skip('the ACCEPTED offer can be completed like any booking',
          `its slot (${S.s1}) is ${Math.round(w.left / 60_000)} min away — past this run's wait`);
      } else {
        const completeAli = await api('barber', 'PUT', `/appointments/${aliHold}/status`, { status: 'completed' });
        const aliDone = (await sql('SELECT status FROM appointments WHERE id=$1', [aliHold])).rows[0];
        check('the ACCEPTED offer can be completed like any booking',
          completeAli.status === 200 && aliDone?.status === 'completed', `${why(completeAli)} → ${aliDone?.status}`);
        const credAli = (await sql('SELECT score FROM credibility WHERE client_id=$1', [byEmail.ali.id])).rows[0];
        note(`Ali's credibility after the completed visit: ${credAli?.score}`);
      }
    } else {
      skip('the ACCEPTED offer can be completed like any booking', 'no accepted offer was created');
    }
    if (bumpHoldId) {
      const w = await waitForStart(S.s4);
      if (!w.started) {
        skip('the bumped walk-in can then be completed (same guard)',
          `its slot (${S.s4}) is ${Math.round(w.left / 60_000)} min away — past this run's wait`);
      } else {
        const bumpedDone = await api('barber', 'PUT', `/appointments/${bumpHoldId}/status`, { status: 'completed' });
        check('the bumped walk-in can then be completed (same guard)', bumpedDone.status === 200, why(bumpedDone));
      }
    } else {
      skip('the bumped walk-in can then be completed (same guard)', 'no bump offer was created');
    }

    // ═══ 14. what the day produced ═══
    step(14, 'WHAT THE DAY PRODUCED');
    const after = (await sql(`SELECT
        (SELECT count(*)::int FROM appointments) appointments,
        (SELECT count(*)::int FROM notifications) notifications,
        (SELECT count(*)::int FROM waiting_list) waiting_list,
        (SELECT count(*)::int FROM users) users,
        (SELECT count(*)::int FROM client_errors) client_errors`)).rows[0];
    emit(`   created: ${after.appointments - baselineCounts.appointments} appointments · ${after.notifications - baselineCounts.notifications} notifications · ` +
      `${after.waiting_list - baselineCounts.waiting_list} waiting rows · ${after.users - baselineCounts.users} user (the walk-in)`);
    const dayRows = (await sql(
      `SELECT to_char(a.time,'HH24:MI') t, a.status, a.service_name, COALESCE(a.booking_source,'client') src, a.is_walkin, u.name client
         FROM appointments a LEFT JOIN users u ON u.id=a.client_id
        WHERE a.barber_id=$1 AND a.id = ANY($2::uuid[]) ORDER BY a.time`,
      [barber.id, createdIds.appointments.filter((id) => id !== noShowFixtureId)])).rows;
    emit("\n   the barber's day as the app now shows it:");
    for (const r of dayRows) {
      emit(`     ${r.t}  ${String(r.status).padEnd(10)} ${String(r.service_name).slice(0, 18).padEnd(19)} ` +
        `${String(r.client || '—').slice(0, 16).padEnd(17)} ${r.is_walkin ? 'walk-in ' : ''}${r.src}`);
    }
    step(15, 'REALTIME — what each open screen was told, instantly');
    for (const s of streams) emit(`   ${s.name.padEnd(7)} received ${s.seen.length} event(s): ${[...new Set(s.seen.map((e) => e.event))].join(', ') || 'none'}`);

    // The bus is SCOPED now: a screen is handed only the events that concern the
    // person behind it. The old broadcast meant omar's phone sat through every
    // other customer's booking, offer, message and notification — ids it could do
    // nothing with, and each one made it refetch its own data anyway.
    const payloadOf = (e) => (e.data && typeof e.data === 'object' ? e.data : {});

    // `waiting:changed {joined|left}` is queue-wide BY DESIGN: joining or leaving
    // renumbers everyone behind you, so the whole queue for that barber/date is
    // its audience. Every other event a client receives must name them.
    const queueWide = (e) => e.event === 'waiting:changed' && ['joined', 'left'].includes(payloadOf(e).type);
    const concerns = (e, id) => {
      const p = payloadOf(e);
      switch (e.event) {
        case 'notification:new':
        case 'message:read':     return p.userId === id;
        case 'message:new':      return p.senderId === id || p.receiverId === id;
        case 'appointment:changed':
        case 'waiting:changed':
        case 'waiting:offer':    return p.clientId === id;
        default:                 return false; // users/timeoff/availability: staff consoles
      }
    };
    const clientStreams = streams.filter((s) => s.role === 'client');
    const stray = clientStreams.flatMap((s) =>
      s.seen
        .filter((e) => !queueWide(e) && !concerns(e, s.id))
        .map((e) => `${s.name} ← ${e.event} ${JSON.stringify(e.data).slice(0, 90)}`)
    );
    check("no client's screen hears another customer's activity", stray.length === 0,
      stray.length ? `${stray.length} stray event(s): ${stray.slice(0, 3).join(' | ')}`
        : `${clientStreams.reduce((n, s) => n + s.seen.length, 0)} event(s) across ${clientStreams.length} client screens, every one of them their own`);

    // Even the events a client IS meant to receive must not carry anyone else's
    // details — no names, no services, just the ids the screen already knows.
    const names = clientRows.map((c) => c.name).filter(Boolean);
    const services_ = services.map((s) => s.name);
    const personalInClientStream = (stream) => stream.seen.filter((e) => {
      const j = JSON.stringify(e.data);
      return names.some((n) => j.includes(n)) || services_.some((n) => j.includes(n));
    });
    const leak = personalInClientStream(omarStream);
    check("a client's stream carries no other client's personal data", leak.length === 0,
      leak.length ? `${leak.length} payload(s) leak a name/service: ${JSON.stringify(leak[0]).slice(0, 130)}` : 'ids, types and urls only');

    const counts = [...new Set(streams.map((s) => s.seen.length))];
    note(`screens received ${streams.map((s) => `${s.name}=${s.seen.length}`).join(' ')}`);
    note(counts.length === 1
      ? '  → every screen was told the same number of events (coincidence of this day, not a broadcast)'
      : '  → each screen received its own share — the barber and the owner see the shop, a client sees only their own');
    note('  → a client phone no longer wakes up for another customer\'s booking, offer, message or notification.');

    step(16, 'HOW THE APP HELD UP — errors, and what the logs said');
    const fives = fiveHundreds();
    check('no 5xx answers during the day', fives.length === 0, fives.slice(0, 3).join(' | '));
    const errs = errorLines();
    if (errs.length) {
      emit('   error-ish lines in the server log:');
      for (const e of errs) emit(`     ${e.slice(0, 150)}`);
    } else emit('   the server log is clean of errors');
    const newErrors = (await sql(
      `SELECT source, severity, left(coalesce(url,''),30) url, left(coalesce(message,''),60) message, count(*)::int c
         FROM client_errors WHERE created_at >= $1::timestamp GROUP BY 1,2,3,4 ORDER BY c DESC LIMIT 8`, [watermarkStart])).rows;
    if (newErrors.length) {
      emit("   the owner's error monitor recorded:");
      for (const e of newErrors) emit(`     ${e.severity || ''} ${e.source || ''} ${e.url} — ${e.message} (x${e.c})`);
    } else emit("   nothing new in the owner's client-error monitor");
    void ownerStream;

    note(`the day's rows are kept on purpose so it can be explored in the UI — undo with: node scripts/__workday.js --cleanup`);
  } finally {
    // ── restoration always happens, even if a check threw ──
    if (!KEEP_OPEN) {
      await sql(`UPDATE barber_availability SET start_time=$1 WHERE barber_id=$2 AND day_of_week=$3`,
        [rota.start_time, barber.id, dow]);
    }
    await sql('DELETE FROM appointments WHERE id=$1', [noShowFixtureId]);
    createdIds.appointments = createdIds.appointments.filter((id) => id !== noShowFixtureId);
    createdIds.appointments.push(...(await trackAppt()).filter((id) => !apptsBefore.has(id)));
    createdIds.waiting.push(...(await trackWait()).filter((id) => !waitBefore.has(id)));
    createdIds.users.push(...(await trackUser()).filter((id) => !usersBefore.has(id)));
    // the no-show fixture may have spawned its own notifications; the manifest
    // window + cast covers them because the fixture user is a client in the cast
    manifest.created = {
      appointments: [...new Set(createdIds.appointments)],
      waiting: [...new Set(createdIds.waiting)],
      users: [...new Set(createdIds.users)],
    };
    const heldOut = (await sql(`SELECT id FROM appointments`)).rows.map((r) => r.id).filter((id) => !apptsBefore.has(id));
    manifest.created.appointments = [...new Set(manifest.created.appointments.concat(heldOut))];
    persistManifest();
    for (const s of streams) s.ctrl.abort();
  }

  const skippedChecks = results.filter((r) => r.skipped);
  const failedChecks = results.filter((r) => !r.ok && !r.skipped);
  const ran = results.length - skippedChecks.length;
  failed = failedChecks.length;
  emit(`\n${'='.repeat(72)}`);
  emit(`${ran - failed}/${ran} checks passed — the simulated day is on the books` +
    (skippedChecks.length ? `  ·  ${skippedChecks.length} skipped (not counted)` : ''));
  if (failed) for (const f of failedChecks) emit(`  ✗ ${f.name} — ${f.detail}`);
  if (skippedChecks.length) for (const s of skippedChecks) emit(`  ⏭ ${s.name} — not run`);
  emit(`   manifest: ${MANIFEST}`);
  emit('='.repeat(72));

  await pool.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error('\nWORKDAY SIMULATION CRASHED:', e);
  persistManifest();
  console.error('   the manifest was saved where reachable - undo with: node scripts/__workday.js --cleanup');
  try { await pool.end(); } catch {}
  process.exit(1);
});
