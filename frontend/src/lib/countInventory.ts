// frontend/src/lib/countInventory.ts
//
// WHAT THIS IS FOR
// A counted string — one that interpolates its own number, "{n} مرة" — is the
// only kind of string a dictionary can get wrong without LOOKING wrong. The
// sentence is in the reader's own language, the number is right, and the word
// beside it is the form that language reserves for a different count: Arabic
// reads "7 يوم" (which wants "7 أيام") or "5 مرة" (which wants "5 مرات") and
// nothing on the screen announces the mistake. The ladder that fixes it lives
// in duration.ts; this module is what SHOWS it, string by string.
//
// The table it builds is every counted string in the three dictionaries,
// rendered at every rung of the ladder — 0, 1, 2, 3, 7, 11, 100 — through the
// real counted(), so a reviewer reads what a reader gets, and beside each cell
// the one fact the rendered text cannot show: which key answered it. That word
// is the point. A cell that fell through to the plain string because the
// language defines no form for that count reads as a perfectly ordinary
// sentence; "no .two" beside it is what makes the gap visible.
//
// Two callers: app/dev/locales draws it, scripts/count-inventory.test.js pins
// it. Neither re-implements the ladder — countForm(), countedKey() and
// counted() are imported, so a new rung changes both at once.

import {
  counted,
  countedKey,
  countForm,
  formatTimeAgo,
  type CountForm,
  type TFunc,
} from './duration';
import type { Locale } from './i18n/translations';

/** The three dictionaries, keyed by locale. */
export type Dicts = Record<Locale, Record<string, string>>;

/** The languages the review page prints side by side. */
export const REVIEW_LOCALES: Locale[] = ['en', 'fr', 'ar'];

/** The rungs of the ladder, under CLDR's names — a key's forms are its base plus one of these. */
export const COUNT_FORMS: CountForm[] = ['zero', 'one', 'two', 'few', 'many', 'other'];

/**
 * The two names the dictionaries give a number that goes through the ladder.
 * A string is counted when it interpolates one of them, and that is why the
 * table below can be complete: everything else a string interpolates is filled
 * by its own page. See placeholderAudit().
 */
export const LADDER_VARS = ['n', 'count'];

/** Replaced in every t() call by the provider, so it is not a placeholder a page fills. */
const BRAND_VAR = 'BRAND';

/**
 * The values that were checked and need no ladder: the number slots that are
 * not counted nouns, plus the times and dates the shared formatters already
 * write. Every one of them looked at, none of them inflecting in any of the
 * three languages. This list is what turns "the page lists 35 mystery
 * placeholders" into an answer: a reviewer can tell `{position}` (checked, an
 * ordinal) from a number that nobody has put through the ladder yet.
 *
 * It is deliberately a list of names with a reason rather than a rule, because
 * the rule does not exist: the dictionaries cannot tell `{points}` from
 * `{name}` — only the page that fills them knows what goes in. What keeps it
 * honest is the guard in scripts/count-inventory.test.js: every placeholder the
 * dictionaries use has to be classified here, as text, or as the ladder's own,
 * or the test names it. The rungs themselves are introspectable; a number slot
 * is a judgement, so the judgement is written down.
 */
export const NOT_COUNTS: { names: string[]; why: string }[] = [
  { names: ['position'], why: 'an ordinal — “رقم 3” / “#3” does not inflect' },
  {
    names: ['runs', 'failures'],
    why: 'a label with the number bare after it — عمليات التشغيل: 3',
  },
  { names: ['value'], why: 'a percentage' },
  { names: ['month'], why: 'a month name' },
  { names: ['day'], why: 'a weekday name' },
  {
    names: ['hours'],
    why: 'a formatted time range (09:00 – 17:00), not a count of hours',
  },
  {
    names: ['h', 'm', 'window', 'time', 'date', 'from', 'to', 'oldTime'],
    why: 'a time or a date — the shared formatters already write these in the reader’s language',
  },
];

/**
 * Placeholders that carry words, never numbers: a name, a service, a status, a
 * price string, an email address. Listed so that a NEW placeholder cannot slip
 * in unclassified — the test fails with its name when one does.
 */
export const TEXT_VARS = [
  'name',
  'service',
  'client',
  'status',
  'price',
  'barber',
  'tier',
  'role',
  'message',
  'specialties',
  'filter',
  'query',
  'field',
  'label',
  'shop',
  'email',
];

