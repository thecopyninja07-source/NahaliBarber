// frontend/src/app/(owner)/dashboard/page.tsx
// Owner Dashboard — Analytics Overview (Premium design)

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useRealtime } from '@/lib/useRealtime';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import {
  IconWallet,
  IconCalendar,
  IconUsers,
  IconScissors,
  IconTrendingUp,
  IconCheck,
  IconRefresh,
  IconUser,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// ============================================
// STAT CARD
// ============================================
const StatCard = ({ icon, value, label, sub, tone = 'gold' }: any) => {
  const Icon = icon;
  const toneMap: any = {
    gold: 'bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700',
    emerald: 'bg-gradient-to-br from-emerald-100 to-emerald-200 text-emerald-700',
    blue: 'bg-gradient-to-br from-blue-100 to-blue-200 text-blue-700',
    amber: 'bg-gradient-to-br from-amber-100 to-amber-200 text-amber-700',
  };
  return (
    <div className="card card-hover p-3 sm:p-5 animate-fade-up">
      <div className="flex items-center justify-between">
        <div className={`w-8 h-8 sm:w-11 sm:h-11 rounded-xl ${toneMap[tone] || toneMap.gold} flex items-center justify-center`}>
          <Icon width={14} height={14} className="sm:w-5 sm:h-5" />
        </div>
        <IconTrendingUp className="text-emerald-500" width={12} height={12} />
      </div>
      <p className="mt-2 sm:mt-4 text-lg sm:text-3xl font-bold text-gray-900 tracking-tight">{value}</p>
      <p className="text-[8px] sm:text-sm text-gray-500 mt-0.5">{label}</p>
      {sub && <p className="text-[7px] sm:text-xs text-emerald-600 mt-0.5 sm:mt-1 font-medium">{sub}</p>}
    </div>
  );
};

// ============================================
// BAR CHART — Owner Dashboard (fixed visibility + monthly UX)
// ============================================
const BarChart = ({ data, labels, timeRange }: any) => {
  const { t } = useI18n();
  const [isMobile, setIsMobile] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);

  useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth < 640);
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  const maxValue = Math.max(...data, 1);
  const allZero = !data || data.length === 0 || data.every((v: any) => v === 0);

  if (allZero) {
    return (
      <div className="flex flex-col items-center justify-center py-6 sm:py-14">
        <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-2xl bg-gold-100 dark:bg-gold-200 flex items-center justify-center mb-3">
          <IconTrendingUp className="text-gold-600 dark:text-gold-500" width={22} height={22} />
        </div>
        <p className="text-gray-600 dark:text-gray-400 text-xs sm:text-sm font-semibold">{t('owner.noRevenue')}</p>
        <p className="text-gray-400 dark:text-gray-500 text-[10px] sm:text-xs mt-1">{t('owner.noRevenueSub')}</p>
      </div>
    );
  }

  // ── Label helpers ──────────────────────────────────────
  const SHORT_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const getMonthLabel = (dateStr: string) => {
    if (!dateStr) return '';
    const m = new Date(dateStr + 'T00:00:00').getMonth();
    const key = `months.short.${m}`;
    const translated = t(key);
    return translated !== key ? translated : SHORT_MONTHS[m];
  };
  const getDayLabel = (dateStr: string) => {
    if (!dateStr) return '';
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  // ── Slice for mobile daily/weekly ──────────────────────
  let displayData = data;
  let displayLabels = labels;
  if (timeRange !== 'monthly' && isMobile) {
    displayData = data.slice(0, 7);
    displayLabels = labels.slice(0, 7);
  }
  if (displayData.length === 0) { displayData = data; displayLabels = labels; }

  const isMonthly = timeRange === 'monthly';
  const totalRevenue = displayData.reduce((s: number, v: number) => s + v, 0);
  const avgRevenue = displayData.filter((v: number) => v > 0).length > 0
    ? Math.round(totalRevenue / displayData.filter((v: number) => v > 0).length)
    : 0;
  const bestMonthIdx = displayData.indexOf(Math.max(...displayData));

  // ── Bar sizing (responsive) ────────────────────────────
  const containerH = isMobile ? 160 : 240; // px – matches chart container
  const barGap = isMonthly
    ? (isMobile ? 'gap-[3px]' : 'gap-1.5')
    : (isMobile ? 'gap-0.5' : 'gap-2');
  const barW = isMonthly
    ? (isMobile ? 'w-2.5' : 'w-7')
    : (isMobile ? 'w-3' : 'w-10');
  const labelSize = isMonthly
    ? (isMobile ? 'text-[6px]' : 'text-[10px]')
    : (isMobile ? 'text-[8px]' : 'text-xs');
  const valueSize = isMonthly
    ? (isMobile ? 'text-[6px]' : 'text-[10px]')
    : (isMobile ? 'text-[8px]' : 'text-xs');
  const barMinH = isMonthly ? 3 : 4;
  // Leave room above bars for value labels
  const barArea = containerH - 32;

  return (
    <div>
      {/* Summary row for monthly */}
      {isMonthly && (
        <div className="flex items-center gap-3 sm:gap-5 mb-3 sm:mb-5 text-[8px] sm:text-xs">
          <span className="text-gray-500 dark:text-gray-400">
            <span className="font-semibold text-gray-700 dark:text-gray-300">{totalRevenue}€</span> total
          </span>
          <span className="text-gray-500 dark:text-gray-400">
            <span className="font-semibold text-gray-700 dark:text-gray-300">{avgRevenue}€</span> avg/mo
          </span>
          {bestMonthIdx >= 0 && displayData[bestMonthIdx] > 0 && (
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              ★ {getMonthLabel(displayLabels[bestMonthIdx])} best
            </span>
          )}
        </div>
      )}

      {/* Chart area */}
      <div className={`relative flex items-end ${barGap}`} style={{ height: containerH, paddingBottom: isMonthly ? (isMobile ? 22 : 28) : (isMobile ? 28 : 36) }}>
        {/* Subtle horizontal gridlines */}
        {[0.25, 0.5, 0.75].map((f) => (
          <div key={f} className="absolute left-0 right-0 border-t border-dashed border-gray-200 dark:border-gray-700/40" style={{ bottom: (isMonthly ? (isMobile ? 22 : 28) : (isMobile ? 28 : 36)) + barArea * f, opacity: 0.5 }} />
        ))}
        {displayData.map((value: number, index: number) => {
          const barH = maxValue > 0 ? (value / maxValue) * barArea : barMinH;
          const isBest = index === bestMonthIdx && value > 0;
          const isHovered = hovered === index;
          const label = isMonthly ? getMonthLabel(displayLabels[index]) : getDayLabel(displayLabels[index]);

          // ── Determine bar color intensity ──────────
          const ratio = maxValue > 0 ? value / maxValue : 0;
          let barBg: string;
          if (isBest || isHovered) {
            barBg = 'linear-gradient(to top, #a67c33, #d4b85e)'; // strong gold
          } else if (ratio > 0.5) {
            barBg = 'linear-gradient(to top, #b8924e, #cbaa63)'; // medium gold
          } else if (ratio > 0.15) {
            barBg = 'linear-gradient(to top, #cbaa63, #ddc18a)'; // light gold
          } else if (value > 0) {
            barBg = 'linear-gradient(to top, #ddc18a, #ead9b4)'; // faint gold
          } else {
            barBg = '#f0efeb'; // near-zero: gray tint
          }
          // Dark mode overrides via inline style
          if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
            if (isBest || isHovered) {
              barBg = 'linear-gradient(to top, #d4b85e, #f0e0a0)';
            } else if (ratio > 0.5) {
              barBg = 'linear-gradient(to top, #b8924e, #d4b85e)';
            } else if (ratio > 0.15) {
              barBg = 'linear-gradient(to top, #d4b85e, #e0c86e)';
            } else if (value > 0) {
              barBg = 'linear-gradient(to top, #e0c86e, #ecd87e)';
            } else {
              barBg = '#262422';
            }
          }

          return (
            <div
              key={index}
              className="flex flex-col items-center flex-1 min-w-0 cursor-default"
              onMouseEnter={() => setHovered(index)}
              onMouseLeave={() => setHovered(null)}
            >
              <div className="flex flex-col items-center">
                {/* Value label */}
                {(value > 0 || isHovered) && (
                  <p className={`${valueSize} font-bold mb-0.5 transition-all ${
                    isBest ? 'text-gold-700 dark:text-gold-400'
                    : isHovered ? 'text-gold-600 dark:text-gold-500'
                    : 'text-gray-500 dark:text-gray-400'
                  }`}>
                    {value}€
                  </p>
                )}
                {/* Bar */}
                <div
                  className={`${barW} rounded-t-lg transition-all duration-300 ${
                    isHovered ? 'ring-2 ring-gold-400/40 dark:ring-gold-500/30' : ''
                  }`}
                  style={{
                    height: `${Math.max(barH, barMinH)}px`,
                    minHeight: `${barMinH}px`,
                    background: barBg,
                  }}
                />
                {/* Label */}
                <p className={`${labelSize} mt-1 sm:mt-2 font-medium text-center truncate max-w-[40px] sm:max-w-none ${
                  isBest ? 'text-gold-700 dark:text-gold-400 font-bold'
                  : 'text-gray-400 dark:text-gray-500'
                }`}>
                  {label}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================
// BARBER PERFORMANCE CARD
// ============================================
const BarberCard = ({ barber }: any) => {
  const { t } = useI18n();
  const [imageError, setImageError] = useState(false);
  const rate = barber.appointments > 0 ? Math.round((barber.completed / barber.appointments) * 100) : 0;

  const getAvatarUrl = () => {
    if (!barber.avatar_url) return null;
    if (barber.avatar_url.startsWith('http://') || barber.avatar_url.startsWith('https://')) {
      return barber.avatar_url;
    }
    return `${API_URL}${barber.avatar_url}`;
  };

  const avatarUrl = getAvatarUrl();
  const showImage = avatarUrl && !imageError;

  const getStatus = () => {
    if (rate >= 80) return { color: '#10B981', label: t('barber.reviews'), icon: '✓' };
    if (rate >= 50) return { color: '#F59E0B', label: t('barber.needsWork'), icon: '↑' };
    return { color: '#EF4444', label: t('owner.needsImprovement'), icon: '!' };
  };

  const status = getStatus();

  return (
    <div className="card card-hover p-3 sm:p-5 animate-fade-up">
      <div className="flex items-center justify-between mb-2 sm:mb-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="w-8 h-8 sm:w-11 sm:h-11 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center font-bold text-xs sm:text-base overflow-hidden flex-shrink-0 border-2 border-white shadow" style={{ borderColor: status.color }}>
            {showImage ? (
              <img 
                src={avatarUrl} 
                alt={barber.name} 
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
              <IconUser width={14} height={14} />
            )}
          </div>
          <div>
            <p className="font-semibold text-gray-900 text-xs sm:text-base truncate max-w-[80px] sm:max-w-none">{barber.name}</p>
            <div className="flex items-center gap-1 text-[10px] sm:text-sm">
              <span className="text-gold-500">★</span>
              <span className="text-gray-500">{barber.rating || 0}</span>
            </div>
          </div>
        </div>
        <span className="badge text-[7px] sm:text-xs px-1.5 sm:px-2.5 py-0.5" style={{ backgroundColor: status.color + '15', color: status.color }}>
          {status.label}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1 sm:gap-3 pt-2 sm:pt-4 border-t border-gray-100">
        <div className="text-center">
          <p className="text-base sm:text-xl font-bold text-gray-900">{barber.appointments}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.appointments')}</p>
        </div>
        <div className="text-center border-x border-gray-100">
          <p className="text-base sm:text-xl font-bold text-emerald-600">{barber.completed}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.done')}</p>
        </div>
        <div className="text-center">
          <p className="text-base sm:text-xl font-bold text-amber-600">{barber.revenue}€</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.revenue')}</p>
        </div>
      </div>

      <div className="mt-2 sm:mt-4">
        <div className="flex justify-between text-[8px] sm:text-xs text-gray-500 mb-0.5 sm:mb-1">
          <span className="font-medium">{t('owner.completionRate')}</span>
          <span className="font-bold" style={{ color: status.color }}>{rate}%</span>
        </div>
        <div className="h-1 sm:h-2 bg-gray-100 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{ width: `${rate}%`, backgroundColor: status.color }}
          />
        </div>
      </div>
    </div>
  );
};

// ============================================
// ACTIVITY ITEM
// ============================================
const ActivityItem = ({ activity }: any) => {
  const { t } = useI18n();
  
  const getStatus = () => {
    switch (activity.status) {
      case 'completed': return { color: '#10B981', label: t('owner.completed') };
      case 'confirmed': return { color: '#3B82F6', label: t('owner.confirmed') };
      case 'pending': return { color: '#F59E0B', label: t('owner.pending') };
      case 'cancelled': return { color: '#EF4444', label: t('owner.cancelled') };
      default: return { color: '#6B7280', label: activity.status };
    }
  };

  const status = getStatus();

  return (
    <div className="flex items-center justify-between py-2 sm:py-3.5 border-b border-gray-100 last:border-0 group">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <div className="w-6 h-6 sm:w-9 sm:h-9 rounded-full flex items-center justify-center font-bold text-[8px] sm:text-sm flex-shrink-0" style={{ backgroundColor: status.color + '12', color: status.color }}>
          {activity.client_name?.charAt(0)?.toUpperCase() || '?'}
        </div>
        <div className="min-w-0">
          <p className="text-[10px] sm:text-sm font-semibold text-gray-900 truncate max-w-[80px] sm:max-w-none">{activity.client_name || t('barber.dashboard.unknown')}</p>
          <p className="text-[8px] sm:text-xs text-gray-500 truncate max-w-[80px] sm:max-w-none">{activity.barber_name || t('barber.dashboard.unknown')} • {activity.service_name || t('barber.dashboard.serviceLabel', { name: '' })}</p>
        </div>
      </div>
      <div className="text-right flex-shrink-0 ml-1 sm:ml-2">
        <span className="badge text-[6px] sm:text-xs px-1 sm:px-2.5 py-0.5" style={{ backgroundColor: status.color + '12', color: status.color }}>
          {status.label}
        </span>
        <p className="text-[6px] sm:text-xs text-gray-400 mt-0.5">{activity.date || ''} {activity.time || ''}</p>
      </div>
    </div>
  );
};

// ============================================
// TOP SERVICE ITEM
// ============================================
const TopServiceItem = ({ service, index, total }: any) => {
  const percentage = total > 0 ? (service.count / total) * 100 : 0;

  return (
    <div className="flex items-center gap-2 sm:gap-4 py-1.5 sm:py-3 border-b border-gray-100 last:border-0">
      <span className={`w-4 h-4 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center text-[7px] sm:text-xs font-bold flex-shrink-0 ${
        index === 0 ? 'bg-gradient-to-br from-gold-500 to-gold-700 text-white'
        : index === 1 ? 'bg-gold-100 text-gold-700'
        : index === 2 ? 'bg-amber-100 text-amber-700'
        : 'bg-gray-100 text-gray-500'
      }`}>
        {index + 1}
      </span>
      <span className="text-[9px] sm:text-sm font-medium text-gray-700 flex-1 truncate">{service.service_name}</span>
      <div className="hidden sm:block w-12 md:w-24 h-1 bg-gray-100 rounded-full overflow-hidden flex-shrink-0">
        <div className="h-full bg-gradient-to-r from-gold-500 to-gold-400 rounded-full transition-all duration-700" style={{ width: `${Math.min(percentage, 100)}%` }} />
      </div>
      <span className="text-[9px] sm:text-sm font-bold text-gray-900 min-w-[16px] sm:min-w-[25px] text-right">{service.count}</span>
    </div>
  );
};

// ============================================
// MAIN DASHBOARD
// ============================================
export default function OwnerDashboardPage() {
  const { t } = useI18n();
  const router = useRouter();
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

  const fetchAnalytics = useCallback(async (period: string, silent = false) => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }

      if (!silent) setLoading(true);

      const response = await fetchWithRetry(`${API_URL}/api/v1/owner/analytics?period=${period}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
        },
        cache: 'no-store',
      });

      const data = await response.json();

      if (data.success) {
        console.log('✅ Analytics data for period:', period, data.data);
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
  }, [router]);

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

  const handleTimeRangeChange = (range: 'daily' | 'weekly' | 'monthly') => {
    setTimeRange(range);
  };

  const getChartData = () => {
    const chart = analytics.revenue?.chart || [];
    return chart.map((item: any) => item.revenue || 0);
  };

  const getChartLabels = () => {
    const chart = analytics.revenue?.chart || [];
    return chart.map((item: any) => {
      if (!item.date) return '';
      return item.date;
    });
  };

  const chartData = getChartData();
  const chartLabels = getChartLabels();

  const stats = analytics;
  const barberPerformance = stats.barbers?.performance || [];
  const topServices = stats.topServices || [];
  const recentActivity = stats.recentActivity || [];
  const totalServicesCount = topServices.reduce((sum: any, s: any) => sum + (s.count || 0), 0);

  const getRangeLabel = () => {
    if (timeRange === 'daily') return t('owner.last7Days') || 'Last 7 Days';
    if (timeRange === 'weekly') return t('owner.last4Weeks') || 'Last 4 Weeks';
    return t('owner.janToDec') || 'January - December';
  };

  const getKpiLabel = () => {
    if (timeRange === 'daily') return t('owner.today') || 'Today';
    if (timeRange === 'weekly') return t('owner.thisWeek') || 'This Week';
    return t('owner.thisMonth') || 'This Month';
  };

  const rangeLabel = getRangeLabel();
  const kpiLabel = getKpiLabel();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-10 h-10 sm:w-12 sm:h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium text-sm sm:text-base">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 animate-fade-up">
        <div>
          <h2 className="page-title text-lg sm:text-2xl md:text-3xl">{t('owner.analytics')}</h2>
          <p className="page-subtitle text-[10px] sm:text-sm">
            {t('owner.businessOverview')} — {kpiLabel}
          </p>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3 flex-wrap">
          <div className="flex gap-0.5 sm:gap-1 bg-white border border-gray-200 rounded-xl p-0.5 sm:p-1 shadow-sm">
            {['daily', 'weekly', 'monthly'].map((range) => (
              <button
                key={range}
                onClick={() => handleTimeRangeChange(range as any)}
                className={`px-1.5 sm:px-4 py-0.5 sm:py-1.5 rounded-lg text-[8px] sm:text-sm font-medium transition-all ${
                  timeRange === range
                    ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {range === 'daily' && (t('owner.daily') || 'Daily')}
                {range === 'weekly' && (t('owner.weekly') || 'Weekly')}
                {range === 'monthly' && (t('owner.monthly') || 'Monthly')}
              </button>
            ))}
          </div>
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label={t('common.refresh')}
            className="w-7 h-7 sm:w-10 sm:h-10 flex items-center justify-center text-gray-500 hover:text-gold-700 bg-white rounded-xl border border-gray-200 shadow-sm transition-colors disabled:opacity-50"
          >
            <IconRefresh className={refreshing ? 'animate-spin' : ''} width={12} height={12} />
          </button>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-1.5 sm:gap-4">
        <StatCard icon={IconWallet} value={`${stats.revenue?.total || 0}€`} label={t('owner.revenue')} sub={kpiLabel} />
        <StatCard icon={IconCalendar} value={stats.appointments?.total || 0} label={t('owner.appointments')} sub={`${stats.appointments?.completed || 0} ${t('owner.completed')}`} />
        <StatCard icon={IconCheck} value={stats.appointments?.completed || 0} label={t('owner.completed')} tone="emerald" />
        <StatCard icon={IconTrendingUp} value={`${stats.occupancy || 0}%`} label={t('owner.occupancy')} tone="emerald" />
        <StatCard icon={IconScissors} value={stats.barbers?.total || 0} label={t('owner.barbers')} />
        <StatCard icon={IconUsers} value={stats.clients?.total || 0} label={t('owner.clients')} />
      </div>

      {/* Revenue trend + Top services */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-6 items-start">
        <div className="card p-3 sm:p-6 animate-fade-up">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-2 sm:mb-4 gap-1 sm:gap-2">
            <div>
              <h3 className="section-title text-sm sm:text-lg">{t('owner.revenueTrend')}</h3>
              <p className="text-[8px] sm:text-xs text-gray-400 mt-0.5">{rangeLabel}</p>
            </div>
            <div className="text-right">
              <p className="text-lg sm:text-2xl font-bold text-gold-700 tracking-tight">{stats.revenue?.total || 0}€</p>
              <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider">{kpiLabel} {t('owner.revenue')}</p>
            </div>
          </div>
          <BarChart data={chartData} labels={chartLabels} timeRange={timeRange} />
        </div>

        {topServices.length > 0 && (
          <div className="card p-3 sm:p-6 animate-fade-up">
            <h3 className="section-title text-sm sm:text-lg mb-0.5 sm:mb-2">{t('owner.topServices')}</h3>
            <p className="text-[8px] sm:text-xs text-gray-400 mb-1.5 sm:mb-3">{t('owner.mostBooked')} ({kpiLabel})</p>
            {topServices.map((service: any, index: number) => (
              <TopServiceItem key={index} service={service} index={index} total={totalServicesCount || 1} />
            ))}
          </div>
        )}
      </div>

      {/* Barber performance + Recent activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-6 items-start">
        <div className="animate-fade-up">
          <div className="flex items-center justify-between mb-1.5 sm:mb-3">
            <h3 className="section-title text-sm sm:text-lg">{t('owner.barberPerformance')}</h3>
            <span className="badge-gray text-[7px] sm:text-xs px-1 sm:px-2.5 py-0.5">{kpiLabel}</span>
          </div>
          {barberPerformance.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:gap-4">
              {barberPerformance.map((barber: any) => (
                <BarberCard key={barber.id} barber={barber} />
              ))}
            </div>
          ) : (
            <div className="card p-6 sm:p-10 text-center">
              <p className="text-gray-500 font-medium text-xs sm:text-base">{t('owner.noBarberPerf')}</p>
            </div>
          )}
        </div>

        {recentActivity.length > 0 && (
          <div className="card p-3 sm:p-6 animate-fade-up">
            <h3 className="section-title text-sm sm:text-lg mb-0.5 sm:mb-2">{t('owner.recentActivity')}</h3>
            <p className="text-[8px] sm:text-xs text-gray-400 mb-1.5 sm:mb-3">{t('owner.latestAppointments')} ({kpiLabel})</p>
            {recentActivity.map((activity: any, index: number) => (
              <ActivityItem key={index} activity={activity} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}