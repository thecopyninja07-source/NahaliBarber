// scripts/error-alerts.test.js
// The decision table of "should this error ring the owner's phone?" — one
// notification per NEW kind of fault, silence for everything else.
//
// utils/errorAlerts.js takes its database, notifier and clock as arguments, so
// every branch is provable here without a real database, a real push service
// or real time. The interesting cases are the SILENT ones: an active group, a
// warning, the alert system's own push failures, and a burst of new types.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createErrorAlerter, BURST_MAX } = require('../src/utils/errorAlerts');

const ROW = {
  id: 101,
  message: 'TypeError: boom',
  digest: 'client:digest-1',
  severity: 'error',
  source: 'client',
  environment: 'production',
};

function makeDb({ prior = [], owners = [{ id: 'owner-1' }] } = {}) {
  const calls = [];
  const query = async (text, params = []) => {
    calls.push({ text, params });
    if (/FROM client_errors/i.test(text)) return { rows: prior };
    if (/FROM users/i.test(text)) return { rows: owners };
    return { rows: [] };
  };
  return { query, calls };
}

function makeNotifier() {
  const calls = [];
  const notify = async (userId, key, params, url) => {
    calls.push({ userId, key, params, url });
    return true;
  };
  return { notify, calls };
}

function build(overrides = {}) {
  const db = makeDb(overrides.db);
  const notifier = makeNotifier();
  const alerter = createErrorAlerter({
    query: db.query,
    notify: notifier.notify,
    windowMs: 24 * 60 * 60 * 1000,
    ...overrides.alerter,
  });
  return { alerter, db, notifier };
}

test('a new kind of error rings every owner once, pointing at the error page', async () => {
  const { alerter, notifier, db } = build({ db: { owners: [{ id: 'owner-1' }, { id: 'owner-2' }] } });

  const result = await alerter.maybeAlertForNewError(ROW);

  assert.equal(result.alerted, true);
  assert.equal(notifier.calls.length, 2);
  for (const call of notifier.calls) {
    assert.equal(call.key, 'error.alert');
    assert.equal(call.url, '/owner/errors');
    assert.equal(call.params.message, ROW.message);
  }
  // The prior-sighting check ran against the group key, excluding this row.
  const prior = db.calls.find((c) => /FROM client_errors/i.test(c.text));
  assert.equal(prior.params[0], ROW.message);
  assert.equal(prior.params[4], ROW.environment, 'the environment is part of the group');
  assert.equal(prior.params[5], ROW.id);
  assert.equal(prior.params[6], String(24 * 60 * 60 * 1000));
  assert.match(prior.text, /IS NOT DISTINCT FROM/);
});

test('a fault on the owner\u2019s own machine cannot silence the live one', async () => {
  // Both servers write to the same table, so the same message genuinely occurs
  // in both environments. If the group ignored the environment, crashing the
  // page locally once would mute the alert for the customer hitting it.
  const { alerter, db, notifier } = build();

  await alerter.maybeAlertForNewError({ ...ROW, environment: 'development' });
  await alerter.maybeAlertForNewError({ ...ROW, environment: 'production' });

  assert.equal(notifier.calls.length, 2, 'each environment rings for itself');
  const priorCalls = db.calls.filter((c) => /FROM client_errors/i.test(c.text));
  assert.deepEqual(
    priorCalls.map((c) => c.params[4]),
    ['development', 'production'],
    'the group lookup asked about the row\u2019s own environment'
  );
});

test('a fault whose group is already active stays silent', async () => {
  const { alerter, notifier } = build({ db: { prior: [{ '?column?': 1 }] } });

  const result = await alerter.maybeAlertForNewError(ROW);

  assert.equal(result.alerted, false);
  assert.equal(result.reason, 'already_active');
  assert.equal(notifier.calls.length, 0);
});

test('warnings never ring (429s belong on the page, not the lock screen)', async () => {
  const { alerter, notifier, db } = build();

  const result = await alerter.maybeAlertForNewError({ ...ROW, severity: 'warning' });

  assert.equal(result.alerted, false);
  assert.equal(result.reason, 'severity');
  assert.equal(notifier.calls.length, 0);
  assert.equal(db.calls.length, 0, 'no database work at all for a skipped severity');
});

