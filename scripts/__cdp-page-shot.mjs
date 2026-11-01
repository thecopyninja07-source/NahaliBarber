// Screenshot a local page at a chosen viewport, full page, through headless Chrome.
// Usage: node scripts/__cdp-page-shot.mjs <url> <out.png> [width] [height]
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const URL_ = process.argv[2];
const OUT = process.argv[3];
const W = Number(process.argv[4] || 1200);
const H = Number(process.argv[5] || 900);
const PORT = 9411;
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-shot-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-extensions',
  `--window-size=${W},${H}`,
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
  for (let i = 0; i < 60; i++) {
    try { ver = await (await fetch(`${HOST}/json/version`)).json(); break; } catch { await sleep(200); }
  }
  if (!ver) throw new Error('devtools endpoint never came up');

  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  };

  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp(method, params, sessionId);

  // A real layout viewport, not a window that Chrome clamps to the screen.
  await send('Emulation.setDeviceMetricsOverride', {
    width: W, height: H, deviceScaleFactor: 2, mobile: W < 600,
  });
  await send('Page.enable');
  await send('Page.navigate', { url: URL_ });

  for (let i = 0; i < 80; i++) {
    await sleep(150);
    const { result } = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
    if (result.value === 'complete') break;
  }
  await sleep(700);

  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: await send('Page.getLayoutMetrics').then((m) => ({
      x: 0, y: 0,
      width: W,
      height: Math.ceil(m.cssContentSize.height),
      scale: 1,
    })),
  });

  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(data, 'base64'));
  console.log('WROTE', OUT);
}

main()
  .catch((e) => { console.error('FAILED', e.message); process.exitCode = 1; })
  .finally(() => { try { ws?.close(); } catch {} chrome.kill(); });
