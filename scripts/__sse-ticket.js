#!/usr/bin/env node
// scripts/__sse-ticket.js — the SSE stream must never carry the account JWT.
//
//   SSE_TICKET_TTL_MS=1500 API_LOG=/tmp/api.log node scripts/__sse-ticket.js
//
// B9 regression. The stream endpoint used to authenticate with
// `/api/v1/events?token=<jwt>`, which put the session token in a URL. URLs leak
// through proxy logs, access logs, error reports and monitoring rows, so the
// contract is now:
//
//   POST /api/v1/events/ticket   (Bearer JWT)  → { ticket, expiresIn }
//   GET  /api/v1/events?ticket=… (single use)  → the stream
//
// This probe holds the running API to that contract:
//   · minting requires a valid session and refuses anonymous/garbage callers;
//   · `?token=` is no longer accepted at all (the exact leak being closed);
//   · a ticket is single-use, expires, and a reconnect mints a fresh one;
//   · a live ticket really delivers the events addressed to its user;
//   · the request log (when API_LOG points at the API's real log) never shows a
//     JWT — not from the URL, not from the Authorization header — and the
//     ticket value is redacted.
//
// Run the API with SSE_TICKET_TTL_MS=<ms≤5000> to exercise expiry. Without
// that override the expiry check is skipped (a 60-second wait is not a test).

require('dotenv').config();
const fs = require('fs');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000/api/v1';
const ORIGIN = BASE.replace(/\/api\/v1$/, '');
const LOG_FILE = process.env.API_LOG || '';
const SHORT_TTL = Number(process.env.SSE_TICKET_TTL_MS) > 0 ? Number(process.env.SSE_TICKET_TTL_MS) : null;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
const sql = (t, p) => pool.query(t, p);

const results = [];
const ok = (name, passed, detail = '') => {
  results.push(passed);
  console.log(`  ${passed ? '✓' : '✕'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const note = (msg) => console.log(`  · ${msg}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const safeJson = (s) => { try { return JSON.parse(s); } catch { return s; } };

async function api(who, method, path, body, token) {
  const init = { method, headers: {} };
  if (who || token) init.headers.Authorization = `Bearer ${who || token}`;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
  return { status: res.status, body: parsed };
}

const mint = (token) => api(null, 'POST', '/events/ticket', undefined, token);

/** One-shot request: status + content type, aborted immediately. */
async function probe(query) {
  const ctrl = new AbortController();
  const res = await fetch(`${ORIGIN}/api/v1/events?${query}`, { signal: ctrl.signal });
  const contentType = res.headers.get('content-type') || '';
  // A 401 is an ordinary JSON body; a 200 is an open stream that must be
  // aborted, not drained (reading it would wait for a stream that never ends).
  if (res.status !== 200) await res.text().catch(() => {});
  ctrl.abort();
  return { status: res.status, contentType };
}

/** A live stream: resolves headers, then collects events until aborted. */
async function openLive(ticket) {
  const ctrl = new AbortController();
  const state = { seen: [], status: 0, contentType: '', ctrl, closed: false };
  let markHeaders = () => {};
  // Resolves as soon as the response headers are in hand — NOT when the stream
  // ends, or awaiting it on a live 200 stream would hang forever.
  state.headers = new Promise((resolve) => { markHeaders = resolve; });
  fetch(`${ORIGIN}/api/v1/events?ticket=${encodeURIComponent(ticket)}`, { signal: ctrl.signal })
    .then(async (res) => {
      state.status = res.status;
      state.contentType = res.headers.get('content-type') || '';
      if (res.status !== 200) { await res.text().catch(() => {}); markHeaders(state); return state; }
      markHeaders(state);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true }));
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const blocks = buf.split('\n\n');
        buf = blocks.pop();
        for (const b of blocks) {
          const ev = /^event: (.+)$/m.exec(b);
          const da = /^data: (.+)$/m.exec(b);
          if (ev && da) state.seen.push({ event: ev[1], data: safeJson(da[1]) });
        }
      }
      state.closed = true;
      return state;
    })
    .catch((e) => { state.closed = true; state.error = e.name; markHeaders(state); return state; });
  return state;
}

/** Poll until fn() is truthy or the deadline passes. */
async function waitFor(fn, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await wait(100);
  }
}

