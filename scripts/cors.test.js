'use strict';
// scripts/cors.test.js
//
//   npm test
//
// CORS_ORIGIN shipped with two shapes that fail closed: the API answers every
// request normally, but no Access-Control-Allow-Origin reaches the browser, so a
// deployed frontend cannot call the API and nothing shows up in the server logs.
// The literal "*" was compared against the request Origin and never matched; a
// trailing slash never matched either, because a browser Origin carries no path.
//
// These pin both the resolved options and the header the browser actually reads,
// because the options alone can look right while the response header is absent.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cors = require('cors');

const { corsOptions, parseCorsOrigins, EXPOSED_RATE_LIMIT_HEADERS } = require('../src/config/cors');

const acao = (res) => res.headers.get('access-control-allow-origin');

/** Serve one endpoint under a CORS_ORIGIN value; returns its port and a closer. */
async function serve(value) {
  const app = express();
  app.use(cors(corsOptions(value)));
  app.get('/', (req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const get = (port, origin) =>
  fetch(`http://127.0.0.1:${port}/`, { headers: origin ? { Origin: origin } : {} });

// ── parsing and normalisation ──────────────────────────────────────────────

test('parseCorsOrigins trims, drops blanks and strips a trailing slash', () => {
  assert.deepEqual(parseCorsOrigins(' https://a.example.com/ , http://localhost:3000 ,, '), [
    'https://a.example.com',
    'http://localhost:3000',
  ]);
  assert.deepEqual(parseCorsOrigins(undefined), []);
  assert.deepEqual(parseCorsOrigins(''), []);
});

test('an empty value and "*" both mean "any origin"', () => {
  for (const value of ['', undefined, '*', ' * ', '*,https://a.example.com']) {
    const opts = corsOptions(value);
    assert.equal(opts.origin, '*', `CORS_ORIGIN=${JSON.stringify(value)} should open up`);
    assert.equal(opts.credentials, false);
    assert.deepEqual(opts.exposedHeaders, EXPOSED_RATE_LIMIT_HEADERS);
  }
});

test('a real allow-list keeps credentials and the normalised origins', () => {
  const opts = corsOptions('https://a.example.com/, https://b.example.com');
  assert.deepEqual(opts.origin, ['https://a.example.com', 'https://b.example.com']);
  assert.equal(opts.credentials, true);
  assert.deepEqual(opts.exposedHeaders, EXPOSED_RATE_LIMIT_HEADERS);
});

// ── the response header the browser actually reads ─────────────────────────

test('CORS_ORIGIN="*" sends Access-Control-Allow-Origin (regression)', async () => {
  const s = await serve('*');
  try {
    const res = await get(s.port, 'https://nahalibs.vercel.app');
    assert.equal(res.status, 200);
    assert.equal(acao(res), '*', 'the literal "*" must not reach the browser as a missing header');
  } finally {
    await s.close();
  }
});

test('an unset CORS_ORIGIN stays open for local development', async () => {
  const s = await serve('');
  try {
    assert.equal(acao(await get(s.port, 'http://localhost:3000')), '*');
  } finally {
    await s.close();
  }
});

test('a trailing slash in CORS_ORIGIN still matches the browser Origin (regression)', async () => {
  const s = await serve('https://nahalibs.vercel.app/');
  try {
    const allowed = await get(s.port, 'https://nahalibs.vercel.app');
    assert.equal(acao(allowed), 'https://nahalibs.vercel.app');
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

    const stranger = await get(s.port, 'https://evil.example.com');
    assert.equal(acao(stranger), null, 'an unlisted origin must stay refused');
  } finally {
    await s.close();
  }
});

test('every allow-listed origin is allowed and unlisted ones are not', async () => {
  const s = await serve('https://nahalibs.vercel.app, http://localhost:3000');
  try {
    assert.equal(acao(await get(s.port, 'https://nahalibs.vercel.app')), 'https://nahalibs.vercel.app');
    assert.equal(acao(await get(s.port, 'http://localhost:3000')), 'http://localhost:3000');
    assert.equal(acao(await get(s.port, 'https://evil.example.com')), null);
  } finally {
    await s.close();
  }
});

test('a preflight for the login route is answered for an allowed origin', async () => {
  const s = await serve('https://nahalibs.vercel.app');
  try {
    const res = await fetch(`http://127.0.0.1:${s.port}/`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://nahalibs.vercel.app',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    assert.equal(res.status, 204);
    assert.equal(acao(res), 'https://nahalibs.vercel.app');
    assert.match(res.headers.get('access-control-allow-methods') || '', /POST/);
    assert.match(
      (res.headers.get('access-control-allow-headers') || '').toLowerCase(),
      /authorization/,
      'the preflight must allow the Authorization header the app sends'
    );
  } finally {
    await s.close();
  }
});