test("the alert system's own push failures never ring (no loop)", async () => {
  const { alerter, notifier, db } = build();

  const result = await alerter.maybeAlertForNewError({
    ...ROW,
    digest: 'backend:push:send:generic',
    source: 'backend',
  });

  assert.equal(result.alerted, false);
  assert.equal(result.reason, 'own_failure');
  assert.equal(notifier.calls.length, 0);
  assert.equal(db.calls.length, 0);
});

test('two identical faults arriving together ring once', async () => {
  const { alerter, notifier } = build();

  const [a, b] = await Promise.all([
    alerter.maybeAlertForNewError(ROW),
    alerter.maybeAlertForNewError(ROW),
  ]);

  assert.equal(notifier.calls.length, 1);
  assert.equal(a.alerted, true);
  assert.equal(b.alerted, false);
  assert.equal(b.reason, 'in_flight');
});

test('a burst of new types is capped; the page keeps the rest', async () => {
  const { alerter, notifier } = build({ alerter: { maxAlerts: 2 } });

  const first = await alerter.maybeAlertForNewError({ ...ROW, message: 'new type one' });
  const second = await alerter.maybeAlertForNewError({ ...ROW, message: 'new type two' });
  const third = await alerter.maybeAlertForNewError({ ...ROW, message: 'new type three' });

  assert.equal(first.alerted, true);
  assert.equal(second.alerted, true);
  assert.equal(third.alerted, false);
  assert.equal(third.reason, 'burst_cap');
  assert.equal(notifier.calls.length, 2);
  assert.ok(BURST_MAX >= 3, 'the production cap leaves room for a real burst');
});

test('a burst of DISTINCT groups arriving together respects the cap', async () => {
  // Regression: the slot used to be reserved after an `await`, so concurrent
  // new groups each passed a cap check none of them should have passed
  // together — the real push e2e burst produced 9 alerts under a 6 cap.
  const { alerter, notifier } = build({ alerter: { maxAlerts: 2 } });

  await Promise.all([
    alerter.maybeAlertForNewError({ ...ROW, message: 'concurrent one' }),
    alerter.maybeAlertForNewError({ ...ROW, message: 'concurrent two' }),
    alerter.maybeAlertForNewError({ ...ROW, message: 'concurrent three' }),
    alerter.maybeAlertForNewError({ ...ROW, message: 'concurrent four' }),
    alerter.maybeAlertForNewError({ ...ROW, message: 'concurrent five' }),
  ]);

  assert.equal(notifier.calls.length, 2, 'only the reserved slots may ring');
});

test('the burst cap forgets alerts older than its window', async () => {
  let clock = 1_000_000;
  const { alerter, notifier } = build({
    alerter: { maxAlerts: 1, burstWindowMs: 10_000, now: () => clock },
  });

  await alerter.maybeAlertForNewError({ ...ROW, message: 'first' });
  clock += 10_001;
  const later = await alerter.maybeAlertForNewError({ ...ROW, message: 'later, same cap slot freed' });

  assert.equal(later.alerted, true);
  assert.equal(notifier.calls.length, 2);
});

test('a long message is shortened for the notification body', async () => {
  const { alerter, notifier } = build();
  const long = 'x'.repeat(400);

  await alerter.maybeAlertForNewError({ ...ROW, message: long });

  assert.equal(notifier.calls[0].params.message.length, 121); // 120 + ellipsis
  assert.ok(notifier.calls[0].params.message.endsWith('…'));
});

test('no owner account means no ring, not a crash', async () => {
  const { alerter, notifier } = build({ db: { owners: [] } });

  const result = await alerter.maybeAlertForNewError(ROW);

  assert.equal(result.alerted, false);
  assert.equal(result.reason, 'no_owner');
  assert.equal(notifier.calls.length, 0);
});

test('a database failure is reported, never thrown', async () => {
  const alerter = createErrorAlerter({
    query: async () => {
      throw new Error('db down');
    },
    notify: async () => true,
    windowMs: 60_000,
  });

  const result = await alerter.maybeAlertForNewError(ROW);

  assert.equal(result.alerted, false);
  assert.equal(result.reason, 'failed');
  assert.match(String(result.error), /db down/);
});
