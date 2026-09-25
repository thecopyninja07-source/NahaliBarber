#!/usr/bin/env node
// scripts/__sw-offline-probe.js — temporary diagnostic for the SW offline story.
//
//   node scripts/__sw-offline-probe.js
//
// Answers, in one run:
//   A) offline FULL navigation to a client page  → what renders?
//   B) offline CLIENT-SIDE click navigation      → does it even move?
//   C) offline -> back online                    → does it recover?

require('dotenv').config();
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const APP = process.env.UI_APP || 'http://localhost:3000';
const PORT = Number(process.env.UI_CDP_PORT || 9226);
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url, method = 'GET') {
  const res = await fetch(url, { method });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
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
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
}

const PAGE_STATE = `(() => {
  const t = (document.body.innerText || '').replace(/\\s+/g, ' ').trim();
  return {
    path: location.pathname,
    len: t.length,
    offlineUi: /unreachable|couldn.t reach|offline|reconnect|retry|try again|error/i.test(t),
    snippet: t.slice(0, 260),
  };
})()`;

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false });
  const client = (await pool.query("SELECT id, name, email FROM users WHERE email = 'karim@test.tn'")).rows[0];
  await pool.end();
  const token = jwt.sign({ id: client.id }, process.env.JWT_SECRET, { expiresIn: '2h' });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nahali-off-'));
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=1440,900',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });

  let version;
  for (let i = 0; i < 60; i++) {
    try { version = await httpJson(`http://127.0.0.1:${PORT}/json/version`); if (version?.webSocketDebuggerUrl) break; } catch {}
    await sleep(250);
  }
  const target = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(APP + '/login')}`, 'PUT')
    .catch(() => httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(APP + '/login')}`));

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await sleep(1500);

  await cdp.eval(`localStorage.setItem('token', ${JSON.stringify(token)});
                  localStorage.setItem('user', ${JSON.stringify(JSON.stringify({ id: client.id, name: client.name, email: client.email, role: 'client' }))});
                  'ok'`);

  // Warm the shell for the client pages we care about (so the SW has HTML cached),
  // which is exactly what a returning PWA user has.
  for (const p of ['/client/dashboard', '/client/appointments', '/client/messages']) {
    await cdp.send('Page.navigate', { url: APP + p });
    await sleep(3000);
  }
  const reg = await cdp.eval(`navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(r => 'ok:' + r.scope).catch(e => 'ERR: ' + e.message)`);
  console.log('\n=== registration ===\n' + reg);
  let controlled = false;
  for (let i = 0; i < 20; i++) { await sleep(500); controlled = await cdp.eval('Boolean(navigator.serviceWorker.controller)'); if (controlled) break; }
  console.log('controller after claim: ' + controlled);
  await cdp.send('Page.navigate', { url: APP + '/client/dashboard' });
  await sleep(3500);

  console.log('\n=== ONLINE baseline ===');
  console.log(await cdp.eval(PAGE_STATE));
  console.log('SW state online: ' + JSON.stringify(await cdp.eval(`(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const n of names) { const c = await caches.open(n); for (const k of await c.keys()) urls.push(k.url); }
    const r = await navigator.serviceWorker.getRegistration();
    return { controller: Boolean(navigator.serviceWorker.controller), regScope: r && r.scope, active: r && r.active && r.active.state, caches: names, urls };
  })()`)));

  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(400);

  console.log('SW state while offline: ' + JSON.stringify(await cdp.eval(`(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const n of names) { const c = await caches.open(n); for (const k of await c.keys()) urls.push(k.url); }
    return { controller: Boolean(navigator.serviceWorker.controller), caches: names, urls, online: navigator.onLine };
  })()`).catch((e) => ({ error: e.message }))));

  console.log('\n=== A) offline FULL navigation to /client/appointments ===');
  await cdp.send('Page.navigate', { url: APP + '/client/appointments' });
  await sleep(4000);
  console.log(await cdp.eval(PAGE_STATE));

  console.log('\n=== A2) offline FULL navigation to /client/dashboard ===');
  await cdp.send('Page.navigate', { url: APP + '/client/dashboard' });
  await sleep(4000);
  console.log(await cdp.eval(PAGE_STATE));

  console.log('\n=== B) offline CLIENT-SIDE click navigation (dashboard -> appointments) ===');
  console.log(await cdp.eval(`(async () => {
    const a = document.querySelector('a[href="/client/appointments"]');
    if (!a) return { clicked: false };
    a.click();
    await new Promise(r => setTimeout(r, 3000));
    const t = (document.body.innerText || '').replace(/\\s+/g, ' ').trim();
    return { clicked: true, path: location.pathname, len: t.length,
             offlineUi: /unreachable|couldn.t reach|offline|reconnect|retry|try again|error/i.test(t),
             snippet: t.slice(0, 260) };
  })()`));

  console.log('\n=== C) back online, reload ===');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(400);
  await cdp.send('Page.navigate', { url: APP + '/client/appointments' });
  await sleep(4500);
  console.log(await cdp.eval(PAGE_STATE));

  await cdp.eval(`(async () => { const rs = await navigator.serviceWorker.getRegistrations(); for (const r of rs) await r.unregister(); const ns = await caches.keys(); for (const n of ns) await caches.delete(n); return 'cleaned'; })()`).catch(() => {});
  ws.close();
  try { child.kill(); } catch {}
  await sleep(400);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(0);
}

main().catch((e) => { console.error('PROBE CRASHED:', e.message); process.exit(1); });
