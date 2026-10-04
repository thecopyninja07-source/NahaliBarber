// frontend/src/app/(owner)/clients/page.tsx
// Owner Clients — Full client management (Premium design)

'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { useRealtime } from '@/lib/useRealtime';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import {
  IconSearch,
  IconX,
  IconUser,
  IconCalendar,
  IconShield,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

interface Client {
  id: string;
  name: string;
  email: string;
  phone: string;
  avatar_url?: string;
  created_at: string;
  credibility_score: number;
  total_completed: number;
  total_no_shows: number;
  total_cancellations: number;
  loyalty_points: number;
  loyalty_tier: string;
}

// Loyalty tier → i18n key, so "Bronze" renders as برونزي / Argent / Or… per
// the viewer's language instead of the raw English string.
const TIER_KEY: Record<string, string> = {
  Bronze: 'common.tiers.Bronze',
  Silver: 'common.tiers.Silver',
  Gold: 'common.tiers.Gold',
  Platinum: 'common.tiers.Platinum',
};
const getTierLabel = (t: (key: string) => string, tier: string) =>
  t(TIER_KEY[tier] || 'common.tiers.Bronze');

interface Stats {
  total: number;
  newClients: number;
  activeClients: number;
  highCredibility: number;
  lowCredibility: number;
}

// ============================================
// STATS BAR
// ============================================
const StatsBar = ({ stats }: { stats: Stats }) => {
  const { t } = useI18n();
  return (
  <div className="card p-3 sm:p-4">
    <div className="grid grid-cols-3 sm:grid-cols-5 gap-1 sm:gap-2">
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-gray-900">{stats.total}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.total')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-emerald-600">{stats.newClients}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.new')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-blue-600">{stats.activeClients}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.active')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-purple-600">{stats.highCredibility}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.highTrust')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-red-500">{stats.lowCredibility}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.lowTrust')}</p>
      </div>
    </div>
  </div>
  );
};

// ============================================
// FILTER CHIP
// ============================================
const FilterChip = ({ label, count, active, onClick }: any) => (
  <button
    onClick={onClick}
    className={`flex items-center gap-2 px-3 sm:px-4 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition-all whitespace-nowrap ${
      active
        ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
        : 'bg-white text-gray-600 border border-gray-200 hover:border-gold-300 hover:text-gold-700'
    }`}
  >
    {label}
    {count > 0 && (
      <span className={`text-xs px-2 py-0.5 rounded-full ${active ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-500'}`}>
        {count}
      </span>
    )}
  </button>
);

