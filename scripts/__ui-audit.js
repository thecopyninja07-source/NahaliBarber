#!/usr/bin/env node
// scripts/__ui-audit.js — walk every page of every portal in a real browser.
//
//   node scripts/__ui-audit.js
//
// Drives Chrome over the DevTools protocol (no Playwright/Puppeteer needed),
// signs in as each demo role, visits each route, and reports per page:
//   · console errors / uncaught exceptions
//   · API calls that failed (status >= 400) or never completed
//   · whether the page rendered anything at all
//
// The server must be on :5000 and the app on :3000.

require('dotenv').config();
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const APP = process.env.UI_APP || 'http://localhost:3000';
const API = process.env.UI_API || 'http://localhost:5000';
const PORT = Number(process.env.UI_CDP_PORT || 9223);
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MAXWAIT = Number(process.env.UI_MAXWAIT || 30000);
// After the text stops growing, how long to let the page's late reads (badges,
// charts, the locale sync) land before calling them "never came back".
const SETTLE_MS = Number(process.env.UI_SETTLE_MS || 4000);

// Counts real loading placeholders.
//
// A bare `[class*="animate-pulse"]` is not one: the consoles animate their live
// connection dot the same way (`w-2 h-2 rounded-full bg-emerald-500
// animate-pulse`), so counting it made every healthy page look like it was still
// loading. A placeholder also has to be big enough to be standing in for content.
const LOADER_JS = `[...document.querySelectorAll('[class*="animate-spin"], .skeleton, [role="status"], [aria-busy="true"]')]`
  + `.filter((e) => { const r = e.getBoundingClientRect(); return r.width >= 24 && r.height >= 24; }).length`;

const ACCOUNTS = {
  owner: { email: 'owner@nahali.tn', name: 'Mehdi' },
  barber: { email: 'youssef@nahali.tn', name: 'Youssef' },
  client: { email: 'karim@test.tn', name: 'Karim' },
};

const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];

const ALL_PAGES = [
  { path: '/', role: 'public', what: 'landing' },
  { path: '/login', role: 'public', what: 'login' },
  { path: '/register', role: 'public', what: 'register' },
  { path: '/client/dashboard', role: 'client', what: 'client home (barbers + booking)' },
  { path: '/client/appointments', role: 'client', what: 'client appointments' },
  { path: '/client/messages', role: 'client', what: 'client messages' },
  { path: '/client/waiting-list', role: 'client', what: 'waiting list' },
  { path: '/client/profile', role: 'client', what: 'client profile' },
  { path: '/barber/dashboard', role: 'barber', what: 'barber home (timeline)' },
  { path: '/barber/calendar', role: 'barber', what: 'barber calendar' },
  { path: '/barber/messages', role: 'barber', what: 'barber messages' },
  { path: '/barber/settings', role: 'barber', what: 'barber settings' },
  { path: '/owner/dashboard', role: 'owner', what: 'owner dashboard' },
  { path: '/owner/appointments', role: 'owner', what: 'owner appointments' },
  { path: '/owner/barbers', role: 'owner', what: 'owner barbers' },
  { path: '/owner/clients', role: 'owner', what: 'owner clients' },
  { path: '/owner/errors', role: 'owner', what: 'owner error monitor' },
  { path: '/owner/settings', role: 'owner', what: 'owner settings' },
];

const REPEAT = Number(process.env.UI_REPEAT || 1);
const filtered = ONLY ? ALL_PAGES.filter((p) => p.path.includes(ONLY)) : ALL_PAGES;
const PAGES = REPEAT > 1 ? Array.from({ length: REPEAT }, () => filtered).flat() : filtered;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url, method = 'GET') {
  const res = await fetch(url, { method });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Set();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(method + ' timed out')); }
      }, 20000);
    });
  }
  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
}

