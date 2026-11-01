// Launch a real Chrome, throttle its CPU like a phone, scroll the landing page
// and measure actual frame timings. Drives the DevTools Protocol directly over
// Node's built-in WebSocket — no puppeteer/playwright needed.
//
// Usage: node scripts/__cdp-scroll-throttle.mjs [url] [rate]
//   rate = CPU throttle multiplier (1 = desktop, 4 = mid phone, 6 = low phone)
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const URL_ = process.argv[2] || 'http://localhost:64530/';
const RATE = Number(process.argv[3] || 4);
const PORT = 9223 + (RATE % 7);
const HOST = `http://127.0.0.1:${PORT}`;

// Windows Chrome/Edge locations, in order of preference.
const CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe'),
  'C:\\Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:\\Program Files/Microsoft/Edge/Application/msedge.exe',
];
const CHROME = CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME) { console.error('NO_CHROME'); process.exit(2); }

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-scroll-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-gpu-vsync',
  `--window-size=390,844`,
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wsConnect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  return ws;
}

let msgId = 0;
const pending = new Map();
function cdp(ws, method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

async function main() {
  // Wait for the DevTools endpoint.
  let target = null;
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${HOST}/json/version`);
      target = await r.json();
      break;
    } catch { await sleep(200); }
  }
  if (!target) throw new Error('devtools endpoint never came up');

  const ws = await wsConnect(target.webSocketDebuggerUrl);
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  };

  // Create a page target and attach.
  const { targetId } = await cdp(ws, 'Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp(ws, 'Target.attachToTarget', { targetId, flatten: true });
  const S = sessionId;

  await cdp(ws, 'Page.enable', {}, S);
  await cdp(ws, 'Runtime.enable', {}, S);
  await cdp(ws, 'Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
  }, S);
  // Apply the CPU throttle BEFORE load so the whole experience is slow.
  await cdp(ws, 'Emulation.setCPUThrottlingRate', { rate: RATE }, S);

  await cdp(ws, 'Page.navigate', { url: URL_ }, S);
  // Under CPU throttle the load is slow. Poll for a real, scrollable document
  // (complete + tall body + React mounted its reveal blocks) instead of a fixed
  // wait, so the scroll never runs against a half-loaded page.
  let ready = false;
  for (let i = 0; i < 120; i++) { // up to ~24s
    try {
      const r = await cdp(ws, 'Runtime.evaluate', {
        expression: `(() => !!(document.readyState === 'complete' && document.body && document.body.scrollHeight > 1200 && document.querySelectorAll('[data-reveal]').length > 5))()`,
        returnByValue: true,
      }, S);
      if (r.result && r.result.value) { ready = true; break; }
    } catch {}
    await sleep(300);
  }
  if (!ready) console.error('WARN: page never reported ready; results may be partial');
  await sleep(1800); // let the reveal arm + decorations start

  // Inject a monitor, scroll the page, and collect frame deltas + long tasks —
  // all inside the page so nothing resets mid-run.
  const expression = `(() => new Promise((resolve) => {
    const longTasks = [];
    try {
      new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ dur: Math.round(e.duration), at: Math.round(e.startTime) }); })
        .observe({ type: 'longtask', buffered: true });
    } catch {}
    let scrollStart = null, scrollEnd = null;
    const deltas = [];
    let last = performance.now();
    let scrolling = false;
    let idle = null;
    const loop = (now) => { const d = now - last; last = now; if (scrolling) deltas.push(d); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    const mark = () => { scrolling = true; if (scrollStart === null) scrollStart = performance.now(); scrollEnd = performance.now(); clearTimeout(idle); idle = setTimeout(() => scrolling = false, 180); };
    addEventListener('scroll', mark, { passive: true });

    const H = document.body.scrollHeight;
    const step = Math.round(innerHeight * 0.6);
    const down = []; for (let y = 0; y <= H - innerHeight; y += step) down.push(y);
    const seq = down.concat([...down].reverse());
    if (!seq.length) { resolve({ frames: 0, note: 'nothing to scroll: H=' + H }); return; }

    let i = 0;
    const tick = () => {
      if (i < seq.length) { window.scrollTo(0, seq[i++]); setTimeout(tick, 320); }
      else setTimeout(() => {
        const n = deltas.length;
        if (!n) { resolve({ frames: 0 }); return; }
        const s = [...deltas].sort((a, b) => a - b);
        const avg = deltas.reduce((a, b) => a + b, 0) / n;
        resolve({
          frames: n,
          avgMs: +avg.toFixed(2),
          fps: +(1000 / avg).toFixed(1),
          p50: +s[Math.floor(n * 0.5)].toFixed(1),
          p95: +s[Math.floor(n * 0.95)].toFixed(1),
          p99: +s[Math.floor(n * 0.99)].toFixed(1),
          worst: +s[n - 1].toFixed(1),
          dropped2plus: deltas.filter(x => x > 33.4).length,
          dropped4plus: deltas.filter(x => x > 67).length,
          visibleStutter: deltas.filter(x => x > 100).length,
          scrollWindow: scrollStart === null ? null : { from: Math.round(scrollStart), to: Math.round(scrollEnd) },
          // Split: work that ran BEFORE scrolling (load/hydration) vs DURING it.
          loadLongTasks: longTasks.filter(t => scrollStart === null || t.at < scrollStart).map(t => t.dur),
          scrollLongTasks: longTasks.filter(t => scrollStart !== null && t.at >= scrollStart).map(t => t.dur),
          allLongTasks: longTasks.map(t => t.dur),
        });
      }, 900);
    };
    setTimeout(tick, 300);
  }))()`;

  const res = await cdp(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, S);
  if (res.exceptionDetails) throw new Error('evaluate exception: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  if (process.env.CDP_DEBUG) console.error('RAW_RESULT', JSON.stringify(res.result));
  const stats = res.result.value || {};

  // One extra: how many decorations are animating under throttle.
  const idleRes = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => ({ running: document.getAnimations().filter(a=>a.playState==='running').length, canvas: !!document.querySelector('canvas') }))()`,
    returnByValue: true,
  }, S);

  console.log(JSON.stringify({ rate: RATE, url: URL_, ...stats, idle: idleRes.result.value }, null, 1));

  ws.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

main().catch((e) => { console.error('ERR', e.message); try { chrome.kill(); } catch {}; process.exit(1); });
