// Profile the landing page LOAD on a throttled CPU.
//
// Separate from __cdp-scroll-throttle.mjs, which measures scrolling. This one
// answers a different question: how long until the page is usable, and what is
// the main thread doing for that whole time. It injects observers via
// addScriptToEvaluateOnNewDocument (so first paint is caught, not missed), then
// runs a CPU profile across the load window and attributes the blocking work to
// scripts by aggregating self-time per script URL.
//
// Usage: node scripts/__cdp-load-profile.mjs [url] [rate]
//   rate = CPU throttle multiplier (1 = desktop, 4 = mid phone, 6 = low phone)
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const URL_ = process.argv[2] || 'http://localhost:64530/';
const RATE = Number(process.argv[3] || 6);
const PORT = 9333 + (RATE % 7);
const HOST = `http://127.0.0.1:${PORT}`;

const CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe'),
  'C:\\Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:\\Program Files/Microsoft/Edge/Application/msedge.exe',
];
const CHROME = CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME) { console.error('NO_CHROME'); process.exit(2); }

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-load-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-extensions',
  `--window-size=390,844`,
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let msgId = 0;
const pending = new Map();
let ws;

function cdp(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

// Observers injected before any page JS runs, so first paint and the earliest
// long tasks are captured rather than missed.
const INJECTED = `
(() => {
  window.__prof = { fcp: null, lcp: null, longTasks: [], cls: 0, nav: null, dcl: null, load: null };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__prof.fcp = Math.round(e.startTime); }).observe({ type: 'paint', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { const es = l.getEntries(); if (es.length) window.__prof.lcp = Math.round(es[es.length-1].startTime); }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__prof.longTasks.push({ dur: Math.round(e.duration), at: Math.round(e.startTime), name: e.name }); }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__prof.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch {}
  addEventListener('DOMContentLoaded', () => { window.__prof.dcl = Math.round(performance.now()); }, { once: true });
  addEventListener('load', () => { window.__prof.load = Math.round(performance.now()); }, { once: true });
})();
`;

async function main() {
  let ver = null;
  for (let i = 0; i < 50; i++) {
    try { ver = await (await fetch(`${HOST}/json/version`)).json(); break; } catch { await sleep(200); }
  }
  if (!ver) throw new Error('devtools endpoint never came up');

  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  };

  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const S = sessionId;

  await cdp('Page.enable', {}, S);
  await cdp('Runtime.enable', {}, S);
  await cdp('Performance.enable', {}, S);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, S);
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: INJECTED }, S);
  await cdp('Emulation.setCPUThrottlingRate', { rate: RATE }, S);

  // Start a CPU profile across the load window, then navigate. The profile's
  // call tree lets us attribute blocking CPU time to specific scripts.
  await cdp('Profiler.enable', {}, S);
  await cdp('Profiler.setSamplingInterval', { interval: 1000 }, S);
  await cdp('Profiler.start', {}, S);

  await cdp('Page.navigate', { url: URL_ }, S);

  // Wait for load + a settling tail so late long tasks are captured.
  for (let i = 0; i < 150; i++) {
    const r = await cdp('Runtime.evaluate', { expression: 'window.__prof && window.__prof.load', returnByValue: true }, S);
    if (r.result && r.result.value) break;
    await sleep(200);
  }
  await sleep(2500);

  const profile = await cdp('Profiler.stop', {}, S);

  const profRes = await cdp('Runtime.evaluate', { expression: 'JSON.stringify(window.__prof)', returnByValue: true }, S);
  const prof = JSON.parse(profRes.result.value);

  // Navigation timing for the network-side breakdown.
  const navRes = await cdp('Runtime.evaluate', {
    expression: `(() => { const n = performance.getEntriesByType('navigation')[0]; return JSON.stringify({ ttfb: Math.round(n.responseStart - n.requestStart), responseEnd: Math.round(n.responseEnd), domInteractive: Math.round(n.domInteractive), resources: performance.getEntriesByType('resource').length }); })()`,
    returnByValue: true,
  }, S);
  const nav = JSON.parse(navRes.result.value);

  console.log(JSON.stringify({ rate: RATE, url: URL_, ...prof, ...nav }, null, 1));

  // Print the top scripts by CPU during load, from the profile call tree.
  summarizeProfile(profile);

  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

function summarizeProfile(profile) {
  const tree = profile && profile.profile;
  if (!tree || !tree.nodes) { console.log('\n(no CPU profile captured)'); return; }
  // Walk the call tree, summing self-time per script URL.
  const byURL = {};
  const interval = (tree.samples && tree.timeDeltas)
    ? tree.timeDeltas.reduce((a, b) => a + b, 0) / tree.samples.length
    : 1000; // µs per sample
  for (const id of tree.samples) {
    const node = tree.nodes.find((n) => n.id === id);
    if (!node) continue;
    const url = (node.callFrame && (node.callFrame.url || node.callFrame.functionName)) || '(anonymous)';
    const key = url.split('/').slice(-1)[0].slice(0, 70) || '(native)';
    byURL[key] = (byURL[key] || 0) + 1;
  }
  const totalMs = tree.samples.length * interval / 1000;
  const scripts = Object.entries(byURL).sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([name, hits]) => ({ script: name, cpuMs: Math.round(hits * interval / 1000), pct: Math.round(100 * hits / tree.samples.length) }));
  console.log(`\n=== CPU PROFILE: total sampled main-thread time ~${Math.round(totalMs)}ms ===`);
  console.log('=== TOP SCRIPTS / FRAMES BY CPU (self-time) ===');
  for (const s of scripts) console.log(`  ${s.cpuMs}ms (${s.pct}%)\t${s.script}`);
}

main().catch((e) => { console.error('ERR', e.message); try { chrome.kill(); } catch {}; process.exit(1); });
