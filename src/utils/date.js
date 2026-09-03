// src/utils/date.js
// Date helpers — format dates as YYYY-MM-DD in the server's LOCAL timezone.
// Avoids the UTC off-by-one bug from `new Date().toISOString().split('T')[0]`
// (which can return yesterday/tomorrow depending on the timezone).

// =============================================
// HELPER: Local date string YYYY-MM-DD (avoids UTC off-by-one)
// =============================================
function localDateStr(date) {
  if (!date) return '';
  // Already a plain YYYY-MM-DD string (e.g. from the DB) — return as-is.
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

// =============================================
// HELPER: Today's date string in local timezone (YYYY-MM-DD)
// =============================================
function localTodayStr() {
  return localDateStr(new Date());
}

module.exports = {
  localDateStr,
  localTodayStr
};
