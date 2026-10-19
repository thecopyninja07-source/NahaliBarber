// frontend/src/app/owner/dashboard/page.tsx
// Owner Dashboard — Analytics Overview
//
// Layout rhythm (xl+):
//   [ period bar ]
//   [ 6 KPI tiles                                     ]
//   [ revenue trend (8)          | top services (4)   ]
//   [ barber performance (7)     | recent activity (5)]
//
// Colours come from the semantic tokens in globals.css
// (--surface-*, --hairline, --text-*, --viz-*) so the page reads
// correctly on both the warm-cream light theme and the navy dark theme.

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { formatMoney, formatAmount, currencySymbol } from '@/lib/money';
import { useRealtime } from '@/lib/useRealtime';
import { useTheme } from '@/lib/theme';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import {
  IconWallet,
  IconCalendar,
  IconUsers,
  IconScissors,
  IconTrendingUp,
  IconCheck,
  IconRefresh,
  IconStar,
  IconX,
} from '@/components/icons';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceDot,
} from 'recharts';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// Shared card chrome — hairline border, soft shadow, theme-aware surfaces.
const SURFACE =
  'rounded-2xl border border-[var(--hairline)] bg-[var(--surface-card)] shadow-[var(--shadow-card)]';

// One accent per data domain. Values are CSS variables so the whole ramp
// flips automatically between the light and navy themes. Cool hues only —
// deliberately no gold, so the accent never competes with the data.
const ACCENT = {
  blue: 'var(--viz-blue)',
  emerald: 'var(--viz-emerald)',
  amber: 'var(--viz-amber)',
  violet: 'var(--viz-violet)',
  sky: 'var(--viz-sky)',
  slate: 'var(--viz-slate)',
  rose: 'var(--viz-rose)',
};

