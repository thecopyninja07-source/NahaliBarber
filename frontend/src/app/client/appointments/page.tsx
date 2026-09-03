// frontend/src/app/(client)/appointments/page.tsx
// Client Appointments — View, cancel, reschedule, and review your appointments

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { translateApiError } from '@/lib/translateError';
import { useRealtime } from '@/lib/useRealtime';
import {
  IconCalendar,
  IconClock,
  IconCheck,
  IconX,
  IconStar,
  IconScissors,
  IconRefresh,
  IconArrowRight,
  IconChevronRight,
  IconUser,
} from '@/components/icons';
import { localTodayStr } from '@/lib/dates';
import { fetchWithRetry } from '@/lib/fetchWithRetry';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'badge-amber' },
  confirmed: { label: 'Confirmed', cls: 'badge-blue' },
  completed: { label: 'Completed', cls: 'badge-green' },
  cancelled: { label: 'Cancelled', cls: 'badge-red' },
};

const FILTERS = ['all', 'upcoming', 'completed', 'cancelled'] as const;

// ============================================
// HELPER: Get Avatar URL with cache busting
// ============================================
const getAvatarUrl = (avatarUrl: string | null) => {
  if (!avatarUrl) return null;
  if (avatarUrl.startsWith('http://') || avatarUrl.startsWith('https://')) {
    return avatarUrl;
  }
  return `${API_URL}${avatarUrl}`;
};

const StarPicker = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => {
  const { t } = useI18n();
  return (
    <div className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} onClick={() => onChange(n)} className="transition-transform hover:scale-110" aria-label={t('client.reviewStars', { count: n })}>
          <IconStar width={26} height={26} className={n <= value ? 'text-amber-400' : 'text-gray-200'} />
        </button>
      ))}
    </div>
  );
};

