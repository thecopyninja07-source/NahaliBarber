// frontend/src/app/(owner)/barbers/page.tsx
// Owner Barbers — Full barber management with review analytics (Premium design)

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { useRealtime } from '@/lib/useRealtime';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { writeRequest, reportWriteFailure } from '@/lib/writeFeedback';
import { isValidEmail } from '@/lib/validation';
import {
  IconPlus,
  IconStar,
  IconPencil,
  IconPhone,
  IconX,
  IconTrash,
  IconScissors,
  IconTrendingUp,
  IconAward,
  IconUser,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

interface Barber {
  id: string;
  name: string;
  email: string;
  phone: string;
  avatar?: string;
  avatar_url?: string;
  status: 'active' | 'inactive';
  is_active?: boolean;
  appointments: number;
  completed: number;
  revenue: number;
  rating: number;
  totalReviews: number;
  positiveReviews: number;
  credibility: number;
  specialties: string[];
  created_at?: string;
}

interface Stats {
  total: number;
  active: number;
  inactive: number;
  totalBookings: number;
}

interface ReviewStats {
  totalReviews: number;
  averageRating: number;
  averageServiceRating: number;
  minRating: number;
  maxRating: number;
  positiveReviews: number;
  negativeReviews: number;
  uniqueClients: number;
}

interface BestService {
  service_id: string;
  service_name: string;
  review_count: number;
  avg_rating: number;
  avg_barber_rating: number;
}

interface WorstService {
  service_id: string;
  service_name: string;
  review_count: number;
  avg_rating: number;
  avg_barber_rating: number;
}

interface ReviewDistribution {
  rating: number;
  count: number;
}

interface RecentReview {
  id: string;
  client_name: string;
  client_avatar: string;
  service_name: string;
  rating: number;
  service_rating: number;
  comment: string;
  created_at: string;
}

interface BarberReviewsData {
  barber: {
    id: string;
    name: string;
  };
  stats: ReviewStats;
  bestServices: BestService[];
  worstServices: WorstService[];
  distribution: ReviewDistribution[];
  recentReviews: RecentReview[];
  trend: any[];
}

// ============================================
// WHATSAPP ICON
// ============================================
const WhatsAppIcon = ({ className = "w-4 h-4" }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={className}>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
  </svg>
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
        <IconStar key={`full-${i}`} className="text-amber-400" width={13} height={13} />
      ))}
      {hasHalfStar && <IconStar className="text-amber-400" width={13} height={13} />}
      {[...Array(emptyStars)].map((_, i) => (
        <IconStar key={`empty-${i}`} className="text-gray-300" width={13} height={13} />
      ))}
    </span>
  );
};

// ============================================
// STATS BAR - Mobile Optimized
// ============================================
const StatsBar = ({ stats }: { stats: Stats }) => {
  const { t } = useI18n();
  return (
  <div className="card p-3 sm:p-4">
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 sm:gap-2">
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-gray-900">{stats.total}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.total')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-emerald-600">{stats.active}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.active')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-red-500">{stats.inactive}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.inactive')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-amber-600">{stats.totalBookings}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.bookings')}</p>
      </div>
    </div>
  </div>
  );
};

