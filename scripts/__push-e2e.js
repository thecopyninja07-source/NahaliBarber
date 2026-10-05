// scripts/__push-e2e.js
// Hand-run proof of END-TO-END web push delivery against a REAL browser.
//
// Why a real browser: the in-app automation Chromium ships without an FCM push
// service, so `pushManager.subscribe()` fails there with "push service not
// available". Real Chrome/Edge can actually subscribe, which is the only way to
// prove the whole chain (subscribe -> store -> send -> service worker -> banner).
//
// Prerequisite: a Chrome/Edge started with remote debugging, e.g.
//   chrome.exe --remote-debugging-port=9222 --remote-allow-origins=* \
//              --user-data-dir=<fresh temp dir> about:blank
// then:  node scripts/__push-e2e.js
//
// It talks CDP over Node's built-in WebSocket (no dependencies) and the API over
// fetch. Any throw is reported with the step that failed.

const CDP_HTTP = process.env.CDP_HTTP || 'http://127.0.0.1:9222';
const API = process.env.API_URL || 'http://localhost:5000';
const APP = process.env.APP_URL || 'http://localhost:3000';
const EMAIL = process.env.E2E_EMAIL || 'karim@test.tn';
const PASSWORD = process.env.E2E_PASSWORD || 'test1234';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// kept at module scope so a failure can close the socket without tripping
// libuv's handle assertion on exit
let wsRef = null;
// the page's CDP session id, so console events can be labelled honestly
let pageSessionId = null;

async function httpJson(url, opts) {
  const r = await fetch(url, opts);
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(fn) {
    this.listeners.push(fn);
  }
}

