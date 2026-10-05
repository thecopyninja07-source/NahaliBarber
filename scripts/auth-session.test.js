#!/usr/bin/env node
// scripts/auth-session.test.js — Batch B: session/auth hardening guards.
//
//   npm test
//   node scripts/auth-session.test.js
//
// Two layers:
//   1. Pure logic — utils/tokenVersion.js is tested directly (no database
//      import, so the pool/migrations never start for a unit test).
//   2. Source guards — the wiring that cannot be observed without a live
//      server: the migration line, the model's SELECT/UPDATE statements, the
//      middleware's checks, the SSE ticket version binding, and the frontend
//      session-expiry path. The live HTTP behavior is covered by
//      scripts/__auth-session.js (npm run audit:auth).

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const { tokenVersionOf, tokenVersionOfToken, tokenVersionAllows } =
  require('../src/utils/tokenVersion');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Comments must not satisfy (or break) a source assertion. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

// ── 1. Pure token-version logic ─────────────────────────────────────────────

test('tokenVersionOf: missing/invalid reads as 0, a real bump is preserved', () => {
  assert.equal(tokenVersionOf({}), 0);
  assert.equal(tokenVersionOf({ token_version: null }), 0);
  assert.equal(tokenVersionOf({ token_version: 'nonsense' }), 0);
  assert.equal(tokenVersionOf({ token_version: -3 }), 0);
  assert.equal(tokenVersionOf({ token_version: 0 }), 0);
  assert.equal(tokenVersionOf({ token_version: 7 }), 7);
  assert.equal(tokenVersionOf({ token_version: '7' }), 7);
});

test('tokenVersionOfToken: no claim is null, garbage fails closed', () => {
  assert.equal(tokenVersionOfToken({}), null);
  assert.equal(tokenVersionOfToken({ tv: undefined }), null);
  assert.equal(tokenVersionOfToken({ tv: null }), null);
  assert.equal(tokenVersionOfToken({ tv: 0 }), 0);
  assert.equal(tokenVersionOfToken({ tv: '3' }), 3);
  assert.equal(tokenVersionOfToken({ tv: 'abc' }), -1);
  assert.equal(tokenVersionOfToken({ tv: -1 }), -1);
});

test('tokenVersionAllows: current tv accepted, stale rejected, legacy only at version 0', () => {
  // 1. login → token works (issued at the current version)
  assert.equal(tokenVersionAllows({ token_version: 0 }, { tv: 0 }), true);
  assert.equal(tokenVersionAllows({ token_version: 3 }, { tv: 3 }), true);
  // 2. password change bumped the column → the old token is stale
  assert.equal(tokenVersionAllows({ token_version: 1 }, { tv: 0 }), false);
  assert.equal(tokenVersionAllows({ token_version: 4 }, { tv: 3 }), false);
  // 3. missing `tv` (token issued before the feature) → valid only while 0
  assert.equal(tokenVersionAllows({ token_version: 0 }, {}), true);
  assert.equal(tokenVersionAllows({ token_version: 2 }, {}), false);
  // 4. malformed claim never matches
  assert.equal(tokenVersionAllows({ token_version: 0 }, { tv: 'abc' }), false);
  assert.equal(tokenVersionAllows({ token_version: 0 }, { tv: -1 }), false);
  // 5. a missing user row is a version-0 account: only legacy tokens pass the
  //    version test — the middleware's own "user not found" check runs first.
  assert.equal(tokenVersionAllows(null, {}), true);
  assert.equal(tokenVersionAllows(null, { tv: 1 }), false);
});

// ── 2. Backend wiring ───────────────────────────────────────────────────────

test('migration: token_version is added idempotently with a 0 default', () => {
  const db = stripComments(read('src/config/database.js'));
  assert.match(db, /ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0/);
});

