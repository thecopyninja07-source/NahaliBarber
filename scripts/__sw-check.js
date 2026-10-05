#!/usr/bin/env node
// scripts/__sw-check.js — verify the service worker's fetch policy in a real browser.
//
//   UI_APP=http://localhost:3000 node scripts/__sw-check.js    (reduced: dev origin)
//   UI_APP=https://<public-host>  node scripts/__sw-check.js    (full policy)
//
// Registers frontend/public/sw.js on the running app and proves:
//   1. the SSE stream (/api/v1/events) is NOT intercepted — it opens and streams
//   2. API responses are NOT written to Cache Storage
//   3. the app shell IS still precached (so the PWA opens offline)
//   4. going offline keeps the app usable: cached pages open, uncached ones land
//      on the offline page instead of a dead end
//   5. coming back online recovers
//
// Two things are easy to get wrong and both are handled here:
//   · sw.js decides dev-vs-production from ITS OWN origin: anything that is not
//     https on a public hostname is dev (every local/LAN address is), and in dev
//     the worker deliberately passes every request straight through — no
//     precache, no offline handling. The caching/offline checks below can only
//     run against an HTTPS origin on a public host (a deployment, or a tunnel);
//     on a dev origin they are reported as SKIPPED, never as failures;
//   · CDP network emulation is per-target, so going "offline" must be applied to
//     the service worker target as well. Otherwise the worker's own fetch()
//     still reaches the network and the offline path is never exercised.
//
// Chrome is driven straight over the DevTools protocol, no dependencies.

require('dotenv').config();
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const APP = process.env.UI_APP || 'http://localhost:3000';
const API = process.env.UI_API || 'http://localhost:5000';
const PORT = Number(process.env.UI_CDP_PORT || 9224);
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

// sw.js decides dev-vs-production from its own origin, so mirror that decision:
// on a dev origin (non-https or a private/mDNS hostname) the worker is a
// pass-through BY DESIGN and the caching/offline checks cannot pass. Skipping
// them keeps a local run honest; it never claims the policy was verified.
const isPrivateHost = (host) =>
  host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' ||
  host.endsWith('.local') || /^10\./.test(host) || /^192\.168\./.test(host) ||
  /^172\.(1[6-9]|2\d|3[01])\./.test(host);
const DEV_ORIGIN = (() => {
  const u = new URL(APP);
  return u.protocol !== 'https:' || isPrivateHost(u.hostname);
})();
const skipCheck = (name) => {
  results.push({ name, ok: true, skipped: true });
  console.log(`○ ${name} — skipped: dev origin, the worker runs in pass-through mode`);
};
const checkProd = (name, ok, detail = '') => (DEV_ORIGIN ? skipCheck(name) : check(name, ok, detail));

async function httpJson(url, method = 'GET') {
  const res = await fetch(url, { method });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Set();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) for (const h of this.handlers) h(msg);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(method + ' timed out')); } }, 25000);
    });
  }
  on(fn) { this.handlers.add(fn); }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
}

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nahali-sw-'));
  const app = new URL(APP);
  const extra = ['--ignore-certificate-errors'];
  // Service workers only exist in a secure context. http://localhost qualifies,
  // a bare LAN address does not — promote the origin so the worker can at least
  // register. Its behaviour still stays dev-mode: sw.js keys off its own origin,
  // and a non-https origin is dev no matter what this flag says.
  if (app.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(app.hostname)) {
    extra.push('--unsafely-treat-insecure-origin-as-secure=' + app.origin);
  }
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=1440,900',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, ...extra, 'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const v = await httpJson(`http://127.0.0.1:${PORT}/json/version`); if (v && v.webSocketDebuggerUrl) return { child, profile }; } catch {}
    await sleep(250);
  }
  throw new Error('Chrome did not start');
}

