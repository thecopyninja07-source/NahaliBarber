// frontend/src/app/(client)/appointments/page.tsx
// Client Appointments — View, cancel, reschedule, and review your appointments

'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
import { formatDisplayDate, localTodayStr } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
// counted: a star rating counts STARS — نجمة واحدة · نجمتان · 3 نجوم — and the
// aria-label of every star is read out in the reader's own language.
import { counted, formatDuration } from '@/lib/duration';
import ProposalNotice, { isLiveProposal, useProposalClock } from '@/components/RescheduleProposal';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import BookingModal from '@/components/BookingModal';
import DayPicker, { buildDayWindow } from '@/components/DayPicker';
import SlotPicker from '@/components/SlotPicker';
import ConfirmDialog from '@/components/ConfirmDialog';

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
        <button key={n} onClick={() => onChange(n)} className="transition-transform hover:scale-110" aria-label={counted(t, 'client.reviewStars', n)}>
          <IconStar width={26} height={26} className={n <= value ? 'text-amber-400' : 'text-gray-200'} />
        </button>
      ))}
    </div>
  );
};

// ============================================
// BARBER PICKER ROW
// ============================================
// The first step of booking, which the dashboard gets for free from its barber
// cards. Booking from this page needs the same "who cuts?" decision.
const BarberPickerRow = ({ barber, onSelect }: { barber: any; onSelect: (b: any) => void }) => {
  const { t } = useI18n();
  const [imageError, setImageError] = useState(false);
  const avatarUrl = barber?.avatar_url ? getAvatarUrl(barber.avatar_url) : null;
  const specialties = Array.isArray(barber?.specialties)
    ? barber.specialties
    : barber?.specialties?.split(',') || [];

  return (
    <button
      type="button"
      onClick={() => onSelect(barber)}
      className="w-full flex items-center gap-3 p-3 rounded-2xl border border-gray-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/50 transition-colors text-left"
    >
      <div className="w-11 h-11 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d] flex items-center justify-center font-bold overflow-hidden flex-shrink-0">
        {avatarUrl && !imageError ? (
          <img
            src={avatarUrl}
            alt={barber.name || t('auth.barber')}
            className="w-full h-full object-cover"
            style={{ objectFit: 'cover', width: '100%', height: '100%', display: 'block' }}
            onError={() => setImageError(true)}
          />
        ) : (
          <span>{barber?.name?.charAt(0)?.toUpperCase() || 'B'}</span>
        )}
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-gray-900 text-sm truncate">{barber.name}</p>
        <p className="text-xs text-gray-500 flex items-center gap-1.5 mt-0.5">
          <IconStar className="text-amber-400" width={11} height={11} />
          <span>{barber.rating || 0}</span>
          {specialties.length > 0 && (
            <>
              <span className="w-1 h-1 rounded-full bg-gray-300 shrink-0" />
              <span className="truncate">{specialties.join(', ')}</span>
            </>
          )}
        </p>
      </div>
      <IconArrowRight width={15} height={15} className="text-gray-300 shrink-0" />
    </button>
  );
};

