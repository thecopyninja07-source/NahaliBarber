// frontend/src/app/(client)/dashboard/page.tsx
// Client Dashboard — Home screen with barbers, stats, and upcoming appointments

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { translateApiError } from '@/lib/translateError';
import { useRealtime } from '@/lib/useRealtime';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import {
  IconCalendar,
  IconShield,
  IconAward,
  IconStar,
  IconCheck,
  IconX,
  IconScissors,
  IconArrowRight,
  IconUsers,
  IconClock,
} from '@/components/icons';
import { localDateStr, localTodayStr } from '@/lib/dates';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// ============================================
// HELPER: Get Avatar URL with cache busting
// ============================================
const getAvatarUrl = (avatarUrl: string | null, cacheBust?: number) => {
  if (!avatarUrl) return null;
  if (avatarUrl.startsWith('http://') || avatarUrl.startsWith('https://')) {
    return avatarUrl;
  }
  const cleanPath = avatarUrl.startsWith('/') ? avatarUrl : `/${avatarUrl}`;
  const timestamp = cacheBust || Date.now();
  return `${API_URL}${cleanPath}?t=${timestamp}`;
};

// ============================================
// STAT CARD
// ============================================
const StatCard = ({ value, label, icon, color }: any) => {
  const Icon = icon;
  const colorMap: any = {
    gold: 'bg-gold-100 text-gold-700',
    emerald: 'bg-emerald-100 text-emerald-700',
    amber: 'bg-amber-100 text-amber-700',
    gray: 'bg-gray-100 text-gray-700',
  };
  return (
    <div className="flex-1 text-center">
      <span className={`w-9 h-9 rounded-xl ${colorMap[color] || colorMap.gray} flex items-center justify-center mx-auto`}>
        <Icon width={17} height={17} />
      </span>
      <p className="text-2xl font-bold text-gray-900 mt-2">{value}</p>
      <p className="text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{label}</p>
    </div>
  );
};

// ============================================
// BARBER CARD
// ============================================
const BarberCard = ({ barber, onPress }: any) => {
  const [imageError, setImageError] = useState(false);
  const [cacheBust] = useState(() => Date.now());

  const avatarUrl = barber?.avatar_url ? getAvatarUrl(barber.avatar_url, cacheBust) : null;

  return (
    <button
      onClick={() => onPress(barber)}
      className="flex flex-col items-center min-w-[88px] p-3.5 bg-white rounded-2xl border border-gray-200/70 shadow-[var(--shadow-card)] hover:shadow-[var(--shadow-card-lg)] hover:border-gold-300 hover:-translate-y-0.5 transition-all duration-300"
    >
      <div className="relative">
        <div className="w-14 h-14 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 flex items-center justify-center text-xl overflow-hidden ring-2 ring-gold-100">
          {avatarUrl && !imageError ? (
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
            <span className="text-lg font-bold text-white">
              {barber.name?.charAt(0)?.toUpperCase() || 'B'}
            </span>
          )}
        </div>
        <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-emerald-500 ring-2 ring-white" />
      </div>
      <p className="text-sm font-semibold text-gray-900 mt-2">{barber.name}</p>
      <div className="flex items-center gap-0.5 mt-0.5">
        <IconStar className="text-amber-400" width={12} height={12} />
        <span className="text-xs text-gray-400 font-medium">{barber.rating || 0}</span>
      </div>
    </button>
  );
};

