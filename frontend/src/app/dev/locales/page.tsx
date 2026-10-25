// frontend/src/app/dev/locales/page.tsx
//
// THE COUNT REVIEW PAGE — every counted string in the dictionaries, at every
// rung of Arabic's number ladder, side by side in all three languages.
//
// A counted string ("{n} مرة") is the one kind of dictionary entry that can be
// wrong without looking wrong: the number is right, the sentence is in the
// reader's own language, and only the word beside the number is the form that
// language reserves for a different count — "5 مرة" where Arabic wants
// "5 مرات", "7 يوم" where it wants "7 أيام". Nothing on a normal screen
// announces it, which is why this page exists: it prints the ladder's rungs as
// columns and asks each dictionary to fill them.
//
// The table is built by lib/countInventory.ts and rendered through the app's
// real lookup (createTranslate) and the real ladder (counted), so a cell shows
// what a reader would get — not a re-implementation of it that could be right
// while the app is wrong.
//
// ── WHY THE CHROME IS IN ENGLISH ────────────────────────────────────────────
// This is a reviewer's tool, not a screen a reader sees. Its own words — the
// column headings, the label badges, the filters — sit next to all three
// languages at once, so translating them would be translating the ruler. The
// dictionaries it prints are the ship's, untouched.
//
// Served at /dev/locales (excluded from robots.txt, see app/robots.ts).

'use client';

import { Fragment, useMemo, useState } from 'react';
import { createTranslate } from '@/lib/i18n';
import { allTranslations } from '@/lib/i18n/translations/all';
import type { Locale } from '@/lib/i18n/translations';
import { countForm } from '@/lib/duration';
import {
  countGaps,
  countInventory,
  LADDER_VARS,
  NOT_COUNTS,
  placeholderAudit,
  PREVIEW_COUNTS,
  REVIEW_LOCALES,
  type CountCell,
  type CountRow,
  type Inventory,
} from '@/lib/countInventory';

/**
 * The clock the sample sentence interpolates. A FIXED instant, not Date.now():
 * the page is prerendered on the server and hydrated on the client, and a live
 * clock would paint "5 min" on one side and "4 min" on the other. Pinned, every
 * render of every language is identical, and the age slot still reads as an age
 * ("5 min" / "5 د") rather than as `{time}`.
 */
const SAMPLE_NOW = Date.parse('2026-10-15T12:00:00.000Z');

const LOCALE_LABEL: Record<Locale, string> = { en: 'English', fr: 'Français', ar: 'العربية' };


/** One badge per cell — the fact the rendered text cannot show. */
function badgeClass(cell: CountCell): string {
  if (cell.source === 'form') return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300';
  if (cell.source === 'missing') return 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300';
  return cell.label === 'only string'
    ? 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
    : 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300';
}

function Cell({ cell, locale }: { cell: CountCell; locale: Locale }) {
  // An Arabic cell is RTL even in this English-chrome table, so its sentence
  // reads in the direction a reader's own page would set it, and it borrows the
  // app's Arabic face from globals.css (`.ar-cell`) — `html[lang='ar']` never
  // matches here, so without it the glyphs would fall to the system font.
  const rtl = locale === 'ar';
  return (
    <td className="px-3 py-2 align-top">
      <div className="flex items-start gap-2">
        <span
          className={`mt-[3px] shrink-0 rounded px-1 py-[1px] font-mono text-[10px] leading-4 ${badgeClass(cell)}`}
          title={cell.key}
        >
          {cell.label}
        </span>
        <span
          className={`text-sm text-gray-800 dark:text-gray-100 ${rtl ? 'ar-cell' : ''}`}
          lang={locale}
          dir={rtl ? 'rtl' : 'ltr'}
        >
          {cell.text}
        </span>
      </div>
    </td>
  );
}

/** The rungs one dictionary fills for a string — ".two .few", or nothing at all. */
function fills(row: CountRow, locale: Locale): string {
  return row.forms[locale].length
    ? row.forms[locale].map((f) => `.${f}`).join(' ')
    : '—';
}

