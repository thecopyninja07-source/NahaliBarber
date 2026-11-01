// Same phone emulation as __cdp-scroll-throttle.mjs, but measures NAVIGATION:
// it clicks the real links (landing → register → login → landing) and times
// each transition — URL change, content on screen, worst frame gap, long tasks
// — plus a scroll pass on the login page. No puppeteer; raw CDP.
//
// Usage: node scripts/__cdp-nav-throttle.mjs [url] [rate]
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const URL_ = process.argv[2] || 'http://localhost:3311/';
const RATE = Number(process.argv[3] || 10);
const PORT = 9243 + (RATE % 7);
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-nav-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-gpu-vsync',
  '--window-size=390,844',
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

  const { targetId } = await cdp(ws, 'Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp(ws, 'Target.attachToTarget', { targetId, flatten: true });
  const S = sessionId;

  await cdp(ws, 'Page.enable', {}, S);
  await cdp(ws, 'Runtime.enable', {}, S);
  await cdp(ws, 'Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
  }, S);
  await cdp(ws, 'Emulation.setCPUThrottlingRate', { rate: RATE }, S);

  await cdp(ws, 'Page.navigate', { url: URL_ }, S);
  let ready = false;
  for (let i = 0; i < 140; i++) {
    try {
      const r = await cdp(ws, 'Runtime.evaluate', {
        expression: `(() => !!(document.readyState === 'complete' && document.body && document.body.scrollHeight > 1200 && document.querySelectorAll('[data-reveal]').length > 5))()`,
        returnByValue: true,
      }, S);
      if (r.result && r.result.value) { ready = true; break; }
    } catch {}
    await sleep(300);
  }
  if (!ready) console.error('WARN: landing never reported ready');
  // Under throttle React hydrates well after the DOM is ready; clicking before
  // that would produce a full page reload instead of a client transition.
  await sleep(3000);

  const expression = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const longTasks = [];
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) longTasks.push({ dur: Math.round(e.duration), at: Math.round(e.startTime) });
      }).observe({ type: 'longtask', buffered: false });
    } catch {}

    // Frame deltas, recorded only inside a measured window.
    const gaps = [];
    let recording = false;
    let last = performance.now();
    const loop = (now) => { if (recording) gaps.push(now - last); last = now; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);

    const waitFor = async (fn, timeout = 20000) => {
      const t0 = performance.now();
      while (performance.now() - t0 < timeout) {
        if (fn()) return performance.now() - t0;
        await sleep(16);
      }
      return -1;
    };
    const frameGapStats = () => {
      if (!gaps.length) return { frames: 0 };
      const s = [...gaps].sort((a, b) => a - b);
      return {
        frames: gaps.length,
        maxGap: +s[s.length - 1].toFixed(1),
        p95Gap: +s[Math.floor(s.length * 0.95)].toFixed(1),
        over33: gaps.filter((x) => x > 33.4).length,
        over100: gaps.filter((x) => x > 100).length,
      };
    };

    const legs = [];
    const clickLink = async (href, expectPath, expectSelector, label) => {
      const links = [...document.querySelectorAll('a[href="' + href + '"]')];
      const a = links.find((el) => el.offsetParent !== null) || links[0];
      if (!a) { legs.push({ label, error: 'link not found: ' + href }); return; }

      const fromPath = location.pathname;
      window.__navMarker = 'spa';
      const t0 = performance.now();
      const lt0 = t0;
      gaps.length = 0;
      recording = true;
      a.click();

      const urlMs = await waitFor(() => location.pathname === expectPath);
      const contentMs = await waitFor(() => !!document.querySelector(expectSelector));
      // Two frames so the content is actually painted, not just in the DOM.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const settleMs = performance.now() - t0;
      await sleep(350); // capture the first entrance frames too
      recording = false;

      const lt = longTasks.filter((t) => t.at !== undefined && t.at >= Math.round(lt0));
      legs.push({
        label,
        from: fromPath,
        to: location.pathname,
        clientSide: window.__navMarker === 'spa',
        urlMs: urlMs < 0 ? null : Math.round(urlMs),
        contentMs: contentMs < 0 ? null : Math.round(contentMs),
        settleMs: Math.round(settleMs),
        ...frameGapStats(),
        longTasks: lt.map((t) => t.dur),
        longTaskSum: lt.reduce((x, t) => x + t.dur, 0),
      });
    };

    // 1) landing hero -> register
    await clickLink('/register', '/register', 'form.auth-form', 'landing → register');
    // 2) register -> login (the "already have an account" link)
    await clickLink('/login', '/login', 'form.auth-form', 'register → login');
    // 3) login -> landing (the brand link at the top)
    await clickLink('/', '/', 'header.landing-nav', 'login → landing');

    // 4) scroll pass on the login page (in-app scrolling, not the landing)
    const navToLogin = await clickLink('/login', '/login', 'form.auth-form', 'landing → login (for scroll)');
    await sleep(1200);
    const scrollGaps = [];
    let sLast = performance.now();
    let sScroll = false;
    const sLoop = (now) => { const d = now - sLast; sLast = now; if (sScroll) scrollGaps.push(d); requestAnimationFrame(sLoop); };
    requestAnimationFrame(sLoop);
    const mark = () => { sScroll = true; };
    addEventListener('scroll', mark, { passive: true });
    const H = document.body.scrollHeight;
    const maxY = Math.max(0, H - innerHeight);
    const step = Math.round(innerHeight * 0.5);
    const down = [];
    for (let y = 0; y <= maxY; y += step) down.push(y);
    const seq = down.concat([...down].reverse());
    sScroll = true;
    for (const y of seq) { window.scrollTo(0, y); await sleep(300); }
    sScroll = false;
    const sSorted = [...scrollGaps].sort((a, b) => a - b);
    const loginScroll = scrollGaps.length ? {
      pageHeight: H,
      frames: scrollGaps.length,
      p50: +sSorted[Math.floor(sSorted.length * 0.5)].toFixed(1),
      p95: +sSorted[Math.floor(sSorted.length * 0.95)].toFixed(1),
      maxGap: +sSorted[sSorted.length - 1].toFixed(1),
      over33: scrollGaps.filter((x) => x > 33.4).length,
      over100: scrollGaps.filter((x) => x > 100).length,
    } : { frames: 0 };

    return {
      legs,
      loginScroll,
      animsOnLogin: document.getAnimations().filter((a) => a.playState === 'running').length,
    };
  })()`;

  const res = await cdp(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, S);
  if (res.exceptionDetails) throw new Error('evaluate exception: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  const out = res.result.value || {};

  console.log(JSON.stringify({ rate: RATE, url: URL_, width: 390, height: 844, ...out }, null, 1));

  ws.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

main().catch((e) => { console.error('ERR', e.message); try { chrome.kill(); } catch {}; process.exit(1); });
