#!/usr/bin/env node
// scripts/count-inventory.test.js — the count review page must show the real
// strings, and must show them at every rung of the ladder.
//
//   npm test
//   node --test scripts/count-inventory.test.js
//
// WHAT IS BEING PINNED
// /dev/locales exists for one reason: a counted string ("{n} مرة") can be wrong
// without looking wrong, so somebody has to be able to read every one of them,
// at every count, in one pass. That only works if the page's inventory is
// complete — a string the page forgets is a string nobody reviews — and if the
// cells are the app's own output rather than a second implementation that could
// agree with itself while the app is wrong.
//
// So this file drives lib/countInventory.ts itself, loading the REAL sources
// with the frontend's compiler: the inventory module, the ladder in
// lib/duration.ts it imports, and all three dictionaries. The one thing
// reproduced here is the provider's t() (createTranslate in lib/i18n.tsx),
// because that file imports React; the shape is identical — the locale's own
// string, English as the fallback, the key itself when neither has it, and
// `has` answering for this locale alone.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const FRONTEND = path.join(__dirname, '..', 'frontend');
const TS = require(path.join(FRONTEND, 'node_modules', 'typescript'));
const SRC = path.join(FRONTEND, 'src');

/**
 * A miniature module loader for the real TypeScript sources: transpile, run in
 * a fresh context, and resolve relative imports through the same loader, so a
 * module under test brings its real dependencies rather than a copy of them.
 * Bare imports (react, next) are deliberately not supported — the modules
 * exercised here have none.
 */
function makeLoader() {
  const cache = new Map();

  function resolve(spec, fromFile) {
    if (!spec.startsWith('.')) {
      throw new Error(`the test loader cannot resolve "${spec}" (from ${fromFile})`);
    }
    const base = path.resolve(path.dirname(fromFile), spec);
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error(`cannot resolve "${spec}" from ${fromFile}`);
  }

  function load(absPath) {
    const cached = cache.get(absPath);
    if (cached) return cached.exports;

    const compiled = TS.transpileModule(fs.readFileSync(absPath, 'utf8'), {
      compilerOptions: { module: TS.ModuleKind.CommonJS, target: TS.ScriptTarget.ES2020 },
      fileName: path.basename(absPath),
    }).outputText;

    const moduleObj = { exports: {} };
    cache.set(absPath, moduleObj);
    const sandbox = {
      module: moduleObj,
      exports: moduleObj.exports,
      require: (spec) => load(resolve(spec, absPath)),
    };
    vm.createContext(sandbox);
    vm.runInContext(compiled, sandbox, { filename: absPath });
    return moduleObj.exports;
  }

  /** Load a module by its path relative to frontend/src. */
  return (relPath) => load(path.join(SRC, relPath));
}

const load = makeLoader();

const {
  countedBases,
  countGaps,
  countInventory,
  countVariable,
  isCounted,
  placeholderAudit,
  TEXT_VARS,
  NOT_COUNTS,
  LADDER_VARS,
  PREVIEW_COUNTS,
} = load('lib/countInventory.ts');
const { counted, countForm } = load('lib/duration.ts');
const DICTS = {
  en: load('lib/i18n/translations/en.ts').default,
  fr: load('lib/i18n/translations/fr.ts').default,
  ar: load('lib/i18n/translations/ar.ts').default,
};
const LOCALES = ['en', 'fr', 'ar'];

/** The provider's t(), over a given set of dictionaries. See createTranslate(). */
function makeT(dicts, locale) {
  const translate = (key, vars) => {
    let str = dicts[locale][key] ?? dicts.en[key] ?? key;
    for (const [name, value] of Object.entries(vars || {})) {
      str = str.replaceAll(`{${name}}`, String(value));
    }
    return str;
  };
  translate.has = (key) => Object.prototype.hasOwnProperty.call(dicts[locale], key);
  return translate;
}
const tFor = (dicts) => Object.fromEntries(LOCALES.map((l) => [l, makeT(dicts, l)]));

