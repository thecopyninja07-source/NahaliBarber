// frontend/src/app/owner/errors/page.tsx
// Owner Error Monitoring — client-side error reports with filtering
// and recurring-error analysis.

'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import ConfirmDialog from '@/components/ConfirmDialog';
import { bucketByHour, type TimelineBucket } from '@/lib/errorTimeline';
import { counted, formatDays, formatTimeAgo, formatWindow } from '@/lib/duration';
import {
  IconRefresh,
  IconAlert,
  IconSearch,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// ── Types ────────────────────────────────────────────────
interface TopError {
  message: string;
  digest: string | null;
  severity: string;
  /** 'client' = the page crashed · 'api' = a request it made failed */
  source: string | null;
  /**
   * WHERE it happened: 'production' = the live site, 'development' = the
   * owner's own machine. Part of the grouping key, so a fault the owner caused
   * locally can never inflate the count of the same fault hitting customers.
   */
  environment?: string | null;
  count: number;
  /** First occurrence of the group (MIN(created_at) across its rows). */
  firstSeen?: string | null;
  lastSeen: string;
  affectedRoles: string[];
}

interface SchedulerHealth {
  mode: string;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastSource: string | null;
  lastError: string | null;
  runs: number;
  externalRuns: number;
  watchdogRuns: number;
  failures: number;
}

/** What a clear is about to remove — confirmed by the dialog before it runs. */
type ClearTarget = {
  scope: 'resolved' | 'everything' | 'group';
  message?: string;
  digest?: string | null;
  severity?: string;
  source?: string | null;
  environment?: string | null;
};

interface ErrorStats {
  period: string;
  totalErrors: number;
  bySeverity: Record<string, number>;
  bySource: { client: number; api: number; backend: number };
  /** The same rows, split by where they happened. */
  byEnvironment?: Record<string, number>;
  /** Active groups only — last seen within the inactivity window. */
  topErrors: TopError[];
  /** Groups that stopped occurring (older than the window); kept for history. */
  resolvedTopErrors?: TopError[];
  /** Group totals before the display caps. */
  activeGroupCount?: number;
  resolvedGroupCount?: number;
  /** Inactivity window used for the split, in ms. */
  activeWindowMs?: number;
  timeline: TimelineBucket[];
  affectedUsers: number;
  topUrls: { url: string; count: number }[];
  /** Present once the API reports it; older payloads simply hide the card. */
  scheduler?: SchedulerHealth;
}

// ── Severity config ──────────────────────────────────────
// The word is a dictionary key, like the source and environment chips below.
// Those two were already translated; severity was the last chip on the row
// still printing English inside a French or Arabic page.
const SEVERITY_CONFIG: Record<string, { color: string; bg: string; i18nKey: string }> = {
  fatal:   { color: '#DC2626', bg: 'bg-red-100 text-red-700',    i18nKey: 'owner.errors.severityFatal' },
  error:   { color: '#EA580C', bg: 'bg-orange-100 text-orange-700', i18nKey: 'owner.errors.severityError' },
  warning: { color: '#CA8A04', bg: 'bg-yellow-100 text-yellow-700', i18nKey: 'owner.errors.severityWarning' },
};

// What failed — the page itself, a request it made, or the backend behind it.
// Three very different problems (an app bug, a network/endpoint problem, a
// server outage), so they are told apart on the row itself rather than by
// reading the message.
const SOURCE_CONFIG: Record<string, { i18nKey: string; bg: string; dot: string }> = {
  client:  { i18nKey: 'owner.errors.sourceClient',  bg: 'bg-gray-100 text-gray-600',  dot: '#9CA3AF' },
  api:     { i18nKey: 'owner.errors.sourceApi',     bg: 'bg-sky-100 text-sky-700',    dot: '#0284C7' },
  backend: { i18nKey: 'owner.errors.sourceBackend', bg: 'bg-rose-100 text-rose-700',  dot: '#E11D48' },
};
const SOURCE_KEYS = ['client', 'api', 'backend'] as const;

// WHERE it happened. Both servers write to the same table — the local `npm
// start` and the deployed API share a database — so without this the page's
// history is mostly the owner's own laptop, and a fault seen forty times there
// outranks the one a customer actually hit.
const ENV_CONFIG: Record<string, { i18nKey: string; bg: string; dot: string }> = {
  production:  { i18nKey: 'owner.errors.envProduction',  bg: 'bg-emerald-100 text-emerald-700', dot: '#059669' },
  development: { i18nKey: 'owner.errors.envDevelopment', bg: 'bg-violet-100 text-violet-700',   dot: '#7C3AED' },
  // Rows old enough to predate the column, whose stored address cannot say.
  unknown:     { i18nKey: 'owner.errors.envUnknown',     bg: 'bg-gray-100 text-gray-500',       dot: '#9CA3AF' },
};
const ENV_KEYS = ['production', 'development', 'unknown'] as const;

// WHO hit it. The API aggregates the `user_role` column, so these arrive as the
// account slugs the whole app is keyed on ('client', 'barber', 'owner') and the
// row printed them as-is — the last raw English on it. Each slug resolves to the
// same word the portals use for that account type. An unknown slug is shown
// verbatim rather than swallowed: a role this map has never heard of is a fact
// worth seeing, and printing it beats printing an empty string.
const ROLE_KEYS: Record<string, string> = {
  client: 'auth.client',
  barber: 'auth.barber',
  owner: 'auth.owner',
};

// ── Summary stat card ────────────────────────────────────
const StatCard = ({
  value,
  label,
  tone = 'default',
}: {
  value: number | string;
  label: string;
  tone?: string;
}) => {
  const toneMap: Record<string, string> = {
    default: 'bg-gray-100 text-gray-700',
    fatal: 'bg-red-100 text-red-700',
    error: 'bg-orange-100 text-orange-700',
    warning: 'bg-yellow-100 text-yellow-700',
    emerald: 'bg-emerald-100 text-emerald-700',
    rose: 'bg-rose-100 text-rose-700',
  };
  return (
    <div className="card p-3 sm:p-5 animate-fade-up">
      <p className={`text-2xl sm:text-3xl font-bold tracking-tight ${toneMap[tone] || toneMap.default}`}>
        {value}
      </p>
      <p className="text-[10px] sm:text-sm text-gray-500 mt-1 font-medium">{label}</p>
    </div>
  );
};

// ── Simple timeline bar chart (last 24h, hourly) ─────────
const TimelineChart = ({ buckets }: { buckets: TimelineBucket[] }) => {
  const { t } = useI18n();
  // Bucketing lives in lib/errorTimeline: the API sends each hour as a full
  // instant while the columns are keyed by the hour alone, and that mismatch
  // was drawing an empty axis. See scripts/error-timeline.test.js.
  const hourly = useMemo(() => bucketByHour(buckets), [buckets]);

  // No bucket at all means the API found nothing in its 24h window. Say that
  // rather than drawing an axis with no bars, which reads as a broken chart.
  if (buckets.length === 0) {
    return (
      <p className="h-28 sm:h-36 flex items-center justify-center text-xs sm:text-sm text-gray-500 font-medium">
        {t('owner.errors.noRecentErrors')}
      </p>
    );
  }

  const maxCount = Math.max(...hourly.map((h) => h.count), 1);

  return (
    <div className="flex flex-col h-28 sm:h-36">
      {/* The plot area is its own row and every column fills it, so all 24 bars
          resolve their percentage against one height and sit on one baseline.
          The labels are a SEPARATE row underneath, not part of a column: a
          label inside the column took height from the bar (flex children shrink),
          which lifted the labelled hours ~19px off the axis — measured, the same
          1-error count drew its bar bottom at 697px under a label and 716px
          without one, so the chart looked crooked for no visible reason. */}
      <div className="flex items-end gap-[2px] flex-1 min-h-0 pt-2">
        {hourly.map((h, i) => {
          const height = maxCount > 0 ? (h.count / maxCount) * 100 : 0;
          return (
            <div key={i} className="relative flex-1 min-w-0 h-full flex items-end group">
              {h.count > 0 && (
                <div className="absolute -top-5 left-1/2 -translate-x-1/2 hidden group-hover:block z-10">
                  <span className="text-[10px] font-semibold bg-gray-900 text-white px-1.5 py-0.5 rounded whitespace-nowrap">
                    {/* A count, not just a number: Arabic writes 1 error as
                        «خطأ واحد», 2 as «خطأان» and 11+ as «{n} خطأً», so the
                        hour is counted rather than glued to one fixed noun. */}
                    {counted(t, 'owner.errors.hourCount', h.count)}
                  </span>
                </div>
              )}
              <div
                className="w-full rounded-t bg-gradient-to-t from-orange-500 to-orange-300 transition-all duration-300"
                style={{ height: `${Math.max(height, h.count > 0 ? 4 : 0)}%` }}
              />
            </div>
          );
        })}
      </div>
      {/* One label every 4 hours, counted from the NEWEST hour so the current
          hour is always named — it is the bar an owner reads first, and the old
          left-to-right run left the right-hand end of the axis unlabelled. */}
      <div className="flex gap-[2px] mt-1.5" aria-hidden>
        {hourly.map((h, i) => (
          <span
            key={i}
            // whitespace-nowrap matters on a phone: a slot is only as wide as
            // its bar (~12px), and "15:00" needs ~26px, so the label wrapped to
            // "15:" / "00" and the axis read as broken. It overflows into the
            // three empty slots beside it, which is what keeps it on one line.
            className="flex-1 min-w-0 text-center whitespace-nowrap text-[8px] sm:text-[10px] text-gray-400 font-medium"
          >
            {(hourly.length - 1 - i) % 4 === 0 ? h.label : ''}
          </span>
        ))}
      </div>
    </div>
  );
};

// ── Top error row ────────────────────────────────────────
const ErrorRow = ({
  error,
  expanded,
  onToggle,
  onClearGroup,
  resolved = false,
}: {
  error: TopError;
  expanded: boolean;
  onToggle: () => void;
  /** Delete this fault's occurrences — confirmed by the page, not sent on a tap. */
  onClearGroup?: () => void;
  resolved?: boolean;
}) => {
  const { t } = useI18n();
  const sev = SEVERITY_CONFIG[error.severity] || SEVERITY_CONFIG.error;
  const source = SOURCE_CONFIG[error.source || 'client'] || SOURCE_CONFIG.client;
  const env = ENV_CONFIG[error.environment || 'unknown'] || ENV_CONFIG.unknown;
  // The compact age: "5 min", "2 h", "3 أيام" — its unit comes out of the
  // dictionary, so it reads in the same language as the sentence around it,
  // and a day count also agrees with its own number (Arabic: 3–10 → أيام,
  // 2 → يومين).
  const timeAgo = formatTimeAgo(t, error.lastSeen);

  return (
    <div className="border-b border-gray-100 last:border-0">
      <button
        onClick={onToggle}
        className="w-full flex items-start gap-3 px-3 sm:px-4 py-3 hover:bg-gray-50 transition-colors text-left"
      >
        {/* Severity dot */}
        <span
          className="w-2.5 h-2.5 rounded-full mt-1.5 flex-shrink-0"
          style={{ backgroundColor: sev.color }}
        />
        <div className="flex-1 min-w-0">
          <p className="text-xs sm:text-sm font-semibold text-gray-900 truncate">
            {error.message}
          </p>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <span className={`text-[10px] sm:text-xs font-semibold px-1.5 py-0.5 rounded ${sev.bg}`}>
              {t(sev.i18nKey)}
            </span>
            <span className={`text-[10px] sm:text-xs font-semibold px-1.5 py-0.5 rounded ${source.bg}`}>
              {t(source.i18nKey)}
            </span>
            {/* Where it came from — the second thing the owner needs before
                acting on a row: a fault on their own machine is usually one
                they caused a minute ago. */}
            <span className={`text-[10px] sm:text-xs font-semibold px-1.5 py-0.5 rounded ${env.bg}`}>
              {t(env.i18nKey)}
            </span>
            {resolved && (
              <span className="text-[10px] sm:text-xs font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">
                {t('owner.errors.resolved')}
              </span>
            )}
            <span className="text-[10px] sm:text-xs text-gray-400">
              {error.count}×
            </span>
            <span className="text-[10px] sm:text-xs text-gray-400">·</span>
            <span className="text-[10px] sm:text-xs text-gray-400">{timeAgo}</span>
            {(error.affectedRoles || []).filter(Boolean).length > 0 && (
              <>
                <span className="text-[10px] sm:text-xs text-gray-400">·</span>
                <span className="text-[10px] sm:text-xs text-gray-400">
                  {(error.affectedRoles || [])
                    .filter(Boolean)
                    .map((role) => (ROLE_KEYS[role] ? t(ROLE_KEYS[role]) : role))
                    .join(t('common.listSeparator'))}
                </span>
              </>
            )}
          </div>
        </div>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width={14}
          height={14}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`text-gray-300 mt-1 flex-shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {expanded && (
        <div className="px-3 sm:px-4 pb-3 sm:pb-4 ml-5 sm:ml-6">
          {error.digest && (
            <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-gray-100 text-[10px] sm:text-xs font-mono text-gray-500 break-all">
              {t('owner.errors.digest')}{' '}
              {/* The hash is an LTR run: left to the bidi algorithm inside an
                  Arabic sentence, its leading characters drift to the wrong
                  end of the string. */}
              <span className="ltr-run">{error.digest}</span>
            </div>
          )}
          <p className="text-[10px] sm:text-xs text-gray-500">
            {/* How many times this fault fired — the count Arabic spells
                differently at 1, at 2 and at 5: «مرة واحدة» · «مرتين» · «{n} مرات». */}
            {counted(t, 'owner.errors.lastSeenAgo', error.count, {
              time: formatTimeAgo(t, error.lastSeen),
            })}
          </p>
          {error.firstSeen && (
            <p className="text-[10px] sm:text-xs text-gray-400 mt-1">
              {t('owner.errors.firstSeen', { time: formatTimeAgo(t, error.firstSeen) })}
            </p>
          )}
          {onClearGroup && (
            <button
              onClick={onClearGroup}
              className="mt-2 text-[10px] sm:text-xs font-medium text-red-600 hover:text-red-700 hover:underline"
            >
              {t('owner.errors.clearThisFault')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

// ── URL row ──────────────────────────────────────────────
const UrlRow = ({ url, count, max }: { url: string; count: number; max: number }) => {
  const pct = max > 0 ? (count / max) * 100 : 0;
  // Show a readable path
  const display = url.replace(/^https?:\/\/[^/]+/, '') || '/';
  return (
    <div className="flex items-center gap-3 py-2 border-b border-gray-100 last:border-0">
      <span className="text-[10px] sm:text-xs text-gray-700 font-medium truncate flex-1 min-w-0" title={url}>
        {display}
      </span>
      <div className="hidden sm:block w-20 h-1.5 bg-gray-100 rounded-full overflow-hidden flex-shrink-0">
        <div
          className="h-full bg-gradient-to-r from-orange-400 to-orange-500 rounded-full"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[10px] sm:text-xs font-bold text-gray-900 min-w-[20px] text-right flex-shrink-0">
        {count}
      </span>
    </div>
  );
};

// Both time helpers that used to live here — the compact age (`just now`,
// `5m`, `2h`, `3d`) and the window (`24h`, `90m`, `3d`) — glued an English
// unit onto a number and dropped the result into a translated sentence:
// "il y a 5m", "منذ 2h", and the outright nonsense of "il y a just now".
// They are now formatTimeAgo() / formatWindow() in lib/duration, which read
// every unit out of the dictionary, so nothing on this page decides a unit by
// hand. See scripts/duration-units.test.js.

// ── Main page ────────────────────────────────────────────
export default function OwnerErrorsPage() {
  const { t, dateLocale } = useI18n();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [stats, setStats] = useState<ErrorStats>({
    period: '7d',
    totalErrors: 0,
    bySeverity: {},
    bySource: { client: 0, api: 0, backend: 0 },
    topErrors: [],
    timeline: [],
    affectedUsers: 0,
    topUrls: [],
  });

  // Filters
  const [days, setDays] = useState(7);
  const [severityFilter, setSeverityFilter] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const [envFilter, setEnvFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  // Clearing is the only thing on this page that destroys anything, so it goes
  // through the app's own dialog and never runs on a stray tap. `clearNote`
  // reports what actually happened, because a silent success reads as a broken
  // button when the list was already empty.
  const [clearTarget, setClearTarget] = useState<ClearTarget | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearNote, setClearNote] = useState<{ text: string; ok: boolean } | null>(null);
  // Which list the card shows: active groups (default) or resolved history.
  const [listMode, setListMode] = useState<'active' | 'resolved'>('active');

  const fetchStats = useCallback(
    async (silent = false) => {
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          router.push('/login');
          return;
        }
        if (!silent) setLoading(true);

        const res = await fetchWithRetry(
          `${API_URL}/api/v1/errors/stats?days=${days}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
          }
        );
        const data = await res.json();
        if (data.success) {
          setStats(data.data);
        }
      } catch (err) {
        console.error('Failed to load error stats:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [days, router]
  );

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  const handleRefresh = () => {
    setRefreshing(true);
    fetchStats();
  };

  const runClear = useCallback(async () => {
    if (!clearTarget) return;
    const token = localStorage.getItem('token');
    if (!token) return;

    setClearing(true);
    setClearNote(null);
    try {
      const res = await fetchWithRetry(`${API_URL}/api/v1/errors/clear`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        // Deleting EVERY report has no undo, so the API demands this flag and
        // the page only ever sends it from behind the dialog.
        body: JSON.stringify(clearTarget.scope === 'everything' ? { ...clearTarget, confirm: true } : clearTarget),
      });
      const data = await res.json();
      if (data?.success) {
        const deleted = data.data?.deleted ?? 0;
        setClearNote({
          // "1 report deleted" / "2 تقريران" / "{n} تقارير" — the note counts
          // what went, so its noun follows the number too.
          text: counted(t, 'owner.errors.cleared', deleted),
          ok: true,
        });
        setExpandedIndex(null);
        await fetchStats(true);
      } else {
        setClearNote({ text: t('owner.errors.clearFailed'), ok: false });
      }
    } catch {
      setClearNote({ text: t('owner.errors.clearFailed'), ok: false });
    } finally {
      setClearing(false);
      setClearTarget(null);
    }
  }, [clearTarget, fetchStats, t]);

  // Client-side filter on top errors
  const filteredErrors = useMemo(() => {
    let list = listMode === 'resolved' ? stats.resolvedTopErrors || [] : stats.topErrors;
    if (severityFilter) {
      list = list.filter((e) => e.severity === severityFilter);
    }
    if (sourceFilter) {
      list = list.filter((e) => (e.source || 'client') === sourceFilter);
    }
    if (envFilter) {
      list = list.filter((e) => (e.environment || 'unknown') === envFilter);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(
        (e) =>
          e.message.toLowerCase().includes(q) ||
          (e.digest && e.digest.toLowerCase().includes(q))
      );
    }
    return list;
  }, [listMode, stats.topErrors, stats.resolvedTopErrors, severityFilter, sourceFilter, envFilter, searchQuery]);

  const maxUrlCount = Math.max(...stats.topUrls.map((u) => u.count), 1);
  const schedulerHealth = stats.scheduler;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium text-sm">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 animate-fade-up">
        <div>
          <h2 className="page-title text-lg sm:text-2xl md:text-3xl">{t('nav.errors')}</h2>
          <p className="page-subtitle text-[10px] sm:text-sm">
            {t('owner.errors.subtitle')}
          </p>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3 flex-wrap">
          {/* Time range */}
          <div className="flex gap-0.5 bg-white border border-gray-200 rounded-xl p-0.5 shadow-sm">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`px-2 sm:px-3 py-1 rounded-lg text-[10px] sm:text-xs font-medium transition-all ${
                  days === d
                    ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {formatDays(t, d)}
              </button>
            ))}
          </div>
          {/* Clearing is the only thing on this page that destroys anything, so
              both actions open the app's own dialog first. "Resolved" is the
              everyday one; "all" is deliberately the quieter, redder button. */}
          <button
            onClick={() => setClearTarget({ scope: 'resolved' })}
            className="px-2 sm:px-3 py-1.5 rounded-xl text-[10px] sm:text-xs font-medium text-gray-600 bg-white border border-gray-200 shadow-sm hover:bg-gray-50 transition-colors"
          >
            {t('owner.errors.clearResolved')}
          </button>
          <button
            onClick={() => setClearTarget({ scope: 'everything' })}
            className="px-2 sm:px-3 py-1.5 rounded-xl text-[10px] sm:text-xs font-medium text-red-600 bg-white border border-red-200 shadow-sm hover:bg-red-50 transition-colors"
          >
            {t('owner.errors.clearAll')}
          </button>
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label={t('common.refresh')}
            className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center text-gray-500 hover:text-gold-700 bg-white rounded-xl border border-gray-200 shadow-sm transition-colors disabled:opacity-50"
          >
            <IconRefresh className={refreshing ? 'animate-spin' : ''} width={14} height={14} />
          </button>
        </div>
      </div>

      {/* What the last clear actually did. A deletion that reports nothing reads
          as a broken button, especially when the list was already empty. */}
      {clearNote && (
        <p
          className={`text-[10px] sm:text-xs font-medium rounded-lg px-2.5 py-1.5 border animate-fade-up ${
            clearNote.ok
              ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
              : 'text-red-700 bg-red-50 border-red-200'
          }`}
        >
          {clearNote.text}
        </p>
      )}

      {/* Scheduler health — reminders and expiries are swept by one job that
          an external trigger owns in production. When the trigger dies, no
          error is filed anywhere (nothing threw), so this card has to say it
          out loud. Its labels now come from the dictionary like everything else
          on the page; the mode chip reads the API's own slug, so a mode this
          page has never heard of shows its slug instead of a wrong word. */}
      {schedulerHealth && (
        <div className="card p-3 sm:p-5 animate-fade-up">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-base sm:text-lg" aria-hidden>
                {!schedulerHealth.running ? '🔴' : schedulerHealth.lastError ? '🟠' : '🟢'}
              </span>
              <h3 className="section-title text-sm sm:text-base">
                {!schedulerHealth.running
                  ? t('owner.errors.scheduler.stopped')
                  : schedulerHealth.lastError
                    ? t('owner.errors.scheduler.runningFailed')
                    : t('owner.errors.scheduler.running')}
              </h3>
              <span className="badge-gray text-[10px] sm:text-xs px-2 py-0.5">
                {schedulerHealth.mode === 'external'
                  ? t('owner.errors.scheduler.modeExternal')
                  : t('owner.errors.scheduler.modeInProcess')}
              </span>
            </div>
            <p className="text-[10px] sm:text-xs text-gray-500">
              {t('owner.errors.scheduler.lastSuccess')}{' '}
              <span className="font-semibold text-gray-700">
                {schedulerHealth.lastSuccessAt
                  ? new Date(schedulerHealth.lastSuccessAt).toLocaleString(dateLocale, {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })
                  : t('owner.errors.scheduler.never')}
              </span>
            </p>
          </div>

          {schedulerHealth.mode === 'external' && schedulerHealth.externalRuns === 0 && (
            <p className="mt-2 text-[10px] sm:text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
              {t(
                schedulerHealth.watchdogRuns > 0
                  ? 'owner.errors.scheduler.staleExternalWatchdog'
                  : 'owner.errors.scheduler.staleExternal'
              )}
            </p>
          )}

          {schedulerHealth.lastError && (
            <p className="mt-2 text-[10px] sm:text-xs text-red-700">
              {t('owner.errors.scheduler.lastError')}{' '}
              <span className="font-mono">{schedulerHealth.lastError}</span>
            </p>
          )}

          <p className="mt-2 text-[10px] sm:text-xs text-gray-400">
            {t('owner.errors.scheduler.runs', {
              runs: schedulerHealth.runs,
              failures: schedulerHealth.failures,
            })}
          </p>
        </div>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-4">
        <StatCard value={stats.totalErrors} label={t('owner.errors.total')} tone="default" />
        <StatCard
          value={stats.bySeverity.fatal || 0}
          label={t('owner.errors.fatal')}
          tone="fatal"
        />
        <StatCard
          value={stats.bySeverity.error || 0}
          label={t('owner.errors.errors')}
          tone="error"
        />
        <StatCard
          value={stats.bySource?.backend ?? 0}
          label={t('owner.errors.serverFaults')}
          tone="rose"
        />
        <StatCard
          value={stats.affectedUsers}
          label={t('owner.errors.affectedUsers')}
          tone="emerald"
        />
      </div>

      {/* Timeline — always on screen, so a quiet 24h reads as "nothing went
          wrong", not as a chart that failed to load. */}
      <div className="card p-3 sm:p-5 animate-fade-up">
        <h3 className="section-title text-sm sm:text-base mb-2">{t('owner.errors.last24h')}</h3>
        {loading && stats.timeline.length === 0 ? (
          <div className="h-28 sm:h-36 animate-pulse rounded-lg bg-gray-100" aria-hidden />
        ) : (
          <TimelineChart buckets={stats.timeline} />
        )}
      </div>

      {/* Top errors + Most affected pages */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-6 items-start">
        {/* Top errors list */}
        <div className="lg:col-span-2 card animate-fade-up">
          <div className="px-3 sm:px-4 py-3 border-b border-gray-100">
            <div className="flex items-center justify-between gap-2 mb-1">
              {/* Active (default) vs resolved history — never mixed. */}
              <div className="flex gap-0.5 bg-gray-100 rounded-lg p-0.5">
                <button
                  onClick={() => { setListMode('active'); setExpandedIndex(null); }}
                  aria-pressed={listMode === 'active'}
                  className={`px-2.5 py-1 rounded text-[10px] sm:text-xs font-semibold transition-all ${
                    listMode === 'active'
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {t('owner.errors.active')} ({stats.activeGroupCount ?? stats.topErrors.length})
                </button>
                <button
                  onClick={() => { setListMode('resolved'); setExpandedIndex(null); }}
                  aria-pressed={listMode === 'resolved'}
                  className={`px-2.5 py-1 rounded text-[10px] sm:text-xs font-semibold transition-all ${
                    listMode === 'resolved'
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {t('owner.errors.resolved')} ({stats.resolvedGroupCount ?? (stats.resolvedTopErrors?.length || 0)})
                </button>
              </div>
              <span className="badge-gray text-[10px] sm:text-xs px-2 py-0.5">
                {filteredErrors.length}
              </span>
            </div>
            <p className="text-[10px] sm:text-xs text-gray-400 mb-2">
              {t('owner.errors.activeWindowNote', { window: formatWindow(t, stats.activeWindowMs) })}
            </p>
            <div className="flex items-center gap-2">
              {/* Search */}
              <div className="flex-1 relative">
                <IconSearch
                  width={14}
                  height={14}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('owner.errors.searchErrors')}
                  className="w-full pl-8 pr-3 py-1.5 text-xs sm:text-sm rounded-lg border border-gray-200 bg-gray-50 focus:bg-white focus:border-gold-400 focus:ring-1 focus:ring-gold-200 outline-none transition-all"
                />
              </div>
              {/* Severity filter */}
              <div className="flex gap-0.5 bg-gray-100 rounded-lg p-0.5 flex-shrink-0">
                <button
                  onClick={() => setSeverityFilter(null)}
                  className={`px-2 py-1 rounded text-[10px] sm:text-xs font-medium transition-all ${
                    severityFilter === null
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {t('owner.errors.all')}
                </button>
                {['fatal', 'error', 'warning'].map((s) => (
                  <button
                    key={s}
                    onClick={() => setSeverityFilter(severityFilter === s ? null : s)}
                    className={`px-2 py-1 rounded text-[10px] sm:text-xs font-medium transition-all ${
                      severityFilter === s
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full mr-1"
                      style={{ backgroundColor: SEVERITY_CONFIG[s]?.color }}
                    />
                    {t(SEVERITY_CONFIG[s]?.i18nKey ?? '')}
                  </button>
                ))}
              </div>
            </div>
            {/* Origin filter — the page itself, its requests, or the backend */}
            <div className="flex gap-0.5 bg-gray-100 rounded-lg p-0.5 mt-2 w-fit">
              <button
                onClick={() => setSourceFilter(null)}
                className={`px-2 py-1 rounded text-[10px] sm:text-xs font-medium transition-all ${
                  sourceFilter === null
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {t('owner.errors.all')}
              </button>
              {SOURCE_KEYS.map((s) => (
                <button
                  key={s}
                  onClick={() => setSourceFilter(sourceFilter === s ? null : s)}
                  className={`px-2 py-1 rounded text-[10px] sm:text-xs font-medium transition-all flex items-center gap-1 ${
                    sourceFilter === s
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <span
                    className="inline-block w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: SOURCE_CONFIG[s].dot }}
                  />
                  {t(SOURCE_CONFIG[s].i18nKey)}
                  <span className="text-gray-400">{stats.bySource?.[s] ?? 0}</span>
                </button>
              ))}
            </div>
            {/* Where it came from. Both servers write to this table, so most of
                this history is the owner's own machine — which is exactly what
                they need to know before deciding a fault is worth chasing. */}
            <div className="flex gap-0.5 bg-gray-100 rounded-lg p-0.5 mt-2 w-fit flex-wrap">
              <button
                onClick={() => setEnvFilter(null)}
                className={`px-2 py-1 rounded text-[10px] sm:text-xs font-medium transition-all ${
                  envFilter === null
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {t('owner.errors.all')}
              </button>
              {ENV_KEYS.map((e) => (
                <button
                  key={e}
                  onClick={() => setEnvFilter(envFilter === e ? null : e)}
                  className={`px-2 py-1 rounded text-[10px] sm:text-xs font-medium transition-all flex items-center gap-1 ${
                    envFilter === e
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <span
                    className="inline-block w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: ENV_CONFIG[e].dot }}
                  />
                  {t(ENV_CONFIG[e].i18nKey)}
                  <span className="text-gray-400">{stats.byEnvironment?.[e] ?? 0}</span>
                </button>
              ))}
            </div>
          </div>

          {filteredErrors.length === 0 ? (
            <div className="py-10 text-center">
              <span className="empty-icon w-12 h-12 sm:w-16 sm:h-16 mx-auto">
                <IconAlert width={20} height={20} />
              </span>
              <p className="text-gray-500 font-medium text-xs sm:text-sm mt-2">
                {listMode === 'resolved'
                  ? t('owner.errors.noResolved')
                  : stats.totalErrors === 0
                    ? t('owner.errors.noErrors')
                    : t('owner.errors.noResults')}
              </p>
            </div>
          ) : (
            <div>
              {filteredErrors.map((err, i) => (
                <ErrorRow
                  key={`${err.digest || err.message}-${i}`}
                  error={err}
                  expanded={expandedIndex === i}
                  onToggle={() => setExpandedIndex(expandedIndex === i ? null : i)}
                  onClearGroup={() =>
                    setClearTarget({
                      scope: 'group',
                      message: err.message,
                      digest: err.digest ?? null,
                      severity: err.severity,
                      source: err.source ?? null,
                      environment: err.environment ?? null,
                    })
                  }
                  resolved={listMode === 'resolved'}
                />
              ))}
            </div>
          )}
        </div>

        {/* Most affected pages */}
        <div className="card p-3 sm:p-5 animate-fade-up">
          <h3 className="section-title text-sm sm:text-base mb-2">{t('owner.errors.mostAffectedPages')}</h3>
          {stats.topUrls.length === 0 ? (
            <p className="text-gray-400 text-xs sm:text-sm py-4 text-center">{t('owner.errors.noData')}</p>
          ) : (
            <div>
              {stats.topUrls.map((u) => (
                <UrlRow key={u.url} url={u.url} count={u.count} max={maxUrlCount} />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* The gate in front of every deletion on this page. The scope is fixed
          when the target is set, so what the dialog describes is exactly what
          the request will remove. */}
      <ConfirmDialog
        open={clearTarget !== null}
        title={t('owner.errors.clearTitle')}
        message={
          clearTarget?.scope === 'everything'
            ? t('owner.errors.confirmClearAll')
            : clearTarget?.scope === 'group'
              ? t('owner.errors.confirmClearGroup', { message: clearTarget?.message ?? '' })
              : t('owner.errors.confirmClearResolved', {
                  window: formatWindow(t, stats.activeWindowMs),
                })
        }
        confirmLabel={t('common.delete')}
        danger
        busy={clearing}
        onConfirm={runClear}
        onCancel={() => setClearTarget(null)}
      />
    </div>
  );
}
