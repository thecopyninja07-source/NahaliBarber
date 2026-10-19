#!/usr/bin/env node
// scripts/duration-units.test.js — a length of time must read in the reader's
// language, never as an English unit glued to a number.
//
//   npm test
//   node --test scripts/duration-units.test.js
//
// The bug this pins down: the owner's error monitor built every age and every
// window out of English by hand — `just now`, `${mins}m`, `${hrs}h`, `${days}d`
// — and dropped the result into an already-translated sentence. A French owner
// therefore read "Vu pour la dernière fois il y a 5m · 3 occurrences" and an
// Arabic one "آخر ظهور منذ 2h · 3 مرة": the sentence was in their language and
// the middle of it was not. English itself was broken too — the age slot said
// "just now" inside a template that already ended in "ago".
//
// Everything that renders a length now goes through lib/duration, which reads
// its unit out of the dictionary. The modules are TypeScript, so this loads the
// REAL sources — the formatter and all three dictionaries — transpiles them with
// the compiler that ships with the frontend and runs them: the shipped code is
// exercised here, not a re-implementation of it. Only the i18n provider's t() is
// reproduced, because it is a three-line lookup and this keeps React out of it.
//
// Getting the unit out of the dictionary was only half of it. Arabic changes the
// WORD with the count, so "7 يوم" was still wrong the moment it was Arabic: 1 →
// يوم, 2 → يومين, 3–10 → أيام, 11+ → يوم. Days are the one unit here written out
// (minutes and hours are the abbreviations د and س, which do not inflect), so
// the two tests that pin the ladder are the Arabic grammar of this module.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const FRONTEND = path.join(__dirname, '..', 'frontend');
const TS = require(path.join(FRONTEND, 'node_modules', 'typescript'));
const PAGE_PATH = path.join(FRONTEND, 'src', 'app', 'owner', 'errors', 'page.tsx');

/** Transpile one real source file and hand back its exports. */
function load(relPath) {
  const fileName = path.basename(relPath);
  const source = fs.readFileSync(path.join(FRONTEND, 'src', relPath), 'utf8');
  const compiled = TS.transpileModule(source, {
    compilerOptions: { module: TS.ModuleKind.CommonJS, target: TS.ScriptTarget.ES2020 },
    fileName,
  }).outputText;
  const moduleObj = { exports: {} };
  const sandbox = { module: moduleObj, exports: moduleObj.exports };
  vm.createContext(sandbox);
  vm.runInContext(compiled, sandbox, { filename: fileName });
  return moduleObj.exports;
}

const { counted, formatDays, formatTimeAgo, formatWindow } = load('lib/duration.ts');
const DICTS = {
  en: load('lib/i18n/translations/en.ts').default,
  fr: load('lib/i18n/translations/fr.ts').default,
  ar: load('lib/i18n/translations/ar.ts').default,
};
const LOCALES = ['en', 'fr', 'ar'];

// The provider's t(), reduced to what these strings need: the locale's own
// value, English as the fallback, the key itself when nothing has it, and
// {var} substitution. See frontend/src/lib/i18n.tsx.
function makeT(locale) {
  const translate = (key, vars) => {
    let str = DICTS[locale][key] ?? DICTS.en[key] ?? key;
    for (const [name, value] of Object.entries(vars || {})) {
      str = str.replaceAll(`{${name}}`, String(value));
    }
    return str;
  };
  // The provider hangs the same question off t() — the duration formatters get
  // nothing but t, and they must be able to tell "this language defines that
  // form" from "t() fell back to English and is about to print an English word
  // in the middle of an Arabic sentence".
  translate.has = (key) => Object.prototype.hasOwnProperty.call(DICTS[locale], key);
  return translate;
}
const t = { en: makeT('en'), fr: makeT('fr'), ar: makeT('ar') };

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date('2026-10-15T12:00:00.000Z').getTime();
/** An instant `ms` before NOW, in the shape the API sends. */
const ago = (ms) => new Date(NOW - ms).toISOString();

/** No digit welded straight onto a bare English unit: "5m", "2h", "24h". */
const GLUED_UNIT = /[0-9][a-z]?[mhd]\b/;