const NOW = Date.parse('2026-10-15T12:00:00.000Z');
const build = (dicts = DICTS) => countInventory(dicts, tFor(dicts), PREVIEW_COUNTS, NOW);
/** The role the audit gives one placeholder name — for assertions about a rendered cell. */
function byNameRole(name) {
  return placeholderAudit(DICTS).find((slot) => slot.name === name)?.role;
}

const row = (inventory, base) => {
  const found = inventory.rows.find((r) => r.base === base);
  assert.ok(found, `the inventory has no row for ${base}`);
  return found;
};
const cell = (inventory, base, locale, count) => {
  const found = row(inventory, base).cells[locale].find((c) => c.count === count);
  assert.ok(found, `no cell for ${base} at ${count}`);
  return found;
};

// Note: values that cross the sandbox boundary are spread into host arrays
// before an assertion compares them — the loader runs each module in its own
// realm, and deepEqual compares prototypes as well as values.
test('the counts a reviewer reads down are every rung of the ladder, and then some', () => {
  assert.deepEqual([...PREVIEW_COUNTS], [0, 1, 2, 3, 7, 11, 100]);
  // Each rung the ladder can ask for is represented, and the two counts that
  // expose the most are there: 2 (the dual, which carries no numeral) and 11
  // (where Arabic goes back to the singular). The rungs come from the ladder
  // itself, so this pins the coverage rather than restating the arithmetic.
  assert.deepEqual(
    [...PREVIEW_COUNTS.map(countForm)],
    ['zero', 'one', 'two', 'few', 'few', 'many', 'other']
  );
});

test('every string the app counts with is in the inventory, and nothing else is', () => {
  const bases = new Set(countedBases(DICTS));
  const forms = ['zero', 'one', 'two', 'few', 'many', 'other'];

  // No false negatives: a dictionary string that interpolates its number is in
  // the table, or the reviewer never sees it.
  for (const locale of LOCALES) {
    for (const [key, pattern] of Object.entries(DICTS[locale])) {
      if (forms.includes(key.split('.').pop())) continue;
      if (isCounted(pattern)) {
        assert.ok(bases.has(key), `${locale}: "${key}" carries a count but is not in the inventory`);
      }
    }
  }

  // No false positives: a length with no number of its own is not a counted
  // noun (hourMin interpolates {h} and {m}, which are parts of a clock face,
  // not a count), and a form is an ANSWER rather than a string to count.
  assert.equal(bases.has('units.hourMin'), false);
  assert.equal(bases.has('units.moment'), false);
  assert.equal(bases.has('owner.errors.activeWindowNote'), false);
  assert.equal(bases.has('owner.errors.cleared.two'), false);
  assert.equal(countVariable('{count} موعد'), 'count');
  assert.equal(countVariable('باقي {n} د'), 'n');
  assert.equal(countVariable('باقي {h} س و {m} د'), null);

  // The sweep list itself: the strings the last pass left as a fixed form. If
  // one of them ever grows a ladder it stays in the table — the assertion is
  // that the page SHOWS them, which is the point of the page.
  for (const leftover of [
    'barber.calendar.appointmentsCount',
    'barber.countToday',
    'barber.timeline.waiting',
    'client.reviewStars',
    'client.profile.visitsCompleted',
    'client.profile.noShows',
    'owner.settings.rewardsCount',
    'client.waitingList.entriesCount',
  ]) {
    assert.ok(bases.has(leftover), `${leftover} is missing from the review table`);
  }

  // The strings the ladder was built for are there too.
  for (const reviewed of [
    'units.day',
    'owner.errors.hourCount',
    'owner.errors.lastSeenAgo',
    'owner.errors.cleared',
  ]) {
    assert.ok(bases.has(reviewed), `${reviewed} is missing from the review table`);
  }

  // Every counted string the table lists is a string all three dictionaries
  // carry — otherwise a column would silently be printing English.
  const missing = [];
  for (const base of bases) {
    for (const locale of LOCALES) {
      if (!DICTS[locale][base]) missing.push(`${locale}: ${base}`);
    }
  }
  assert.deepEqual(missing, [], 'counted strings missing from a dictionary');
});

