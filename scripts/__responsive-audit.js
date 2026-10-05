#!/usr/bin/env node
// scripts/__responsive-audit.js — walk every page at PHONE width, in LTR and RTL.
//
//   node scripts/__responsive-audit.js
//   node scripts/__responsive-audit.js --widths=390,360 --locales=en,ar
//
// The other UI sweep only ever measures desktop Chrome at 1440×900 in English,
// so a page can pass it while being unusable on the phone every real customer
// carries — and while rendering backwards for the Arabic half of Tunisia.
//
// This one loads each route with an emulated phone viewport and, for Arabic,
// with `yourshop-lang=ar` so the app switches the document to RTL. For each
// combination it reports:
//
//   · horizontal overflow      — how far the document scrolls past the viewport,
//                                plus the widest elements responsible for it.
//                                A page that pushes 4px sideways cannot be
//                                scrolled back on a phone; the fix is always in
//                                the element list.
//   · silently clipped content — content hidden by an ancestor's `overflow:hidden`.
//   · clipped by `<html>`/`<body>` `overflow-x:hidden` — the same bug with the
//                                evidence thrown away; the page looks fine and
//                                the right-hand side is simply gone.
//   · tap targets under 24px   — the WCAG minimum, plus a 32px advisory list.
//   · off-screen controls      — buttons/links that sit entirely outside the
//                                viewport and are not inside a scroll container.
//   · RTL applied              — `<html dir="rtl">` really is set in Arabic.
//   · console errors / failed requests, as the desktop sweep does.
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
const PORT = Number(process.env.RESP_CDP_PORT || 9227);
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MAXWAIT = Number(process.env.RESP_MAXWAIT || 25000);

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : fallback;
};
const WIDTHS = arg('widths', '390').split(',').map(Number);
const LOCALES = arg('locales', 'en,ar').split(',');
const ONLY = arg('only', '');

const ACCOUNTS = {
  owner: { email: 'owner@nahali.tn', name: 'Mehdi' },
  barber: { email: 'youssef@nahali.tn', name: 'Youssef' },
  client: { email: 'karim@test.tn', name: 'Karim' },
};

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