function KeyRow({
  row,
  showAll,
  first,
}: {
  row: CountRow;
  showAll: boolean;
  first: boolean;
}) {
  const locales = showAll ? REVIEW_LOCALES : (['ar'] as Locale[]);
  return (
    <tbody className={first ? '' : 'border-t-2 border-gray-200 dark:border-gray-700'}>
      <tr className="bg-gray-50 dark:bg-gray-800/60">
        <th colSpan={PREVIEW_COUNTS.length + 2} className="px-3 py-2 text-start">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <code className="font-mono text-xs font-semibold text-gray-900 dark:text-gray-100">
              {row.base}
            </code>
            <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-gray-500 ring-1 ring-gray-200 dark:bg-gray-900 dark:text-gray-400 dark:ring-gray-700">
              {row.variable ? `{${row.variable}}` : 'no count var'}
            </span>
            {REVIEW_LOCALES.map((locale) => (
              <span key={locale} className="text-[10px] text-gray-500 dark:text-gray-400">
                <span className="font-semibold text-gray-700 dark:text-gray-300">{locale}</span>{' '}
                <code className="font-mono">{fills(row, locale)}</code>
              </span>
            ))}
          </div>
        </th>
      </tr>
      {locales.map((locale) => (
        <tr key={locale} className={locale === 'ar' ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''}>
          <th
            scope="row"
            className="whitespace-nowrap border-e border-gray-200 px-3 py-2 text-start align-top text-xs font-medium text-gray-500 dark:border-gray-700 dark:text-gray-400"
          >
            {locale} · {LOCALE_LABEL[locale]}
          </th>
          {row.cells[locale].map((cell) => (
            <Cell key={cell.count} cell={cell} locale={locale} />
          ))}
        </tr>
      ))}
    </tbody>
  );
}

