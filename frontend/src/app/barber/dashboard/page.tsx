// frontend/src/app/barber/dashboard/page.tsx
// Barber Dashboard — Overview with stats, appointments, revenue chart, and reviews

'use client';

import { useState, useEffect, useCallback, useId, useRef } from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ReferenceDot,
} from 'recharts';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import { useRealtime } from '@/lib/useRealtime';
import {
  IconCalendar,
  IconCalendarTime,
  IconWallet,
  IconStar,
  IconRefresh,
  IconClock,
  IconScissors,
  IconUser,
  IconUsers,
  IconX,
  IconShield,
  IconPhone,
} from '@/components/icons';
import { localTodayStr } from '@/lib/dates';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { writeRequest } from '@/lib/writeFeedback';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// Which action the user is performing, so a refusal can name it instead of
// saying "something went wrong".
const STATUS_ACTION: Record<string, string> = {
  completed: 'write.act.complete',
  cancelled: 'write.act.cancel',
  no_show: 'write.act.noShow',
};

// ── Barber theme palette (shared with settings/calendar) ──
const dark = {
  bg: '#080e0b',
  card: 'linear-gradient(165deg, rgba(24,38,30,0.95) 0%, rgba(14,22,17,0.98) 50%, rgba(10,18,14,1) 100%)',
  cardBorder: 'rgba(16,185,129,0.1)',
  cardHoverBorder: 'rgba(16,185,129,0.25)',
  surface: '#0f1a14',
  surfaceAlt: '#0b1510',
  text: '#e8f5ee',
  textSecondary: '#8aab9c',
  textMuted: '#4a6b5a',
  accent: '#10b981',
  accentLight: '#34d399',
  accentDark: '#059669',
  accentSubtle: 'rgba(16,185,129,0.06)',
  accentBorder: 'rgba(16,185,129,0.12)',
  red: '#ef4444',
  shadow: '0 1px 1px rgba(0,0,0,0.2), 0 4px 12px rgba(0,0,0,0.15), 0 16px 48px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.04)',
  ringBg: 'rgba(16,185,129,0.07)',
  trackColor: '#1a2820',
  chartGrid: '#1e2e25',
  chartText: '#5a7a68',
};
const light = {
  bg: '#f4f7f5',
  card: '#ffffff',
  cardBorder: 'rgba(5,150,105,0.1)',
  cardHoverBorder: 'rgba(5,150,105,0.25)',
  surface: '#f0f5f2',
  surfaceAlt: '#e8f0eb',
  text: '#1a2e23',
  textSecondary: '#4a6b5a',
  textMuted: '#7a9988',
  accent: '#059669',
  accentLight: '#10b981',
  accentDark: '#047857',
  accentSubtle: 'rgba(5,150,105,0.06)',
  accentBorder: 'rgba(5,150,105,0.15)',
  red: '#dc2626',
  shadow: '0 1px 3px rgba(0,0,0,0.04), 0 4px 16px rgba(0,0,0,0.06)',
  ringBg: 'rgba(5,150,105,0.08)',
  trackColor: '#e5e7eb',
  chartGrid: '#d1d5db',
  chartText: '#9ca3af',
};

// ============================================
// CHART CHROME — one accent, both consoles
// ============================================
// The revenue charts are built on recharts now, the library the owner console
// already uses, so the two consoles finally look like one product instead of a
// hand-rolled SVG next to a real chart.
//
// The old charts coloured every point and bar by its own value on a five-hue
// ramp (red → orange → yellow → blue → purple). On a single card that reads as
// five unrelated data series, and not one of those colours belongs to this
// brand. One accent, one grid, one tooltip — that is a chart.
//
// Values live here rather than inside the chart so the same component renders
// correctly on the green-charcoal canvas and on a white card.
const CHART_THEME = {
  dark: {
    accent: '#34d399',
    accentDeep: '#10b981',
    fillTop: 'rgba(52, 211, 153, 0.34)',
    fillBottom: 'rgba(52, 211, 153, 0)',
    grid: 'rgba(148, 180, 163, 0.12)',
    axis: '#71857a',
    dotRing: '#0f1a14',
    barFill: 'url(#barberBarFill)',
    tipBg: 'rgba(15, 26, 20, 0.97)',
    tipBorder: 'rgba(148, 180, 163, 0.22)',
    tipText: '#f1f6f3',
    tipMuted: '#8b9c93',
  },
  light: {
    accent: '#059669',
    accentDeep: '#047857',
    fillTop: 'rgba(5, 150, 105, 0.26)',
    fillBottom: 'rgba(5, 150, 105, 0)',
    grid: 'rgba(28, 26, 22, 0.08)',
    axis: '#7a9988',
    dotRing: '#ffffff',
    barFill: 'url(#barberBarFill)',
    tipBg: '#ffffff',
    tipBorder: 'rgba(28, 26, 22, 0.1)',
    tipText: '#1a2e23',
    tipMuted: '#4a6b5a',
  },
};

/**
 * Progress stays emerald at every value — one source for the ring, the bar
 * and the printed figure, so the three can never disagree again.
 *
 * It used to be coloured by percentage (red → amber → sky → green), which
 * asks the number to carry a judgement it cannot support: "completion" only
 * reaches 100% at closing time, so an amber ring at 11am is scolding a
 * barber for a day that has barely started. The arc's length already says
 * how far along the day is, and the card's figure says it in numbers.
 */
const PROGRESS_TRACK = { from: '#10b981', via: '#34d399', to: '#6ee7b7' };
const PROGRESS_BAR = { from: '#10b981', to: '#34d399' };

// ── Shared card wrapper ──
const Card = ({ children, className = '', T, style }: { children: React.ReactNode; className?: string; T: typeof dark; style?: React.CSSProperties }) => (
  <div className={className} style={{ background: T.card, border: `1px solid ${T.cardBorder}`, borderRadius: '16px', boxShadow: T.shadow, transition: 'all 0.3s', position: 'relative', overflow: 'hidden', ...style }}>
    {/* Glass highlight for dark mode */}
    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '1px', background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.06) 30%, rgba(255,255,255,0.08) 50%, rgba(255,255,255,0.06) 70%, transparent)', pointerEvents: 'none' }} />
    {children}
  </div>
);

// ── Section icon badge ──
const SectionIcon = ({ icon: Icon, T }: { icon: any; T: typeof dark }) => (
  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: T.accentSubtle, border: `1px solid ${T.accentBorder}` }}>
    <Icon width={17} height={17} style={{ color: T.accentLight }} />
  </div>
);

// ============================================
// STAR DISPLAY
// ============================================
const StarDisplay = ({ rating }: { rating: number }) => {
  const fullStars = Math.floor(rating);
  const hasHalfStar = rating % 1 >= 0.5;
  const emptyStars = 5 - fullStars - (hasHalfStar ? 1 : 0);

  return (
    <span className="flex items-center gap-0.5">
      {[...Array(fullStars)].map((_, i) => (
        <IconStar key={`full-${i}`} className="text-amber-400" width={15} height={15} />
      ))}
      {hasHalfStar && <IconStar className="text-amber-400" width={15} height={15} />}
      {[...Array(emptyStars)].map((_, i) => (
        <IconStar key={`empty-${i}`} className="text-gray-300" width={15} height={15} />
      ))}
    </span>
  );
};