// ============================================
// SECTION HEADER — shared card title block
// ============================================
const SectionHeader = ({ title, subtitle, right }: any) => (
  <div className="flex items-start justify-between gap-3">
    <div className="min-w-0">
      <h3 className="text-[15px] font-semibold tracking-tight text-[var(--text-strong)]">{title}</h3>
      {subtitle && <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">{subtitle}</p>}
    </div>
    {right}
  </div>
);

// ============================================
// HEADLINE METRICS — one divided instrument panel
//
// These six figures used to be six separate mini-cards: six borders, six
// shadows, six tinted icon badges repeating across the page, and a meter on
// every tile — including the three with no ratio to measure, so half the strip
// carried an empty grey track that meant nothing. The figure was the same size
// everywhere, and the caption above it repeated the same period label.
//
// One panel divided by hairlines reads as a single instrument instead of six
// competing cards, and each cell then carries only what it actually knows: a
// domain glyph, the figure, one derived fact, and a meter when — and only
// when — a real ratio exists. The unit is set smaller so the number itself
// carries the weight.
// ============================================
const MetricCell = ({ icon, value, unit, label, context, accent, ratio }: any) => {
  const Icon = icon;
  const hasRatio = ratio != null;

  return (
    <div className="flex min-h-[118px] flex-col bg-[var(--surface-card)] px-4 py-4 transition-colors duration-300 hover:bg-[var(--surface-raised)] sm:px-5">
      <div className="flex items-center gap-1.5">
        <Icon width={13} height={13} className="shrink-0" style={{ color: accent }} />
        <span className="truncate text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-faint)] sm:text-[10px] sm:tracking-[0.1em]">
          {label}
        </span>
      </div>

      <p className="mt-3 flex items-baseline gap-0.5 text-[27px] font-bold leading-none tracking-tight tabular-nums text-[var(--text-strong)]">
        {value}
        {unit && <span className="text-[15px] font-semibold text-[var(--text-muted)]">{unit}</span>}
      </p>

      <p
        className="mt-1.5 text-[11px] font-medium leading-snug"
        style={{ color: hasRatio ? accent : 'var(--text-muted)' }}
      >
        {context}
      </p>

      {/* Sits on the panel floor, and only where it measures something */}
      {hasRatio && (
        <div className="mt-auto pt-4">
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--surface-sunken)]">
            <div
              className="h-full rounded-full transition-all duration-1000 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{ width: `${Math.min(Math.max(ratio, 0), 100)}%`, background: accent }}
            />
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================
// REVENUE TREND — area chart
// ============================================
// Chart month labels are formatted through Intl with the active dateLocale,
// not a hardcoded English array — a French or Arabic console gets local month
// names like "sept." or "سبتمبر" on the same axis.

const RevenueChart = ({ data, labels, timeRange, viz }: any) => {
  const { t, dateLocale, locale } = useI18n();

  const chartData = (data || []).map((value: number, index: number) => {
    const raw = labels[index] || '';
    let name = raw;
    if (raw) {
      const d = new Date(raw + 'T00:00:00');
      name =
        timeRange === 'monthly'
          ? d.toLocaleDateString(dateLocale, { month: 'short' })
          : d.toLocaleDateString(dateLocale, { month: 'short', day: 'numeric' });
    }
    return { name, value };
  });

  const ChartTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null;
    return (
      <div
        className="rounded-xl px-3 py-2 shadow-lg backdrop-blur"
        style={{ background: viz.tipBg, border: `1px solid ${viz.tipBorder}` }}
      >
        <p className="text-[10px] font-semibold uppercase tracking-[0.1em]" style={{ color: viz.tipMuted }}>
          {label}
        </p>
        <p className="mt-0.5 text-sm font-bold tabular-nums" style={{ color: viz.tipText }}>
          {formatMoney(payload[0].value, locale)}
        </p>
      </div>
    );
  };

  // Highlight the strongest bucket — mirrors the "best day" callout.
  const peakIndex = chartData.reduce(
    (best: number, d: any, i: number) => (d.value > (chartData[best]?.value ?? -1) ? i : best),
    0
  );
  const peak = chartData.length > 1 && chartData[peakIndex]?.value > 0 ? chartData[peakIndex] : null;

  if (!chartData.length) {
    return (
      <div className="flex h-[260px] flex-col items-center justify-center gap-1">
        <p className="text-sm font-medium text-[var(--text-muted)]">{t('owner.noRevenue')}</p>
        <p className="text-xs text-[var(--text-faint)]">{t('owner.noRevenueSub')}</p>
      </div>
    );
  }

  return (
    <div className="mt-4 h-[260px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={chartData} margin={{ top: 18, right: 12, left: -18, bottom: 0 }}>
          <defs>
            <linearGradient id="ownerRevenueFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={viz.blue} stopOpacity={0.32} />
              <stop offset="100%" stopColor={viz.blue} stopOpacity={0} />
            </linearGradient>
          </defs>

          <CartesianGrid strokeDasharray="4 4" vertical={false} stroke={viz.grid} />
          <XAxis
            dataKey="name"
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11, fill: viz.axis }}
            dy={8}
            interval="preserveStartEnd"
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11, fill: viz.axis }}
            tickFormatter={(v) => formatAmount(v)}
            width={52}
          />
          <Tooltip content={<ChartTooltip />} cursor={{ stroke: viz.grid, strokeWidth: 1 }} />
          <Area
            type="monotone"
            dataKey="value"
            stroke={viz.blue}
            strokeWidth={2.5}
            fill="url(#ownerRevenueFill)"
            activeDot={{ r: 5, strokeWidth: 2, stroke: viz.dotRing, fill: viz.blue }}
          />
          {peak && (
            <ReferenceDot
              x={peak.name}
              y={peak.value}
              r={4}
              fill={viz.blue}
              stroke={viz.dotRing}
              strokeWidth={2}
            />
          )}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
};

