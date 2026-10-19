// frontend/src/lib/duration.ts
//
// The single source of truth for a DURATION shown to a reader.
//
// WHY THIS EXISTS
// Six screens printed an appointment's or a service's length by gluing a
// number to an English unit — `{duration_minutes} min`, `{duration_minutes}m`,
// and in one place `{duration_minutes}min` with no space. A French or Arabic
// reader therefore saw "30 min" (wrong word) or "30m" (English abbreviation)
// next to prices that had already been translated. Two of those screens also
// disagreed with each other about how to spell the same thing.
//
// Everything that renders a length now calls formatDuration(), which reads the
// unit out of the dictionary, so the pair is written per language: "30 min" /
// "30 min" / "30 د", and an hour is "1 h 30 min" / "1 h 30 min" / "1 س 30 د".
//
// Hour-plus-minutes rather than a bare "90 min": a service that runs past the
// hour is the case where a bare minute count stops being readable at a glance.
// Under an hour the minutes stand alone, which is what the screens want for a
// normal cut.
//
// `t` is passed in rather than read from context, so this stays usable from a
// plain function or a non-React helper — the same shape as formatDisplayDate()
// in dates.ts.
//
// The same module renders the other two lengths of time the app shows, because
// they are the same defect in a different slot:
//
//   formatTimeAgo — HOW LONG AGO something happened ("5 min", "2 h", "3 d"),
//   handed to sentences that already say "ago" in their own language.
//   formatWindow  — a configured inactivity WINDOW ("24 h", "1 h 30 min"),
//   formatDays    — a bare day count on its own ("7 d"), the range chips.
//
// All three lived in the owner's error monitor built out of English units by
// hand: the page printed "5m", "2h", "3d", "24h", "7d" and "just now" inside
// translated sentences, so a French reader read "il y a 5m" and an Arabic one
// "منذ 2h" — an English word sitting in the middle of their own language.
//
// ── NUMBERS THAT CHANGE THE WORD ────────────────────────────────────────────
// Translating the unit was not the end of it. In Arabic a counted noun changes
// shape with the count, so "7 يوم" was still wrong the moment it was Arabic:
// 1 → يوم · 2 → يومين (dual, no numeral in front of it) · 3–10 → أيام ·
// 11–99 → يوم · 100+ → يوم. Days are the one unit here written as a word
// (minutes and hours are the abbreviations د and س, which do not inflect), so
// the ladder below is what keeps a day count readable to an Arabic speaker.
//
// The same ladder governs every other counted noun the app prints, so counted()
// is exported: the error monitor counts OCCURRENCES of a fault ("3 مرات",
// "مرتين"), errors per hour in its timeline, and reports on the way out after a
// clear. All three were a fixed singular — "{count} مرة" — which reads as
// Arabic at 11 and above and as a mistake at 2 and at 5.

/** The shape `t()` has, so this module needs no dependency on the i18n provider. */
export type TFunc = ((key: string, vars?: Record<string, string | number>) => string) & {
  /** Does the ACTIVE locale define this key itself? See counted(). */
  has?: (key: string) => boolean;
};

/**
 * The rungs of the ladder, under CLDR's own names: a count of 0, of one, of
 * two, of 3–10, of 11–99, and the fall-through the last rung is also spelled
 * with. A key's forms are its base key plus one of these — `units.day.two`.
 */
export type CountForm = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/**
 * Render a length in minutes as words in the reader's own language:
 * 30 → "30 min", 60 → "1 h", 90 → "1 h 30 min", 0/missing → "0 min".
 * A non-numeric value renders as zero rather than "NaN min".
 */
export function formatDuration(t: TFunc, minutes: number | string | null | undefined): string {
  const n = Number(minutes);
  const total = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;

  if (total < 60) return t('units.min', { n: total });

  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0
    ? t('units.hour', { n: hours })
    : t('units.hourMin', { h: hours, m: rest });
}

/**
 * A bare number of days as one unit — "7 d", "7 j", "7 أيام". The range chips on
 * the error monitor ("the last N days") need exactly this; they used to hardcode
 * the English `d`, so an Arabic console offered "7d". A non-numeric value
 * renders as 0 rather than "NaN d".
 */
