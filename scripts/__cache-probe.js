#!/usr/bin/env node
// scripts/__cache-probe.js — temporary: is Cache Storage even writable here?
require('dotenv').config();
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const APP = process.env.UI_APP || 'http://localhost:3000';
const PORT = 9227;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url, method = 'GET') {
  const res = await fetch(url, { method });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.logs = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        this.logs.push(msg.params.type + ': ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 160));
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

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false });
  const client = (await pool.query("SELECT id, name, email FROM users WHERE email = 'karim@test.tn'")).rows[0];
  await pool.end();
  const token = jwt.sign({ id: client.id }, process.env.JWT_SECRET, { expiresIn: '2h' });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nahali-cache-'));
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=1440,900',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });

  for (let i = 0; i < 60; i++) {
    try { const v = await httpJson(`http://127.0.0.1:${PORT}/json/version`); if (v?.webSocketDebuggerUrl) break; } catch {}
    await sleep(250);
  }
  const target = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(APP + '/client/dashboard')}`, 'PUT')
    .catch(() => httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(APP + '/client/dashboard')}`));

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await sleep(2500);

  await cdp.eval(`localStorage.setItem('token', ${JSON.stringify(token)});
                  localStorage.setItem('user', ${JSON.stringify(JSON.stringify({ id: client.id, name: client.name, email: client.email, role: 'client' }))}); 'ok'`);
  await cdp.send('Page.navigate', { url: APP + '/client/dashboard' });
  await sleep(3500);

  console.log('\n--- page-level Cache Storage write ---');
  console.log(await cdp.eval(`(async () => {
    try {
      const c = await caches.open('page-probe');
      await c.put('/probe.txt', new Response('hello'));
      const keys = await caches.keys();
      const hit = await caches.match('/probe.txt');
      return { ok: true, keys, hit: hit && (await hit.text()) };
    } catch (e) { return { ok: false, err: e.message }; }
  })()`).catch((e) => 'eval error: ' + e.message));

  console.log('\n--- registering sw.js, then polling cache state (page stays put) ---');
  console.log(await cdp.eval(`navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(r => 'ok:' + r.scope).catch(e => 'ERR ' + e.message)`));
  for (let i = 0; i < 12; i++) {
    await sleep(1000);
    const s = await cdp.eval(`(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      const keys = await caches.keys();
      const urls = [];
      for (const n of keys) { const c = await caches.open(n); for (const k of await c.keys()) urls.push(k.url); }
      return { controller: Boolean(navigator.serviceWorker.controller),
               installing: r?.installing?.state ?? null, waiting: r?.waiting?.state ?? null, active: r?.active?.state ?? null,
               keys, count: urls.length };
    })()`).catch((e) => ({ error: e.message }));
    console.log(i + 's', JSON.stringify(s));
    if (s.count > 1) break;
  }

  console.log('\n--- console messages from the page/sw ---');
  console.log(cdp.logs.slice(-25).join('\n') || '(none)');

  await cdp.eval(`(async () => { const rs = await navigator.serviceWorker.getRegistrations(); for (const r of rs) await r.unregister(); const ns = await caches.keys(); for (const n of ns) await caches.delete(n); return 'cleaned'; })()`).catch(() => {});
  ws.close();
  try { child.kill(); } catch {}
  await sleep(400);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(0);
}

main().catch((e) => { console.error('CACHE PROBE CRASHED:', e.message); process.exit(1); });