test('an Arabic cell reads the form its own number asks for', () => {
  const inventory = build();

  // The dual: no numeral in front of the word, which is exactly why the whole
  // sentence is the dictionary key rather than a noun fragment.
  const two = cell(inventory, 'owner.errors.lastSeenAgo', 'ar', 2);
  assert.equal(two.source, 'form');
  assert.equal(two.key, 'owner.errors.lastSeenAgo.two');
  assert.equal(two.label, '.two');
  assert.equal(two.text, 'آخر ظهور منذ 5 د · مرتين');

  // 3–10 asks for the plural; 11 is back to the singular, from the base key.
  const seven = cell(inventory, 'owner.errors.lastSeenAgo', 'ar', 7);
  assert.equal(seven.label, '.few');
  assert.equal(seven.text, 'آخر ظهور منذ 5 د · 7 مرات');

  const eleven = cell(inventory, 'owner.errors.lastSeenAgo', 'ar', 11);
  assert.equal(eleven.source, 'base');
  assert.equal(eleven.text, 'آخر ظهور منذ 5 د · 11 مرة');

  // 0 asks for a rung Arabic never fills, and the page says so instead of
  // letting the fall-through pass for a decision.
  const zero = cell(inventory, 'owner.errors.lastSeenAgo', 'ar', 0);
  assert.equal(zero.source, 'base');
  assert.equal(zero.label, 'no .zero');
});

test('a cell that answered from the ladder is marked as one, and one that fell through is not', () => {
  const inventory = build();

  // Same string, same counts, English: `.one` exists and answers 1, and every
  // other count falls through to the plural base — which is correct English,
  // and the page says which of the two happened.
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'en', 1).label, '.one');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'en', 1).text, '1 error');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'en', 7).label, 'no .few');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'en', 7).text, '7 errors');

  // The Arabic renders the shipped tests already pin, so the two agree.
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'ar', 1).text, 'خطأ واحد');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'ar', 2).text, 'خطأان');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'ar', 3).text, '3 أخطاء');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'ar', 11).text, '11 خطأً');
  assert.equal(cell(inventory, 'owner.errors.hourCount', 'ar', 100).text, '100 خطأ');

  // A string with no forms at all: one text for every count, said plainly —
  // here a number followed by a time word, which no Arabic word inflects.
  const today = row(inventory, 'barber.countToday');
  assert.equal(today.forms.ar.length, 0, 'nothing in the cache fills a rung here');
  assert.equal(cell(inventory, 'barber.countToday', 'ar', 2).label, 'only string');
  assert.equal(cell(inventory, 'barber.countToday', 'ar', 2).source, 'base');
  assert.equal(cell(inventory, 'barber.countToday', 'ar', 2).text, '2 اليوم');

  // The counts that WERE this shape, one namespace over, no longer are: the
  // page showed "2 موعد" where Arabic wants "موعدان", and now shows the dual.
  const appointments = row(inventory, 'barber.calendar.appointmentsCount');
  assert.equal(appointments.forms.ar.length, 3, 'the noun fills three rungs now');
  assert.equal(cell(inventory, 'barber.calendar.appointmentsCount', 'ar', 2).label, '.two');
  assert.equal(cell(inventory, 'barber.calendar.appointmentsCount', 'ar', 2).text, 'موعدان');
  assert.equal(cell(inventory, 'barber.calendar.appointmentsCount', 'ar', 3).text, '3 مواعيد');
  assert.equal(cell(inventory, 'barber.calendar.appointmentsCount', 'ar', 11).text, '11 موعد');
  assert.equal(cell(inventory, 'client.reviewStars', 'ar', 2).text, 'نجمتان');
  assert.equal(cell(inventory, 'client.reviewStars', 'ar', 3).text, '3 نجوم');
  assert.equal(cell(inventory, 'client.reviewStars', 'ar', 11).text, '11 نجمة');
  assert.equal(cell(inventory, 'owner.settings.rewardsCount', 'ar', 2).text, 'مكافأتان');
  assert.equal(cell(inventory, 'client.profile.visitsCompleted', 'ar', 2).text, 'زيارتان مكتملتان');
  assert.equal(cell(inventory, 'client.waitingList.entriesCount', 'ar', 7).text, '7 نشطات');
  assert.equal(cell(inventory, 'client.profile.noShows', 'ar', 1).text, 'غياب واحد');
});