const PAGES = ONLY ? ALL_PAGES.filter((p) => p.path.includes(ONLY)) : ALL_PAGES;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the measurement, run inside the page ──
// Written as a single expression so it can be sent over CDP in one call.
const PROBE = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const root = document.documentElement;
  const pathOf = (el) => {
    const bits = [];
    let node = el;
    for (let i = 0; i < 4 && node && node !== document.body && node.tagName; i++) {
      const cls = typeof node.className === 'string' && node.className.trim()
        ? '.' + node.className.trim().split(/\\s+/).slice(0, 2).join('.')
        : '';
      bits.unshift(node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + cls);
      node = node.parentElement;
    }
    return bits.join(' > ').slice(0, 120);
  };
  const shown = (el) => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const textOf = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 34);

  const overflowing = [];
  const offscreen = [];
  const targets = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 && r.height < 4) continue;
    const past = Math.max(r.right - vw, -r.left);
    if (past > 2 && r.width > 12 && r.height > 12) {
      overflowing.push({ sel: pathOf(el), past: Math.round(past), w: Math.round(r.width), text: textOf(el) });
    }
    const tag = el.tagName;
    const isLabelForInput = tag === 'LABEL' && el.querySelector('input, select, textarea');
    const insideLabel = (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') && el.closest('label');
    if (!el.matches('a, button, input, select, textarea, [role="button"], label')) continue;
    // A checkbox inside its label has one real target: the label. Measure that,
    // not the 16px box the browser draws.
    if (tag === 'LABEL' && !isLabelForInput) continue;
    if (insideLabel) continue;

    if (r.right <= 0 || r.left >= vw) {
      // …unless it lives inside a horizontally scrollable strip, which is how
      // carousels and chip rows are legitimately built.
      let scroller = el.parentElement;
      let inScroller = false;
      while (scroller && scroller !== document.body) {
        const s = getComputedStyle(scroller);
        if (s.overflowX === 'auto' || s.overflowX === 'scroll') { inScroller = true; break; }
        scroller = scroller.parentElement;
      }
      if (!inScroller) offscreen.push({ sel: pathOf(el), text: textOf(el), left: Math.round(r.left) });
    }
    // Is this control inside a fixed bar pinned to the bottom? Those live on a
    // different layer: a chip scrolled near the bottom of the viewport is not
    // "crowded" by a tab-bar button that happens to sit over it, and the tab bar
    // is judged on its own (see perBar below).
    let inBottomBar = false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const as = getComputedStyle(a);
      if (as.position === 'fixed' && a.getBoundingClientRect().bottom >= vh - 4) { inBottomBar = true; break; }
    }
    targets.push({ el, sel: pathOf(el), text: textOf(el), w: Math.round(r.width), h: Math.round(r.height), r, inBottomBar });
  }

  // Floating overlays must not sit ON a control. The portals keep a notification
  // bell fixed 80px below the top edge, so on a phone it hovers over whatever
  // happens to be there — and on the messages page that is the search field. A
  // desktop sweep never sees this: the sidebar moves it out of the way.
  const fixedEls = [...document.querySelectorAll('body *')]
    .filter((el) => shown(el) && getComputedStyle(el).position === 'fixed');
  const covered = [];
  for (const f of fixedEls) {
    const fr = f.getBoundingClientRect();
    if (fr.width < 8 || fr.height < 8) continue;
    if (fr.width >= vw - 1 && fr.height >= vh - 1) continue;   // backdrop, not a widget
    for (const t of targets) {
      if (f.contains(t.el) || t.el.contains(f)) continue;
      const r = t.r;
      const ox = Math.min(fr.right, r.right) - Math.max(fr.left, r.left);
      const oy = Math.min(fr.bottom, r.bottom) - Math.max(fr.top, r.top);
      if (ox > 8 && oy > 8) {
        covered.push({
          overlay: pathOf(f), overlayText: textOf(f), target: t.sel, targetText: t.text,
          ox: Math.round(ox), oy: Math.round(oy),
          // Bottom-anchored bars are judged at the bottom of the page instead
          // (see perBar below), so they are not counted twice.
          bottomAnchored: fr.bottom >= vh - 4,
        });
      }
    }
  }

  // WCAG 2.5.8, the spacing exception: an undersized target is ACCEPTABLE when
  // its 24px circle does not intersect another target's. That is exactly how a
  // lone 20px icon still works while three 22px chips packed 2px apart do not —
  // so a plain "smaller than 24" rule would report the first as a failure and
  // bury the second in noise.
  const small = [];
  for (const t of targets) {
    if (t.w >= 24 && t.h >= 24) continue;
    const cx = t.r.left + t.r.width / 2;
    const cy = t.r.top + t.r.height / 2;
    let crowdedBy = null;
    if (t.inBottomBar) continue;   // the tab bar's own buttons: judged separately
    for (const o of targets) {
      if (o === t || o.inBottomBar) continue;
      const ox = o.r.left + o.r.width / 2;
      const oy = o.r.top + o.r.height / 2;
      if (Math.hypot(ox - cx, oy - cy) < 24) { crowdedBy = o; break; }
    }
    if (crowdedBy) {
      small.push({ sel: t.sel, w: t.w, h: t.h, text: t.text, crowdedBy: crowdedBy.sel.slice(-42), crowdedByText: crowdedBy.text });
    }
  }

  // Measured against the TEXT, not the box. An element with overflow:hidden and
  // a wide child is normal — .btn-shine clips a translateX(-220%) pseudo-element
  // on every button in the app, and scrollWidth counts pseudo-elements. Only
  // text that actually does not fit is clipped.
  const clipped = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el) || !(el.innerText || '').trim()) continue;
    const s = getComputedStyle(el);
    if (s.textOverflow === 'ellipsis') continue;   // ellipsis is a deliberate choice
    if (s.overflowX !== 'hidden' && s.overflowY !== 'hidden') continue;
    // Two independent signals must agree, because each one alone lies:
    //   · scrollWidth counts pseudo-elements (every .btn-shine button looks
    //     clipped), and
    //   · a Range over a whole column returns the UNION of its lines, which can
    //     be wider than the box even when every line fits.
    if (el.scrollWidth <= el.clientWidth + 3) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const tr = range.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (tr.width > el.clientWidth + 3 || tr.right > r.right + 3 || tr.left < r.left - 3) {
      clipped.push({ sel: pathOf(el), textW: Math.round(tr.width), boxW: Math.round(r.width), text: textOf(el) });
    }
  }

  // A fixed bar anchored to the BOTTOM (the mobile tab bar) covers whatever is
  // at the bottom of the viewport at any scroll position — that is what a bottom
  // bar IS, and the page's own bottom padding already keeps the end of the
  // document clear of it. The only thing worth reporting is content it can never
  // be scrolled out from under, which is measured at the bottom of the page.
  const barCovered = [];
  for (const f of fixedEls) {
    const fr = f.getBoundingClientRect();
    if (fr.width < 8 || fr.height < 8) continue;
    if (fr.bottom < vh - 4) continue;            // not anchored to the bottom
    barCovered.push({ sel: pathOf(f), rect: { top: Math.round(fr.top), bottom: Math.round(fr.bottom) } });
  }
  // The app sets scroll-behavior: smooth, so a plain scrollTo has not moved
  // anything yet when the next line measures — which made every page look like
  // its last row was trapped under the tab bar. Force an instant scroll.
  const savedY = window.scrollY;
  const savedBehavior = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  window.scrollTo(0, document.documentElement.scrollHeight);
  const perBar = [];
  for (const bar of barCovered) {
    const f = fixedEls.find((el) => pathOf(el) === bar.sel);
    if (!f) continue;
    const fr = f.getBoundingClientRect();
    for (const t of targets) {
      if (f.contains(t.el) || t.el.contains(f)) continue;
      const r = t.el.getBoundingClientRect();
      const ox = Math.min(fr.right, r.right) - Math.max(fr.left, r.left);
      const oy = Math.min(fr.bottom, r.bottom) - Math.max(fr.top, r.top);
      if (ox > 8 && oy > 8) {
        perBar.push({ overlay: bar.sel, target: t.sel, targetText: t.text, ox: Math.round(ox), oy: Math.round(oy) });
      }
    }
  }
  window.scrollTo(0, savedY);
  root.style.scrollBehavior = savedBehavior;

  const bodyStyle = getComputedStyle(document.body);
  const htmlStyle = getComputedStyle(root);
  return {
    vw, vh,
    barCovered,
    docW: root.scrollWidth,
    docH: root.scrollHeight,
    overflowX: Math.max(0, root.scrollWidth - vw),
    hiddenByRoot: (bodyStyle.overflowX === 'hidden' || htmlStyle.overflowX === 'hidden') && root.scrollWidth > vw + 2,
    dir: root.dir,
    lang: root.lang,
    overflowing: overflowing.sort((a, b) => b.past - a.past).slice(0, 8),
    covered: covered.filter((c) => !c.bottomAnchored).slice(0, 6),
    bottomBarStuck: perBar.slice(0, 6),
    offscreen: offscreen.slice(0, 6),
    clipped: clipped.slice(0, 6),
    // Undersized AND crowded: the ones a thumb will actually miss.
    small: small.slice(0, 8),
    smallCount: targets.length,
    smallWcagCount: small.length,
    text: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().length,
    // Only tokens that can never be legitimate text. A bare "undefined" is NOT
    // one of them: the owner's error monitor legitimately displays raw fault
    // messages, and 'Cannot read properties of undefined' is exactly such a
    // message — flagging it reports the page for showing its own history.
    badTokens: ['NaN', '[object Object]'].filter((t) => (document.body ? document.body.innerText : '').includes(t)),
  };
})()`;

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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(method + ' timed out')); } }, 20000);
    });
  }
  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
}

async function httpJson(url, method = 'GET') {
  const res = await fetch(url, { method });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nahali-resp-'));
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=420,900',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try {
      const v = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
      if (v && v.webSocketDebuggerUrl) return { child, profile };
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('Chrome did not expose the DevTools endpoint');
}

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  const session = {};
  for (const [role, acc] of Object.entries(ACCOUNTS)) {
    const row = (await pool.query('SELECT id, name, role, token_version FROM users WHERE email = $1', [acc.email])).rows[0];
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
  const t = await httpJson(`http://127.0.0.1:${PORT}/json/new?about:blank`, 'PUT');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  let bucket = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      bucket.push('console: ' + (msg.params.args || []).map((a) => a.value || a.description || a.type).join(' ').slice(0, 160));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      bucket.push('uncaught: ' + String((d.exception && (d.exception.description || d.exception.value)) || d.text).slice(0, 160));
    }
  });

  const run = [];
  let currentAuth = null;

  for (const width of WIDTHS) {
    for (const locale of LOCALES) {
      console.log(`\n################ ${width}px · ${locale.toUpperCase()} ################`);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width, height: Math.round(width * 2.05), deviceScaleFactor: 2, mobile: true,
      });
      // Hover-capable pointer off: on a phone there is no hover, so anything that
      // only appears on :hover is effectively missing.
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

      for (const page of PAGES) {
        const authKey = page.role + '|' + locale;
        if (authKey !== currentAuth) {
          // The stored session lives per origin, and the locale is read at mount,
          // so both go in before the page that depends on them loads.
          await cdp.send('Page.navigate', { url: APP + '/login' });
          await sleep(900);
          await cdp.send('Runtime.evaluate', {
            expression: (page.role === 'public'
              ? `localStorage.removeItem('token'); localStorage.removeItem('user');`
                + `document.cookie = 'nahali_session=; Path=/; Max-Age=0';`
              : `localStorage.setItem('token', ${JSON.stringify(session[page.role].token)});`
                + `localStorage.setItem('user', ${JSON.stringify(JSON.stringify(session[page.role].user))});`
                // Same cookie mirror the login page sets — without it the
                // portal guard sends every authenticated page to /login.
                + `document.cookie = 'nahali_session=' + encodeURIComponent(${JSON.stringify(session[page.role].token)}) + '; Path=/; SameSite=Lax';`)
              + `localStorage.setItem('yourshop-lang', ${JSON.stringify(locale)});`
              + `localStorage.setItem('nahali-theme', 'dark');`,
          });
          currentAuth = authKey;
        }

        bucket = [];
        await cdp.send('Page.navigate', { url: 'about:blank' });
        await sleep(300);
        await cdp.send('Page.navigate', { url: APP + page.path });

        // Wait for text to settle, the same way the desktop sweep does.
        const started = Date.now();
        let prev = -1; let stable = 0;
        while (Date.now() - started < MAXWAIT) {
          await sleep(400);
          const r = await cdp.send('Runtime.evaluate', {
            returnByValue: true,
            expression: `(document.body ? document.body.innerText : '').replace(/\\s+/g,' ').trim().length`,
          }).catch(() => ({ result: { value: 0 } }));
          const len = r.result.value || 0;
          stable = len === prev ? stable + 1 : 0;
          prev = len;
          if (len > 200 && stable >= 2) break;
          if (stable >= 8) break;
        }

        let probe = {};
        try {
          const r = await cdp.send('Runtime.evaluate', { returnByValue: true, expression: PROBE });
          probe = r.result.value || {};
        } catch (e) { probe = { error: e.message }; }

        const record = { width, locale, ...page, probe, issues: [] };
        if ((probe.overflowX || 0) > 0) record.issues.push(`page scrolls ${probe.overflowX}px sideways`);
        if (probe.hiddenByRoot) record.issues.push('root overflow-x:hidden is masking overflow');
        if (probe.covered && probe.covered.length) record.issues.push(`${probe.covered.length} floating overlay(s) sitting on a control`);
        if (probe.bottomBarStuck && probe.bottomBarStuck.length) record.issues.push(`${probe.bottomBarStuck.length} control(s) the tab bar hides even at the bottom of the page`);
        if (probe.offscreen && probe.offscreen.length) record.issues.push(`${probe.offscreen.length} control(s) outside the viewport`);
        if (probe.clipped && probe.clipped.length) record.issues.push(`${probe.clipped.length} clipped text block(s)`);
        if (locale === 'ar' && probe.dir !== 'rtl') record.issues.push(`document dir is "${probe.dir}", not rtl`);
        if ((probe.smallWcagCount || 0) > 0) record.issues.push(`${probe.smallWcagCount} tap target(s) under 24px with another target within 24px`);
        // A phone viewport legitimately holds less text than a desktop one (the
        // barber's message list is ~100 chars), so the floor is low: this is here
        // to catch a page that rendered nothing, not to grade density.
        if ((probe.text || 0) < 60) record.issues.push(`only ${probe.text} chars rendered`);
        if (probe.badTokens && probe.badTokens.length) record.issues.push('literal ' + probe.badTokens.join('/'));
        if (bucket.length) record.issues.push(bucket[0]);

        run.push(record);
        const flag = record.issues.length ? '✗' : '✓';
        console.log(`${flag} ${page.path.padEnd(24)} ${String(probe.text || 0).padStart(5)} chars · overflow ${String(probe.overflowX ?? '?').padStart(4)}px · small ${String(probe.smallCount ?? '?').padStart(2)}${record.issues.length ? '  ← ' + record.issues.join('; ') : ''}`);
      }
    }
  }

  // ── detail: only the pages that failed, with the elements to blame ──
  const bad = run.filter((r) => r.issues.length);
  console.log('\n================ RESPONSIVE DETAIL (failures only) ================');
  for (const r of bad) {
    console.log(`\n--- ${r.width}px ${r.locale} ${r.path}  [${r.role}]  ${r.what}`);
    console.log(`    text ${r.probe.text} chars · viewport ${r.probe.vw} · doc ${r.probe.docW} · dir=${r.probe.dir} · ${r.probe.smallWcagCount} crowded tap target(s) of ${r.probe.smallCount} interactive`);
    for (const i of r.issues) console.log(`    ✗ ${i}`);
    for (const o of r.probe.overflowing || []) console.log(`      wide: ${o.past}px past the edge (w=${o.w}) ${o.sel}${o.text ? ' — "' + o.text + '"' : ''}`);
    for (const c of (r.probe.covered || [])) console.log(`      overlay: ${c.overlay}${c.overlayText ? ' ("' + c.overlayText + '")' : ''} covers ${c.ox}×${c.oy}px of ${c.target}${c.targetText ? ' — "' + c.targetText + '"' : ''}`);
    for (const c of (r.probe.bottomBarStuck || [])) console.log(`      stuck under the tab bar at max scroll: ${c.ox}×${c.oy}px of ${c.target}${c.targetText ? ' — "' + c.targetText + '"' : ''}`);
    for (const o of r.probe.offscreen || []) console.log(`      offscreen: left=${o.left} ${o.sel}${o.text ? ' — "' + o.text + '"' : ''}`);
    for (const c of r.probe.clipped || []) console.log(`      clipped: text is ${c.textW}px in a ${c.boxW}px box ${c.sel}${c.text ? ' — "' + c.text + '"' : ''}`);
    for (const s of (r.probe.small || [])) console.log(`      small: ${s.w}×${s.h} ${s.sel}${s.text ? ' — "' + s.text + '"' : ''}  [next to ${s.crowdedByText || s.crowdedBy}]`);
  }

  console.log('\n================ SUMMARY ================');
  console.log(`combinations checked: ${run.length}   with issues: ${bad.length}`);
  const byPath = new Map();
  for (const r of bad) byPath.set(r.path, (byPath.get(r.path) || 0) + 1);
  for (const [p, n] of [...byPath.entries()].sort((a, b) => b[1] - a[1])) console.log(`  · ${p} — fails in ${n} combination(s)`);
  console.log('========================================');

  ws.close();
  try { child.kill(); } catch {}
  await sleep(400);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

main().catch((e) => { console.error('RESPONSIVE AUDIT CRASHED:', e.message); process.exit(1); });