// ============================================
// BARBER CARD - Mobile Optimized
// ============================================
const BarberCard = ({ barber, onEdit, onToggleStatus, onRemove, onContact, onViewReviews }: any) => {
  const { t, locale } = useI18n();
  const [imageError, setImageError] = useState(false);

  const isActive = barber.status === 'active';
  const statusColor = isActive ? '#10B981' : '#EF4444';
  const statusLabel = isActive ? t('owner.active') : t('owner.inactive');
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

  return (
    <div className="card card-hover p-3 sm:p-5 animate-fade-up">
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2 sm:gap-3.5 min-w-0">
          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 text-white flex items-center justify-center font-bold text-base sm:text-lg overflow-hidden flex-shrink-0">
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
              <IconUser width={16} height={16} className="sm:w-[20px] sm:h-[20px]" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <p className="font-bold text-gray-900 text-sm sm:text-base truncate">{barber.name}</p>
              <span className="badge text-[8px] sm:text-xs px-1.5 sm:px-2.5 py-0.5" style={{ backgroundColor: statusColor + '12', color: statusColor }}>
                {statusLabel}
              </span>
            </div>
            <p className="ltr-run text-xs sm:text-sm text-gray-500 mt-0.5 truncate">{barber.email}</p>
            <p className="ltr-run text-xs sm:text-sm text-gray-400 truncate">{barber.phone}</p>
          </div>
        </div>
        <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
          {barber.totalReviews > 0 ? (
            <div className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1 sm:py-1.5 bg-amber-50 rounded-full">
              <StarDisplay rating={barber.rating || 0} />
              <span className="text-[8px] sm:text-xs font-semibold text-gray-600 ml-0.5">({barber.totalReviews})</span>
            </div>
          ) : (
            <span className="text-[9px] sm:text-xs text-gray-400">{t('owner.noReviewsYet')}</span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3 mt-3 sm:mt-4 pt-2 sm:pt-4 border-t border-gray-100">
        <div className="text-center">
          <p className="text-base sm:text-xl font-bold text-gray-900">{barber.appointments || 0}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.bookings')}</p>
        </div>
        <div className="text-center border-x border-gray-100">
          <p className="text-base sm:text-xl font-bold text-emerald-600">{barber.completed || 0}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.done')}</p>
        </div>
        <div className="text-center">
          <p className="text-base sm:text-xl font-bold text-amber-600">{formatMoney(barber.revenue, locale)}</p>
          <p className="text-[7px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.revenue')}</p>
        </div>
      </div>

      <div className="mt-3 sm:mt-4">
        <div className="flex justify-between text-[8px] sm:text-xs text-gray-500 mb-1">
          <span className="font-medium">{t('owner.completionRate')}</span>
          <span className="font-bold" style={{ color: statusColor }}>{rate}%</span>
        </div>
        <div className="h-1.5 sm:h-2 bg-gray-100 rounded-full overflow-hidden">
          <div className="h-full rounded-full transition-all duration-700" style={{ width: `${rate}%`, backgroundColor: statusColor }} />
        </div>
      </div>

      <div className="grid grid-cols-5 gap-1 sm:gap-2 mt-3 sm:mt-4 pt-2 sm:pt-4 border-t border-gray-100">
        <button onClick={() => onEdit(barber)} className="btn-secondary !px-2 !py-1.5 sm:!py-2" title={t('common.edit')}>
          <IconPencil width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
        </button>
        <button
          onClick={() => onToggleStatus(barber)}
          className={`!px-2 !py-1.5 sm:!py-2 ${isActive ? 'btn-danger' : 'btn-success'}`}
          title={isActive ? t('owner.deactivate') : t('owner.activate')}
        >
          {isActive ? '⏸' : '▶'}
        </button>
        <button onClick={() => onContact(barber)} className="btn-secondary !px-2 !py-1.5 sm:!py-2" title={t('owner.contact')}>
          <IconPhone width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
        </button>
        <button
          onClick={() => onViewReviews(barber)}
          disabled={barber.totalReviews === 0}
          className={`!px-2 !py-1.5 sm:!py-2 ${barber.totalReviews > 0 ? 'bg-purple-50 text-purple-700 border border-purple-100 hover:bg-purple-100' : 'btn-secondary opacity-50'}`}
          title={t('owner.reviews')}
        >
          <IconTrendingUp width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
        </button>
        <button onClick={() => onRemove(barber)} className="btn-danger !px-2 !py-1.5 sm:!py-2" title={t('owner.remove')}>
          <IconTrash width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
        </button>
      </div>
    </div>
  );
};

// ============================================
// REVIEW ANALYTICS MODAL
// ============================================
const ReviewAnalyticsModal = ({ visible, barber, onClose }: any) => {
  const { t, dateLocale } = useI18n();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<BarberReviewsData | null>(null);
  const [error, setError] = useState('');

  // Read the id once: the callback only ever uses barber.id, so depending on the
  // id itself (instead of the whole object) keeps it stable across re-fetches.
  const barberId = barber?.id;

  const fetchReviews = useCallback(async () => {
    if (!barberId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const token = localStorage.getItem('token');
      const response = await fetchWithRetry(`${API_URL}/api/v1/owner/barbers/${barberId}/reviews`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const result = await response.json();
      if (result.success) {
        setData(result.data);
      } else {
        setError(result.error || t('owner.failedToLoadReviews'));
      }
    } catch (err) {
      console.error('Error fetching reviews:', err);
      setError(t('owner.failedToLoadReviews'));
    } finally {
      setLoading(false);
    }
  }, [barberId, t]);

  useEffect(() => {
    if (visible && barber) {
      fetchReviews();
    }
  }, [visible, barber, fetchReviews]);

  if (!visible) return null;

  const maxDistributionCount = data?.distribution && data.distribution.length > 0
    ? Math.max(...data.distribution.map(d => d.count))
    : 1;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-3xl">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="section-title !text-xl">{barber?.name || t('owner.barber')} — {t('owner.reviews')}</h3>
            <p className="text-xs text-gray-400 mt-0.5">{t('owner.detailedReviewAnalytics')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={16} height={16} />
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="w-10 h-10 border-4 border-purple-200 border-t-purple-600 rounded-full animate-spin" />
          </div>
        ) : error ? (
          <div className="text-center py-10 text-red-500 font-medium">{error}</div>
        ) : data ? (
          <div className="space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-gray-50 rounded-2xl p-4 text-center">
                <p className="text-2xl font-bold text-gray-900">{data.stats.totalReviews}</p>
                <p className="text-xs text-gray-500 mt-1 font-medium">{t('owner.totalReviews')}</p>
              </div>
              <div className="bg-gray-50 rounded-2xl p-4 text-center">
                <div className="flex justify-center">
                  <StarDisplay rating={data.stats.averageRating} />
                </div>
                <p className="text-xl font-bold text-gray-900 mt-1">{data.stats.averageRating.toFixed(1)}</p>
                <p className="text-xs text-gray-500 font-medium">{t('owner.avgRating')}</p>
              </div>
              <div className="bg-emerald-50 rounded-2xl p-4 text-center">
                <p className="text-2xl font-bold text-emerald-600">{data.stats.positiveReviews}</p>
                <p className="text-xs text-gray-500 mt-1 font-medium">{t('owner.positive45')}</p>
              </div>
              <div className="bg-red-50 rounded-2xl p-4 text-center">
                <p className="text-2xl font-bold text-red-500">{data.stats.negativeReviews}</p>
                <p className="text-xs text-gray-500 mt-1 font-medium">{t('owner.negative12')}</p>
              </div>
            </div>

            {data.bestServices && data.bestServices.length > 0 && (
              <div>
                <h4 className="text-sm font-bold text-gray-700 mb-2 flex items-center gap-1.5">
                  <IconAward width={15} height={15} className="text-gold-600" />
                  {t('owner.bestServices')}
                </h4>
                <div className="space-y-2">
                  {data.bestServices.map((service, index) => (
                    <div key={index} className="flex items-center justify-between gap-3 bg-emerald-50 rounded-xl px-4 py-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-sm font-bold text-emerald-600 flex-shrink-0">#{index + 1}</span>
                        <span className="font-medium text-gray-900 truncate">{service.service_name}</span>
                      </div>
                      <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
                        <StarDisplay rating={service.avg_rating} />
                        <span className="text-sm font-semibold text-gray-600">{service.avg_rating.toFixed(1)}</span>
                        <span className="text-xs text-gray-400 hidden sm:inline">({service.review_count} {t('owner.reviews')})</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.worstServices && data.worstServices.length > 0 && (
              <div>
                <h4 className="text-sm font-bold text-gray-700 mb-2">{t('owner.needsImprovement')}</h4>
                <div className="space-y-2">
                  {data.worstServices.map((service, index) => (
                    <div key={index} className="flex items-center justify-between gap-3 bg-red-50 rounded-xl px-4 py-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-sm font-bold text-red-500 flex-shrink-0">#{index + 1}</span>
                        <span className="font-medium text-gray-900 truncate">{service.service_name}</span>
                      </div>
                      <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
                        <StarDisplay rating={service.avg_rating} />
                        <span className="text-sm font-semibold text-gray-600">{service.avg_rating.toFixed(1)}</span>
                        <span className="text-xs text-gray-400 hidden sm:inline">({service.review_count} {t('owner.reviews')})</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.distribution && data.distribution.length > 0 && (
              <div>
                <h4 className="text-sm font-bold text-gray-700 mb-2">{t('owner.ratingDistribution')}</h4>
                <div className="space-y-2">
                  {data.distribution.map((d) => (
                    <div key={d.rating} className="flex items-center gap-3">
                      <span className="text-sm font-medium text-gray-600 w-12 flex items-center gap-1">
                        {d.rating} <IconStar width={12} height={12} className="text-amber-400" />
                      </span>
                      <div className="flex-1 h-3 bg-gray-100 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${(d.count / maxDistributionCount) * 100}%`,
                            backgroundColor: d.rating >= 4 ? '#10B981' : d.rating >= 3 ? '#F59E0B' : '#EF4444',
                          }}
                        />
                      </div>
                      <span className="text-xs text-gray-500 w-8 text-right font-medium">{d.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.recentReviews && data.recentReviews.length > 0 && (
              <div>
                <h4 className="text-sm font-bold text-gray-700 mb-2">{t('owner.recentReviews')}</h4>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {data.recentReviews.map((review) => (
                    <div key={review.id} className="bg-gray-50 rounded-xl p-3.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center font-bold text-xs">
                            {review.client_name?.charAt(0)?.toUpperCase() || 'U'}
                          </div>
                          <div>
                            <p className="text-sm font-medium text-gray-900">{review.client_name || t('barber.dashboard.unknown')}</p>
                            <p className="text-xs text-gray-400">{review.service_name || t('barber.dashboard.serviceLabel', { name: '' })}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <StarDisplay rating={review.rating} />
                          <span className="text-xs text-gray-500">{new Date(review.created_at).toLocaleDateString(dateLocale)}</span>
                        </div>
                      </div>
                      {review.comment && (
                        <p className="text-sm text-gray-600 mt-2 pl-[42px]">"{review.comment}"</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.stats.totalReviews === 0 && (
              <div className="text-center py-10 text-gray-500">
                <span className="empty-icon">
                  <IconStar width={26} height={26} />
                </span>
                <p className="font-medium">{t('owner.noReviewsForBarber')}</p>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};

// ============================================
// BARBER FORM MODAL
// ============================================
const BarberFormModal = ({ visible, onClose, onSave, editingBarber, loading }: any) => {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [specialties, setSpecialties] = useState('');
  // Field validation used to be four blocking browser alerts. An inline
  // message keeps the user in the form and stays translated.
  const [formError, setFormError] = useState('');

  useEffect(() => {
    setFormError('');
    if (editingBarber) {
      setName(editingBarber.name || '');
      setEmail(editingBarber.email || '');
      setPhone(editingBarber.phone || '');
      setPassword('');
      setSpecialties(editingBarber.specialties?.join(', ') || '');
    } else {
      setName('');
      setEmail('');
      setPhone('');
      setPassword('');
      setSpecialties('');
    }
  }, [editingBarber, visible]);

  const handleSave = () => {
    setFormError('');
    if (!name.trim()) {
      setFormError(t('owner.barbers.nameRequired'));
      return;
    }
    if (!email.trim()) {
      setFormError(t('owner.barbers.emailRequired'));
      return;
    }
    // "john@gmail" is refused by the API's own rule; saying so here keeps the
    // owner in the form instead of surfacing it as a generic save failure.
    if (!isValidEmail(email)) {
      setFormError(t('auth.invalidEmail'));
      return;
    }
    if (!phone.trim()) {
      setFormError(t('owner.barbers.phoneRequired'));
      return;
    }
    if (!editingBarber && !password.trim()) {
      setFormError(t('owner.barbers.passwordRequired'));
      return;
    }

    const specialtiesArray = specialties.split(',').map(s => s.trim()).filter(s => s);
    const barberData = {
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      password: password.trim() || undefined,
      specialties: specialtiesArray,
    };

    onSave(barberData);
  };

  if (!visible) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="section-title !text-xl">{editingBarber ? t('owner.barbers.editBarber') : t('owner.barbers.addNewBarber')}</h3>
            <p className="text-xs text-gray-400 mt-0.5">{editingBarber ? t('owner.barbers.updateBarberDetails') : t('owner.barbers.createBarberAccount')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={16} height={16} />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="label">{t('owner.barbers.fullName')} *</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('owner.barbers.fullNamePh')} className="input" />
          </div>
          <div>
            <label className="label">{t('owner.barbers.email')} *</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('owner.barbers.emailPh')} className="input" />
          </div>
          <div>
            <label className="label">{t('owner.barbers.phone')} *</label>
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('owner.barbers.phonePh')} className="input" />
          </div>
          {!editingBarber && (
            <div>
              <label className="label">{t('owner.barbers.password')} *</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('owner.barbers.passwordPh')} className="input" />
            </div>
          )}
          <div>
            <label className="label">{t('owner.barbers.specialties')}</label>
            <input type="text" value={specialties} onChange={(e) => setSpecialties(e.target.value)} placeholder={t('owner.barbers.specialtiesPh')} className="input" />
          </div>
        </div>

        {formError && (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-400/25 dark:bg-rose-950/60 dark:text-rose-100"
          >
            {formError}
          </p>
        )}

        <div className="flex gap-3 mt-6">
          <button onClick={onClose} className="btn-secondary flex-1">
            {t('common.cancel')}
          </button>
          <button onClick={handleSave} disabled={loading} className="btn-primary flex-1">
            {loading ? t('common.saving') : (editingBarber ? t('owner.barbers.updateBarber') : t('owner.barbers.addBarber'))}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// CONTACT MODAL
// ============================================
const ContactModal = ({ visible, barber, onClose }: any) => {
  const { t } = useI18n();
  const [imageError, setImageError] = useState(false);

  if (!visible || !barber) return null;

  const getAvatarUrl = () => {
    if (!barber.avatar_url) return null;
    if (barber.avatar_url.startsWith('http://') || barber.avatar_url.startsWith('https://')) {
      return barber.avatar_url;
    }
    return `${API_URL}${barber.avatar_url}`;
  };

  const avatarUrl = getAvatarUrl();
  const showImage = avatarUrl && !imageError;

  const formatPhoneForWhatsApp = (phone: string) => {
    if (!phone) return null;
    const cleaned = phone.replace(/[^\d+]/g, '');
    if (cleaned.startsWith('0') && !cleaned.startsWith('+')) {
      return cleaned.substring(1);
    }
    return cleaned;
  };

  const openWhatsApp = () => {
    if (!barber.phone) return;
    const formatted = formatPhoneForWhatsApp(barber.phone);
    if (formatted) {
      window.open(`https://wa.me/${formatted}`, '_blank');
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="section-title !text-xl">{t('owner.contactBarber')}</h3>
            <p className="text-xs text-gray-400 mt-0.5">{t('owner.reachOut')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={16} height={16} />
          </button>
        </div>

        <div className="text-center mb-6">
          <div className="w-16 h-16 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 text-white flex items-center justify-center text-3xl mx-auto mb-3 overflow-hidden shadow-lg">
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
              <IconUser width={26} height={26} />
            )}
          </div>
          <p className="text-lg font-bold text-gray-900">{barber.name}</p>
          <div className="flex items-center justify-center gap-4 mt-2 text-sm text-gray-500">
            {/* The VALUE is isolated, not the row — see the note in
                owner/appointments: order inside the value is fixed, the icon
                stays where the layout puts it. */}
            <span className="flex items-center gap-1.5">
              <IconPhone width={14} height={14} />
              <span className="ltr-run">{barber.phone || t('owner.noPhone')}</span>
            </span>
            <span>•</span>
            <span>✉️ <span className="ltr-run">{barber.email || t('owner.noEmail')}</span></span>
          </div>
        </div>

        <div className="flex gap-3">
          <button
            onClick={() => {
              if (barber.phone) {
                window.location.href = `tel:${barber.phone}`;
              }
            }}
            className="btn-secondary flex-1 !py-3"
          >
            <IconPhone width={16} height={16} />
            {t('owner.call')}
          </button>
          <button
            onClick={openWhatsApp}
            className="flex-1 py-3 rounded-xl bg-[#25D366] text-white font-semibold hover:bg-[#128C7E] transition-colors flex items-center justify-center gap-2"
          >
            <WhatsAppIcon className="w-4 h-4" />
            {t('owner.whatsapp')}
          </button>
        </div>

        <button onClick={onClose} className="w-full mt-4 py-2 text-sm text-gray-400 hover:text-gray-600 transition-colors">
          {t('common.close')}
        </button>
      </div>
    </div>
  );
};

// ============================================
// DELETE CONFIRMATION MODAL
// ============================================
const DeleteModal = ({ visible, barber, onClose, onConfirm }: any) => {
  const { t } = useI18n();
  if (!visible || !barber) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-sm text-center">
        <span className="empty-icon !bg-red-50 !text-red-500">
          <IconTrash width={26} height={26} />
        </span>
        <h3 className="section-title !text-xl">{t('owner.barbers.removeBarber')}</h3>
        <p className="text-sm text-gray-500 mt-2">
          {t('owner.barbers.removeConfirm')} <strong>"{barber.name}"</strong>?
        </p>
        <p className="text-xs text-red-500 mt-1.5 font-medium">{t('owner.barbers.removeWarning')}</p>

        <div className="flex gap-3 mt-6">
          <button onClick={onClose} className="btn-secondary flex-1">
            {t('common.cancel')}
          </button>
          <button onClick={onConfirm} className="btn-danger flex-1 !py-2.5 bg-red-600 !text-white hover:bg-red-700 border-transparent">
            {t('owner.barbers.remove')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// MAIN COMPONENT
// ============================================
export default function OwnerBarbersPage() {
  const router = useRouter();
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [barbers, setBarbers] = useState<Barber[]>([]);
  const [page, setPage] = useState(1);
  const [, setTotalPages] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [modalVisible, setModalVisible] = useState(false);
  const [editingBarber, setEditingBarber] = useState<Barber | null>(null);
  const [barberToDelete, setBarberToDelete] = useState<Barber | null>(null);
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [contactModalVisible, setContactModalVisible] = useState(false);
  const [selectedBarber, setSelectedBarber] = useState<Barber | null>(null);
  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const [reviewBarber, setReviewBarber] = useState<Barber | null>(null);
  const [saving, setSaving] = useState(false);

  const [stats, setStats] = useState<Stats>({
    total: 0,
    active: 0,
    inactive: 0,
    totalBookings: 0,
  });

  const fetchBarbers = useCallback(async (pageNum = 1, append = false, silent = false) => {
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

      const response = await fetchWithRetry(`${API_URL}/api/v1/owner/barbers?page=${pageNum}&limit=20`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });

      const data = await response.json();

      if (data.success) {
        const newData = data.data || [];
        const pagination = data.pagination || { page: 1, totalPages: 1 };

        const mappedBarbers: Barber[] = newData.map((b: any) => ({
          id: b.id,
          name: b.name,
          email: b.email,
          phone: b.phone,
          avatar_url: b.avatar_url,
          status: b.is_active ? 'active' : 'inactive',
          is_active: b.is_active,
          appointments: b.appointments || 0,
          completed: b.completed || 0,
          revenue: b.revenue || 0,
          rating: b.rating || 0,
          totalReviews: b.totalReviews || 0,
          positiveReviews: b.positiveReviews || 0,
          credibility: b.credibility || 0,
          specialties: b.specialties || [],
          created_at: b.created_at,
        }));

        if (append) {
          setBarbers(prev => [...prev, ...mappedBarbers]);
        } else {
          setBarbers(mappedBarbers);
        }

        setPage(pagination.page);
        setTotalPages(pagination.totalPages);
        setHasMore(pagination.page < pagination.totalPages);

        if (pageNum === 1) {
          const active = mappedBarbers.filter(b => b.status === 'active').length;
          const inactive = mappedBarbers.filter(b => b.status === 'inactive').length;
          const totalBookings = mappedBarbers.reduce((sum, b) => sum + b.appointments, 0);

          setStats({
            total: pagination.total || mappedBarbers.length,
            active,
            inactive,
            totalBookings,
          });
        }
      }
    } catch (error) {
      console.error('Error fetching barbers:', error);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [router]);

  const loadMore = () => {
    if (!loadingMore && hasMore && !loading) {
      fetchBarbers(page + 1, true);
    }
  };

  useEffect(() => {
    fetchBarbers(1, false);
  }, [fetchBarbers]);

  // Real-time: barber list updates instantly when the server broadcasts a change.
  useRealtime(['users:changed'], () => fetchBarbers(1, false, true), { pollMs: 60000 });

  const handleAddBarber = async (barberData: any) => {
    // The retry re-runs the whole action — request, list refresh and dialog
    // close — not just the network call.
    const attempt = async () => {
      setSaving(true);
      const { ok } = await writeRequest(
        'write.act.addBarber',
        () =>
          fetch(`${API_URL}/api/v1/auth/register`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              // Creating a barber is an owner action: the API refuses a
              // `role: 'barber'` signup that does not carry the owner's
              // session, so this call must present it.
              'Authorization': `Bearer ${localStorage.getItem('token')}`,
            },
            body: JSON.stringify({
              email: barberData.email,
              password: barberData.password,
              name: barberData.name,
              phone: barberData.phone,
              role: 'barber',
            }),
          }),
        { retry: () => attempt() }
      );
      setSaving(false);
      // The dialog stays open with the typed details on failure.
      if (!ok) return;

      setBarbers([]);
      setPage(1);
      await fetchBarbers(1, false);
      setModalVisible(false);
    };

    await attempt();
  };

  const handleEditBarber = async (barberData: any) => {
    if (!editingBarber) return;
    const token = localStorage.getItem('token');
    const barberId = editingBarber.id;

    // This used to PUT /auth/profile, which updates whoever holds the token —
    // so editing a barber quietly renamed the OWNER and left the barber
    // untouched. It now targets the barber by id (owner-only route).
    const attempt = async () => {
      setSaving(true);
      const { ok } = await writeRequest(
        'write.act.updateBarber',
        () =>
          fetch(`${API_URL}/api/v1/users/${barberId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
              name: barberData.name,
              phone: barberData.phone,
            }),
          }),
        { retry: () => attempt() }
      );
      setSaving(false);
      if (!ok) return;

      setBarbers([]);
      setPage(1);
      await fetchBarbers(1, false);
      setModalVisible(false);
      setEditingBarber(null);
    };

    await attempt();
  };

  const handleDeleteBarber = async () => {
    if (!barberToDelete) return;
    // Captured: the retry runs after the dialog state may have moved on.
    const target = barberToDelete;
    const token = localStorage.getItem('token');

    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.deleteBarber',
        () =>
          fetch(`${API_URL}/api/v1/users/${target.id}`, {
            method: 'DELETE',
            headers: {
              'Authorization': `Bearer ${token}`,
            },
          }),
        { retry: () => attempt() }
      );

      // The confirm dialog stays open on failure, so the decision still stands
      // and the person is not removed from the list on a refused delete.
      if (!ok) return;

      setBarbers(prev => prev.filter((b: Barber) => b.id !== target.id));
      setDeleteModalVisible(false);
      setBarberToDelete(null);
    };

    await attempt();
  };

  const handleToggleStatus = async (barber: Barber) => {
    const newStatus: Barber['status'] = barber.status === 'active' ? 'inactive' : 'active';
    const originalStatus = barber.status;
    // `is_active` is optional on the row type; the status string is the source
    // of truth when it is missing.
    const originalActive = barber.is_active ?? originalStatus === 'active';

    // The badge flips instantly; `applyStatus` is the single place that puts it
    // back, so a failed first attempt and a successful retry cannot disagree.
    const applyStatus = (status: Barber['status'], isActive: boolean) =>
      setBarbers(prev =>
        prev.map((b: Barber) =>
          b.id === barber.id ? { ...b, status, is_active: isActive } : b
        )
      );

    applyStatus(newStatus, newStatus === 'active');

    const token = localStorage.getItem('token');
    if (!token) {
      // No token means no retry could work — say why instead of offering one.
      applyStatus(originalStatus, originalActive);
      reportWriteFailure({ action: 'write.act.toggleBarberStatus', kind: 'session' });
      return;
    }

    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.toggleBarberStatus',
        () =>
          fetch(`${API_URL}/api/v1/barbers/${barber.id}/status`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ status: newStatus }),
          }),
        // The row's own badge is the confirmation; a "Saved" card would repeat
        // what the list already shows. A failure still speaks.
        { silentSuccess: true, retry: () => attempt() }
      );

      if (!ok) {
        // Never leave the badge claiming a status the server refused.
        applyStatus(originalStatus, originalActive);
        return;
      }

      // Re-asserted because a failed first attempt reverted it.
      applyStatus(newStatus, newStatus === 'active');
      setStats(prev => {
        const activeChange = newStatus === 'active' ? 1 : -1;
        return {
          ...prev,
          active: prev.active + activeChange,
          inactive: prev.inactive - activeChange,
        };
      });
    };

    await attempt();
  };

  const handleContact = (barber: Barber) => {
    setSelectedBarber(barber);
    setContactModalVisible(true);
  };

  const handleViewReviews = (barber: Barber) => {
    setReviewBarber(barber);
    setReviewModalVisible(true);
  };

  const openAddModal = () => {
    setEditingBarber(null);
    setModalVisible(true);
  };

  const openEditModal = (barber: Barber) => {
    setEditingBarber(barber);
    setModalVisible(true);
  };

  if (loading && barbers.length === 0) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('owner.loadingBarbers')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-up">
        <div>
          <h2 className="page-title text-xl sm:text-2xl md:text-3xl">{t('owner.barbers')}</h2>
          <p className="page-subtitle text-xs sm:text-sm">{t('owner.barbers.subtitle')}</p>
        </div>
        <button onClick={openAddModal} className="btn-primary !py-2 sm:!py-2.5 !text-sm">
          <IconPlus width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          {t('owner.barbers.addBarber')}
        </button>
      </div>

      <StatsBar stats={stats} />

      <div className="space-y-2 sm:space-y-3">
        {barbers.length > 0 ? (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
              {barbers.map((barber: Barber) => (
                <BarberCard
                  key={barber.id}
                  barber={barber}
                  onEdit={openEditModal}
                  onToggleStatus={handleToggleStatus}
                  onRemove={(b: Barber) => {
                    setBarberToDelete(b);
                    setDeleteModalVisible(true);
                  }}
                  onContact={handleContact}
                  onViewReviews={handleViewReviews}
                />
              ))}
            </div>
            {hasMore && (
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full py-3 text-center text-gray-500 hover:text-gold-700 bg-white border border-gray-200 rounded-xl hover:bg-gold-50 transition-colors disabled:opacity-50 font-medium text-sm"
              >
                {loadingMore ? t('owner.loadingMore') : t('owner.loadMoreBarbers')}
              </button>
            )}
          </>
        ) : (
          <div className="card p-8 sm:p-12 text-center">
            <span className="empty-icon w-12 h-12 sm:w-16 sm:h-16">
              <IconScissors width={20} height={20} className="sm:w-[26px] sm:h-[26px]" />
            </span>
            <p className="text-base sm:text-lg font-bold text-gray-900">{t('owner.barbers.noBarbersFound')}</p>
            <p className="text-xs sm:text-sm text-gray-500 mt-1">{t('owner.barbers.noBarbersSub')}</p>
            <button onClick={openAddModal} className="btn-primary mt-4 sm:mt-5 !py-2 sm:!py-2.5 !text-sm">
              <IconPlus width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
              {t('owner.barbers.addBarber')}
            </button>
          </div>
        )}
      </div>

      <BarberFormModal
        visible={modalVisible}
        onClose={() => {
          setModalVisible(false);
          setEditingBarber(null);
        }}
        onSave={editingBarber ? handleEditBarber : handleAddBarber}
        editingBarber={editingBarber}
        loading={saving}
      />

      <DeleteModal
        visible={deleteModalVisible}
        barber={barberToDelete}
        onClose={() => {
          setDeleteModalVisible(false);
          setBarberToDelete(null);
        }}
        onConfirm={handleDeleteBarber}
      />

      <ContactModal
        visible={contactModalVisible}
        barber={selectedBarber}
        onClose={() => {
          setContactModalVisible(false);
          setSelectedBarber(null);
        }}
      />

      <ReviewAnalyticsModal
        visible={reviewModalVisible}
        barber={reviewBarber}
        onClose={() => {
          setReviewModalVisible(false);
          setReviewBarber(null);
        }}
      />
    </div>
  );
}