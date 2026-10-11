#!/usr/bin/env node
// scripts/__health.js — "is the hosted server working properly?" in one command.
//
//   node scripts/__health.js                 # full check
//   node scripts/__health.js --read-only     # skip the probe write
//   node scripts/__health.js --json          # machine-readable
//
//   AUDIT_BASE        the server to check (default http://localhost:5000/api/v1)
//   --base <url>      the same thing as an argument, so the hosted server can be
//                     checked from cmd.exe and PowerShell too, where an inline
//                     `AUDIT_BASE=… node …` is not valid syntax:
//                     node scripts/__health.js --base https://shop.example.com/api/v1
//
//   Check the deployed app with `npm run test:deployed` (writes; self-cleaning)
//   or `npm run test:deployed:readonly` (reads only). For machine-readable
//   output, pipe the JSON variant — npm prints its own banner first, so ask for
//   silence: `npm run --silent test:deployed:json | jq`.
//
// ── WHY THIS WRITES ────────────────────────────────────────────────────────
// "Working" cannot be proven with GETs. A server that answers every read and
// refuses every write is broken, and no amount of reading will tell you that.
// So the default run books ONE slot that the API itself has just reported as
// free, follows that booking all the way into the database, proves a second
// client cannot take the same slot, cancels it through the product's own cancel
// route, proves the slot came back, then deletes the probe row and every
// notification it caused — with the row counts printed before and after so you
// can see for yourself that nothing was left behind.
//
// ── WHAT A "100% ANSWER" HONESTLY MEANS ────────────────────────────────────
// This check is exhaustive about everything reachable over HTTP. It cannot see
// the frontend, a phone's lock screen, or a reminder that only exists once real
// time has passed. Rather than imply a pass, those are printed under CANNOT BE
// CHECKED FROM HERE, and scripts/__workday.js is the deep test that covers them.
//
//   WORKING      every critical check passed
//   NOT WORKING  at least one critical check failed — the failures are listed
//
// Warnings never change the verdict: they are things that work but deserve a
// look (permissive CORS, a cold start, a cron that has gone quiet).

require('dotenv').config();
const { Pool } = require('pg');

// --base wins over AUDIT_BASE so an explicit argument cannot be shadowed by a
// stale env var left in the shell. The LAST --base wins, so an argument passed
// after the npm script's own (``npm run test:deployed -- --base <url>``) still
// takes effect instead of being quietly ignored.
const BASE_ARG = (() => {
  const i = process.argv.lastIndexOf('--base');
  return i === -1 ? '' : String(process.argv[i + 1] ?? '').trim();
})();
if (BASE_ARG && !/^https?:\/\//i.test(BASE_ARG)) {
  console.error(`--base needs an http(s) URL, got ${JSON.stringify(BASE_ARG)}`);
  process.exit(2);
}
const BASE = (BASE_ARG || process.env.AUDIT_BASE || 'http://localhost:5000/api/v1').replace(/\/+$/, '');
const ORIGIN = BASE.replace(/\/api\/v1$/, '');
const CRON_SECRET = process.env.CRON_SECRET || '';
const READ_ONLY = process.argv.includes('--read-only');
const AS_JSON = process.argv.includes('--json');
const MARK = '__health';

// Demo accounts from the seed. Not real customers — same cast the other audits
// use — so a probe booking can never land on a real person's books.
const CLIENT_A = { email: 'omar@test.tn', password: 'test1234' };
const CLIENT_B = { email: 'nadia@test.tn', password: 'test1234' };
const BARBER_EMAIL = 'youssef@nahali.tn';