test('a string a language does not carry is reported, never passed off as its own', () => {
  // A count-bearing key only Arabic has: the other two columns have no form and
  // no base, so they must say so rather than print another language's word.
  const dicts = {
    en: { ...DICTS.en },
    fr: { ...DICTS.fr },
    ar: { ...DICTS.ar, 'probe.onlyArabic': '{n} تجربة' },
  };
  const inventory = build(dicts);
  assert.ok(countedBases(dicts).includes('probe.onlyArabic'), 'the union keeps a lone locale’s string');

  assert.equal(cell(inventory, 'probe.onlyArabic', 'ar', 2).source, 'base');
  const en = cell(inventory, 'probe.onlyArabic', 'en', 2);
  assert.equal(en.source, 'missing');
  assert.equal(en.label, 'shows raw key');
  assert.equal(en.text, 'probe.onlyArabic');

  // The same key missing from Arabic alone: the cell falls back to English, and
  // says that instead of pretending Arabic answered.
  const withGap = { en: DICTS.en, fr: DICTS.fr, ar: { ...DICTS.ar } };
  delete withGap.ar['barber.countToday'];
  const gapped = build(withGap);
  const leaked = cell(gapped, 'barber.countToday', 'ar', 7);
  assert.equal(leaked.source, 'missing');
  assert.equal(leaked.label, 'shows English');
  assert.equal(leaked.text, cell(gapped, 'barber.countToday', 'en', 7).text);
  assert.doesNotMatch(leaked.text, /[ء-ي]/, 'nothing Arabic left in a string Arabic does not carry');
});

test('the filter that lists a language’s formless strings matches what a reviewer would count', () => {
  const inventory = build();
  const gaps = countGaps(inventory, 'ar').map((r) => r.base);

  // Everything that has been given rungs is out of the list — the four the
  // ladder was built for, and the portal counts that followed them.
  for (const reviewed of [
    'units.day',
    'owner.errors.hourCount',
    'owner.errors.lastSeenAgo',
    'owner.errors.cleared',
    'barber.calendar.appointmentsCount',
    'client.reviewStars',
    'owner.settings.rewardsCount',
    'client.profile.visitsCompleted',
    'client.profile.noShows',
    'client.waitingList.entriesCount',
    'barber.calendar.confirmedCount',
    'barber.calendar.completedCount',
  ]) {
    assert.equal(gaps.includes(reviewed), false, `${reviewed} defines forms and must not be listed as a gap`);
  }
  // What is left is formless because nothing about it changes with the number:
  // an abbreviation (د, س) or a number followed by a preposition or a time word.
  for (const stillFine of ['units.min', 'barber.timeline.waiting', 'barber.countToday', 'barber.calendar.awaitingCheckIn']) {
    assert.ok(gaps.includes(stillFine), `${stillFine} is expected to stay formless`);
  }
  assert.ok(gaps.length < inventory.rows.length, 'some strings must define forms, or the filter is meaningless');

  // English and French are formless almost everywhere: that is normal, and the
  // filter has to be asked per language rather than assuming Arabic.
  assert.ok(countGaps(inventory, 'en').length > 0);
  assert.ok(countGaps(inventory, 'ar').length < countGaps(inventory, 'en').length);
});