// ============================================
// UPCOMING APPOINTMENT CARD
// ============================================
const UpcomingAppointment = ({ appointment, onConfirm }: any) => {
  const { t } = useI18n();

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

  if (!appointment) {
    return (
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-gray-950 via-gray-900 to-gray-950 p-7 text-white shadow-xl animate-fade-up">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute -top-16 -right-16 w-56 h-56 rounded-full bg-gold-500/20 blur-3xl" />
        </div>
        <div className="relative">
          <p className="text-xs font-semibold text-gold-400 uppercase tracking-widest">{t('client.upcomingAppointment')}</p>
          <p className="text-xl font-bold mt-4">{t('client.noUpcoming')}</p>
          <p className="text-sm text-gray-400 mt-1">{t('client.noUpcomingSub')}</p>
          <span className="inline-flex items-center gap-2 mt-5 px-4 py-2 rounded-xl bg-gold-500/15 text-gold-400 text-sm font-medium">
            <IconCalendar width={15} height={15} />
            {t('client.bookingOpen247')}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-gray-950 via-gray-900 to-gray-950 p-7 text-white shadow-xl animate-fade-up">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute -top-16 -right-16 w-56 h-56 rounded-full bg-gold-500/20 blur-3xl" />
      </div>
      <div className="relative">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold text-gold-400 uppercase tracking-widest">{t('client.upcomingAppointment')}</p>
          <span className="badge bg-gold-500/15 text-gold-400">
            ● {getStatusLabel(appointment.status || 'pending')}
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-5 mt-5">
          <div className="text-center sm:text-left">
            <p className="text-4xl font-light tracking-tight">{appointment.time}</p>
            <p className="text-xs text-gray-400 mt-1">{appointment.duration_minutes || 30} min</p>
          </div>
          <div className="w-px h-12 bg-white/10 hidden sm:block" />
          <div>
            <p className="text-lg font-semibold">{appointment.service_name}</p>
            <p className="text-sm text-gray-400 mt-0.5 flex items-center gap-1.5">
              <IconScissors width={13} height={13} className="text-gold-500" />
              {appointment.barber_name}
            </p>
            <p className="text-sm text-gray-500 mt-0.5">{appointment.date}</p>
          </div>
        </div>

        <button
          onClick={() => onConfirm(appointment)}
          className="w-full mt-6 py-3 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold transition-all border border-white/10 backdrop-blur-sm flex items-center justify-center gap-2"
        >
          <IconCheck width={16} height={16} className="text-emerald-400" />
          {t('client.confirmArrival')}
        </button>
      </div>
    </div>
  );
};

// ============================================
// BARBER PROFILE MODAL
// ============================================
const BarberProfileModal = ({ visible, barber, onClose, onBook }: any) => {
  const { t } = useI18n();
  const [imageError, setImageError] = useState(false);
  const [cacheBust] = useState(() => Date.now());

  if (!visible || !barber) return null;

  const specialties = Array.isArray(barber.specialties)
    ? barber.specialties
    : barber.specialties?.split(',') || ['Haircut', 'Beard', 'Shave'];

  const avatarUrl = barber?.avatar_url ? getAvatarUrl(barber.avatar_url, cacheBust) : null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md">
        <button onClick={onClose} aria-label={t('common.close')} className="float-right w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
          <IconX width={16} height={16} />
        </button>

        <div className="text-center">
          <div className="w-20 h-20 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 flex items-center justify-center text-3xl mx-auto overflow-hidden ring-4 ring-gold-100">
            {avatarUrl && !imageError ? (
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
              <span className="text-3xl font-bold text-white">
                {barber.name?.charAt(0)?.toUpperCase() || 'B'}
              </span>
            )}
          </div>
          <h3 className="text-xl font-bold text-gray-900 mt-4">{barber.name}</h3>
          <div className="flex items-center justify-center gap-1 mt-1">
            <IconStar className="text-amber-400" width={15} height={15} />
            <span className="text-sm text-gray-500 font-medium">{barber.rating || 4.9} ({barber.reviews || 0} {t('client.profile.reviews')})</span>
          </div>

          <div className="flex flex-wrap justify-center gap-1.5 mt-4">
            {specialties.map((s: string, i: number) => (
              <span key={i} className="px-3 py-1 text-xs font-medium bg-gold-100 text-gold-800 rounded-full">
                {s.trim()}
              </span>
            ))}
          </div>

          <div className="flex items-center justify-center gap-4 mt-4 text-sm text-gray-500">
            <span className="flex items-center gap-1.5">
              <IconClockMini />
              {barber.since || 'New'}
            </span>
            <span className="w-1 h-1 rounded-full bg-gray-300" />
            <span className="flex items-center gap-1.5 text-emerald-600 font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              {t('client.profile.available')}
            </span>
          </div>
        </div>

        <div className="mt-5 p-4 bg-gray-50 rounded-2xl">
          <p className="text-sm text-gray-600 leading-relaxed">
            {barber.bio || t('client.profile.barberBio', { specialties: specialties.join(', ') })}
          </p>
        </div>

        <button
          onClick={() => {
            onClose();
            onBook(barber);
          }}
          className="btn-primary w-full mt-5"
        >
          {t('client.bookNowWith', { name: barber.name })}
          <IconArrowRight width={16} height={16} />
        </button>
      </div>
    </div>
  );
};

