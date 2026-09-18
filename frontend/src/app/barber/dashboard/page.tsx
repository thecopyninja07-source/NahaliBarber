// frontend/src/app/barber/dashboard/page.tsx
// Barber Dashboard — Overview with stats, appointments, revenue chart, and reviews

'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import { useRealtime } from '@/lib/useRealtime';
import {
  IconCalendar,
  IconCheck,
  IconWallet,
  IconStar,
  IconRefresh,
  IconClock,
  IconScissors,
  IconAward,
  IconUser,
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
// QUICK STATS CARD (MOBILE: stacked rows, DESKTOP: 3 separate)
// ============================================
const QuickStatsCard = ({ totalAppointments, completed, revenue }: any) => {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  return (
    <Card className="relative overflow-hidden p-4 sm:p-5 animate-fade-up" T={T}>
      <p className="text-sm font-semibold" style={{ color: T.accentLight }}>Quick Stats</p>
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center">
            <IconCalendar width={16} height={16} className="text-emerald-400" />
          </div>
          <div>
            <p className="text-2xl font-bold text-gray-900 leading-none">{totalAppointments}</p>
            <p className="text-[10px] text-gray-400 font-medium">Total Appts</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center">
            <IconCheck width={16} height={16} className="text-emerald-500" />
          </div>
          <div>
            <p className="text-2xl font-bold text-gray-900 leading-none">{completed}</p>
            <p className="text-[10px] text-gray-400 font-medium">Completed</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center">
            <IconWallet width={16} height={16} className="text-emerald-400" />
          </div>
          <div>
            <p className="text-2xl font-bold text-gray-900 leading-none">{revenue}€</p>
            <p className="text-[10px] text-gray-400 font-medium">Revenue</p>
          </div>
        </div>
      </div>
    </Card>
  );
};

// ============================================
// PROGRESS RING (COMPACT for side-by-side layout)
// ============================================
const ProgressRing = ({ pct, size = 110, stroke = 10 }: { pct: number; size?: number; stroke?: number }) => {
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const off = circ - (pct / 100) * circ;
  const gradId = 'rg-' + Math.random().toString(36).slice(2, 6);
  const glowId = 'gl-' + Math.random().toString(36).slice(2, 6);

  const ringColor = pct <= 25
    ? { from: '#ef4444', via: '#f87171', to: '#fca5a5' }
    : pct <= 50
    ? { from: '#f59e0b', via: '#fbbf24', to: '#fde68a' }
    : pct <= 75
    ? { from: '#0ea5e9', via: '#38bdf8', to: '#7dd3fc' }
    : { from: '#10b981', via: '#34d399', to: '#6ee7b7' };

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
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="#e5e7eb" strokeWidth={stroke} className="dark:stroke-[#303030]" />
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
  const totalCapacity = (completed || 0) + (availableSlots || 0);
  const pct = totalCapacity > 0 ? (completed / totalCapacity) * 100 : 0;

  return (
    <Card className="relative overflow-hidden p-4 sm:p-5 animate-fade-up" T={T}>
      <div className="flex items-center justify-between mb-3">
        <div>
          <p className="text-sm font-semibold" style={{ color: T.accentLight }}>{t('barber.todaysProgress')}</p>
          <p className="text-[10px] mt-0.5" style={{ color: T.textMuted }}>{t('barber.progressSub')}</p>
        </div>
        <span className="text-xl font-bold" style={{ color: '#10b981' }}>
          {Math.round(pct)}%
        </span>
      </div>
      {/* Ring centered on mobile, left on desktop */}
      <div className="flex flex-col items-center sm:flex-row sm:items-center sm:gap-5">
        <ProgressRing pct={pct} size={110} stroke={10} />
        <div className="flex-1 w-full">
          <div className="h-1.5 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden mb-4">
            <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(pct, 100)}%`, background: `linear-gradient(to right, ${pct <= 25 ? '#ef4444, #f87171' : pct <= 50 ? '#f59e0b, #fbbf24' : '#10b981, #34d399'})` }} />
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
  if (!stats || stats.totalReviews === 0) {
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
          <div className="flex"><StarDisplay rating={stats.averageRating} /></div>
          <p className="text-2xl font-bold text-gray-900 mt-1">{stats.averageRating.toFixed(1)}</p>
          <p className="text-[10px] text-gray-400">Average rating</p>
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
// REVENUE CHART (MULTI-COLORED SVG LINE)
// ============================================
const RevenueChart = ({ data, totalRevenue, labels, title, subtitle, timeRange, setTimeRange, chartType }: any) => {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  const [hoveredDay, setHoveredDay] = useState<number | null>(null);
  if (!data || data.length === 0) return null;

  const W = 500;
  const H = 160;
  const pad = { top: 25, bottom: 35, left: 15, right: 15 };
  const chartW = W - pad.left - pad.right;
  const chartH = H - pad.top - pad.bottom;
  const maxVal = Math.max(...data.map((d: any) => d.amount), 1);
  const allZero = data.every((item: any) => item.amount === 0);
  const barGradId = 'bg-' + Math.random().toString(36).slice(2, 6);

  const isBars = chartType === 'bars';

  // Color based on value relative to max (high contrast, shared by both charts)
  const getValueColor = (amount: number) => {
    if (amount === 0) return '#7f1d1d';
    const ratio = amount / maxVal;
    if (ratio < 0.2) return '#ef4444';       // red — low
    if (ratio < 0.4) return '#f97316';       // orange — below avg
    if (ratio < 0.6) return '#eab308';       // yellow — average
    if (ratio < 0.8) return '#3b82f6';       // blue — above avg
    return '#a855f7';                          // purple — peak
  };
  const COLOR_LEGS = [
    { color: '#ef4444', label: 'Low' },
    { color: '#f97316', label: 'Below avg' },
    { color: '#eab308', label: 'Average' },
    { color: '#3b82f6', label: 'Above avg' },
    { color: '#a855f7', label: 'Peak' },
  ];

  // ── Monthly stats ──
  const heatmapFlat = data.map((d: any, i: number) => ({ day: i + 1, amount: d.amount }));
  const bestDay = heatmapFlat.reduce((best: { day: number; amount: number }, d: { day: number; amount: number }) => d.amount > best.amount ? d : best, { day: 0, amount: 0 });
  const worstDayNonZero = heatmapFlat.filter((d: any) => d.amount > 0).reduce((w: { day: number; amount: number }, d: { day: number; amount: number }) => (d.amount < w.amount ? d : w), { day: 0, amount: Infinity } as { day: number; amount: number });
  const avgRevenue = Math.round(heatmapFlat.reduce((s: number, d: any) => s + d.amount, 0) / Math.max(heatmapFlat.filter((d: any) => d.amount > 0).length, 1));

  // Weekday averages (Mon=0 … Sun=6)
  const weekdaySums = [0, 0, 0, 0, 0, 0, 0];
  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];
  const now = new Date();
  heatmapFlat.forEach((d: { day: number; amount: number }) => {
    const dow = (new Date(now.getFullYear(), now.getMonth(), d.day).getDay() + 6) % 7;
    weekdaySums[dow] += d.amount;
    weekdayCounts[dow]++;
  });
  const weekdayAvgs = weekdaySums.map((s, i) => weekdayCounts[i] ? s / weekdayCounts[i] : 0);
  const busiestWeekday = weekdayAvgs.indexOf(Math.max(...weekdayAvgs));


  const getBarLabel = (index: number) => {
    if (labels && labels[index] !== undefined) return labels[index];
    return '';
  };

  const getLineLabel = (index: number) => {
    if (labels && labels[index] !== undefined) return labels[index];
    return [t('days.0'), t('days.1'), t('days.2'), t('days.3'), t('days.4'), t('days.5'), t('days.6')][index] || '';
  };

  // ── LINE CHART (weekly) ──
  const chartGradId = 'cg-' + Math.random().toString(36).slice(2, 6);
  const dotGlowId = 'dg-' + Math.random().toString(36).slice(2, 6);

  const pts = data.map((item: any, i: number) => {
    const x = pad.left + (i / Math.max(data.length - 1, 1)) * chartW;
    const y = pad.top + chartH - (item.amount / maxVal) * chartH;
    return { x, y, amount: item.amount, day: i };
  });

  const catmullRom = (points: { x: number; y: number }[]) => {
    if (points.length < 2) return '';
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[Math.max(i - 1, 0)];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[Math.min(i + 2, points.length - 1)];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
    }
    return d;
  };
  const linePath = catmullRom(pts);
  const areaPath = linePath + ` L ${pts[pts.length - 1].x} ${pad.top + chartH} L ${pts[0].x} ${pad.top + chartH} Z`;

  return (
    <Card className="relative overflow-hidden p-4 sm:p-5 animate-fade-up" T={T}>
      <div className="flex items-center justify-between mb-4">
        <div>
          <p className="text-sm font-semibold" style={{ color: T.accentLight }}>{title || t('barber.revenueWeek')}</p>
          <p className="text-[10px] mt-0.5" style={{ color: T.textMuted }}>{subtitle || t('barber.revenueSub')}</p>
        </div>
        <div className="flex items-center gap-3">
          {timeRange && setTimeRange && (
            <div className="flex gap-0.5 rounded-lg p-0.5" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
              <button
                onClick={() => setTimeRange('weekly')}
                className="px-2.5 py-1 rounded-md text-[10px] font-medium transition-all"
                style={{
                  background: timeRange === 'weekly' ? T.accent : 'transparent',
                  color: timeRange === 'weekly' ? '#fff' : T.textMuted,
                }}
              >
                {t('owner.weekly')}
              </button>
              <button
                onClick={() => setTimeRange('monthly')}
                className="px-2.5 py-1 rounded-md text-[10px] font-medium transition-all"
                style={{
                  background: timeRange === 'monthly' ? T.accent : 'transparent',
                  color: timeRange === 'monthly' ? '#fff' : T.textMuted,
                }}
              >
                {t('owner.monthly')}
              </button>
            </div>
          )}
          {allZero ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold" style={{ background: T.accentSubtle, color: T.accentLight, border: `1px solid ${T.accentBorder}` }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: T.accentLight }} />
              No revenue data
            </span>
          ) : (
            <p className="text-xl font-bold" style={{ color: T.accentLight }}>{totalRevenue}€</p>
          )}
        </div>
      </div>

      {isBars ? (
        /* ── EQUALIZER BAR CHART (monthly) ── */
        <div className="animate-fade-up">
          {(() => {
            const today = new Date();
            const todayNum = today.getDate();
            const daysInMonth = data.length;
            const totalRevenue = data.reduce((s: number, d: any) => s + d.amount, 0);
            const avgRevenue = Math.round(totalRevenue / Math.max(data.filter((d: any) => d.amount > 0).length, 1));

            // SVG layout
            const W = 500;
            const H = 240;
            const pad = { top: 28, right: 20, bottom: 30, left: 20 };
            const chartW = W - pad.left - pad.right;
            const chartH = H - pad.top - pad.bottom;
            const baseline = pad.top + chartH;
            const optimumY = pad.top + chartH * (1 - avgRevenue / maxVal);

            // Bar dimensions — thicker, more professional
            const barGap = Math.max(3, chartW / daysInMonth * 0.25);
            const barW = (chartW - barGap * (daysInMonth - 1)) / daysInMonth;

            // High contrast palette (red → orange → yellow → blue → purple)
            const getBarGradient = (amount: number, ratio: number) => {
              if (amount === 0) return { bottom: '#450a0a', top: '#7f1d1d' };
              if (ratio < 0.2) return { bottom: '#dc2626', top: '#ef4444' };
              if (ratio < 0.4) return { bottom: '#ea580c', top: '#f97316' };
              if (ratio < 0.6) return { bottom: '#ca8a04', top: '#eab308' };
              if (ratio < 0.8) return { bottom: '#2563eb', top: '#3b82f6' };
              return { bottom: '#9333ea', top: '#a855f7' };
            };

            return (
              <div>
                {/* Header row */}
                <div className="flex items-baseline justify-between mb-3">
                  <div>
                    <p className="text-2xl sm:text-4xl font-extrabold tracking-tight" style={{ color: T.text, letterSpacing: '-0.03em' }}>
                      {totalRevenue.toLocaleString()}€
                    </p>
                    <p className="text-[10px] mt-0.5 font-medium" style={{ color: T.textMuted }}>{t('barber.revenueMonth')}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold" style={{ color: T.accentLight }}>{avgRevenue}€</p>
                    <p className="text-[9px]" style={{ color: T.textMuted }}>{t('barber.heatmap.perDay')}</p>
                  </div>
                </div>

                {/* Equalizer glass panel */}
                <div className="rounded-2xl overflow-hidden" style={{
                  background: resolvedTheme === 'dark'
                    ? 'linear-gradient(180deg, rgba(20,30,24,0.95) 0%, rgba(10,16,12,0.98) 100%)'
                    : `linear-gradient(180deg, ${T.surface} 0%, ${T.surfaceAlt} 100%)`,
                  border: `1px solid ${T.cardBorder}`,
                  boxShadow: resolvedTheme === 'dark'
                    ? 'inset 0 1px 0 rgba(255,255,255,0.04), 0 8px 32px rgba(0,0,0,0.4)'
                    : 'inset 0 1px 0 rgba(255,255,255,0.8), 0 2px 8px rgba(0,0,0,0.06)',
                }}>
                  <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[200px] sm:h-[240px]">
                    <defs>
                      {data.map((item: any, i: number) => {
                        const ratio = maxVal > 0 ? item.amount / maxVal : 0;
                        const c = getBarGradient(item.amount, ratio);
                        return (
                          <linearGradient key={i} id={`eq-${i}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={c.top} />
                            <stop offset="100%" stopColor={c.bottom} />
                          </linearGradient>
                        );
                      })}
                      <filter id="eq-glow">
                        <feGaussianBlur stdDeviation="3" result="blur" />
                        <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                      </filter>
                    </defs>

                    {/* Subtle horizontal grid lines */}
                    {[0.25, 0.5, 0.75].map((f) => (
                      <line key={f} x1={pad.left} y1={pad.top + chartH * (1 - f)} x2={W - pad.right} y2={pad.top + chartH * (1 - f)}
                        stroke={T.chartGrid} strokeWidth="0.5" opacity={0.5} />
                    ))}

                    {/* Optimum reference line */}
                    <line x1={pad.left} y1={optimumY} x2={W - pad.right} y2={optimumY}
                      stroke={T.accent} strokeWidth="1" strokeDasharray="4 3" opacity={0.35} />
                    <text x={W - pad.right + 4} y={optimumY + 3} fontSize="7.5" fill={T.accent} fontWeight="600" letterSpacing="1" opacity={0.6}>
                      AVG
                    </text>

                    {/* Baseline */}
                    <line x1={pad.left} y1={baseline} x2={W - pad.right} y2={baseline}
                      stroke={T.chartGrid} strokeWidth="1" opacity={0.6} />

                    {/* Bars */}
                    {data.map((item: any, i: number) => {
                      const ratio = maxVal > 0 ? item.amount / maxVal : 0;
                      const h = item.amount > 0 ? Math.max(ratio * chartH, 6) : 2;
                      const x = pad.left + i * (barW + barGap);
                      const y = baseline - h;
                      const isHov = hoveredDay === item.day;
                      const isToday = item.day === todayNum;
                      const isBest = item.day === bestDay.day && item.amount > 0;
                      const showValue = item.amount > 0;

                      return (
                        <g key={i}
                          onMouseEnter={() => setHoveredDay(item.day)}
                          onMouseLeave={() => setHoveredDay(null)}
                          style={{ cursor: 'default' }}>
                          {/* Bar glow on hover/best/today */}
                          {(isHov || isBest || isToday) && item.amount > 0 && (
                            <rect x={x - 1.5} y={y - 1.5} width={barW + 3} height={h + 3} rx={barW / 2 + 1.5}
                              fill={`url(#eq-${i})`} opacity={0.25} filter="url(#eq-glow)" />
                          )}
                          {/* Bar body — rounded top, flat bottom */}
                          <rect x={x} y={y} width={barW} height={h} rx={barW * 0.35}
                            fill={`url(#eq-${i})`}
                            opacity={item.amount === 0 ? 0.3 : isHov ? 1 : 0.92}
                            style={{ transition: 'opacity 0.15s, y 0.3s ease-out, height 0.3s ease-out' }} />
                          {/* Value label above bar */}
                          {showValue && (
                            <text x={x + barW / 2} y={y - 6} textAnchor="middle" fontSize="7" fontWeight="600"
                              fill={isHov ? T.text : isBest ? T.accentLight : isToday ? '#f59e0b' : T.textMuted}>
                              {item.amount}€
                            </text>
                          )}
                          {/* Day number below baseline */}
                          <text x={x + barW / 2} y={baseline + 12} textAnchor="middle" fontSize="6.5"
                            fill={isToday ? '#f59e0b' : isBest ? T.accentLight : T.textMuted}
                            fontWeight={isToday || isBest ? 700 : 400}>
                            {item.day}
                          </text>
                          {/* Today dot */}
                          {isToday && (
                            <circle cx={x + barW / 2} cy={baseline + 18} r="1.8" fill="#f59e0b" />
                          )}
                          {/* Best star */}
                          {isBest && !isHov && (
                            <text x={x + barW / 2} y={y - 14} textAnchor="middle" fontSize="8" fill={T.accentLight}>★</text>
                          )}
                        </g>
                      );
                    })}

                    {/* Hover tooltip */}
                    {hoveredDay !== null && (() => {
                      const item = data.find((d: any) => d.day === hoveredDay);
                      if (!item || item.amount === 0) return null;
                      const i = data.findIndex((d: any) => d.day === hoveredDay);
                      const ratio = maxVal > 0 ? item.amount / maxVal : 0;
                      const h = Math.max(ratio * chartH, 6);
                      const x = pad.left + i * (barW + barGap) + barW / 2;
                      const y = baseline - h;
                      const isBest = item.day === bestDay.day;
                      const dow = (new Date(today.getFullYear(), today.getMonth(), item.day).getDay() + 6) % 7;
                      const dayNames = [t('days.0'), t('days.1'), t('days.2'), t('days.3'), t('days.4'), t('days.5'), t('days.6')];
                      return (
                        <g>
                          <rect x={x - 32} y={Math.max(y - 32, 2)} width="64" height="22" rx="6"
                            fill={T.surface} stroke={T.cardBorder} strokeWidth="0.5" />
                          <text x={x} y={Math.max(y - 32, 2) + 10} textAnchor="middle" fontSize="8" fill={T.textMuted}>
                            {dayNames[dow]}
                          </text>
                          <text x={x} y={Math.max(y - 32, 2) + 19} textAnchor="middle" fontSize="10" fontWeight="800" fill={T.text}>
                            {item.amount}€{isBest ? ' ★' : ''}
                          </text>
                        </g>
                      );
                    })()}
                  </svg>
                </div>
              </div>
            );
          })()}
        </div>
      ) : (
        /* ── LINE CHART (weekly daily — smooth curve, colored by value) ── */
        <>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: 160 }}>
          <defs>
            <linearGradient id={chartGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.08" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.01" />
            </linearGradient>
            <filter id={dotGlowId}>
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>

          {[0, 0.25, 0.5, 0.75, 1].map((frac) => (
            <line key={frac} x1={pad.left} y1={pad.top + chartH * (1 - frac)} x2={pad.left + chartW} y2={pad.top + chartH * (1 - frac)} stroke={T.chartGrid} strokeWidth="0.5" strokeDasharray="3 3" opacity={0.5} />
          ))}

          {/* Area fill */}
          <path d={areaPath} fill={T.accent} opacity={0.06} />

          {/* Smooth Catmull-Rom curve segments — each with a color gradient */}
          {pts.map((pt: any, i: number) => {
            if (i === 0) return null;
            const p0 = pts[Math.max(i - 2, 0)];
            const p1 = pts[i - 1];
            const p2 = pts[i];
            const p3 = pts[Math.min(i + 1, pts.length - 1)];
            const cp1x = p1.x + (p2.x - p0.x) / 6;
            const cp1y = p1.y + (p2.y - p0.y) / 6;
            const cp2x = p2.x - (p3.x - p1.x) / 6;
            const cp2y = p2.y - (p3.y - p1.y) / 6;
            const d = `M ${p1.x} ${p1.y} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
            const gradId = `seg-grad-${i}`;
            const c1 = getValueColor(p1.amount);
            const c2 = getValueColor(p2.amount);
            return (
              <g key={`seg-${i}`}>
                <defs>
                  <linearGradient id={gradId} x1={p1.x} y1="0" x2={p2.x} y2="0" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor={c1} />
                    <stop offset="100%" stopColor={c2} />
                  </linearGradient>
                </defs>
                <path d={d} fill="none" stroke={`url(#${gradId})`}
                  strokeWidth="3" strokeLinecap="round" />
              </g>
            );
          })}

          {/* Colored dots + value labels */}
          {pts.map((pt: any, i: number) => {
            const dotColor = getValueColor(pt.amount);
            return (
              <g key={i}>
                <circle cx={pt.x} cy={pt.y} r="7" fill={dotColor} opacity={0.12} />
                <circle cx={pt.x} cy={pt.y} r="4.5" fill="white" stroke={dotColor} strokeWidth="2.5" />
                <text x={pt.x} y={pt.y - 13} textAnchor="middle" fontSize="9.5" fontWeight="700" fill={dotColor}>
                  {pt.amount > 0 ? `${pt.amount}€` : ''}
                </text>
              </g>
            );
          })}

          {pts.map((pt: any, i: number) => (
            <text key={i} x={pt.x} y={H - 6} textAnchor="middle" fontSize="9" fill={T.textMuted} fontWeight="500">
              {getLineLabel(pt.day)}
            </text>
          ))}
        </svg>

        {/* Color legend */}
        <div className="flex items-center justify-center gap-4 mt-2">
          {COLOR_LEGS.map((c) => (
            <div key={c.label} className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full" style={{ background: c.color }} />
              <span className="text-[9px] font-medium" style={{ color: T.textMuted }}>{c.label}</span>
            </div>
          ))}
        </div>
        </>
      )}
    </Card>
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
// APPOINTMENT CARD (FIXED WITH PROPER AVATAR DISPLAY)
// ============================================
const AppointmentCard = ({ appointment, onPress }: any) => {
  const { t } = useI18n();
  const [imageError, setImageError] = useState(false);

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

  const getCredibilityColor = () => {
    const cred = appointment.client_credibility || 50;
    if (cred >= 80) return '#10B981';
    if (cred >= 50) return '#F59E0B';
    return '#EF4444';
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
  const credibilityColor = getCredibilityColor();

  return (
    <div
      onClick={() => onPress(appointment)}
      className="card card-hover p-5 cursor-pointer animate-fade-up"
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-lg font-bold text-blue-700">{appointment.time}</p>
          <p className="text-sm text-gray-500">{appointment.date}</p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <span className="badge" style={{ backgroundColor: credibilityColor + '12', color: credibilityColor }}>
            {appointment.client_credibility || 50}{t('barber.reliable')}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-3 mt-3">
        <div className="w-11 h-11 rounded-full bg-gradient-to-br from-blue-400 to-blue-600 text-white flex items-center justify-center font-bold overflow-hidden flex-shrink-0">
          {showClientImage ? (
            <img
              src={clientAvatarUrl}
              alt={appointment.client_name || 'Client'}
              className="w-full h-full object-cover"
              style={{ 
                objectFit: 'cover',
                width: '100%',
                height: '100%',
                display: 'block'
              }}
              onError={() => setImageError(true)}
            />
          ) : (
            <span className="text-sm font-bold">
              {appointment.client_name?.charAt(0)?.toUpperCase() || 'U'}
            </span>
          )}
        </div>
        <div>
          <p className="font-semibold text-gray-900">{appointment.client_name || t('barber.dashboard.unknown')}</p>
          <p className="text-sm text-gray-500">{appointment.service_name}</p>
        </div>
      </div>

      <div className="flex items-center justify-between mt-4 pt-4 border-t border-gray-100">
        <span className="badge" style={{ backgroundColor: statusColor + '12', color: statusColor }}>
          {getStatusLabel(appointment.status)}
        </span>
        <span className="text-xs text-gray-400 flex items-center gap-1">
          <IconScissors width={13} height={13} />
          {appointment.client_phone || ''}
        </span>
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

  useRealtime(['appointment:changed', 'waiting:changed'], fetchDashboardData, { pollMs: 60000 });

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
        <ProgressCard completed={stats.completed} total={stats.totalAppointments} revenue={stats.revenue} availableSlots={stats.availableSlots} />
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
              Book New Appointment
            </button>
          </Card>
        )}
      </div>

      {/* ── Revenue Chart ── */}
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

      {/* ── Reviews ── */}
      <div className="animate-fade-up">
        <ReviewStatsCard stats={reviewStats?.stats} onViewAll={handleViewAllReviews} />
      </div>

      {/* ── Appointments ── */}
      <div className="animate-fade-up">
        <Card className="p-4 sm:p-5" T={T}>
        {appointments.length > 0 ? (
          <>
            {/* Elegant header row */}
            <div className="flex items-end justify-between mb-8 px-0.5">
              <div>
                <h3 className="text-xl font-bold" style={{ color: T.text, letterSpacing: '-0.03em', lineHeight: 1 }}>
                  {t('barber.allAppointments')}
                </h3>
              </div>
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
                      rightLabel="Complete"
                      leftLabel="Cancel"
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
            <p className="text-base font-semibold" style={{ color: T.text }}>{t('barber.noAppointments')}</p>
            <p className="text-sm mt-1.5" style={{ color: T.textMuted }}>Your schedule is clear for today</p>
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
