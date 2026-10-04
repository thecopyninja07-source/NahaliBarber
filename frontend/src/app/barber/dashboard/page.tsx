// frontend/src/app/barber/dashboard/page.tsx
// Barber Dashboard — Overview with stats, appointments, revenue chart, and reviews

'use client';

import { useState, useEffect, useCallback, useId, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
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
import { formatMoney, formatAmount, currencySymbol } from '@/lib/money';
import { useTheme } from '@/lib/theme';
import { useRealtime } from '@/lib/useRealtime';
import {
  IconCalendar,
  IconCalendarTime,
  IconPlus,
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
  IconArrowRight,
} from '@/components/icons';
import { localDateStr, localTodayStr } from '@/lib/dates';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { writeRequest, reportWriteSuccess } from '@/lib/writeFeedback';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// ============================================
// THE DAY STRIP'S TYPE IS MEASURED, NOT CHOSEN
// ============================================
// Every label on the timeline has to fit a box whose width is the booking's own
// duration, so "how big can this time be?" has an exact answer — and the answer
// should be the biggest size that fits, not a size somebody picked once for one
// screen. These are the real rendered widths of the strings in this app's own
// tabular font, read out of the browser: `00:00` is 21.9 px at 8, 24.6 at 9,
// 27.3 at 10, 30.0 at 11 and 32.8 at 12, and the end time with its dash is
// 26.7 / 30.1 / 33.4 / 36.8 / 40.1. Estimating a glyph's advance is exactly how
// a label ends up one pixel too wide to read, which is why these are measured.
const TIME_WIDTH: Record<number, number> = { 8: 21.9, 9: 24.6, 10: 27.3, 11: 30.0, 12: 32.8 };
const RANGE_WIDTH: Record<number, number> = { 8: 26.7, 9: 30.1, 10: 33.4, 11: 36.8, 12: 40.1 };
// `15m`, the duration a free gap prints.
const GAP_WIDTH: Record<number, number> = { 9: 19.6, 11: 23.1 };
const TIME_SIZES = [12, 11, 10, 9, 8];
const TIME_CLASS: Record<number, string> = {
  8: '!text-[8px] tracking-tight',
  9: '!text-[9px] tracking-tight',
  10: '!text-[10px] tracking-tight',
  11: '!text-[11px] tracking-tight',
  12: '!text-[12px] tracking-tight',
};

/** The biggest time that fits a block with this much room left in it. */
const fitTime = (room: number, largest: number) =>
  TIME_SIZES.find((size) => size <= largest && TIME_WIDTH[size] <= room) ?? 8;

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
  const { t, locale } = useI18n();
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
              { val: formatMoney(revenue, locale), label: t('barber.revenue'), color: 'text-emerald-500 dark:text-emerald-300' },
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
  const { t, dateLocale } = useI18n();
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
                    <span className="text-xs text-gray-400">{new Date(review.created_at).toLocaleDateString(dateLocale)}</span>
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
  const { t, locale } = useI18n();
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
        <p className="mt-0.5 text-sm font-bold tabular-nums" style={{ color: viz.tipText }}>{formatMoney(payload[0].value, locale)}</p>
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
            <p className="text-xl font-bold tabular-nums" style={{ color: T.accentLight }}>{formatMoney(totalRevenue, locale)}</p>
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
              <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: viz.axis }} tickFormatter={(v) => formatAmount(v)} width={48} />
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
              <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: viz.axis }} tickFormatter={(v) => formatAmount(v)} width={48} />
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
          {t('barber.heatmap.avg')}: <span className="font-bold tabular-nums" style={{ color: T.accentLight }}>{formatMoney(average, locale)}</span>
        </span>
        {peak && (
          <span className="text-[10px] font-medium" style={{ color: T.textMuted }}>
            {t('barber.heatmap.bestDay')}: <span className="font-bold" style={{ color: T.accentLight }}>{peak.name} · {formatMoney(peak.value, locale)}</span>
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

// Durations read through the timeline and progress card in every locale, so
// the units are words from the dictionary — "5h 10m" inside an Arabic UI is a
// leftover English fragment, not a convention. Falls back to Latin units only
// if the keys are missing.
const DurationText = ({ minutes }: { minutes: number }) => {
  const { t } = useI18n();
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = Math.round(minutes % MINUTES_PER_HOUR);
  if (!hours) return <>{t('barber.timeline.min', { n: rest })}</>;
  if (!rest) return <>{t('barber.timeline.hour', { n: hours })}</>;
  return <>{t('barber.timeline.hourMin', { h: hours, m: rest })}</>;
};

// The day, resolved once. The progress card and the timeline both need the same
// working window and the same free capacity, and two copies of this arithmetic
// would drift apart the first time one of them changed.
const dayShape = (appointments: any[], availability: any, nowMinutes: number, today: string) => {
  const working = availability?.workingHours;
  const booked = (appointments || []).filter((appt: any) => appt.status !== 'cancelled');

  // New times the barber has offered and the client has not answered yet.
  // Their *proposed* slot is held (the server refuses to sell it), so it is
  // neither free nor booked — it has to be drawn in its own right, on the day
  // it is aimed at. An expired proposal is cleared by the server's sweep within
  // a minute, so "a proposed_time exists" is enough to draw it.
  const proposedToday = booked
    .filter((appt: any) => appt.proposed_time && localDateStr(appt.proposed_date) === today)
    .map((appt: any) => ({ appt, from: toMinutes(appt.proposed_time) as number }))
    .filter((entry: any) => entry.from !== null)
    .map((entry: any) => ({ ...entry, to: entry.from + (Number(entry.appt.duration_minutes) || 30) }));

  // The window is the server's working hours when it has them, widened by the
  // bookings themselves — and by any slot being offered, which must be visible
  // or the barber cannot see where they just sent somebody: a walk-in squeezed
  // in past closing belongs on the track, not clipped off the end of it.
  const starts = [toMinutes(working?.start), ...booked.map((appt: any) => toMinutes(appt.time)), ...proposedToday.map((entry: any) => entry.from)]
    .filter((n: number | null): n is number => n !== null);
  const ends = [
    toMinutes(working?.end),
    ...booked.map((appt: any) => (toMinutes(appt.time) ?? 0) + (Number(appt.duration_minutes) || 30)),
    ...proposedToday.map((entry: any) => entry.to),
  ].filter((n: number | null): n is number => n !== null);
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
    // Same rule the server applies (bookedRanges): the day's commitments are
    // the bookings AND the slots live proposals hold, so a hold must not be
    // drawn as sellable free time here.
    const obstacles = [
      ...booked.map((appt: any) => ({
        from: toMinutes(appt.time) ?? startMin,
        to: (toMinutes(appt.time) ?? startMin) + (Number(appt.duration_minutes) || 30),
      })),
      ...proposedToday.map((entry: any) => ({ from: entry.from, to: entry.to })),
    ].sort((a, b) => a.from - b.from);
    let cursor = startMin;
    for (const block of obstacles) {
      if (block.from > cursor) gaps.push({ from: cursor, to: block.from });
      cursor = Math.max(cursor, block.to);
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
    proposals: proposedToday,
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

const DayTimeline = ({ shape, waiting, weeklyHours, nowMinutes, isMobile, isDark, onSelect, onReschedule, onFillGap, onOpenCalendar, T }: any) => {
  const { t } = useI18n();
  const { booked, proposals, gaps, startMin, endMin, span, breakFrom, breakTo, bookedMinutes, freeMinutes, dayOff } = shape;
  const doneCount = booked.filter((appt: any) => appt.status === 'completed').length;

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
  // String form of DurationText for native tooltips, which cannot render JSX.
  const dur = (mins: number) =>
    mins >= 60
      ? (mins % 60
          ? t('barber.timeline.hourMin', { h: Math.floor(mins / 60), m: mins % 60 })
          : t('barber.timeline.hour', { n: Math.floor(mins / 60) }))
      : t('barber.timeline.min', { n: mins });
  const at = (minutes: number) => ((minutes - startMin) / span) * 100;
  const wide = (from: number, to: number) => Math.max(((to - from) / span) * 100, 0.7);
  // Pixel width of a slice of the track. Once the track scrolls, a percentage
  // no longer says how much room a label has — pixels do. Every "does this
  // name/word fit here" decision measures through this, so the floors are
  // honest at any density instead of tuned against one screen width.
  // It reads `paintedTrack`, not `trackWidth`: that is only the minimum the day
  // needs, and on a wider screen the element stretches to its container, so a
  // block is wider than the percentage maths alone says. Deciding a label's fit
  // against the smaller number is how a block that had room for its end time
  // went without one.
  const blockPx = (from: number, to: number) => (wide(from, to) / 100) * paintedTrack;
  const scrollRef = useRef<HTMLDivElement>(null);

  // A ten-hour day squeezed into a phone's width puts a 30-minute appointment
  // below the width of its own label, and two back-to-back bookings on top of
  // each other. So the axis keeps a fixed density and scrolls instead of
  // compressing, and it opens on the current hour — the part of the day the
  // barber is actually standing in — rather than always at opening time.
  // The desktop density is also what the name-width test below reads, so it is
  // set to roughly the width this card actually gets on a wide screen: the
  // floors stay honest instead of hiding names that would have fitted.
  // Phone density is the whole clarity question, because a phone's width is
  // fixed and a booking's width is its duration. At 56 px/hour the smallest
  // booking the shop sells — a 15-minute Buzz Cut — came out 14 px wide, a
  // third of the width its own start time needed, so the label was a smudge.
  // That is what "compressed" was, and it is a width problem, not a taste one:
  // 144 px/hour is the density at which that 15-minute booking is 36 px wide and
  // clears "09:00" at 12 px (32.8 px of type in 34 px of room). Below this the
  // narrowest block is back to 9-10 px type — legible only in the way a caption
  // is. The price is honest and worth stating: about two hours of the day are on
  // screen at a time, against five at the old density. Desktop keeps 92, where a
  // 15-minute booking is 26 px and the fitter hands it 8.
  const pxPerHour = isMobile ? 144 : 92;
  const trackWidth = Math.max((span / MINUTES_PER_HOUR) * pxPerHour, 300);

  // The width the track is actually painted at, measured rather than derived:
  // the element stretches to its container, so on a wide screen every booking
  // comes out wider than `trackWidth` promises. The drag gesture already
  // measured this on its own; doing it once, here, is what lets the blocks, the
  // gaps and the drag all answer "how much room is there?" with one number.
  const [trackViewport, setTrackViewport] = useState(0);
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const read = () => {
      const width = Math.round(el.getBoundingClientRect().width);
      setTrackViewport((prev) => (prev === width ? prev : width));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobile, trackWidth, startMin, endMin]);
  // Before the first measurement the minimum is the best honest answer; it is
  // never an over-estimate, so nothing is sized for room it does not have.
  const paintedTrack = trackViewport || trackWidth;

  // Which slice of the day the strip is showing. The barber's phone shows about
  // two hours of a nine-hour day, so "where am I?" is a question the strip
  // cannot answer on its own — and the answer has to come from somewhere that
  // does not cost the blocks their size.
  const [view, setView] = useState({ left: 0, width: 0 });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const read = () =>
      setView((prev) => {
        const next = { left: Math.round(el.scrollLeft), width: Math.round(el.clientWidth) };
        return prev.left === next.left && prev.width === next.width ? prev : next;
      });
    read();
    el.addEventListener('scroll', read, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(read);
      observer.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', read);
      observer?.disconnect();
    };
  }, [isMobile, trackWidth, startMin, endMin]);
  // How much of the day is on screen. 1 means all of it, which is what a wide
  // window gives — and then there is nothing for a day bar to find.
  const onScreenShare = view.width > 0 ? view.width / paintedTrack : 1;
  const minuteAt = (px: number) => Math.max(startMin, Math.min(endMin, startMin + (px / paintedTrack) * span));
  const panTo = (px: number) => {
    const el = scrollRef.current;
    if (!el) return;
    // Centred on the moment tapped: the barber is aiming at a time, not a page.
    el.scrollTo({ left: px - el.clientWidth / 2, behavior: 'smooth' });
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || nowMinutes < startMin || nowMinutes > endMin) return;
    el.scrollLeft = Math.max(0, (at(nowMinutes) / 100) * el.scrollWidth - el.clientWidth / 3);
    // Deliberately not keyed on `nowMinutes`: the clock ticks every minute, and
    // re-scrolling on every tick would yank the track out from under the barber.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMin, endMin, trackWidth]);

  // Every hour gets a rule, a tick and a label. Thinning them to every second
  // hour was the old behaviour, and it turned a 14:20 booking into an exercise
  // in interpolation between 13:00 and 15:00 — the axis exists to be read, not
  // to be calculated. Even hours stay the anchors (brighter, bolder); odd ones
  // are present but quiet.
  const hours: number[] = [];
  for (let m = Math.ceil(startMin / MINUTES_PER_HOUR) * MINUTES_PER_HOUR; m <= endMin; m += MINUTES_PER_HOUR) hours.push(m);
  const isMajorHour = (m: number) => m % (2 * MINUTES_PER_HOUR) === 0;
  // A half-hour tick only where there is room for it to mean something. At
  // phone density it would be a smudge, not a measurement.
  const halfHourTicks = !isMobile && pxPerHour >= 80;

  // The appointment the barber is working towards: the next non-cancelled
  // booking still ahead of the clock. It gets the track's one spotlight, so
  // "what's next" is answered by looking, not by scanning times.
  const nextAppt = booked
    .filter((appt: any) => appt.status !== 'cancelled' && appt.status !== 'completed' && appt.status !== 'no_show')
    .map((appt: any) => ({ appt, from: toMinutes(appt.time) ?? startMin }))
    .filter(({ from }: any) => from >= nowMinutes)
    .sort((a: any, b: any) => a.from - b.from)[0]?.appt;

  // The appointment the clock is standing inside, if any. A day has at most one
  // of them, and "where am I right now?" should be answered by looking at the
  // track rather than by comparing the clock against a start time.
  const nowBlock = booked.find((appt: any) => {
    if (appt.status === 'completed' || appt.status === 'no_show') return false;
    const from = toMinutes(appt.time) ?? startMin;
    return from <= nowMinutes && nowMinutes < from + (Number(appt.duration_minutes) || 30);
  });

  // ── Drag to reschedule ──────────────────────────────────────────────────
  // Moving a booking is the second most common thing a barber does with the
  // day, after reading it — and it used to take: open the card, tap
  // "Reschedule", type a time, save. Dragging the block where it belongs
  // answers the same question in one gesture, and the ghost is the
  // confirmation: the new window is visible before the barber lets go.
  //
  // The whole track is the drop surface, so nothing needs to be hit exactly —
  // the ghost snaps to five minutes and turns red on a collision, the same
  // collision the server would refuse.
  //
  // Armed for a fine pointer (mouse/pen) only. On a touch screen this gesture
  // is the timeline's horizontal pan, and a block cannot tell the two apart
  // without `touch-action: none` — which would take the pan away from the
  // barber on the one axis the timeline exists to scroll. Touch gets the
  // two-step move described below instead: hold to lift, tap a gap to drop.
  const DRAG_SNAP = 5;      // minutes the ghost settles on
  const DRAG_THRESHOLD = 4; // px of travel before a press counts as a drag
  // Holding a drag near the edge of the box scrolls the day under the pointer.
  // Without it the gesture is bounded by the cadre: at phone density one screen
  // of finger travel is about two hours, so a morning booking could never be
  // moved to the afternoon in one motion — the drag simply ran out of box. The
  // speed is in MINUTES, not pixels, because pixels mean different spans at
  // different densities: 90 minutes a second crosses a nine-hour day in six.
  const DRAG_EDGE_PX = 64;         // how close to an edge the scroll begins
  const DRAG_EDGE_MIN_PER_S = 90;  // minutes of day scrolled per second, at the edge
  const trackRef = useRef<HTMLDivElement>(null);
  const pressRef = useRef<{ pointerId: number; startX: number; startScroll: number; appt: any; moved: boolean } | null>(null);
  // Where the pointer is, kept in a ref: the edge-scroll loop runs outside
  // React's render cycle and must not wait for the next pointermove to know
  // where the finger is.
  const dragPointerX = useRef<number | null>(null);
  const dragRef = useRef<{ appt: any; target: number; dur: number; valid: boolean } | null>(null);
  // A drag ends in a click on the block it started from; that click is the
  // drag's shadow, not a request to open the card. Keyed to the block that was
  // dragged and to the moment it was released, so it can never eat a later,
  // genuine press — including a keyboard one, which arrives with no pointerdown
  // to clear it. Event timestamps rather than the clock: this runs in render.
  const suppressClick = useRef<{ id: string; at: number } | null>(null);
  const swallowedClick = (appt: any, at: number) => {
    const mark = suppressClick.current;
    if (!mark || mark.id !== appt.id || at - mark.at > 300) return false;
    suppressClick.current = null;
    return true;
  };
  const [drag, setDrag] = useState<{ appt: any; target: number; dur: number; valid: boolean } | null>(null);
  const setGhost = (next: { appt: any; target: number; dur: number; valid: boolean } | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  // History is not draggable: completed, cancelled and no-show blocks are a
  // record of what happened, not a plan that can be moved.
  const draggable = (appt: any) =>
    appt.status !== 'completed' && appt.status !== 'cancelled' && appt.status !== 'no_show';

  // ── Touch: lift, then drop ──────────────────────────────────────────────
  // A thumb has no second button and the ghost above would be sitting under
  // the finger reading it, so on a phone the move is two ordinary gestures
  // instead of one: hold a block until it lifts, then tap the gap it belongs
  // in. Nothing is `touch-action: none` — the hold only arms once the finger
  // settles, so travel before that is a pan and the browser keeps the
  // gesture; once a block is in hand the timeline still scrolls under it, which
  // is how the barber reaches a gap that is off the screen.
  const LIFT_HOLD_MS = 420;  // how long a finger must settle on a block
  const LIFT_SLOP_PX = 10;   // travel that means "panning", not "holding"
  const liftTimer = useRef<number | null>(null);
  const liftTouch = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  // The block whose finger-up ends the hold. That release leaves a click
  // behind, which is the lift's shadow rather than a request to open the card.
  const liftRelease = useRef<string | null>(null);
  const [liftedId, setLiftedId] = useState<string | null>(null);
  // Only the id is held in state; the booking itself is resolved against the
  // day on screen every render. A refresh (or a cancel from another device)
  // therefore cannot leave a move aimed at a booking that has since gone, and
  // if the appointment moved under the barber's finger, the new time is the
  // one the drop is measured from.
  const lifted = liftedId ? (booked.find((appt: any) => appt.id === liftedId && draggable(appt)) ?? null) : null;
  const setLifted = (appt: any) => setLiftedId(appt ? appt.id : null);
  const endLift = () => {
    if (liftTimer.current !== null) { window.clearTimeout(liftTimer.current); liftTimer.current = null; }
    liftTouch.current = null;
  };
  const liftedFrom = lifted ? (toMinutes(lifted.time) ?? startMin) : null;
  const liftedDur = lifted ? (Number(lifted.duration_minutes) || 30) : 0;
  // Where a tap on this gap would actually land the block: the start of the
  // gap, or the next five-minute mark, whichever is later. A gap that has
  // already partly gone by is still usable from now on, which is exactly how
  // the day's sellable time is counted — no point dimming a slot the barber can
  // see and use.
  const dropAt = (gap: { from: number; to: number }) => {
    if (!lifted) return gap.from;
    const nowSnapped = Math.ceil(nowMinutes / DRAG_SNAP) * DRAG_SNAP;
    return Math.max(gap.from, nowSnapped);
  };
  // A gap may only take the block if it holds it whole from that landing point
  // AND nothing already owns that landing — a slot a live proposal is holding is
  // as taken as a booking (see landingBlocked). Anything else stays a gap, it
  // just stops being an answer — the server would refuse the drop and the
  // barber would have learned nothing from the tap.
  const dropTarget = (gap: { from: number; to: number }) =>
    !!lifted && gap.to - dropAt(gap) >= liftedDur && !landingBlocked(lifted, dropAt(gap), liftedDur);

  // Every refusal the server's own booking check applies (bookedRanges), stated
  // once and used by both ways of aiming a move: the drag ghost and the
  // lift-then-tap-a-gap drop. A slot held by a live reschedule proposal is as
  // taken as a booking — the server refuses it — so the client refuses it here
  // first, instead of offering a landing that comes back as a 409. The moved
  // appointment's own hold never blocks its own move, mirroring bookedRanges,
  // which excludes the row being moved.
  const landingBlocked = (appt: any, target: number, dur: number) => {
    const clashes = booked.some((other: any) => {
      if (other.id === appt.id) return false;
      const otherFrom = toMinutes(other.time) ?? startMin;
      const otherTo = otherFrom + (Number(other.duration_minutes) || 30);
      return target < otherTo && target + dur > otherFrom;
    });
    const held = proposals.some((entry: any) =>
      entry.appt.id !== appt.id && target < entry.to && target + dur > entry.from);
    const inBreak = breakFrom !== null && breakTo !== null && target < breakTo && target + dur > breakFrom;
    const past = target < nowMinutes;
    return clashes || held || inBreak || past;
  };

  const resolveDrop = (appt: any, rawMinutes: number) => {
    const dur = Number(appt.duration_minutes) || 30;
    const target = Math.max(startMin, Math.min(Math.round(rawMinutes / DRAG_SNAP) * DRAG_SNAP, endMin - dur));
    // Everything the server refuses is refused here first, in red, while the
    // barber can still change their mind — rather than bouncing back with an
    // error notice after the fact.
    return { appt, target, dur, valid: !landingBlocked(appt, target, dur) };
  };

  const onBlockPointerDown = (event: ReactPointerEvent, appt: any) => {
    if (event.pointerType === 'touch') {
      // Lift on a settled finger. A quick tap still belongs to the card and a
      // moving finger still belongs to the pan — only a finger that lands and
      // stays means "pick this up".
      if (!draggable(appt)) return;
      endLift();
      liftTouch.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      liftTimer.current = window.setTimeout(() => {
        liftTimer.current = null;
        liftRelease.current = appt.id;
        setLiftedId(appt.id);
        // The only confirmation a held finger can feel.
        navigator.vibrate?.(15);
      }, LIFT_HOLD_MS);
      return;
    }
    if (event.button !== 0 || !draggable(appt)) return;
    pressRef.current = { pointerId: event.pointerId, startX: event.clientX, startScroll: scrollRef.current?.scrollLeft ?? 0, appt, moved: false };
    dragPointerX.current = event.clientX;
  };

  // Where the drag currently points. The day may have scrolled under the
  // pointer since the press, and the appointment belongs to the day rather than
  // to the box — so the scroll is added to the travel. That is what keeps the
  // ghost under the finger while the strip moves underneath it, instead of
  // sliding away exactly when the barber needs to see where it will land.
  const ghostFromPointer = (clientX: number) => {
    const press = pressRef.current;
    if (!press) return;
    const width = trackRef.current?.getBoundingClientRect().width || paintedTrack;
    const scrolled = (scrollRef.current?.scrollLeft ?? 0) - press.startScroll;
    const from = toMinutes(press.appt.time) ?? startMin;
    const next = resolveDrop(press.appt, from + ((clientX - press.startX + scrolled) * span) / width);
    // The drop snaps to five minutes, so a scroll under a parked finger changes
    // the answer far less often than it changes the pixels. Re-rendering fifty
    // blocks sixty times a second to draw the same ghost is how a smooth feature
    // turns into a stuttering one.
    const current = dragRef.current;
    if (current && current.appt === next.appt && current.target === next.target && current.valid === next.valid) return;
    setGhost(next);
  };

  const onBlockPointerMove = (event: ReactPointerEvent, appt: any) => {
    const touch = liftTouch.current;
    if (touch && touch.pointerId === event.pointerId) {
      // Moving before the hold completes is the barber panning, not holding: the
      // scroller gets the gesture back and no block is lifted.
      if (Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > LIFT_SLOP_PX) endLift();
      return;
    }
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const dx = event.clientX - press.startX;
    if (!press.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      press.moved = true;
      suppressClick.current = { id: appt.id, at: event.timeStamp };
      // Captured so the ghost keeps tracking when the pointer leaves the
      // block — which for a 30-minute appointment is almost immediately.
      try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch { /* not fatal */ }
    }
    dragPointerX.current = event.clientX;
    ghostFromPointer(event.clientX);
  };

  // The edge scroll. One loop while a block is in hand: if the pointer is inside
  // the edge zone, the day moves and the ghost is re-aimed from the same pointer
  // position — the finger has not moved, the day has. Ramped by how deep into
  // the zone the pointer is, so a nudge scrolls slowly and a finger held at the
  // very edge scrolls at full speed.
  // TIMER, NOT `requestAnimationFrame`: rAF is driven by the compositor and is
  // simply not delivered while the page is treated as hidden, which would make
  // this silently do nothing in exactly the case a barber uses it — mid-drag,
  // one hand on the phone. A timer keeps running when rAF does not.
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) {
      dragPointerX.current = null;
      return;
    }
    let last: number | null = null;
    const id = window.setInterval(() => {
      const now = Date.now();
      // Clamped: a throttled tick must not fling the day forward.
      const elapsed = last === null ? 0 : Math.min(64, now - last);
      last = now;
      const el = scrollRef.current;
      const x = dragPointerX.current;
      if (!el || x === null || el.scrollWidth <= el.clientWidth + 1) return;
      const box = el.getBoundingClientRect();
      const toLeft = x - box.left;
      const toRight = box.right - x;
      const depth = DRAG_EDGE_PX - Math.min(toLeft, toRight);
      if (depth <= 0) return;
      const trackPx = trackRef.current?.getBoundingClientRect().width || paintedTrack;
      const pxPerSecond = (DRAG_EDGE_MIN_PER_S / span) * trackPx;
      const travel = pxPerSecond * (depth / DRAG_EDGE_PX) * (elapsed / 1000);
      const before = el.scrollLeft;
      el.scrollLeft = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, before + (toLeft < toRight ? -travel : travel)));
      if (el.scrollLeft !== before) ghostFromPointer(x);
    }, 16);
    return () => window.clearInterval(id);
    // Re-armed when the day's shape or scale changes, so a drag that outlives a
    // background refresh is still aimed at the day that is on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging, startMin, endMin, trackWidth, booked.length]);

  const onBlockPointerUp = (event: ReactPointerEvent) => {
    // The release that ends a hold leaves its own click behind. Marking it here
    // is exact — this fires immediately before it — so the mark lands on the
    // lift's shadow rather than on a later, genuine press.
    if (liftRelease.current) {
      suppressClick.current = { id: liftRelease.current, at: event.timeStamp };
      liftRelease.current = null;
    }
    endLift();
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    pressRef.current = null;
    try { (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId); } catch { /* not fatal */ }
    const drop = dragRef.current;
    if (!press.moved || !drop) return; // a plain click falls through to onClick
    setGhost(null);
    if (!drop.valid) return; // snaps back to where it was
    const newTime = toClock(drop.target);
    if (newTime === toClock(toMinutes(press.appt.time) ?? startMin)) return;
    onReschedule(press.appt, press.appt.date, newTime);
  };

  const onBlockPointerCancel = () => {
    // A cancelled pointer fires no click, so any pending shadow mark would only
    // ever eat a real tap later.
    liftRelease.current = null;
    endLift();
    pressRef.current = null;
    setGhost(null);
  };

  // Escape is the standard escape hatch for a drag that is going nowhere.
  useEffect(() => {
    if (!drag) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (typeof event.timeStamp !== 'number') return;
      const dropped = dragRef.current;
      if (dropped) suppressClick.current = { id: dropped.appt.id, at: event.timeStamp };
      pressRef.current = null;
      setGhost(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drag]);

  // Escape puts a lifted block back where it was.
  useEffect(() => {
    if (!liftedId) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setLiftedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [liftedId]);

  const blockSkin = (status: string) => {
    if (status === 'no_show') {
      return { bg: isDark ? 'rgba(239,68,68,0.22)' : 'rgba(220,38,38,0.10)', border: 'rgba(239,68,68,0.55)', text: isDark ? '#fca5a5' : '#b91c1c' };
    }
    if (status === 'completed') {
      // Deliberately quiet: the work is done, the story now is what's next.
      return { bg: isDark ? 'rgba(107,114,128,0.13)' : 'rgba(100,116,139,0.08)', border: isDark ? 'rgba(107,114,128,0.28)' : 'rgba(100,116,139,0.22)', text: T.textMuted };
    }
    return { bg: isDark ? 'rgba(16,185,129,0.38)' : 'rgba(5,150,105,0.17)', border: 'rgba(16,185,129,0.55)', text: isDark ? '#eafff5' : '#065f46' };
  };

  // The day bar's marks take the blocks' hues but not their opacity. A completed
  // booking is drawn whisper-quiet on the strip on purpose — the story is what
  // is next — and at 0.13 alpha a mark six pixels wide on a thirty-pixel bar is
  // simply not there. The overview exists to be counted, so its marks are drawn
  // at a readable presence and the three states stay tellable apart at a glance.
  const overviewSkin = (status: string) => {
    if (status === 'no_show') {
      return { bg: isDark ? 'rgba(239,68,68,0.62)' : 'rgba(220,38,38,0.45)', border: 'rgba(239,68,68,0.75)' };
    }
    if (status === 'completed') {
      return { bg: isDark ? 'rgba(148,163,184,0.40)' : 'rgba(100,116,139,0.30)', border: isDark ? 'rgba(148,163,184,0.55)' : 'rgba(100,116,139,0.42)' };
    }
    return { bg: isDark ? 'rgba(16,185,129,0.62)' : 'rgba(5,150,105,0.45)', border: 'rgba(16,185,129,0.80)' };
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
            <span className="font-bold tabular-nums" style={{ color: T.accentLight }}><DurationText minutes={bookedMinutes} /></span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm" style={{ border: `1px dashed ${isDark ? 'rgba(52,211,153,0.55)' : 'rgba(5,150,105,0.45)'}` }} />
            {t('barber.timeline.free')}
            <span className="font-bold tabular-nums" style={{ color: T.accentLight }}><DurationText minutes={freeMinutes} /></span>
          </span>
          {doneCount > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-sm" style={{ background: isDark ? 'rgba(107,114,128,0.30)' : 'rgba(100,116,139,0.25)' }} />
              {t('barber.timeline.done')}
              <span className="font-bold tabular-nums" style={{ color: T.accentLight }}>{doneCount}</span>
            </span>
          )}
        </div>
        <span className="text-[10px] font-medium tabular-nums" style={{ color: T.textMuted }}>
          {toClock(startMin)} – {toClock(endMin)}
          {/* Drag is a fine-pointer gesture, so its hint only shows where it can
              actually be performed — and the phone gets the hint for the
              gesture it does have instead of one it cannot do. */}
          <span className="hidden sm:inline"> · {t('barber.timeline.dragHint')}</span>
          <span className="sm:hidden"> · {t('barber.timeline.holdHint')}</span>
        </span>
      </div>

      {/* A block in hand. The track alone cannot say so — the barber may have
          scrolled away from it — and "how do I put it back" should never be a
          guess.
          DELIBERATELY A BAR, NOT A TOAST: while it is up, the gap taps below
          mean "drop it here", and the bar is what makes that mode visible. */}
      {lifted && !drag && (
        <div
          className="flex items-center justify-between gap-2 mb-2 rounded-xl px-3 py-1.5 animate-fade-up"
          style={{
            background: isDark ? 'rgba(16,185,129,0.14)' : 'rgba(5,150,105,0.10)',
            border: `1px solid ${isDark ? 'rgba(52,211,153,0.55)' : 'rgba(5,150,105,0.45)'}`,
          }}
        >
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold truncate" style={{ color: T.text }}>
            <IconArrowRight width={13} height={13} style={{ color: T.accentLight, flexShrink: 0 }} />
            {t(lifted.client_name ? 'barber.timeline.moveHint' : 'barber.timeline.moveHintNoName', {
              time: toClock(liftedFrom ?? startMin),
              client: lifted.client_name || '',
            })}
          </span>
          <button
            type="button"
            onClick={() => setLifted(null)}
            className="shrink-0 rounded-lg px-2 py-1 text-[10px] font-semibold transition-colors"
            style={{ background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)', color: T.text }}
          >
            {t('barber.timeline.moveCancel')}
          </button>
        </div>
      )}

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
      {/* `select-none` + `manipulation` are what make a hold possible on a
          phone: without them a long press starts a text selection or the iOS
          callout instead of arming the lift, while panning and pinch-zoom stay
          exactly as they were. */}
      <div
        // Measured by the drag gesture and by every "does this label fit?"
        // decision above, so it is the one element whose real width matters.
        ref={trackRef}
        className="relative select-none"
        // The native long-press menu would win the gesture on some Android
        // builds and cancel the pointer before the hold ever arms, so the menu
        // is declined across the track. Nothing in it is right-clickable copy.
        onContextMenu={(event) => event.preventDefault()}
        style={{
          // Phone height is 106, not 120: at 120 px/hour a 30-minute booking was
          // 60 px wide and 83 px tall, and a strip of tall narrow blocks reads as
          // squeezed no matter how big the type is. 106 puts the blocks and the
          // hour labels on a squarer footing while still holding the four lines
          // the busiest block carries (time, end, name, status).
          height: isMobile ? 124 : 108,
          minWidth: trackWidth,
          touchAction: 'manipulation',
          WebkitTouchCallout: 'none',
        }}
      >
        {/* Quiet vertical rules at each hour. Time on an unmarked axis is a
            guess; with the rules, a block's start lands visibly on a line and
            the eye stops hunting for the bottom labels. */}
        {hours.map((m) => (
          <div
            key={`grid-${m}`}
            className="absolute pointer-events-none"
            style={{
              top: 0,
              bottom: 26,
              left: `${at(m)}%`,
              width: 1,
              background: T.cardBorder,
              opacity: isMajorHour(m) ? (isDark ? 0.6 : 0.7) : (isDark ? 0.26 : 0.34),
            }}
          />
        ))}
        {/* Hours gone by. This is the only cue that says which half of the day
            you are standing in, and it is what makes the gaps read as "left".
            Painted after the rules so it dims them in the past rather than
            competing with them in the future. */}
        <div className="absolute left-0 pointer-events-none" style={{ top: 0, bottom: 30, width: `${Math.min(100, Math.max(0, at(nowMinutes)))}%`, background: isDark ? 'rgba(0,0,0,0.30)' : 'rgba(15,23,42,0.05)' }} />

        {/* Break — not free, not booked. Named when the band can hold the
            word: a hatch pattern alone leaves the barber guessing whether that
            half hour is theirs or already sold. */}
        {breakFrom !== null && breakTo !== null && (
          <div
            className="absolute flex items-center justify-center"
            title={t('barber.timeline.break')}
            style={{
              top: 0,
              bottom: 30,
              left: `${at(breakFrom)}%`,
              width: `${wide(breakFrom, breakTo)}%`,
              background: `repeating-linear-gradient(45deg, ${T.cardBorder} 0 4px, transparent 4px 8px)`,
              borderLeft: `1px solid ${T.cardBorder}`,
              borderRight: `1px solid ${T.cardBorder}`,
            }}
          >
            {(wide(breakFrom, breakTo) / 100) * paintedTrack >= 40 && (
              <span
                className="px-1 text-[10px] sm:text-[8px] font-bold uppercase tracking-wide truncate"
                style={{ color: T.textMuted }}
              >
                {t('barber.timeline.break')}
              </span>
            )}
          </div>
        )}

        {/* Still sellable. Dashed, so it reads as absence of a booking rather
            than a booking of some other kind — and tappable, because the answer
            to "can I fit someone in?" should not be a dead end. */}
        {gaps.map((gap: { from: number; to: number }, i: number) => {
          const gapWidth = wide(gap.from, gap.to);
          const gapLen = gap.to - gap.from;
          // The gap's painted width, used to decide whether its duration can be
          // printed without a clip.
          const gapPx = (gapWidth / 100) * paintedTrack;
          // "15m" measures 23.1 px at the phone's 11 and 19.6 at the desktop's 9
          // (see GAP_WIDTH), and a gap pays only for its border. The smallest
          // slot the shop leaves — 15 minutes — is 36 px on a phone and 26 on a
          // narrow desktop track, so both clear this, while anything shorter
          // than a slot stays quiet.
          const showGapDuration = gapPx - 2 >= (isMobile ? GAP_WIDTH[11] : GAP_WIDTH[9]);
          // A held block changes what a gap is for. It stops meaning "somebody
          // could book this" and starts meaning "put it here" — and a gap that
          // cannot hold it (too short, or already behind the clock) stops being
          // an answer at all rather than a tap that fails.
          const isTarget = dropTarget(gap);
          const tooSmall = !!lifted && !isTarget;
          return (
            <button
              key={`gap-${i}`}
              type="button"
              onClick={() => {
                if (lifted) {
                  if (!isTarget) return;
                  const newTime = toClock(dropAt(gap));
                  // Dropping it back where it already is is not a move.
                  if (newTime !== toClock(liftedFrom ?? startMin)) onReschedule(lifted, lifted.date, newTime);
                  setLifted(null);
                  return;
                }
                onFillGap(toClock(gap.from), gapLen);
              }}
              title={lifted
                ? (isTarget
                    ? t('barber.timeline.moveTo', { time: toClock(dropAt(gap)) })
                    : `${toClock(gap.from)} – ${toClock(gap.to)} · ${dur(gapLen)}`)
                : `${toClock(gap.from)} – ${toClock(gap.to)} · ${dur(gapLen)} — ${t('barber.timeline.fillGap', { time: toClock(gap.from) })}`}
              className="absolute rounded-lg flex flex-col items-center justify-center gap-0.5 transition-all hover:scale-[1.02] hover:bg-emerald-500/15"
              style={{
                left: `${at(gap.from)}%`,
                width: `${gapWidth}%`,
                top: 6,
                bottom: 31,
                // While a block is in hand the free space is the answer, so the
                // sparse dash steps forward and the day's capacity reads at a
                // glance. A legal drop turns solid and brighter still: dashed is
                // "free", solid is "yours if you tap it", and the two must not
                // look alike while the move is live.
                border: isTarget
                  ? `2px solid ${isDark ? '#6ee7b7' : '#047857'}`
                  : `1.5px dashed ${drag
                      ? (isDark ? 'rgba(52,211,153,0.85)' : 'rgba(5,150,105,0.7)')
                      : (isDark ? 'rgba(52,211,153,0.55)' : 'rgba(5,150,105,0.45)')}`,
                background: isTarget
                  ? (isDark ? 'rgba(16,185,129,0.22)' : 'rgba(5,150,105,0.16)')
                  : drag
                    ? (isDark ? 'rgba(16,185,129,0.12)' : 'rgba(16,185,129,0.09)')
                    : (isDark ? 'rgba(16,185,129,0.05)' : 'rgba(16,185,129,0.04)'),
                opacity: tooSmall ? 0.35 : 1,
                cursor: lifted ? (isTarget ? 'pointer' : 'default') : 'pointer',
              }}
            >
              {isTarget ? (
                <>
                  <span className="text-[11px] sm:text-[9px] font-bold tabular-nums" style={{ color: isDark ? '#d1fae5' : '#065f46' }}>
                    {toClock(dropAt(gap))}
                  </span>
                  {gapWidth / 100 * paintedTrack >= 56 && (
                    <span className="inline-flex items-center gap-0.5 text-[8px] font-semibold animate-pulse" style={{ color: isDark ? '#a7f3d0' : '#047857' }}>
                      <IconArrowRight width={8} height={8} />
                      {t('barber.timeline.moveHere')}
                    </span>
                  )}
                </>
              ) : (
                <>
                  {/* The duration goes on every gap that can physically hold it,
                      not on every gap over half an hour. A 15-minute opening is
                      the smallest slot the shop leaves, and at phone density
                      that is a 30 px box — unlabelled it is a dark hole in the
                      day instead of an offer, which is a large part of why the
                      strip read as compressed. Measured in pixels, because a
                      minute threshold stops being a width once the track
                      scrolls (`gapLen >= 30` hid exactly the slots a barber
                      most wants to sell). */}
                  {showGapDuration && (
                    <span className="text-[11px] sm:text-[9px] font-bold tabular-nums" style={{ color: isDark ? '#6ee7b7' : '#059669' }}>
                      <DurationText minutes={gapLen} />
                    </span>
                  )}
                  {gapLen >= 60 && gapPx >= 48 && !lifted && (
                    <span className="inline-flex items-center gap-0.5 text-[8px] font-semibold" style={{ color: isDark ? '#34d399' : '#059669' }}>
                      <IconPlus width={8} height={8} />
                      {t('barber.timeline.fillGapShort')}
                    </span>
                  )}
                </>
              )}
            </button>
          );
        })}

        {/* The day itself. */}
        {booked.map((appt: any) => {
          const from = toMinutes(appt.time) ?? startMin;
          const to = from + (Number(appt.duration_minutes) || 30);
          const skin = blockSkin(appt.status);
          const blockWidth = wide(from, to);
          const isNext = nextAppt && appt.id === nextAppt.id;
          const canDrag = draggable(appt);
          const isDragging = drag?.appt?.id === appt.id;
          // In hand, waiting for the barber to tap where it belongs.
          const isLifted = lifted?.id === appt.id;
          // The one appointment the clock is inside: it fills as the minute
          // ticks, so how much of it is gone is visible instead of subtracted.
          const isNow = nowBlock?.id === appt.id;
          const elapsed = isNow ? Math.min(100, Math.max(0, ((nowMinutes - from) / (to - from)) * 100)) : 0;
          // This booking is out with the client: the block stays where the
          // appointment still is, and says so.
          const offer = proposals.find((entry: any) => entry.appt.id === appt.id);
          // Whether this block can hold a name at all, measured in pixels: a
          // percentage threshold would silently hide every name once the track
          // can scroll.
          const roomy = blockPx(from, to) >= 60;
          // The block's real painted width, used to decide how much type it can
          // hold without a clip.
          const px = blockPx(from, to);
          // What is left of the block once its border and gutter are paid for.
          // A 15-minute booking buys back 2 px by giving up its padding — that
          // hair is the slack its two stacked times are read with.
          const gutter = px < 40 ? 2 : px < 48 ? 4 : isMobile ? 14 : 18;
          const room = Math.max(0, px - gutter);
          // The biggest time this block can hold, then the same size for the
          // end: the two strings are the same five characters, so if the start
          // fits its box the end does too — a clip on one and not the other
          // would be a contradiction. One tier, not a stack of conditional
          // classes, because two `!text-[…]` utilities on the same node are
          // decided by stylesheet order rather than by width.
          const timeSize = fitTime(room, isMobile ? 12 : 10);
          const timeTier = TIME_CLASS[timeSize];
          // Five characters carry the zero; a block narrower than even 8 px type
          // needs is the only place it is worth shedding one for the space.
          const startText = room >= TIME_WIDTH[8] ? toClock(from) : toClock(from).replace(/^0/, '');
          // When the booking ends is the other half of the question this screen
          // exists to answer, so it is written on every block that can hold it:
          // with the dash where `–10:35` fits on one line, and as the bare end
          // time stacked under the start where only the five characters will.
          const rangeFit: 'full' | 'slim' | 'none' =
            room < TIME_WIDTH[8] ? 'none' : room >= RANGE_WIDTH[timeSize] ? 'full' : 'slim';
          // How much of this booking is left. Only the appointment the clock is
          // inside has an answer, and it is the one number a barber wants
          // without arithmetic: "am I running over?" is a glance, not a
          // subtraction. `nowMinutes` ticks every minute, so the count follows
          // the clock on its own.
          const minutesLeft = Math.max(0, to - nowMinutes);
          const countdown = t('barber.timeline.endsIn', { n: minutesLeft });
          // The status line is uppercase, letter-spaced and bold: measured at
          // ~5.6 px per character at 10 px ("12M LEFT" 48.2, "ENDS IN 12M" 65.2,
          // "NOW" 25.5 — the same per-character slope within a tenth), scaling
          // with the size. Derived from the string rather than fixed, because the
          // count is two digits today and one tomorrow, and French is longer than
          // English. The extra 4 px is slack for scripts this table was not
          // measured in.
          const statusSize = isMobile ? 10 : 8;
          const statusFits = (text: string) => room >= text.length * 5.6 * (statusSize / 10) + 4;
          // The countdown where the block can hold it, the plain word where it
          // cannot — and when only five minutes are left the line turns amber,
          // because that is the moment it stops being information.
          const nowStatus = isNow
            ? statusFits(countdown)
              ? countdown
              : statusFits(t('barber.timeline.now'))
                ? t('barber.timeline.now')
                : ''
            : '';
          const nowStatusColor = minutesLeft <= 5 ? (isDark ? '#fcd34d' : '#92400e') : skin.text;
          // Narrow blocks cannot print the count, so it still reaches the barber
          // through the tooltip and to a screen reader — the countdown is not a
          // decoration that may be dropped silently.
          const label = `${toClock(from)} – ${toClock(to)} · ${appt.client_name || ''} · ${appt.service_name || ''}${isNow ? ` · ${countdown}` : ''}`;
          return (
            <button
              key={appt.id}
              type="button"
              onClick={(event) => {
                // The click a drag or a lift leaves behind is not a request for
                // the card.
                if (swallowedClick(appt, event.timeStamp)) return;
                // While a block is in hand, every block tap is about the move:
                // the held one goes back where it was, and the others are not
                // what the barber is doing right now.
                if (lifted) {
                  if (lifted.id === appt.id) setLifted(null);
                  return;
                }
                onSelect(appt);
              }}
              onPointerDown={(event) => onBlockPointerDown(event, appt)}
              onPointerMove={(event) => onBlockPointerMove(event, appt)}
              onPointerUp={onBlockPointerUp}
              onPointerCancel={onBlockPointerCancel}
              title={
                isLifted
                  ? `${label} · ${t('barber.timeline.moveCancel')}`
                  : lifted
                    ? label
                    : offer
                      ? `${label} · ${t('barber.timeline.awaitingHint', { time: toClock(offer.from) })}`
                      : canDrag
                        ? `${label} · ${t('barber.timeline.dragHint')}`
                        : label
              }
              // A short booking keeps almost all of its width for the time: at
              // 15 minutes the 6 px gutters would eat a fifth of the block, and
              // at 20 they are the difference between "09:00" at 12 px and the
              // same time at 11. A block under 40 px gives up its gutter
              // entirely — that hair is the slack its two stacked times are read
              // with — because a clipped time is a worse look than type standing
              // close to its edge.
              // Centred rather than top-aligned: a block's height is fixed, so
              // it does not encode the booking's duration, and three lines
              // clinging to the top of a 79 px band is what made the strip look
              // half-empty and cramped at once.
              className={`absolute rounded-lg text-left overflow-hidden flex flex-col justify-center transition-transform hover:scale-[1.03] ${px < 40 ? 'px-0' : px < 48 ? 'px-px' : 'px-1.5 sm:px-2'}`}
              style={{
                left: `${at(from)}%`,
                width: `${blockWidth}%`,
                top: 6,
                bottom: 31,
                background: skin.bg,
                border: `1px solid ${skin.border}`,
                cursor: canDrag ? (isDragging ? 'grabbing' : 'grab') : 'pointer',
                ...(isNext ? { boxShadow: `0 0 0 1.5px ${isDark ? 'rgba(52,211,153,0.85)' : 'rgba(5,150,105,0.55)'}, 0 4px 14px ${isDark ? 'rgba(16,185,129,0.20)' : 'rgba(5,150,105,0.15)'}`, zIndex: 5 } : {}),
                // In progress outranks everything: it is the only block the
                // barber is responsible for this minute.
                ...(isNow ? { border: `1.5px solid ${isDark ? 'rgba(52,211,153,0.95)' : 'rgba(5,150,105,0.85)'}`, zIndex: 6 } : {}),
                // Out with the client: the same dashed amber as the slot that has
                // been offered, so the two read as one thing. On a 20-minute
                // booking there is no room for the word, and colour is what
                // survives at that size.
                ...(offer ? { border: `1.5px dashed ${isDark ? 'rgba(251,191,36,0.85)' : 'rgba(180,120,10,0.75)'}`, zIndex: 5 } : {}),
                // In hand, the block becomes the hole it left: the ghost above
                // is the appointment now, so the original must stop competing
                // with it.
                // Still the shorthand: mixing `border` with a bare
                // `borderStyle` means React has to remove that one property
                // when the drag ends, which is a genuine styling hazard (and a
                // warning in dev). `1px dashed` is exactly what the shorthand
                // plus the override rendered before.
                ...(isDragging ? { opacity: 0.28, border: `1px dashed ${skin.border}`, transform: 'none', boxShadow: 'none' } : {}),
                // In hand: the one block that is not where it belongs, so it
                // has to outrank "next", "in progress" and "waiting" — none of
                // which the barber is acting on this minute.
                ...(isLifted ? {
                  border: `2px solid ${isDark ? '#6ee7b7' : '#047857'}`,
                  boxShadow: `0 10px 24px ${isDark ? 'rgba(16,185,129,0.40)' : 'rgba(5,150,105,0.30)'}`,
                  transform: 'scale(1.05)',
                  zIndex: 9,
                  cursor: 'pointer',
                } : {}),
              }}
            >
              {/* How much of it is gone. Painted over the block's own tint and
                  under its text, ending exactly where the now line crosses. */}
              {isNow && (
                <span aria-hidden className="absolute inset-y-0 left-0 pointer-events-none" style={{ width: `${elapsed}%`, background: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(4,120,87,0.14)' }} />
              )}
              <>
                  {/* The start time is the one thing a block must always say.
                      A 15-minute Buzz Cut is the narrowest thing the shop
                      sells: 30 px on a phone and ~26 px on a narrow desktop
                      track, which is under the five characters of "09:00" at
                      10 px — so a sliver drops to 9, or 8, and tightens its
                      tracking. That is what keeps the time whole instead of
                      clipped to "09:4…".
                      The leading zero is only shed when the five characters
                      genuinely do not fit, because "9:00" next to "09:30" on
                      one axis is its own kind of unclear — and it is shed as a
                      last resort, not as a habit. */}
                  <span
                    className={`relative block font-bold tabular-nums leading-snug truncate ${timeTier}`}
                    style={{ color: skin.text }}
                  >
                    {startText}
                  </span>
                  {/* An en dash, not a second time: two stacked times read as two
                      bookings to a hurried eye, a range reads as one — where the
                      dash can be read rather than clipped. */}
                  {rangeFit === 'full' && (
                    <span className={`relative block font-medium tabular-nums leading-tight truncate ${timeTier}`} style={{ color: skin.text, opacity: 0.7 }}>
                      –{toClock(to)}
                    </span>
                  )}
                  {/* Where even the dash will not fit, the end time still gets
                      said: on its own line under the start, same size, dimmer.
                      The dimmer second line is what keeps two times reading as
                      one booking rather than two — and it is a better answer to
                      "when am I free?" than no end time at all. */}
                  {rangeFit === 'slim' && (
                    // A step down in size as well as in opacity: with no dash to
                    // say which of the two times is the end, hierarchy has to.
                    // One size smaller always fits, so this can never clip.
                    <span className={`relative block font-medium tabular-nums leading-tight truncate ${TIME_CLASS[Math.max(8, timeSize - 1)]}`} style={{ color: skin.text, opacity: 0.72 }}>
                      {toClock(to)}
                    </span>
                  )}
                  {roomy && (
                    <span className="relative block text-[12px] sm:text-[9px] font-medium truncate" style={{ color: skin.text, opacity: 0.85 }}>
                      {appt.client_name || t('barber.dashboard.unknown')}
                    </span>
                  )}
              </>
              {nowStatus && (
                <span className="relative block text-[10px] sm:text-[8px] font-bold uppercase tracking-wide leading-tight truncate" style={{ color: nowStatusColor }}>
                  {nowStatus}
                </span>
              )}
              {/* Gated on the word's own width rather than on the block being
                  "roomy": "now" is five pixels narrower than a time, and on a
                  15-minute block that is the difference between saying it and
                  not. */}
              {offer && statusFits(t('barber.timeline.awaiting')) && (
                <span className="relative block text-[10px] sm:text-[8px] font-bold uppercase tracking-wide leading-tight truncate" style={{ color: skin.text }}>
                  {t('barber.timeline.awaiting')}
                </span>
              )}
            </button>
          );
        })}

        {/* Times the barber has offered a specific client, still unanswered.
            Drawn hollow where they will land, because the appointment has NOT
            moved yet — and the slot is held, so it must not read as free. A
            proposal aimed at another day has no place on this track; the
            booking carries the "awaiting" line instead. */}
        {proposals.filter((entry: any) => entry.appt.proposed_time).map((entry: any) => {
          const width = (wide(entry.from, entry.to) / 100) * paintedTrack;
          return (
            <div
              key={`offer-${entry.appt.id}`}
              className="absolute rounded-lg pointer-events-none flex flex-col items-center justify-center px-1 overflow-hidden"
              title={`${toClock(entry.from)} – ${toClock(entry.to)} · ${entry.appt.client_name || ''} · ${t('barber.timeline.awaitingHint', { time: toClock(entry.from) })}`}
              style={{
                left: `${at(entry.from)}%`,
                width: `${wide(entry.from, entry.to)}%`,
                top: 6,
                bottom: 31,
                zIndex: 4,
                border: `1.5px dashed ${isDark ? 'rgba(251,191,36,0.85)' : 'rgba(180,120,10,0.75)'}`,
                background: isDark ? 'rgba(251,191,36,0.10)' : 'rgba(251,191,36,0.14)',
              }}
            >
              {width >= 60 && (
                <>
                  <span className="text-[11px] sm:text-[9px] font-bold tabular-nums leading-tight" style={{ color: isDark ? '#fcd34d' : '#92400e' }}>
                    {toClock(entry.from)}
                  </span>
                  <span className="text-[8px] font-semibold uppercase tracking-wide leading-tight truncate max-w-full" style={{ color: isDark ? '#fcd34d' : '#92400e' }}>
                    {t('barber.timeline.awaiting')}
                  </span>
                </>
              )}
            </div>
          );
        })}

        {/* Where the block would land. Above the day and the gaps, below the
            clock flag: the ghost is the headline while the pointer is down,
            but "how far from now is this" still has to read. Green means the
            slot is the barber's; red means the day already says otherwise. */}
        {drag && (
          <div
            className="absolute rounded-lg pointer-events-none flex flex-col items-center justify-center px-1 overflow-hidden"
            style={{
              left: `${at(drag.target)}%`,
              width: `${wide(drag.target, drag.target + drag.dur)}%`,
              top: 6,
              bottom: 31,
              zIndex: 15,
              background: drag.valid
                ? (isDark ? 'rgba(16,185,129,0.55)' : 'rgba(5,150,105,0.30)')
                : (isDark ? 'rgba(239,68,68,0.45)' : 'rgba(220,38,38,0.22)'),
              border: `1.5px dashed ${drag.valid
                ? (isDark ? '#6ee7b7' : '#047857')
                : (isDark ? '#fca5a5' : '#b91c1c')}`,
              boxShadow: drag.valid ? `0 6px 18px ${isDark ? 'rgba(16,185,129,0.30)' : 'rgba(5,150,105,0.22)'}` : 'none',
            }}
          >
            <span className="text-[10px] font-bold tabular-nums leading-tight" style={{ color: isDark ? '#ffffff' : drag.valid ? '#064e3b' : '#7f1d1d' }}>
              {toClock(drag.target)}
            </span>
            <span className="text-[8px] font-medium tabular-nums leading-tight" style={{ color: isDark ? '#ffffff' : drag.valid ? '#065f46' : '#991b1b', opacity: 0.85 }}>
              {toClock(drag.target + drag.dur)}
            </span>
            {!drag.valid && (
              <span className="text-[8px] font-bold leading-tight truncate max-w-full" style={{ color: isDark ? '#ffffff' : '#7f1d1d' }}>
                {t('barber.timeline.busy')}
              </span>
            )}
          </div>
        )}

        {/* Now — a line, a glowing head, and a minute flag. The flag rides the
            right edge when it would clip at the opening, so the time always
            reads, and it is the one element allowed to sit over the blocks. */}
        {nowMinutes >= startMin && nowMinutes <= endMin && (
          <div className="absolute inset-y-0 z-10 pointer-events-none" style={{ left: `${at(nowMinutes)}%` }}>
            <div className="absolute inset-y-0 w-px" style={{ background: T.accentLight, boxShadow: `0 0 8px ${T.accentLight}` }} />
            <div className="absolute -top-px -translate-x-1/2 w-2.5 h-2.5 rounded-full" style={{ background: T.accentLight, boxShadow: `0 0 0 3px ${isDark ? 'rgba(16,185,129,0.25)' : 'rgba(5,150,105,0.18)'}` }} />
            <div
              className="absolute -translate-y-0 rounded-md px-1 py-px text-[8px] font-bold tabular-nums leading-none"
              style={{
                top: 22,
                background: T.accentLight,
                color: isDark ? '#06281e' : '#ffffff',
                transform: at(nowMinutes) < 4 ? 'none' : at(nowMinutes) > 96 ? 'translateX(-100%)' : 'translateX(-50%)',
              }}
            >
              {toClock(nowMinutes)}
            </div>
          </div>
        )}
        {/* The ruler. A baseline with ticks under the track, so a block's edges
            can be read straight down into the hours instead of estimated
            against floating labels — the difference between a chart and a
            timetable. */}
        <div className="absolute left-0 right-0 pointer-events-none" style={{ bottom: 26, height: 1, background: T.cardBorder, opacity: isDark ? 0.55 : 0.6 }} />
        {hours.map((m) => (
          <div key={`tick-${m}`} className="absolute pointer-events-none" style={{ bottom: 20, height: 6, left: `${at(m)}%`, width: 1, background: T.cardBorder, opacity: isMajorHour(m) ? (isDark ? 0.7 : 0.75) : (isDark ? 0.35 : 0.42) }} />
        ))}
        {halfHourTicks && hours.slice(0, -1).map((m) => (
          <div key={`tick-half-${m}`} className="absolute pointer-events-none" style={{ bottom: 23, height: 3, left: `${at(m + 30)}%`, width: 1, background: T.cardBorder, opacity: isDark ? 0.28 : 0.34 }} />
        ))}

        {/* Clock. Every hour now — no gaps to fill in mentally. Even hours are
            the anchors, odd ones stay quiet but legible. The first and last
            labels butt against the ends instead of centering, because a centred
            label on the edge tick loses half its text outside the box. */}
        {hours.map((m) => {
          const major = isMajorHour(m);
          return (
            <span
              key={`hour-${m}`}
              className="absolute tabular-nums"
              style={{
                bottom: major ? 6 : 7,
                left: `${at(m)}%`,
                transform: m === hours[0] ? 'none' : m === hours[hours.length - 1] ? 'translateX(-100%)' : 'translateX(-50%)',
                color: major ? T.textSecondary : T.textMuted,
                // The ruler is the reference the whole axis is read against,
                // so on a phone it is set at reading size rather than at
                // decorative size — the blocks grew, and an axis that did not
                // would leave the strip looking scaled-down.
                fontSize: isMobile ? (major ? 13 : 11) : (major ? 9 : 8),
                fontWeight: major ? 600 : 400,
                opacity: major ? 1 : 0.8,
              }}
            >
              {toClock(m)}
            </span>
          );
        })}
      </div>
      </div>

      {/* The whole working day, at the width of the card.
          The strip answers "who is next, and when does it end". This answers the
          one question the strip cannot answer on a phone, where two hours of
          nine are on screen: how full is the day, and which part of it am I
          looking at. The marks are drawn in the block's own colours so the two
          pictures read as one, and the outlined window is the slice above.
          It is only rendered when there is something off screen to find. */}
      {onScreenShare < 0.97 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              // A keyboard activation carries no pointer position, so it steps
              // an hour instead of jumping to wherever zero happens to be.
              panTo(
                event.clientX <= rect.left
                  ? view.left + view.width / 2 + (MINUTES_PER_HOUR / span) * paintedTrack
                  : view.left - view.width / 2 + ((event.clientX - rect.left) / rect.width) * paintedTrack
              );
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              const step = (MINUTES_PER_HOUR / span) * paintedTrack;
              scrollRef.current?.scrollBy({ left: event.key === 'ArrowRight' ? step : -step, behavior: 'smooth' });
            }}
            aria-label={t('barber.timeline.dayOverview')}
            title={t('barber.timeline.dayOverview')}
            className="relative block w-full overflow-hidden"
            style={{
              height: 30,
              borderRadius: 10,
              background: isDark ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.045)',
              border: `1px solid ${T.cardBorder}`,
            }}
          >
            {booked.map((appt: any) => {
              const from = toMinutes(appt.time) ?? startMin;
              const to = from + (Number(appt.duration_minutes) || 30);
              const skin = overviewSkin(appt.status);
              return (
                <span
                  key={`overview-${appt.id}`}
                  aria-hidden
                  className="absolute"
                  style={{ left: `${at(from)}%`, width: `${Math.max(wide(from, to), 0.7)}%`, top: 5, bottom: 5, borderRadius: 3, background: skin.bg, border: `1px solid ${skin.border}` }}
                />
              );
            })}
            {gaps.map((gap: { from: number; to: number }, i: number) => (
              <span
                key={`overview-gap-${i}`}
                aria-hidden
                className="absolute"
                style={{ left: `${at(gap.from)}%`, width: `${Math.max(wide(gap.from, gap.to), 0.5)}%`, top: 10, bottom: 10, borderRadius: 3, background: isDark ? 'rgba(52,211,153,0.32)' : 'rgba(5,150,105,0.22)' }}
              />
            ))}
            {nowMinutes >= startMin && nowMinutes <= endMin && (
              <span aria-hidden className="absolute" style={{ left: `${at(nowMinutes)}%`, top: 0, bottom: 0, width: 1.5, background: isDark ? 'rgba(52,211,153,0.95)' : 'rgba(5,150,105,0.9)' }} />
            )}
            <span
              aria-hidden
              className="absolute pointer-events-none"
              style={{
                left: `${(view.left / paintedTrack) * 100}%`,
                width: `${Math.min(100, (view.width / paintedTrack) * 100)}%`,
                top: 2,
                bottom: 2,
                borderRadius: 7,
                background: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.06)',
                border: `1.5px solid ${T.accentLight}`,
              }}
            />
          </button>
          {/* Says out loud what the outlined slice means, so the window is a
              reading rather than a guess. */}
          <div className="flex items-center justify-between mt-1 text-[10px] font-medium tabular-nums" style={{ color: T.textMuted }}>
            <span>{toClock(startMin)}</span>
            <span style={{ color: T.accentLight }}>
              {t('barber.timeline.showing', {
                from: toClock(minuteAt(view.left)),
                to: toClock(minuteAt(view.left + view.width)),
              })}
            </span>
            <span>{toClock(endMin)}</span>
          </div>
        </div>
      )}
      </>
      )}

      {/* Waiting list: the other half of the same question. A gap is only worth
          knowing about if there is somebody to put it in. */}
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
  appointment, onClose, onComplete, onCancel, onReschedule, onWithdraw, t, locale,
}: {
  appointment: any;
  onClose: () => void;
  onComplete: (appt: any) => void;
  onCancel: (appt: any) => void;
  onReschedule: (appt: any, date: string, time: string) => void;
  onWithdraw: (appt: any) => void;
  t: any;
  locale: string;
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
  // A new time is out with the client. Nothing has moved, so the card has to
  // say what is being asked, and offer to take the question back.
  const proposalOpen = Boolean(appointment.proposed_time) && canAct;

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
    { icon: <IconWallet width={16} height={16} />, label: t('barber.dashboard.price'), value: formatMoney(appointment.service_price, locale) },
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
              <p className="ltr-run text-sm font-semibold" style={{ color: T.text }}>{appointment.client_phone}</p>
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

        {/* ── Open proposal ── */}
        {proposalOpen && !showReschedule && (
          <div className="mt-5 rounded-2xl p-3.5" style={{ background: T.surface, border: `1.5px dashed ${resolvedTheme === 'dark' ? 'rgba(251,191,36,0.55)' : 'rgba(180,120,10,0.45)'}` }}>
            <p className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: resolvedTheme === 'dark' ? '#fcd34d' : '#92400e' }}>
              {t('barber.proposal.pendingTitle')}
            </p>
            <p className="text-xs mt-1" style={{ color: T.textSecondary }}>
              {t('barber.proposal.pendingBody', {
                client: appointment.client_name || t('barber.dashboard.unknown'),
                date: appointment.proposed_date,
                time: appointment.proposed_time,
              })}
            </p>
            <button
              onClick={() => onWithdraw(appointment)}
              disabled={acting}
              className="mt-2.5 w-full py-2 rounded-xl text-xs font-semibold transition-all disabled:opacity-50"
              style={{ background: T.card, border: `1px solid ${T.cardBorder}`, color: T.text }}
            >
              {t('barber.proposal.withdraw')}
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
              {acting ? '...' : t('barber.proposal.send')}
            </button>
            {/* The barber must know this is a question, not a command — the
                appointment stays where it is until the client answers. */}
            <p className="text-[10px] mt-2 leading-snug" style={{ color: T.textMuted }}>
              {t('barber.proposal.sendHint')}
            </p>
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
  const { t, locale } = useI18n();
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

  /** Appointment ids with a move request in the air — see handleReschedule. */
  const rescheduleInFlight = useRef<Set<string>>(new Set());

  /**
   * Move an appointment — by dragging its block, or from the card.
   *
   * For a booked client the new time is a *proposal*: the server keeps the
   * appointment where it is, holds the offered slot, and asks the client, so the
   * notice says "the client has been asked" rather than "your change went
   * through".
   *
   * A walk-in is the exception and moves at once — there is no account behind it
   * that can answer. The server is the one that knows which case this is, so the
   * confirmation is written from its reply instead of being guessed here.
   */
  const handleRescheduleAppointment = async (appointment: any, newDate: string, newTime: string) => {
    const token = localStorage.getItem('token');
    if (!token) return;

    // One gesture, one request. A move can be triggered twice before the first
    // answer arrives — a drag repeated on the same block, the card's Reschedule
    // pressed again, a second tap on a gap — and each trigger used to be its own
    // PUT, so the client was asked twice about one move. The server also ignores
    // a repeat of the same offer (createProposal is idempotent by target); this
    // simply stops the UI from asking at all.
    if (rescheduleInFlight.current.has(appointment.id)) return;
    rescheduleInFlight.current.add(appointment.id);

    const attempt = async () => {
      const { ok, data } = await writeRequest(
        'write.act.reschedule',
        () =>
          fetch(`${API_URL}/api/v1/appointments/${appointment.id}/reschedule`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: newDate, time: newTime }),
          }),
        {
          // Silent here: the wording depends on the server's answer (proposal
          // held, or moved), so it is reported below, once we know which.
          silentSuccess: true,
          retry: () => attempt(),
        }
      );

      // A slot the server refused (taken, in the break, past) must not be
      // recorded as offered — that was the old silent failure.
      if (!ok || !isMounted.current) return;

      const proposal = data?.proposal;
      const fresh = data?.data;

      reportWriteSuccess('write.act.reschedule', proposal
        ? { title: 'write.proposalTitle', hint: 'write.proposalHint' }
        : { title: 'write.movedTitle', hint: 'write.movedHint' });

      setAppointments((prev) =>
        prev.map((a) => {
          if (a.id !== appointment.id) return a;
          if (!proposal) return { ...a, date: newDate, time: newTime };
          return {
            ...a,
            ...(fresh || {}),
            proposed_date: proposal.proposed_date,
            proposed_time: proposal.proposed_time,
            proposal_expires_at: proposal.proposal_expires_at,
          };
        })
      );
      setSelectedAppointment(null);
    };

    try {
      await attempt();
    } finally {
      // Released even when the request threw, or the guard would go stale and
      // leave that appointment's Reschedule silently dead for the session.
      rescheduleInFlight.current.delete(appointment.id);
    }
  };

  /** Take back a proposal the client has not answered yet. */
  const handleWithdrawProposal = async (appointment: any) => {
    const token = localStorage.getItem('token');
    if (!token) return;

    const { ok } = await writeRequest('write.act.withdrawProposal', () =>
      fetch(`${API_URL}/api/v1/appointments/${appointment.id}/reschedule`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` },
      }),
      { retry: () => handleWithdrawProposal(appointment) }
    );
    if (!ok || !isMounted.current) return;

    setAppointments((prev) =>
      prev.map((a) =>
        a.id === appointment.id
          ? { ...a, proposed_date: null, proposed_time: null, proposal_expires_at: null }
          : a
      )
    );
    setSelectedAppointment(null);
  };

  const activeRevenueData = timeRange === 'weekly' ? weekRevenue : monthRevenue;
  const totalRevenue = activeRevenueData.reduce((sum, item) => sum + item.amount, 0);

  // Day labels for monthly view
  const monthDayLabels = monthRevenue.map((item: any) => String(item.day));
  const nextAppointment = getNextAppointment();

  // One resolution of the day, shared by the progress card and the timeline.
  const shape = dayShape(appointments, availability, nowMinutes, localTodayStr());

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
              /* Dragging a block hands the same reschedule write the card's
                 Reschedule button uses, so a move reports refusals the same way
                 however it was made. */
              onReschedule={handleRescheduleAppointment}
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
                      </div>                      {/* ── Price ── */}
                      <div className="flex-shrink-0 flex flex-col items-end gap-1">
                        <span
                          className="text-base font-bold tabular-nums"
                          style={{
                            color: isDone || isCancelled ? T.textMuted : T.text,
                            letterSpacing: '-0.02em',
                          }}
                        >
                          {formatAmount(appt.service_price)}<span className="text-xs font-medium"> {currencySymbol(locale)}</span>
                        </span>
                        {/* Non-active rows keep the muted colours, but a covered
                            word is still needed for why: the swipe actions are
                            disabled here, so without a label a cancelled
                            booking reads as an ordinary one. */}
                        {isCancelled && (
                          <span
                            className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full"
                            style={{
                              color: appt.status === 'no_show' ? T.red : T.textSecondary,
                              background: appt.status === 'no_show' ? 'rgba(239,68,68,0.10)' : T.surfaceAlt,
                              border: `1px solid ${appt.status === 'no_show' ? 'rgba(239,68,68,0.25)' : T.cardBorder}`,
                            }}
                          >
                            {t(appt.status === 'no_show' ? 'status.no_show' : 'status.cancelled')}
                          </span>
                        )}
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
        onWithdraw={handleWithdrawProposal}
        t={t}
        locale={locale}
      />
    </div>
  );

  return (
    <PullToRefresh onRefresh={handleRefresh} isRefreshing={refreshing}>
      {content}
    </PullToRefresh>
  );
}
