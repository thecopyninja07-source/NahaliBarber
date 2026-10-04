#!/usr/bin/env node
// scripts/__auth-session.js — live HTTP proof for Batch B (A2/A3/A4).
//
//   node scripts/__auth-session.js          (npm run audit:auth)
//
// Runs against the API on AUDIT_BASE (default http://localhost:5000) and
// inspects real responses, not just unit-tested logic:
//
//   • valid / missing / malformed / invalid-signature / expired JWTs
//   • the coded 401s the frontend keys on (no raw library errors, no 5xx)
//   • token_version: legacy (no `tv`) valid only at v0, stale rejected,
//     current accepted, password change revokes, deactivation revokes,
//     reactivation requires a fresh login
//   • deactivated accounts rejected on profile / password / messaging /
//     tickets / auth-me (THE A3 bug surface)
//   • SSE: ticket mint + stream, bogus ticket, expired ticket, ticket revoked
//     by a version bump, and mint with expired / deactivated sessions
//
// Probe users are `auth-probe-*@local` and are deleted again; row counts are
// compared before/after and the script exits non-zero on any fault.
//
// The expired-ticket check needs the API booted with a short test TTL
// (SSE_TICKET_TTL_MS=1500); with the 60 s production default the ticket is
// still valid when checked, and that one check fails. Same contract as
// scripts/__sse-ticket.js.

require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { randomUUID } = require('crypto');

const BASE = process.env.AUDIT_BASE || 'http://localhost:5000';
const OWNER_EMAIL = process.env.AUDIT_OWNER_EMAIL || 'owner@nahali.tn';
const OWNER_PASSWORD = process.env.AUDIT_OWNER_PASSWORD || 'test1234';
const PASSWORD = 'AuthProbe#123';
const NEW_PASSWORD = 'AuthProbe#456';
const MARK = 'auth-probe';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 4,
});
const sql = (text, params) => pool.query(text, params);

let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

async function api(method, path, { token, body } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 200) }; }
    return { status: res.status, body: parsed };
  } catch (e) {
    return { status: 0, body: { error: e.message } };
  } finally { clearTimeout(timer); }
}

const sign = (payload, options = {}) => jwt.sign(payload, process.env.JWT_SECRET, options);
const signNoTv = (user, options = {}) => jwt.sign({ id: user.id, email: user.email, role: user.role }, process.env.JWT_SECRET, options);
const signWrongSecret = (user) => jwt.sign({ id: user.id, email: user.email, role: user.role, tv: 0 }, 'definitely-not-the-secret', { expiresIn: '1h' });
const decode = (token) => jwt.decode(token);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A direct SQL write in this probe cannot invalidate the API's in-memory user
// cache (only the app's own write paths do that). Version assertions therefore
// wait for the cache entry to lapse. Boot the API with AUTH_CACHE_TTL_MS=1000
// for this audit so the wait is a second, not the 20 s production default.
const CACHE_TTL_MS = Number(process.env.AUTH_CACHE_TTL_MS || 20000) || 0;
const cacheLapse = () => sleep(CACHE_TTL_MS + 400);
const noLibraryLeak = (body) => {
  const text = JSON.stringify(body || {});
  return !/JsonWebTokenError|TokenExpiredError|NotBeforeError|jwt (expired|malformed|signature)/i.test(text);
};

async function createProbeUser(role) {
  const id = randomUUID();
  const email = `${MARK}-${role}-${id.slice(0, 8)}@local`;
  const hash = await bcrypt.hash(PASSWORD, 10);
  await sql(
    `INSERT INTO users (id, email, password_hash, name, role, is_active)
     VALUES ($1, $2, $3, 'Auth Probe ${role}', $4, true)`,
    [id, email, hash, role]
  );
  return { id, email, role };
}

async function login(email, password) {
  const res = await api('POST', '/api/v1/auth/login', { body: { email, password } });
  return { res, token: res.body && res.body.data && res.body.data.token };
}

