#!/usr/bin/env node
// scripts/sw-policy.test.js — load the REAL sw.js and assert its fetch policy.
//
//   npm test            (from the repository root)
//   node scripts/sw-policy.test.js
//
// Regression guard: the service worker must never intercept `/api/` or the SSE
// stream, must never write them to Cache Storage, and must never cache Next.js
// router payloads — all of which would leak or freeze authenticated data. It
// must still precache the shell, handle `/_next/` and static assets, and serve
// a real offline page for pages that were never visited.
//
// The policy is asserted here rather than in a browser on purpose: the app's
// API runs on a different origin in development, so a request to it bails out
// on the cross-origin rule and never proves the `/api/` rule itself. This test
// fakes a single-origin deployment (app and API behind one host, as in
// production) and drives the worker's fetch handler directly, so every branch
// is exercised for real — no browser, no server, no network, no dependencies.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const SW_PATH = path.join(__dirname, '..', 'frontend', 'public', 'sw.js');
const OFFLINE_PATH = path.join(__dirname, '..', 'frontend', 'public', 'offline.html');
const APP = 'https://app.nahali.example';

// The worker's own cache name, read from the source instead of hard-coded here:
// a release that bumps the version must not turn this suite red as collateral
// damage (and if the name disappears entirely that IS a failure worth having).
const SW_SOURCE = fs.readFileSync(SW_PATH, 'utf8');
const CACHE_NAME = (SW_SOURCE.match(/CACHE_NAME\s*=\s*'([^']+)'/) || [])[1] || '';
// Any other name stands for "a previous release": activate must delete it.
const PREVIOUS_CACHE = 'yourshop-previous-release';

