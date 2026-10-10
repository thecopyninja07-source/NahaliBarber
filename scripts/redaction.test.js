// scripts/redaction.test.js
// Credentials must never survive into a log line or the monitoring table.
//
// Query-parameter redaction predates this file; the gap it closes is a JWT in
// a PATH segment (the SSE ticket endpoint and verification links carry tokens
// there). One real account JWT had already been stored in client_errors this
// way, so these cases are pinned: the token disappears, normal URLs do not.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { redactUrl } = require('../src/utils/logger');
const { routeShape } = require('../src/utils/routeShape');

// A well-formed JWT-shaped credential (header.payload.signature, base64url).
const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' +
  'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

test('a JWT in a path segment is redacted', () => {
  assert.equal(redactUrl(`/some/path/${JWT}`), '/some/path/[REDACTED]');
});

test('a JWT path segment followed by a query string is redacted', () => {
  assert.equal(redactUrl(`/api/v1/verify/${JWT}?step=2`), '/api/v1/verify/[REDACTED]?step=2');
});

test('a JWT used as a query value is redacted too', () => {
  assert.equal(redactUrl(`/callback?next=${JWT}`), '/callback?next=[REDACTED]');
});

test('existing query-parameter redaction still works', () => {
  assert.equal(redactUrl('/api/v1/events?ticket=abc123&x=1'), '/api/v1/events?ticket=***&x=1');
  assert.equal(redactUrl('/api/v1/events?token=abc123'), '/api/v1/events?token=***');
  assert.equal(redactUrl('/api/v1/x?api_key=abc123'), '/api/v1/x?api_key=***');
});

test('normal URLs pass through untouched', () => {
  assert.equal(redactUrl('/api/v1/appointments/12345?date=2026-10-03'), '/api/v1/appointments/12345?date=2026-10-03');
  assert.equal(redactUrl('/uploads/avatar-1.2.3.png'), '/uploads/avatar-1.2.3.png');
  assert.equal(redactUrl('/api/v1/releases/v1.2.3'), '/api/v1/releases/v1.2.3');
});

test('a website address is not mistaken for a credential', () => {
  // The bug: "three dot-separated segments, the first one long" describes every
  // hostname as well as every token, so each report from the deployed site was
  // stored as https://[REDACTED]/… — the owner's page could not tell a real
  // user apart from a local test, which is the one thing that field is for.
  for (const url of [
    'https://nahali-barber.vercel.app/client/dashboard',
    'https://shop.example.co.uk/barber/calendar',
    'http://localhost:3000/owner/errors',
    'http://192.168.1.112:3100/client/dashboard',
  ]) {
    assert.equal(redactUrl(url), url, url);
  }
});

test('a token is still redacted inside a full URL', () => {
  assert.equal(
    redactUrl(`https://nahali-barber.vercel.app/verify/${JWT}`),
    'https://nahali-barber.vercel.app/verify/[REDACTED]'
  );
  assert.equal(
    redactUrl(`https://shop.example.com/cb?next=${JWT}&x=1`),
    'https://shop.example.com/cb?next=[REDACTED]&x=1'
  );
});

test('a padded token leaves no fragment behind', () => {
  // base64url encoders may append "=" padding; leaving it would still be a
  // fragment of the credential sitting in a log line.
  assert.equal(redactUrl(`/verify/${JWT}==`), '/verify/[REDACTED]');
});

test('a token in an error message is redacted too (messages are stored)', () => {
  assert.equal(
    redactUrl(`Failed to verify https://shop.example.com/verify/${JWT} — 401`),
    'Failed to verify https://shop.example.com/verify/[REDACTED] — 401'
  );
});

test('route shapes redact credentials and still collapse ids', () => {
  assert.equal(routeShape('GET', `/api/v1/token/${JWT}`), 'GET /api/v1/token/[REDACTED]');
  assert.equal(routeShape('GET', `/api/v1/token/${JWT}?x=1`), 'GET /api/v1/token/[REDACTED]');
  assert.equal(
    routeShape('GET', '/api/v1/credibility/3f2504e0-4f89-41d3-9a0c-0305e82c3301'),
    'GET /api/v1/credibility/:id'
  );
});