// ============================================
// PROGRESS RING (COMPACT for side-by-side layout)
// ============================================
const ProgressRing = ({ pct, size = 110, stroke = 10 }: { pct: number; size?: number; stroke?: number }) => {
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const off = circ - (pct / 100) * circ;
  // `useId` rather than Math.random(): these ids are referenced by `url(#…)`
  // in the same tree, so a fresh id on every render rewrote both the <defs>
  // and everything pointing at them.
  const uid = useId();
  const gradId = `ring-grad-${uid}`;
  const glowId = `ring-glow-${uid}`;

  const ringColor = PROGRESS_TRACK;

  const mainColor = ringColor.from;

  const arcAngle = pct > 0 ? ((pct / 100) * 360 - 90) * (Math.PI / 180) : 0;
  const dotX = size / 2 + r * Math.cos(arcAngle);
  const dotY = size / 2 + r * Math.sin(arcAngle);

  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
      <div className="absolute inset-0 rounded-full" style={{ background: `radial-gradient(circle at 50% 40%, ${mainColor}25 0%, ${mainColor}08 40%, transparent 70%)` }} />
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={ringColor.from} />
            <stop offset="50%" stopColor={ringColor.via} />
            <stop offset="100%" stopColor={ringColor.to} />
          </linearGradient>
          <filter id={glowId}>
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="#e5e7eb" strokeWidth={stroke} className="dark:stroke-[#2a3a32]" />
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={ringColor.from} strokeWidth={stroke + 4} strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={off} opacity="0.12" filter={`url(#${glowId})`} />
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={`url(#${gradId})`} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={off}
          style={{ transition: 'stroke-dashoffset 1.4s cubic-bezier(0.4,0,0.2,1)' }} />
        {pct > 0 && (
          <circle cx={dotX} cy={dotY} r={stroke / 2 + 2} fill="white" stroke={ringColor.from} strokeWidth={2} filter={`url(#${glowId})`} />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-extrabold leading-none" style={{ color: mainColor, letterSpacing: '-0.04em' }}>
          {Math.round(pct)}%
        </span>
      </div>
    </div>
  );
};

// ============================================
// PROGRESS CARD (Ring left, compact stats right/bottom)
// ============================================
const ProgressCard = ({ completed, total, revenue, availableSlots }: any) => {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  // The rate the subtitle promises: completed over today's bookings. It used
  // to divide by `completed + free slots`, which folded a fabricated 20-slot
  // day into the denominator, so the ring could read 29% while the card's own
  // tiles said 5 of 9.
  const pct = (total || 0) > 0 ? ((completed || 0) / total) * 100 : 0;

  return (
    <Card className="relative overflow-hidden p-4 sm:p-5 animate-fade-up" T={T}>
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-sm font-semibold" style={{ color: T.accentLight }}>{t('barber.todaysProgress')}</p>
          <p className="text-[10px] mt-0.5" style={{ color: T.textMuted }}>{t('barber.progressSub')}</p>
        </div>
        {/* The count, not a second percentage: the ring already states the
            rate, and printing it twice made the card read like a mistake. */}
        <span className="text-sm font-bold tabular-nums" style={{ color: PROGRESS_TRACK.from }}>
          {completed || 0}<span className="font-medium" style={{ color: T.textMuted }}> / {total || 0}</span>
        </span>
      </div>
      {/* Ring centered on mobile, left on desktop */}
      <div className="flex flex-col items-center sm:flex-row sm:items-center sm:gap-5">
        <ProgressRing pct={pct} size={110} stroke={10} />
        <div className="flex-1 w-full">
          <div className="h-1.5 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden mb-4">
            <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(pct, 100)}%`, background: `linear-gradient(to right, ${PROGRESS_BAR.from}, ${PROGRESS_BAR.to})` }} />
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { val: total, label: t('barber.total'), color: 'text-gray-800 dark:text-gray-100' },
              { val: completed, label: t('barber.completed'), color: 'text-emerald-600 dark:text-emerald-400' },
              { val: `${revenue}€`, label: t('barber.revenue'), color: 'text-emerald-500 dark:text-emerald-300' },
            ].map((s, i) => (
              <div key={i} className="rounded-xl py-2 px-1 text-center bg-emerald-100/60 dark:bg-emerald-500/[0.06]">
                <p className={`text-sm sm:text-lg font-bold leading-none ${s.color}`}>{s.val}</p>
                <p className="text-[8px] sm:text-[9px] uppercase tracking-wider text-gray-500 dark:text-gray-400 mt-1">{s.label}</p>
              </div>
            ))}
          </div>
          <div className="mt-2 text-center">
            <span className="text-[10px] text-gray-400">{availableSlots} {t('barber.slots')}</span>
          </div>
        </div>
      </div>
    </Card>
  );
};

// ============================================
// REVIEW STATS CARD (Stars left, stats right)
// ============================================
const ReviewStatsCard = ({ stats, onViewAll }: any) => {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  // Falsy rather than `=== 0`: a stats payload that simply omits the count used
  // to fall through this guard and then throw on `averageRating.toFixed`, which
  // took the whole dashboard down to the error page. Missing data is an empty
  // state, never a crash.
  if (!stats?.totalReviews) {
    return (
      <div className="card p-4 sm:p-5 animate-fade-up">
        <div className="flex items-center justify-between mb-4">
          <p className="text-sm font-semibold text-gray-500">{t('barber.yourRatings')}</p>
          <span className="badge-gray">{t('barber.noReviews')}</span>
        </div>
        <div className="text-center py-6 text-gray-400">
          <span className="empty-icon"><IconStar width={26} height={26} /></span>
          <p className="text-sm font-medium text-gray-600 mt-2">{t('barber.noReviews')}</p>
        </div>
      </div>
    );
  }

  return (
    <Card className="relative overflow-hidden p-4 sm:p-5 animate-fade-up" T={T}>
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm font-semibold" style={{ color: T.accentLight }}>{t('barber.yourRatings')}</p>
        <button onClick={onViewAll} className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300">
          {t('common.viewAll')}
        </button>
      </div>
      <div className="flex items-center gap-4">
        <div className="flex-shrink-0">
          <div className="flex"><StarDisplay rating={Number(stats.averageRating) || 0} /></div>
          <p className="text-2xl font-bold text-gray-900 mt-1">{(Number(stats.averageRating) || 0).toFixed(1)}</p>
          <p className="text-[10px] text-gray-400">{t('home.avgRating')}</p>
        </div>
        <div className="flex-1 grid grid-cols-3 gap-2">
          <div className="rounded-xl py-2.5 px-1 text-center bg-emerald-100/60 dark:bg-emerald-500/[0.06]">
            <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">{stats.totalReviews}</p>
            <p className="text-[8px] uppercase tracking-wider text-gray-500 mt-0.5">{t('barber.reviews')}</p>
          </div>
          <div className="rounded-xl py-2.5 px-1 text-center bg-emerald-100/60 dark:bg-emerald-500/[0.06]">
            <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">{stats.positiveReviews}</p>
            <p className="text-[8px] uppercase tracking-wider text-gray-500 mt-0.5">{t('barber.positive')}</p>
          </div>
          <div className="rounded-xl py-2.5 px-1 text-center bg-red-50/80 dark:bg-red-500/[0.06]">
            <p className="text-lg font-bold text-red-500 dark:text-red-400">{stats.negativeReviews}</p>
            <p className="text-[8px] uppercase tracking-wider text-gray-500 mt-0.5">{t('barber.needsWork')}</p>
          </div>
        </div>
      </div>
      {stats.bestServices && stats.bestServices.length > 0 && (
        <div className="mt-3 pt-3 border-t border-gray-100">
          <div className="flex flex-wrap gap-2">
            {stats.bestServices.slice(0, 3).map((service: any, index: number) => (                  <span key={index} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] bg-emerald-100/60 dark:bg-emerald-500/[0.06] border border-emerald-200/60 dark:border-emerald-500/[0.15]">
                <span className="font-medium text-gray-700">{service.service_name}</span>
                <StarDisplay rating={service.avg_rating} />
              </span>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
};

// ============================================
// REVIEW DETAILS MODAL
// ============================================
const ReviewDetailsModal = ({ visible, onClose, reviews, loading }: any) => {
  const { t } = useI18n();
  if (!visible) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-2xl">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="section-title !text-xl">{t('barber.yourRatings')}</h3>
            <p className="text-xs text-gray-400 mt-0.5">{t('barber.reviewsSub')}</p>
          </div>
          <button onClick={onClose} className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            ✕
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="w-10 h-10 border-4 border-amber-200 border-t-amber-600 rounded-full animate-spin" />
          </div>
        ) : reviews && reviews.length > 0 ? (
          <div className="space-y-3">
            {reviews.map((review: any) => (
              <div key={review.id} className="rounded-2xl p-4 bg-emerald-50/60 dark:bg-emerald-500/[0.06]">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-gradient-to-br from-emerald-500 to-emerald-600 text-white flex items-center justify-center font-bold text-sm">
                      {review.client_name?.charAt(0)?.toUpperCase() || 'U'}
                    </div>
                    <div>
                      <p className="font-semibold text-gray-900">{review.client_name || 'Anonymous'}</p>
                      <p className="text-xs text-gray-400">{review.service_name || 'Service'}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StarDisplay rating={review.rating} />
                    <span className="text-xs text-gray-400">{new Date(review.created_at).toLocaleDateString()}</span>
                  </div>
                </div>
                {review.comment && (
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-3 pl-[52px]">&quot;{review.comment}&quot;</p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-14 text-gray-500">
            <span className="empty-icon">
              <IconStar width={26} height={26} />
            </span>
            <p className="font-medium">{t('barber.noReviews')}</p>
            <p className="text-sm text-gray-400 mt-1">{t('barber.reviewsSub')}</p>
          </div>
        )}

        <button onClick={onClose} className="btn-secondary w-full mt-5">
          {t('common.close')}
        </button>
      </div>
    </div>
  );
};

// ============================================
// REVENUE CHART — recharts, one accent, real axes
// ============================================
// Rebuilt on recharts. What it fixes, beyond the look:
//
//   • the weekly buckets were labelled Sunday…Saturday in order, but the API
//     returns them oldest-first, so every label was shifted by however many
//     days ago the window started (a Saturday could be called "Friday").
//     Names now come from the real dates.
//   • there were no axes and no tooltip, so the only way to read a value was
//     to squint at a number printed over the bar.
//   • the peak day was a colour, and the colour was one of five, so "best"
//     was not distinguishable at a glance.
const RevenueChart = ({ data, totalRevenue, labels, title, subtitle, timeRange, setTimeRange, chartType }: any) => {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  const viz = CHART_THEME[resolvedTheme === 'dark' ? 'dark' : 'light'];
  if (!data || data.length === 0) return null;

  const isBars = chartType === 'bars';
  const allZero = data.every((item: any) => item.amount === 0);

  // Both periods become { name, value } so one dataKey serves both charts.
  const today = new Date();
  const weekday = [t('days.0'), t('days.1'), t('days.2'), t('days.3'), t('days.4'), t('days.5'), t('days.6')];
  const points = data.map((item: any, i: number) => {
    if (isBars) {
      return { name: labels?.[i] !== undefined ? String(labels[i]) : String(item.day), value: item.amount, day: item.day };
    }
    const d = new Date(today);
    d.setDate(today.getDate() - (data.length - 1 - i));
    return { name: weekday[d.getDay()], value: item.amount, day: item.day };
  });

  const peakIndex = points.reduce((best: number, p: any, i: number) => (p.value > (points[best]?.value ?? -1) ? i : best), 0);
  const peak = points[peakIndex]?.value > 0 ? points[peakIndex] : null;
  const todayIndex = isBars ? points.findIndex((p: any) => p.day === today.getDate()) : points.length - 1;
  const daysWithRevenue = points.filter((p: any) => p.value > 0).length;
  const average = Math.round(points.reduce((s: number, p: any) => s + p.value, 0) / Math.max(daysWithRevenue, 1));

  // Same tooltip shape as the owner console: the label, then the figure.
  const ChartTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null;
    return (
      <div className="rounded-xl px-3 py-2 shadow-lg" style={{ background: viz.tipBg, border: `1px solid ${viz.tipBorder}` }}>
        <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: viz.tipMuted }}>{label}</p>
        <p className="mt-0.5 text-sm font-bold tabular-nums" style={{ color: viz.tipText }}>{payload[0].value}€</p>
      </div>
    );
  };

  return (
    <Card className="relative overflow-hidden p-4 sm:p-5 animate-fade-up" T={T}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <p className="text-sm font-semibold" style={{ color: T.accentLight }}>{title || t('barber.revenueWeek')}</p>
          <p className="text-[10px] mt-0.5" style={{ color: T.textMuted }}>{subtitle || t('barber.revenueSub')}</p>
        </div>
        <div className="flex items-center gap-3">
          {timeRange && setTimeRange && (
            <div className="flex gap-0.5 rounded-lg p-0.5" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
              {(['weekly', 'monthly'] as const).map((range) => (
                <button
                  key={range}
                  onClick={() => setTimeRange(range)}
                  className="px-2.5 py-1 rounded-md text-[10px] font-medium transition-all"
                  style={{
                    background: timeRange === range ? T.accent : 'transparent',
                    color: timeRange === range ? '#fff' : T.textMuted,
                  }}
                >
                  {range === 'weekly' ? t('owner.weekly') : t('owner.monthly')}
                </button>
              ))}
            </div>
          )}
          {allZero ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold" style={{ background: T.accentSubtle, color: T.accentLight, border: `1px solid ${T.accentBorder}` }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: T.accentLight }} />
              {t('barber.noRevenueData')}
            </span>
          ) : (
            <p className="text-xl font-bold tabular-nums" style={{ color: T.accentLight }}>{totalRevenue}€</p>
          )}
        </div>
      </div>

      <div style={{ height: 220 }}>
        <ResponsiveContainer width="100%" height="100%">
          {isBars ? (
            <BarChart data={points} margin={{ top: 14, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="barberBarFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={viz.accentDeep} stopOpacity={0.95} />
                  <stop offset="100%" stopColor={viz.accentDeep} stopOpacity={0.3} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="4 4" vertical={false} stroke={viz.grid} />
              <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: viz.axis }} interval={4} dy={6} />
              <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: viz.axis }} tickFormatter={(v) => `${v}€`} width={48} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: viz.grid }} />
              {average > 0 && <ReferenceLine y={average} stroke={viz.accent} strokeDasharray="4 4" strokeOpacity={0.45} />}
              <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={18}>
                {points.map((p: any, i: number) => (
                  <Cell key={i} fill={i === todayIndex ? viz.accent : viz.barFill} />
                ))}
              </Bar>
            </BarChart>
          ) : (
            <AreaChart data={points} margin={{ top: 14, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="barberAreaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={viz.fillTop} />
                  <stop offset="100%" stopColor={viz.fillBottom} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="4 4" vertical={false} stroke={viz.grid} />
              <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: viz.axis }} dy={6} />
              <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: viz.axis }} tickFormatter={(v) => `${v}€`} width={48} />
              <Tooltip content={<ChartTooltip />} cursor={{ stroke: viz.grid, strokeWidth: 1 }} />
              {average > 0 && <ReferenceLine y={average} stroke={viz.accent} strokeDasharray="4 4" strokeOpacity={0.45} />}
              <Area
                type="monotone"
                dataKey="value"
                stroke={viz.accent}
                strokeWidth={2.5}
                fill="url(#barberAreaFill)"
                activeDot={{ r: 5, strokeWidth: 2, stroke: viz.dotRing, fill: viz.accent }}
              />
              {peak && (
                <ReferenceDot x={peak.name} y={peak.value} r={4} fill={viz.accent} stroke={viz.dotRing} strokeWidth={2} />
              )}
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>

      {/* The two figures the chart is really asked for: the average and the
          best day. The old legend of five colours said nothing. */}
      <div className="flex flex-wrap items-center justify-between gap-2 mt-3 pt-3" style={{ borderTop: `1px solid ${T.cardBorder}` }}>
        <span className="text-[10px] font-medium" style={{ color: T.textMuted }}>
          {t('barber.heatmap.avg')}: <span className="font-bold tabular-nums" style={{ color: T.accentLight }}>{average}€</span>
        </span>
        {peak && (
          <span className="text-[10px] font-medium" style={{ color: T.textMuted }}>
            {t('barber.heatmap.bestDay')}: <span className="font-bold" style={{ color: T.accentLight }}>{peak.name} · {peak.value}€</span>
          </span>
        )}
      </div>
    </Card>
  );
};

// ============================================
// TODAY'S TIMELINE
// ============================================
// The list further down answers "who is coming". Nothing on this page answered
// "where is my day still open", which is the question a barber actually asks at
// 11am: does another client fit before the next one walks in?
//
// The availability endpoint already knows the real working window, the break and
// which 15-minute ticks are still free, so the day can be drawn to scale —
// appointments as blocks, free time as space that is still for sale. Two colours
// are enough: the brand green where the day is earning, and its absence where it
// is not.
//
// A cancelled booking is deliberately not drawn. A cancellation frees its slot,
// and the gap that opens up is the whole point of this card.
const MINUTES_PER_HOUR = 60;

const toMinutes = (value?: string | null): number | null => {
  if (!value) return null;
  const [h, m] = String(value).slice(0, 5).split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * MINUTES_PER_HOUR + m : null;
};

const toClock = (minutes: number) =>
  `${String(Math.floor(minutes / MINUTES_PER_HOUR)).padStart(2, '0')}:${String(Math.round(minutes % MINUTES_PER_HOUR)).padStart(2, '0')}`;

const toDuration = (minutes: number) => {
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = Math.round(minutes % MINUTES_PER_HOUR);
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
};

// The day, resolved once. The progress card and the timeline both need the same
// working window and the same free capacity, and two copies of this arithmetic
// would drift apart the first time one of them changed.
const dayShape = (appointments: any[], availability: any, nowMinutes: number) => {
  const working = availability?.workingHours;
  const booked = (appointments || []).filter((appt: any) => appt.status !== 'cancelled');

  // The window is the server's working hours when it has them, widened by the
  // bookings themselves: a walk-in squeezed in past closing belongs on the
  // track, not clipped off the end of it.
  const starts = [toMinutes(working?.start), ...booked.map((appt: any) => toMinutes(appt.time))]
    .filter((n: number | null): n is number => n !== null);
  const ends = [toMinutes(working?.end), ...booked.map((appt: any) => (toMinutes(appt.time) ?? 0) + (Number(appt.duration_minutes) || 30))]
    .filter((n: number | null): n is number => n !== null);
  const startMin = starts.length ? Math.min(...starts) : 9 * MINUTES_PER_HOUR;
  const endMin = Math.max(ends.length ? Math.max(...ends) : 19 * MINUTES_PER_HOUR, startMin + MINUTES_PER_HOUR);
  const span = endMin - startMin;

  // Free space comes from the server's own free ticks, merged into runs. With no
  // availability rows at all, whatever is not booked is free — which is the
  // truth, and better than showing the barber an empty track.
  const ticks = availability?.slots || [];
  const gaps: { from: number; to: number }[] = [];
  if (ticks.length) {
    let runFrom: number | null = null;
    for (const tick of ticks) {
      if (tick.available) {
        if (runFrom === null) runFrom = tick.startMinutes;
      } else if (runFrom !== null) {
        gaps.push({ from: runFrom, to: tick.startMinutes });
        runFrom = null;
      }
    }
    if (runFrom !== null) gaps.push({ from: runFrom, to: endMin });
  } else {
    let cursor = startMin;
    for (const appt of booked) {
      const from = toMinutes(appt.time) ?? cursor;
      if (from > cursor) gaps.push({ from: cursor, to: from });
      cursor = Math.max(cursor, from + (Number(appt.duration_minutes) || 30));
    }
    if (cursor < endMin) gaps.push({ from: cursor, to: endMin });
  }

  // Only free time still ahead of the barber can be sold. The free ticks already
  // exclude the past; this clamp also covers the fallback path above.
  const sellable = gaps
    .map((gap) => ({ from: Math.max(gap.from, nowMinutes), to: gap.to }))
    .filter((gap) => gap.to - gap.from >= 5);

  return {
    booked,
    gaps,
    sellable,
    startMin,
    endMin,
    span,
    working,
    // A day off, as distinct from an unknown day. The availability lookup
    // answers for today, and when it reports no working hours the honest thing
    // is to say so — the card used to vanish instead, which reads as a broken
    // page and is exactly what a barber sees every Sunday.
    dayOff: Boolean(availability && !working),
    breakFrom: toMinutes(working?.break?.start),
    breakTo: toMinutes(working?.break?.end),
    bookedMinutes: booked.reduce((sum: number, appt: any) => sum + (Number(appt.duration_minutes) || 30), 0),
    freeMinutes: sellable.reduce((sum, gap) => sum + (gap.to - gap.from), 0),
    // How many half-hour appointments still fit in what is left — the honest
    // replacement for the card's old `20 - bookings`, which came from a
    // fabricated 20-slot day and contradicted the timeline beneath it.
    // Only counts inside a window we actually know. With no working hours and no
    // bookings there is no evidence of a free day at all, and the fallback would
    // otherwise invent one: on a day off it claimed twenty sellable slots out of
    // the default 09:00–19:00.
    freeSlots: working || booked.length ? sellable.reduce((sum, gap) => sum + Math.floor((gap.to - gap.from) / 30), 0) : 0,
    hasWorkingHours: Boolean(working),
  };
};

const DayTimeline = ({ shape, waiting, weeklyHours, nowMinutes, isMobile, isDark, onSelect, onFillGap, onOpenCalendar, T }: any) => {
  const { t } = useI18n();
  const { booked, gaps, startMin, endMin, span, breakFrom, breakTo, bookedMinutes, freeMinutes, dayOff } = shape;

  // The next day this barber is on the rota, read from the weekly rule. Walking
  // the week from today rather than trusting the array's order, and stepping at
  // most seven times so a week with no working days simply finds nothing.
  const nextWorking = (() => {
    if (!weeklyHours?.length) return null;
    for (let step = 1; step <= 7; step++) {
      const dayIndex = (new Date().getDay() + step) % 7;
      const rule = weeklyHours.find((row: any) => row.day_of_week === dayIndex);
      if (rule?.is_working) return { dayIndex, rule };
    }
    return null;
  })();
  const clock = (value?: string | null) => (value ? String(value).slice(0, 5) : '');
  const at = (minutes: number) => ((minutes - startMin) / span) * 100;
  const wide = (from: number, to: number) => Math.max(((to - from) / span) * 100, 0.7);
  const scrollRef = useRef<HTMLDivElement>(null);

  // A ten-hour day squeezed into a phone's width puts a 30-minute appointment
  // below the width of its own label, and two back-to-back bookings on top of
  // each other. So the axis keeps a fixed density and scrolls instead of
  // compressing, and it opens on the current hour — the part of the day the
  // barber is actually standing in — rather than always at opening time.
  // The desktop density is also what the name-width test below reads, so it is
  // set to roughly the width this card actually gets on a wide screen: the
  // floors stay honest instead of hiding names that would have fitted.
  const pxPerHour = isMobile ? 56 : 92;
  const trackWidth = Math.max((span / MINUTES_PER_HOUR) * pxPerHour, 300);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || nowMinutes < startMin || nowMinutes > endMin) return;
    el.scrollLeft = Math.max(0, (at(nowMinutes) / 100) * el.scrollWidth - el.clientWidth / 3);
    // Deliberately not keyed on `nowMinutes`: the clock ticks every minute, and
    // re-scrolling on every tick would yank the track out from under the barber.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMin, endMin, trackWidth]);

  const hours: number[] = [];
  for (let m = Math.ceil(startMin / MINUTES_PER_HOUR) * MINUTES_PER_HOUR; m <= endMin; m += MINUTES_PER_HOUR) hours.push(m);
  const hourStep = hours.length > 8 ? 2 : 1;

  const blockSkin = (status: string) => {
    if (status === 'no_show') {
      return { bg: isDark ? 'rgba(239,68,68,0.22)' : 'rgba(220,38,38,0.10)', border: 'rgba(239,68,68,0.55)', text: isDark ? '#fca5a5' : '#b91c1c' };
    }
    if (status === 'completed') {
      return { bg: isDark ? 'rgba(16,185,129,0.16)' : 'rgba(5,150,105,0.09)', border: 'rgba(16,185,129,0.30)', text: T.textMuted };
    }
    return { bg: isDark ? 'rgba(16,185,129,0.38)' : 'rgba(5,150,105,0.17)', border: 'rgba(16,185,129,0.55)', text: isDark ? '#eafff5' : '#065f46' };
  };

  return (
    <div>
      {/* A day off is a fact worth stating, not a reason to hide the card. */}
      {dayOff && (
        <div className="flex items-center gap-3 rounded-xl px-3.5 py-3" style={{ background: T.surface, border: `1px dashed ${T.cardBorder}` }}>
          <IconCalendarTime width={18} height={18} style={{ color: T.accentLight, flexShrink: 0 }} />
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: T.text }}>{t('barber.timeline.dayOff')}</p>
            <p className="text-[10px] mt-0.5 truncate" style={{ color: T.textMuted }}>
              {nextWorking
                ? t('barber.timeline.nextWorking', {
                    day: t(`days.${nextWorking.dayIndex}`),
                    hours: `${clock(nextWorking.rule.start_time)} – ${clock(nextWorking.rule.end_time)}`,
                  })
                : t('barber.timeline.noHours')}
            </p>
          </div>
        </div>
      )}

      {!dayOff && (<>
      {/* What the day adds up to, in the two figures that matter. */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-3 text-[10px] font-medium" style={{ color: T.textMuted }}>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm" style={{ background: isDark ? 'rgba(16,185,129,0.38)' : 'rgba(5,150,105,0.17)', border: '1px solid rgba(16,185,129,0.55)' }} />
            {t('barber.timeline.booked')}
            <span className="font-bold tabular-nums" style={{ color: T.accentLight }}>{toDuration(bookedMinutes)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm" style={{ border: `1px dashed ${T.accentBorder}` }} />
            {t('barber.timeline.free')}
            <span className="font-bold tabular-nums" style={{ color: T.accentLight }}>{toDuration(freeMinutes)}</span>
          </span>
        </div>
        <span className="text-[10px] font-medium tabular-nums" style={{ color: T.textMuted }}>
          {toClock(startMin)} – {toClock(endMin)}
        </span>
      </div>

      {/* The track. `dir` is pinned because a time axis reads left-to-right in
          every locale, and an inherited RTL direction would lay the percentages
          out backwards while the clock kept counting forwards. The hour labels
          live inside the same scrolling box as the blocks, so the two can never
          drift out of alignment. */}
      <div
        ref={scrollRef}
        dir="ltr"
        className="rounded-xl overflow-x-auto overflow-y-hidden"
        style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}
      >
      <div className="relative" style={{ height: isMobile ? 104 : 92, minWidth: trackWidth }}>
        {/* Hours gone by. This is the only cue that says which half of the day
            you are standing in, and it is what makes the gaps read as "left". */}
        <div className="absolute left-0" style={{ top: 0, bottom: 24, width: `${Math.min(100, Math.max(0, at(nowMinutes)))}%`, background: isDark ? 'rgba(0,0,0,0.26)' : 'rgba(15,23,42,0.04)' }} />

        {/* Break — not free, not booked. */}
        {breakFrom !== null && breakTo !== null && (
          <div
            className="absolute"
            title={t('barber.timeline.break')}
            style={{
              top: 0,
              bottom: 24,
              left: `${at(breakFrom)}%`,
              width: `${wide(breakFrom, breakTo)}%`,
              background: `repeating-linear-gradient(45deg, ${T.cardBorder} 0 4px, transparent 4px 8px)`,
              borderLeft: `1px solid ${T.cardBorder}`,
              borderRight: `1px solid ${T.cardBorder}`,
            }}
          />
        )}

        {/* Still sellable. Dashed, so it reads as absence of a booking rather
            than a booking of some other kind — and tappable, because the answer
            to "can I fit someone in?" should not be a dead end. */}
        {gaps.map((gap: { from: number; to: number }, i: number) => (
          <button
            key={`gap-${i}`}
            type="button"
            onClick={() => onFillGap(toClock(gap.from), gap.to - gap.from)}
            title={`${toClock(gap.from)} – ${toClock(gap.to)} · ${toDuration(gap.to - gap.from)} — ${t('barber.timeline.fillGap', { time: toClock(gap.from) })}`}
            className="absolute rounded-lg flex items-center justify-center transition-colors hover:bg-emerald-500/10"
            style={{
              left: `${at(gap.from)}%`,
              width: `${wide(gap.from, gap.to)}%`,
              top: 5,
              bottom: 26,
              border: `1px dashed ${T.accentBorder}`,
            }}
          >
            {gap.to - gap.from >= 30 && (
              <span className="text-[9px] font-semibold tabular-nums" style={{ color: T.textMuted }}>
                {toDuration(gap.to - gap.from)}
              </span>
            )}
          </button>
        ))}

        {/* The day itself. */}
        {booked.map((appt: any) => {
          const from = toMinutes(appt.time) ?? startMin;
          const to = from + (Number(appt.duration_minutes) || 30);
          const skin = blockSkin(appt.status);
          const blockWidth = wide(from, to);
          return (
            <button
              key={appt.id}
              type="button"
              onClick={() => onSelect(appt)}
              title={`${toClock(from)} · ${appt.client_name || ''} · ${appt.service_name || ''}`}
              className="absolute rounded-lg text-left px-1.5 sm:px-2 overflow-hidden transition-transform hover:scale-[1.03]"
              style={{
                left: `${at(from)}%`,
                width: `${blockWidth}%`,
                top: 5,
                bottom: 26,
                background: skin.bg,
                border: `1px solid ${skin.border}`,
              }}
            >
              <span className="block text-[10px] font-bold tabular-nums leading-snug truncate" style={{ color: skin.text }}>
                {toClock(from)}
              </span>
              {/* The name only when there is room for it. The test is in pixels,
                  measured against the axis' minimum width, so it stays correct
                  whichever density the viewport produced — a percentage threshold
                  would silently hide every name once the track can scroll. */}
              {(blockWidth / 100) * trackWidth >= 60 && (
                <span className="block text-[9px] font-medium truncate" style={{ color: skin.text, opacity: 0.85 }}>
                  {appt.client_name || t('barber.dashboard.unknown')}
                </span>
              )}
            </button>
          );
        })}

        {/* Now. */}
        {nowMinutes >= startMin && nowMinutes <= endMin && (
          <div className="absolute inset-y-0 z-10 pointer-events-none" style={{ left: `${at(nowMinutes)}%` }}>
            <div className="absolute inset-y-0 w-px" style={{ background: T.accentLight, boxShadow: `0 0 8px ${T.accentLight}` }} />
            <div className="absolute -top-px -translate-x-1/2 w-2 h-2 rounded-full" style={{ background: T.accentLight }} />
          </div>
        )}
        {/* Clock. Every hour, thinned out when the day runs long. The first and
            last labels butt against the ends instead of centering, because a
            centred label on the edge tick loses half its text outside the box. */}
        {hours.filter((_, i) => i % hourStep === 0).map((m) => (
          <span
            key={m}
            className="absolute text-[9px] tabular-nums"
            style={{
              bottom: 7,
              left: `${at(m)}%`,
              transform: m === hours[0] ? 'none' : m === hours[hours.length - 1] ? 'translateX(-100%)' : 'translateX(-50%)',
              color: T.textMuted,
            }}
          >
            {toClock(m)}
          </span>
        ))}
      </div>
      </div>
      </>)}

      {/* Waiting list: the other half of the same question. A gap is only worth
          knowing about if there is somebody to put in it. */}
      {waiting?.length > 0 && (
        <div className="mt-3 pt-3 flex flex-wrap items-center gap-2" style={{ borderTop: `1px solid ${T.cardBorder}` }}>
          <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold" style={{ color: T.accentLight }}>
            <IconUsers width={13} height={13} />
            {t('barber.timeline.waiting', { count: waiting.length })}
          </span>
          {waiting.slice(0, 3).map((entry: any) => (
            <button
              key={entry.id}
              type="button"
              onClick={onOpenCalendar}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium transition-colors"
              style={{ background: T.surface, border: `1px solid ${T.cardBorder}`, color: T.textSecondary }}
            >
              <span className="font-bold tabular-nums" style={{ color: T.accentLight }}>#{entry.position}</span>
              <span className="truncate max-w-[90px]">{entry.client_name || t('barber.dashboard.unknown')}</span>
              {entry.preferred_time && (
                <span style={{ color: T.textMuted }}>{t('barber.timeline.prefers', { time: String(entry.preferred_time).slice(0, 5) })}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// ============================================
// APPOINTMENT DETAILS MODAL
// ============================================
const AppointmentDetailsModal = ({
  appointment, onClose, onComplete, onCancel, onReschedule, t,
}: {
  appointment: any;
  onClose: () => void;
  onComplete: (appt: any) => void;
  onCancel: (appt: any) => void;
  onReschedule: (appt: any, date: string, time: string) => void;
  t: any;
}) => {
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  const [imageError, setImageError] = useState(false);
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState(appointment?.date || localTodayStr());
  const [rescheduleTime, setRescheduleTime] = useState(appointment?.time || '');
  const [acting, setActing] = useState(false);

  if (!appointment) return null;

  const isCompleted = appointment.status === 'completed';
  const isCancelled = appointment.status === 'cancelled' || appointment.status === 'no_show';
  const canAct = !isCompleted && !isCancelled;

  const getStatusColor = () => {
    switch (appointment.status) {
      case 'completed': return '#10B981';
      case 'confirmed': return '#3B82F6';
      case 'pending': return '#F59E0B';
      case 'cancelled': return '#EF4444';
      case 'no_show': return '#EF4444';
      default: return '#6B7280';
    }
  };

  const getStatusLabel = (status: string) => {
    const labels: Record<string, string> = {
      'pending': t('status.pending'),
      'confirmed': t('status.confirmed'),
      'completed': t('status.completed'),
      'cancelled': t('status.cancelled'),
      'no_show': t('status.no_show'),
    };
    return labels[status] || status;
  };

  const getClientAvatarUrl = () => {
    if (!appointment.client_avatar_url) return null;
    if (appointment.client_avatar_url.startsWith('http://') || appointment.client_avatar_url.startsWith('https://')) {
      return appointment.client_avatar_url;
    }
    return `${API_URL}${appointment.client_avatar_url}`;
  };

  const clientAvatarUrl = getClientAvatarUrl();
  const showClientImage = clientAvatarUrl && !imageError;
  const statusColor = getStatusColor();
  const credibility = appointment.client_credibility || 50;
  const credibilityColor = credibility >= 80 ? '#10B981' : credibility >= 50 ? '#F59E0B' : '#EF4444';

  const details = [
    { icon: <IconUser width={16} height={16} />, label: t('barber.dashboard.client'), value: appointment.client_name || t('barber.dashboard.unknown') },
    { icon: <IconScissors width={16} height={16} />, label: t('barber.dashboard.service'), value: appointment.service_name },
    { icon: <IconCalendar width={16} height={16} />, label: t('barber.dashboard.date'), value: appointment.date },
    { icon: <IconClock width={16} height={16} />, label: t('barber.dashboard.time'), value: appointment.time },
    { icon: <IconWallet width={16} height={16} />, label: t('barber.dashboard.price'), value: `${Number(appointment.service_price) || 0}€` },
  ];

  const handleComplete = async () => {
    setActing(true);
    await onComplete(appointment);
    setActing(false);
  };

  const handleCancel = async () => {
    setActing(true);
    await onCancel(appointment);
    setActing(false);
  };

  const handleReschedule = async () => {
    if (!rescheduleDate || !rescheduleTime) return;
    setActing(true);
    await onReschedule(appointment, rescheduleDate, rescheduleTime);
    setActing(false);
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-panel !max-w-md"
        style={{ background: T.card, border: `1px solid ${T.cardBorder}`, borderRadius: '20px', boxShadow: '0 24px 64px rgba(0,0,0,0.4)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close button */}
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-bold" style={{ color: T.text, letterSpacing: '-0.02em' }}>
            {t('barber.allAppointments')}
          </h3>
          <button onClick={onClose} className="w-9 h-9 flex items-center justify-center rounded-xl transition-colors" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
            <IconX width={16} height={16} style={{ color: T.textSecondary }} />
          </button>
        </div>

        {/* Client header */}
        <div className="flex items-center gap-4 mb-5">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-white flex items-center justify-center font-bold text-lg overflow-hidden flex-shrink-0" style={{ boxShadow: '0 4px 16px rgba(16,185,129,0.3)' }}>
            {showClientImage ? (
              <img
                src={clientAvatarUrl!}
                alt={appointment.client_name || 'Client'}
                className="w-full h-full object-cover"
                onError={() => setImageError(true)}
              />
            ) : (
              <span>{appointment.client_name?.charAt(0)?.toUpperCase() || 'U'}</span>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-base font-bold truncate" style={{ color: T.text }}>{appointment.client_name || t('barber.dashboard.unknown')}</p>
            <p className="text-sm truncate" style={{ color: T.textSecondary }}>{appointment.service_name}</p>
          </div>
          <span className="badge" style={{ backgroundColor: statusColor + '15', color: statusColor, border: `1px solid ${statusColor}25` }}>
            {getStatusLabel(appointment.status)}
          </span>
        </div>

        {/* Detail rows */}
        <div className="space-y-0 rounded-2xl overflow-hidden" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
          {details.map((d, i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: i < details.length - 1 ? `1px solid ${T.cardBorder}` : 'none' }}>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: T.accentSubtle, color: T.accentLight }}>
                {d.icon}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] uppercase tracking-wider font-medium" style={{ color: T.textMuted }}>{d.label}</p>
                <p className="text-sm font-semibold truncate" style={{ color: T.text }}>{d.value}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Credibility bar */}
        <div className="mt-4 rounded-2xl px-4 py-3" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: T.accentSubtle, color: T.accentLight }}>
                <IconShield width={16} height={16} />
              </div>
              <p className="text-[10px] uppercase tracking-wider font-medium" style={{ color: T.textMuted }}>{t('barber.dashboard.credibility')}</p>
            </div>
            <span className="text-sm font-bold" style={{ color: credibilityColor }}>{credibility}%</span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: T.trackColor }}>
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${credibility}%`, background: `linear-gradient(to right, ${credibilityColor}aa, ${credibilityColor})` }}
            />
          </div>
        </div>

        {/* Phone */}
        {appointment.client_phone && (
          <div className="mt-3 flex items-center gap-3 px-4 py-3 rounded-2xl" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
            <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: T.accentSubtle, color: T.accentLight }}>
              <IconPhone width={16} height={16} />
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider font-medium" style={{ color: T.textMuted }}>{t('barber.dashboard.phone')}</p>
              <p className="text-sm font-semibold" style={{ color: T.text }}>{appointment.client_phone}</p>
            </div>
          </div>
        )}

        {/* ── Action Buttons ── */}
        {canAct && !showReschedule && (
          <div className="mt-5 grid grid-cols-3 gap-2">
            <button
              onClick={handleComplete}
              disabled={acting}
              className="py-2.5 rounded-xl text-xs font-semibold transition-all disabled:opacity-50"
              style={{ background: '#10B98115', color: '#10B981', border: '1px solid #10B98125' }}
            >
              {acting ? '...' : t('status.completed')}
            </button>
            <button
              onClick={handleCancel}
              disabled={acting}
              className="py-2.5 rounded-xl text-xs font-semibold transition-all disabled:opacity-50"
              style={{ background: '#EF444415', color: '#EF4444', border: '1px solid #EF444425' }}
            >
              {acting ? '...' : t('status.cancelled')}
            </button>
            <button
              onClick={() => setShowReschedule(true)}
              disabled={acting}
              className="py-2.5 rounded-xl text-xs font-semibold transition-all disabled:opacity-50"
              style={{ background: '#3B82F615', color: '#3B82F6', border: '1px solid #3B82F625' }}
            >
              {t('client.reschedule')}
            </button>
          </div>
        )}

        {/* ── Inline Reschedule ── */}
        {showReschedule && (
          <div className="mt-5 rounded-2xl p-4" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-semibold" style={{ color: T.text }}>{t('client.appointments.pickDateTime')}</p>
              <button onClick={() => setShowReschedule(false)} className="text-xs" style={{ color: T.textMuted }}>
                {t('common.close')}
              </button>
            </div>
            <div className="flex gap-2">
              <div className="flex-1">
                <p className="text-[10px] uppercase tracking-wider mb-1" style={{ color: T.textMuted }}>{t('barber.dashboard.date')}</p>
                <input
                  type="date"
                  value={rescheduleDate}
                  onChange={(e) => setRescheduleDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl text-sm font-medium outline-none"
                  style={{
                    background: T.card,
                    border: `1px solid ${T.cardBorder}`,
                    color: T.text,
                  }}
                />
              </div>
              <div className="flex-1">
                <p className="text-[10px] uppercase tracking-wider mb-1" style={{ color: T.textMuted }}>{t('barber.dashboard.time')}</p>
                <input
                  type="time"
                  value={rescheduleTime}
                  onChange={(e) => setRescheduleTime(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl text-sm font-medium outline-none"
                  style={{
                    background: T.card,
                    border: `1px solid ${T.cardBorder}`,
                    color: T.text,
                  }}
                />
              </div>
            </div>
            <button
              onClick={handleReschedule}
              disabled={acting || !rescheduleDate || !rescheduleTime}
              className="w-full mt-3 py-2.5 rounded-xl text-xs font-semibold transition-all disabled:opacity-50"
              style={{ background: '#3B82F615', color: '#3B82F6', border: '1px solid #3B82F625' }}
            >
              {acting ? '...' : t('client.appointments.confirmReschedule')}
            </button>
          </div>
        )}

        {/* Close button */}
        <button
          onClick={onClose}
          className="w-full mt-3 py-3 rounded-xl text-sm font-semibold transition-colors"
          style={{ background: T.accent, color: '#fff' }}
        >
          {t('common.close')}
        </button>
      </div>
    </div>
  );
};

// ============================================
// PULL TO REFRESH COMPONENT - FIXED
// ============================================
const PullToRefresh = ({ onRefresh, children, isRefreshing }: { 
  onRefresh: () => void; 
  children: React.ReactNode;
  isRefreshing: boolean;
}) => {
  const { t } = useI18n();
  const [startY, setStartY] = useState(0);
  const [pullDistance, setPullDistance] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  useEffect(() => {
    const checkMobile = () => {
      if (isMounted.current) {
        setIsMobile(window.innerWidth < 768);
      }
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isMobile) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (window.scrollY === 0) {
        setStartY(e.touches[0].clientY);
        setIsPulling(true);
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isPulling) return;
      const currentY = e.touches[0].clientY;
      const distance = currentY - startY;
      
      if (distance > 0 && window.scrollY === 0) {
        if (isMounted.current) {
          setPullDistance(Math.min(distance, 120));
        }
        if (distance > 10) {
          e.preventDefault();
        }
      } else {
        if (isMounted.current) {
          setPullDistance(0);
        }
      }
    };

    const handleTouchEnd = () => {
      if (pullDistance > 80 && !isRefreshing && isMounted.current) {
        onRefresh();
      }
      if (isMounted.current) {
        setPullDistance(0);
        setIsPulling(false);
      }
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });

    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
    };
  }, [isPulling, startY, pullDistance, isRefreshing, onRefresh, isMobile]);

  const pullProgress = Math.min(pullDistance / 120, 1);
  const isReadyToRefresh = pullDistance > 80;

  return (
    <div ref={containerRef} className="relative">
      {isMobile && (
        <div 
          className="sticky top-0 z-10 flex items-center justify-center h-0 overflow-visible transition-all duration-200"
          style={{ 
            transform: `translateY(${Math.min(pullDistance - 40, 0)}px)`,
            opacity: pullDistance > 20 ? 1 : 0,
          }}
        >
          <div className="bg-white/90 backdrop-blur-sm rounded-full px-4 py-2 shadow-lg flex items-center gap-2 text-xs text-gray-600">
            {isRefreshing ? (
              <>
                <div className="w-4 h-4 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
                <span>{t('barber.dashboard.refreshing')}</span>
              </>
            ) : isReadyToRefresh ? (
              <>
                <IconRefresh className="text-amber-600" width={14} height={14} />
                <span className="font-medium text-amber-600">{t('barber.dashboard.releaseToRefresh')}</span>
              </>
            ) : (
              <>
                <IconRefresh 
                  className="text-gray-400 transition-transform duration-200" 
                  width={14} height={14}
                  style={{ transform: `rotate(${pullProgress * 360}deg)` }}
                />
                <span>{t('barber.dashboard.pullToRefresh')}</span>
              </>
            )}
          </div>
        </div>
      )}
      {children}
    </div>
  );
};