export function formatDays(t: TFunc, days: number | string | null | undefined): string {
  const n = Number(days);
  return counted(t, 'units.day', Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
}

/**
 * Which form of a counted noun a number asks for — Arabic's forms (CLDR): a
 * counted noun there is singular at 1, dual at 2, plural at 3–10, and back to
 * the singular from 11. A language that draws no such distinction never defines
 * the extra keys and simply falls through to the unit's own string, which is
 * why en/fr keep a single entry each.
 *
 * Exported for the count review page (app/dev/locales), which has to NAME the
 * rung a count lands on before it can ask whether the reader's language fills
 * it: "no .zero" is a fact about the dictionary, and the page prints exactly
 * that rather than guessing from the rendered sentence.
 */
export function countForm(n: number): CountForm {
  const rest = n % 100;
  if (n === 0) return 'zero';
  if (n === 1) return 'one';
  if (n === 2) return 'two';
  if (rest >= 3 && rest <= 10) return 'few';
  if (rest >= 11 && rest <= 99) return 'many';
  return 'other';
}

/**
 * The key a count actually renders from: the form that number asks for when the
 * reader's language defines it, else the key's own plain string.
 *
 * Split out of counted() so a caller can see WHICH string answered — the review
 * page prints "no .zero" or "shows English" from this, and a fall-through to
 * the plain string is invisible in the rendered text alone (the sentence reads
 * fine; the number just disagrees with the noun next to it).
 */
export function countedKey(t: TFunc, key: string, n: number): string {
  const form = `${key}.${countForm(n)}`;
  return t.has?.(form) ? form : key;
}

/**
 * A counted unit — the form the count asks for, else the key's plain string.
 *
 * `t.has` has to answer for the reader's own language only: asking for a form
 * that locale does not define would fall through to English and print an
 * English word inside an Arabic sentence, which is the bug this module exists
 * to remove. The dual is the case that makes it visible — "يومين" carries no
 * numeral, so it cannot be spelled as a fragment with {n} in it.
 *
 * `key` is the whole string being counted, not just the noun: the occurrence
 * count is a sentence ("آخر ظهور منذ {time} · {n} مرة"), so its forms are
 * `.one` / `.two` / `.few` / … of the sentence's own key, and `vars` carries
 * whatever else the sentence interpolates.
 *
 * The number is handed to the string under BOTH names the dictionaries use for
 * it — `{n}` in the units and the owner console, `{count}` in the older portal
 * strings. Those strings were written for a caller that spelled the placeholder
 * out (`t('barber.countToday', { count })`), so a string that reaches the ladder
 * without it would print `{count} موعد` at the reader — a literal placeholder on
 * the screen, and the count nowhere. A caller's own `count` still wins, so an
 * explicit value is never overridden.
 */
export function counted(
  t: TFunc,
  key: string,
  n: number,
  vars: Record<string, string | number> = {}
): string {
  return t(countedKey(t, key, n), { n, count: n, ...vars });
}

/**
 * How long ago an instant was, in the reader's own language: "a moment",
 * "5 min", "2 h", "3 d", or "لحظة" / "5 د" / "2 س" / "3 أيام".
 *
 * Deliberately ONE unit, never "1 h 30 min": this is the compact age beside a
 * fault's count, where the coarser reading is the useful one. The sub-minute
 * case is a length of time rather than the word "just now", because the
 * sentence around the age says "ago" itself — "Last seen {time} ago",
 * "il y a {time}", "منذ {time}".
 *
 * `now` is a parameter so this can be pinned without waiting for a clock —
 * the same shape bucketByHour() takes in errorTimeline.ts.
 */
export function formatTimeAgo(
  t: TFunc,
  iso: string | null | undefined,
  now: number = Date.now()
): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';

  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return t('units.moment');
  if (minutes < 60) return t('units.min', { n: minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('units.hour', { n: hours });

  return counted(t, 'units.day', Math.floor(hours / 24));
}

/**
 * The inactivity window an error group is judged by: how long the monitor keeps
 * calling a quiet fault active. "24 h", "1 h 30 min", "2 d".
 *
 * Under 48 hours this is a length like any other, so it goes through
 * formatDuration() and inherits its hour-and-minutes shape; past that it counts
 * in days. The boundary is the old one — a 24-hour window has to keep reading
 * as "24 h" rather than "1 d".
 *
 * An unreadable or missing window falls back to the server's own default of 24
 * hours instead of showing nothing, so the note it feeds still reads as a
 * sentence.
 */
export function formatWindow(t: TFunc, ms?: number | null): string {
  const span = Number(ms);
  const total = Number.isFinite(span) && span > 0 ? span : 24 * 3_600_000;
  const minutes = Math.max(1, Math.round(total / 60_000));

  return minutes < 48 * 60
    ? formatDuration(t, minutes)
    : counted(t, 'units.day', Math.round(minutes / 1440));
}