export default function ClientAppointmentsPage() {
  const { t, locale, dateLocale } = useI18n();
  const router = useRouter();
  const [appointments, setAppointments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [actingId, setActingId] = useState<string | null>(null);
  // Which appointment (and which action on it) is mid-request. The card's
  // buttons show a spinner for exactly that action, so a slow server reads as
  // "working", not as a dead button.
  const [actingAction, setActingAction] = useState<'cancel' | null>(null);
  // The in-app replacement for window.confirm() on cancellation.
  const [cancelTarget, setCancelTarget] = useState<any>(null);
  // One request per action at a time. The `acting` flags below are React state:
  // two taps in the same tick both read the stale `null` and both fire. A ref
  // updates synchronously, so the second tap is refused before the first has
  // even answered — the same guard the barber dashboard uses for moves.
  const writeInFlight = useRef<Set<string>>(new Set());
  const [toast, setToast] = useState<{ title: string; message: string; ok?: boolean } | null>(null);
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false);
  const [imageError, setImageError] = useState<Record<string, boolean>>({});

  // Reschedule modal
  const [rescheduleTarget, setRescheduleTarget] = useState<any>(null);
  const [newDate, setNewDate] = useState('');
  const [newTime, setNewTime] = useState('');
  const [rescheduling, setRescheduling] = useState(false);
  // The reschedule modal's slot pills, fetched from the same endpoint the
  // booking flow uses — so what the client sees is exactly what the server
  // will accept, proposal-held slots included.
  const [slotState, setSlotState] = useState<{ loading: boolean; slots: any[]; error: boolean }>({
    loading: false,
    slots: [],
    error: false,
  });
  // The barber's rota, so the day pills can grey out the days the shop is shut
  // instead of offering them and answering with an empty list.
  const [barberAvailability, setBarberAvailability] = useState<any[]>([]);
  // Increasing token: only the newest slot request may write its answer, so a
  // slow reply for Monday cannot land under the user already looking at
  // Tuesday's pills.
  const slotRequestSeq = useRef(0);

  // A proposed new time is a question, not a change: the appointment keeps its
  // slot until the client answers. The notice and its deadline live in
  // RescheduleProposal, shared with the dashboard, so the two screens can never
  // disagree about what was offered or when it lapses.
  const hasProposal = appointments.some((appt: any) => isLiveProposal(appt));
  const proposalNow = useProposalClock(hasProposal);

  // Review modal
  const [reviewTarget, setReviewTarget] = useState<any>(null);
  const [barberRating, setBarberRating] = useState(5);
  const [serviceRating, setServiceRating] = useState(5);
  const [comment, setComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  // Booking — the shared modal the dashboard also mounts. This page only has to
  // supply the one thing the dashboard gets from its barber cards: who cuts.
  const [barbers, setBarbers] = useState<any[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerError, setPickerError] = useState(false);
  const [bookBarber, setBookBarber] = useState<any>(null);
  const [bookingVisible, setBookingVisible] = useState(false);

  const authHeaders = () => {
    const token = localStorage.getItem('token');
    return { 'Authorization': `Bearer ${token}` };
  };

  const answerProposal = async (appt: any, accept: boolean) => {
    setActingId(appt.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/appointments/${appt.id}/reschedule/respond`, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept }),
      });
      const data = await res.json();

      if (res.ok && data.success) {
        setToast({
          title: t(accept ? 'toast.rescheduled' : 'client.proposal.keptTitle'),
          message: t(accept ? 'client.proposal.accepted' : 'client.proposal.declined', {
            time: (data.data && data.data.time) || appt.time,
          }),
        });
      } else {
        // The refusal is usually the honest one — the slot went while the
        // proposal was open, or the deadline passed. The refetch shows reality.
        setToast({
          title: t('common.error'),
          message: translateApiError(t, data, 'client.proposal.failed'),
          ok: false,
        });
      }
      await fetchAppointments();
    } catch (error) {
      console.error('Error answering the proposal:', error);
      setToast({ title: t('common.error'), message: t('client.proposal.failed'), ok: false });
    } finally {
      setActingId(null);
    }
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

  // The tap opens the confirmation; the write only runs once the client
  // accepts there.
  const cancelAppointment = (appt: any) => {
    setCancelTarget(appt);
  };

  const doCancelAppointment = async () => {
    const appt = cancelTarget;
    if (!appt) return;
    setCancelTarget(null);
    if (writeInFlight.current.has(`cancel-${appt.id}`)) return;
    writeInFlight.current.add(`cancel-${appt.id}`);
    setActingId(appt.id);
    setActingAction('cancel');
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
      writeInFlight.current.delete(`cancel-${appt.id}`);
      setActingId(null);
      setActingAction(null);
    }
  };

  // The barber's working days, for the day pills. A failed lookup leaves the
  // days enabled rather than blocking the move — the server still decides.
  const fetchBarberAvailability = useCallback(async (barberId: string) => {
    if (!barberId) return;
    try {
      const res = await fetchWithRetry(`${API_URL}/api/v1/barbers/${barberId}/availability`, { cache: 'no-store' });
      const data = await res.json();
      if (data.success) setBarberAvailability(data.data || []);
    } catch (error) {
      console.error('Error fetching barber availability:', error);
    }
  }, []);

  const isDayWorking = useCallback((dateStr: string) => {
    if (!barberAvailability.length) return true;
    const dayOfWeek = new Date(dateStr + 'T00:00:00').getDay();
    const dayData = barberAvailability.find((d: any) => d.day_of_week === dayOfWeek);
    return dayData?.is_working ?? true;
  }, [barberAvailability]);

  // The same pill row the booking flow draws, widened to a month: a reschedule
  // can move further out than the next week, and the row scrolls.
  const rescheduleDays = useMemo(
    () => buildDayWindow({ locale, count: 30, isWorking: isDayWorking }),
    [locale, isDayWorking]
  );

  const openReschedule = (appt: any) => {
    setRescheduleTarget(appt);
    // A day is always selected — today — so the modal opens on a real slate of
    // times instead of an empty one the client has to fill in first.
    setNewDate(localTodayStr());
    setNewTime('');
    setSlotState({ loading: false, slots: [], error: false });
    setBarberAvailability([]);
    fetchBarberAvailability(appt.barber_id);
    setToast(null);
  };

  // Free times for the modal's chosen day. This is the barber's availability
  // endpoint — the same truth the booking flow and the server's own booking
  // check use — so a slot shown here is a slot the PUT will accept, including
  // the ones live reschedule proposals hold (that endpoint marks them taken).
  const fetchSlots = useCallback(async (barberId: string, date: string, duration: number) => {
    const seq = ++slotRequestSeq.current;
    setSlotState({ loading: true, slots: [], error: false });
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      const res = await fetchWithRetry(
        `${API_URL}/api/v1/barbers/${barberId}/available-slots?date=${date}&duration=${duration}`,
        { headers: { 'Authorization': `Bearer ${token}` }, cache: 'no-store' },
        { retries: 1 }
      );
      const data = await res.json();
      if (slotRequestSeq.current !== seq) return; // superseded by a newer date
      setSlotState({ loading: false, slots: data.success ? data.data.slots : [], error: !data.success });
    } catch {
      if (slotRequestSeq.current !== seq) return;
      setSlotState({ loading: false, slots: [], error: true });
    }
  }, []);

  // Any date change refetches that day's slots.
  useEffect(() => {
    if (!rescheduleTarget || !newDate) return;
    fetchSlots(rescheduleTarget.barber_id, newDate, Number(rescheduleTarget.duration_minutes) || 30);
  }, [rescheduleTarget, newDate, fetchSlots]);

  // A picked time must survive the refetch: if the day changed under it and
  // the slot is no longer on offer, the stale selection would send a time the
  // server refuses — the exact thing these pills exist to prevent.
  useEffect(() => {
    if (slotState.loading || !newTime) return;
    const stillFree = slotState.slots.some((s: any) => s.time === newTime && s.available);
    if (slotState.slots.length && !stillFree) setNewTime('');
  }, [slotState, newTime]);

  const submitReschedule = async () => {
    if (!newDate || !newTime) {
      setToast({ title: t('common.error'), message: t('client.appointments.pickDateTime'), ok: false });
      return;
    }
    if (writeInFlight.current.has(`reschedule-${rescheduleTarget.id}`)) return;
    writeInFlight.current.add(`reschedule-${rescheduleTarget.id}`);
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
      writeInFlight.current.delete(`reschedule-${rescheduleTarget.id}`);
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
    if (writeInFlight.current.has(`review-${reviewTarget.id}`)) return;
    writeInFlight.current.add(`review-${reviewTarget.id}`);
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
      writeInFlight.current.delete(`review-${reviewTarget.id}`);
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

  const handleImageError = (appointmentId: string) => {
    setImageError(prev => ({ ...prev, [appointmentId]: true }));
  };

  // Who can cut today — the public list the dashboard's barber row uses, so the
  // two screens can never disagree about who is available.
  const fetchBarbers = useCallback(async () => {
    setPickerLoading(true);
    setPickerError(false);
    try {
      const res = await fetchWithRetry(`${API_URL}/api/v1/barbers`, { cache: 'no-store' });
      const data = await res.json();
      if (data.success) {
        setBarbers(data.data || []);
      } else {
        setPickerError(true);
      }
    } catch (error) {
      console.error('Error fetching barbers:', error);
      setPickerError(true);
    } finally {
      setPickerLoading(false);
    }
  }, []);

  const openBooking = () => {
    setToast(null);
    setPickerOpen(true);
    fetchBarbers();
  };

  const selectBarber = (barber: any) => {
    setPickerOpen(false);
    setBookBarber(barber);
    setBookingVisible(true);
  };

  const handleBookingConfirm = (service: any, date: string, time: string, notes: string, barber: any) => {
    setToast({
      title: t('client.bookingConfirmed'),
      // `price` is one of the message template's placeholders, and leaving it
      // out printed a literal "{price}" in the toast. The dashboard has always
      // passed it — this keeps the two booking paths saying the same thing.
      message: t('client.bookingConfirmedMsg', {
        date,
        time,
        service: service.name,
        barber: barber?.name || t('auth.barber'),
        price: formatMoney(service.price, locale),
      }),
    });
    setBookingVisible(false);
    setBookBarber(null);
    // The new appointment belongs at the top of this list right away — the
    // realtime event would get there, but a client who just booked shouldn't
    // have to wait a round trip to see it.
    fetchAppointments();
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
                ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-[#14110d] shadow-[var(--shadow-gold)]'
                : 'bg-white border border-gray-200 text-gray-600 hover:border-gold-300 hover:text-gold-700'
            }`}
          >
            {getFilterLabel(f)}
          </button>
        ))}
        <button onClick={openBooking} className="ml-auto btn-primary !px-4 !py-2">
          <IconCalendar width={14} height={14} />
          {t('client.book')}
        </button>
        <button
          onClick={() => { setLoading(true); fetchAppointments(); }}
          className="btn-secondary !px-3.5 !py-2"
        >
          <IconRefresh width={14} height={14} />
          <span className="hidden sm:inline">{t('common.refresh')}</span>
        </button>
      </div>

      {/* Book + refresh for mobile */}
      <div className="sm:hidden flex gap-2">
        <button onClick={openBooking} className="flex-1 btn-primary !px-3.5 !py-2 text-xs">
          <IconCalendar width={14} height={14} />
          {t('client.book')}
        </button>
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
            <button onClick={openBooking} className="btn-primary mt-5">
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
            const displayDate = formatDisplayDate(t, dateLocale, appt.date);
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
                    <div className="w-9 h-9 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d] flex items-center justify-center flex-shrink-0">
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
                  <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d] flex items-center justify-center font-bold overflow-hidden flex-shrink-0">
                    {showImage ? (
                      <img 
                        src={avatarUrl} 
                        alt={appt.barber_name || t('auth.barber')} 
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
                      <span className="truncate">{appt.barber_name || t('auth.barber')}</span>
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-0.5 shrink-0">
                    {appt.service_price != null && (
                      <span className="text-xs sm:text-sm font-bold text-gray-900 whitespace-nowrap">
                        {formatMoney(appt.service_price, locale)}
                      </span>
                    )}
                    <div className="flex items-center gap-1 text-[10px] sm:text-xs text-gray-400">
                      <IconClock width={10} height={10} className="sm:w-[12px] sm:h-[12px]" />
                      <span>{formatDuration(t, appt.duration_minutes || 30)}</span>
                    </div>
                  </div>
                </div>

                {/* The barber's proposal, if there is one. The header above
                    still shows the agreed time: nothing has moved yet. */}
                {isUpcoming && isLiveProposal(appt, proposalNow) && (
                  <ProposalNotice
                    appointment={appt}
                    onAnswer={answerProposal}
                    busy={actingId === appt.id}
                    now={proposalNow}
                  />
                )}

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
                          {actingAction === 'cancel' && actingId === appt.id ? (
                            <span className="w-3 h-3 sm:w-3.5 sm:h-3.5 border-2 border-white/60 border-t-white rounded-full animate-spin" />
                          ) : (
                            <IconX width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
                          )}
                          {actingAction === 'cancel' && actingId === appt.id ? t('common.saving') : t('common.cancel')}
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
                {/* The booking flow's day pills. A closed day can no longer be
                    picked and then refused by an empty slot list. */}
                <DayPicker
                  days={rescheduleDays}
                  value={newDate}
                  onChange={(date) => {
                    setNewDate(date);
                    setNewTime('');
                  }}
                />
              </div>
              <div>
                <label className="label">{t('appointment.chooseTime')} *</label>
                {/* The booking flow's slot grid with `showTaken` on: the times
                    that are already booked (or held by a live reschedule
                    proposal, inside a break, or in the past) stay visible and
                    struck through, so the client can read the shape of the day
                    instead of wondering why 14:30 is missing. */}
                {slotState.error ? (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-xl px-3 py-2.5">{t('client.rescheduleSlotsError')}</p>
                ) : (
                  <SlotPicker
                    slots={slotState.slots}
                    value={newTime}
                    onSelect={setNewTime}
                    loading={slotState.loading}
                    showTaken
                    scrollable
                    empty={
                      <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2.5">{t('client.noAvailableSlots')}</p>
                    }
                  />
                )}
              </div>
              <p className="text-xs text-gray-400 bg-amber-50 border border-amber-100 rounded-xl px-4 py-3">
                {t('client.appointments.rescheduleTip')}
              </p>
            </div>

            {/* .modal-actions keeps the confirm reachable above the slot pills */}
            <div className="modal-actions flex gap-3">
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

            <div className="modal-actions flex gap-3">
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

      {/* ============ Barber picker (first step of booking) ============ */}
      {pickerOpen && (
        <div className="modal-overlay">
          <div className="modal-panel !max-w-md">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h3 className="section-title !text-xl">{t('client.chooseArtist')}</h3>
                <p className="text-xs text-gray-400 mt-0.5">{t('client.chooseServiceAndTime')}</p>
              </div>
              <button
                onClick={() => setPickerOpen(false)}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
                aria-label={t('common.close')}
              >
                <IconX width={16} height={16} />
              </button>
            </div>

            <div className="space-y-2 max-h-[50vh] overflow-y-auto">
              {pickerLoading ? (
                <div className="flex items-center justify-center gap-2 text-xs text-gray-400 py-6">
                  <div className="w-4 h-4 border-2 border-gray-300 border-t-emerald-500 rounded-full animate-spin" />
                  {t('common.loading')}
                </div>
              ) : pickerError ? (
                <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-xl px-3 py-2.5">{t('common.error')}</p>
              ) : barbers.length === 0 ? (
                <p className="text-sm text-gray-500 bg-gray-50 rounded-xl px-4 py-6 text-center">{t('client.noBarbersYet')}</p>
              ) : (
                barbers.map((b: any) => (
                  <BarberPickerRow key={b.id} barber={b} onSelect={selectBarber} />
                ))
              )}
            </div>

            <div className="modal-actions flex gap-3">
              <button onClick={() => setPickerOpen(false)} className="btn-secondary flex-1">
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* The shared booking modal — services, day pills, slots, waiting list */}
      <BookingModal
        visible={bookingVisible}
        onClose={() => {
          setBookingVisible(false);
          setBookBarber(null);
        }}
        onConfirm={handleBookingConfirm}
        onNotice={(notice) => setToast(notice)}
        selectedBarber={bookBarber}
        token={typeof window !== 'undefined' ? localStorage.getItem('token') || undefined : undefined}
      />

      {/* Toast — z-[60] so a booking failure still reads above the open modal */}
      {toast && (
        <div className="fixed bottom-6 left-4 right-4 sm:left-1/2 sm:-translate-x-1/2 z-[60] animate-pop max-w-md mx-auto">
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
              <p className="text-xs text-gray-500 whitespace-pre-line">{toast.message}</p>
            </div>
            <button onClick={() => setToast(null)} aria-label={t('common.close')} className="text-gray-300 hover:text-gray-500 ml-1">
              <IconX width={14} height={14} />
            </button>
          </div>
        </div>
      )}

      {/* Cancellation confirmation — the question window.confirm() used to ask. */}
      <ConfirmDialog
        open={!!cancelTarget}
        danger
        title={t('common.cancel')}
        message={
          cancelTarget
            ? t('client.appointments.cancelConfirm', {
                service: cancelTarget.service_name,
                date: cancelTarget.date,
                time: cancelTarget.time,
              })
            : ''
        }
        onCancel={() => setCancelTarget(null)}
        onConfirm={doCancelAppointment}
      />
    </div>
  );
}