// ============================================
// BARBER PERFORMANCE CARD
// ============================================
const BarberCard = ({ barber, index = 0 }: any) => {
  const { t, locale } = useI18n();
  const [imageError, setImageError] = useState(false);

  const appointments = barber.appointments || 0;
  const completed = barber.completed || 0;
  const rate = appointments > 0 ? Math.round((completed / appointments) * 100) : 0;
  const rating = Number(barber.rating || 0);

  const getAvatarUrl = () => {
    if (!barber.avatar_url) return null;
    if (barber.avatar_url.startsWith('http://') || barber.avatar_url.startsWith('https://')) return barber.avatar_url;
    return `${API_URL}${barber.avatar_url}`;
  };
  const avatarUrl = getAvatarUrl();
  const showImage = avatarUrl && !imageError;

  // Performance tier — drives the accent used everywhere on the card.
  const tier =
    rate >= 80
      ? { accent: ACCENT.emerald, label: 'Top Performer' }
      : rate >= 50
        ? { accent: ACCENT.blue, label: 'On Track' }
        : { accent: ACCENT.amber, label: 'Needs Attention' };

  const stats = [
    { label: t('owner.appointments'), value: String(appointments) },
    { label: t('owner.done'), value: String(completed) },
    { label: t('owner.revenue'), value: formatMoney(barber.revenue, locale) },
  ];

  return (
    <div className={`${SURFACE} relative overflow-hidden px-4 py-4 transition-colors duration-300`}>
      {/* Tier accent rail */}
      <span
        className="absolute inset-y-3 start-0 w-[3px] rounded-full"
        style={{ background: tier.accent, opacity: 0.85 }}
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 ps-3">
        {/* Rank + identity.
            min-w-[11rem], not min-w-0: the stats columns are shrink-0 and are
            wide enough on a phone to eat the whole row, which left the name
            truncated to "A…" and crushed the rating stars to 0px (they carry
            max-width:100% from the global media reset, so they collapse in a
            container narrower than themselves). A real minimum makes the row
            wrap the stats onto their own line instead of squeezing this one. */}
        <div className="flex min-w-[11rem] flex-1 items-center gap-3">
          <span
            className="hidden w-4 shrink-0 text-center font-display text-base font-bold tabular-nums sm:block"
            style={{ color: index === 0 ? tier.accent : 'var(--text-faint)' }}
          >
            {index + 1}
          </span>

          <div className="relative shrink-0">
            <div
              className="h-11 w-11 overflow-hidden rounded-full"
              style={{ boxShadow: `0 0 0 2px ${tier.accent}66` }}
            >
              {showImage ? (
                <img
                  src={avatarUrl}
                  alt={barber.name}
                  className="h-full w-full object-cover"
                  onError={() => setImageError(true)}
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center bg-[var(--surface-raised)] text-sm font-bold text-[var(--text-body)]">
                  {barber.name?.charAt(0)?.toUpperCase() || '?'}
                </span>
              )}
            </div>
            <span
              className="absolute -end-0.5 -bottom-0.5 h-3 w-3 rounded-full bg-emerald-500"
              style={{ boxShadow: '0 0 0 2px var(--surface-card)' }}
            />
          </div>

          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[var(--text-strong)]">{barber.name}</p>
            <div className="mt-0.5 flex items-center gap-1.5">
              <span className="flex shrink-0 items-center gap-0.5">
                {[1, 2, 3, 4, 5].map((s) => (
                  <IconStar
                    key={s}
                    width={11}
                    height={11}
                    // No extra opacity on the empty stars: at 0.45 they
                    // composited to 2.1:1 in dark mode and 1.6:1 in light —
                    // below the 3:1 guideline — so a barber with no reviews
                    // looked like he had no rating row at all. The faint token
                    // already reads as "empty" on both themes.
                    style={{ color: s <= Math.round(rating) ? tier.accent : 'var(--text-faint)' }}
                  />
                ))}
              </span>
              <span className="text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
                {rating.toFixed(1)}
              </span>
            </div>
          </div>
        </div>

        {/* Data columns.
            Below sm they take a full line of their own (which is what makes
            room for the name and stars above) and divide it evenly; from sm up
            they sit inline exactly as before. */}
        <div className="flex w-full items-center justify-between sm:w-auto sm:shrink-0">
          {stats.map((s, i) => (
            <div
              key={s.label}
              className={`flex-1 px-3 text-center sm:flex-none sm:px-4 ${i > 0 ? 'border-s border-[var(--hairline)]' : ''}`}
            >
              <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-[var(--text-faint)]">
                {s.label}
              </p>
              <p className="mt-1 text-lg font-bold leading-none tabular-nums text-[var(--text-strong)]">
                {s.value}
              </p>
            </div>
          ))}
        </div>

        {/* Tier badge. ms-auto keeps it at the end of its line when the row has
            wrapped (narrow cards), and is a no-op while everything fits. */}
        <span
          className="ms-auto hidden shrink-0 rounded-full px-2.5 py-1 text-[9px] font-bold uppercase tracking-[0.12em] lg:inline-block"
          style={{
            color: tier.accent,
            border: `1px solid ${tier.accent}`,
            opacity: 0.9,
          }}
        >
          {tier.label}
        </span>
      </div>

      {/* Completion rate */}
      <div className="mt-4 flex items-center gap-3 ps-3">
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--text-faint)]">
          {t('owner.completionRate')}
        </span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-sunken)]">
          <div
            className="h-full rounded-full transition-all duration-1000 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{ width: `${rate}%`, background: tier.accent }}
          />
        </div>
        <span className="shrink-0 text-xs font-bold tabular-nums" style={{ color: tier.accent }}>
          {rate}%
        </span>
      </div>
    </div>
  );
};

