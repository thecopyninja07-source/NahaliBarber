'use strict';
// scripts/authorization.test.js
//
//   npm test
//
// The audit found endpoints whose access rule was wrong or simply absent: any
// logged-in account could read any customer's credibility score, any barber's
// revenue, the whole customer directory, write into a conversation it was not
// part of, and register itself as a barber. `src/utils/authorization.js` is now
// the one place those answers live, so each rule can be pinned here instead of
// being re-derived (or forgotten) inside a route.
//
// Pure functions only: no server, no database, so this runs in CI.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  roleNeedsOwnerSession,
  ownerSecretAccepted,
  isConversationParticipant,
  canViewCredibility,
  canViewBarberRevenue,
  canBookForBarber,
  messageSearchScope,
} = require('../src/utils/authorization');

// ── registering a barber is an owner action ────────────────────────────────

test('registering a barber requires an owner session', () => {
  assert.equal(roleNeedsOwnerSession('barber'), true);
});

test('a client or owner signup is not an owner-only action', () => {
  assert.equal(roleNeedsOwnerSession('client'), false);
  assert.equal(roleNeedsOwnerSession('owner'), false);
  assert.equal(roleNeedsOwnerSession(undefined), false);
});

// ── the owner secret must fail CLOSED ──────────────────────────────────────

test('the configured owner secret is accepted when it matches', () => {
  assert.equal(ownerSecretAccepted({ expected: 's3cret', provided: 's3cret' }), true);
});

test('a wrong owner secret is refused', () => {
  assert.equal(ownerSecretAccepted({ expected: 's3cret', provided: 'nope' }), false);
});

test('a MISSING secret header is refused', () => {
  assert.equal(ownerSecretAccepted({ expected: 's3cret', provided: undefined }), false);
});

// The bug this pins: with the env var unset the old comparison was
// `undefined !== undefined` — false — so a request that omitted the header was
// accepted as an owner signup. An unconfigured deployment must refuse instead.
test('an UNCONFIGURED secret never matches, even with no header at all', () => {
  assert.equal(ownerSecretAccepted({ expected: undefined, provided: undefined }), false);
  assert.equal(ownerSecretAccepted({ expected: null, provided: undefined }), false);
  assert.equal(ownerSecretAccepted({ expected: '', provided: '' }), false);
  assert.equal(ownerSecretAccepted({ expected: '   ', provided: '   ' }), false);
});

test('a blank provided secret never matches a real one', () => {
  assert.equal(ownerSecretAccepted({ expected: 's3cret', provided: '' }), false);
  assert.equal(ownerSecretAccepted({ expected: 's3cret', provided: '   ' }), false);
});

// ── conversations belong to two people ─────────────────────────────────────

const conv = { user1_id: 'a', user2_id: 'b' };

test('both members of a conversation are participants', () => {
  assert.equal(isConversationParticipant(conv, 'a'), true);
  assert.equal(isConversationParticipant(conv, 'b'), true);
});

test('a stranger holding the conversation id is not a participant', () => {
  assert.equal(isConversationParticipant(conv, 'c'), false);
  assert.equal(isConversationParticipant(conv, undefined), false);
  assert.equal(isConversationParticipant(null, 'a'), false);
});

// ── credibility: owner, self, or the client's own barber ───────────────────

test('the owner may read any credibility', () => {
  assert.equal(canViewCredibility({ requesterId: 'o', requesterRole: 'owner', clientId: 'c' }), true);
});

test('a client may read only their own credibility', () => {
  assert.equal(canViewCredibility({ requesterId: 'c', requesterRole: 'client', clientId: 'c' }), true);
  assert.equal(canViewCredibility({ requesterId: 'c2', requesterRole: 'client', clientId: 'c' }), false);
});

test('a barber may read a client they have served', () => {
  assert.equal(
    canViewCredibility({ requesterId: 'bar', requesterRole: 'barber', clientId: 'c', hasRelationship: true }),
    true
  );
});

test('a barber may NOT read a client they have never served', () => {
  assert.equal(
    canViewCredibility({ requesterId: 'bar', requesterRole: 'barber', clientId: 'c', hasRelationship: false }),
    false
  );
  assert.equal(
    canViewCredibility({ requesterId: 'bar', requesterRole: 'barber', clientId: 'c' }),
    false
  );
});

test('an unknown role reads nobody', () => {
  assert.equal(canViewCredibility({ requesterId: 'x', requesterRole: 'ghost', clientId: 'c' }), false);
});

// ── revenue: the barber who earned it, and the owner ──────────────────────

test('the owner may read any barber revenue', () => {
  assert.equal(canViewBarberRevenue({ requesterId: 'o', requesterRole: 'owner', barberId: 'bar' }), true);
});

test('a barber may read only their own revenue', () => {
  assert.equal(canViewBarberRevenue({ requesterId: 'bar', requesterRole: 'barber', barberId: 'bar' }), true);
  assert.equal(canViewBarberRevenue({ requesterId: 'bar2', requesterRole: 'barber', barberId: 'bar' }), false);
});

test('a client may read no barber revenue', () => {
  assert.equal(canViewBarberRevenue({ requesterId: 'c', requesterRole: 'client', barberId: 'bar' }), false);
});

// ── bookings land on your own calendar ────────────────────────────────────

test('a client may book any barber', () => {
  assert.equal(canBookForBarber({ requesterId: 'c', requesterRole: 'client', barberId: 'bar' }), true);
});

test('a barber may book only on their own calendar', () => {
  assert.equal(canBookForBarber({ requesterId: 'bar', requesterRole: 'barber', barberId: 'bar' }), true);
  assert.equal(canBookForBarber({ requesterId: 'bar', requesterRole: 'barber', barberId: 'bar2' }), false);
});

test('an owner still cannot book through the booking route', () => {
  assert.equal(canBookForBarber({ requesterId: 'o', requesterRole: 'owner', barberId: 'bar' }), false);
});

// ── what a messaging search may look through ──────────────────────────────

test('search scope mirrors canMessage', () => {
  assert.equal(messageSearchScope('owner'), 'everyone');
  assert.equal(messageSearchScope('client'), 'barbers');
  assert.equal(messageSearchScope('barber'), 'own-clients');
});

test('an unknown role gets no search scope', () => {
  assert.equal(messageSearchScope('ghost'), null);
  assert.equal(messageSearchScope(undefined), null);
});