test('an age reads in the reader’s own language, at every step of the ladder', () => {
  const cases = [
    [30_000, 'a moment', 'un instant', 'لحظة'],
    [5 * MIN, '5 min', '5 min', '5 د'],
    [2 * HOUR, '2 h', '2 h', '2 س'],
    [2 * 24 * HOUR, '2 d', '2 j', 'يومين'],
    [3 * 24 * HOUR, '3 d', '3 j', '3 أيام'],
    [30 * 24 * HOUR, '30 d', '30 j', '30 يوم'],
  ];
  for (const [ms, ...expected] of cases) {
    LOCALES.forEach((locale, i) => {
      assert.equal(
        formatTimeAgo(t[locale], ago(ms), NOW),
        expected[i],
        `${locale} age at ${ms}ms`
      );
    });
  }
});

test('the sub-minute age is a length of time, never the word “just now”', () => {
  for (const locale of LOCALES) {
    assert.doesNotMatch(formatTimeAgo(t[locale], ago(15_000), NOW), /just now/i);
  }
  // The old value turned the English sentence into "First seen just now ago".
  const sentence = t.en('owner.errors.firstSeen', {
    time: formatTimeAgo(t.en, ago(10_000), NOW),
  });
  assert.equal(sentence, 'First seen a moment ago');
});

test('the sentence around an age carries no English unit in French or Arabic', () => {
  const fr = counted(t.fr, 'owner.errors.lastSeenAgo', 3, {
    time: formatTimeAgo(t.fr, ago(5 * MIN), NOW),
  });
  assert.match(fr, /5 min/, 'the age is the French one');
  assert.doesNotMatch(fr, GLUED_UNIT, `French sentence still welds a unit on: ${fr}`);

  const ar = counted(t.ar, 'owner.errors.lastSeenAgo', 3, {
    time: formatTimeAgo(t.ar, ago(2 * HOUR), NOW),
  });
  assert.match(ar, /2 س/, 'the age is the Arabic one');
  // Nothing Latin left anywhere in it — not the unit, not the number.
  assert.doesNotMatch(ar, /[A-Za-z]/, `Arabic sentence still carries Latin text: ${ar}`);
});

// ── Counted nouns that are not durations ────────────────────────────────────
// The same ladder governs the three other counts on the error monitor, and they
// were each a single fixed form: "{count} مرة" reads as Arabic at 11 and above
// and as a mistake at 2 and at 5. Arabic spells them 0/1/2/3–10/11+ apart, and
// the whole string is counted, not just the noun — the dual carries no numeral
// in front of it, so it cannot be assembled from a fragment.
test('an occurrence count agrees with the number in Arabic', () => {
  const ar = (n) => counted(t.ar, 'owner.errors.lastSeenAgo', n, { time: '5 د' });
  assert.equal(ar(1), 'آخر ظهور منذ 5 د · مرة واحدة');
  assert.equal(ar(2), 'آخر ظهور منذ 5 د · مرتين');
  assert.equal(ar(5), 'آخر ظهور منذ 5 د · 5 مرات');
  assert.equal(ar(10), 'آخر ظهور منذ 5 د · 10 مرات');
  assert.equal(ar(11), 'آخر ظهور منذ 5 د · 11 مرة');
  assert.equal(ar(42), 'آخر ظهور منذ 5 د · 42 مرة');
  // The old shape, pinned so it cannot come back: a numeral welded to one noun.
  assert.doesNotMatch(ar(2), /2 مرة/, 'the dual carries no numeral');
  for (const n of [1, 2, 5, 11, 42]) {
    assert.doesNotMatch(ar(n), /[A-Za-z]/, `Arabic sentence carries Latin text at ${n}: ${ar(n)}`);
  }

  // English inflects too — "1 occurrences" was the same bug in the language
  // nobody was looking at.
  const en = (n) => counted(t.en, 'owner.errors.lastSeenAgo', n, { time: '5 min' });
  assert.equal(en(1), 'Last seen 5 min ago · 1 occurrence');
  assert.equal(en(2), 'Last seen 5 min ago · 2 occurrences');
  assert.equal(counted(t.fr, 'owner.errors.lastSeenAgo', 1, { time: '5 min' }),
    'Vu pour la dernière fois il y a 5 min · 1 occurrence');
});