// ============================================
// CLIENT CARD - Mobile Optimized
// ============================================
const ClientCard = ({ client, onPress }: { client: Client; onPress: (client: Client) => void }) => {
  const { t, locale } = useI18n();
  const [imageError, setImageError] = useState(false);

  const credibility = client?.credibility_score ?? 50;
  const visits = client?.total_completed ?? 0;
  const points = client?.loyalty_points ?? 0;
  const tier = client?.loyalty_tier || 'Bronze';
  const tierLabel = getTierLabel(t, tier);

  const getCredibilityColor = () => {
    if (credibility >= 80) return '#10B981';
    if (credibility >= 50) return '#F59E0B';
    return '#EF4444';
  };

  const color = getCredibilityColor();
  const [now] = useState(() => Date.now());
  const isNew = client?.created_at ? new Date(client.created_at) > new Date(now - 7 * 24 * 60 * 60 * 1000) : false;

  const getAvatarUrl = () => {
    if (!client?.avatar_url) return null;
    if (client.avatar_url.startsWith('http://') || client.avatar_url.startsWith('https://')) {
      return client.avatar_url;
    }
    return `${API_URL}${client.avatar_url}`;
  };

  const avatarUrl = getAvatarUrl();
  const showImage = avatarUrl && !imageError;

  const getTierBadge = (t: string) => {
    switch (t) {
      case 'Platinum': return { cls: 'bg-gray-100 text-gray-700 border-gray-200', icon: '💎' };
      case 'Gold': return { cls: 'bg-amber-100 text-amber-800 border-amber-200', icon: '🥇' };
      case 'Silver': return { cls: 'bg-gray-100 text-gray-600 border-gray-200', icon: '🥈' };
      default: return { cls: 'bg-orange-100 text-orange-800 border-orange-200', icon: '🥉' };
    }
  };

  const tierBadge = getTierBadge(tier);

  return (
    <div
      onClick={() => onPress(client)}
      className="card card-hover p-3 sm:p-5 cursor-pointer animate-fade-up"
    >
      <div className="flex items-center justify-between gap-2 sm:gap-3 mb-2 sm:mb-4">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="relative flex-shrink-0">
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center font-bold text-base sm:text-lg overflow-hidden">
              {showImage ? (
                <img 
                  src={avatarUrl} 
                  alt={client?.name || 'Client'} 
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
                <IconUser width={16} height={16} className="sm:w-[20px] sm:h-[20px]" />
              )}
            </div>
            {isNew && (
              <span className="absolute -top-1 -right-1 bg-emerald-500 text-white text-[7px] sm:text-[9px] font-bold px-1 sm:px-1.5 py-0.5 rounded-full shadow-sm border-2 border-white">
                {t('owner.new')}
              </span>
            )}
          </div>
          <div className="min-w-0">
            <p className="font-bold text-gray-900 text-sm sm:text-base truncate">{client?.name || t('barber.dashboard.unknown')}</p>
            <p className="text-xs sm:text-sm text-gray-400 truncate">{client?.phone || t('owner.noPhone')}</p>
          </div>
        </div>
        <div className="flex items-center gap-1 sm:gap-2">
          <div className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full" style={{ backgroundColor: color + '12' }}>
            <span className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full" style={{ backgroundColor: color }} />
            <span className="text-[10px] sm:text-xs font-bold" style={{ color }}>{credibility}%</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3 pt-2 sm:pt-4 border-t border-gray-100">
        <div className="text-center">
          <p className="text-base sm:text-xl font-bold text-gray-900">{visits}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.visits')}</p>
        </div>
        <div className="text-center border-x border-gray-100">
          <p className="text-base sm:text-xl font-bold text-amber-600">{points}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('client.points')}</p>
        </div>
        <div className="text-center">
          <span className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full text-[8px] sm:text-xs font-bold border ${tierBadge.cls}`}>
            {tierBadge.icon} {tierLabel}
          </span>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5 sm:mt-1">{t('owner.tier')}</p>
        </div>
      </div>

      <div className="mt-2 sm:mt-3 text-[10px] sm:text-xs text-gray-400 flex items-center gap-1.5">
        <IconCalendar width={10} height={10} className="sm:w-[12px] sm:h-[12px]" />
        {t('owner.joined')} {client?.created_at ? new Date(client.created_at).toLocaleDateString(locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'N/A'}
      </div>
    </div>
  );
};

// ============================================
// CLIENT DETAIL MODAL - Fixed with Translations
// ============================================
const ClientDetailModal = ({ visible, client, onClose }: { visible: boolean; client: Client | null; onClose: () => void }) => {
  const { t, locale } = useI18n();
  const [imageError, setImageError] = useState(false);
  const [activeTab, setActiveTab] = useState<'info' | 'activity'>('info');
  const [appointments, setAppointments] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchClientAppointments = useCallback(async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('token');
      if (!token) return;

      const response = await fetchWithRetry(`${API_URL}/api/v1/appointments/owner?page=1&limit=100`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.success) {
        const clientApps = data.data.filter((a: any) => a.client_id === client?.id);
        setAppointments(clientApps);
      }
    } catch (error) {
      console.error('Error fetching client appointments:', error);
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (visible && client) {
      fetchClientAppointments();
    }
  }, [visible, client, fetchClientAppointments]);

  if (!visible || !client) return null;

  const credibility = client?.credibility_score ?? 50;
  const visits = client?.total_completed ?? 0;
  const noShows = client?.total_no_shows ?? 0;
  const points = client?.loyalty_points ?? 0;
  const tier = client?.loyalty_tier || 'Bronze';
  const tierLabel = getTierLabel(t, tier);
  const memberSince = client?.created_at?.split('T')[0] || 'N/A';

  const getCredibilityColor = () => {
    if (credibility >= 80) return '#10B981';
    if (credibility >= 50) return '#F59E0B';
    return '#EF4444';
  };

  const color = getCredibilityColor();

  const getAvatarUrl = () => {
    if (!client?.avatar_url) return null;
    if (client.avatar_url.startsWith('http://') || client.avatar_url.startsWith('https://')) {
      return client.avatar_url;
    }
    return `${API_URL}${client.avatar_url}`;
  };

  const avatarUrl = getAvatarUrl();
  const showImage = avatarUrl && !imageError;

  const totalSpent = appointments
    .filter((a: any) => a.status === 'completed')
    .reduce((sum: number, a: any) => sum + (Number(a.service_price) || 0), 0);

  const getCredibilityLabel = () => {
    if (credibility >= 80) return t('owner.reliable');
    if (credibility >= 50) return t('owner.average');
    return t('owner.attention');
  };

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-2xl !p-0 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-6 border-b border-gray-100 flex-shrink-0">
          <div>
            <h3 className="section-title !text-lg sm:!text-xl">{t('owner.clientProfile')}</h3>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5">{client?.name}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="flex items-center gap-3 sm:gap-4 mb-4 sm:mb-6 p-3 sm:p-4 bg-gray-50 rounded-2xl">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center text-xl sm:text-2xl font-bold overflow-hidden flex-shrink-0">
              {showImage ? (
                <img 
                  src={avatarUrl} 
                  alt={client?.name || 'Client'} 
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
                <IconUser width={22} height={22} className="sm:w-[26px] sm:h-[26px]" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-base sm:text-lg font-bold text-gray-900 truncate">{client?.name}</p>
              <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 mt-1 text-xs sm:text-sm text-gray-500">
                <span className="truncate">📞 {client?.phone || t('owner.noPhone')}</span>
                <span className="truncate">✉️ {client?.email || t('owner.noEmail')}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-1 sm:mt-2">
                <span className="badge text-[8px] sm:text-xs px-1.5 sm:px-2.5 py-0.5" style={{ backgroundColor: color + '12', color }}>
                  <IconShield width={10} height={10} className="sm:w-[12px] sm:h-[12px]" />
                  {credibility}% • {getCredibilityLabel()}
                </span>
                {tier && <span className="badge-amber text-[8px] sm:text-xs px-1.5 sm:px-2.5 py-0.5">{tierLabel}</span>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 mb-4 sm:mb-6">
            <div className="text-center bg-gray-50 rounded-2xl py-2 sm:py-4">
              <p className="text-lg sm:text-2xl font-bold text-gray-900">{visits}</p>
              <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5 sm:mt-1">{t('owner.visits')}</p>
            </div>
            <div className="text-center bg-gray-50 rounded-2xl py-2 sm:py-4">
              <p className="text-lg sm:text-2xl font-bold text-red-500">{noShows}</p>
              <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5 sm:mt-1">{t('client.noShows')}</p>
            </div>
            <div className="text-center bg-gray-50 rounded-2xl py-2 sm:py-4">
              <p className="text-lg sm:text-2xl font-bold text-amber-600">{points}</p>
              <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5 sm:mt-1">{t('client.points')}</p>
            </div>
            <div className="text-center bg-gray-50 rounded-2xl py-2 sm:py-4">
              <p className="text-lg sm:text-2xl font-bold text-blue-600">{formatMoney(totalSpent, locale)}</p>
              <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5 sm:mt-1">{t('owner.spent')}</p>
            </div>
          </div>

          <div className="flex gap-2 mb-4">
            <button
              onClick={() => setActiveTab('info')}
              className={`flex-1 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all ${
                activeTab === 'info'
                  ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {t('owner.info')}
            </button>
            <button
              onClick={() => setActiveTab('activity')}
              className={`flex-1 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all ${
                activeTab === 'activity'
                  ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {t('owner.activity')} ({appointments.length})
            </button>
          </div>

          {activeTab === 'info' ? (
            <div className="space-y-2 sm:space-y-3 bg-gray-50 rounded-2xl p-4 sm:p-5">
              {[
                { label: t('owner.memberSince'), value: memberSince, cls: 'text-gray-900' },
                { label: t('owner.totalBookings'), value: String(appointments.length), cls: 'text-gray-900' },
                { label: t('owner.loyaltyTier'), value: tierLabel, cls: 'text-amber-600 font-semibold' },
                { label: t('owner.credibilityScore'), value: `${credibility}%`, cls: '', style: { color } },
              ].map((row, i) => (
                <div key={i} className={`flex justify-between py-2 sm:py-2.5 ${i < 3 ? 'border-b border-gray-200' : ''}`}>
                  <span className="text-xs sm:text-sm text-gray-500">{row.label}</span>
                  <span className={`text-xs sm:text-sm font-semibold ${row.cls}`} style={row.style}>{row.value}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2 max-h-48 sm:max-h-60 overflow-y-auto pr-1">
              {loading ? (
                <div className="text-center py-8 sm:py-10 text-gray-500 font-medium text-sm">{t('common.loading')}</div>
              ) : appointments.length > 0 ? (
                appointments.map((appt: any, index: number) => (
                  <div key={index} className="bg-gray-50 rounded-xl p-2.5 sm:p-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2 sm:gap-3">
                      <span className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-gold-100 text-gold-700 flex items-center justify-center">
                        <IconCalendar width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
                      </span>
                      <div>
                        <p className="text-xs sm:text-sm font-semibold text-gray-900">{appt.service_name}</p>
                        <p className="text-[10px] sm:text-xs text-gray-400">💈 {appt.barber_name}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-xs sm:text-sm font-semibold text-gray-900">{appt.date}</p>
                      <p className="text-[10px] sm:text-xs text-gray-400">{appt.time}</p>
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-center py-8 sm:py-10 text-gray-500 font-medium text-sm">{t('owner.noAppointmentsYet')}</div>
              )}
            </div>
          )}
        </div>

        {/* Footer - Always visible */}
        <div className="p-4 sm:p-6 border-t border-gray-100 flex-shrink-0 bg-white rounded-b-2xl">
          <button onClick={onClose} className="btn-primary w-full !py-2.5 sm:!py-3 !text-sm">
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// MAIN COMPONENT
// ============================================
export default function OwnerClientsPage() {
  const { t } = useI18n();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [clients, setClients] = useState<Client[]>([]);
  const [filteredClients, setFilteredClients] = useState<Client[]>([]);
  const [page, setPage] = useState(1);
  const [, setTotalPages] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState(false);

  const [stats, setStats] = useState<Stats>({
    total: 0,
    newClients: 0,
    activeClients: 0,
    highCredibility: 0,
    lowCredibility: 0,
  });

  const filterOptions = [
    { label: t('owner.all'), value: 'all' },
    { label: t('owner.new'), value: 'new' },
    { label: t('owner.active'), value: 'active' },
    { label: t('owner.highTrust'), value: 'high' },
    { label: t('owner.lowTrust'), value: 'low' },
  ];

  const clientsRef = useRef<Client[]>(clients);
  useEffect(() => {
    clientsRef.current = clients;
  }, [clients]);

  const fetchClients = useCallback(async (pageNum = 1, append = false, silent = false) => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }

      if (!silent) {
        if (pageNum === 1) setLoading(true);
        else setLoadingMore(true);
      }

      const response = await fetchWithRetry(`${API_URL}/api/v1/owner/clients?page=${pageNum}&limit=20`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });

      const data = await response.json();

      if (data.success) {
        const newData: Client[] = data.data || [];
        const pagination = data.pagination || { page: 1, totalPages: 1 };

        const updatedClients = append ? [...clientsRef.current, ...newData] : newData;

        setClients(updatedClients);
        setPage(pagination.page);
        setTotalPages(pagination.totalPages);
        setHasMore(pagination.page < pagination.totalPages);

        applyFilters(updatedClients, filterType, searchQuery);

        if (pageNum === 1) {
          const newClients = newData.filter((c: Client) => {
            if (!c?.created_at) return false;
            try {
              return new Date(c.created_at) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
            } catch { return false; }
          });

          const highCredibility = newData.filter((c: Client) => (c?.credibility_score ?? 0) >= 80);
          const lowCredibility = newData.filter((c: Client) => (c?.credibility_score ?? 0) < 50);
          const activeClients = newData.filter((c: Client) =>
            (c?.credibility_score ?? 0) >= 50 && (c?.total_completed ?? 0) > 0
          );

          setStats({
            total: pagination.total || newData.length,
            newClients: newClients.length,
            activeClients: activeClients.length,
            highCredibility: highCredibility.length,
            lowCredibility: lowCredibility.length,
          });
        }
      }
    } catch (error) {
      console.error('Error fetching clients:', error);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [router, filterType, searchQuery]);

  const applyFilters = (data: Client[], filter: string, search: string) => {
    let filtered = [...data];

    if (search.trim()) {
      const query = search.toLowerCase().trim();
      filtered = filtered.filter((c: Client) =>
        (c?.name?.toLowerCase().includes(query)) ||
        (c?.phone?.includes(query)) ||
        (c?.email?.toLowerCase().includes(query))
      );
    }

    if (filter !== 'all') {
      filtered = filtered.filter((c: Client) => {
        const credibility = c?.credibility_score ?? 50;
        switch (filter) {
          case 'new':
            if (!c?.created_at) return false;
            try {
              return new Date(c.created_at) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
            } catch { return false; }
          case 'active':
            return credibility >= 50 && (c?.total_completed ?? 0) > 0;
          case 'high':
            return credibility >= 80;
          case 'low':
            return credibility < 50;
          default:
            return true;
        }
      });
    }

    setFilteredClients(filtered);
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    applyFilters(clients, filterType, value);
  };

  const handleFilterChange = (filter: string) => {
    setFilterType(filter);
    applyFilters(clients, filter, searchQuery);
  };

  const clearFilters = () => {
    setFilterType('all');
    setSearchQuery('');
    applyFilters(clients, 'all', '');
  };

  const loadMore = () => {
    if (!loadingMore && hasMore && !loading) {
      fetchClients(page + 1, true);
    }
  };

  useEffect(() => {
    fetchClients(1, false);
  }, [fetchClients]);

  // Real-time: client list updates instantly when the server broadcasts a change.
  useRealtime(['users:changed'], () => fetchClients(1, false, true), { pollMs: 60000 });

  const handleClientPress = (client: Client) => {
    setSelectedClient(client);
    setDetailModalVisible(true);
  };

  const getFilterCount = (value: string) => {
    const filtered = [...clients];
    const credibility = (c: Client) => c?.credibility_score ?? 50;
    switch (value) {
      case 'all': return clients.length;
      case 'new': return filtered.filter((c: Client) => {
        if (!c?.created_at) return false;
        try { return new Date(c.created_at) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000); } catch { return false; }
      }).length;
      case 'active': return filtered.filter((c: Client) => credibility(c) >= 50 && (c?.total_completed ?? 0) > 0).length;
      case 'high': return filtered.filter((c: Client) => credibility(c) >= 80).length;
      case 'low': return filtered.filter((c: Client) => credibility(c) < 50).length;
      default: return 0;
    }
  };

  if (loading && clients.length === 0) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('owner.loadingClients')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 animate-fade-up">
        <div className="flex-1 relative">
          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
            <IconSearch width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          </span>
          <input
            type="text"
            placeholder={t('owner.searchClients')}
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            className="input !pl-9 sm:!pl-10 !py-2 sm:!py-2.5 !text-sm"
          />
          {searchQuery && (
            <button
              onClick={clearFilters}
              aria-label={t('common.clear')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
            >
              <IconX width={14} height={14} className="sm:w-[15px] sm:h-[15px]" />
            </button>
          )}
        </div>
      </div>

      <StatsBar stats={stats} />

      <div className="flex flex-wrap gap-1.5 sm:gap-2">
        {filterOptions.map((option) => (
          <FilterChip
            key={option.value}
            label={option.label}
            count={getFilterCount(option.value)}
            active={filterType === option.value}
            onClick={() => handleFilterChange(option.value)}
          />
        ))}
      </div>

      {(filterType !== 'all' || searchQuery) && (
        <button onClick={clearFilters} className="text-xs sm:text-sm text-gold-700 hover:text-gold-800 font-semibold">
          {t('owner.clearFilters')}
        </button>
      )}

      <div className="space-y-2 sm:space-y-3">
        {filteredClients.length > 0 ? (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
              {filteredClients.map((client: Client) => (
                <ClientCard key={client.id} client={client} onPress={handleClientPress} />
              ))}
            </div>
            {hasMore && (
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full py-3 text-center text-gray-500 hover:text-gold-700 bg-white border border-gray-200 rounded-xl hover:bg-gold-50 transition-colors disabled:opacity-50 font-medium text-sm"
              >
                {loadingMore ? t('owner.loadingMore') : t('owner.loadMore')}
              </button>
            )}
          </>
        ) : (
          <div className="card p-8 sm:p-12 text-center">
            <span className="empty-icon w-12 h-12 sm:w-16 sm:h-16">
              <IconUser width={20} height={20} className="sm:w-[26px] sm:h-[26px]" />
            </span>
            <p className="text-base sm:text-lg font-bold text-gray-900">{t('owner.noClientsFound')}</p>
            <p className="text-xs sm:text-sm text-gray-500 mt-1">
              {searchQuery
                ? t('owner.noResultsFor', { query: searchQuery })
                : t('owner.noClientsRegistered')}
            </p>
          </div>
        )}
      </div>

      <ClientDetailModal
        visible={detailModalVisible}
        client={selectedClient}
        onClose={() => {
          setDetailModalVisible(false);
          setSelectedClient(null);
        }}
      />
    </div>
  );
}