/**
 * What one placeholder is: the ladder's own number (`counted`), a value checked
 * and found to need no ladder (`checked`), words rather than a number (`text`),
 * or a name that arrived without being classified (`unknown`).
 */
export type SlotRole = 'counted' | 'checked' | 'text' | 'unknown';

export type SlotAudit = {
  name: string;
  /** how many dictionary strings carry it */
  strings: number;
  role: SlotRole;
  /** why a number slot needs no ladder — the note NOT_COUNTS carries */
  why?: string;
};

/**
 * The counts a reviewer reads down. Every distinct rung appears at least twice
 * — 2 is the dual (where Arabic drops the numeral), 3 and 7 are the 3–10 plural,
 * 11 and 100 are where the singular comes back and where a count starts being
 * written as a plain numeral — plus 0, whose form most dictionaries leave out
 * and which therefore reads from the base string.
 */
export const PREVIEW_COUNTS = [0, 1, 2, 3, 7, 11, 100];

/**
 * Which placeholder carries the number. Two conventions are in the
 * dictionaries: `{n}` in the units and the owner console, `{count}` in the
 * older portal strings — a string is counted when it interpolates either, which
 * is what makes it visible to this page at all.
 */
export function countVariable(pattern: string): 'n' | 'count' | null {
  if (pattern.includes('{count}')) return 'count';
  if (pattern.includes('{n}')) return 'n';
  return null;
}

/** Does this string interpolate its own number — is there a count to agree with? */
export function isCounted(pattern: string): boolean {
  return countVariable(pattern) !== null;
}

/**
 * Every counted string in the dictionaries, sorted — the union across the three
 * locales, so a string only one language carries still appears (and shows up as
 * English leaking into the other two rather than disappearing).
 *
 * Form keys are skipped: `owner.errors.cleared.two` is one ANSWER a count can
 * get, not a string with a count of its own, and listing it as a row would put
 * "تم حذف تقريران" in a table beside the sentence it belongs to.
 */
export function countedBases(dicts: Dicts): string[] {
  const bases = new Set<string>();
  for (const locale of REVIEW_LOCALES) {
    for (const [key, pattern] of Object.entries(dicts[locale] || {})) {
      const last = key.split('.').pop();
      if (last && COUNT_FORMS.includes(last as CountForm)) continue;
      if (isCounted(pattern)) bases.add(key);
    }
  }
  return [...bases].sort();
}

/**
 * Every placeholder the dictionaries interpolate, classified — the whole
 * vocabulary, most-used first.
 *
 * The review table covers the counted ones; this is what covers the rest, so
 * that "in the table" and "reviewed" do not quietly mean the same thing. Its
 * four roles are the complete answer a reader of the page needs: `counted` (in
 * the table), `checked` (needs no ladder — with the reason), `text` (words, not
 * a number), and `unknown` (a name that appeared without being classified,
 * which the test turns into a failure).
 */