test('an error count and a deleted-report count agree with their number too', () => {
  // The timeline tooltip: one bucket of the 24-hour chart.
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 1), 'خطأ واحد');
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 2), 'خطأان');
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 5), '5 أخطاء');
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 12), '12 خطأً');
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 99), '99 خطأً');
  // 100 and above go back to a singular genitive — the rung a busy hour reaches.
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 100), '100 خطأ');
  assert.equal(counted(t.ar, 'owner.errors.hourCount', 1000), '1000 خطأ');
  assert.equal(counted(t.en, 'owner.errors.hourCount', 1), '1 error');
  assert.equal(counted(t.en, 'owner.errors.hourCount', 5), '5 errors');
  assert.equal(counted(t.fr, 'owner.errors.hourCount', 1), '1 erreur');
  assert.equal(counted(t.fr, 'owner.errors.hourCount', 5), '5 erreurs');

  // The note that reports what a clear removed.
  assert.equal(counted(t.ar, 'owner.errors.cleared', 1), 'تم حذف تقرير واحد');
  assert.equal(counted(t.ar, 'owner.errors.cleared', 2), 'تم حذف تقريران');
  assert.equal(counted(t.ar, 'owner.errors.cleared', 7), 'تم حذف 7 تقارير');
  assert.equal(counted(t.ar, 'owner.errors.cleared', 30), 'تم حذف 30 تقريراً');
  assert.equal(counted(t.ar, 'owner.errors.cleared', 100), 'تم حذف 100 تقرير');
  // The occurrence count settles back on the same word as its base form: "100 مرة".
  assert.equal(counted(t.ar, 'owner.errors.lastSeenAgo', 100, { time: '5 د' }), 'آخر ظهور منذ 5 د · 100 مرة');
  assert.equal(counted(t.en, 'owner.errors.cleared', 1), '1 report deleted');
  assert.equal(counted(t.en, 'owner.errors.cleared', 4), '4 reports deleted');
  assert.equal(counted(t.fr, 'owner.errors.cleared', 1), '1 rapport supprimé');
  assert.equal(counted(t.fr, 'owner.errors.cleared', 4), '4 rapports supprimés');
});

test('a language with no form for a count falls back to its own string, never to English', () => {
  // French defines only the singular here; asking it for the 3–10 form must not
  // reach the English key of the same name.
  assert.equal(t.fr.has('owner.errors.cleared.few'), false);
  assert.equal(t.en.has('owner.errors.cleared.two'), false);
  assert.equal(t.ar.has('owner.errors.cleared.two'), true);
  // A form with no base would print the key itself — the guard below catches
  // that statically; this is the runtime shape of the same mistake.
  assert.equal(t.fr('owner.errors.cleared.two', { n: 2 }), 'owner.errors.cleared.two');
});

test('a window keeps the monitor’s own shape, in the reader’s language', () => {
  const cases = [
    [24 * HOUR, '24 h', '24 h', '24 س'], // the server default must not become "1 d"
    [6 * HOUR, '6 h', '6 h', '6 س'],
    [90 * MIN, '1 h 30 min', '1 h 30 min', '1 س 30 د'],
    [30 * MIN, '30 min', '30 min', '30 د'],
    [48 * HOUR, '2 d', '2 j', 'يومين'],
    [7 * 24 * HOUR, '7 d', '7 j', '7 أيام'],
    [30 * 24 * HOUR, '30 d', '30 j', '30 يوم'],
  ];
  for (const [ms, ...expected] of cases) {
    LOCALES.forEach((locale, i) => {
      assert.equal(formatWindow(t[locale], ms), expected[i], `${locale} window at ${ms}ms`);
    });
  }
});

test('an unreadable window falls back to 24 hours instead of emptying the note', () => {
  for (const bad of [undefined, null, 0, -1, NaN, 'nonsense']) {
    assert.equal(formatWindow(t.en, bad), '24 h');
  }
});

test('a missing or unreadable timestamp renders as nothing, not as “Invalid Date”', () => {
  for (const bad of [undefined, null, '', 'not a date']) {
    assert.equal(formatTimeAgo(t.en, bad, NOW), '');
  }
});

test('a day count agrees with the number in Arabic, and only in Arabic', () => {
  // 1 → singular · 2 → dual (no numeral in front of it, which is why the
  // dictionary holds the whole word) · 3–10 → plural · 11+ → singular again.
  const cases = [
    [1, '1 d', '1 j', '1 يوم'],
    [2, '2 d', '2 j', 'يومين'],
    [3, '3 d', '3 j', '3 أيام'],
    [7, '7 d', '7 j', '7 أيام'],
    [10, '10 d', '10 j', '10 أيام'],
    [11, '11 d', '11 j', '11 يوم'],
    [30, '30 d', '30 j', '30 يوم'],
    [90, '90 d', '90 j', '90 يوم'],
    [100, '100 d', '100 j', '100 يوم'],
    [200, '200 d', '200 j', '200 يوم'],
  ];
  for (const [days, ...expected] of cases) {
    LOCALES.forEach((locale, i) => {
      assert.equal(formatDays(t[locale], days), expected[i], `${locale} ${days} days`);
    });
  }

  // The range chips the owner console shows: 7 is the case that was wrong.
  assert.equal(formatDays(t.ar, 7), '7 أيام');
  assert.equal(formatDays(t.ar, 30), '30 يوم');
  assert.equal(formatDays(t.ar, 90), '90 يوم');
});