async function main() {
  const owner = (await sql(`SELECT id FROM users WHERE email='owner@nahali.tn'`)).rows[0];
  const client = (await sql(`SELECT id FROM users WHERE role='client' ORDER BY email LIMIT 1`)).rows[0];
  const target = (await sql(`SELECT id, name FROM users WHERE email='leila@test.tn'`)).rows[0];
  const ownerToken = jwt.sign({ id: owner.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const clientToken = jwt.sign({ id: client.id }, process.env.JWT_SECRET, { expiresIn: '1h' });

  // Log window starts now: only lines this probe causes are inspected.
  let logStart = null;
  if (LOG_FILE) {
    try { logStart = fs.statSync(LOG_FILE).size; } catch { logStart = null; }
  }
  if (!LOG_FILE || logStart === null) note(`no API log readable at ${LOG_FILE || '(unset)'} — log checks will be skipped`);

  // ══ 1. minting a ticket requires a valid session ═══════════════════════════
  console.log('\n1. the ticket endpoint requires an authenticated session');
  const anon = await api(null, 'POST', '/events/ticket');
  ok('anonymous mint is refused', anon.status === 401, `HTTP ${anon.status}`);
  const garbage = await api(null, 'POST', '/events/ticket', undefined, 'this.is.not-a-jwt');
  ok('a garbage bearer token is refused', garbage.status === 401, `HTTP ${garbage.status}`);
  const badId = jwt.sign({ id: '11111111-2222-4333-8444-555555555555' }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const ghost = await api(null, 'POST', '/events/ticket', undefined, badId);
  ok('a token for a user that does not exist is refused', ghost.status === 401, `HTTP ${ghost.status}`);

  // ══ 2. a real session gets a ticket, the JWT stays out of the URL ══════════
  console.log('\n2. a real session gets a short-lived ticket, never a URL token');
  const minted = await mint(ownerToken);
  const ticket1 = minted.body?.data?.ticket;
  ok('the owner can mint a ticket', minted.status === 200 && typeof ticket1 === 'string' && ticket1.length >= 32,
    `HTTP ${minted.status} ticket ${ticket1 ? `${ticket1.slice(0, 6)}… (${ticket1.length} chars)` : 'missing'}`);
  ok('the response states its lifetime', Number(minted.body?.data?.expiresIn) >= 1, `expiresIn=${minted.body?.data?.expiresIn}s`);

  const jwtInUrl = await probe(`token=${encodeURIComponent(ownerToken)}`);
  ok('the account JWT in ?token= is refused (the leak is closed)',
    jwtInUrl.status === 401, `HTTP ${jwtInUrl.status} ${jwtInUrl.contentType}`);
  const noTicket = await probe('');
  ok('no ticket at all is refused', noTicket.status === 401, `HTTP ${noTicket.status}`);
  const unknown = await probe('ticket=definitely-not-a-ticket');
  ok('an unknown ticket is refused', unknown.status === 401, `HTTP ${unknown.status}`);

  // ══ 3. a ticket opens a real stream and delivers that user's events ════════
  console.log('\n3. a ticket opens a working stream for its own user');
  const live = await openLive(ticket1);
  await live.headers;
  ok('the ticket opens an event stream', live.status === 200 && live.contentType.includes('text/event-stream'),
    `HTTP ${live.status} ${live.contentType}`);
  // An owner-only event: the owner console's own directory refresh.
  const refresh = await api(null, 'PUT', `/users/${target.id}`, { name: target.name }, ownerToken);
  ok('the owner can trigger a directory event', refresh.status === 200, `HTTP ${refresh.status} ${refresh.body?.error || ''}`);
  const got = await waitFor(() => live.seen.find((e) => e.event === 'users:changed'));
  ok('the stream delivered the event addressed to its user', Boolean(got),
    got ? `users:changed userId=${String(got.data?.userId).slice(0, 8)}` : `nothing within 4s (${live.seen.length} events)`);

  // ══ 4. single use: a ticket cannot be redeemed twice ═══════════════════════
  console.log('\n4. a ticket is single-use');
  // ticket1 is now consumed by the live stream; a second redemption must fail.
  const reuse = await probe(`ticket=${encodeURIComponent(ticket1)}`);
  ok('replaying a consumed ticket is refused', reuse.status === 401, `HTTP ${reuse.status}`);

  const ticket2 = (await mint(clientToken)).body?.data?.ticket;
  const first = await probe(`ticket=${encodeURIComponent(ticket2)}`);
  ok('a fresh ticket is accepted once', first.status === 200 && first.contentType.includes('text/event-stream'),
    `HTTP ${first.status} ${first.contentType}`);
  const second = await probe(`ticket=${encodeURIComponent(ticket2)}`);
  ok('the same ticket is dead on the next call', second.status === 401, `HTTP ${second.status}`);

  // ══ 5. expiry ══════════════════════════════════════════════════════════════
  console.log('\n5. a ticket dies on its own clock');
  if (SHORT_TTL && SHORT_TTL <= 5000) {
    const shortMint = await mint(clientToken);
    const ticket3 = shortMint.body?.data?.ticket;
    ok('the ticket is minted for the configured short window',
      Number(shortMint.body?.data?.expiresIn) <= Math.ceil(SHORT_TTL / 1000),
      `expiresIn=${shortMint.body?.data?.expiresIn}s SSE_TICKET_TTL_MS=${SHORT_TTL}`);
    await wait(SHORT_TTL + 600);
    const expired = await probe(`ticket=${encodeURIComponent(ticket3)}`);
    ok('an expired ticket is refused', expired.status === 401, `HTTP ${expired.status}`);
  } else {
    note('skipped: run the API with SSE_TICKET_TTL_MS≤5000 to exercise expiry');
  }

  // ══ 6. reconnect: a dropped stream comes back with a fresh ticket ══════════
  console.log('\n6. reconnecting mints a fresh ticket');
  live.ctrl.abort();
  await wait(300);
  const reconnect = await openLive((await mint(ownerToken)).body?.data?.ticket);
  await reconnect.headers;
  ok('the reconnect stream opens', reconnect.status === 200, `HTTP ${reconnect.status}`);
  const refresh2 = await api(null, 'PUT', `/users/${target.id}`, { name: target.name }, ownerToken);
  const got2 = await waitFor(() => reconnect.seen.find((e) => e.event === 'users:changed'));
  ok('the reconnected stream is live, not a zombie', Boolean(got2),
    `HTTP ${refresh2.status} · ${got2 ? 'users:changed received' : 'nothing within 4s'}`);
  reconnect.ctrl.abort();

  // ══ 7. the frontend uses the ticket flow and stops on a refused session ════
  console.log('\n7. the shipped frontend never puts the JWT in the stream URL');
  const hook = fs.readFileSync(require('path').join(__dirname, '..', 'frontend', 'src', 'lib', 'useRealtime.ts'), 'utf8');
  ok('the hook no longer builds a ?token= URL', !hook.includes('events?token='), 'looked for "events?token="');
  ok('the hook asks for a ticket with a Bearer header',
    /\/api\/v1\/events\/ticket/.test(hook) && /method:\s*'POST'/.test(hook) && /Authorization: `Bearer \$\{token\}`/.test(hook));
  ok('the hook opens EventSource with ?ticket=', /events\?ticket=\$\{encodeURIComponent\(ticket\)\}/.test(hook));
  // Batch B: a refused mint now also clears the dead session and redirects to
  // login (reportAuthExpired), and the retry cap remains as the backstop.
  ok('a refused session stops the retry loop', /res\.status === 401 \|\| res\.status === 403/.test(hook) && /reportAuthExpired\(\)/.test(hook) && /retryCount = MAX_RETRIES/.test(hook));

  const realtime = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'services', 'realtime.js'), 'utf8');
  ok('the server accepts only ?ticket= on the stream', !/req\.query\.token/.test(realtime) && /req\.query\.ticket/.test(realtime));
  ok('the server consumes the ticket on redemption', /consumeTicket\(ticket\)/.test(realtime));

  // ══ 8. no JWT may appear in the logs ══════════════════════════════════════
  console.log('\n8. nothing that looks like a JWT survives in the request log');
  if (logStart !== null) {
    let text = '';
    try {
      const size = fs.statSync(LOG_FILE).size;
      const fd = fs.openSync(LOG_FILE, 'r');
      const buf = Buffer.alloc(Math.max(0, size - logStart));
      fs.readSync(fd, buf, 0, buf.length, logStart);
      fs.closeSync(fd);
      text = buf.toString('utf8');
    } catch { text = ''; }
    const leaked = text.split('\n').filter((l) => l.includes('eyJ') || l.includes(ownerToken) || l.includes(clientToken));
    ok('no JWT (header or URL) was logged', leaked.length === 0, leaked.slice(0, 2).join(' | ') || `${text.split('\n').length} log lines read`);
    ok('the unknown-ticket request line is recorded with the ticket redacted',
      /ticket=\*\*\*/.test(text) && !text.includes('definitely-not-a-ticket'),
      text.split('\n').filter((l) => l.includes('events')).slice(-3).join(' | ') || 'no events lines');
  } else {
    note('skipped: set API_LOG to the API\'s log file to run the log-hygiene checks');
  }

  const passed = results.filter(Boolean).length;
  console.log(`\n================ ${passed}/${results.length} checks passed ================`);
  await pool.end();
  process.exit(passed === results.length ? 0 : 1);
}

main().catch(async (e) => {
  console.error('probe crashed:', e);
  try { await pool.end(); } catch {}
  process.exit(1);
});
