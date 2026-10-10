// frontend/src/lib/errorTimeline.ts
// Bucketing for the Errors page timeline: the last 24 hours, one column per hour.
//
// The API groups by `date_trunc('hour', created_at)` and sends each bucket as a
// full instant ("2026-10-09T22:00:00.000Z"), while the chart used to look its
// columns up by `Date.toISOString().slice(0, 13)` ("2026-10-09T22"). Those two
// strings can never be equal, so every lookup missed, every column counted
// zero, and the card rendered as an empty axis under its hour labels: the chart
// looked broken because it silently was. Both sides now share `hourKey`, and
// scripts/error-timeline.test.js pins the real API shape against it.
//
// Pure and dependency-free so it can be tested without a browser.

/** One bucket as the API sends it: the hour it covers and how many errors. */
export interface TimelineBucket {
  hour: string | Date;
  severity?: string;
  count: number;
}

/** One column of the chart. */
export interface TimelineColumn {
  /** Column key — "YYYY-MM-DDTHH" in UTC, exactly what `hourKey` produces. */
  hour: string;
  count: number;
  /** Local hour the column starts at, "HH:00", for the axis. */
  label: string;
}

const HOURS_IN_DAY = 24;
const HOUR_MS = 3_600_000;

/**
 * The hour an instant falls in, as "YYYY-MM-DDTHH" (UTC), or null when the value
 * is not a date at all.
 *
 * UTC on purpose: the API's `date_trunc` runs in the database's UTC session, so
 * the column a bucket belongs to has to be derived in that same zone. The axis
 * label is then rendered from the same instant in the viewer's zone, which keeps
 * one column's label and its bar describing one and the same hour.
 */
export function hourKey(value: string | Date): string | null {
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  return at.toISOString().slice(0, 13);
}

function hourLabel(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:00`;
}

/**
 * The last 24 hours, oldest column first: one column per hour, with each
 * bucket's count added to the column covering its hour. Buckets outside the
 * window are dropped (the API's 24h window and the viewer's clock can disagree
 * by a minute around the edge), and an unreadable hour is skipped rather than
 * counted into "now".
 */
export function bucketByHour(
  buckets: TimelineBucket[],
  now: Date = new Date()
): TimelineColumn[] {
  const counts = new Map<string, number>();
  for (const bucket of buckets || []) {
    const key = hourKey(bucket?.hour ?? '');
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + (Number(bucket.count) || 0));
  }

  const columns: TimelineColumn[] = [];
  for (let back = HOURS_IN_DAY - 1; back >= 0; back--) {
    const at = new Date(now.getTime() - back * HOUR_MS);
    const key = hourKey(at);
    if (!key) continue; // impossible for a real Date — but never crash the page
    columns.push({ hour: key, count: counts.get(key) || 0, label: hourLabel(at) });
  }
  return columns;
}