test('has() answers for the reader’s own language, never for the English fallback', () => {
  assert.equal(t.ar.has('units.day.few'), true, 'Arabic defines the plural of a day');
  assert.equal(t.ar.has('units.day.two'), true, 'Arabic defines the dual');
  assert.equal(t.fr.has('units.day.few'), false, 'French needs no plural form');
  assert.equal(t.en.has('units.day.few'), false, 'English has no plural form for a day');
  // The trap this avoids: asking blindly would print the English string (or the
  // raw key) inside the reader’s own sentence instead of falling back to the
  // plain unit — which is the whole bug this file exists for.
  assert.equal(t.fr('units.day.few', { n: 7 }), 'units.day.few');
});

test('every counted form a dictionary defines is one the ladder can pick', () => {
  const FORMS = ['zero', 'one', 'two', 'few', 'many', 'other'];
  // Every key the ladder is applied to — the units, plus the monitor's own
  // counted strings. A form under any other key would be unreachable: nothing
  // would ever ask for it, and a translator adding one there would see no
  // effect and get no complaint.
  // Every key the ladder is applied to. This list is the guard's whole point:
  // a form added under a key that is not here can never be selected, and a key
  // moved onto the ladder without being added here would let its stale forms
  // go unnoticed.
  const COUNTED = [
    'units.day',
    'owner.errors.lastSeenAgo',
    'owner.errors.hourCount',
    'owner.errors.cleared',
    // The number slots the review page listed as unreviewed, until they were
    // put through the same ladder: a count of points, of seconds, of minutes.
    'client.profile.pointsNeeded',
    'client.profile.needMore',
    'client.profile.redeemConfirm',
    'client.profile.redeemedSpent',
    'client.profile.redeemedRemaining',
    'client.waitingList.secondsLeft',
    'client.waitingList.offerBody',
    'api.tryIn',
    // The portal counts that printed one fixed noun for every number: a count of
    // appointments, stars, visits, no-shows, rewards, waiting entries.
    'barber.calendar.appointmentsCount',
    'barber.calendar.confirmedCount',
    'barber.calendar.completedCount',
    'client.reviewStars',
    'client.profile.visitsCompleted',
    'client.profile.noShows',
    'owner.settings.rewardsCount',
    'client.waitingList.entriesCount',
  ];
  for (const locale of LOCALES) {
    for (const key of Object.keys(DICTS[locale])) {
      const parts = key.split('.');
      const form = parts[parts.length - 1];
      if (parts.length < 2 || !FORMS.includes(form)) continue;
      const base = parts.slice(0, -1).join('.');
      assert.ok(
        COUNTED.includes(base),
        `${locale}: "${key}" can never be selected — nothing counts "${base}"`
      );
      assert.ok(
        DICTS[locale][base],
        `${locale}: "${key}" has no base key, so a count needing it would print the key itself`
      );
    }
  }
  // Arabic is the language the ladder is for; a missing rung would go unnoticed
  // in English, where every count reads the same.
  assert.ok(DICTS.ar['units.day.few'], 'Arabic must define the 3–10 form ("7 أيام")');
  assert.ok(DICTS.ar['units.day.two'], 'Arabic must define the dual ("يومين")');
  assert.ok(DICTS.ar['owner.errors.lastSeenAgo.two'], 'Arabic must define "مرتين"');
  assert.ok(DICTS.ar['owner.errors.lastSeenAgo.few'], 'Arabic must define "{n} مرات"');
  assert.ok(DICTS.ar['owner.errors.hourCount.two'], 'Arabic must define "خطأان"');
  assert.ok(DICTS.ar['owner.errors.cleared.two'], 'Arabic must define "تقريران"');
});