export function placeholderAudit(dicts: Dicts): SlotAudit[] {
  const counts = new Map<string, number>();
  for (const locale of REVIEW_LOCALES) {
    for (const pattern of Object.values(dicts[locale] || {})) {
      const seen = new Set<string>();
      for (const m of pattern.matchAll(/\{(\w+)\}/g)) {
        const name = m[1];
        if (name === BRAND_VAR || seen.has(name)) continue;
        seen.add(name);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  }

  const reasonFor = (name: string) => NOT_COUNTS.find((g) => g.names.includes(name))?.why;
  const roleFor = (name: string): SlotRole => {
    if (LADDER_VARS.includes(name)) return 'counted';
    if (reasonFor(name)) return 'checked';
    if (TEXT_VARS.includes(name)) return 'text';
    return 'unknown';
  };

  return [...counts.entries()]
    .map(([name, strings]) => ({ name, strings, role: roleFor(name), why: reasonFor(name) }))
    .sort((a, b) => b.strings - a.strings || a.name.localeCompare(b.name));
}

/** Where a cell's text came from. */
export type CountSource =
  /** a form of the count's own rung — the case that is right */
  | 'form'
  /** the key's plain string, either because it is the only one or because this rung is missing */
  | 'base'
  /** neither the form nor the plain string exists in this language */
  | 'missing';

export type CountCell = {
  count: number;
  /** the rung this count lands on, whether or not the language fills it */
  rung: CountForm;
  /** the key that actually answered — `…cleared.two` or `…cleared` */
  key: string;
  /** what the reader would see */
  text: string;
  source: CountSource;
  /** one short fact about the answer: ".two", "no .zero", "only string", "shows English". */
  label: string;
};

export type CountRow = {
  /** the counted string's base key */
  base: string;
  /** the placeholder it interpolates, across the locales that carry it */
  variable: 'n' | 'count' | null;
  /** the rungs each language fills, in ladder order — empty means one string for every count */
  forms: Record<Locale, CountForm[]>;
  cells: Record<Locale, CountCell[]>;
};

export type Inventory = {
  rows: CountRow[];
  counts: number[];
  locales: Locale[];
};

/**
 * Sample values for the OTHER placeholders a counted string may carry, so the
 * page shows a whole sentence rather than one with `{time}` in it. `{time}` is
 * rendered by the real formatter from a fixed instant five minutes old, so the
 * Arabic column shows "5 د" and the French one "5 min" — the age slot is part
 * of what is being reviewed. Anything not listed here is left alone and prints
 * as `{name}`, which is an honest way of saying this page has no sample for it.
 */
function sampleVars(
  patterns: string[],
  t: TFunc,
  now: number
): Record<string, string | number> {
  const names = new Set<string>();
  for (const pattern of patterns) {
    for (const m of pattern.matchAll(/\{(\w+)\}/g)) names.add(m[1]);
  }
  const vars: Record<string, string | number> = {};
  if (names.has('time')) {
    vars.time = formatTimeAgo(t, new Date(now - 5 * 60_000).toISOString(), now);
  }
  if (names.has('h')) vars.h = 1;
  if (names.has('m')) vars.m = 30;
  if (names.has('window')) vars.window = formatTimeAgo(t, new Date(now - 5 * 60_000).toISOString(), now);
  return vars;
}

/**
 * Build the whole table: one row per counted string, one cell per count, per
 * language. `now` is a parameter so the age a sentence interpolates can be
 * pinned instead of drifting with the clock.
 */
export function countInventory(
  dicts: Dicts,
  tFor: Record<Locale, TFunc>,
  counts: number[] = PREVIEW_COUNTS,
  now: number = Date.now()
): Inventory {
  const rows: CountRow[] = [];

  for (const base of countedBases(dicts)) {
    const variable = countVariable(
      dicts.ar[base] ?? dicts.en[base] ?? dicts.fr[base] ?? ''
    );

    const forms = {} as Record<Locale, CountForm[]>;
    const cells = {} as Record<Locale, CountCell[]>;

    /** Does this language's dictionary carry the key itself? */
    const own = (locale: Locale, key: string) =>
      Object.prototype.hasOwnProperty.call(dicts[locale] || {}, key);

    for (const locale of REVIEW_LOCALES) {
      const t = tFor[locale];

      // Which rungs this language fills, asked of the dictionary rather than
      // guessed from a rendered sentence.
      const filled = COUNT_FORMS.filter((form) => own(locale, `${base}.${form}`));
      forms[locale] = filled;

      const vars = sampleVars(
        REVIEW_LOCALES.map((l) => (dicts[l] || {})[base]).filter(Boolean) as string[],
        t,
        now
      );

      cells[locale] = counts.map((count) => {
        const rung = countForm(count);
        const key = countedKey(t, base, count);
        const source: CountSource = own(locale, key) ? (key === base ? 'base' : 'form') : 'missing';
        // What a missing key RENDERS as is decided by the English dictionary,
        // not by this one: t() falls back to English, and only prints the key
        // itself when English has nothing either.
        const label =
          source === 'form'
            ? `.${rung}`
            : source === 'base'
              ? filled.length > 0
                ? `no .${rung}`
                : 'only string'
              : own('en', key)
                ? 'shows English'
                : 'shows raw key';

        return { count, rung, key, text: counted(t, base, count, vars), source, label };
      });
    }

    rows.push({ base, variable, forms, cells });
  }

  return { rows, counts: [...counts], locales: [...REVIEW_LOCALES] };
}

/**
 * The rows a language counts with NO forms at all — one fixed string for every
 * number. In English and French that is the normal case. In Arabic it is the
 * signature of an un-reviewed string: some are correct because the unit is an
 * abbreviation (د, س) that does not inflect, and the rest are the ones to look
 * at. The page uses this for its summary and its filter; the caller decides
 * which of the two it is looking at.
 */
export function countGaps(inventory: Inventory, locale: Locale): CountRow[] {
  return inventory.rows.filter((row) => row.forms[locale].length === 0);
}