test('every placeholder in the dictionaries is classified, and a new one cannot slip in unseen', () => {
  // The table covers the counted strings; this is what covers everything else,
  // so that "in the table" and "reviewed" are not quietly the same claim.
  assert.deepEqual([...LADDER_VARS], ['n', 'count']);

  const audit = placeholderAudit(DICTS);
  const byName = new Map(audit.map((slot) => [slot.name, slot]));

  // The ladder's own number, and the brand placeholder the provider replaces in
  // every t() call (which is therefore not a slot any page fills).
  assert.equal(byName.get('n').role, 'counted');
  assert.equal(byName.get('count').role, 'counted');
  assert.equal(byName.has('BRAND'), false);

  // The numbers that were put through the ladder in this pass are counted now,
  // not "other" — and they really are counted: the table has a row for each.
  const bases = new Set(countedBases(DICTS));
  for (const key of [
    'client.profile.pointsNeeded',
    'client.profile.needMore',
    'client.profile.redeemConfirm',
    'client.profile.redeemedSpent',
    'client.profile.redeemedRemaining',
    'client.waitingList.secondsLeft',
    'client.waitingList.offerBody',
    'api.tryIn',
  ]) {
    assert.ok(bases.has(key), `${key} was laddered and must appear in the review table`);
    for (const locale of LOCALES) {
      assert.doesNotMatch(
        DICTS[locale][key],
        /\{(points|s|spent|remaining)\}/,
        `${locale}: ${key} still interpolates a number under its own name`
      );
    }
  }

  // Nothing is left unclassified. A new placeholder — the next {points} — fails
  // HERE, which is the point: the failure names it and says what to do.
  assert.deepEqual(
    [...audit.filter((slot) => slot.role === 'unknown').map((slot) => slot.name)],
    [],
    'unclassified placeholder(s) — add each to NOT_COUNTS or TEXT_VARS in lib/countInventory.ts'
  );

  // The number slots that need no ladder are listed WITH their reason, and the
  // reasons survive: a position is an ordinal, a run count is a bare number
  // after a label.
  for (const name of ['position', 'runs', 'failures', 'value', 'month', 'day', 'hours']) {
    assert.equal(byName.get(name).role, 'checked', `{${name}} must be a checked number slot`);
    assert.ok(byName.get(name).why, `{${name}} must carry the reason it needs no ladder`);
  }
  assert.match(byName.get('position').why, /ordinal/);
  assert.match(byName.get('runs').why, /bare/);

  // Text is text: names, services, statuses — never a number.
  for (const name of ['name', 'service', 'status', 'price']) {
    assert.equal(byName.get(name).role, 'text', `{${name}} must be classified as text`);
  }

  // No dead entries: every name the reason tables mention is still somewhere in
  // the dictionaries, so the list cannot rot into a museum of old placeholders.
  for (const group of NOT_COUNTS) {
    for (const name of group.names) {
      assert.ok(byName.has(name), `NOT_COUNTS mentions {${name}}, which no dictionary carries`);
    }
  }
  const textCounts = audit.filter((slot) => slot.role === 'text').length;
  assert.equal(textCounts, TEXT_VARS.length, 'TEXT_VARS has entries no dictionary carries');

  // Ordered by how many strings carry them, so the slots a reader is most likely
  // to meet come first.
  const counts = [...audit.map((slot) => slot.strings)];
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a), 'the audit is not in descending order');
  assert.ok(audit[0].strings > audit[audit.length - 1].strings);

  // Every classified name really is in the dictionaries.
  for (const { name } of audit) {
    const carried = LOCALES.some((l) =>
      Object.values(DICTS[l]).some((pattern) => pattern.includes(`{${name}}`))
    );
    assert.ok(carried, `{${name}} is reported but no dictionary carries it`);
  }
});