export default function ClientAppointmentsPage() {
  const { t } = useI18n();
  const router = useRouter();
  const [appointments, setAppointments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [actingId, setActingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ title: string; message: string; ok?: boolean } | null>(null);
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false);
  const [imageError, setImageError] = useState<Record<string, boolean>>({});

  // Reschedule modal
  const [rescheduleTarget, setRescheduleTarget] = useState<any>(null);
  const [newDate, setNewDate] = useState('');
  const [newTime, setNewTime] = useState('');
  const [rescheduling, setRescheduling] = useState(false);

  // Review modal
  const [reviewTarget, setReviewTarget] = useState<any>(null);
  const [barberRating, setBarberRating] = useState(5);
  const [serviceRating, setServiceRating] = useState(5);
  const [comment, setComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  const authHeaders = () => {
    const token = localStorage.getItem('token');
    return { 'Authorization': `Bearer ${token}` };
  };

  const fetchAppointments = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }
      const res = await fetchWithRetry(`${API_URL}/api/v1/appointments/client`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) {
        const sorted = (data.data || []).sort((a: any, b: any) => {
          if (a.date < b.date) return 1;
          if (a.date > b.date) return -1;
          if (a.time < b.time) return 1;
          return -1;
        });
        setAppointments(sorted);
      }
    } catch (error) {
      console.error('Error fetching appointments:', error);
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    fetchAppointments();
  }, [fetchAppointments]);

  // ⚡ Real-time: the barber's status changes appear instantly, no reload.
  useRealtime(['appointment:changed', 'waiting:changed'], fetchAppointments, { pollMs: 60000 });

  const cancelAppointment = async (appt: any) => {
    if (!confirm(t('client.appointments.cancelConfirm', { service: appt.service_name, date: appt.date, time: appt.time }))) return;
    setActingId(appt.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/appointments/${appt.id}/cancel`, {
        method: 'PUT',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (data.success) {
        setToast({ title: t('toast.cancelled'), message: t('client.appointments.cancelled') });
        fetchAppointments();
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.appointments.cancelServerFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error cancelling:', error);
      setToast({ title: t('common.error'), message: t('client.appointments.cancelFailed'), ok: false });
    } finally {
      setActingId(null);
    }
  };

  const openReschedule = (appt: any) => {
    setRescheduleTarget(appt);
    setNewDate('');
    setNewTime('');
    setToast(null);
  };

  const submitReschedule = async () => {
    if (!newDate || !newTime) {
      setToast({ title: t('common.error'), message: t('client.appointments.pickDateTime'), ok: false });
      return;
    }
    setRescheduling(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/appointments/${rescheduleTarget.id}/reschedule`, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: newDate, time: newTime }),
      });
      const data = await res.json();
      if (data.success) {
        setRescheduleTarget(null);
        setToast({ title: t('toast.rescheduled'), message: t('client.appointments.rescheduled', { date: newDate, time: newTime }) });
        fetchAppointments();
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.appointments.rescheduleServerFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error rescheduling:', error);
      setToast({ title: t('common.error'), message: t('client.appointments.rescheduleFailed'), ok: false });
    } finally {
      setRescheduling(false);
    }
  };

  const openReview = (appt: any) => {
    setReviewTarget(appt);
    setBarberRating(5);
    setServiceRating(5);
    setComment('');
  };

  const submitReview = async () => {
    if (!reviewTarget) return;
    setSubmittingReview(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/reviews`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appointment_id: reviewTarget.id,
          barber_rating: barberRating,
          service_rating: serviceRating,
          comment: comment.trim() || null,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setReviewTarget(null);
        setToast({ title: t('client.appointments.thanksReview'), message: t('client.appointments.reviewSub') });
        fetchAppointments();
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.appointments.reviewServerFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error submitting review:', error);
      setToast({ title: t('common.error'), message: t('client.appointments.reviewFailed'), ok: false });
    } finally {
      setSubmittingReview(false);
    }
  };

  const today = localTodayStr();
  const filtered = appointments.filter((a) => {
    if (filter === 'all') return true;
    if (filter === 'upcoming')
      return a.status !== 'cancelled' && a.status !== 'completed' && a.date >= today;
    return a.status === filter;
  });

  // Get translated filter label
  const getFilterLabel = (filterKey: string) => {
    const labels: Record<string, string> = {
      'all': t('client.appointments.filterAll'),
      'upcoming': t('client.appointments.filterUpcoming'),
      'completed': t('client.appointments.filterCompleted'),
      'cancelled': t('client.appointments.filterCancelled'),
    };
    return labels[filterKey] || filterKey;
  };

  // Get translated status label
  const getStatusLabel = (status: string) => {
    const labels: Record<string, string> = {
      'pending': t('status.pending'),
      'confirmed': t('status.confirmed'),
      'completed': t('status.completed'),
      'cancelled': t('status.cancelled'),
    };
    return labels[status] || status;
  };

  // Format date for display
  const formatDisplayDate = (dateStr: string) => {
    if (!dateStr) return '';
    const date = new Date(dateStr + 'T00:00:00');
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    if (date.toDateString() === today.toDateString()) return t('owner.today') || 'Today';
    if (date.toDateString() === tomorrow.toDateString()) return t('owner.tomorrow') || 'Tomorrow';
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const handleImageError = (appointmentId: string) => {
    setImageError(prev => ({ ...prev, [appointmentId]: true }));
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('client.loadingAppointments')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Mobile Filter Dropdown */}
      <div className="sm:hidden">
        <button
          onClick={() => setFilterDropdownOpen(!filterDropdownOpen)}
          className="w-full flex items-center justify-between px-4 py-3 bg-white rounded-xl border border-gray-200 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <IconChevronRight width={14} height={14} className="text-gold-600 rotate-90" />
            <span className="font-medium text-gray-700 text-sm">{getFilterLabel(filter)}</span>
          </div>
          <IconChevronRight 
            width={14} 
            height={14} 
            className={`text-gray-400 transition-transform ${filterDropdownOpen ? 'rotate-90' : ''}`} 
          />
        </button>
        {filterDropdownOpen && (
          <div className="mt-2 bg-white rounded-xl border border-gray-200 shadow-lg overflow-hidden">
            {FILTERS.map((f) => (
              <button
                key={f}
                onClick={() => {
                  setFilter(f);
                  setFilterDropdownOpen(false);
                }}
                className={`w-full text-left px-4 py-3 text-sm font-medium transition-colors ${
                  filter === f
                    ? 'bg-gold-50 text-gold-700'
                    : 'text-gray-600 hover:bg-gray-50'
                } ${f !== FILTERS[FILTERS.length - 1] ? 'border-b border-gray-100' : ''}`}
              >
                {getFilterLabel(f)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Desktop Filters */}
      <div className="hidden sm:flex flex-wrap gap-2 animate-fade-up">
        {FILTERS.map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all ${
              filter === f
                ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-[var(--shadow-gold)]'
                : 'bg-white border border-gray-200 text-gray-600 hover:border-gold-300 hover:text-gold-700'
            }`}
          >
            {getFilterLabel(f)}
          </button>
        ))}
        <button
          onClick={() => { setLoading(true); fetchAppointments(); }}
          className="ml-auto btn-secondary !px-3.5 !py-2"
        >
          <IconRefresh width={14} height={14} />
          <span className="hidden sm:inline">{t('common.refresh')}</span>
        </button>
      </div>

      {/* Refresh button for mobile */}
      <div className="sm:hidden flex justify-end">
        <button
          onClick={() => { setLoading(true); fetchAppointments(); }}
          className="btn-secondary !px-3.5 !py-2 text-xs"
        >
          <IconRefresh width={14} height={14} />
          {t('common.refresh')}
        </button>
      </div>

      {/* List */}
      {filtered.length === 0 ? (
        <div className="card p-8 sm:p-14 text-center animate-fade-up">
          <span className="empty-icon">
            <IconCalendar width={24} height={24} />
          </span>
          <p className="text-gray-600 font-medium">
            {filter !== 'all' 
              ? t('client.appointments.noFiltered', { filter: getFilterLabel(filter).toLowerCase() })
              : t('client.appointments.noAppointments')
            }
          </p>
          <p className="text-sm text-gray-400 mt-1">
            {filter === 'all' ? t('client.appointments.noAppointmentsSub') : t('client.appointments.nothingHere')}
          </p>
          {filter === 'all' && (
            <button onClick={() => router.push('/client/dashboard')} className="btn-primary mt-5">
              {t('client.book')}
              <IconArrowRight width={15} height={15} />
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((appt: any, idx: number) => {
            const statusMeta = STATUS_META[appt.status] || STATUS_META.pending;
            const isUpcoming = appt.status !== 'cancelled' && appt.status !== 'completed' && appt.date >= today;
            const canReview = appt.status === 'completed' && !appt.has_review;
            const displayDate = formatDisplayDate(appt.date);
            const avatarUrl = appt.barber_avatar_url ? getAvatarUrl(appt.barber_avatar_url) : null;
            const showImage = avatarUrl && !imageError[appt.id];
            
            return (
              <div
                key={appt.id}
                className={`card card-hover p-4 sm:p-5 animate-fade-up ${appt.status === 'cancelled' ? 'opacity-60' : ''}`}
                style={{ animationDelay: `${idx * 40}ms` }}
              >
                {/* Top row: Time, Date, Status */}
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center flex-shrink-0">
                      <IconCalendar width={16} height={16} className="sm:w-[20px] sm:h-[20px]" />
                    </div>
                    <div>
                      <p className="text-sm sm:text-lg font-bold text-gray-900 leading-none">{appt.time}</p>
                      <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5">{displayDate}</p>
                    </div>
                  </div>
                  <span className={`badge ${statusMeta.cls} text-[10px] sm:text-xs`}>{getStatusLabel(appt.status)}</span>
                </div>

                {/* Middle: Service, Barber, Duration */}
                <div className="flex items-center gap-3 py-3 border-t border-b border-gray-100">
                  <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center font-bold overflow-hidden flex-shrink-0">
                    {showImage ? (
                      <img 
                        src={avatarUrl} 
                        alt={appt.barber_name || 'Barber'} 
                        className="w-full h-full object-cover"
                        style={{ 
                          objectFit: 'cover',
                          width: '100%',
                          height: '100%',
                          display: 'block'
                        }}
                        onError={() => handleImageError(appt.id)} 
                      />
                    ) : (
                      <IconUser width={14} height={14} className="sm:w-[18px] sm:h-[18px]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-gray-900 text-xs sm:text-base truncate">{appt.service_name}</p>
                    <p className="text-[10px] sm:text-sm text-gray-500 flex items-center gap-1.5">
                      <IconScissors width={10} height={10} className="sm:w-[13px] sm:h-[13px] text-gold-600" />
                      <span className="truncate">{appt.barber_name || 'Barber'}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-[10px] sm:text-xs text-gray-400">
                    <IconClock width={10} height={10} className="sm:w-[12px] sm:h-[12px]" />
                    <span>{appt.duration_minutes || 30}m</span>
                  </div>
                </div>

                {/* Bottom: Actions */}
                {(isUpcoming || canReview) && (
                  <div className="flex flex-wrap gap-2 mt-3">
                    {isUpcoming && (
                      <>
                        <button
                          onClick={() => openReschedule(appt)}
                          className="flex-1 btn-secondary !px-2 sm:!px-3 !py-2 !text-[10px] sm:!text-sm"
                        >
                          {t('client.reschedule')}
                        </button>
                        <button
                          onClick={() => cancelAppointment(appt)}
                          disabled={actingId === appt.id}
                          className="flex-1 btn-danger !px-2 sm:!px-3 !py-2 !text-[10px] sm:!text-sm"
                        >
                          <IconX width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
                          {t('common.cancel')}
                        </button>
                      </>
                    )}
                    {canReview && (
                      <button 
                        onClick={() => openReview(appt)} 
                        className="w-full btn-primary !px-2 sm:!px-3 !py-2 !text-[10px] sm:!text-sm"
                      >
                        <IconStar width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
                        {t('client.rateExperience')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ============ Reschedule Modal ============ */}
      {rescheduleTarget && (
        <div className="modal-overlay">
          <div className="modal-panel !max-w-md">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h3 className="section-title !text-xl">{t('client.reschedule')}</h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  {rescheduleTarget.service_name} · {rescheduleTarget.date} {t('barber.calendar.atTime', { time: rescheduleTarget.time })}
                </p>
              </div>
              <button
                onClick={() => setRescheduleTarget(null)}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
                aria-label={t('common.close')}
              >
                <IconX width={16} height={16} />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="label">{t('client.date')} *</label>
                <input
                  type="date"
                  value={newDate}
                  min={today}
                  onChange={(e) => setNewDate(e.target.value)}
                  className="input"
                />
              </div>
              <div>
                <label className="label">{t('appointment.chooseTime')} *</label>
                <input
                  type="time"
                  value={newTime}
                  onChange={(e) => setNewTime(e.target.value)}
                  className="input"
                />
              </div>
              <p className="text-xs text-gray-400 bg-amber-50 border border-amber-100 rounded-xl px-4 py-3">
                {t('client.appointments.rescheduleTip')}
              </p>
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={() => setRescheduleTarget(null)} className="btn-secondary flex-1">
                {t('common.cancel')}
              </button>
              <button onClick={submitReschedule} disabled={rescheduling} className="btn-primary flex-1">
                {rescheduling ? t('common.saving') : t('client.appointments.confirmReschedule')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============ Review Modal ============ */}
      {reviewTarget && (
        <div className="modal-overlay">
          <div className="modal-panel !max-w-md">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h3 className="section-title !text-xl">{t('client.rateExperience')}</h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  {reviewTarget.service_name} with {reviewTarget.barber_name}
                </p>
              </div>
              <button
                onClick={() => setReviewTarget(null)}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
                aria-label={t('common.close')}
              >
                <IconX width={16} height={16} />
              </button>
            </div>

            <div className="space-y-5">
              <div>
                <label className="label">{t('client.appointments.barberRating')}</label>
                <StarPicker value={barberRating} onChange={setBarberRating} />
              </div>
              <div>
                <label className="label">{t('client.appointments.serviceRating')}</label>
                <StarPicker value={serviceRating} onChange={setServiceRating} />
              </div>
              <div>
                <label className="label">{t('client.appointments.comments')}</label>
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  className="input resize-none h-24"
                  placeholder={t('client.appointments.commentPlaceholder')}
                />
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={() => setReviewTarget(null)} className="btn-secondary flex-1">
                {t('common.cancel')}
              </button>
              <button onClick={submitReview} disabled={submittingReview} className="btn-primary flex-1">
                <IconCheck width={15} height={15} />
                {submittingReview ? t('common.saving') : t('client.appointments.submitReview')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 left-4 right-4 sm:left-1/2 sm:-translate-x-1/2 z-50 animate-pop max-w-md mx-auto">
          <div
            className={`flex items-center gap-3 rounded-2xl px-4 sm:px-5 py-3.5 shadow-2xl border ${
              toast.ok === false ? 'bg-white border-red-200' : 'bg-white border-emerald-200'
            }`}
          >
            <span
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                toast.ok === false ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-600'
              }`}
            >
              {toast.ok === false ? <IconX width={15} height={15} /> : <IconCheck width={15} height={15} />}
            </span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-gray-900 text-sm">{toast.title}</p>
              <p className="text-xs text-gray-500 truncate">{toast.message}</p>
            </div>
            <button onClick={() => setToast(null)} aria-label={t('common.close')} className="text-gray-300 hover:text-gray-500 ml-1">
              <IconX width={14} height={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}