#!/usr/bin/env node
// scripts/__portal-guard.js — the server-side portal guard (frontend/src/proxy.ts).
//
//   node scripts/__portal-guard.js
//
// The UI audit walks the portals as a signed-in browser; this one checks what
// happens BEFORE any client JavaScript runs — the "typed the URL" case that
// PortalAccessGate alone could not answer:
//
//   · no session        → every portal page answers a redirect to /login,
//                         never the shell (footer, nav, data placeholders);
//   · expired session   → /login?expired=1 (mirrors lib/sessionExpiry.ts);
//   · malformed cookie  → treated as dead, same landing;
//   · wrong role        → sent to that account's own dashboard;
//   · right role        → 200;
//   · public pages      → untouched.
//
// Tokens are minted the way the other audits do it, but with the full login
// claim set (generateToken in src/routes/auth.js), because the guard reads the
// `role` claim the API also issues. Needs the API on :5000 and the app on :3000.

require('dotenv').config();
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const APP = process.env.UI_APP || 'http://localhost:3000';

const ACCOUNTS = {
  owner: 'owner@nahali.tn',
  barber: 'youssef@nahali.tn',
  client: 'omar@test.tn',
};

const PAGES = {
  client: ['/client/dashboard', '/client/appointments', '/client/messages', '/client/profile', '/client/waiting-list'],
  barber: ['/barber/dashboard', '/barber/calendar', '/barber/messages', '/barber/settings'],
  owner: ['/owner/dashboard', '/owner/appointments', '/owner/clients', '/owner/barbers', '/owner/settings', '/owner/errors'],
};

const HOME = {
  client: '/client/dashboard',
  barber: '/barber/dashboard',
  owner: '/owner/dashboard',
};

let passed = 0;
let total = 0;

function check(name, ok, detail = '') {
  total += 1;
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function hit(path, token) {
  const headers = token ? { Cookie: `nahali_session=${encodeURIComponent(token)}` } : {};
  const res = await fetch(`${APP}${path}`, { redirect: 'manual', headers });
  const location = res.headers.get('location') || '';
  let pathname = location;
  try {
    pathname = new URL(location).pathname + new URL(location).search;
  } catch {}
  return { status: res.status, target: pathname };
}

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const { rows } = await pool.query(
    'SELECT id, email, role, token_version FROM users WHERE email = ANY($1)',
    [Object.values(ACCOUNTS)]
  );
  await pool.end();

  const users = {};
  for (const [role, email] of Object.entries(ACCOUNTS)) {
    const user = rows.find((r) => r.email === email);
    if (!user) {
      console.error(`Missing demo account ${email} — run: npm run seed`);
      process.exit(1);
    }
    users[role] = user;
  }

  const tokenFor = (user) =>
    jwt.sign(
      { id: user.id, email: user.email, role: user.role, tv: Number(user.token_version) || 0 },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

  const tokens = {};
  for (const [role, user] of Object.entries(users)) tokens[role] = tokenFor(user);

  const expired = jwt.sign(
    { id: users.owner.id, email: users.owner.email, role: 'owner', tv: 0 },
    process.env.JWT_SECRET,
    { expiresIn: '-60s' }
  );

  console.log(`Portal guard — app ${APP}\n`);

  // 1. Signed out: every portal page answers with a redirect to /login.
  console.log('Signed out (no cookie):');
  for (const pages of Object.values(PAGES)) {
    for (const path of pages) {
      const r = await hit(path);
      check(`${path} → /login`, r.status === 307 && r.target === '/login', `${r.status} → ${r.target || '(no location)'}`);
    }
  }

  // 2. Dead sessions: expired and malformed cookies.
  console.log('\nDead sessions:');
  for (const path of ['/client/dashboard', '/barber/dashboard', '/owner/dashboard']) {
    const exp = await hit(path, expired);
    check(`expired token on ${path} → /login?expired=1`, exp.status === 307 && exp.target === '/login?expired=1', `${exp.status} → ${exp.target || '(no location)'}`);
    const bad = await hit(path, 'not-a-real-jwt');
    check(`malformed cookie on ${path} → /login?expired=1`, bad.status === 307 && bad.target === '/login?expired=1', `${bad.status} → ${bad.target || '(no location)'}`);
  }

  // 3. Wrong role: sent to the account's own portal on every foreign page.
  console.log('\nWrong role:');
  for (const [role, pages] of Object.entries(PAGES)) {
    for (const [other, otherPages] of Object.entries(PAGES)) {
      if (other === role) continue;
      for (const path of otherPages) {
        const r = await hit(path, tokens[role]);
        check(`${role} token on ${path} → ${HOME[role]}`, r.status === 307 && r.target === HOME[role], `${r.status} → ${r.target || '(no location)'}`);
      }
    }
  }

  // 4. Correct role: the page itself renders.
  console.log('\nCorrect role:');
  for (const [role, pages] of Object.entries(PAGES)) {
    for (const path of pages) {
      const r = await hit(path, tokens[role]);
      check(`${path} as ${role} → 200`, r.status === 200, `${r.status}`);
    }
  }

  // 5. Public routes stay public.
  console.log('\nPublic routes:');
  for (const path of ['/', '/login', '/register']) {
    const r = await hit(path);
    check(`${path} → 200`, r.status === 200, `${r.status} → ${r.target || ''}`);
  }

  console.log(`\n${passed}/${total} checks passed`);
  process.exit(passed === total ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