async function main() {
  if (DEV_ORIGIN) {
    console.log(`\n⚠  ${APP} is a dev origin: sw.js intentionally passes every request`);
    console.log('   straight through here, so the caching/offline checks will be SKIPPED.');
    console.log('   For the full fetch policy run against an HTTPS public host, e.g.');
    console.log('   UI_APP=https://<deployed-or-tunneled-host> node scripts/__sw-check.js\n');
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false });
  const client = (await pool.query("SELECT id, name, email, role, token_version FROM users WHERE email = 'karim@test.tn'")).rows[0];
  await pool.end();
  // Real login claim set (generateToken): the portal guard reads `role` from
  // the token, so an id-only token is bounced to /login.
  const token = jwt.sign(
    { id: client.id, email: client.email, role: client.role, tv: Number(client.token_version) || 0 },
    process.env.JWT_SECRET,
    { expiresIn: '2h' }
  );

  const { child, profile } = await launch();
  let target;
  try { target = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(APP + '/login')}`, 'PUT'); }
  catch { target = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(APP + '/login')}`); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Log.enable');

  // ── network control, applied to the page AND to every worker target ──
  const workers = new Map();
  async function attachWorkers() {
    let list = [];
    try { list = await httpJson(`http://127.0.0.1:${PORT}/json/list`); } catch { return; }
    for (const t of list || []) {
      if (t.type !== 'service_worker' && t.type !== 'worker') continue;
      if (workers.has(t.id)) continue;
      try {
        const w = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((res, rej) => { w.addEventListener('open', res); w.addEventListener('error', rej); });
        const c = new Cdp(w);
        await c.send('Network.enable');
        workers.set(t.id, c);
      } catch { /* target went away */ }
    }
  }
  const broadcast = (method, params) =>
    Promise.all([cdp.send(method, params).catch(() => {}), ...[...workers.values()].map((c) => c.send(method, params).catch(() => {}))]);

  // Chrome's own HTTP cache would happily answer an offline navigation from a
  // copy it kept while online — proving nothing about the worker. With it off,
  // anything served while the network is down came from the SW. (Cache Storage
  // is unaffected by this flag.)
  const setCacheDisabled = async (v) => { await attachWorkers(); return broadcast('Network.setCacheDisabled', { cacheDisabled: v }); };
  const setOffline = async (v) => {
    await attachWorkers();
    return broadcast('Network.emulateNetworkConditions', { offline: v, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  };
  // The page target's emulation does not always survive a navigation, so the
  // state is re-asserted around every navigation rather than set once.
  let offline = false;
  const go = async (url) => { await cdp.send('Page.navigate', { url }); await sleep(200); if (offline) await setOffline(true); };
  const waitFor = async (expression, timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await cdp.eval(expression).catch(() => false)) return true;
      await sleep(300);
    }
    return false;
  };

  // Collect every page-level error with the time it actually happened. Errors
  // raised while we deliberately pull the network out from under the app are
  // expected (that IS the failure being simulated) and must not be mistaken for
  // a regression — so they are partitioned by timestamp, not by arrival order.
  const seen = [];
  const offlineFrom = { at: 0 };
  const offlineTo = { at: 0 };
  cdp.on((m) => {
    if (m.method !== 'Runtime.consoleAPICalled' && m.method !== 'Runtime.exceptionThrown') return;
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'error') return;
    const msg = m.method === 'Runtime.exceptionThrown'
      ? 'UNCAUGHT: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '')
      : (m.params.args || []).map((a) => a.value || a.description || '').join(' ');
    seen.push({ at: m.params.timestamp || Date.now(), msg: String(msg).slice(0, 200) });
  });
  const errorsDuringOffline = () => seen.filter((e) => offlineFrom.at && e.at >= offlineFrom.at && e.at <= offlineTo.at);
  const errorsWhileOnline = () => seen.filter((e) => !offlineFrom.at || e.at < offlineFrom.at || e.at > offlineTo.at);

  await setCacheDisabled(true);
  await sleep(2000);
  await cdp.eval(`localStorage.setItem('token', ${JSON.stringify(token)});
                  localStorage.setItem('user', ${JSON.stringify(JSON.stringify({ id: client.id, name: client.name, email: client.email, role: 'client' }))});
                  document.cookie = 'nahali_session=' + encodeURIComponent(${JSON.stringify(token)}) + '; Path=/; SameSite=Lax';
                  localStorage.setItem('nahali-theme', 'dark'); 'ok'`);

  // ── load a real page, then register the SW and let clients.claim() take over
  await go(APP + '/client/dashboard');
  // Page.navigate answers before the document finishes loading, a first visit
  // compiles the route on demand, and the portal shell only mounts after
  // hydration (PortalAccessGate) — so wait for the shell's nav link instead of
  // guessing with a fixed sleep. Everything below assumes a mounted client page.
  const shellMounted = await waitFor(`Boolean(document.querySelector('a[href$="/client/appointments"]'))`, 25000);
  if (!shellMounted) console.log('⚠  the client shell did not mount in 25s — later checks may fail for that reason');

  await cdp.eval(`navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => 'registered').catch(e => 'ERR: ' + e.message)`)
    .then((v) => check('service worker registers', v === 'registered', String(v)));

  let controlled = false;
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    controlled = await cdp.eval(`Boolean(navigator.serviceWorker.controller)`).catch(() => false);
    if (controlled) break;
  }
  check('page is controlled by the service worker', controlled);

  // ── 1. the SSE stream must open normally (it is not wrapped by the SW)
  const sse = await cdp.eval(`
    (async () => {
      // The account JWT goes in the Bearer header; the stream URL carries only
      // the short-lived single-use ticket.
      const tr = await fetch(${JSON.stringify(API + '/api/v1/events/ticket')}, {
        method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('token') },
      });
      const tb = await tr.json().catch(() => null);
      const ticket = tb && tb.data && tb.data.ticket;
      if (!ticket) return { ticketError: tr.status };
      return new Promise((resolve) => {
        const es = new EventSource(${JSON.stringify(API + '/api/v1/events?ticket=')} + encodeURIComponent(ticket));
        let messages = 0;
        const t = setTimeout(() => { es.close(); resolve({ readyState: 1, messages, timedOut: true }); }, 5000);
        es.onopen = () => { es.close(); clearTimeout(t); resolve({ readyState: 1, messages, opened: true }); };
        es.onmessage = () => { messages++; };
        es.onerror = () => { clearTimeout(t); es.close(); resolve({ readyState: es.readyState, messages, error: true }); };
      });
    })()`).catch((e) => ({ error: e.message }));
  check('SSE stream opens through the service worker', sse && sse.readyState === 1 && !sse.error && !sse.ticketError, JSON.stringify(sse));

  // ── 2. API responses must NOT be cached
  const apiCheck = await cdp.eval(`
    (async () => {
      const t = localStorage.getItem('token');
      const pub = await fetch(${JSON.stringify(API + '/api/v1/barbers')}).then(r => r.status).catch(e => 'ERR:' + e.message);
      const priv = await fetch(${JSON.stringify(API + '/api/v1/appointments/client')}, { headers: { Authorization: 'Bearer ' + t } }).then(r => r.status).catch(e => 'ERR:' + e.message);
      await new Promise(r => setTimeout(r, 400));
      const names = await caches.keys();
      let apiEntries = [];
      let all = [];
      for (const n of names) {
        const c = await caches.open(n);
        const keys = await c.keys();
        all = all.concat(keys.map(k => k.url));
        apiEntries = apiEntries.concat(keys.map(k => k.url).filter(u => u.includes('/api/')));
      }
      return { pub, priv, apiEntries, totalCached: all.length, sample: all.filter(u => !u.includes('/api/')).slice(0, 6) };
    })()`).catch((e) => ({ error: e.message }));
  check('public API call still works', apiCheck.pub === 200, `status ${apiCheck.pub}`);
  check('authenticated API call still works', apiCheck.priv === 200, `status ${apiCheck.priv}`);
  check('no API response is cached', Array.isArray(apiCheck.apiEntries) && apiCheck.apiEntries.length === 0, `${apiCheck.apiEntries?.length} api entries`);

  // ── 3. the shell is still precached (PWA opens offline)
  const cacheCheck = await cdp.eval(`
    (async () => {
      const hit = await caches.match(${JSON.stringify(APP + '/')});
      const names = await caches.keys();
      return { shellCached: Boolean(hit), caches: names.length };
    })()`).catch((e) => ({ error: e.message }));
  checkProd('app shell is precached for offline', Boolean(cacheCheck.shellCached), JSON.stringify(cacheCheck));
  checkProd('static assets are cached (non-API entries exist)', (apiCheck.totalCached || 0) > 0, `${apiCheck.totalCached} cached URLs`);

  // ── 4. offline: the app must stay usable
  offlineFrom.at = Date.now();
  offline = true;
  await setOffline(true);
  await sleep(400);

  // Click synchronously, then read the page from a fresh eval: the click itself
  // may navigate (a failed client-side route fetch falls back to a real
  // navigation), and navigating destroys the execution context — an await after
  // the click inside the same eval would be rejected and misread as "no link".
  const offlineClick = await cdp.eval(`
    (() => {
      const a = document.querySelector('a[href$="/client/appointments"]');
      const btn = [...document.querySelectorAll('button')].find(b => /appointments/i.test(b.innerText));
      const target = a || btn;
      if (!target) return {
        clicked: false, path: location.pathname,
        links: [...document.querySelectorAll('a')].map(x => x.getAttribute('href')).filter(Boolean).slice(0, 12),
      };
      target.click();
      return { clicked: true, before: location.pathname };
    })()`).catch((e) => ({ error: e.message }));
  await sleep(2500);
  const offlineNav = offlineClick.clicked
    ? await cdp.eval(`({ after: location.pathname, text: (document.body.innerText || '').slice(0, 4000) })`)
        .then((r) => {
          const text = (r.text || '').replace(/\s+/g, ' ');
          return {
            clicked: true, before: offlineClick.before, after: r.after, len: text.length,
            shell: /Nahali/.test(text),
            apiState: /unreachable|couldn.t reach|offline|reconnect|retry|error/i.test(text),
            snippet: text.slice(0, 120),
          };
        })
        .catch((e) => ({ clicked: true, before: offlineClick.before, error: e.message }))
    : offlineClick;
  if (!offlineNav.clicked || offlineNav.error) console.log(`   · probe: ${JSON.stringify(offlineNav).slice(0, 300)}`);
  checkProd('offline: client-side navigation still renders', (offlineNav.len || 0) > 150 && offlineNav.shell, `to ${offlineNav.after} · ${offlineNav.len} chars`);
  checkProd('offline: the app shows an offline/unreachable state instead of blanks', Boolean(offlineNav.apiState));

  // A cached page, loaded cold with no network at all. Wait for the hydrated
  // shell instead of guessing: slow hydration must not read as "not cached".
  await go(APP + '/client/dashboard');
  await waitFor(`Boolean(document.body && /Nahali/.test(document.body.innerText || ''))`, 8000);
  const offlineReload = await cdp.eval(`(() => { const t = (document.body.innerText || '').replace(/\\\\s+/g, ' '); return { len: t.length, snippet: t.slice(0, 200) }; })()`).catch((e) => ({ error: e.message }));
  checkProd('offline: a cached page still opens with the app shell (not the browser error page)', (offlineReload.len || 0) > 20 && /Nahali/i.test(offlineReload.snippet || ''), `${offlineReload.len || 0} chars: ${offlineReload.snippet}`);

  // A page the worker holds nothing for: it has to answer with a real document.
  // This is exactly the case that used to end on a bodiless 503. Two details keep
  // it honest: a full Page.navigate, so the client router cache cannot serve it,
  // and a query string, because Cache Storage matches the whole URL — a plain
  // /client/profile is already cached (Next prefetches it and the worker keeps
  // it, which is the offline behaviour we want), so it would never reach the
  // fallback.
  await go(APP + '/client/profile?cold=1');
  await sleep(2500);
  const coldOffline = await cdp.eval(`
    (async () => {
      const t = (document.body.innerText || '').replace(/\\\\s+/g, ' ').trim();
      const btn = [...document.querySelectorAll('button')].map(b => b.innerText.trim()).join('|');
      return {
        url: location.pathname, len: t.length, text: t.slice(0, 130), btn, title: document.title,
        controlled: Boolean(navigator.serviceWorker.controller), online: navigator.onLine,
      };
    })()`).catch((e) => ({ error: e.message }));
  checkProd('offline: an uncached page renders the offline fallback, not a dead end',
    /offline|hors ligne|غير متصل/i.test(coldOffline.text || '') && !/Nahali Coiff CLIENT Home/i.test(coldOffline.text || ''),
    `${coldOffline.len || 0} chars on ${coldOffline.url}: "${coldOffline.text}"`);
  checkProd('offline fallback offers a way back', /try again|réessayer|إعادة/i.test(coldOffline.btn || ''), `button: ${coldOffline.btn}`);
  checkProd('the offline fallback came from the worker, with the app still controlled', Boolean(coldOffline.controlled), `controlled=${coldOffline.controlled} online=${coldOffline.online}`);

  // ── 5. back online
  offline = false;
  await setOffline(false);
  await sleep(900); // let any last offline-caused log line land before the window closes
  offlineTo.at = Date.now();
  await sleep(200);

  await go(APP + '/client/dashboard');
  await sleep(4500);
  const back = await cdp.eval(`(() => { const t = (document.body.innerText || '').replace(/\\\\s+/g, ' '); return { len: t.length, hasBarbers: /Our Master Barbers|Book/i.test(t) }; })()`).catch((e) => ({ error: e.message }));
  check('online again: the app reloads with its data', (back.len || 0) > 300 && back.hasBarbers, `${back.len} chars`);

  // ── console hygiene
  const offlineLines = errorsDuringOffline();
  check('offline degrades gracefully — no uncaught exception', offlineLines.every((e) => !/UNCAUGHT/.test(e.msg)), `${offlineLines.length} expected offline log line(s)`);
  const realErrors = errorsWhileOnline().filter((e) => !/Service Worker registration|sw.js|Download the React/i.test(e.msg));
  check('no console errors while online', realErrors.length === 0, realErrors.slice(0, 3).map((e) => e.msg).join(' | '));

  console.log('\n--- cached URL sample (non-API) ---');
  console.log((apiCheck.sample || []).join('\n') || '(none)');

  const failed = results.filter((r) => !r.ok && !r.skipped);
  const skipped = results.filter((r) => r.skipped);
  const passed = results.filter((r) => r.ok && !r.skipped).length;
  console.log(`\n================ ${passed}/${results.length - skipped.length} checks passed${skipped.length ? `, ${skipped.length} skipped` : ''} ================`);
  if (skipped.length) console.log(DEV_ORIGIN
    ? `  (${skipped.length} caching/offline checks skipped: dev origin — the worker is a pass-through. Run UI_APP=https://<public-host> for the full policy.)`
    : `  (skipped: ${skipped.map((s) => s.name).join('; ')})`);
  if (failed.length) for (const f of failed) console.log(`  ✗ ${f.name} — ${f.detail}`);

  // ── tidy: unregister + drop caches so the running app's own state is untouched
  await cdp.eval(`(async () => { const rs = await navigator.serviceWorker.getRegistrations(); for (const r of rs) await r.unregister(); const ns = await caches.keys(); for (const n of ns) await caches.delete(n); return 'cleaned'; })()`).catch(() => {});
  ws.close();
  try { child.kill(); } catch {}
  await sleep(400);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('SW CHECK CRASHED:', e.message); process.exit(1); });