export default function CountReviewPage() {
  const [showAll, setShowAll] = useState(true);
  const [gapsOnly, setGapsOnly] = useState(false);

  const tFor = useMemo(
    () => ({
      en: createTranslate(allTranslations.en),
      fr: createTranslate(allTranslations.fr),
      ar: createTranslate(allTranslations.ar),
    }),
    []
  );

  const inventory: Inventory = useMemo(
    () => countInventory(allTranslations, tFor, PREVIEW_COUNTS, SAMPLE_NOW),
    [tFor]
  );

  const arabicGaps = useMemo(() => countGaps(inventory, 'ar'), [inventory]);
  const audit = useMemo(() => placeholderAudit(allTranslations), []);
  const unclassified = audit.filter((slot) => slot.role === 'unknown');
  const textSlots = audit.filter((slot) => slot.role === 'text');
  const visible = gapsOnly ? arabicGaps : inventory.rows;

  // Grouped by the first segment of the key — units, owner, barber, client —
  // so the two ends of the app are reviewed one after the other instead of
  // interleaved alphabetically.
  const groups = useMemo(() => {
    const map = new Map<string, CountRow[]>();
    for (const row of visible) {
      const name = row.base.split('.')[0];
      const list = map.get(name);
      if (list) list.push(row);
      else map.set(name, [row]);
    }
    return [...map.entries()];
  }, [visible]);

  return (
    <main className="mx-auto max-w-[110rem] px-4 py-8 text-gray-900 dark:text-gray-100">
      <h1 className="text-2xl font-bold">Counted strings — number forms</h1>
      <p className="mt-2 max-w-4xl text-sm leading-6 text-gray-600 dark:text-gray-300">
        Every string in the dictionaries that interpolates its own number, printed at every rung of
        Arabic&apos;s ladder. A rung is a <em>form</em>: <code className="font-mono">1</code> takes
        the singular, <code className="font-mono">2</code> the dual (which carries no numeral of its
        own — &quot;مرتين&quot;, not &quot;2 مرة&quot;), <code className="font-mono">3–10</code> the
        plural, and <code className="font-mono">11</code> upward the singular again. The cells are
        rendered through the app&apos;s own <code className="font-mono">counted()</code> and the real
        dictionaries, so what is read here is what a reader gets.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <span className="rounded-full bg-gray-100 px-2 py-1 dark:bg-gray-800">
          {inventory.rows.length} counted strings · {PREVIEW_COUNTS.length} counts ·{' '}
          {REVIEW_LOCALES.length} languages
        </span>
        <span className="rounded-full bg-amber-50 px-2 py-1 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          Arabic defines no form for {arabicGaps.length} of them
        </span>
        <span className="text-gray-500 dark:text-gray-400">
          (an abbreviation like د does not inflect; a word like موعد does)
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-4 text-xs">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setShowAll(e.target.checked)}
            className="h-3.5 w-3.5"
          />
          Show English and French beside Arabic
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={gapsOnly}
            onChange={(e) => setGapsOnly(e.target.checked)}
            className="h-3.5 w-3.5"
          />
          Only strings where Arabic defines no form ({arabicGaps.length})
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-gray-500 dark:text-gray-400">
        <span className="font-semibold">Labels:</span>
        <span className="rounded bg-emerald-50 px-1 py-[1px] font-mono text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
          .two
        </span>
        <span>this rung&apos;s own form answered (the rung that is named)</span>
        <span className="rounded bg-amber-50 px-1 py-[1px] font-mono text-amber-700 dark:bg-amber-950 dark:text-amber-300">
          no .zero
        </span>
        <span>
          the rung is not in this dictionary, so the plain string answered — often right, because a
          base already written as the plural (أخطاء) answers 3–10 itself
        </span>
        <span className="rounded bg-gray-100 px-1 py-[1px] font-mono dark:bg-gray-700">
          only string
        </span>
        <span>this string has no forms at all — one text for every count</span>
        <span className="basis-full" />
        <span>
          A placeholder this page has no sample for prints as its own name
          (<code className="font-mono">{'{service}'}</code>,{' '}
          <code className="font-mono">{'{name}'}</code>) — it is not part of the count being
          reviewed, and the counted number itself is always filled.
        </span>
        <span className="rounded bg-red-50 px-1 py-[1px] font-mono text-red-700 dark:bg-red-950 dark:text-red-300">
          shows English
        </span>
        <span>neither the form nor the plain string is in this language</span>
      </div>

      <div className="mt-6 overflow-x-auto rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
        {/* text-start, not text-left: the page follows the reader's document
            direction, and a physical left would pin an Arabic reviewer's table
            cells to the wrong side. */}
        <table className="w-full border-collapse text-start">
          <thead className="sticky top-0 z-10 bg-white dark:bg-gray-900">
            <tr className="border-b border-gray-200 dark:border-gray-700">
              <th scope="col" className="px-3 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400">
                String
              </th>
              {PREVIEW_COUNTS.map((count) => (
                <th
                  key={count}
                  scope="col"
                  className="px-3 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400"
                >
                  <span className="block text-base text-gray-900 dark:text-gray-100">{count}</span>
                  {/* The rung the count lands on — the same ladder the cells
                      are rendered with, read from lib/duration rather than
                      re-told here. */}
                  <span className="block font-mono text-[10px]">{countForm(count)}</span>
                </th>
              ))}
            </tr>
          </thead>
          {groups.map(([name, rows], gi) => (
            <Fragment key={name}>
              <tbody>
                <tr className="bg-gray-100/70 dark:bg-gray-800">
                  <th
                    colSpan={PREVIEW_COUNTS.length + 1}
                    className="px-3 py-1.5 text-start text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
                  >
                    {name}
                  </th>
                </tr>
              </tbody>
              {rows.map((row) => (
                <KeyRow
                  key={row.base}
                  row={row}
                  showAll={showAll}
                  first={gi === 0 && row === rows[0]}
                />
              ))}
            </Fragment>
          ))}
        </table>
        {visible.length === 0 && (
          <p className="p-6 text-sm text-gray-500 dark:text-gray-400">Nothing to show.</p>
        )}
      </div>

      {/* Every placeholder the dictionaries use, classified — so "in the table"
          and "reviewed" do not quietly become the same claim. A counted string
          is one that interpolates {n} or {count}; a number under another name
          is either laddered above or listed here with the reason it needs no
          form, and anything that appeared without being classified is called
          out in red (and fails the test). */}
      <div className="mt-6 max-w-4xl text-xs leading-5 text-gray-500 dark:text-gray-400">
        <p>
          <span className="font-semibold text-gray-700 dark:text-gray-300">
            Every placeholder in the dictionaries:
          </span>{' '}
          {LADDER_VARS.length} counted through the ladder (
          <code className="font-mono">{'{n}'}</code>,{' '}
          <code className="font-mono">{'{count}'}</code> — the table above),{' '}
          {audit.filter((s) => s.role === 'checked').length} values checked that need no ladder,{' '}
          {textSlots.length} that carry words, {unclassified.length} unclassified.
        </p>
        <ul className="mt-2 space-y-1 ps-4">
          {NOT_COUNTS.map((group) => {
            const used = group.names.filter((name) =>
              audit.some((slot) => slot.name === name && slot.role === 'checked')
            );
            if (used.length === 0) return null;
            return (
              <li key={group.why} className="list-disc">
                {used.map((name) => (
                  <code key={name} className="font-mono">
                    {`{${name}}`}{' '}
                  </code>
                ))}
                — {group.why}
              </li>
            );
          })}
          {textSlots.length > 0 && (
            <li className="list-disc">
              the rest carry words, never a number:{' '}
              {textSlots.map((slot) => (
                <code key={slot.name} className="font-mono">
                  {`{${slot.name}}`}{' '}
                </code>
              ))}
            </li>
          )}
        </ul>
        {unclassified.length > 0 && (
          <p className="mt-2 font-semibold text-red-600 dark:text-red-400">
            Unclassified: {unclassified.map((slot) => `{${slot.name}}`).join(', ')} — a
            placeholder arrived without being classified. Add it to NOT_COUNTS or TEXT_VARS in
            lib/countInventory.ts, or ladder it if the number changes a word.
          </p>
        )}
      </div>

      <p className="mt-6 max-w-4xl text-xs leading-5 text-gray-500 dark:text-gray-400">
        A row whose Arabic column reads <em>only string</em> is not automatically a bug — units.min,
        units.hour and the waiting-count abbreviations are written with an abbreviation (د, س) that
        does not inflect. A row where the noun is a word rather than an abbreviation, and where every
        count prints the same word, is the one to fix: give it the rungs the ladder asks for
        (<code className="font-mono">.one .two .few .many .other</code>) the way
        <code className="font-mono"> owner.errors.lastSeenAgo</code> does.
      </p>
    </main>
  );
}
