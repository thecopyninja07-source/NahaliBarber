#!/usr/bin/env node
// scripts/cors-origin.test.js — who may talk to this API, in one place.
//
//   npm test            (from the repository root)
//   node scripts/cors-origin.test.js
//
// The bug this pins down: the error-report endpoint kept its OWN reading of
// CORS_ORIGIN. It split the setting the same way the CORS layer does and stopped
// there, knowing neither "*" nor the trailing slash that file normalises. With
// the production value ("*") the API therefore served every origin — the shop
// worked — while that copy compared the literal "*" against
// "https://nahali-barber.vercel.app", matched nothing, and threw away every
// api-source report with a 200 {"success":true}. The most common real-user
// error (a failed request) never reached the owner's page, and no local test
// could see it: on a developer's machine the setting is unset, which both
// readings took to mean "allow everything".
//
// Pure function only — no server, no database, so it runs in CI.

const test = require('node:test');
const assert = require('node:assert/strict');

const { isOriginAllowed, corsAllowsAnyOrigin, parseCorsOrigins } = require('../src/config/cors');

const SHOP = 'https://nahali-barber.vercel.app';

test('an unset setting allows any origin — the documented local default', () => {
  for (const raw of [undefined, null, '', '   ']) {
    assert.equal(corsAllowsAnyOrigin(raw), true, `allows any: ${String(raw)}`);
    assert.equal(isOriginAllowed(SHOP, raw), true, `shop allowed for: ${String(raw)}`);
    assert.equal(isOriginAllowed('https://anything.example', raw), true);
  }
});

test('"*" allows any origin — the production value that used to drop reports', () => {
  assert.equal(corsAllowsAnyOrigin('*'), true);
  assert.equal(isOriginAllowed(SHOP, '*'), true);
  assert.equal(isOriginAllowed('https://anything.example', '*'), true);
});

test('"*" anywhere in a list still means any origin', () => {
  assert.equal(corsAllowsAnyOrigin(`https://other.example, *, ${SHOP}`), true);
  assert.equal(isOriginAllowed('https://anything.example', `https://other.example,*,${SHOP}`), true);
});

test('a real allow-list allows exactly its members, and nothing else', () => {
  const raw = `${SHOP},http://localhost:3000`;
  assert.equal(isOriginAllowed(SHOP, raw), true);
  assert.equal(isOriginAllowed('http://localhost:3000', raw), true);
  assert.equal(isOriginAllowed('https://some-other-site.example', raw), false);
  assert.equal(isOriginAllowed('', raw), false);
  assert.equal(isOriginAllowed(undefined, raw), false);
});

test('a trailing slash on an entry is tolerated — a browser Origin never has one', () => {
  assert.equal(isOriginAllowed(SHOP, `${SHOP}/`), true);
  assert.deepEqual(parseCorsOrigins(`${SHOP}/, http://localhost:3000/`), [
    SHOP,
    'http://localhost:3000',
  ]);
});

test('a lookalike origin is refused: only an exact match counts', () => {
  // The suffix/prefix tricks an allow-list must never fall for, plus a scheme
  // mismatch — which is a different origin to a browser, so it must not pass.
  assert.equal(isOriginAllowed(`${SHOP}.evil.example`, SHOP), false);
  assert.equal(isOriginAllowed('https://nahali-barber.vercel.app.evil.example', SHOP), false);
  assert.equal(isOriginAllowed('http://nahali-barber.vercel.app', SHOP), false);
  assert.equal(isOriginAllowed('nahali-barber.vercel.app', SHOP), false);
});