const IconClockMini = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </svg>
);

// ============================================
// BOOKING MODAL
// ============================================
const BookingModal = ({ visible, onClose, onConfirm, selectedBarber, token }: any) => {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [services, setServices] = useState<any[]>([]);
  const [joiningWait, setJoiningWait] = useState(false);
  const [joinedWaiting, setJoinedWaiting] = useState(false);
  const [selectedService, setSelectedService] = useState<any>(null);
  const [selectedDate, setSelectedDate] = useState(() => localTodayStr());
  const [selectedTime, setSelectedTime] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [availableSlots, setAvailableSlots] = useState<any[]>([]);
  const [fetchingSlots, setFetchingSlots] = useState(false);
  const [barberAvailability, setBarberAvailability] = useState<any[]>([]);

  const fetchServices = useCallback(async () => {
    try {
      const response = await fetchWithRetry(`${API_URL}/api/v1/services`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.success) {
        setServices(data.data || []);
      }
    } catch (error) {
      console.error('Error fetching services:', error);
    }
  }, [token]);

  const fetchBarberAvailability = useCallback(async () => {
    if (!selectedBarber?.id) return;
    try {
      const response = await fetchWithRetry(`${API_URL}/api/v1/barbers/${selectedBarber.id}/availability`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.success) {
        setBarberAvailability(data.data || []);
      }
    } catch (error) {
      console.error('Error fetching barber availability:', error);
    }
  }, [selectedBarber, token]);

  const isDayWorking = (dateStr: string) => {
    const dayOfWeek = new Date(dateStr + 'T00:00:00').getDay();
    const dayData = barberAvailability.find((d: any) => d.day_of_week === dayOfWeek);
    return dayData?.is_working ?? false;
  };

  const fetchAvailableSlots = useCallback(async () => {
    if (!selectedBarber?.id || !selectedService) return;

    setFetchingSlots(true);
    try {
      const timestamp = Date.now();
      const response = await fetchWithRetry(
        `${API_URL}/api/v1/barbers/${selectedBarber.id}/available-slots?date=${selectedDate}&duration=${selectedService.duration_minutes}&_=${timestamp}`,
        {
          headers: { 'Authorization': `Bearer ${token}` },
          cache: 'no-store',
        },
        { retries: 1 }
      );
      const data = await response.json();
      if (data.success) {
        const available = data.data.slots
          .filter((slot: any) => slot.available)
          .map((slot: any) => slot.time);
        setAvailableSlots(available);
        setSelectedTime((prev) => (prev && !available.includes(prev) ? '' : prev));
      }
    } catch (error) {
      console.error('Error fetching slots:', error);
    } finally {
      setFetchingSlots(false);
    }
  }, [selectedBarber, selectedService, selectedDate, token]);

  useEffect(() => {
    if (visible) setJoinedWaiting(false);
  }, [visible]);

  useEffect(() => {
    if (visible && token) {
      fetchServices();
      if (selectedBarber?.id) {
        fetchBarberAvailability();
      }
    }
  }, [visible, token, selectedBarber, fetchServices, fetchBarberAvailability]);

  useEffect(() => {
    if (visible && selectedService && selectedDate && selectedBarber?.id) {
      fetchAvailableSlots();
    }
  }, [visible, selectedService, selectedDate, selectedBarber, fetchAvailableSlots]);

  if (!visible) return null;

  const joinWaitingList = async () => {
    if (!selectedBarber?.id || !selectedDate) return;
    setJoiningWait(true);
    try {
      const response = await fetch(`${API_URL}/api/v1/waiting-list/join`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          barber_id: selectedBarber.id,
          preferred_date: selectedDate,
          preferred_time: selectedTime || null,
          service_id: selectedService?.id || null,
        }),
      });
      const data = await response.json();
      if (data.success) {
        // Stay in the booking modal — joining the list must not interrupt the
        // booking flow. Show the joined state; the client can keep booking or
        // open the waiting list via the link below.
        setJoinedWaiting(true);
      } else {
        alert(translateApiError(t, data, 'client.waitingList.joinError'));
      }
    } catch (error) {
      console.error('Error joining waiting list:', error);
      alert(t('client.waitingList.joinError'));
    } finally {
      setJoiningWait(false);
    }
  };

  const handleConfirm = async () => {
    if (!selectedService || !selectedDate || !selectedTime) {
      alert(t('client.dashboard.selectServiceDate'));
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/v1/appointments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          barber_id: selectedBarber?.id,
          service_id: selectedService.id,
          date: selectedDate,
          time: selectedTime,
          notes: notes.trim(),
        }),
      });
      const data = await response.json();
      if (data.success) {
        onConfirm(selectedService, selectedDate, selectedTime, notes, selectedBarber);
        onClose();
      } else {
        alert(translateApiError(t, data, 'client.dashboard.bookFailed'));
      }
    } catch (error) {
      console.error('Error booking:', error);
      alert(t('client.dashboard.bookFailed'));
    } finally {
      setLoading(false);
    }
  };

  const generateDays = () => {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const dateStr = localDateStr(d);
      // Locale-aware SHORT day name (Sun, Mon… / dim., lun.… / الأحد، الاثنين…)
      // so long names like "Wednesday" never wrap inside the small pills.
      const dayName = d.toLocaleDateString(
        locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US',
        { weekday: 'short' }
      );
      const dayNum = d.getDate();
      const isToday = i === 0;
      const isWorking = isDayWorking(dateStr);

      days.push({
        date: dateStr,
        dayName,
        dayNum,
        isToday,
        isWorking,
      });
    }
    return days;
  };

  const days = generateDays();

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="section-title !text-xl">
              {selectedBarber ? t('client.bookWith', { name: selectedBarber.name }) : t('client.bookAppointment')}
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">{t('client.chooseServiceAndTime')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={16} height={16} />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="label">{t('client.service')} *</label>
            <select
              value={selectedService?.id || ''}
              onChange={(e) => {
                const service = services.find(s => s.id === e.target.value);
                setSelectedService(service || null);
                setSelectedTime('');
              }}
              className="input"
            >
              <option value="">{t('client.selectService')}</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} - {s.duration_minutes || s.duration}min - {s.price}€
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">{t('client.date')} *</label>
            <div className="grid grid-cols-7 gap-1">
              {days.map((d) => (
                <button
                  key={d.date}
                  onClick={() => {
                    setSelectedDate(d.date);
                    setSelectedTime('');
                  }}
                  className={`py-2 rounded-xl text-sm font-medium transition-colors ${
                    selectedDate === d.date
                      ? 'bg-gradient-to-b from-gold-500 to-gold-600 text-white shadow-sm'
                      : d.isToday
                      ? 'bg-gold-50 text-gold-700 border border-gold-200'
                      : d.isWorking
                      ? 'bg-gray-50 text-gray-700 hover:bg-gray-100'
                      : 'bg-gray-100 text-gray-400 cursor-not-allowed opacity-60'
                  }`}
                  disabled={!d.isWorking}
                >
                  <span className="block text-[10px]">{d.dayName}</span>
                  <span className="block text-base font-bold">{d.dayNum}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="label">
              {t('appointment.chooseTime')} *
              {fetchingSlots && <span className="text-xs text-gray-400 ml-2 font-normal">{t('common.loading')}</span>}
            </label>
            {availableSlots.length > 0 ? (
              <>
                <div className="grid grid-cols-4 gap-1.5">
                  {availableSlots.map((t) => (
                    <button
                      key={t}
                      onClick={() => setSelectedTime(t)}
                      className={`py-2 rounded-xl text-sm font-medium transition-colors ${
                        selectedTime === t
                          ? 'bg-gradient-to-b from-gold-500 to-gold-600 text-white shadow-sm'
                          : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
                      }`}
                    >
                      {t}
                    </button>
                    ))}
                  </div>
                  {/* Join the waiting list — under the time grid, solid amber
                      button (matches the day-full variant) */}
                  {joinedWaiting ? (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2.5">
                      <p className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5 min-w-0">
                        <IconCheck width={13} height={13} />
                        <span className="truncate">{t('client.waitingList.joinedForDay', { date: selectedDate })}</span>
                      </p>
                      <button
                        onClick={() => router.push('/client/waiting-list')}
                        className="text-xs font-medium text-emerald-700 hover:text-emerald-800 underline underline-offset-2 shrink-0"
                      >
                        {t('client.waitingList.viewList')}
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={joinWaitingList}
                      disabled={joiningWait}
                      className="mt-3 w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2 shadow-[var(--shadow-gold)]"
                    >
                      <IconUsers width={15} height={15} />
                      {joiningWait ? t('common.saving') : t('client.waitingList.joinLink')}
                    </button>
                  )}
              </>
            ) : fetchingSlots ? (
              <p className="text-sm text-gray-400 bg-gray-50 rounded-xl px-4 py-3">
                {t('client.checkingAvailability')}
              </p>
            ) : selectedService ? (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-4 animate-pop">
                <p className="text-sm font-bold text-amber-800 flex items-center gap-1.5">
                  <IconClock width={14} height={14} />
                  {t('client.waitingList.dayFull')}
                </p>
                <p className="text-xs text-amber-700/80 mt-0.5">{t('client.waitingList.dayFullSub')}</p>
                {joinedWaiting ? (
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2.5">
                    <p className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5 min-w-0">
                      <IconCheck width={13} height={13} />
                      <span className="truncate">{t('client.waitingList.joinedForDay', { date: selectedDate })}</span>
                    </p>
                    <button
                      onClick={() => router.push('/client/waiting-list')}
                      className="text-xs font-medium text-emerald-700 hover:text-emerald-800 underline underline-offset-2 shrink-0"
                    >
                      {t('client.waitingList.viewList')}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={joinWaitingList}
                    disabled={joiningWait}
                    className="mt-3 w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2 shadow-[var(--shadow-gold)]"
                  >
                    <IconUsers width={15} height={15} />
                    {joiningWait ? t('common.saving') : t('client.waitingList.joinLink')}
                  </button>
                )}
              </div>
            ) : (
              <p className="text-sm text-gray-400 bg-gray-50 rounded-xl px-4 py-3">
                {t('client.selectService')}
              </p>
            )}
          </div>

          <div>
            <label className="label">{t('client.notes')}</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('appointment.specialRequests')}
              className="input resize-none h-20"
            />
          </div>
        </div>

        <div className="flex gap-3 mt-6">
          <button onClick={onClose} className="btn-secondary flex-1">
            {t('common.cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={loading || !selectedService || !selectedDate || !selectedTime}
            className="btn-primary flex-1"
          >
            {loading ? t('appointment.booking') : t('appointment.bookNow')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// MAIN DASHBOARD
// ============================================
export default function ClientDashboardPage() {
  const { t } = useI18n();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [barbers, setBarbers] = useState<any[]>([]);
  const [upcomingAppointment, setUpcomingAppointment] = useState<any>(null);
  const [stats, setStats] = useState({
    appointments: 0,
    loyalty: 0,
    credibility: 50,
  });
  const [selectedBarber, setSelectedBarber] = useState<any>(null);
  const [profileVisible, setProfileVisible] = useState(false);
  const [bookingVisible, setBookingVisible] = useState(false);
  const [alertData, setAlertData] = useState<{ title: string; message: string } | null>(null);
  const [waitingEntries, setWaitingEntries] = useState<any[]>([]);

  const fetchData = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }

      const user = JSON.parse(localStorage.getItem('user') || '{}');
      const authHeaders = { 'Authorization': `Bearer ${token}` };

      // Fire all independent fetches in parallel
      const [barbersResult, wlResult, apptsResult, credResult, loyalResult] = await Promise.allSettled([
        fetchWithRetry(`${API_URL}/api/v1/barbers`).then((r) => r.json()),
        fetchWithRetry(`${API_URL}/api/v1/waiting-list/status`, { headers: authHeaders }).then((r) => r.json()),
        fetchWithRetry(`${API_URL}/api/v1/appointments/client`, { headers: authHeaders }).then((r) => r.json()),
        user.id ? fetchWithRetry(`${API_URL}/api/v1/credibility/${user.id}`, { headers: authHeaders }).then((r) => r.json()) : Promise.resolve(null),
        user.id ? fetchWithRetry(`${API_URL}/api/v1/loyalty/${user.id}`, { headers: authHeaders }).then((r) => r.json()) : Promise.resolve(null),
      ]);

      if (barbersResult.status === 'fulfilled' && barbersResult.value?.success) {
        setBarbers(barbersResult.value.data || []);
      }

      if (wlResult.status === 'fulfilled' && wlResult.value?.success) {
        setWaitingEntries(wlResult.value.data || []);
      }

      if (apptsResult.status === 'fulfilled' && apptsResult.value?.success) {
        const appointments = apptsResult.value.data || [];
        setStats(prev => ({ ...prev, appointments: appointments.length }));

        const today = localTodayStr();
        const upcoming = appointments
          .filter((a: any) => a.status !== 'cancelled' && a.status !== 'completed' && a.date >= today)
          .sort((a: any, b: any) => {
            if (a.date < b.date) return -1;
            if (a.date > b.date) return 1;
            if (a.time < b.time) return -1;
            if (a.time > b.time) return 1;
            return 0;
          });
        setUpcomingAppointment(upcoming[0] || null);
      }

      if (credResult.status === 'fulfilled' && credResult.value?.success) {
        setStats(prev => ({ ...prev, credibility: credResult.value.data.score || 50 }));
      }

      if (loyalResult.status === 'fulfilled' && loyalResult.value?.success) {
        setStats(prev => ({ ...prev, loyalty: loyalResult.value.data.points || 0 }));
      }
    } catch (error) {
      console.error('Error fetching data:', error);
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // ⚡ Real-time: update instantly when an appointment or waiting-list event happens.
  useRealtime(
    ['appointment:changed', 'waiting:offer', 'waiting:changed'],
    fetchData,
    { pollMs: 60000 }
  );

  const handleBarberPress = (barber: any) => {
    setSelectedBarber(barber);
    setProfileVisible(true);
  };

  const handleBookFromProfile = (barber: any) => {
    setSelectedBarber(barber);
    setBookingVisible(true);
  };

  const handleBookingConfirm = (service: any, date: string, time: string, notes: string, barber: any) => {
    setAlertData({
      title: t('client.bookingConfirmed'),
      message: t('client.bookingConfirmedMsg', { date, time, service: service.name, barber: barber?.name || 'Barber' }),
    });
    setBookingVisible(false);
    fetchData();
  };

  const handleConfirmArrival = async (appointment: any) => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${API_URL}/api/v1/appointments/${appointment.id}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ status: 'confirmed' }),
      });
      const data = await response.json();
      if (data.success) {
        setAlertData({
          title: t('client.arrivalConfirmed'),
          message: t('client.arrivalConfirmedMsg', { time: appointment.time }),
        });
        fetchData();
      }
    } catch (error) {
      console.error('Error confirming arrival:', error);
      alert(t('client.dashboard.arrivalFailed'));
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
        <div className="lg:col-span-2">
          <UpcomingAppointment
            appointment={upcomingAppointment}
            onConfirm={handleConfirmArrival}
          />
        </div>

        <div className="card p-5 animate-fade-up flex flex-col justify-center">
          <div className="flex lg:flex-col gap-2 lg:gap-4">
            <StatCard value={stats.appointments} label={t('client.bookings')} icon={IconCalendar} color="gold" />
            <div className="w-px bg-gray-100 lg:w-full lg:h-px" />
            <StatCard value={`${stats.credibility}%`} label={t('client.credibility')} icon={IconShield} color="emerald" />
            <div className="w-px bg-gray-100 lg:w-full lg:h-px" />
            <StatCard value={stats.loyalty} label={t('client.points')} icon={IconAward} color="amber" />
          </div>
        </div>
      </div>

      {waitingEntries.length > 0 && (
        <button
          onClick={() => router.push('/client/waiting-list')}
          className="w-full card p-4 animate-fade-up text-left hover:border-amber-300 hover:shadow-[var(--shadow-card-lg)] transition-all group"
        >
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <IconUsers width={18} height={18} />
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-gray-900">{t('client.waitingList.title')}</p>
              <p className="text-xs text-gray-500 mt-0.5 truncate">
                {t('client.waitingList.dashboardBanner', { position: waitingEntries[0]?.position || '?' })} ·{' '}
                {waitingEntries[0]?.barber_name}
              </p>
            </div>
            <IconArrowRight
              width={16}
              height={16}
              className="text-gray-300 group-hover:text-amber-500 group-hover:translate-x-0.5 transition-all"
            />
          </div>
        </button>
      )}

      <div className="animate-fade-up">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="section-title">{t('client.ourBarbers')}</h2>
            <p className="text-xs text-gray-400 mt-0.5">{t('client.chooseArtist')}</p>
          </div>
        </div>
        {barbers.length > 0 ? (
          <div className="flex gap-3 overflow-x-auto pb-2.5 md:grid md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 md:gap-4 md:overflow-visible md:pb-0">
            {barbers.map((barber) => (
              <BarberCard key={barber.id} barber={barber} onPress={handleBarberPress} />
            ))}
          </div>
        ) : (
          <div className="card p-8 text-center">
            <p className="text-gray-500 font-medium">{t('client.noBarbersYet')}</p>
          </div>
        )}
      </div>

      <BarberProfileModal
        visible={profileVisible}
        barber={selectedBarber}
        onClose={() => {
          setProfileVisible(false);
          setSelectedBarber(null);
        }}
        onBook={handleBookFromProfile}
      />

      <BookingModal
        visible={bookingVisible}
        onClose={() => {
          setBookingVisible(false);
          setSelectedBarber(null);
        }}
        onConfirm={handleBookingConfirm}
        selectedBarber={selectedBarber}
        token={typeof window !== 'undefined' ? localStorage.getItem('token') || undefined : undefined}
      />

      {alertData && (
        <div className="fixed bottom-24 left-4 right-4 max-w-md mx-auto z-50">
          <div className="relative rounded-2xl bg-white border border-emerald-200 shadow-2xl p-5 animate-pop">
            <div className="flex items-start gap-3">
              <span className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-600 flex items-center justify-center flex-shrink-0">
                <IconCheck width={18} height={18} />
              </span>
              <div>
                <p className="font-bold text-gray-900">{alertData.title}</p>
                <p className="text-sm text-gray-600 mt-0.5 whitespace-pre-line">{alertData.message}</p>
              </div>
            </div>
            <button
              onClick={() => setAlertData(null)}
              aria-label={t('common.close')}
              className="absolute top-3 right-3 text-gray-400 hover:text-gray-600 transition-colors"
            >
              <IconX width={16} height={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}