// ── Counted nouns under names of their own ──────────────────────────────────
// These strings were interpolated through t() with the number in a var of its
// own ({points}, {s}, {window}) — a number like any other, but one the ladder
// never saw, so Arabic inflected nothing. The review page (app/dev/locales)
// listed them as unreviewed; this pins the forms they were given.
test('a count of points, seconds or minutes settles on the word its number asks for', () => {
  // Points: نقطة (one) · نقطتين (two, no numeral) · نقاط (3–10) · نقطة (11+).
  const points = (n, key = 'client.profile.pointsNeeded') => counted(t.ar, key, n);
  assert.equal(points(1), 'تحتاج نقطة واحدة');
  assert.equal(points(2), 'تحتاج نقطتين');
  assert.equal(points(5), 'تحتاج 5 نقاط');
  assert.equal(points(11), 'تحتاج 11 نقطة');
  assert.equal(points(100), 'تحتاج 100 نقطة');
  // The same noun on the other three strings the loyalty card prints.
  assert.equal(points(2, 'client.profile.needMore'), 'تحتاج نقطتين إضافيتين');
  assert.equal(points(7, 'client.profile.needMore'), 'تحتاج 7 نقاط إضافية');
  assert.equal(
    counted(t.ar, 'client.profile.redeemConfirm', 2, { name: 'خصم 10%' }),
    'استبدال «خصم 10%» بنقطتين؟'
  );
  assert.equal(counted(t.ar, 'client.profile.redeemedSpent', 2), 'تم إنفاق نقطتين');
  assert.equal(counted(t.ar, 'client.profile.redeemedRemaining', 2), 'نقطتان متبقيتان');
  assert.equal(counted(t.ar, 'client.profile.redeemedRemaining', 30), '30 نقطة متبقية');
  // English inflects too, and had the same defect: "1 points needed".
  assert.equal(counted(t.en, 'client.profile.pointsNeeded', 1), '1 point needed');
  assert.equal(counted(t.en, 'client.profile.pointsNeeded', 5), '5 points needed');
  assert.equal(counted(t.en, 'client.profile.redeemedSpent', 1), '1 point spent');
  assert.equal(counted(t.en, 'client.profile.needMore', 1), 'Need 1 more');
  assert.equal(counted(t.fr, 'client.profile.pointsNeeded', 1), '1 point nécessaire');
  assert.equal(counted(t.fr, 'client.profile.needMore', 1), '1 point supplémentaire nécessaire');
  assert.equal(counted(t.fr, 'client.profile.redeemedRemaining', 1), '1 restant');

  // Seconds: ثانية (one) · ثانيتان (two) · ثوانٍ (3–10) · ثانية (11+).
  assert.equal(counted(t.ar, 'api.tryIn', 1), 'أعد المحاولة خلال ثانية واحدة');
  assert.equal(counted(t.ar, 'api.tryIn', 2), 'أعد المحاولة خلال ثانيتين');
  assert.equal(counted(t.ar, 'api.tryIn', 5), 'أعد المحاولة خلال 5 ثوانٍ');
  assert.equal(counted(t.ar, 'api.tryIn', 30), 'أعد المحاولة خلال 30 ثانية');
  assert.equal(counted(t.ar, 'client.waitingList.secondsLeft', 1), 'متبقي ثانية واحدة');
  assert.equal(counted(t.ar, 'client.waitingList.secondsLeft', 2), 'متبقي ثانيتان');
  assert.equal(counted(t.ar, 'client.waitingList.secondsLeft', 7), 'متبقي 7 ثوانٍ');
  // The countdown's unit is an abbreviation in en/fr, so one string does for all.
  assert.equal(counted(t.en, 'client.waitingList.secondsLeft', 1), '1s left');
  assert.equal(counted(t.fr, 'api.tryIn', 1), 'Réessayer dans 1 s');

  // Minutes: دقيقة · دقيقتان · دقائق · دقيقة.
  const offer = (n) =>
    counted(t.ar, 'client.waitingList.offerBody', n, {
      time: '14:30',
      date: '15 أكتوبر',
      service: 'قصة شعر',
    });
  assert.match(offer(5), /لديك 5 دقائق للرد\.$/);
  assert.match(offer(1), /لديك دقيقة واحدة للرد\.$/);
  assert.match(offer(2), /لديك دقيقتان للرد\.$/);
  assert.match(offer(30), /لديك 30 دقيقة للرد\.$/);
  assert.ok(
    counted(t.en, 'client.waitingList.offerBody', 1, { time: '14:30', date: 'Oct 15', service: 'Haircut' }).endsWith(
      'You have 1 minute to reply.'
    )
  );
  assert.ok(
    counted(t.fr, 'client.waitingList.offerBody', 5, { time: '14:30', date: '15 oct', service: 'Coupe' }).includes(
      '5 minutes pour répondre.'
    )
  );

  // Nothing Latin is left inside an Arabic sentence at any rung.
  for (const n of [1, 2, 5, 11, 100]) {
    assert.doesNotMatch(counted(t.ar, 'api.tryIn', n), /[A-Za-z]/, `api.tryIn carries Latin at ${n}`);
    assert.doesNotMatch(points(n), /[A-Za-z]/, `pointsNeeded carries Latin at ${n}`);
  }
});

