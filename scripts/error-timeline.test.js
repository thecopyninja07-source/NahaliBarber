#!/usr/bin/env node
// scripts/error-timeline.test.js — the Errors page timeline must actually count.
//
//   npm test            (from the repository root)
//   node scripts/error-timeline.test.js
//
// The bug this pins down: the API groups errors by hour and sends each bucket as
// a full instant ("2026-10-09T22:00:00.000Z"), while the chart looked its
// columns up by `Date.toISOString().slice(0, 13)` ("2026-10-09T22"). The two
// strings can never be equal, so every column counted zero and the card rendered
// as an empty axis under its hour labels — the owner saw a broken chart with
// nothing in it, and nothing anywhere said so.
//
// The module is TypeScript, so the test loads the REAL source, transpiles it
// with the compiler that ships with the frontend, and runs it: the shipped
// bucketing is exercised here, not a re-implementation of it.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const SRC_PATH = path.join(__dirname, '..', 'frontend', 'src', 'lib', 'errorTimeline.ts');
const SOURCE = fs.readFileSync(SRC_PATH, 'utf8');
const TS = require(path.join(__dirname, '..', 'frontend', 'node_modules', 'typescript'));

const COMPILED = TS.transpileModule(SOURCE, {
  compilerOptions: {
    module: TS.ModuleKind.CommonJS,
    target: TS.ScriptTarget.ES2020,
  },
  fileName: 'errorTimeline.ts',
}).outputText;

const moduleObj = { exports: {} };
const sandbox = { module: moduleObj, exports: moduleObj.exports };
vm.createContext(sandbox);
vm.runInContext(COMPILED, sandbox, { filename: 'errorTimeline.ts' });

const { hourKey, bucketByHour } = moduleObj.exports;
const HOUR_MS = 3_600_000;

test('the hour the API sends and the column key are the same string', () => {
  // The exact shape the stats endpoint returns for a bucket.
  assert.equal(hourKey('2026-10-09T22:00:00.000Z'), '2026-10-09T22');
  assert.equal(hourKey(new Date('2026-10-09T22:00:00.000Z')), '2026-10-09T22');
  assert.equal(hourKey('not a date'), null);
  assert.equal(hourKey(''), null);
});

test('a real bucket inside the window is counted (the empty chart)', () => {
  const now = new Date('2026-10-10T00:42:53.000Z');
  const columns = bucketByHour(
    [{ hour: '2026-10-09T22:00:00.000Z', severity: 'error', count: 4 }],
    now
  );

  assert.equal(columns.length, 24, 'always a full day of columns');
  const hit = columns.find((c) => c.hour === '2026-10-09T22');
  assert.ok(hit, 'the bucket hour must exist as a column');
  assert.equal(hit.count, 4, 'and it must carry the count — this was 0 before');
  assert.equal(columns.filter((c) => c.count > 0).length, 1, 'it lands in exactly one column');

  // Window sanity: last column is the current hour, first is 23 hours earlier.
  assert.equal(columns[23].hour, hourKey(now));
  assert.equal(columns[0].hour, hourKey(new Date(now.getTime() - 23 * HOUR_MS)));
});

test('the hours of one day are consecutive, with no duplicates', () => {
  const columns = bucketByHour([], new Date('2026-10-10T00:42:53.000Z'));
  for (let i = 1; i < columns.length; i++) {
    const gap =
      new Date(`${columns[i].hour}:00:00Z`).getTime() -
      new Date(`${columns[i - 1].hour}:00:00Z`).getTime();
    assert.equal(gap, HOUR_MS, `column ${i} must be one hour after column ${i - 1}`);
  }
});

test('two buckets of the same hour add up in one column', () => {
  // The endpoint groups by hour AND severity, so one hour can arrive as several
  // rows — the chart aggregates them per hour.
  const columns = bucketByHour(
    [
      { hour: '2026-10-09T23:00:00.000Z', severity: 'error', count: 3 },
      { hour: '2026-10-09T23:00:00.000Z', severity: 'warning', count: 2 },
    ],
    new Date('2026-10-10T00:42:53.000Z')
  );
  assert.equal(columns.find((c) => c.hour === '2026-10-09T23').count, 5);
});

test('a bucket outside the window or an unreadable hour is dropped, never counted as now', () => {
  const columns = bucketByHour(
    [
      { hour: '2026-10-01T22:00:00.000Z', count: 9 }, // eight days old
      { hour: 'nonsense', count: 7 },
      { hour: '', count: 5 },
    ],
    new Date('2026-10-10T00:42:53.000Z')
  );
  assert.equal(
    columns.reduce((sum, c) => sum + c.count, 0),
    0,
    'nothing may land in the last 24 hours'
  );
});

test("a column's label is that same hour in the viewer's zone", () => {
  const now = new Date('2026-10-10T00:42:53.000Z');
  const columns = bucketByHour([], now);
  assert.equal(columns.at(-1).label, `${String(now.getHours()).padStart(2, '0')}:00`);
  // Local labels can repeat across a DST fall-back; the column keys must not.
  assert.equal(new Set(columns.map((c) => c.hour)).size, 24, 'no duplicate columns');
});