async function main() {
  const steps = [];
  const step = (name, detail) => {
    steps.push({ name, detail });
    console.log(`\n=== ${name} ===`);
    if (detail !== undefined) console.log(typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2));
  };

  // 1) connect to the browser
  const version = await httpJson(`${CDP_HTTP}/json/version`);
  if (!version.webSocketDebuggerUrl) throw new Error(`No CDP websocket at ${CDP_HTTP} — is Chrome running with --remote-debugging-port?`);
  step('browser', { browser: version.Browser, ua: version['User-Agent'] });

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  wsRef = ws;
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket error')), { once: true });
  });
  const cdp = new CDP(ws);

  // Best-effort console capture (the page's own logs, plus any other target we
  // end up attached to). Labelled by session so it is never misleading.
  const swLogs = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      swLogs.push(`[${msg.sessionId === pageSessionId ? 'page' : 'other'}] ${text}`);
    }
  });

  // 2) log in through the API to get a token for the page
  const login = await httpJson(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!login || !login.success) throw new Error(`login failed: ${JSON.stringify(login)}`);
  const token = login.data.token;
  const user = login.data.user;
  step('login', { name: user.name, role: user.role });

  // 3) open a tab on the app and attach
  const created = await cdp.send('Target.createTarget', { url: `${APP}/client/dashboard` });
  const attached = await cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
  const sessionId = attached.sessionId;
  pageSessionId = sessionId;

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);

  // 4) grant the notification permission up-front so no prompt blocks the run
  await cdp.send('Browser.grantPermissions', {
    origin: APP,
    permissions: ['notifications'],
  });

  const evalInPage = async (expression, awaitPromise = true) => {
    const r = await cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue: true, userGesture: true },
      sessionId
    );
    if (r.exceptionDetails) {
      throw new Error(`page exception: ${r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)}`);
    }
    return r.result?.value;
  };

  // Wait until the tab is actually ON the app origin and finished loading —
  // a fresh target reports "complete" on about:blank, where localStorage is an
  // opaque origin and throws SecurityError.
  const waitForApp = async () => {
    for (let i = 0; i < 80; i++) {
      try {
        const state = await evalInPage('({ href: location.href, ready: document.readyState })', false);
        if (state && typeof state.href === 'string' && state.href.startsWith(APP) && state.ready === 'complete') {
          return state;
        }
      } catch {
        /* context may be mid-navigation */
      }
      await sleep(500);
    }
    throw new Error(`app never finished loading on ${APP}`);
  };

  await waitForApp();
  await evalInPage(
    `localStorage.setItem('token', ${JSON.stringify(token)});` +
      `localStorage.setItem('user', ${JSON.stringify(JSON.stringify(user))});` +
      // The portal guard (src/proxy.ts) reads a cookie mirror of the session —
      // the real login page sets it too, so a scripted sign-in must set both or
      // every portal page bounces back to /login.
      `document.cookie = 'nahali_session=' + encodeURIComponent(${JSON.stringify(token)}) + '; Path=/; SameSite=Lax'; 'ok'`,
    false
  );
  // Navigate deliberately: the server-side portal guard redirects a signed-out
  // visitor to /login, so a plain reload would just reload the login page.
  await cdp.send('Page.navigate', { url: `${APP}/client/dashboard` }, sessionId);
  await waitForApp();
  await sleep(3000);

  const pageInfo = await evalInPage(
    '({ href: location.href, title: document.title, token: !!localStorage.getItem("token"), buttons: [...document.querySelectorAll("button")].map((b) => (b.innerText || "").trim()).filter(Boolean).slice(0, 30) })',
    false
  );
  step('page after auth', pageInfo);

  // 5) drive the REAL UI: open the bell, click Enable, wait for a subscription
  const enableResult = await evalInPage(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = { permissionBefore: typeof Notification !== 'undefined' ? Notification.permission : 'none' };

    const bells = [...document.querySelectorAll('button')].filter((b) => b.textContent.includes('🔔'));
    bells.sort((a, b) => a.textContent.length - b.textContent.length);
    out.bellFound = bells.length > 0;
    if (bells[0]) bells[0].click();
    await sleep(600);

    const panel = document.querySelector('#push-notifications-panel');
    out.panelOpen = !!panel;
    const enable = panel && [...panel.querySelectorAll('button')].find((b) => /تفعيل|Enable/i.test(b.innerText));
    out.enableFound = !!enable;
    if (enable) enable.click();

    const reg = await navigator.serviceWorker.ready;
    let sub = null;
    for (let i = 0; i < 40; i++) {
      sub = await reg.pushManager.getSubscription();
      if (sub) break;
      await sleep(500);
    }
    out.hasSubscription = !!sub;
    out.permissionAfter = typeof Notification !== 'undefined' ? Notification.permission : 'none';
    if (sub) {
      out.endpointHost = new URL(sub.endpoint).host;
      out.subscription = sub.toJSON();
    }
    const panel2 = document.querySelector('#push-notifications-panel');
    out.panelText = panel2 ? panel2.innerText.replace(/\\n+/g, ' | ').slice(0, 200) : null;
    return out;
  })()`);
  step('ui enable flow', enableResult);

  if (!enableResult.hasSubscription) {
    step('RESULT', { ok: false, reason: 'no push subscription was created' });
    console.log('service worker logs:', swLogs.slice(-20));
    process.exit(2);
  }

  // 6) send a push through the app's own test endpoint
  const marker = `PUSH E2E OK ${new Date().toISOString().slice(11, 19)}`;
  const sendResp = await httpJson(`${API}/api/push/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ title: marker, body: 'end-to-end push delivery verified' }),
  });
  step('send push', sendResp);

  // 7) did the service worker actually show the notification?
  const delivered = await evalInPage(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const reg = await navigator.serviceWorker.ready;
    const seen = [];
    for (let i = 0; i < 40; i++) {
      const ns = await reg.getNotifications();
      for (const n of ns) {
        const item = { title: n.title, body: n.body, tag: n.tag };
        if (!seen.some((s) => s.tag === item.tag)) seen.push(item);
      }
      if (seen.some((s) => String(s.title).includes('PUSH E2E OK'))) return { got: true, seen };
      await sleep(500);
    }
    return { got: false, seen };
  })()`);
  step('service worker notifications', delivered);
  step('console logs', swLogs.slice(-15));

  console.log('\n================ SUMMARY ================');
  const ok = delivered.got === true;
  console.log(`push subscription : ${enableResult.hasSubscription ? 'YES' : 'no'} (${enableResult.endpointHost || '-'})`);
  console.log(`push delivered    : ${ok ? 'YES — the service worker received it and showed a notification' : 'NO'}`);
  console.log('========================================');
  process.exit(ok ? 0 : 3);
}

main().catch((err) => {
  console.error('\n❌ push-e2e failed:', err.message);
  try {
    if (wsRef) wsRef.close();
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(1), 100);
});