// ============================================
// SWIPEABLE CARD (mobile swipe-to-action)
// ============================================
const SwipeableCard = ({
  children,
  onSwipeRight,
  onSwipeLeft,
  rightLabel,
  leftLabel,
  disabled,
  T,
}: {
  children: React.ReactNode;
  onSwipeRight: () => void;
  onSwipeLeft: () => void;
  rightLabel?: string;
  leftLabel?: string;
  disabled?: boolean;
  T: typeof dark;
}) => {
  const SWIPE_THRESHOLD = 80;
  const MAX_SWIPE = 140;
  const [offsetX, setOffsetX] = useState(0);
  const [startX, setStartX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [triggered, setTriggered] = useState<'left' | 'right' | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (disabled) return;
    setStartX(e.touches[0].clientX);
    setIsDragging(true);
    setTriggered(null);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isDragging || disabled) return;
    const dx = e.touches[0].clientX - startX;
    const clamped = Math.max(-MAX_SWIPE, Math.min(MAX_SWIPE, dx));
    setOffsetX(clamped);
  };

  const handleTouchEnd = () => {
    if (!isDragging || disabled) return;
    setIsDragging(false);
    if (offsetX > SWIPE_THRESHOLD) {
      setTriggered('right');
      setTimeout(() => {
        setOffsetX(0);
        setTriggered(null);
      }, 400);
      onSwipeRight();
    } else if (offsetX < -SWIPE_THRESHOLD) {
      setTriggered('left');
      setTimeout(() => {
        setOffsetX(0);
        setTriggered(null);
      }, 400);
      onSwipeLeft();
    } else {
      setOffsetX(0);
    }
  };

  const rightProgress = Math.min(offsetX / SWIPE_THRESHOLD, 1);
  const leftProgress = Math.min(-offsetX / SWIPE_THRESHOLD, 1);

  return (
    <div ref={containerRef} className="relative overflow-hidden rounded-2xl">
      {/* Background action indicators */}
      <div className="absolute inset-0 flex">
        {/* Left action (cancel) */}
        <div
          className="flex items-center justify-center gap-2 w-full"
          style={{
            background: `linear-gradient(90deg, #ef4444, #dc2626)`,
            opacity: leftProgress,
            transition: isDragging ? 'none' : 'opacity 0.3s, background 0.3s',
          }}>
          <span className="text-white text-sm font-bold">✕</span>
          <span className="text-white/90 text-xs font-semibold">{leftLabel || 'Cancel'}</span>
        </div>
        {/* Right action (complete) */}
        <div
          className="absolute inset-0 flex items-center justify-center gap-2"
          style={{
            background: `linear-gradient(270deg, #10b981, #059669)`,
            opacity: rightProgress,
            transition: isDragging ? 'none' : 'opacity 0.3s, background 0.3s',
          }}>
          <span className="text-white text-sm font-bold">✓</span>
          <span className="text-white/90 text-xs font-semibold">{rightLabel || 'Complete'}</span>
        </div>
      </div>

      {/* Swipeable content */}
      <div
        className="relative z-10"
        style={{
          transform: `translateX(${offsetX}px)`,
          transition: isDragging ? 'none' : 'transform 0.35s cubic-bezier(0.25, 0.46, 0.45, 0.94)',
          willChange: 'transform',
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {children}
      </div>
    </div>
  );
};

// ============================================
// MAIN DASHBOARD
// ============================================
export default function BarberDashboardPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [barberData, setBarberData] = useState<any>(null);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [weekRevenue, setWeekRevenue] = useState<any[]>([]);
  const [monthRevenue, setMonthRevenue] = useState<any[]>([]);
  const [timeRange, setTimeRange] = useState<'weekly' | 'monthly'>('weekly');
  const [reviewStats, setReviewStats] = useState<any>(null);
  const [allReviews, setAllReviews] = useState<any[]>([]);
  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [selectedAppointment, setSelectedAppointment] = useState<any>(null);
  const [barberId, setBarberId] = useState<string | null>(null);
  // The day's working window, its break and its free ticks — the timeline draws
  // from this. Null until the lookup lands; the timeline falls back to the
  // bookings themselves in the meantime rather than showing nothing.
  const [availability, setAvailability] = useState<any>(null);
  const [weeklyHours, setWeeklyHours] = useState<any[]>([]);
  const [waiting, setWaiting] = useState<any[]>([]);
  const [nowMinutes, setNowMinutes] = useState(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });
  const [stats, setStats] = useState({
    totalAppointments: 0,
    completed: 0,
    revenue: 0,
    availableSlots: 0,
  });
  const [isMobile, setIsMobile] = useState(false);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  useEffect(() => {
    const checkMobile = () => {
      if (isMounted.current) {
        setIsMobile(window.innerWidth < 768);
      }
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  const fetchDashboardData = useCallback(async () => {
    const token = localStorage.getItem('token');
    if (!token) {
      router.push('/login');
      return;
    }
    const today = localTodayStr();
    const fetchHeaders = { 'Authorization': `Bearer ${token}` };

    // ── FAST PATH: profile + today only → show UI ASAP ──
    const [profileRes, todayRes] = await Promise.allSettled([
      fetchWithRetry(`${API_URL}/api/v1/auth/me`, { headers: fetchHeaders }).then((r) => r.json()),
      fetchWithRetry(`${API_URL}/api/v1/appointments/barber?date=${today}`, { headers: fetchHeaders, cache: 'no-store' }, { retries: 1 }).then((r) => r.json()),
    ]);

    if (!isMounted.current) return;

    let resolvedBarberId: string | null = null;
    if (profileRes.status === 'fulfilled' && profileRes.value.success) {
      setBarberData(profileRes.value.data);
      setBarberId(profileRes.value.data.id);
      resolvedBarberId = profileRes.value.data?.id || null;
    }
    if (todayRes.status === 'fulfilled' && todayRes.value.success) {
      const sorted = [...(todayRes.value.data || [])].sort((a: any, b: any) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
      setAppointments(sorted);
      const completed = sorted.filter((a: any) => a.status === 'completed').length;
      const revenue = sorted.filter((a: any) => a.status === 'completed').reduce((s: number, a: any) => s + (Number(a.service_price) || 0), 0);
      const bookedSlots = sorted.filter((a: any) => a.status !== 'cancelled').length;
      setStats({ totalAppointments: sorted.length, completed, revenue, availableSlots: Math.max(0, 20 - bookedSlots) });
    }

    // Show dashboard immediately — don't wait for week data or reviews
    setLoading(false);
    setRefreshing(false);

    // ── BACKGROUND: week + month revenue via single batched endpoint ──
    if (!isMounted.current) return;
    try {
      const revRes = await fetchWithRetry(
        `${API_URL}/api/v1/barbers/${resolvedBarberId}/revenue-data`,
        { headers: fetchHeaders, cache: 'no-store' },
        { retries: 1 }
      );
      const revJson = await revRes.json();
      if (isMounted.current && revJson.success) {
        setWeekRevenue(revJson.data.weekly || []);
        setMonthRevenue(revJson.data.monthly || []);
      }
    } catch (e) {
      console.error('Revenue data fetch failed:', e);
    }

    // ── BACKGROUND: the shape of the day, and who is waiting to fill it ──
    // The timeline needs the real working window, the break and the free ticks;
    // `duration=15` asks for the raw 15-minute grid rather than a slot list for
    // one service. This runs after the page is already on screen, so the day is
    // readable before it lands — and if it never lands, the timeline simply
    // falls back to the bookings it already has.
    if (resolvedBarberId && isMounted.current) {
      try {
        const [slotRes, weekRes, waitRes] = await Promise.allSettled([
          fetchWithRetry(
            `${API_URL}/api/v1/barbers/${resolvedBarberId}/available-slots?date=${today}&duration=15`,
            { cache: 'no-store' },
            { retries: 1 }
          ).then((r) => r.json()),
          // Today's slots say nothing about the rest of the week, so a day off
          // needs the weekly rule to answer "when am I next in?" without a
          // second round of calls.
          fetchWithRetry(
            `${API_URL}/api/v1/barbers/${resolvedBarberId}/availability`,
            { cache: 'no-store' },
            { retries: 1 }
          ).then((r) => r.json()),
          fetchWithRetry(
            `${API_URL}/api/v1/waiting-list/barber/${resolvedBarberId}?date=${today}`,
            { headers: fetchHeaders, cache: 'no-store' },
            { retries: 1 }
          ).then((r) => r.json()),
        ]);
        if (!isMounted.current) return;
        if (slotRes.status === 'fulfilled' && slotRes.value?.success) setAvailability(slotRes.value.data);
        if (weekRes.status === 'fulfilled' && weekRes.value?.success) setWeeklyHours(weekRes.value.data || []);
        if (waitRes.status === 'fulfilled' && waitRes.value?.success) setWaiting(waitRes.value.data || []);
      } catch (error) {
        console.error('Timeline data fetch failed:', error);
      }
    }

    if (resolvedBarberId && isMounted.current) {
      fetchReviewStats(resolvedBarberId, token).catch(() => {});
    }
  }, [router]);

  const fetchReviewStats = async (barberId: string, token: string) => {
    try {
      const response = await fetchWithRetry(`${API_URL}/api/v1/barbers/${barberId}/reviews`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.success && isMounted.current) {
        setReviewStats(data.data);
        setAllReviews(data.data.recentReviews || []);
      }
    } catch (error) {
      console.error('Error fetching review stats:', error);
    }
  };

  const handleViewAllReviews = async () => {
    if (!barberId) return;
    setReviewLoading(true);
    setReviewModalVisible(true);
    try {
      const token = localStorage.getItem('token');
      const response = await fetchWithRetry(`${API_URL}/api/v1/barbers/${barberId}/reviews`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.success && isMounted.current) {
        setAllReviews(data.data.recentReviews || []);
        setReviewStats(data.data);
      }
    } catch (error) {
      console.error('Error fetching reviews:', error);
    } finally {
      if (isMounted.current) {
        setReviewLoading(false);
      }
    }
  };

  const handleRefresh = () => {
    if (!refreshing && isMounted.current) {
      setRefreshing(true);
      fetchDashboardData();
    }
  };

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  // The timeline draws a "now" marker, so the page needs the time — to the
  // minute, and only one re-render per minute (a same-value set is a no-op).
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
    };
    tick();
    const id = setInterval(tick, 60000);
    return () => clearInterval(id);
  }, []);

  // 'timeoff:changed' is the one schedule event the API already broadcasts (a
  // blocked-out day changes the working window the timeline is drawn against),
  // so it belongs in this list. A change to the weekly rota emits nothing yet —
  // that one is caught by the poll or by coming back to this page.
  useRealtime(['appointment:changed', 'waiting:changed', 'timeoff:changed', 'availability:changed'], fetchDashboardData, { pollMs: 60000 });

  const getNextAppointment = () => {
    if (appointments.length === 0) return null;

    const active = appointments
      .filter((a: any) => a.status !== 'cancelled' && a.status !== 'completed')
      .sort((a: any, b: any) => {
        if (a.time < b.time) return -1;
        if (a.time > b.time) return 1;
        return 0;
      });

    return active.length > 0 ? active[0] : null;
  };

  const handleUpdateStatus = async (appointment: any, newStatus: string) => {
    const token = localStorage.getItem('token');
    if (!token) return;

    // Previously this only acted on `data.success`, so a refused change did
    // nothing at all and a network failure only wrote to the console: the
    // barber tapped Complete and the appointment simply sat there unchanged.
    // Any failure is now classified, translated and offered for retry.
    // The retry re-runs this whole action: repeating only the request would
    // leave the card showing the old status after a successful retry.
    const attempt = async () => {
      const { ok } = await writeRequest(
        STATUS_ACTION[newStatus] ?? 'write.act.updateStatus',
        () =>
          fetch(`${API_URL}/api/v1/appointments/${appointment.id}/status`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: newStatus }),
          }),
        // The card's own status badge is the confirmation, so a "Saved" card
        // would be noise. A failure still speaks.
        { silentSuccess: true, retry: () => attempt() }
      );

      // The appointment is left exactly as it was when the write didn't land,
      // so the screen never disagrees with the server.
      if (!ok || !isMounted.current) return;

      // Optimistic update
      setAppointments((prev) =>
        prev.map((a) => (a.id === appointment.id ? { ...a, status: newStatus } : a))
      );
      // Recalc stats
      setAppointments((prev) => {
        const completed = prev.filter((a) => a.status === 'completed').length;
        const revenue = prev.filter((a) => a.status === 'completed').reduce((s, a) => s + (Number(a.service_price) || 0), 0);
        const bookedSlots = prev.filter((a) => a.status !== 'cancelled').length;
        setStats({ totalAppointments: prev.length, completed, revenue, availableSlots: Math.max(0, 20 - bookedSlots) });
        return prev;
      });
    };

    await attempt();
  };

  const handleAppointmentPress = (appointment: any) => {
    setSelectedAppointment(appointment);
  };

  const handleRescheduleAppointment = async (appointment: any, newDate: string, newTime: string) => {
    const token = localStorage.getItem('token');
    if (!token) return;

    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.reschedule',
        () =>
          fetch(`${API_URL}/api/v1/appointments/${appointment.id}/reschedule`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: newDate, time: newTime }),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );

      // A slot the server refused (already taken, outside hours) must not be
      // shown as moved — that was the old silent failure.
      if (!ok || !isMounted.current) return;

      setAppointments((prev) =>
        prev.map((a) => (a.id === appointment.id ? { ...a, date: newDate, time: newTime } : a))
      );
      setSelectedAppointment(null);
    };

    await attempt();
  };

  const activeRevenueData = timeRange === 'weekly' ? weekRevenue : monthRevenue;
  const totalRevenue = activeRevenueData.reduce((sum, item) => sum + item.amount, 0);

  // Day labels for monthly view
  const monthDayLabels = monthRevenue.map((item: any) => String(item.day));
  const nextAppointment = getNextAppointment();

  // One resolution of the day, shared by the progress card and the timeline.
  const shape = dayShape(appointments, availability, nowMinutes);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-emerald-200 border-t-emerald-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('barber.loadingDashboard')}</p>
        </div>
      </div>
    );
  }

  const content = (
    <div className="space-y-4 sm:space-y-5 max-w-5xl mx-auto">
      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-up">
        <div>
          <h2 className="page-title">{t('barber.dashWelcome', { name: barberData?.name || t('auth.barber') })}</h2>
          <p className="page-subtitle">{t('barber.dashSub')}</p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className={`btn-secondary ${isMobile ? 'hidden' : 'flex'} items-center gap-2 self-start`}
        >
          <IconRefresh className={refreshing ? 'animate-spin' : ''} width={15} height={15} />
          {t('common.refresh')}
        </button>
      </div>

      {/* ── Progress (most important) ── */}
      <div className="animate-fade-up">
        {/* Once the real availability is in, "slots" counts what actually fits
            in the gaps that are left. Until then the old estimate stands, so the
            card never flashes a figure it cannot support. */}
        <ProgressCard
          completed={stats.completed}
          total={stats.totalAppointments}
          revenue={stats.revenue}
          availableSlots={availability ? shape.freeSlots : stats.availableSlots}
        />
      </div>

      {/* ── Next Appointment (time-sensitive) ── */}
      <div className="animate-fade-up">
        {nextAppointment ? (
          <Card className="relative overflow-hidden p-4 sm:p-6" T={T}>
            <div className="absolute -top-10 -right-10 w-40 h-40 rounded-full blur-2xl" style={{ background: T.accentSubtle }} />
            <div className="relative">
              <p className="text-xs font-bold uppercase tracking-widest flex items-center gap-1.5" style={{ color: T.accentLight }}>
                <IconClock width={13} height={13} />
                {t('barber.nextAppointment')}
              </p>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mt-3">
                <div>
                  <p className="text-xl font-bold" style={{ color: T.text }}>{nextAppointment.client_name || t('barber.dashboard.unknown')}</p>
                  <p className="text-sm mt-0.5" style={{ color: T.textSecondary }}>{nextAppointment.service_name}</p>
                  <p className="text-sm mt-1 flex items-center gap-1.5" style={{ color: T.textMuted }}>
                    <IconCalendar width={14} height={14} />
                    {nextAppointment.date} {t('barber.calendar.atTime', { time: nextAppointment.time })}
                  </p>
                </div>
                <span className="badge self-start" style={{
                  backgroundColor: nextAppointment.client_credibility >= 80 ? '#10B98115' : '#F59E0B15',
                  color: nextAppointment.client_credibility >= 80 ? '#10B981' : '#F59E0B',
                }}>
                  {nextAppointment.client_credibility || 50}{t('barber.reliable')}
                </span>
              </div>
            </div>
          </Card>
        ) : (
          <Card className="p-4 sm:p-8 text-center" T={T}>
            <span className="empty-icon">
              <IconCalendar width={36} height={36} style={{ color: T.accentLight }} />
            </span>
            <p className="font-medium mt-2" style={{ color: T.text }}>{t('barber.noUpcoming')}</p>
            <p className="text-xs mt-1" style={{ color: T.textMuted }}>{t('nav.calendar')}</p>
            <button onClick={() => router.push('/barber/calendar')} className="mt-4 px-5 py-2 text-white text-sm font-semibold rounded-xl transition-colors" style={{ background: T.accent }}>
              {t('barber.bookNew')}
            </button>
          </Card>
        )}
      </div>

      {/* ── Today's timeline ──
          Sits between "who is next" and the full list, because it answers the
          one question a list of rows cannot: where the day is still open. It is
          hidden only when there is genuinely nothing to draw — no bookings and
          no working hours — so it never adds an empty box to the page. */}
      {/* Shown whenever the day is known — including a day off — and whenever
          there are bookings to place. Hiding it on a day off was the bug: the
          feature disappeared exactly when a barber went looking for it. */}
      {(appointments.length > 0 || !!availability) && (
        <div className="animate-fade-up">
          <Card className="p-4 sm:p-5" T={T}>
            <div className="flex items-center gap-3 mb-3">
              <SectionIcon icon={IconCalendarTime} T={T} />
              <div>
                <h3 className="text-lg font-bold" style={{ color: T.text, letterSpacing: '-0.03em' }}>
                  {shape.dayOff ? t('barber.timeline.dayOff') : t('barber.timeline.title')}
                </h3>
                <p className="text-[10px] mt-0.5" style={{ color: T.textMuted }}>
                  {shape.dayOff ? t('barber.timeline.dayOffSub') : t('barber.timeline.subtitle')}
                </p>
              </div>
            </div>
            <DayTimeline
              shape={shape}
              waiting={waiting}
              weeklyHours={weeklyHours}
              nowMinutes={nowMinutes}
              isMobile={isMobile}
              isDark={resolvedTheme === 'dark'}
              onSelect={handleAppointmentPress}
              /* A gap is only useful if you can put somebody in it, so tapping
                 one hands the calendar its walk-in form, already opened and
                 already set to that hour. The gap's length rides along so the
                 form can pick a service that actually fits it. */
              onFillGap={(time: string, minutes: number) =>
                router.push(`/barber/calendar?walkin=true&time=${time}&minutes=${minutes}`)
              }
              onOpenCalendar={() => router.push('/barber/calendar')}
              T={T}
            />
          </Card>
        </div>
      )}

      {/* ── Revenue Chart ──
          Upper half of the page, above the queue: the week's takings read as
          the headline figure, and the appointment list is the detail you
          scroll into to act on it. */}
      <div className="animate-fade-up">
        <RevenueChart
          data={activeRevenueData}
          totalRevenue={totalRevenue}
          labels={timeRange === 'monthly' ? monthDayLabels : undefined}
          title={timeRange === 'weekly' ? t('barber.revenueWeek') : t('barber.revenueMonth')}
          subtitle={timeRange === 'weekly' ? t('barber.revenueSub') : t('barber.revenueMonthSub')}
          timeRange={timeRange}
          setTimeRange={setTimeRange}
          chartType={timeRange === 'monthly' ? 'bars' : 'line'}
        />
      </div>

      {/* ── Reviews ──
          Sits above the queue with the revenue chart: the two are the day's
          scorecard — what it earned and how it was judged — read before you
          start working through the list below. */}
      <div className="animate-fade-up">
        <ReviewStatsCard stats={reviewStats?.stats} onViewAll={handleViewAllReviews} />
      </div>

      {/* ── Appointments ──
          The last card on the page, and deliberately so: it is the longest
          thing here, it is the only one that is purely a list, and everything
          above it — how the day is going, what is free, what it earned, how it
          was rated — is the context you want before you start working through
          it. Swipe right to complete, left to cancel, tap for the full record. */}
      <div className="animate-fade-up">
        <Card className="p-4 sm:p-5" T={T}>
        {appointments.length > 0 ? (
          <>
            {/* Header: the title, plus the size of the queue. The old row was
                a title alone under a stray `mb-8`, which read as a layout
                accident rather than a heading. */}
            <div className="flex items-center justify-between gap-3 mb-4">
              <h3 className="text-lg font-bold" style={{ color: T.text, letterSpacing: '-0.03em' }}>
                {t('barber.allAppointments')}
              </h3>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold flex-shrink-0" style={{ background: T.accentSubtle, color: T.accentLight, border: `1px solid ${T.accentBorder}` }}>
                {t('barber.countToday', { count: appointments.length })}
              </span>
            </div>

            <div>
              {appointments.map((appt: any, idx: number) => {
                const isCompleted = appt.status === 'completed';
                const isCancelled = appt.status === 'cancelled' || appt.status === 'no_show';
                const isActive = !isCompleted && !isCancelled;
                const isDone = isCompleted;

                // Group: show thin rule between status transitions
                const prev = idx > 0 ? appointments[idx - 1] : null;
                const prevActive = prev && prev.status !== 'completed' && prev.status !== 'cancelled' && prev.status !== 'no_show';
                const currActive = isActive;
                const showRule = prev && prevActive !== currActive;

                return (
                  <div key={appt.id}>
                    {/* Elegant section rule */}
                    {showRule && (
                      <div className="my-4 flex items-center">
                        <div className="flex-1" style={{ height: 1, background: T.cardBorder }} />
                      </div>
                    )}

                    <SwipeableCard
                      onSwipeRight={() => handleUpdateStatus(appt, 'completed')}
                      onSwipeLeft={() => handleUpdateStatus(appt, 'cancelled')}
                      rightLabel={t('barber.calendar.complete')}
                      leftLabel={t('common.cancel')}
                      disabled={isDone || isCancelled}
                      T={T}
                    >
                    <div
                      onClick={() => handleAppointmentPress(appt)}
                      className="group flex items-center cursor-pointer transition-all duration-300"
                      style={{ padding: '10px 0' }}
                    >
                      {/* ── Time ── */}
                      <div className="flex-shrink-0 w-16 text-right pr-4">
                        <span
                          className="text-[18px] font-bold tabular-nums leading-none"
                          style={{
                            color: isActive ? T.text : T.textMuted,
                            letterSpacing: '-0.04em',
                          }}>
                          {appt.time?.slice(0, 5) || appt.time}
                        </span>
                      </div>

                      {/* ── Vertical rule ── */}
                      <div className="flex-shrink-0 relative">
                        <div className="w-px h-8" style={{ background: isActive ? T.accent : T.cardBorder }} />
                        {isActive && (
                          <div
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-[2px] w-[4px] h-[4px] rounded-full"
                            style={{ background: T.accent, boxShadow: `0 0 8px ${T.accent}40` }}
                          />
                        )}
                      </div>

                      {/* ── Client ── */}
                      <div className="flex-1 min-w-0 px-4">
                        <p
                          className="text-sm font-semibold truncate"
                          style={{
                            color: isDone || isCancelled ? T.textMuted : T.text,
                            letterSpacing: '-0.01em',
                          }}>
                          {appt.client_name || t('barber.dashboard.unknown')}
                        </p>
                        <p className="text-[11px] mt-px truncate" style={{ color: T.textMuted }}>
                          {appt.service_name}
                        </p>
                      </div>

                      {/* ── Price ── */}
                      <div className="flex-shrink-0">
                        <span
                          className="text-base font-bold tabular-nums"
                          style={{
                            color: isDone || isCancelled ? T.textMuted : T.text,
                            letterSpacing: '-0.02em',
                          }}>
                          {Number(appt.service_price) || 0}<span className="text-xs font-medium">€</span>
                        </span>
                      </div>
                    </div>
                    </SwipeableCard>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="py-24 text-center">
            <p className="text-4xl mb-4">✂️</p>
            <p className="text-base font-semibold" style={{ color: T.text }}>{t('barber.noAppointments')}</p>                    <p className="text-sm mt-1.5" style={{ color: T.textMuted }}>{t('barber.scheduleClear')}</p>
          </div>
        )}
        </Card>
      </div>

      <ReviewDetailsModal
        visible={reviewModalVisible}
        onClose={() => setReviewModalVisible(false)}
        reviews={allReviews}
        loading={reviewLoading}
      />

      <AppointmentDetailsModal
        appointment={selectedAppointment}
        onClose={() => setSelectedAppointment(null)}
        onComplete={(appt) => handleUpdateStatus(appt, 'completed').then(() => setSelectedAppointment(null))}
        onCancel={(appt) => handleUpdateStatus(appt, 'cancelled').then(() => setSelectedAppointment(null))}
        onReschedule={handleRescheduleAppointment}
        t={t}
      />
    </div>
  );

  return (
    <PullToRefresh onRefresh={handleRefresh} isRefreshing={refreshing}>
      {content}
    </PullToRefresh>
  );
}