test('the portal counts that were one fixed noun now follow their number', () => {
  // These are the strings the review page listed as Arabic gaps — the number
  // was there and the word never moved. Each is now a counted noun with its
  // rungs, and the rung that matters most is the plural (3–10) and the numeral
  // ITSELF disappearing at 2, where Arabic uses the dual.
  const ar = (key, n) => counted(t.ar, key, n);

  assert.equal(ar('barber.calendar.appointmentsCount', 1), 'موعد واحد');
  assert.equal(ar('barber.calendar.appointmentsCount', 2), 'موعدان');
  assert.equal(ar('barber.calendar.appointmentsCount', 3), '3 مواعيد');
  assert.equal(ar('barber.calendar.appointmentsCount', 11), '11 موعد');

  assert.equal(ar('client.reviewStars', 1), 'نجمة واحدة');
  assert.equal(ar('client.reviewStars', 2), 'نجمتان');
  assert.equal(ar('client.reviewStars', 5), '5 نجوم');
  assert.equal(ar('client.reviewStars', 11), '11 نجمة');

  assert.equal(ar('client.profile.visitsCompleted', 1), 'زيارة واحدة مكتملة');
  assert.equal(ar('client.profile.visitsCompleted', 2), 'زيارتان مكتملتان');
  assert.equal(ar('client.profile.visitsCompleted', 4), '4 زيارات مكتملة');
  assert.equal(ar('client.profile.visitsCompleted', 30), '30 زيارة مكتملة');

  assert.equal(ar('client.profile.noShows', 2), 'غيابان');
  assert.equal(ar('client.profile.noShows', 3), '3 غيابات');

  assert.equal(ar('owner.settings.rewardsCount', 1), 'مكافأة واحدة');
  assert.equal(ar('owner.settings.rewardsCount', 2), 'مكافأتان');
  assert.equal(ar('owner.settings.rewardsCount', 4), '4 مكافآت');
  assert.equal(ar('owner.settings.rewardsCount', 12), '12 مكافأة');

  assert.equal(ar('client.waitingList.entriesCount', 1), 'نشطة واحدة');
  assert.equal(ar('client.waitingList.entriesCount', 2), 'نشطتان');
  assert.equal(ar('client.waitingList.entriesCount', 5), '5 نشطات');
  assert.equal(ar('client.waitingList.entriesCount', 11), '11 نشطة');

  // The calendar's own summary counts appointments, so the adjective after the
  // number moves with it: 2 مؤكدان، 3 مؤكدة.
  assert.equal(ar('barber.calendar.confirmedCount', 1), 'مؤكد واحد');
  assert.equal(ar('barber.calendar.confirmedCount', 2), 'مؤكدان');
  assert.equal(ar('barber.calendar.confirmedCount', 3), '3 مؤكدة');
  assert.equal(ar('barber.calendar.completedCount', 1), 'مكتمل واحد');
  assert.equal(ar('barber.calendar.completedCount', 2), 'مكتملان');
  assert.equal(ar('barber.calendar.completedCount', 4), '4 مكتملة');

  // The same fix in the languages nobody was looking at.
  assert.equal(counted(t.en, 'barber.calendar.appointmentsCount', 1), '1 appointment');
  assert.equal(counted(t.en, 'client.reviewStars', 1), '1 star');
  assert.equal(counted(t.en, 'client.profile.visitsCompleted', 1), '1 visit completed');
  assert.equal(counted(t.en, 'client.profile.noShows', 1), '1 no-show');
  assert.equal(counted(t.fr, 'client.profile.noShows', 1), '1 absence');
  assert.equal(counted(t.fr, 'barber.calendar.appointmentsCount', 1), '1 rendez-vous');
  assert.equal(counted(t.fr, 'barber.calendar.confirmedCount', 1), '1 confirmé');
  assert.equal(counted(t.fr, 'barber.calendar.completedCount', 1), '1 terminé');

  // Nothing Latin leaks into the Arabic at any rung.
  for (const key of [
    'barber.calendar.appointmentsCount',
    'client.reviewStars',
    'client.profile.visitsCompleted',
    'client.profile.noShows',
    'owner.settings.rewardsCount',
    'client.waitingList.entriesCount',
  ]) {
    for (const n of [1, 2, 3, 11, 100]) {
      assert.doesNotMatch(ar(key, n), /[A-Za-z]/, `${key} carries Latin at ${n}`);
    }
  }
});