test('User model: token_version is selected and a password change bumps it', () => {
  const user = stripComments(read('src/models/User.js'));
  const selects = user.match(/SELECT id, email[^`']*FROM users WHERE (email|id) = \$1/g) || [];
  assert.equal(selects.length, 2, 'findByEmail + findById');
  for (const sql of selects) assert.match(sql, /token_version/);
  assert.match(user, /UPDATE users SET password_hash = \$1, token_version = token_version \+ 1/);
});

test('middleware: expired/invalid/revoked/deactivated each answer with a clean coded failure', () => {
  const mw = stripComments(read('src/middleware/auth.js'));
  assert.match(mw, /const \{ tokenVersionAllows \} = require\('\.\.\/utils\/tokenVersion'\)/);
  assert.match(mw, /if \(!tokenVersionAllows\(user, decoded\)\)/);
  assert.match(mw, /code: 'SESSION_REVOKED'/);
  assert.match(mw, /code: 'TOKEN_EXPIRED'/);
  assert.match(mw, /code: 'TOKEN_INVALID'/);
  assert.match(mw, /code: 'AUTH_REQUIRED'/);
  assert.match(mw, /code: 'ACCOUNT_DEACTIVATED'/);
  // No raw error message may reach the client (the log keeps the detail).
  assert.doesNotMatch(mw, /error: 'Authentication failed: ' \+ error\.message/);
  assert.match(mw, /error: 'Authentication failed\. Please try again\.'/);
});

test('auth routes: /me, /profile and /password go through authenticate (no hand-rolled verify)', () => {
  const auth = stripComments(read('src/routes/auth.js'));
  assert.match(auth, /router\.get\('\/me', authenticate, async \(req, res\)/);
  assert.match(auth, /router\.put\('\/profile', authenticate, async \(req, res\)/);
  assert.match(auth, /router\.put\('\/password', authenticate, async \(req, res\)/);
  assert.doesNotMatch(auth, /jwt\.verify\(token, process\.env\.JWT_SECRET\)/);
  // Newly issued tokens carry the version.
  assert.match(auth, /tv: Number\(user\.token_version\) \|\| 0/);
  // The owner gate for barber creation honours revocation too.
  assert.match(auth, /if \(!tokenVersionAllows\(user, decoded\)\) return null;/);
});

test('deactivation paths bump token_version (owner delete + barber status)', () => {
  const users = stripComments(read('src/routes/users.js'));
  assert.match(users, /UPDATE users SET is_active = false, token_version = token_version \+ 1/);
  const barbers = stripComments(read('src/routes/barbers.js'));
  assert.match(barbers, /token_version = token_version \+ CASE WHEN \$1 THEN 0 ELSE 1 END/);
});

test('SSE tickets are bound to the minting session version', () => {
  const tickets = stripComments(read('src/services/sseTickets.js'));
  assert.match(tickets, /function issueTicket\(userId, tokenVersion = 0\)/);
  assert.match(tickets, /tokenVersion: Math\.floor\(Number\(tokenVersion\)\) \|\| 0/);
  assert.match(tickets, /return \{ userId: entry\.userId, tokenVersion: entry\.tokenVersion \};/);
  const realtime = stripComments(read('src/services/realtime.js'));
  assert.match(realtime, /issueTicket\(req\.user\.id, req\.user\.token_version\)/);
  assert.match(realtime, /\(Number\(user\.token_version\) \|\| 0\) !== record\.tokenVersion/);
  // Regression: the redemption must look up the redeemed user, not a variable
  // that the ticket record replaced.
  assert.doesNotMatch(realtime, /User\.findById\(userId\)/);
  assert.match(realtime, /User\.findById\(record\.userId\)/);
});

// ── 3. Frontend session expiry ──────────────────────────────────────────────

const TS = require(path.join(ROOT, 'frontend', 'node_modules', 'typescript'));
const SESSION_EXPIRY_SRC = path.join(ROOT, 'frontend', 'src', 'lib', 'sessionExpiry.ts');
const SESSION_COOKIE_SRC = path.join(ROOT, 'frontend', 'src', 'lib', 'sessionCookie.ts');

function transpileTs(file) {
  const source = fs.readFileSync(file, 'utf8');
  return TS.transpileModule(source, {
    compilerOptions: { module: TS.ModuleKind.CommonJS, target: TS.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: path.basename(file),
  }).outputText;
}

function loadSessionExpiry({ storageThrows = false } = {}) {
  const store = new Map([['token', 'stale'], ['user', '{"id":"1"}']]);
  const navigations = [];
  const cookies = [];
  let cookieValue = '';
  const moduleObj = { exports: {} };
  const cookieModule = { exports: {} };
  const sandbox = {
    console,
    localStorage: {
      removeItem: (key) => {
        if (storageThrows) throw new Error('storage disabled');
        store.delete(String(key));
      },
      getItem: (key) => (store.has(String(key)) ? store.get(String(key)) : null),
    },
    window: { location: { replace: (path) => navigations.push(path) } },
    document: {
      get cookie() {
        return cookieValue;
      },
      set cookie(value) {
        cookieValue = String(value);
        cookies.push(cookieValue);
      },
    },
  };
  vm.createContext(sandbox);

  // Each module gets its own wrapper so `module`/`exports`/`require` are
  // function-local bindings. Sharing them as sandbox globals would let the
  // second module overwrite the first one's, which silently turned the cookie
  // name into `undefined`.
  const requireImpl = (id) => {
    // Hand sessionExpiry the REAL cookie helper — both modules are loaded in
    // this context, so the expiry path is proven against the actual clearing
    // code rather than a stub.
    if (id === './sessionCookie') return cookieModule.exports;
    throw new Error(`unexpected require from sessionExpiry.ts: ${id}`);
  };
  const loadModule = (file, target) => {
    const factory = vm.runInContext(
      `(function (module, exports, require) {\n${transpileTs(file)}\n})`,
      sandbox,
      { filename: path.basename(file) }
    );
    factory(target, target.exports, requireImpl);
  };

  loadModule(SESSION_COOKIE_SRC, cookieModule);
  loadModule(SESSION_EXPIRY_SRC, moduleObj);

  return { api: moduleObj.exports, store, navigations, cookies };
}

test('sessionExpiry: clears the dead credentials and redirects to login exactly once', () => {
  const { api, store, navigations, cookies } = loadSessionExpiry();
  assert.equal(api.isRedirectingToLogin(), false);
  api.reportAuthExpired();
  api.reportAuthExpired(); // a dashboard fires many parallel 401s
  assert.equal(navigations.length, 1, 'one redirect per dead session');
  assert.equal(navigations[0], '/login?expired=1', 'the login page explains the redirect');
  assert.equal(store.has('token'), false);
  assert.equal(store.has('user'), false);
  // The server-readable mirror must go too, or the proxy keeps serving
  // portal pages for a session the client has already given up on.
  assert.match(cookies[cookies.length - 1], /^nahali_session=;/);
  assert.match(cookies[cookies.length - 1], /Max-Age=0/);
  assert.equal(api.isRedirectingToLogin(), true);
});

test('sessionExpiry: blocked storage still lands on the login screen', () => {
  const { api, navigations, cookies } = loadSessionExpiry({ storageThrows: true });
  api.reportAuthExpired();
  assert.equal(navigations.length, 1);
  // Blocked localStorage must not leave the cookie alive.
  assert.match(cookies[cookies.length - 1], /^nahali_session=;/);
});

test('frontend wiring: realtime, portal shell and i18n all honour the expiry path', () => {
  const realtime = read('frontend/src/lib/useRealtime.ts');
  assert.match(realtime, /import \{ reportAuthExpired \} from '\.\/sessionExpiry';/);
  assert.match(realtime, /reportAuthExpired\(\);/);

  const shell = read('frontend/src/components/PortalShell.tsx');
  assert.ok(shell.includes("from '@/lib/sessionExpiry'"), 'the shell imports the expiry handler');
  assert.match(shell, /fetch\(`\$\{API_URL\}\/api\/v1\/auth\/me`/);
  assert.match(shell, /if \(res\.status === 401 \|\| res\.status === 403\) reportAuthExpired\(\);/);

  for (const lang of ['en', 'fr', 'ar']) {
    const translations = read(`frontend/src/lib/i18n/translations/${lang}.ts`);
    assert.match(translations, new RegExp(`'auth\\.sessionExpired':`), `${lang} has the session-expired notice`);
  }
  const login = read('frontend/src/app/(auth)/login/page.tsx');
  assert.match(login, /get\('expired'\)/);
  assert.match(login, /setError\(t\('auth\.sessionExpired'\)\)/);
});