async function main() {
  console.log(`auth-session probe → ${BASE}`);

  const before = {
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };

  const client = await createProbeUser('client');
  const barber = await createProbeUser('barber');
  let clientState = null; // latest working client token, tracked across sections

  // ── 1. Valid session ──────────────────────────────────────────────────────
  console.log('\n[1] valid session');
  const firstLogin = await login(client.email, PASSWORD);
  clientState = firstLogin.token;
  check('login returns a token', firstLogin.res.status === 200 && typeof firstLogin.token === 'string');
  const me = await api('GET', '/api/v1/auth/me', { token: clientState });
  check('GET /auth/me accepts the valid token', me.status === 200 && me.body.data && me.body.data.id === client.id, `status ${me.status}`);
  check('a fresh token carries tv=0', decode(clientState) && decode(clientState).tv === 0, `tv=${decode(clientState) && decode(clientState).tv}`);

  // ── 2. Clean failures: missing / malformed / bad signature / expired ──────
  console.log('\n[2] clean authentication failures (never 500, never a raw library error)');
  const missing = await api('GET', '/api/v1/auth/me');
  check('missing token → 401 AUTH_REQUIRED', missing.status === 401 && missing.body.code === 'AUTH_REQUIRED', `status ${missing.status} code ${missing.body && missing.body.code}`);

  const malformed = await api('GET', '/api/v1/auth/me', { token: 'not.a.jwt' });
  check('malformed token → 401 TOKEN_INVALID', malformed.status === 401 && malformed.body.code === 'TOKEN_INVALID', `status ${malformed.status} code ${malformed.body && malformed.body.code}`);
  check('malformed body leaks no library error', noLibraryLeak(malformed.body), JSON.stringify(malformed.body).slice(0, 120));

  const badSig = await api('GET', '/api/v1/auth/me', { token: signWrongSecret(client) });
  check('invalid signature → 401 TOKEN_INVALID', badSig.status === 401 && badSig.body.code === 'TOKEN_INVALID', `status ${badSig.status} code ${badSig.body && badSig.body.code}`);

  const expiredToken = signNoTv(client, { expiresIn: '-5s' });
  const expired = await api('GET', '/api/v1/auth/me', { token: expiredToken });
  check('expired token on /auth/me → 401 TOKEN_EXPIRED (was a 500)', expired.status === 401 && expired.body.code === 'TOKEN_EXPIRED', `status ${expired.status} code ${expired.body && expired.body.code}`);
  check('expired body keeps the clean message', expired.body.error === 'Token expired. Please login again.', JSON.stringify(expired.body).slice(0, 120));
  check('expired body leaks no library error', noLibraryLeak(expired.body));

  const expiredOther = await api('GET', '/api/v1/messages/unread/count', { token: signNoTv(client, { expiresIn: '-5s' }) });
  check('expired token on a second protected route → 401 TOKEN_EXPIRED', expiredOther.status === 401 && expiredOther.body.code === 'TOKEN_EXPIRED', `status ${expiredOther.status} code ${expiredOther.body && expiredOther.body.code}`);

  // ── 3. token_version compatibility ────────────────────────────────────────
  console.log('\n[3] token_version: legacy / stale / current');
  const legacy = await api('GET', '/api/v1/auth/me', { token: signNoTv(client) });
  check('legacy token (no tv) works while the account is v0', legacy.status === 200, `status ${legacy.status}`);

  await sql('UPDATE users SET token_version = 1 WHERE id = $1', [client.id]);
  await cacheLapse(); // direct DB write — the cached row must lapse first
  const stale = await api('GET', '/api/v1/auth/me', { token: signNoTv(client) });
  check('legacy token dies once the account has bumped (v1)', stale.status === 401 && stale.body.code === 'SESSION_REVOKED', `status ${stale.status} code ${stale.body && stale.body.code}`);

  const staleTv = await api('GET', '/api/v1/auth/me', { token: sign({ id: client.id, email: client.email, role: client.role, tv: 0 }, { expiresIn: '1h' }) });
  check('stale tv (0 vs 1) → 401 SESSION_REVOKED', staleTv.status === 401 && staleTv.body.code === 'SESSION_REVOKED', `status ${staleTv.status} code ${staleTv.body && staleTv.body.code}`);

  const currentTv = await api('GET', '/api/v1/auth/me', { token: sign({ id: client.id, email: client.email, role: client.role, tv: 1 }, { expiresIn: '1h' }) });
  check('current tv (1 vs 1) → 200', currentTv.status === 200, `status ${currentTv.status}`);
  // No reset: the account keeps v1, like a real account after its first bump.

  // ── 4. Password change revokes the old session ────────────────────────────
  console.log('\n[4] password change → old tokens rejected, new login works');
  const versionBefore = (await sql('SELECT token_version::int v FROM users WHERE id = $1', [client.id])).rows[0].v;
  const preChange = await login(client.email, PASSWORD);
  const oldToken = preChange.token;
  const changed = await api('PUT', '/api/v1/auth/password', {
    token: oldToken,
    body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
  });
  check('password change while authenticated → 200', changed.status === 200, `status ${changed.status}`);
  const afterChange = await api('GET', '/api/v1/auth/me', { token: oldToken });
  check('the pre-change token is now rejected (401)', afterChange.status === 401, `status ${afterChange.status}`);
  const oldPwLogin = await login(client.email, PASSWORD);
  check('login with the OLD password is refused', oldPwLogin.res.status === 401, `status ${oldPwLogin.res.status}`);
  const newLogin = await login(client.email, NEW_PASSWORD);
  clientState = newLogin.token;
  check('login with the NEW password works', newLogin.res.status === 200 && typeof newLogin.token === 'string', `status ${newLogin.res.status}`);
  const newTokenTv = decode(clientState) && decode(clientState).tv;
  check(`the new token carries the bumped version (tv=${versionBefore + 1})`, newTokenTv === versionBefore + 1, `tv=${newTokenTv}`);
  const meAfter = await api('GET', '/api/v1/auth/me', { token: clientState });
  check('the new token is accepted', meAfter.status === 200, `status ${meAfter.status}`);

  // Wrong current password is a business 401, NOT a session verdict.
  const wrongPw = await api('PUT', '/api/v1/auth/password', {
    token: clientState,
    body: { currentPassword: 'definitely-wrong', newPassword: 'AnotherPass#1' },
  });
  check('wrong current password → 401 without a session code', wrongPw.status === 401 && !wrongPw.body.code, `status ${wrongPw.status} code ${wrongPw.body && wrongPw.body.code}`);
  const stillAlive = await api('GET', '/api/v1/auth/me', { token: clientState });
  check('session survives the wrong-password attempt', stillAlive.status === 200, `status ${stillAlive.status}`);

  // ── 5. SSE tickets ────────────────────────────────────────────────────────
  console.log('\n[5] SSE tickets (mint / stream / bogus / expired / revoked / dead sessions)');
  const mint = await api('POST', '/api/v1/events/ticket', { token: clientState });
  const ticket = mint.body && mint.body.data && mint.body.data.ticket;
  check('valid session can mint a ticket', mint.status === 200 && typeof ticket === 'string', `status ${mint.status}`);

  if (ticket) {
    try {
      const ctrl = new AbortController();
      const streamRes = await fetch(`${BASE}/api/v1/events?ticket=${encodeURIComponent(ticket)}`, { signal: ctrl.signal });
      const reader = streamRes.body.getReader();
      const chunk = await reader.read();
      ctrl.abort();
      const text = chunk.value ? Buffer.from(chunk.value).toString('utf8') : '';
      check('a valid ticket opens the stream', streamRes.status === 200 && /text\/event-stream/.test(streamRes.headers.get('content-type') || ''), `status ${streamRes.status}`);
      check('the stream starts with the retry hint', /retry:/.test(text), text.slice(0, 40));
    } catch (e) {
      check('a valid ticket opens the stream', false, e.message);
    }
  }

  const bogus = await api('GET', '/api/v1/events?ticket=totally-bogus');
  check('bogus ticket → 401', bogus.status === 401, `status ${bogus.status}`);

  const expMint = await api('POST', '/api/v1/events/ticket', { token: clientState });
  const expTicket = expMint.body && expMint.body.data && expMint.body.data.ticket;
  if (expTicket) {
    await sleep(Number(process.env.AUDIT_TICKET_TTL_MS || 1800));
    const expiredChk = await api('GET', `/api/v1/events?ticket=${encodeURIComponent(expTicket)}`);
    check('an expired ticket → 401', expiredChk.status === 401, `status ${expiredChk.status}`);
  } else {
    check('an expired ticket → 401', false, 'could not mint the ticket');
  }

  const revMint = await api('POST', '/api/v1/events/ticket', { token: clientState });
  const revTicket = revMint.body && revMint.body.data && revMint.body.data.ticket;
  if (revTicket) {
    await sql('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [client.id]);
    await cacheLapse(); // direct DB write — the cached row must lapse first
    const revChk = await api('GET', `/api/v1/events?ticket=${encodeURIComponent(revTicket)}`);
    check('a ticket revoked by a version bump → 401', revChk.status === 401, `status ${revChk.status}`);
    const staleClient = await api('GET', '/api/v1/auth/me', { token: clientState });
    check('the bump also kills the bearer token', staleClient.status === 401 && staleClient.body.code === 'SESSION_REVOKED', `status ${staleClient.status}`);
  } else {
    check('a ticket revoked by a version bump → 401', false, 'could not mint the ticket');
  }

  const expiredMint = await api('POST', '/api/v1/events/ticket', { token: signNoTv(client, { expiresIn: '-5s' }) });
  check('minting with an expired JWT → 401 TOKEN_EXPIRED', expiredMint.status === 401 && expiredMint.body.code === 'TOKEN_EXPIRED', `status ${expiredMint.status} code ${expiredMint.body && expiredMint.body.code}`);

  // ── 6. Deactivated account enforcement (A3) + reactivation ───────────────
  console.log('\n[6] deactivated account: every protected surface refuses it');
  const ownerLogin = await login(OWNER_EMAIL, OWNER_PASSWORD);
  check('owner can log in for the lifecycle test', ownerLogin.res.status === 200, `status ${ownerLogin.res.status}`);
  const barberLogin = await login(barber.email, PASSWORD);
  const barberToken = barberLogin.token;
  check('probe barber can log in while active', barberLogin.res.status === 200 && typeof barberToken === 'string', `status ${barberLogin.res.status}`);

  const deactivate = await api('PUT', `/api/v1/barbers/${barber.id}/status`, { token: ownerLogin.token, body: { status: 'inactive' } });
  check('owner can deactivate the barber', deactivate.status === 200, `status ${deactivate.status}`);

  if (deactivate.status === 200) {
    const checks = [
      ['GET /auth/me', 'GET', '/api/v1/auth/me', undefined],
      ['GET /messages/unread/count', 'GET', '/api/v1/messages/unread/count', undefined],
      ['PUT /auth/profile', 'PUT', '/api/v1/auth/profile', { name: 'Auth Probe' }],
      ['PUT /auth/password', 'PUT', '/api/v1/auth/password', { currentPassword: PASSWORD, newPassword: 'Whatever#123' }],
    ];
    for (const [label, method, path, body] of checks) {
      const res = await api(method, path, { token: barberToken, body });
      const refused = res.status === 403 || (res.status === 401 && res.body.code === 'SESSION_REVOKED');
      check(`deactivated: ${label} is refused (403/revoked-401)`, refused, `status ${res.status} code ${res.body && res.body.code}`);
    }
    const deadMint = await api('POST', '/api/v1/events/ticket', { token: barberToken });
    check('deactivated: ticket mint is refused', deadMint.status === 403 || (deadMint.status === 401 && deadMint.body.code === 'SESSION_REVOKED'), `status ${deadMint.status} code ${deadMint.body && deadMint.body.code}`);
    const deadLogin = await login(barber.email, PASSWORD);
    check('deactivated: login is refused with 403', deadLogin.res.status === 403, `status ${deadLogin.res.status}`);

    const reactivate = await api('PUT', `/api/v1/barbers/${barber.id}/status`, { token: ownerLogin.token, body: { status: 'active' } });
    check('owner can reactivate the barber', reactivate.status === 200, `status ${reactivate.status}`);
    const reLogin = await login(barber.email, PASSWORD);
    check('reactivated barber can log in again', reLogin.res.status === 200 && typeof reLogin.token === 'string', `status ${reLogin.res.status}`);
    const reMe = await api('GET', '/api/v1/auth/me', { token: reLogin.token });
    check('the fresh token works after reactivation', reMe.status === 200, `status ${reMe.status}`);
    const oldBarber = await api('GET', '/api/v1/auth/me', { token: barberToken });
    check('the pre-deactivation token stays revoked after reactivation', oldBarber.status === 401, `status ${oldBarber.status}`);
  } else {
    check('deactivated lifecycle could not run — owner deactivate failed', false, `status ${deactivate.status}`);
  }

  // ── 7. Deleted account → USER_NOT_FOUND ──────────────────────────────────
  console.log('\n[7] deleted account');
  const ghost = await createProbeUser('client');
  const ghostToken = signNoTv(ghost);
  await sql('DELETE FROM users WHERE id = $1', [ghost.id]);
  const ghostMe = await api('GET', '/api/v1/auth/me', { token: ghostToken });
  check('a deleted account → 401 USER_NOT_FOUND', ghostMe.status === 401 && ghostMe.body.code === 'USER_NOT_FOUND', `status ${ghostMe.status} code ${ghostMe.body && ghostMe.body.code}`);

  // ── 8. Cleanup + counts ──────────────────────────────────────────────────
  console.log('\n[8] cleanup');
  await sql(`DELETE FROM users WHERE email LIKE $1`, [`${MARK}-%@local`]);
  const leftovers = (await sql(`SELECT count(*)::int c FROM users WHERE email LIKE $1`, [`${MARK}-%`])).rows[0].c;
  check('probe users removed', leftovers === 0, `${leftovers} left`);

  const after = {
    users: (await sql('SELECT count(*)::int c FROM users')).rows[0].c,
    appointments: (await sql('SELECT count(*)::int c FROM appointments')).rows[0].c,
    notifications: (await sql('SELECT count(*)::int c FROM notifications')).rows[0].c,
  };
  check(`users count restored (${before.users} → ${after.users})`, before.users === after.users);
  check(`appointments count unchanged (${before.appointments} → ${after.appointments})`, before.appointments === after.appointments);
  check(`notifications count unchanged (${before.notifications} → ${after.notifications})`, before.notifications === after.notifications);

  console.log(`\n================ ${passed}/${passed + failures.length} auth-session conditions held ================`);
  if (failures.length) {
    console.log('FAILURES:');
    for (const f of failures) console.log(`  ✗ ${f}`);
  }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('AUTH-SESSION PROBE CRASHED:', e);
  try {
    await sql(`DELETE FROM users WHERE email LIKE $1`, [`${MARK}-%`]);
    await pool.end();
  } catch {}
  process.exit(1);
});