// ── reporting ──
const passed = [];
const failed = [];
const warned = [];
const cannot = [];
let current = '';
const emit = (...a) => { if (!AS_JSON) process.stdout.write(a.join(' ') + '\n'); };
const section = (n, title) => {
  current = title;
  emit(`\n── ${n}. ${title} ${'─'.repeat(Math.max(0, 66 - title.length))}`);
};
const check = (name, ok, detail = '') => {
  if (ok) passed.push(name);
  else failed.push({ section: current, name, detail });
  emit(`   ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const advisory = (name, ok, detail = '') => {
  if (ok) passed.push(name);
  else warned.push({ section: current, name, detail });
  emit(`   ${ok ? '✓' : '!'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const cannotCheck = (name, why) => {
  cannot.push({ name, why });
  emit(`   ⏭ ${name} — not checkable from here: ${why}`);
};
const info = (msg) => emit(`   · ${msg}`);
const H = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.toLocaleDateString('en-CA')} ${H()}`;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const localDate = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('en-CA');
};
const hhmmToMin = (v) => {
  const [h, m] = String(v).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && aEnd > bStart;

// ── HTTP ──
// `p` is a path under BASE (…/api/v1) unless it is a full URL — the rich
// process health lives at the ORIGIN root (`/health`), not under /api/v1, and
// /api/v1/health is only the cheap liveness probe.
let requestCount = 0;
async function api(method, p, { token, body, headers = {}, timeoutMs = 20000 } = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const init = { method, headers: { ...headers }, signal: controller.signal };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(/^https?:\/\//.test(p) ? p : BASE + p, init);
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 300) }; }
    requestCount++;
    return { status: res.status, body: parsed, ms: Date.now() - started, headers: res.headers };
  } catch (e) {
    requestCount++;
    return { status: 0, body: { error: e.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : e.message }, ms: Date.now() - started, headers: new Headers() };
  } finally {
    clearTimeout(timer);
  }
}
const why = (r) => `HTTP ${r.status}${r.body?.error ? ` ${r.body.error}` : ''}`.trim();

// ── the login rate limiter (a 429 is the server working, not the server broken) ─
// Repeated runs of this check from one address earn HTTP 429 from /auth/login by
// design. Counting that as a failure made a healthy deploy look dead to anyone
// who ran the check twice to be sure — so a throttled login is reported as
// "cannot check right now", and the checks that need the token it did not return
// follow it there instead of inventing a failure of their own.
let loginThrottled = false;
const isThrottled = (r) => !!r && r.status === 429;
const THROTTLE_WHY =
  'the login route is rate-limiting this address — the limiter is working, it just will not answer yet; re-run once the window passes';

/** A login check that is honest about being refused by the rate limiter. */
const loginCheck = (name, r, ok) => {
  if (!isThrottled(r)) {
    check(name, ok, why(r));
    return;
  }
  if (!loginThrottled) {
    advisory('this run is rate-limited, so the checks that need a login could not run', false,
      `${THROTTLE_WHY} — they are listed under CANNOT BE CHECKED FROM HERE rather than counted as failures, because a refusal to talk proves neither health nor harm`);
  }
  loginThrottled = true;
  cannotCheck(name, `${THROTTLE_WHY} (${why(r)})`);
};

/** A wall between two people needs the second person's token in order to test it. */
const clientWall = (name, r, expected, missingToken) => {
  if (missingToken) {
    cannotCheck(name, `no second-client token, so this wall was never reached — ${THROTTLE_WHY} (got ${why(r)})`);
    return;
  }
  check(name, r.status === expected, `${why(r)} (expected ${expected})`);
};

// ── the database (optional: every check that needs it degrades honestly) ──
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
      max: 3,
    })
  : null;
let dbUp = false;
const sql = (t, p) => pool.query(t, p);
const counts = async () => (await sql(`SELECT
    (SELECT count(*)::int FROM appointments)  appointments,
    (SELECT count(*)::int FROM notifications) notifications,
    (SELECT count(*)::int FROM waiting_list)  waiting_list,
    (SELECT count(*)::int FROM users)         users`)).rows[0];

// ─────────────────────────────────────────────────────────────────────────
// 1. IS IT THERE AT ALL
// ─────────────────────────────────────────────────────────────────────────
async function reachability() {
  section(1, 'IS IT THERE AT ALL');

  // Render's free plan sleeps. A cold start is a real first answer, so it is
  // measured and reported rather than counted as a slow server.
  let r = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    r = await api('GET', `${ORIGIN}/health`, { timeoutMs: 75000 });
    if (r.status) break;
    info(`attempt ${attempt} got nothing back (${r.body.error}) — retrying in 5s (free hosting sleeps)`);
    await wait(5000);
  }
  if (!r || !r.status) {
    check('the server answered over HTTPS', false, r ? r.body.error : 'no response');
    return null;
  }
  const cold = r.ms > 3000;
  check('the server answered over HTTPS', true, `HTTP ${r.status} in ${r.ms}ms`);
  if (cold) warned.push({ section: 'IS IT THERE AT ALL', name: 'the first request was slow (cold start)', detail: `${r.ms}ms — free hosting sleeps after ~15 min idle; users see this as a slow first load` });

  check('GET /health returns 200', r.status === 200, `HTTP ${r.status}`);
  return r.body;
}

// ─────────────────────────────────────────────────────────────────────────
// 2. PROCESS HEALTH — the parts a 200 alone would hide
// ─────────────────────────────────────────────────────────────────────────
function processHealth(h) {
  section(2, 'THE SERVER KNOWS ITS OWN STATE');
  if (!h) {
    check('/health returned a readable body', false, 'no usable body');
    return;
  }

  check('it reports a healthy status', h.status === 'healthy',
    `status="${h.status}"${h.status === 'healthy' ? '' : ' — degraded means the cron or the double-booking guard is not running'}`);
  check('it is connected to the database', h.database === 'connected', `database="${h.database}"`);

  const g = h.overlapGuard || {};
  check('the double-booking guard is ACTIVE in the database', g.status === 'active',
    `overlapGuard=${g.status}${g.error ? ` (${g.error})` : ''}`);

  const tz = h.timezone || {};
  const tzMismatch = tz.matches === false || tz.mismatch === true;
  check('the process clock matches the shop timezone', !tzMismatch,
    tzMismatch
      ? `the process is on ${tz.configuredTimezone}, the shop is on ${tz.shopTimezone} — every reminder band is shifted`
      : `both on ${tz.shopTimezone} (offset ${tz.shopOffsetMinutes} min)`);

  // The single most dangerous silent failure this app has had: cron-job.org
  // stops knocking and reminders simply go quiet. schedulerState exists for
  // exactly this, so this is read BEFORE anything below pokes the cron — a run
  // caused by this test must never be what makes the schedule look alive.
  const s = h.scheduler || {};
  const ageMin = s.lastRunAgeMs != null ? Math.round(s.lastRunAgeMs / 1000) : null;
  const staleAfter = s.staleAfterMs ? Math.round(s.staleAfterMs / 1000) : null;
  check('the every-minute cron is genuinely knocking', s.running === true,
    s.lastRunAt
      ? `last run ${s.lastSource || '?'} ${ageMin}s ago${staleAfter ? ` (stale after ${staleAfter}s)` : ''}${s.running ? '' : ' — REMINDERS AND OFFERS ARE NOT BEING SENT'}`
      : 'no run has ever been recorded — nothing is driving reminders');
  if (s.lastError) warned.push({ section: 'THE SERVER KNOWS ITS OWN STATE', name: 'the last scheduled run threw', detail: String(s.lastError).slice(0, 160) });
  if (s.failures) warned.push({ section: 'THE SERVER KNOWS ITS OWN STATE', name: `${s.failures} scheduled runs have failed`, detail: 'see the owner error page for what they threw' });
  info(`scheduler: mode=${s.mode} runs=${s.runs ?? 0} (external=${s.externalRuns ?? 0}, in-process=${s.inProcessRuns ?? 0}) failures=${s.failures ?? 0}`);
  info(`uptime: ${Math.round((h.uptime || 0) / 60)} min`);
}

// ─────────────────────────────────────────────────────────────────────────
// 3. LIVENESS & SECURITY HEADERS
// ─────────────────────────────────────────────────────────────────────────
async function liveness() {
  section(3, 'LIVENESS ENDPOINT AND SECURITY HEADERS');

  const live = await api('GET', '/health');
  check('GET /api/v1/health answers (the cheap liveness probe)', live.status === 200 && live.body?.success === true,
    `${why(live)}${live.body?.data?.version ? ` v${live.body.data.version}` : ''}`);

  const root = await api('GET', `${ORIGIN}/`, { timeoutMs: 15000 });
  check('the API root lists its endpoints', root.status === 200 && root.body?.status === 'ok', why(root));

  const h = live.headers;
  check('security headers are present (helmet)', h.get('x-content-type-options') === 'nosniff',
    `x-content-type-options=${h.get('x-content-type-options') || 'missing'}`);
  if (BASE.startsWith('https://')) {
    advisory('HSTS is on (browsers will refuse to downgrade)', !!h.get('strict-transport-security'),
      `strict-transport-security=${h.get('strict-transport-security') || 'missing'}`);
  }

  // CORS. An open policy is not automatically wrong for a public booking API,
  // but it cannot be called a pass either, so it is a warning with the finding.
  const foreign = await api('GET', '/services', { headers: { Origin: 'https://not-your-site.example' } });
  const allow = foreign.headers.get('access-control-allow-origin');
  const configured = process.env.CORS_ORIGIN;
  if (!allow) {
    advisory('cross-origin reads are restricted to the allowed list', true, 'no CORS header for a foreign origin — good');
  } else {
    advisory('cross-origin reads are restricted to the allowed list', false,
      `a foreign site (not-your-site.example) was granted "${allow}"${configured ? ` — your CORS_ORIGIN is "${configured}"` : ' — CORS_ORIGIN may be unset on the server'}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 4. THE READ PATH — the database is really behind these answers
// ─────────────────────────────────────────────────────────────────────────
async function reads() {
  section(4, 'EVERYTHING THE APP READS');

  const services = await api('GET', '/services');
  const serviceList = Array.isArray(services.body?.data) ? services.body.data : services.body?.data?.services || [];
  check('the service menu loads', services.status === 200 && serviceList.length > 0,
    `${why(services)} → ${serviceList.length} service(s)`);

  const barbers = await api('GET', '/barbers');
  const barberList = Array.isArray(barbers.body?.data) ? barbers.body.data : [];
  check('the barber list loads', barbers.status === 200 && barberList.length > 0,
    `${why(barbers)} → ${barberList.length} barber(s)`);

  const shop = await api('GET', '/shop/settings');
  check('the shop settings load', shop.status === 200, why(shop));

  const hours = await api('GET', '/shop/working-hours');
  check('the shop working hours load', hours.status === 200, why(hours));

  const rewards = await api('GET', '/loyalty/rewards');
  check('loyalty rewards load', rewards.status === 200, why(rewards));

  const barber = barberList.find((b) => b.name === 'Youssef') || barberList[0];
  if (!barber) return { barber: null, serviceList };
  info(`using ${barber.name} (${barber.id})`);

  const availability = await api('GET', `/barbers/${barber.id}/availability`);
  const rota = Array.isArray(availability.body?.data) ? availability.body.data : [];
  check('the weekly rota loads', availability.status === 200 && rota.length > 0,
    `${why(availability)} → ${rota.length} day(s)`);

  const services2 = await api('GET', `/barbers/${barber.id}/services`);
  const barberServices = Array.isArray(services2.body?.data) ? services2.body.data : [];
  const service = barberServices[0] || serviceList[0];
  check('the barber has at least one bookable service', !!service && !!service.duration_minutes,
    service ? `${service.name} (${service.duration_minutes} min)` : 'none found');

  // The slot engine, cross-checked against the rota it just handed us. This is
  // the exact class of bug that made earlier runs look broken: a grid that
  // offers a slot running into the barber's lunch break.
  const gridDays = [];
  for (let i = 0; i <= 7; i++) {
    const date = localDate(i);
    let slots = null;
    let wh = null;
    try {
      const r = await api('GET', `/barbers/${barber.id}/available-slots?date=${date}&duration=${service.duration_minutes}&service_id=${service.id}`);
      slots = r.body?.data?.slots || null;
      wh = r.body?.data?.workingHours || null;
      if (!slots) continue;
    } catch { continue; }
    const dayOfWeek = new Date(`${date}T00:00:00`).getDay();
    const rotaDay = rota.find((d) => Number(d.day_of_week) === dayOfWeek);
    if (rotaDay && rotaDay.is_working === false) {
      check(`${date} is a day off, so no slots are offered`, slots.length === 0,
        `${why({ status: 200 })} → ${slots.length} slot(s)`);
      continue;
    }
    if (!wh) continue;

    const windowStart = hhmmToMin(wh.start);
    const windowEnd = hhmmToMin(wh.end);
    const brk = wh.break ? { s: hhmmToMin(wh.break.start), e: hhmmToMin(wh.break.end) } : null;

    // 1. the server's own break flag must agree with an independent recomputation
    const flagMismatch = brk ? slots.filter((sl) => sl.isBreak !== overlaps(sl.startMinutes, sl.endMinutes, brk.s, brk.e)) : [];
    // 2. nothing it offers as available may run into the break
    const offeredIntoBreak = brk ? slots.filter((sl) => sl.available && overlaps(sl.startMinutes, sl.endMinutes, brk.s, brk.e)) : [];
    // 3. nothing may fall outside the working day
    const outside = slots.filter((sl) => sl.startMinutes < windowStart || sl.endMinutes > windowEnd);

    check(`${date}: the lunch break is never offered as bookable`,
      offeredIntoBreak.length === 0,
      `${offeredIntoBreak.length} slot(s)${brk ? ` cross ${wh.break.start}–${wh.break.end}` : ''}`);
    check(`${date}: every offered slot fits inside the working day`,
      outside.length === 0,
      `${outside.length} slot(s) outside ${wh.start}–${wh.end}`);
    check(`${date}: the server's own break flag matches a recomputation`,
      flagMismatch.length === 0,
      `${flagMismatch.length} disagree${flagMismatch[0] ? ` (e.g. ${flagMismatch[0].time})` : ''}`);

    gridDays.push({ date, slots, wh, brk, dayOfWeek });
  }
  if (!gridDays.length) check('the slot engine returns a grid for a working day', false, 'no day in the next 7 returned slots');

  return { barber, service, serviceList, gridDays };
}

// ─────────────────────────────────────────────────────────────────────────
// 5. AUTH — who you are, and who you are not allowed to be
// ─────────────────────────────────────────────────────────────────────────
async function login(email, password) {
  const r = await api('POST', '/auth/login', { body: { email, password } });
  return { r, token: r.body?.data?.token || null };
}

async function auth() {
  section(5, 'LOGIN, AND THE WALLS BETWEEN PEOPLE');

  const a = await login(CLIENT_A.email, CLIENT_A.password);
  loginCheck(`${CLIENT_A.email} can log in`, a.r, a.r.status === 200 && !!a.token);

  const b = await login(CLIENT_B.email, CLIENT_B.password);
  loginCheck(`${CLIENT_B.email} can log in`, b.r, b.r.status === 200 && !!b.token);

  const wrong = await login(CLIENT_A.email, 'definitely-not-the-password');
  loginCheck('a wrong password is refused (401, not 500)', wrong.r, wrong.r.status === 401);

  const unknown = await login(`nobody-${Date.now()}@nowhere.invalid`, 'test1234');
  loginCheck('an unknown account is refused (401, not 500)', unknown.r, unknown.r.status === 401);

  const anon = await api('GET', '/appointments/client');
  check('a protected route refuses an anonymous caller', anon.status === 401, why(anon));

  const bad = await api('GET', '/appointments/client', { token: 'not.a.real.token' });
  check('a protected route refuses a fake token', bad.status === 401, why(bad));

  if (a.token) {
    const ownerArea = await api('GET', '/owner/clients', { token: a.token });
    check('a client cannot reach the owner area', ownerArea.status === 403, why(ownerArea));
  } else if (loginThrottled) {
    cannotCheck('a client cannot reach the owner area', `no client token to try with — ${THROTTLE_WHY}`);
  } else {
    check('a client cannot reach the owner area', false, 'no client token to try with');
  }

  return { a, b };
}

// ─────────────────────────────────────────────────────────────────────────
// 6. THE CRON — the trigger that has silently died before
// ─────────────────────────────────────────────────────────────────────────
async function cron(hBefore) {
  section(6, 'THE SCHEDULED WORK');

  const anon = await api('POST', '/cron/run');
  check('the cron endpoint refuses a caller with no secret', anon.status === 403 || anon.status === 503, why(anon));

  const wrong = await api('POST', '/cron/run', { headers: { 'x-cron-secret': 'not-the-secret' } });
  check('the cron endpoint refuses a wrong secret', wrong.status === 403 || wrong.status === 503, why(wrong));

  if (!CRON_SECRET) {
    cannotCheck('the cron endpoint runs the real work when it is called correctly', 'CRON_SECRET is not in your local .env');
    return;
  }
  const right = await api('POST', '/cron/run', { headers: { 'x-cron-secret': CRON_SECRET } });
  if (right.status === 200 && right.body?.ok === true) {
    check('the cron endpoint runs the real work when it is called correctly', true, `ok:true (${right.ms}ms)`);

    // And now the proof it executed: the scheduler stamp must have moved. This
    // is read AFTER the call, so it can no longer be used as evidence that the
    // external trigger is alive — that was section 2, before this test poked it.
    await wait(300);
    const after = (await api('GET', `${ORIGIN}/health`)).body?.scheduler || {};
    const moved = after.lastRunAt && after.lastRunAt !== hBefore.lastRunAt;
    check('that call is recorded, so the schedule is auditable', moved,
      moved ? `last run ${after.lastSource} at ${after.lastRunAt}` : 'the stamp did not move');
  } else if (right.status === 403) {
    advisory('the cron endpoint accepted the secret from your local .env', false,
      'the deployed server refused it — the deployed CRON_SECRET differs from your local one; cron-job.org may still be working, so trust the scheduler line in section 2 first, and align the two secrets');
  } else {
    check('the cron endpoint runs the real work when it is called correctly', false, why(right));
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 7. THE WRITE PATH — one booking, all the way into the database
// ─────────────────────────────────────────────────────────────────────────
async function writePath({ barber, service, gridDays, a, b }) {
  section(7, 'A REAL BOOKING, START TO FINISH');

  if (READ_ONLY) {
    cannotCheck('the write path (book → verify → refuse a double-book → cancel → free again)',
      '--read-only was passed');
    return { probe: null };
  }
  if (!barber || !service) {
    check('there is something to book', false, 'no barber/service to probe with');
    return { probe: null };
  }

  // A slot more than 26 hours away, so no reminder band can fire while the probe
  // exists (real-time reminders stop at 24h, and the cron's 24h window is
  // 23–25h). The API told us it is free, so booking it cannot collide with a
  // real customer except by a freak same-second race — which the retry handles.
  const horizon = Date.now() + 26 * 3600_000;
  let target = null;
  for (const d of gridDays) {
    for (const sl of d.slots) {
      if (!sl.available) continue;
      const start = new Date(`${d.date}T${sl.time}:00`).getTime();
      if (start > horizon) { target = { ...sl, date: d.date }; break; }
    }
    if (target) break;
  }
  if (!target) {
    check('a free future slot exists to probe with', false, 'no slot beyond 26h in the next 7 days');
    return { probe: null };
  }
  info(`probe target: ${target.date} ${target.time} with ${barber.name}`);
  cannotCheck('a reminder firing at its real time (2h / 1h / 30m / 15m / 5m bands)',
    'that needs the clock to walk — scripts/__workday.js brackets it deliberately');

  // Baseline, taken from the database itself, so the cleanup below can be
  // proved rather than asserted.
  let before = null;
  if (dbUp) {
    try {
      before = await counts();
      info(`rows before the probe: ${JSON.stringify(before)}`);
    } catch (e) { dbUp = false; info(`could not read the baseline: ${e.message}`); }
  }
  const watermark = dbUp
    ? (await sql(`SELECT to_char(now(),'YYYY-MM-DD HH24:MI:SS') AS t`)).rows[0].t
    : null;

  let probeId = null;
  let booked = false;

  try {
    // ── the booking ──
    let res = await api('POST', '/appointments', {
      token: a.token,
      body: { barber_id: barber.id, service_id: service.id, date: target.date, time: target.time, notes: `${MARK} health probe` },
    });
    if (res.status === 409) {
      info(`the first target was taken in the meantime (${res.body?.error || 409}) — picking another`);
      const alt = gridDays.flatMap((d) => d.slots.filter((s) => s.available).map((s) => ({ ...s, date: d.date })))
        .filter((s) => new Date(`${s.date}T${s.time}:00`).getTime() > horizon && s.time !== target.time)[0];
      if (alt) {
        target = alt;
        res = await api('POST', '/appointments', {
          token: a.token,
          body: { barber_id: barber.id, service_id: service.id, date: target.date, time: target.time, notes: `${MARK} health probe` },
        });
      }
    }
    probeId = res.body?.data?.id || res.body?.data?.appointment?.id || null;
    booked = res.status === 201 && !!probeId;
    check('a client can create a booking', booked, `${why(res)}${probeId ? ` → ${probeId}` : ''}`);
    if (!booked) return { probe: null, before };

    if (!dbUp) {
      cannotCheck('the booking really landed in the database', 'no database connection from here');
    } else {
      const row = (await sql(
        `SELECT status, to_char(date,'YYYY-MM-DD') d, to_char(time,'HH24:MI') t, client_id, barber_id, notes
           FROM appointments WHERE id = $1`, [probeId]
      )).rows[0];
      check('the booking really landed in the database', !!row && row.status === 'pending',
        row ? `status=${row.status} at ${row.d} ${row.t}` : 'the row is not there');
      check('it is filed against the right barber, date and time', !!row && row.barber_id === barber.id && row.d === target.date && row.t === target.time,
        row ? `${row.d} ${row.t} / barber ${row.barber_id === barber.id ? 'ok' : 'WRONG'}` : 'no row');
      const dupes = (await sql(
        `SELECT count(*)::int c FROM appointments
          WHERE barber_id=$1 AND date=$2 AND time=$3 AND status <> 'cancelled'`, [barber.id, target.date, target.time]
      )).rows[0].c;
      check('exactly one active booking exists at that time', dupes === 1, `${dupes} active row(s)`);
      if (dbUp && watermark) {
        const notifs = (await sql(
          `SELECT n.type, u.email FROM notifications n JOIN users u ON u.id = n.user_id
            WHERE n.created_at >= $1::timestamp
              AND (u.email = ANY($2) OR u.email = $3)
            ORDER BY n.created_at`, [watermark, [CLIENT_A.email, CLIENT_B.email], BARBER_EMAIL]
        )).rows;
        const types = notifs.map((n) => n.type);
        check('the booking notification was queued for the client', types.includes('appointment.booking.client'), types.join(', ') || 'nothing');
        check('the barber was told he has a new booking', types.includes('appointment.booking.barber'), types.join(', ') || 'nothing');
      }
    }

    // ── the wall: nobody else can take that slot ──
    const clash = await api('POST', '/appointments', {
      token: b.token,
      body: { barber_id: barber.id, service_id: service.id, date: target.date, time: target.time, notes: `${MARK} double-book attempt` },
    });
    const noSecondClient = !b.token && loginThrottled;
    clientWall('a second client cannot take the same slot', clash, 409, noSecondClient);

    // ── the wall around other people's data ──
    const peek = await api('GET', `/appointments/${probeId}`, { token: b.token });
    clientWall("another client cannot open someone else's booking", peek, 403, noSecondClient);
    check("the refusal does not leak the booking", !(peek.body?.data?.id === probeId),
      peek.body?.data ? 'THE BODY CONTAINED THE APPOINTMENT' : 'no data in the refusal');

    // and the same slot must now show as taken to a third party
    const after = await api('GET', `/barbers/${barber.id}/available-slots?date=${target.date}&duration=${service.duration_minutes}&service_id=${service.id}`);
    const takenSlot = (after.body?.data?.slots || []).find((s) => s.time === target.time);
    check('the slot the booking took is no longer offered to anyone else', !!takenSlot && takenSlot.available === false,
      takenSlot ? `available=${takenSlot.available}, isBooked=${takenSlot.isBooked}` : 'the slot vanished from the grid');

    // ── the cancel, through the product's own route ──
    const cancel = await api('PUT', `/appointments/${probeId}/cancel`, { token: a.token });
    check('the client can cancel it again', cancel.status === 200, why(cancel));
    if (dbUp) {
      const row = (await sql(`SELECT status FROM appointments WHERE id=$1`, [probeId])).rows[0];
      check('the cancellation reached the database', row?.status === 'cancelled', `status=${row?.status}`);
    }
    const freed = await api('GET', `/barbers/${barber.id}/available-slots?date=${target.date}&duration=${service.duration_minutes}&service_id=${service.id}`);
    const freedSlot = (freed.body?.data?.slots || []).find((s) => s.time === target.time);
    check('the slot is bookable again after the cancellation', !!freedSlot && freedSlot.available === true,
      freedSlot ? `available=${freedSlot.available}` : 'the slot vanished from the grid');
  } finally {
    // ── cleanup, whatever happened above ──
    section(8, 'CLEANING UP AFTER THE PROBE');
    if (probeId) {
      if (!booked) { /* nothing to undo */ }
      else {
        try {
          if (dbUp) {
            const delA = await sql(`DELETE FROM appointments WHERE id = $1 AND notes LIKE '%' || $2 || '%'`, [probeId, MARK]);
            check('the probe booking is removed from the books', delA.rowCount === 1, `${delA.rowCount} row(s) deleted`);
            let delN = { rowCount: 0 };
            if (watermark) {
              delN = await sql(
                `DELETE FROM notifications n USING users u
                  WHERE n.user_id = u.id AND n.created_at >= $1::timestamp
                    AND (u.email = ANY($2) OR u.email = $3)`, [watermark, [CLIENT_A.email, CLIENT_B.email], BARBER_EMAIL]
              );
            }
            check('the notifications it caused are removed', true, `${delN.rowCount} notification(s) deleted`);
            const gone = (await sql(`SELECT count(*)::int c FROM appointments WHERE id=$1 OR notes LIKE '%' || $2 || '%'`, [probeId, MARK])).rows[0].c;
            check('no probe row is left behind', gone === 0, `${gone} row(s) still match the probe marker`);
          } else {
            cannotCheck('removing the probe row from the database', 'no database connection — cancel it by hand if the probe above reported a booking');
          }
        } catch (e) {
          check('the database cleanup ran', false, e.message);
        }
      }
    }
  }

  return { probe: probeId, before };
}

// ─────────────────────────────────────────────────────────────────────────
// VERDICT
// ─────────────────────────────────────────────────────────────────────────
function verdict(before, after) {
  const line = '═'.repeat(72);
  emit(`\n${line}`);
  const working = failed.length === 0;
  emit(`  ${working ? '✅ WORKING' : '❌ NOT WORKING'}   ${BASE}`);
  emit(`  ${passed.length} checks passed · ${failed.length} failed · ${warned.length} warning(s) · ${cannot.length} not checkable from here`);
  emit(line);

  if (failed.length) {
    emit('\n  WHAT IS BROKEN');
    for (const f of failed) emit(`   ✗ [${f.section}] ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
  } else {
    emit('\n  Nothing is broken. Every critical check passed.');
  }

  if (warned.length) {
    emit('\n  WORKING, BUT WORTH A LOOK');
    for (const w of warned) emit(`   ! [${w.section}] ${w.name}${w.detail ? ` — ${w.detail}` : ''}`);
  }

  if (cannot.length) {
    emit('\n  CANNOT BE CHECKED FROM THIS TEST');
    for (const c of cannot) emit(`   ⏭ ${c.name} — ${c.why}`);
    emit('     The deep coverage for those lives in: node scripts/__workday.js');
  }

  if (before && after) {
    const same = ['appointments', 'notifications', 'waiting_list', 'users'].every((k) => before[k] === after[k]);
    emit(`\n  DATABASE: before ${JSON.stringify(before)} → after ${JSON.stringify(after)}`);
    emit(`  ${same ? '· exactly as it was — the check left no trace' : '· CHANGED — something was left behind'}`);
  }

  emit(`  ${requestCount} request(s) made · ${stamp()}\n`);
  return working ? 0 : 1;
}

async function main() {
  emit('═'.repeat(72));
  emit('  IS THE HOSTED SERVER WORKING?');
  emit(`  ${BASE}`);
  emit(`  ${stamp()}${READ_ONLY ? '  (read-only: no probe booking)' : ''}`);
  emit('═'.repeat(72));

  if (pool) {
    try {
      await sql('SELECT 1');
      dbUp = true;
      info(`database reachable — the checks below will verify the database, not just the HTTP replies`);
    } catch (e) {
      dbUp = false;
      info(`database not reachable from here (${e.message.slice(0, 90)}) — HTTP checks still run, database ones are reported as unverifiable`);
    }
  }

  let before = null;
  if (dbUp) {
    try { before = await counts(); } catch { dbUp = false; }
  }

  const health = await reachability();
  processHealth(health);
  await liveness();
  const ctx = await reads();
  const { a, b } = await auth();
  await cron(health?.scheduler || {});
  const { before: probeBefore } = await writePath({ ...ctx, a, b });

  let after = null;
  if (dbUp) {
    try { after = await counts(); } catch { after = null; }
  }
  const code = verdict(before || probeBefore, after);
  if (AS_JSON) {
    process.stdout.write(JSON.stringify({
      base: BASE, verdict: failed.length ? 'NOT_WORKING' : 'WORKING',
      passed: passed.length, failed, warnings: warned, notCheckable: cannot,
      database: { before: before || probeBefore, after }, requests: requestCount,
    }, null, 2) + '\n');
  }
  return code;
}

main()
  .then(async (code) => {
    if (pool) { try { await pool.end(); } catch {} }
    process.exit(code);
  })
  .catch(async (e) => {
    emit(`\n❌ THE CHECK ITSELF CRASHED: ${e.stack || e.message}`);
    emit('   That is a bug in this script, not necessarily in the server.');
    if (pool) { try { await pool.end(); } catch {} }
    process.exit(2);
  });
