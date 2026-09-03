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