test('a count that is only a number beside a word is left alone on purpose', () => {
  // Still formless, and correctly so: the number follows a preposition, a time
  // word or a label, so no Arabic word changes with it. Pinned so a later pass
  // does not "fix" a string that is already right — the review page lists them
  // as gaps, and this is the answer to that list.
  const stillNeedsNoForms = [
    'barber.calendar.awaitingCheckIn', // "N في انتظار التأكيد"
    'barber.calendar.waitingCount', // "N بانتظار"
    'barber.timeline.waiting', // "N في الانتظار"
    'barber.countToday', // "N اليوم"
    'units.min', // "N د" — an abbreviation, not a word
    'units.hour',
    'barber.timeline.min',
    'barber.timeline.hour',
    'client.proposal.withinMin',
    'client.proposal.withinHour',
  ];
  for (const key of stillNeedsNoForms) {
    for (const form of ['one', 'two', 'few', 'many', 'other']) {
      assert.equal(t.ar.has(`${key}.${form}`), false, `${key} must stay formless (${form})`);
    }
  }
  assert.equal(t.ar('barber.calendar.awaitingCheckIn', { count: 2 }), '2 في انتظار التأكيد');
  assert.equal(t.ar('barber.timeline.waiting', { count: 3 }), '3 في الانتظار');
});

test('a number that names a position or counts a run is left alone, and the page says so', () => {
  // The slots the sweep checked and did NOT ladder. Pinned here so that a later
  // pass does not "fix" a string that is already right: an ordinal (#3) and a
  // label with the number bare after it do not inflect in any of the three
  // languages, which is why they have no forms to give.
  for (const key of ['client.waitingList.position', 'client.waitingList.dashboardBanner']) {
    for (const locale of LOCALES) assert.equal(t[locale].has(`${key}.two`), false, `${locale} ${key}`);
  }
  assert.equal(t.en('client.waitingList.position', { position: 3 }), 'You are #3 in line');
  assert.equal(t.ar('client.waitingList.position', { position: 3 }), 'أنت رقم #3 في القائمة');

  for (const key of ['owner.errors.scheduler.runs']) {
    for (const locale of LOCALES) assert.equal(t[locale].has(`${key}.few`), false, `${locale} ${key}`);
  }
  assert.equal(
    t.ar('owner.errors.scheduler.runs', { runs: 3, failures: 0 }),
    'عمليات التشغيل منذ بدء الخادم: 3 · الإخفاقات: 0'
  );
});

test('the window note builds a sentence in every language', () => {
  const note = (locale) =>
    t[locale]('owner.errors.activeWindowNote', { window: formatWindow(t[locale], 24 * HOUR) });

  assert.match(note('en'), /last 24 h/);
  assert.match(note('fr'), /dernières 24 h/);
  assert.match(note('ar'), /آخر 24 س/);
  assert.doesNotMatch(note('ar'), /[A-Za-z]/, 'the Arabic note must carry no Latin text');
  assert.doesNotMatch(note('fr'), GLUED_UNIT);
});

