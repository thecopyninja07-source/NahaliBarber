// scripts/error-report-endpoint.test.js
// The REAL error-report endpoint, over HTTP, with the settings the deployed
// server actually runs.
//
// Why this file exists: routes/errors.js used to keep its own reading of
// CORS_ORIGIN. Reading the same setting in two places is what let the bug hide.
// Under the deployed value ("*") that copy compared the literal "*" against a
// real origin, matched nothing, and threw away every api-source report — a
// failed request, the commonest error a real user produces — while answering
// 200 {"success":true}. It could not appear locally: CORS_ORIGIN is unset on a
// developer's machine, and both readings treat unset as "allow everything".
//
// cors-origin.test.js pins the shared predicate in isolation. This file pins the
// wiring — the real router, at both mounts server.js serves, behind the real CORS
// layer, built from production's setting — which is the half a unit test cannot
// reach.
//
// Each setting runs in its own CHILD process. That is not decoration: the
// deployed value is in the environment before any module loads (Render sets it
// before server.js starts), and reading it once at boot is exactly how server.js
// builds its CORS layer. A child per setting exercises that real sequence
// instead of assuming when the route looks at the setting — which is the
// assumption that let the original bug through.
//
// Only SQL execution is replaced (there is no database here), following
// scripts/error-pipeline.test.js.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const SHOP = 'https://nahali-barber.vercel.app';
const STRANGER = 'https://not-our-shop.example';

// ── The scenarios, and the setting each one runs under ──────────────────
const CASES = {
  // The value the deployed API has today.
  deployed: { setting: '*', what: 'CORS_ORIGIN="*" — the deployed value' },
  // A real allow-list, to show the fix did not simply open the door.
  allowlist: { setting: SHOP, what: `CORS_ORIGIN="${SHOP}" — a real allow-list` },
  // What a developer's machine has, which is why none of this showed up locally.
  unset: { setting: undefined, what: 'CORS_ORIGIN unset — the local default' },
};

const CHILD = 'ERROR_REPORT_E2E_CHILD';
const CASE = 'ERROR_REPORT_E2E_CASE';