// ============================================
// RECENT ACTIVITY ROW
// ============================================
const STATUS_ACCENT: Record<string, string> = {
  completed: ACCENT.emerald,
  confirmed: ACCENT.blue,
  pending: ACCENT.amber,
  cancelled: ACCENT.rose,
};

// The appointment status the API sends, resolved through the shared `status.*`
// words. This used to build a dictionary key out of the slug — 'owner.' plus
// the status — so a status the owner dictionary did not carry, `no_show` for
// one, printed the raw key ('owner.no_show') into the activity list. An
// unmapped slug now shows itself instead of a key that means nothing.
const STATUS_KEYS: Record<string, string> = {
  pending: 'status.pending',
  confirmed: 'status.confirmed',
  completed: 'status.completed',
  cancelled: 'status.cancelled',
  no_show: 'status.no_show',
};

const ActivityRow = ({ activity }: any) => {
  const { t, dateLocale } = useI18n();
  const accent = STATUS_ACCENT[activity.status] || ACCENT.sky;
  const statusLabel = STATUS_KEYS[activity.status]
    ? t(STATUS_KEYS[activity.status])
    : activity.status;

  const when = (() => {
    // `date` arrives either as "YYYY-MM-DD" or as a full ISO string (pg maps
    // DATE columns to a JS Date), and `time` may carry seconds — normalise both.
    const rawDate = activity.date ? String(activity.date) : '';
    const hhmm = (activity.time || '').slice(0, 5);
    if (!rawDate) return hhmm;

    const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? `${rawDate}T00:00:00` : rawDate);
    if (Number.isNaN(parsed.getTime())) return hhmm || rawDate.slice(0, 10);

    const day = parsed.toLocaleDateString(dateLocale, { month: 'short', day: 'numeric' });
    return hhmm ? `${day} · ${hhmm}` : day;
  })();

  return (
    <div className="flex items-center gap-3 border-b border-[var(--hairline)] py-3 last:border-b-0">
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold"
        style={{ background: accent, color: 'var(--on-accent)' }}
      >
        {activity.client_name?.charAt(0)?.toUpperCase() || '?'}
      </span>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-[var(--text-strong)]">
          {activity.client_name || t('barber.dashboard.unknown')}
        </p>
        <p className="truncate text-xs text-[var(--text-muted)]">
          {activity.service_name}
          {activity.barber_name ? ` · ${activity.barber_name}` : ''}
        </p>
      </div>

      <div className="shrink-0 text-end">
        <span
          className="inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize"
          style={{ color: accent, border: `1px solid ${accent}`, opacity: 0.95 }}
        >
          {statusLabel}
        </span>
        <p className="mt-1 text-[10px] tabular-nums text-[var(--text-faint)]">{when}</p>
      </div>
    </div>
  );
};

// ============================================
// TOP SERVICE ROW
// ============================================
const TopServiceRow = ({ service, index, total }: any) => {
  const { locale } = useI18n();
  const pct = total > 0 ? (service.count / total) * 100 : 0;

  return (
    <div className="flex items-center gap-3">
      <span className="w-4 shrink-0 text-center font-display text-sm font-bold tabular-nums text-[var(--text-faint)]">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate text-[13px] font-medium text-[var(--text-strong)]">
            {service.service_name}
          </span>
          <span className="shrink-0 text-[13px] font-bold tabular-nums text-[var(--text-strong)]">
            {service.count}
          </span>
        </div>
        <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-sunken)]">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{ width: `${Math.min(pct, 100)}%`, background: ACCENT.blue }}
          />
        </div>
      </div>
      <span className="w-16 shrink-0 text-end text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
        {formatMoney(service.revenue, locale)}
      </span>
    </div>
  );
};

