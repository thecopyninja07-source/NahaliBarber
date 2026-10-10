// scripts/error-environment.test.js
// "Is this fault mine, or a customer's?" — one rule, one place.
//
// Both servers write to the same client_errors table: the local `npm start` and
// the Render deployment share DATABASE_URL, so a fault the owner caused by
// changing something ten minutes ago sits in the same list as a fault a real
// customer hit. Before this, they also shared a count.
//
// The rule has two directions and they are deliberately different:
//   · WRITING a row — an address decides it, and a row with no address (the
//     backend recorder stores a route shape) is decided by that server's own
//     NODE_ENV.
//   · READING an old row that predates the column — only the stored address can
//     speak, and a route shape cannot, so it says 'unknown' instead of guessing.
// Guessing there would be actively wrong: the deployment reading its own table
// would label every one of the owner's old local crashes as production.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { environmentOf, environmentFromUrl } = require('../src/utils/errorEnvironment');

const LOCAL_PAGES = [
  'http://localhost:3000/barber/dashboard',
  'https://localhost:3000/client/dashboard',
  'http://127.0.0.1:5000/owner/errors',
  'http://[::1]:3000/',
  'http://192.168.1.112:3100/client/dashboard',
  'http://10.0.0.7:3000/',
  'http://172.16.4.2:3000/',
  'http://172.31.255.254/',
  'http://169.254.10.1/',
];

const LIVE_PAGES = [
  'https://nahali-barber.vercel.app/client/dashboard',
  'https://nahali-barber-git-main.vercel.app/',
  'https://coiffure.tn/owner/errors',
  // A lookalike must not pass: the whole host is matched, so a public address
  // that merely mentions localhost is still public.
  'https://localhost.evil.example/',
  'https://notlocalhost.com/',
];

test('a page on the owner’s own network is development', () => {
  for (const url of LOCAL_PAGES) {
    assert.equal(environmentOf(url, 'production'), 'development', url);
  }
});

test('a page served from anywhere else is production', () => {
  for (const url of LIVE_PAGES) {
    assert.equal(environmentOf(url, ''), 'production', url);
  }
});

test('a row with no address belongs to the server that wrote it', () => {
  // The backend recorder stores a route shape; push failures store "push:send".
  assert.equal(environmentOf('GET /api/v1/appointments', 'production'), 'production');
  assert.equal(environmentOf('push:send', 'production'), 'production');
  assert.equal(environmentOf('', 'production'), 'production');
  // NODE_ENV is unset on a developer machine and set to 'production' by
  // render.yaml, so anything that is not exactly 'production' is development.
  assert.equal(environmentOf('GET /api/v1/appointments', undefined), 'development');
  assert.equal(environmentOf('push:send', 'development'), 'development');
  assert.equal(environmentOf('', ''), 'development');
});

test('a page address wins over the server it was reported to', () => {
  // A local page pointed at the deployed API is still a local page: the owner
  // is looking for what happened to CUSTOMERS, and this was not one.
  assert.equal(environmentOf('http://localhost:3000/x', 'production'), 'development');
  // And the reverse: a customer's browser reporting to a local API.
  assert.equal(environmentOf('https://nahali-barber.vercel.app/x', 'development'), 'production');
});

test('reading an old row: only the stored address can speak', () => {
  assert.equal(environmentFromUrl('http://localhost:3000/barber/dashboard'), 'development');
  assert.equal(environmentFromUrl('http://192.168.1.112:3100/client/dashboard'), 'development');
  assert.equal(environmentFromUrl('https://nahali-barber.vercel.app/owner/errors'), 'production');
});

test('an old row whose address cannot say stays unknown instead of guessing', () => {
  // Backend rows store a route shape — no host, so no answer.
  assert.equal(environmentFromUrl('GET /api/v1/auth/me'), 'unknown');
  assert.equal(environmentFromUrl('push:send'), 'unknown');
  assert.equal(environmentFromUrl(''), 'unknown');
  assert.equal(environmentFromUrl(undefined), 'unknown');
  // A row stored back when the site's own address was being redacted is not
  // evidence of a live site either: "[REDACTED]" is not a host.
  assert.equal(environmentFromUrl('https://[REDACTED]/client/dashboard'), 'unknown');
  assert.equal(environmentFromUrl('not a url at all'), 'unknown');
});