async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nahali-audit-'));
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=1440,900',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });

  for (let i = 0; i < 60; i++) {
    try {
      const v = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
      if (v && v.webSocketDebuggerUrl) return { child, profile, version: v };
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('Chrome did not expose the DevTools endpoint');
}

async function newTarget(url) {
  let t;
  try { t = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, 'PUT'); }
  catch { t = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`); }
  if (!t || !t.webSocketDebuggerUrl) throw new Error('could not open a browser target');
  return t;
}

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });

  const session = {};
  for (const [role, acc] of Object.entries(ACCOUNTS)) {
    const row = (await pool.query('SELECT id, name, role, locale, token_version FROM users WHERE email = $1', [acc.email])).rows[0];
    session[role] = {
      // Real login claim set (generateToken): the portal guard reads `role`
      // from the token, so an id-only token is bounced to /login.
      token: jwt.sign(
        { id: row.id, email: acc.email, role: row.role, tv: Number(row.token_version) || 0 },
        process.env.JWT_SECRET,
        { expiresIn: '2h' }
      ),
      user: { id: row.id, name: row.name, email: acc.email, role: row.role },
    };
  }
  await pool.end();

  const { child, profile } = await launchChrome();
  const target = await newTarget('about:blank');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const cdp = new Cdp(ws);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Log.enable');

  let bucket = { errors: [], failed: [], api: [] };
  const inFlight = new Map();
  const pending = new Map(); // API requests that never came back
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      bucket.errors.push((msg.params.args || []).map((a) => a.value || a.description || a.type).join(' ').slice(0, 300));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      bucket.errors.push(('UNCAUGHT: ' + (d.exception && (d.exception.description || d.exception.value) || d.text)).slice(0, 300));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      bucket.errors.push(('LOG: ' + msg.params.entry.text).slice(0, 300));
    }
    if (msg.method === 'Network.requestWillBeSent') {
      const req = msg.params.request;
      inFlight.set(msg.params.requestId, { url: req.url, method: req.method, startedAt: Date.now() });
      if (req.url.includes(':5000/api')) pending.set(msg.params.requestId, { url: req.url.replace(API, ''), method: req.method, startedAt: Date.now() });
    }
    if (msg.method === 'Network.responseReceived') {
      const { response, requestId } = msg.params;
      const req = inFlight.get(requestId);
      if (response.url.includes(':5000')) bucket.api.push(`${response.status} ${req?.method || ''} ${response.url.replace(API, '')}`.trim());
      if (response.status >= 400) bucket.failed.push(`${response.status} ${req?.method || ''} ${response.url}`.trim());
      inFlight.delete(requestId);
      pending.delete(requestId);
    }
    if (msg.method === 'Network.loadingFailed') {
      const req = inFlight.get(msg.params.requestId);
      if (req && !/favicon/.test(req.url)) bucket.failed.push(`FAILED ${req.method} ${req.url} — ${msg.params.errorText}`);
      inFlight.delete(msg.params.requestId);
      pending.delete(msg.params.requestId);
    }
  });

  const results = [];
  let currentRole = null;

  for (const page of PAGES) {
    if (page.role !== currentRole) {
      currentRole = page.role;
      // Sign in on the app's origin, then let every later navigation reuse it.
      await cdp.send('Page.navigate', { url: APP + '/login' });
      await sleep(1200);
      const role = page.role === 'public' ? null : page.role;
      await cdp.send('Runtime.evaluate', {
        expression: role
          ? `localStorage.setItem('token', ${JSON.stringify(session[role].token)});`
            + `localStorage.setItem('user', ${JSON.stringify(JSON.stringify(session[role].user))});`
            // The portal guard (src/proxy.ts) reads a cookie mirror of the
            // session — the real login page sets it too. A scripted sign-in
            // that skips it gets bounced from every portal page to /login.
            + `document.cookie = 'nahali_session=' + encodeURIComponent(${JSON.stringify(session[role].token)}) + '; Path=/; SameSite=Lax';`
            + `localStorage.setItem('nahali-theme', 'dark');`
          : `localStorage.removeItem('token'); localStorage.removeItem('user');`
            + `document.cookie = 'nahali_session=; Path=/; Max-Age=0';`,
      });
    }

    let attempt = 0;
    let result = null;

    // Measure the page, and re-measure it once from a clean state if it still
    // looks like it is loading. A page late in the sweep can be starved of
    // sockets by the streams the earlier pages opened, which says nothing about
    // the page itself; a clean navigation is the honest second opinion.
    while (true) {
      // Park on about:blank first so the previous document's sockets (the SSE
      // stream each portal keeps open) are torn down. Without this hop the
      // browser's 6-connections-per-origin ceiling fills up after a few pages and
      // every later request just queues — which says nothing about the app and
      // made the tail of this run look like a broken portal. On by default; set
      // UI_NO_BLANK=1 to see the raw behaviour.
      if (process.env.UI_NO_BLANK !== '1') {
        await cdp.send('Page.navigate', { url: 'about:blank' });
        await sleep(500);
      }

      bucket = { errors: [], failed: [], api: [] };
      await cdp.send('Page.navigate', { url: APP + page.path });

    // Poll until the page stops looking like it is still fetching: no spinner or
    // skeleton left, and the text has stopped growing. The number that comes out
    // — time to content — is what a user experiences.
    const started = Date.now();
    let prevLen = -1;
    let stable = 0;
    while (Date.now() - started < MAXWAIT) {
      await sleep(500);
      const r = await cdp
        .send('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => { const t = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' '); return { len: t.length, spinners: ${LOADER_JS} }; })()`,
        })
        .catch(() => ({ result: { value: {} } }));
      const v = r.result.value || {};
      stable = v.len === prevLen ? stable + 1 : 0;
      prevLen = v.len;
      if (v.len > 200 && v.spinners === 0 && stable >= 1) break;
      if (stable >= 10) break;
    }
    const readyMs = Date.now() - started;

    let probe = {};
    try {
      const r = await cdp.send('Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ');
          const q = (s) => document.querySelectorAll(s).length;
          return {
            len: text.length,
            headings: [...document.querySelectorAll('h1,h2')].slice(0, 4).map((e) => e.innerText.trim().slice(0, 45)),
            cards: q('.card, .stat-card'),
            buttons: q('button'),
            inputs: q('input, select, textarea'),
            tables: q('table'),
            badTokens: ['undefined', 'NaN', '[object Object]'].filter((t) => text.includes(t)),
            spinners: ${LOADER_JS},
            httpBanner: /couldn.t reach|unreachable|Failed to fetch|Something went wrong/i.test(text),
            snippet: text.slice(0, 150),
          };
        })()`,
      });
      probe = r.result.value || {};
    } catch (e) {
      probe = { error: e.message };
    }

    // Requests still in flight are not failures: this page fires a lot of them,
    // and the last few (unread badge, chart, the locale sync) are typically still
    // in flight when the text settles. Wait for them to land — or for the pending
    // set to stop shrinking — before calling anything stuck. The SSE stream is
    // long-lived by design, so it is never treated as settling progress.
    const settleDeadline = Date.now() + SETTLE_MS;
    let lastPending = pending.size;
    while (Date.now() < settleDeadline && pending.size > 0) {
      await sleep(250);
      if (pending.size === lastPending) break;
      lastPending = pending.size;
    }

    const stuck = [...pending.values()].filter((r) => !(r.url.includes('/events')));
    for (const r of stuck) pending.delete([...pending.entries()].find(([, v]) => v === r)?.[0]);
      result = { ...page, probe: { ...probe, readyMs }, errors: dedupe(bucket.errors), failed: dedupe(bucket.failed), api: dedupe(bucket.api), stuck: stuck.map((r) => `${r.method} ${r.url} (${Date.now() - r.startedAt}ms and counting)`) };

      const looksStuck =
        (result.probe.spinners > 0 && (result.probe.len || 0) < 700) || (result.probe.len || 0) < 120;
      if (!looksStuck || attempt >= 1 || process.env.UI_NO_REVISIT === '1') break;

      attempt += 1;
      result.remeasured = true;
      console.log(`   ↻ ${page.path} looked stuck — measuring it again from a clean navigation`);
    }

    results.push(result);
    const flag = (result.errors.length || result.failed.length) ? '✗' : '✓';
    console.log(`${flag} ${page.path.padEnd(24)} ${String(result.probe.len || 0).padStart(5)} chars  ${String(result.probe.readyMs || 0).padStart(6)}ms  cards=${result.probe.cards ?? '?'} spinners=${result.probe.spinners ?? '?'}`);
  }

  console.log('\n================ UI AUDIT DETAIL ================');
  for (const r of results) {
    const problems = [];
    if (r.errors.length) problems.push('console errors');
    if (r.failed.length) problems.push('failed requests');
    if ((r.probe.len || 0) < 120) problems.push('page rendered almost nothing');
    if (r.probe.spinners > 0 && (r.probe.len || 0) < 700) problems.push('still on a loading placeholder');
    if (r.probe.readyMs > 5000) problems.push(`slow to content (${r.probe.readyMs}ms)`);
    if (r.probe.badTokens && r.probe.badTokens.length) problems.push('literal ' + r.probe.badTokens.join('/') + ' on screen');
    if (r.probe.httpBanner) problems.push('shows an unreachable/error banner');
    console.log(`\n--- ${r.path}  [${r.role}]  ${r.what}`);
    console.log(`    render: ${r.probe.len} chars in ${r.probe.readyMs}ms · headings: ${JSON.stringify(r.probe.headings)} · cards ${r.probe.cards} · buttons ${r.probe.buttons} · inputs ${r.probe.inputs}`);
    if (r.probe.snippet) console.log(`    text: ${r.probe.snippet}`);
    if (r.probe.spinners > 0 && (r.probe.len || 0) < 700) console.log(`    ✗ ${r.probe.spinners} spinner/skeleton(s) still on screen`);
    if (r.probe.badTokens && r.probe.badTokens.length) console.log(`    ✗ literal token(s) on screen: ${r.probe.badTokens.join(', ')}`);
    if (problems.length && r.api.length) console.log(`    api: ${r.api.join(' | ')}`);
    if (r.stuck && r.stuck.length) console.log(`    ✗ never came back: ${r.stuck.join(' | ')}`);
    for (const e of r.errors) console.log(`    ✗ console: ${e}`);
    for (const f of r.failed) console.log(`    ✗ request: ${f}`);
    if (!problems.length) console.log('    ok: no console errors, no failed requests');
  }

  const bad = results.filter((r) => r.errors.length || r.failed.length || (r.probe.len || 0) < 120 || (r.probe.spinners > 0 && (r.probe.len || 0) < 700));
  console.log('\n================ SUMMARY ================');
  console.log(`pages checked: ${results.length}   with problems: ${bad.length}`);
  for (const r of bad) console.log(`  · ${r.path} — ${r.errors.length} console error(s), ${r.failed.length} failed request(s), render ${r.probe.len} chars, ${r.probe.spinners} spinner(s)`);
  console.log('=========================================');

  ws.close();
  try { child.kill(); } catch {}
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

function dedupe(arr) { return [...new Set(arr)]; }

main().catch(async (e) => {
  console.error('UI AUDIT CRASHED:', e.message);
  process.exit(1);
});