// ============================================
// MAIN DASHBOARD
// ============================================
export default function OwnerDashboardPage() {
  const { t, dateLocale, locale } = useI18n();
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [timeRange, setTimeRange] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [analytics, setAnalytics] = useState<any>({
    revenue: { total: 0, chart: [] },
    appointments: { total: 0, completed: 0, pending: 0, confirmed: 0, cancelled: 0 },
    clients: { total: 0 },
    barbers: { total: 0, performance: [] },
    occupancy: 0,
    topServices: [],
    recentActivity: [],
  });

  const fetchAnalytics = useCallback(
    async (period: string, silent = false) => {
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          router.push('/login');
          return;
        }

        if (!silent) setLoading(true);

        const response = await fetchWithRetry(`${API_URL}/api/v1/owner/analytics?period=${period}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });

        const data = await response.json();
        if (data.success) {
          setAnalytics(data.data);
        } else {
          console.error('❌ Analytics error:', data.error);
        }
      } catch (error) {
        console.error('❌ Error fetching analytics:', error);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [router]
  );

  useEffect(() => {
    fetchAnalytics(timeRange);
  }, [timeRange, fetchAnalytics]);

  // ⚡ Real-time: stats update instantly when appointments change — and the
  // barber/client counts when a user is created/updated/deleted.
  useRealtime(['appointment:changed', 'users:changed'], () => fetchAnalytics(timeRange, true), { pollMs: 120000 });

  const handleRefresh = () => {
    setRefreshing(true);
    fetchAnalytics(timeRange);
  };

  // ── Derived data ────────────────────────────────────────────────
  const stats = analytics;
  const chartData = (stats.revenue?.chart || []).map((item: any) => item.revenue || 0);
  const chartLabels = (stats.revenue?.chart || []).map((item: any) => item.date || '');
  const barberPerformance = stats.barbers?.performance || [];
  const topServices = stats.topServices || [];
  const recentActivity = stats.recentActivity || [];
  const totalServicesCount = topServices.reduce((sum: number, s: any) => sum + (s.count || 0), 0);

  const appointmentsTotal = stats.appointments?.total || 0;
  const appointmentsCompleted = stats.appointments?.completed || 0;
  const completionRate = appointmentsTotal > 0 ? Math.round((appointmentsCompleted / appointmentsTotal) * 100) : 0;

  // Honest, derived chart context instead of a fabricated trend %.
  const nonZeroBuckets = chartData.filter((v: number) => v > 0);
  const chartAvg = nonZeroBuckets.length
    ? Math.round(nonZeroBuckets.reduce((a: number, b: number) => a + b, 0) / nonZeroBuckets.length)
    : 0;
  const chartPeak = chartData.length ? Math.max(...chartData) : 0;

  const rangeLabel =
    timeRange === 'daily'
      ? t('owner.last7Days')
      : timeRange === 'weekly'
        ? t('owner.last4Weeks')
        : t('owner.janToDec');
  const kpiLabel =
    timeRange === 'daily' ? t('owner.today') : timeRange === 'weekly' ? t('owner.thisWeek') : t('owner.thisMonth');

  // Chart colours resolved in JS — Recharts needs real values for SVG attrs.
  const dark = resolvedTheme === 'dark';
  const viz = dark
    ? {
        blue: '#60a5fa',
        grid: 'rgba(148,163,184,0.12)',
        axis: '#7d8aad',
        dotRing: '#111728',
        tipBg: 'rgba(17,23,40,0.97)',
        tipBorder: 'rgba(148,163,184,0.22)',
        tipText: '#f5f7ff',
        tipMuted: '#8b97b8',
      }
    : {
        blue: '#2563eb',
        grid: 'rgba(28,26,22,0.08)',
        axis: '#8a877e',
        dotRing: '#ffffff',
        tipBg: '#ffffff',
        tipBorder: 'rgba(28,26,22,0.1)',
        tipText: '#1c1a16',
        tipMuted: '#6b6860',
      };

  // `context` is a derived fact, never a fabricated trend: a ratio is only
  // passed where the two figures it compares are both real. The three
  // count-only metrics deliberately carry no meter at all.
  const kpis = [
    {
      icon: IconWallet,
      value: (stats.revenue?.total || 0).toLocaleString(dateLocale, { maximumFractionDigits: 0 }),
      unit: currencySymbol(locale),
      label: t('owner.revenue'),
      context: kpiLabel,
      accent: ACCENT.blue,
    },
    {
      icon: IconCalendar,
      value: String(appointmentsTotal),
      label: t('owner.appointments'),
      context: `${appointmentsCompleted} ${t('owner.done').toLowerCase()}`,
      accent: ACCENT.violet,
    },
    {
      icon: IconCheck,
      value: String(appointmentsCompleted),
      label: t('owner.completed'),
      context: `${completionRate}% ${t('owner.completionRate').toLowerCase()}`,
      accent: ACCENT.emerald,
      ratio: completionRate,
    },
    {
      icon: IconTrendingUp,
      value: String(stats.occupancy || 0),
      unit: '%',
      label: t('owner.occupancy'),
      context: kpiLabel,
      accent: ACCENT.amber,
      ratio: stats.occupancy || 0,
    },
    {
      icon: IconScissors,
      value: String(stats.barbers?.total || 0),
      label: t('owner.barbers'),
      context: t('owner.active'),
      accent: ACCENT.slate,
    },
    {
      icon: IconUsers,
      value: String(stats.clients?.total || 0),
      label: t('owner.clients'),
      // The route counts every client in the table, not this period's — so the
      // caption says "Total" rather than repeating the period label.
      context: t('owner.total'),
      accent: ACCENT.sky,
    },
  ];

  if (loading) {
    return (
      <div className="flex h-96 items-center justify-center">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-[3px] border-[var(--hairline-strong)] border-t-[var(--viz-blue)]" />
          <p className="mt-4 text-sm font-medium text-[var(--text-muted)]">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* ── Period bar ──────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 animate-fade-up">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2 w-2">
            <span
              className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60"
              style={{ background: ACCENT.emerald }}
            />
            <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: ACCENT.emerald }} />
          </span>
          <p className="text-sm text-[var(--text-muted)]">
            {t('owner.businessOverview')} ·{' '}
            <span className="font-semibold text-[var(--text-body)]">{kpiLabel}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-0.5 rounded-xl border border-[var(--hairline)] p-0.5"
            style={{ background: 'var(--surface-sunken)' }}
          >
            {(['daily', 'weekly', 'monthly'] as const).map((range) => {
              const active = timeRange === range;
              return (
                <button
                  key={range}
                  onClick={() => setTimeRange(range)}
                  className="rounded-[10px] px-2.5 py-1.5 text-xs font-semibold transition-all duration-200 sm:px-3.5"
                  style={
                    active
                      ? {
                          background: 'var(--grad-primary)',
                          color: 'var(--on-accent)',
                          boxShadow: 'var(--shadow-primary)',
                        }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  {range === 'daily' && t('owner.daily')}
                  {range === 'weekly' && t('owner.weekly')}
                  {range === 'monthly' && t('owner.monthly')}
                </button>
              );
            })}
          </div>

          <button
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label={t('common.refresh')}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--hairline)] text-[var(--text-muted)] transition-colors hover:text-[var(--text-strong)] disabled:opacity-50"
            style={{ background: 'var(--surface-card)' }}
          >
            <IconRefresh className={refreshing ? 'animate-spin' : ''} width={14} height={14} />
          </button>
        </div>
      </div>

      {/* ── Headline metrics — one divided panel ──────────────────
          The hairline grid (gap-px over a hairline background) draws every
          divider with a single background, and 6 divides evenly by 2, 3 and 6
          so no trailing band can show at any breakpoint. */}
      <section className={`${SURFACE} animate-fade-up overflow-hidden`}>
        <div className="grid grid-cols-2 gap-px bg-[var(--hairline)] sm:grid-cols-3 xl:grid-cols-6">
          {kpis.map((kpi) => (
            <MetricCell key={kpi.label} {...kpi} />
          ))}
        </div>
      </section>

      {/* ── Revenue trend + top services ────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className={`${SURFACE} animate-fade-up p-4 sm:p-5 xl:col-span-8`}>
          <SectionHeader
            title={t('owner.revenueTrend')}
            subtitle={rangeLabel}
            right={
              <div className="flex items-center gap-5 text-end">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--text-faint)]">
                    {t('owner.totalRevenue')}
                  </p>
                  <p className="mt-0.5 text-xl font-bold leading-none tabular-nums text-[var(--text-strong)]">
                    {formatMoney(stats.revenue?.total, locale)}
                  </p>
                </div>
                <div className="hidden sm:block">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--text-faint)]">
                    {t('owner.more')}
                  </p>
                  <p className="mt-0.5 text-xl font-bold leading-none tabular-nums" style={{ color: ACCENT.blue }}>
                    {formatMoney(chartPeak, locale)}
                  </p>
                </div>
              </div>
            }
          />

          <RevenueChart data={chartData} labels={chartLabels} timeRange={timeRange} viz={viz} />

          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-[var(--hairline)] pt-3">
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: ACCENT.blue }} />
              {rangeLabel}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {t('owner.done')}:{' '}
              <span className="font-semibold tabular-nums text-[var(--text-body)]">{chartData.length}</span>
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              Ø <span className="font-semibold tabular-nums text-[var(--text-body)]">{formatMoney(chartAvg, locale)}</span>
            </span>
          </div>
        </section>

        <section className={`${SURFACE} animate-fade-up p-4 sm:p-5 xl:col-span-4`}>
          <SectionHeader title={t('owner.topServices')} subtitle={t('owner.mostBooked')} />

          {topServices.length > 0 ? (
            <div className="mt-5 space-y-4">
              {topServices.map((service: any, index: number) => (
                <TopServiceRow
                  key={`${service.service_name}-${index}`}
                  service={service}
                  index={index}
                  total={totalServicesCount || 1}
                />
              ))}
            </div>
          ) : (
            <div className="flex h-[220px] flex-col items-center justify-center gap-1">
              <span
                className="mb-1 flex h-10 w-10 items-center justify-center rounded-xl"
                style={{ background: 'var(--surface-sunken)', color: 'var(--text-faint)' }}
              >
                <IconX width={16} height={16} />
              </span>
              <p className="text-sm font-medium text-[var(--text-muted)]">{t('owner.noRevenue')}</p>
            </div>
          )}
        </section>
      </div>

      {/* ── Barber performance + recent activity ────────────────── */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className="animate-fade-up xl:col-span-7">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-semibold tracking-tight text-[var(--text-strong)]">
                {t('owner.barberPerformance')}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{kpiLabel}</p>
            </div>
            <span className="rounded-full border border-[var(--hairline)] px-2.5 py-1 text-[10px] font-semibold tabular-nums text-[var(--text-muted)]">
              {barberPerformance.length}
            </span>
          </div>

          {barberPerformance.length > 0 ? (
            <div className="space-y-3">
              {barberPerformance.map((barber: any, index: number) => (
                <BarberCard key={barber.id} barber={barber} index={index} />
              ))}
            </div>
          ) : (
            <div className={`${SURFACE} p-10 text-center`}>
              <p className="text-sm font-medium text-[var(--text-muted)]">{t('owner.noBarberPerf')}</p>
            </div>
          )}
        </section>

        <section className={`${SURFACE} animate-fade-up p-4 sm:p-5 xl:col-span-5`}>
          <SectionHeader
            title={t('owner.recentActivity')}
            subtitle={t('owner.latestAppointments')}
            right={
              recentActivity.length > 0 ? (
                <span className="shrink-0 rounded-full border border-[var(--hairline)] px-2.5 py-1 text-[10px] font-semibold tabular-nums text-[var(--text-muted)]">
                  {recentActivity.length}
                </span>
              ) : null
            }
          />

          {recentActivity.length > 0 ? (
            <div className="mt-3">
              {recentActivity.map((activity: any, index: number) => (
                <ActivityRow key={activity.id || index} activity={activity} />
              ))}
            </div>
          ) : (
            <div className="flex h-[220px] flex-col items-center justify-center gap-1">
              <p className="text-sm font-medium text-[var(--text-muted)]">{t('owner.noActivity')}</p>
              <p className="text-xs text-[var(--text-faint)]">{t('owner.latestAppointments')}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
