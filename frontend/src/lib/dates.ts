// frontend/src/lib/dates.ts
// Date helpers — format dates as YYYY-MM-DD in the browser's LOCAL timezone.
// Avoids the UTC off-by-one bug from `new Date().toISOString().split('T')[0]`
// (which can return yesterday/tomorrow depending on the timezone).

export function localDateStr(date: Date | string): string {
  if (!date) return '';
  // Already a plain YYYY-MM-DD string (e.g. from the API) — return as-is.
  // Parsing it via `new Date(dateStr)` would treat it as UTC midnight and
  // shift the day in negative-UTC-offset timezones.
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return date;
  }
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function localTodayStr(): string {
  return localDateStr(new Date());
}

/**
 * A human date for a YYYY-MM-DD string: "Today", "Tomorrow", or a short date
 * in the reader's own locale. `t` is passed in rather than read from context so
 * this stays usable outside a component — the point is that every surface
 * renders the same day the same way, in all three languages.
 */
export function formatDisplayDate(
  t: (key: string) => string,
  dateLocale: string,
  dateStr: string
): string {
  if (!dateStr) return '';
  // Anchored at local midnight: parsing a bare date as UTC would show the day
  // before anywhere west of Greenwich.
  const date = new Date(dateStr + 'T00:00:00');
  if (isNaN(date.getTime())) return dateStr;
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (date.toDateString() === today.toDateString()) return t('owner.today');
  if (date.toDateString() === tomorrow.toDateString()) return t('owner.tomorrow');
  return date.toLocaleDateString(dateLocale, { month: 'short', day: 'numeric' });
}