// ── Parent: one child per scenario ──────────────────────────────────────
if (process.env[CHILD] !== '1') {
  // Required only here: the child is a plain script, and loading the test
  // runner in it would install an exit path it has no use for.
  const { test } = require('node:test');

  const runCase = (name) => {
    const env = { ...process.env, [CHILD]: '1', [CASE]: name, CORS_ORIGIN: CASES[name].setting };
    if (CASES[name].setting === undefined) delete env.CORS_ORIGIN;
    return spawnSync(process.execPath, [__filename], { env, encoding: 'utf8', timeout: 30000 });
  };

  // A failing child is reported with its own output, so the assertion that
  // broke is readable in `npm test` without a second run.
  const report = (r) =>
    [
      `child exited with status ${r.status}${r.signal ? ` (signal ${r.signal})` : ''}`,
      r.stdout?.trim(),
      r.stderr?.trim(),
    ]
      .filter(Boolean)
      .join('\n');

  for (const name of Object.keys(CASES)) {
    test(`${CASES[name].what}: error reports behave as they do in production`, () => {
      const result = runCase(name);
      assert.equal(result.status, 0, report(result));
    });
  }
} else {
  const express = require('express');
  const cors = require('cors');

  // Capture what would reach storage; the route keeps calling query() for real.
  const dbPath = require.resolve('../src/config/database');
  const inserted = [];
  const fakeQuery = async (text, params) => {
    if (/INSERT\s+INTO\s+client_errors/i.test(text)) {
      inserted.push(params);
      return { rows: [{ id: inserted.length }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    children: [],
    exports: { query: fakeQuery, pool: { end: async () => {} } },
  };

  const { corsOptions, EXPOSED_RATE_LIMIT_HEADERS } = require('../src/config/cors');
  const errorRoutes = require('../src/routes/errors');

  // The endpoint as server.js wires it. The per-IP rate limiter is left out on
  // purpose: it never consults CORS_ORIGIN or the report's origin, and one
  // shared counter would only add flakiness.
  const app = express();
  app.use(cors(corsOptions(process.env.CORS_ORIGIN, EXPOSED_RATE_LIMIT_HEADERS)));
  app.use(express.json());
  app.use('/api/errors', errorRoutes);
  app.use('/api/v1/errors', errorRoutes);

  /** A report, posted the way the front-end posts it — Origin header included. */
  const post = (base, { origin, source, message, path = '/api/errors' }) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify({
        message,
        source,
        severity: 'error',
        url: `${SHOP}/owner/errors`,
        timestamp: new Date().toISOString(),
      }),
    });

  // The INSERT is awaited before the response is sent, so once fetch() resolves
  // the row is already captured. Column order is errors.js's own:
  // message, stack, digest, component_stack, url, …, severity, source.
  const stored = () => inserted.map((p) => ({ message: p[0], url: p[4], source: p[10] }));

  const server = app.listen(0, async () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    let code = 0;
    let detail = '';
    try {
      await SCENARIOS[process.env[CASE]](base);
    } catch (err) {
      code = 1;
      detail = String((err && err.stack) || err);
    }
    if (code === 0) process.stdout.write(`ok — ${CASES[process.env[CASE]].what}\n`);
    else process.stderr.write(detail + '\n');
    // Leave by draining rather than by process.exit(): on Windows an explicit
    // exit with a live listener aborts inside libuv (a uv_async assertion) and
    // the parent would see a crash instead of the result. fetch keeps sockets
    // alive, so close them or the server never finishes closing.
    server.closeAllConnections?.();
    server.close(() => {
      process.exitCode = code;
    });
  });

  const SCENARIOS = {
    async deployed(base) {
      const crash = await post(base, { origin: SHOP, source: 'client', message: 'probe crash' });
      assert.equal(crash.status, 200);
      assert.equal((await crash.json()).success, true);

      const failed = await post(base, { origin: SHOP, source: 'api', message: 'probe failed request' });
      assert.equal(failed.status, 200);
      assert.equal((await failed.json()).success, true);
      assert.equal(
        failed.headers.get('access-control-allow-origin'),
        '*',
        'the browser must be allowed to hand the answer back to the page'
      );

      // The other mount the front-end uses.
      const v1 = await post(base, { origin: SHOP, source: 'api', message: 'probe v1', path: '/api/v1/errors' });
      assert.equal(v1.status, 200);

      // `url` keeps the address the report came from — the second thing that
      // only broke in production (the site's own address was being redacted).
      assert.deepEqual(stored(), [
        { message: 'probe crash', url: `${SHOP}/owner/errors`, source: 'client' },
        { message: 'probe failed request', url: `${SHOP}/owner/errors`, source: 'api' },
        { message: 'probe v1', url: `${SHOP}/owner/errors`, source: 'api' },
      ]);
    },

    async allowlist(base) {
      const ours = await post(base, { origin: SHOP, source: 'api', message: 'probe ours' });
      assert.equal(ours.status, 200);
      assert.equal(ours.headers.get('access-control-allow-origin'), SHOP);

      // A stranger claiming OUR OWN requests failed is refused — and still
      // answered 200, so a real reporter never retry-storms over a report we
      // dropped.
      const theirs = await post(base, { origin: STRANGER, source: 'api', message: 'probe theirs' });
      assert.equal(theirs.status, 200);
      assert.equal((await theirs.json()).success, true);

      // A CRASH report stays accepted from anyone: this endpoint is public by
      // design (a page can crash before anyone logs in), so the gate covers only
      // the api-source claim.
      const crash = await post(base, { origin: STRANGER, source: 'client', message: 'probe stranger crash' });
      assert.equal(crash.status, 200);

      assert.deepEqual(
        stored().map((r) => r.message),
        ['probe ours', 'probe stranger crash']
      );
    },

    async unset(base) {
      await post(base, { origin: SHOP, source: 'api', message: 'probe unset' });
      assert.deepEqual(
        stored().map((r) => r.message),
        ['probe unset'],
        'unset means "any origin", which is why the bug could not appear locally'
      );
    },
  };
}
