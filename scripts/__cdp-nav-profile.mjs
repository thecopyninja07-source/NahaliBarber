// Profile ONE client-side navigation (landing → register) on a throttled CPU.
// Answers "what is the transition spending its time on": the route's JS chunk,
// the register page's own render/effects, or native layout/paint.
//
// Usage: node scripts/__cdp-nav-profile.mjs [url] [rate]
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const URL_ = process.argv[2] || 'http://localhost:3311/';
const RATE = Number(process.argv[3] || 10);
const PORT = 9363 + (RATE % 7);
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-navprof-'));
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
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, S);
  // TOUCH=1 makes the media queries answer like a phone (pointer: coarse),
  // which is what the autofocus guard keys off.
  if (process.env.TOUCH === '1') {
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, S);
  }
  await cdp('Emulation.setCPUThrottlingRate', { rate: RATE }, S);

  await cdp('Page.navigate', { url: URL_ }, S);
  for (let i = 0; i < 140; i++) {
    const r = await cdp('Runtime.evaluate', {
      expression: `(() => !!(document.readyState === 'complete' && document.body && document.body.scrollHeight > 1200 && document.querySelectorAll('[data-reveal]').length > 5))()`,
      returnByValue: true,
    }, S);
    if (r.result && r.result.value) break;
    await sleep(300);
  }
  await sleep(3000); // hydrated

  await cdp('Profiler.enable', {}, S);
  await cdp('Profiler.setSamplingInterval', { interval: 1000 }, S);
  await cdp('Profiler.start', {}, S);

  // Click register and wait for the form + two painted frames + a short tail so
  // the entrance effects are included.
  const clickRes = await cdp('Runtime.evaluate', {
    expression: `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const a = [...document.querySelectorAll('a[href="/register"]')].find((el) => el.offsetParent !== null);
      if (!a) return { error: 'no register link' };
      const t0 = performance.now();
      a.click();
      while (location.pathname !== '/register' && performance.now() - t0 < 20000) await sleep(16);
      while (!document.querySelector('form.auth-form') && performance.now() - t0 < 20000) await sleep(16);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const settleMs = Math.round(performance.now() - t0);
      await sleep(1200);
      return { settleMs };
    })()`,
    awaitPromise: true,
    returnByValue: true,
  }, S);
  if (clickRes.exceptionDetails) throw new Error(clickRes.exceptionDetails.exception?.description || clickRes.exceptionDetails.text);
  const click = clickRes.result.value || {};

  const prof = await cdp('Profiler.stop', {}, S);

  const anims = await cdp('Runtime.evaluate', {
    expression: `(() => ({
      running: document.getAnimations().filter((a) => a.playState === 'running').length,
      linearts: document.querySelectorAll('.lineart').length,
      canvases: document.querySelectorAll('canvas').length,
      panelVisible: !!document.querySelector('.panel-deep') && document.querySelector('.panel-deep').getBoundingClientRect().width > 0,
      formArtVisible: !!document.querySelector('.auth-art') && document.querySelector('.auth-art').getBoundingClientRect().width > 0,
      svgPaths: document.querySelectorAll('.lineart path').length,
      pointerFine: matchMedia('(pointer: fine)').matches,
      activeTag: document.activeElement ? document.activeElement.tagName : null,
    }))()`,
    returnByValue: true,
  }, S);

  console.log(JSON.stringify({ rate: RATE, url: URL_, ...click, after: anims.result.value }, null, 1));
  summarize(prof);

  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

function summarize(profile) {
  const tree = profile && profile.profile;
  if (!tree || !tree.nodes) { console.log('\n(no CPU profile)'); return; }

  const byId = new Map(tree.nodes.map((n) => [n.id, n]));
  const interval = (tree.samples && tree.timeDeltas)
    ? tree.timeDeltas.reduce((a, b) => a + b, 0) / tree.samples.length
    : 1000;

  const byScript = new Map();
  const byFunc = new Map();
  const byNativeCaller = new Map();
  let totalHits = 0;

  // Parent links, so a native builtin can be attributed to the JS that called it.
  const parentById = new Map();
  for (const n of tree.nodes) for (const c of n.children || []) parentById.set(c, n.id);
  const jsCaller = (node) => {
    let cur = node;
    for (let i = 0; i < 12 && cur; i++) {
      const cf = cur.callFrame || {};
      if (cf.url) return (cf.functionName || '(anonymous)') + ' @' + cf.url.split('/').slice(-1)[0].slice(0, 45);
      const p = parentById.get(cur.id);
      cur = p ? byId.get(p) : null;
    }
    return null;
  };

  for (const id of tree.samples || []) {
    const node = byId.get(id);
    if (!node) continue;
    totalHits += 1;
    const cf = node.callFrame || {};
    if (!cf.url) {
      const key = (cf.functionName || '(program)') + ' ← ' + (jsCaller(node) || '(no JS caller)');
      byNativeCaller.set(key, (byNativeCaller.get(key) || 0) + 1);
    }
    // Native work shows up with an empty URL and a function name like
    // "Layout", "Paint", "UpdateLayoutTree" or "(program)".
    const url = cf.url || '(native)';
    const script = url === '(native)' ? '(native: ' + (cf.functionName || 'unknown') + ')' : url.split('/').slice(-1)[0].slice(0, 80);
    byScript.set(script, (byScript.get(script) || 0) + 1);
    const fn = (cf.functionName || '(anonymous)') + (cf.url ? '  @' + cf.url.split('/').slice(-1)[0].slice(0, 50) : '');
    byFunc.set(fn, (byFunc.get(fn) || 0) + 1);
  }

  const totalMs = totalHits * interval / 1000;
  console.log(`\n=== CPU: ~${Math.round(totalMs)}ms of sampled main-thread time ===`);
  console.log('--- by script / native category ---');
  for (const [k, hits] of [...byScript.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14)) {
    console.log(`  ${String(Math.round(hits * interval / 1000)).padStart(5)}ms (${String(Math.round(100 * hits / totalHits)).padStart(2)}%)  ${k}`);
  }
  console.log('--- native work by JS caller ---');
  for (const [k, hits] of [...byNativeCaller.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${String(Math.round(hits * interval / 1000)).padStart(5)}ms (${String(Math.round(100 * hits / totalHits)).padStart(2)}%)  ${k}`);
  }
  console.log('--- by function ---');
  for (const [k, hits] of [...byFunc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
    console.log(`  ${String(Math.round(hits * interval / 1000)).padStart(5)}ms (${String(Math.round(100 * hits / totalHits)).padStart(2)}%)  ${k}`);
  }
}

main().catch((e) => { console.error('ERR', e.message); try { chrome.kill(); } catch {}; process.exit(1); });