test('a laddered count is the one the page prints, in every language', () => {
  const inventory = build();

  // Arabic: the dual and the plural the slot was missing.
  assert.equal(cell(inventory, 'client.profile.pointsNeeded', 'ar', 2).text, 'تحتاج نقطتين');
  assert.equal(cell(inventory, 'client.profile.pointsNeeded', 'ar', 7).text, 'تحتاج 7 نقاط');
  assert.equal(cell(inventory, 'client.profile.pointsNeeded', 'ar', 2).label, '.two');
  assert.equal(cell(inventory, 'client.waitingList.secondsLeft', 'ar', 2).text, 'متبقي ثانيتان');
  assert.equal(cell(inventory, 'api.tryIn', 'ar', 7).text, 'أعد المحاولة خلال 7 ثوانٍ');
  assert.equal(cell(inventory, 'client.waitingList.offerBody', 'ar', 7).label, '.few');
  assert.match(cell(inventory, 'client.waitingList.offerBody', 'ar', 7).text, /7 دقائق/);
  assert.equal(cell(inventory, 'client.profile.redeemedRemaining', 'ar', 2).text, 'نقطتان متبقيتان');

  // English and French had the same defect in the language nobody was looking
  // at: "1 points needed", "1 minute pour répondre."
  assert.equal(cell(inventory, 'client.profile.pointsNeeded', 'en', 1).text, '1 point needed');
  assert.equal(cell(inventory, 'client.profile.pointsNeeded', 'fr', 1).text, '1 point nécessaire');
  assert.ok(
    cell(inventory, 'client.waitingList.offerBody', 'en', 1).text.endsWith('You have 1 minute to reply.')
  );
  assert.ok(
    cell(inventory, 'client.waitingList.offerBody', 'fr', 1).text.endsWith('Vous avez 1 minute pour répondre.')
  );

  // The offer sentence is not one number: the age slot is rendered by the real
  // formatter ("5 د") on top of the count, and the placeholders the page has no
  // sample for stay visible as their own names — but the COUNTED one is never
  // among them, or the table would be showing "{n} دقائق" instead of a count.
  const offer = cell(inventory, 'client.waitingList.offerBody', 'ar', 7).text;
  assert.match(offer, /5 د/, 'the interpolated age is rendered, not left as {time}');
  const unfilled = [...offer.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  for (const name of unfilled) {
    assert.equal(LADDER_VARS.includes(name), false, `the count itself was left unfilled: ${offer}`);
    assert.notEqual(byNameRole(name), 'unknown', `{${name}} is a placeholder nobody classified`);
  }
  assert.deepEqual(unfilled.sort(), ['date', 'service'], 'these are the page’s unsampled slots');

  // And the table no longer calls them gaps: points, seconds and minutes now
  // answer their number, so the sweep list is shorter than it was.
  const gaps = countGaps(inventory, 'ar').map((r) => r.base);
  for (const key of ['api.tryIn', 'client.waitingList.secondsLeft', 'client.waitingList.offerBody', 'client.profile.pointsNeeded']) {
    assert.equal(gaps.includes(key), false, `${key} defines forms now`);
  }
});

test('the cell text is the string the app itself renders', () => {
  // The inventory must call the shipped counted(), not a lookalike: with the
  // same t, the same base and the same count, the two cannot disagree.
  const inventory = build();
  const vars = { time: '5 د' };
  for (const n of PREVIEW_COUNTS) {
    assert.equal(
      cell(inventory, 'owner.errors.cleared', 'ar', n).text,
      counted(tFor(DICTS).ar, 'owner.errors.cleared', n),
      `the cell and the app disagree at ${n}`
    );
    assert.equal(
      cell(inventory, 'owner.errors.lastSeenAgo', 'ar', n).text,
      counted(tFor(DICTS).ar, 'owner.errors.lastSeenAgo', n, vars),
      `the cell and the app disagree at ${n} (with an interpolated age)`
    );
  }
});
