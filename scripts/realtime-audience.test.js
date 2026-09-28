'use strict';
// scripts/realtime-audience.test.js
//
//   npm test
//
// The SSE bus used to write every event it emitted to EVERY open connection. A
// customer's phone therefore received every other customer's bookings,
// cancellations, waiting-list offers and messages: ids it could do nothing with,
// each one provoking a refetch of data that had not changed for them. Nothing
// looked broken — which is exactly why it survived.
//
// Delivery is now decided per connection, against an audience the caller must
// name. These tests pin that decision, and pin that every call site names one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { selectClients, encodeEvent } = require('../src/utils/realtimeAudience');

const KARIM = '715e6702-d166-4872-ab3c-4f3ca33f1819';
const OTHER_CLIENT = '9e664c7e-3048-4b1c-8a05-63dbd0034947';
const YOUSSEF = 'd0a894da-ad5f-4af8-8684-a54b9ab0663c';
const OWNER = '70ead915-b0f1-4613-a8fc-ca8bbb1fb733';

// Four people with the app open: two customers, a barber, the owner console.
const SCREENS = [
  { userId: KARIM, role: 'client', name: 'karim' },
  { userId: OTHER_CLIENT, role: 'client', name: 'other-client' },
  { userId: YOUSSEF, role: 'barber', name: 'youssef' },
  { userId: OWNER, role: 'owner', name: 'owner' },
];

const namesOf = (list) => list.map((c) => c.name).sort();

test('an event addressed to one user reaches that user and nobody else', () => {
  assert.deepEqual(namesOf(selectClients(SCREENS, { users: [KARIM] })), ['karim']);
});

test('naming another customer never delivers to anyone else either', () => {
  assert.deepEqual(namesOf(selectClients(SCREENS, { users: [OTHER_CLIENT] })), ['other-client']);
});

test('every screen a user has open receives their event', () => {
  // A phone and a laptop on the same login are two connections, one person.
  const twoTabs = [...SCREENS, { userId: KARIM, role: 'client', name: 'karim-laptop' }];
  assert.deepEqual(namesOf(selectClients(twoTabs, { users: [KARIM] })), ['karim', 'karim-laptop']);
});

test('a role audience reaches every connection holding that role', () => {
  // The owner console is the only place a user directory is shown.
  assert.deepEqual(namesOf(selectClients(SCREENS, { roles: ['owner'] })), ['owner']);
  assert.deepEqual(namesOf(selectClients(SCREENS, { roles: ['barber'] })), ['youssef']);
});

test('users and roles combine, and a connection is still selected once', () => {
  // An appointment concerns its client and its barber, and the owner console
  // tracks every appointment in the shop.
  const audience = { users: [KARIM, YOUSSEF], roles: ['owner'] };
  assert.deepEqual(namesOf(selectClients(SCREENS, audience)), ['karim', 'owner', 'youssef']);

  // Naming a user who also matches by role must not duplicate the delivery.
  const overlapping = selectClients(SCREENS, { users: [OWNER], roles: ['owner'] });
  assert.equal(overlapping.length, 1);
});

test('an absent or empty audience delivers to nobody', () => {
  // The regression itself: `emit(event, payload)` with no audience used to mean
  // "every connected phone".
  for (const audience of [undefined, null, {}, { users: [] }, { roles: [] }, { users: [], roles: [] }]) {
    assert.deepEqual(selectClients(SCREENS, audience), [], JSON.stringify(audience));
  }
});

test('an audience naming a user who is not connected is simply empty', () => {
  assert.deepEqual(selectClients(SCREENS, { users: ['nobody-is-logged-in'] }), []);
});

test('blank ids are ignored rather than matching somebody', () => {
  const audience = { users: [null, undefined, '', KARIM] };
  assert.deepEqual(namesOf(selectClients(SCREENS, audience)), ['karim']);
});

test('a connection whose role is unknown still matches by user id', () => {
  const anon = [{ userId: KARIM, role: null, name: 'karim' }];
  assert.deepEqual(namesOf(selectClients(anon, { users: [KARIM] })), ['karim']);
  assert.deepEqual(selectClients(anon, { roles: ['client'] }), []);
});

test('an event is framed the way EventSource expects', () => {
  assert.equal(
    encodeEvent('notification:new', { userId: KARIM, url: '/client/appointments' }),
    `event: notification:new\ndata: {"userId":"${KARIM}","url":"/client/appointments"}\n\n`
  );
  assert.equal(encodeEvent('waiting:changed'), 'event: waiting:changed\ndata: {}\n\n');
});

// ── The call sites ────────────────────────────────────────────────────────────
//
// A rule that only some callers follow is not a rule. This walks src/ and
// requires every `realtime.emit(...)` to hand `emit` an audience.

const SRC_DIR = path.join(__dirname, '..', 'src');
const CALL = 'realtime.emit(';

function jsFilesIn(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...jsFilesIn(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

/** The top-level arguments of the call whose `(` sits at `open`, as source text. */
function splitArgs(src, open) {
  const args = [];
  let current = '';
  let depth = 0;

  for (let i = open + 1; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === '/' && next === '/') {                        // line comment
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {                        // block comment
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {            // string / template
      current += ch;
      const quote = ch;
      for (i++; i < src.length; i++) {
        current += src[i];
        if (src[i] === '\\') { i++; current += src[i]; continue; }
        if (src[i] === quote) break;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; current += ch; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (ch === ')' && depth === 0) { args.push(current); return args; }
      depth--;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) { args.push(current); current = ''; continue; }
    current += ch;
  }
  return args;
}

test('every realtime.emit call site names an audience', () => {
  const offenders = [];
  let callSites = 0;

  for (const file of jsFilesIn(SRC_DIR)) {
    // The bus's own file documents the signature and reports the mistake.
    if (file.endsWith(path.join('services', 'realtime.js'))) continue;

    const src = fs.readFileSync(file, 'utf8');
    for (let idx = src.indexOf(CALL); idx !== -1; idx = src.indexOf(CALL, idx + 1)) {
      callSites++;
      const args = splitArgs(src, idx + CALL.length - 1);
      const line = src.slice(0, idx).split('\n').length;
      const where = `${path.relative(path.join(__dirname, '..'), file)}:${line}`;

      if (args.length !== 3) {
        offenders.push(`${where} — ${args.length} argument(s), expected (event, payload, audience)`);
      } else if (/^\s*(null|undefined)\s*$/.test(args[2])) {
        offenders.push(`${where} — audience is ${args[2].trim()}`);
      }
    }
  }

  assert.deepEqual(offenders, []);
  // Guards the scan itself: a rename that stopped matching would pass silently.
  assert.ok(callSites >= 20, `expected at least 20 emit call sites, found ${callSites}`);
});