test('every string the error monitor asks for exists in all three dictionaries', () => {
  // The silent failure of a translation sweep: a key that only exists in
  // English renders as the raw key ("owner.errors.severityError") in French and
  // Arabic, and nothing anywhere complains. The page's own keys are pulled out
  // of its source, including the ones a config object holds (`i18nKey: '…'`).
  const page = fs.readFileSync(PAGE_PATH, 'utf8');
  const keys = new Set();
  for (const m of page.matchAll(/\bt\(\s*'([^']+)'/g)) keys.add(m[1]);
  for (const m of page.matchAll(/i18nKey:\s*'([^']+)'/g)) keys.add(m[1]);

  assert.ok(keys.size > 20, `expected the page to ask for many keys, found ${keys.size}`);

  const missing = [];
  for (const key of keys) {
    for (const locale of LOCALES) {
      if (!DICTS[locale][key]) missing.push(`${locale}: ${key}`);
    }
  }
  assert.deepEqual(missing, [], 'keys missing from a dictionary');
});

test('every screen that prints a counted noun calls the ladder, not t()', () => {
  // A dictionary can define every form and still show the wrong word: the last
  // step of the ladder is the CALL SITE. These four screens printed their
  // number through t() with the count in a var of its own ({points}, {s}),
  // which no amount of dictionary work could fix — so the call itself is what
  // this pins.
  const CASES = [
    ['app/client/profile/page.tsx', 'client.profile.pointsNeeded'],
    ['app/client/profile/page.tsx', 'client.profile.needMore'],
    ['app/client/profile/page.tsx', 'client.profile.redeemConfirm'],
    ['app/client/profile/page.tsx', 'client.profile.redeemedSpent'],
    ['app/client/profile/page.tsx', 'client.profile.redeemedRemaining'],
    ['app/client/waiting-list/page.tsx', 'client.waitingList.secondsLeft'],
    ['app/client/waiting-list/page.tsx', 'client.waitingList.offerBody'],
    ['components/ApiStatusBar.tsx', 'api.tryIn'],
    ['components/WriteFeedback.tsx', 'api.tryIn'],
    ['app/barber/calendar/page.tsx', 'barber.calendar.appointmentsCount'],
    ['app/barber/calendar/page.tsx', 'barber.calendar.confirmedCount'],
    ['app/barber/calendar/page.tsx', 'barber.calendar.completedCount'],
    ['app/client/appointments/page.tsx', 'client.reviewStars'],
    ['app/client/profile/page.tsx', 'client.profile.visitsCompleted'],
    ['app/client/profile/page.tsx', 'client.profile.noShows'],
    ['app/client/waiting-list/page.tsx', 'client.waitingList.entriesCount'],
    ['app/owner/settings/page.tsx', 'owner.settings.rewardsCount'],
  ];

  // A positive control: this exact line is the shape the second assertion is
  // built to catch, so a mistyped regex cannot quietly make the whole test pass
  // on anything.
  assert.match(
    "t('api.tryIn', { s: secondsLeft })",
    new RegExp(`t\\(\\s*'api\\.tryIn',\\s*\\{[^}]*\\b(points|s|window|spent|remaining)\\s*:`),
    'the guard regex must fire on the shape it was written for'
  );

  for (const [file, key] of CASES) {
    const source = fs.readFileSync(path.join(FRONTEND, 'src', file), 'utf8');
    assert.match(
      source,
      new RegExp(`counted\\(t,\\s*'${key.replace(/\./g, '\\.')}'`),
      `${file} must render ${key} through counted()`
    );
    // …and the old shape is gone: the number passed to t() under its own name,
    // which is exactly how these strings kept a fixed Arabic form for so long.
    assert.doesNotMatch(
      source,
      new RegExp(`t\\(\\s*'${key.replace(/\./g, '\\.')}',\\s*\\{[^}]*\\b(points|s|window|spent|remaining)\\s*:`),
      `${file} still hands ${key} its number under its own name`
    );
  }
});

test('the error monitor builds no time unit by hand any more', () => {
  const page = fs.readFileSync(PAGE_PATH, 'utf8');
  // The compact-age template literals the page used to carry.
  assert.doesNotMatch(page, /`[^`]*\$\{[^}]+\}[mhd]`/, 'a unit is still welded to a number');
  assert.doesNotMatch(page, /return 'just now'/);
  // …and the JSX spelling of the same thing: the day-range chips read `{d}d`,
  // one line away from the ages, which is "7d" in French and Arabic too.
  assert.doesNotMatch(page, /\}[mhd](?![A-Za-z0-9-])/, 'a unit is still welded to a number in JSX');
  // The range chips go through formatDays(), so the day count agrees with its
  // number and no page decides a unit by hand.
  assert.match(page, /formatDays\(t, d\)/);
  // And the formatter it now calls is the one this file exercises.
  assert.match(page, /formatTimeAgo\(t, /);
  assert.match(page, /formatWindow\(t, /);
  assert.match(page, /formatDays\(t, /);
});