// `node --test` runs each test file in a child process whose stdout carries the
// v8-serialized protocol back to the runner. Raw text written there can
// desynchronise the parent's parser (it scans for the v8 magic header and can
// misread prose as a message length), so the human-readable progress output
// goes to stderr instead — the runner reads stderr line by line and simply
// forwards it.
const emit = (...parts) => process.stderr.write(parts.join(' ') + '\n');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  emit(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

// ── cache mock: records every write so "did it cache this?" is answerable ──
const caches_ = new Map(); // name -> Map(absUrl -> Response)
const ops = []; // ['put', cacheName, url] | ['open', cacheName]

const abs = (u) => (typeof u === 'string' ? new URL(u, APP).href : u.url);

function makeCache(name) {
  const m = caches_.get(name) || new Map();
  caches_.set(name, m);
  return {
    addAll: async (urls) => {
      for (const u of urls) m.set(abs(u), new Response('PRECACHED ' + abs(u)));
    },
    put: async (req, res) => {
      m.set(abs(req), res);
      ops.push(['put', name, abs(req)]);
    },
    match: async (req) => m.get(abs(req)) || undefined,
    keys: async () => [...m.keys()].map((url) => ({ url })),
  };
}

const caches = {
  open: async (name) => {
    ops.push(['open', name]);
    return makeCache(name);
  },
  match: async (req) => {
    for (const m of caches_.values()) if (m.has(abs(req))) return m.get(abs(req));
    return undefined;
  },
  keys: async () => [...caches_.keys()],
  delete: async (name) => caches_.delete(name),
};

// ── minimal Request stand-in (undici refuses mode:'navigate') ──
function req({ url, method = 'GET', headers = {}, mode = 'cors', destination = '' }) {
  const flat = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const make = () => req({ url, method, headers, mode, destination });
  return {
    url,
    method,
    mode,
    destination,
    headers: { get: (n) => flat.get(String(n).toLowerCase()) || null },
    clone: make,
  };
}

// ── fetch mock ──
let networkUp = true;
const fetched = [];
const fetchMock = async (r) => {
  const url = abs(r);
  fetched.push(url);
  if (!networkUp) throw new TypeError('Failed to fetch');
  return new Response('LIVE ' + url, { status: 200, headers: { 'Content-Type': 'text/plain' } });
};

// ── self / scope ──
const handlers = {};
const self = {
  addEventListener: (type, fn) => {
    handlers[type] = fn;
  },
  location: new URL(APP),
  registration: { scope: APP + '/', showNotification: async () => {} },
  clients: { claim() {}, matchAll: async () => [], openWindow() {} },
  skipWaiting() {},
};

const sandbox = {
  self,
  caches,
  fetch: fetchMock,
  Response,
  URL,
  console: { log() {}, error() {}, warn() {} },
  clients: self.clients,
  setTimeout,
  clearTimeout,
};
vm.createContext(sandbox);
vm.runInContext(SW_SOURCE, sandbox, { filename: 'sw.js' });

// ── drive events ──
async function fireInstall() {
  let p;
  handlers.install({ waitUntil: (v) => (p = v) });
  await p;
  await tick();
}

async function fireActivate() {
  let p;
  handlers.activate({ waitUntil: (v) => (p = v) });
  await p;
  await tick();
}

/** Returns the promise passed to respondWith(), or null if never intercepted. */
async function fireFetch(r) {
  let responded = null;
  handlers.fetch({ request: r, respondWith: (v) => (responded = v) });
  return responded; // decision is synchronous by construction
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const cacheWritesFor = (needle) => ops.filter((o) => o[0] === 'put' && o[2].includes(needle));

async function runPolicy() {
  const offlineHtml = fs.readFileSync(OFFLINE_PATH, 'utf8');

  // ── 0. the shipped install precache covers the shell AND the offline page ──
  await fireInstall();
  const precached = [...(caches_.values().next().value?.keys() || [])];
  check('precache list includes the app shell', precached.some((u) => u === APP + '/'), precached.length + ' urls');
  check('precache list includes /offline.html', precached.some((u) => u.endsWith('/offline.html')));

  // ── 0b. activating clears the previous release's cache ──
  check('sw.js declares the cache it owns', CACHE_NAME !== '', 
    CACHE_NAME ? CACHE_NAME : 'no CACHE_NAME found in sw.js');
  caches_.set(PREVIOUS_CACHE, new Map([['https://app.nahali.example/', new Response('stale')]]));
  await fireActivate();
  check('activation drops the previous version\'s cache', !caches_.has(PREVIOUS_CACHE), `caches: ${[...caches_.keys()].join(', ')}`);
  check('activation keeps its own cache', CACHE_NAME !== '' && caches_.has(CACHE_NAME), `expected ${CACHE_NAME || '?'}`);

  // ── 1. the SSE stream is never intercepted ──
  const sse = await fireFetch(
    req({ url: APP + '/api/v1/events?ticket=one-time-ticket', headers: { Accept: 'text/event-stream' } })
  );
  await tick();
  check('SSE stream /api/v1/events is NOT intercepted', sse === null);
  check('SSE stream is not cached', cacheWritesFor('/api/v1/events').length === 0);

  // ── 2. authenticated API stays out of Cache Storage (same origin!) ──
  const priv = await fireFetch(
    req({ url: APP + '/api/v1/appointments/client', headers: { Authorization: 'Bearer x.y.z' } })
  );
  const pub = await fireFetch(req({ url: APP + '/api/v1/barbers' }));
  const notifs = await fireFetch(req({ url: APP + '/api/v1/notifications' }));
  await tick();
  check('authenticated /api/ request is NOT intercepted', priv === null);
  check('public /api/ request is NOT intercepted', pub === null);
  check('notifications /api/ request is NOT intercepted', notifs === null);
  check('no /api/ URL was ever written to Cache Storage', cacheWritesFor('/api/').length === 0, `${ops.filter((o) => o[0] === 'put').length} total puts`);

  // ── 3. writes are never intercepted either ──
  const post = await fireFetch(req({ url: APP + '/api/v1/appointments', method: 'POST' }));
  const put = await fireFetch(req({ url: APP + '/api/v1/users/locale', method: 'PUT' }));
  check('POST is NOT intercepted', post === null);
  check('PUT is NOT intercepted', put === null);

  // ── 4. any other origin passes straight through ──
  const other = await fireFetch(req({ url: 'http://localhost:5000/api/v1/barbers' }));
  const cdn = await fireFetch(req({ url: 'https://fonts.gstatic.com/s/x.woff2' }));
  check('cross-origin API call is NOT intercepted', other === null);
  check('third-party asset is NOT intercepted', cdn === null);

  // ── 5. Next.js router payloads are never served from cache ──
  const rscHeader = await fireFetch(req({ url: APP + '/client/dashboard', headers: { RSC: '1' } }));
  const rscQuery = await fireFetch(req({ url: APP + '/client/dashboard?_rsc=1abc' }));
  const prefetch = await fireFetch(req({ url: APP + '/client/dashboard', headers: { 'Next-Router-Prefetch': '1' } }));
  await tick();
  check('RSC:1 payload is NOT intercepted', rscHeader === null);
  check('?_rsc= request is NOT intercepted', rscQuery === null);
  check('router prefetch is NOT intercepted', prefetch === null);
  check('no RSC payload was cached', ops.filter((o) => o[0] === 'put').every((o) => !o[2].includes('_rsc')));

  // ── 6. non-http(s) schemes are left alone ──
  const ext = await fireFetch(req({ url: 'chrome-extension://abcdef/asset.js' }));
  check('chrome-extension:// request is NOT intercepted', ext === null);

  // ── 7. build artifacts are still served and cached (offline shell needs them) ──
  const chunk = await fireFetch(req({ url: APP + '/_next/static/chunks/main-abc.js', destination: 'script' }));
  check('a /_next/ chunk IS handled', chunk !== null);
  if (chunk) await chunk;
  await tick();
  check('a /_next/ chunk is cached for offline', cacheWritesFor('/_next/static/chunks/main-abc.js').length === 1);

  // ── 8. a plain static asset is still cache-first ──
  const icon = await fireFetch(req({ url: APP + '/icon-192.png', destination: 'image' }));
  check('a static asset IS handled', icon !== null);
  if (icon) await icon;

  // ── 9. navigations stay network-first, and degrade to real HTML offline ──
  const navUrl = APP + '/client/dashboard';
  const nav = await fireFetch(req({ url: navUrl, mode: 'navigate', destination: 'document' }));
  check('a navigation IS handled', nav !== null);
  const navRes = nav ? await nav : null;
  check('online navigation returns the live page', Boolean(navRes && (await navRes.text()).startsWith('LIVE')));
  await tick();
  check('online navigation is cached', cacheWritesFor(navUrl).length === 1);

  // network down: a visited page still opens
  networkUp = false;
  const cachedNav = await fireFetch(req({ url: navUrl, mode: 'navigate', destination: 'document' }));
  const cachedRes = await cachedNav;
  const cachedBody = await cachedRes.text();
  check('offline: a visited page is served from cache', cachedBody.startsWith('PRECACHED') || cachedBody.startsWith('LIVE'), cachedBody.slice(0, 40));

  // network down: a page never visited gets the offline page, not a bare 503
  const coldNav = await fireFetch(req({ url: APP + '/owner/reports', mode: 'navigate', destination: 'document' }));
  const coldRes = await coldNav;
  const coldBody = await coldRes.text();
  check('offline: an unvisited page returns the precached offline page', coldBody.includes('offline.html'), coldBody.slice(0, 40));
  check('offline: navigation never returns a bodiless "Offline" stub', coldBody.trim() !== 'Offline' && coldBody.length > 40);
  networkUp = true;

  // ── 10. the real offline.html is genuinely self-contained ──
  check('offline.html is a real document', /<html[\s>]/i.test(offlineHtml) && /<title>/i.test(offlineHtml));
  check('offline.html asks for no external resource', !/<link[^>]+stylesheet/i.test(offlineHtml) && !/src=["']https?:/i.test(offlineHtml), 'no remote css/js/img');
  check('offline.html offers a way back', /reload|try again|réessayer|إعادة/i.test(offlineHtml), 'retry + auto-reload on `online`');
  check('offline.html speaks all three languages', /عرب|إعادة/i.test(offlineHtml) && /réessayer|hors ligne/i.test(offlineHtml) && /offline/i.test(offlineHtml));
  check('offline.html honours light + dark', /\.dark|prefers-color-scheme/i.test(offlineHtml) && /nahali-theme/.test(offlineHtml));

  // ── 11. nothing left behind ──
  const allCached = [...caches_.values()].flatMap((m) => [...m.keys()]);
  const leaked = allCached.filter((u) => u.includes('/api/'));
  check('Cache Storage holds zero /api/ entries at the end', leaked.length === 0, leaked.slice(0, 3).join(', ') || `${allCached.length} non-API urls`);

  const failed = results.filter((r) => !r.ok);
  emit(`\n================ ${results.length - failed.length}/${results.length} checks passed ================`);
  if (failed.length) for (const f of failed) emit(`  ✗ ${f.name} — ${f.detail}`);
  return failed;
}

// A single test case on purpose: the checks share state and depend on order
// (the cache mock accumulates every write, and `networkUp` flips mid-run), so
// splitting them would mean re-driving the worker per check. `check()` records
// failures instead of throwing, so all of them always run and the assertion
// below reports the whole list rather than stopping at the first broken rule.
test('service worker fetch policy: never intercepts API or SSE traffic', async () => {
  const failed = await runPolicy();
  assert.deepStrictEqual(
    failed.map((f) => `${f.name}${f.detail ? ' — ' + f.detail : ''}`),
    [],
    `${failed.length} of ${results.length} service worker policy checks failed`
  );
});
