// frontend/src/app/barber/calendar/page.tsx
// Barber Calendar — Day agenda with appointment status actions and time-off management

'use client';

import { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { translateApiError } from '@/lib/translateError';
import { useRealtime } from '@/lib/useRealtime';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { writeRequest } from '@/lib/writeFeedback';
import { formatMoney } from '@/lib/money';
// counted: the day's summary counts APPOINTMENTS, and Arabic changes the word
// (and the adjective that follows it) with the number — موعد · موعدان · مواعيد.
import { counted, formatDuration } from '@/lib/duration';
import {
  IconCalendar,
  IconChevronLeft,
  IconChevronRight,
  IconCheck,
  IconX,
  IconPlus,
  IconTrash,
  IconPhone,
  IconStar,
  IconClock,
  IconScissors,
  IconAlert,
  IconUsers,
  IconArrowRight,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// Names the action in a failure notice: "couldn't complete" is actionable,
// "something went wrong" is not.
const STATUS_ACTION: Record<string, string> = {
  completed: 'write.act.complete',
  cancelled: 'write.act.cancel',
  no_show: 'write.act.noShow',
};

// The server refuses a completion or a no-show before the appointment's own
// start (src/utils/appointmentTiming.js) with one of two sentences that both
// say "has not started yet". Matched by wording, not by status code: the guard
// shares its responses with other refusals that each deserve their own reason.
const isNotStartedRefusal = (data: any): boolean =>
  typeof data?.error === 'string' && data.error.includes('has not started yet');

// A disabled button does not say anything is happening; this does. Both tones
// cover every button that carries it (white text on colour, or on grey).
const BtnSpinner = ({ dark = false }: { dark?: boolean }) => (
  <span
    className={`w-3 h-3 sm:w-3.5 sm:h-3.5 rounded-full border-2 animate-spin shrink-0 ${
      dark ? 'border-gray-300 border-t-gray-600' : 'border-white/40 border-t-white'
    }`}
  />
);

// ============================================
// UTILITY FUNCTIONS
// ============================================
const toDateStr = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const STATUS_META: Record<string, { cls: string }> = {
  pending: { cls: 'badge-amber' },
  confirmed: { cls: 'badge-blue' },
  completed: { cls: 'badge-green' },
  cancelled: { cls: 'badge-red' },
};

// ============================================
// CUSTOM CALENDAR COMPONENT - CENTERED MODAL
// ============================================
const CustomCalendar = ({ 
  selectedDate, 
  onSelect, 
  onClose,
  minDate,
}: { 
  selectedDate: string; 
  onSelect: (date: string) => void; 
  onClose: () => void;
  minDate?: string;
}) => {
  const { t, dir } = useI18n();
  const isRTL = dir === 'rtl';
  const [viewDate, setViewDate] = useState(new Date(selectedDate + 'T00:00:00'));
  const calendarRef = useRef<HTMLDivElement>(null);

  const getMonthName = (monthIndex: number) => {
    const monthNames = [
      t('months.0'), t('months.1'), t('months.2'), t('months.3'),
      t('months.4'), t('months.5'), t('months.6'), t('months.7'),
      t('months.8'), t('months.9'), t('months.10'), t('months.11')
    ];
    return monthNames[monthIndex] || '';
  };

  const getDayName = (dayIndex: number) => {
    const dayNames = [
      t('days.0'), t('days.1'), t('days.2'), t('days.3'),
      t('days.4'), t('days.5'), t('days.6')
    ];
    return dayNames[dayIndex]?.substring(0, 2) || '';
  };

  // Close on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (calendarRef.current && !calendarRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  // Close on escape key
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  const changeMonth = (delta: number) => {
    const newDate = new Date(viewDate);
    newDate.setMonth(newDate.getMonth() + delta);
    setViewDate(newDate);
  };

  const getDaysInMonth = (date: Date) => {
    const year = date.getFullYear();
    const month = date.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return { firstDay, daysInMonth };
  };

  const { firstDay, daysInMonth } = getDaysInMonth(viewDate);
  const today = new Date();
  const todayStr = toDateStr(today);
  const selectedStr = selectedDate;
  const minDateObj = minDate ? new Date(minDate + 'T00:00:00') : null;

  const isToday = (day: number) => {
    const d = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
    return toDateStr(d) === todayStr;
  };

  const isSelected = (day: number) => {
    const d = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
    return toDateStr(d) === selectedStr;
  };

  const isDisabled = (day: number) => {
    if (!minDateObj) return false;
    const d = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
    return d < minDateObj;
  };

  const handleDayClick = (day: number) => {
    const d = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
    onSelect(toDateStr(d));
    onClose();
  };

  const goToToday = () => {
    const today = new Date();
    setViewDate(today);
    onSelect(toDateStr(today));
    onClose();
  };

  // Build calendar days grid
  const days = [];
  const totalSlots = Math.ceil((firstDay + daysInMonth) / 7) * 7;
  for (let i = 0; i < totalSlots; i++) {
    const dayNumber = i - firstDay + 1;
    if (dayNumber > 0 && dayNumber <= daysInMonth) {
      days.push(dayNumber);
    } else {
      days.push(null);
    }
  }

  return (
    <>
      {/* Backdrop */}
      <div 
        className="fixed inset-0 bg-black/30 backdrop-blur-sm z-[999] animate-fade-in"
        onClick={onClose}
      />
      
      {/* Calendar Modal */}
      <div 
        ref={calendarRef}
        className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 
                   bg-white rounded-2xl shadow-2xl border border-gray-200 
                   p-5 sm:p-6 w-[340px] max-w-[calc(100vw-32px)] 
                   animate-pop z-[1000]"
        role="dialog"
        aria-label={t('nav.calendar')}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <button
            onClick={() => changeMonth(-1)}
            className="w-8 h-8 flex items-center justify-center rounded-xl hover:bg-gray-100 text-gray-500 transition-colors"
            aria-label={t('common.previousMonth')}
          >
            {isRTL ? <IconChevronRight width={18} height={18} /> : <IconChevronLeft width={18} height={18} />}
          </button>
          <h3 className="text-base font-bold text-gray-900">
            {getMonthName(viewDate.getMonth())} {viewDate.getFullYear()}
          </h3>
          <button
            onClick={() => changeMonth(1)}
            className="w-8 h-8 flex items-center justify-center rounded-xl hover:bg-gray-100 text-gray-500 transition-colors"
            aria-label={t('common.nextMonth')}
          >
            {isRTL ? <IconChevronLeft width={18} height={18} /> : <IconChevronRight width={18} height={18} />}
          </button>
        </div>

        {/* Day names */}
        <div className="grid grid-cols-7 gap-1 mb-2">
          {[0, 1, 2, 3, 4, 5, 6].map((day) => (
            <div key={day} className="text-center text-xs font-semibold text-gray-400 py-1">
              {getDayName(day)}
            </div>
          ))}
        </div>

        {/* Days grid */}
        <div className="grid grid-cols-7 gap-1">
          {days.map((day, index) => {
            if (day === null) {
              return <div key={index} className="aspect-square" />;
            }
            
            const isDayToday = isToday(day);
            const isDaySelected = isSelected(day);
            const isDayDisabled = isDisabled(day);
            
            return (
              <button
                key={index}
                onClick={() => !isDayDisabled && handleDayClick(day)}
                disabled={isDayDisabled}
                className={`
                  aspect-square rounded-lg text-sm font-medium transition-all
                  ${isDaySelected 
                    ? 'bg-amber-600 text-white shadow-md shadow-amber-200 hover:scale-105' 
                    : isDayToday 
                      ? 'bg-amber-50 text-amber-700 border border-amber-200 hover:scale-105' 
                      : isDayDisabled
                        ? 'text-gray-300 cursor-not-allowed'
                        : 'text-gray-700 hover:bg-gray-100 hover:scale-105'
                  }
                `}
              >
                {day}
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex gap-2 mt-4 pt-4 border-t border-gray-100">
          <button
            onClick={goToToday}
            className="flex-1 py-2 bg-amber-50 text-amber-700 rounded-xl text-sm font-medium hover:bg-amber-100 transition-colors"
          >
            {t('barber.calendar.today')}
          </button>
          <button
            onClick={onClose}
            className="flex-1 py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition-colors"
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </>
  );
};

// ============================================
// MAIN PAGE COMPONENT
// ============================================
function BarberCalendarContent() {
  // `locale` is for the walk-in service list, which prints a price and a
  // length per service alongside its name — both have to read as the barber's
  // own language, the same way the settings list already does.
  const { t, dir, locale } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const isRTL = dir === 'rtl';

  // State
  const [selectedDate, setSelectedDate] = useState(toDateStr(new Date()));
  const [showCalendar, setShowCalendar] = useState(false);
  const [showTimeOffCalendar, setShowTimeOffCalendar] = useState(false);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  // The appointment the barber asked to mark as a no-show, held while the
  // in-app confirmation below is open. This replaced window.confirm(): the
  // native dialog suspends the renderer's main thread while it waits for an
  // answer, and when the browser suppresses it (automation, embedded webviews,
  // some mobile/PWA shells) the tap sent no request and the page looked dead.
  // Asking first is still the rule — only the mechanism changed.
  const [noShowTarget, setNoShowTarget] = useState<any | null>(null);
  const [timeOffs, setTimeOffs] = useState<any[]>([]);
  const [timeOffDate, setTimeOffDate] = useState(toDateStr(new Date()));
  const [timeOffReason, setTimeOffReason] = useState('');
  const [addingTimeOff, setAddingTimeOff] = useState(false);
  const [toast, setToast] = useState<{ title: string; message: string; ok?: boolean } | null>(null);
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());

  // Walk-in booking state
  const [services, setServices] = useState<any[]>([]);
  const [showWalkIn, setShowWalkIn] = useState(false);
  const [walkInServiceId, setWalkInServiceId] = useState('');
  const [walkInTime, setWalkInTime] = useState('');
  const [walkInName, setWalkInName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [walkInNotes, setWalkInNotes] = useState('');
  const [submittingWalkIn, setSubmittingWalkIn] = useState(false);
  const [walkInSlots, setWalkInSlots] = useState<any[]>([]);
  // The width of the gap the barber tapped, when they arrived from the
  // dashboard. Held in a ref rather than state: the services fetch that needs it
  // resolves after this is set, and a ref cannot be stale by then.
  const walkInGapMinutes = useRef<number | null>(null);
  const [walkInSlotsLoading, setWalkInSlotsLoading] = useState(false);

  // Waiting list state
  const [barberId, setBarberId] = useState<string | null>(null);
  const [waitingList, setWaitingList] = useState<any[]>([]);
  const [walkInActing, setWalkInActing] = useState<string | null>(null);
  const [waitingFetched, setWaitingFetched] = useState(false);

  // Update current time every 30 seconds
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);

  // Prevent body scroll when calendar is open
  useEffect(() => {
    if (showCalendar || showTimeOffCalendar) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [showCalendar, showTimeOffCalendar]);

  // ============================================
  // HELPERS
  // ============================================
  const authHeaders = () => {
    const token = localStorage.getItem('token');
    return { 
      'Authorization': `Bearer ${token}`, 
      'Content-Type': 'application/json' 
    };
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

  const getTranslatedDay = (dateStr: string) => {
    const date = new Date(dateStr + 'T00:00:00');
    const dayNames = [
      t('days.0'), t('days.1'), t('days.2'), t('days.3'),
      t('days.4'), t('days.5'), t('days.6')
    ];
    return dayNames[date.getDay()] || '';
  };

  const getFormattedDate = (dateStr: string) => {
    const date = new Date(dateStr + 'T00:00:00');
    const monthNames = [
      t('months.0'), t('months.1'), t('months.2'), t('months.3'),
      t('months.4'), t('months.5'), t('months.6'), t('months.7'),
      t('months.8'), t('months.9'), t('months.10'), t('months.11')
    ];
    return `${date.getDate()} ${monthNames[date.getMonth()] || ''} ${date.getFullYear()}`;
  };

  const getButtonDateLabel = (dateStr: string) => {
    const date = new Date(dateStr + 'T00:00:00');
    const monthNames = [
      t('months.0'), t('months.1'), t('months.2'), t('months.3'),
      t('months.4'), t('months.5'), t('months.6'), t('months.7'),
      t('months.8'), t('months.9'), t('months.10'), t('months.11')
    ];
    const month = monthNames[date.getMonth()]?.substring(0, 3) || '';
    return `${date.getDate()} ${month}`;
  };

  const getAvatarUrl = (url: string | null) => {
    if (!url) return null;
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return `${API_URL}${url}`;
  };

  const isHold = (appt: any) =>
    (appt.booking_source === 'walkin_hold' || appt.booking_source === 'waiting_offer') &&
    (appt.status === 'pending' || appt.status === 'hold');

  const isAppointmentDue = (appt: any) => {
    if (isHold(appt)) return false;
    const start = new Date(`${appt.date}T${String(appt.time).substring(0, 5)}`);
    return !isNaN(start.getTime()) && start.getTime() <= now + 5 * 60 * 1000;
  };

  const isInCheckInWindow = (appt: any) => {
    if (isHold(appt)) return false;
    if (appt.is_walkin) return false;
    if (appt.status !== 'pending' && appt.status !== 'confirmed') return false;
    const start = new Date(`${appt.date}T${String(appt.time).substring(0, 5)}`);
    if (isNaN(start.getTime())) return false;
    const diffMs = now - start.getTime();
    return diffMs >= -5 * 60 * 1000 && diffMs <= 30 * 60 * 1000;
  };

  // ============================================
  // DATA FETCHING
  // ============================================
  const fetchAppointments = useCallback(async (date: string) => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }
      
      const res = await fetchWithRetry(`${API_URL}/api/v1/appointments/barber?date=${date}`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      
      const data = await res.json();
      if (data.success) {
        const sorted = (data.data || []).sort((a: any, b: any) => 
          a.time < b.time ? -1 : 1
        );
        setAppointments(sorted);
        setFailedImages(new Set());
      }
    } catch (error) {
      console.error('Error fetching appointments:', error);
    } finally {
      setLoading(false);
    }
  }, [router]);

  const fetchTimeOffs = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      
      const res = await fetchWithRetry(`${API_URL}/api/v1/barbers/time-off`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      
      const data = await res.json();
      if (data.success) {
        setTimeOffs(data.data || []);
      }
    } catch (error) {
      console.error('Error fetching time offs:', error);
    }
  }, []);

  const fetchWaitingList = useCallback(async (date: string, id: string | null) => {
    if (!id) return;
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      const res = await fetchWithRetry(`${API_URL}/api/v1/waiting-list/barber/${id}?date=${date}`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) setWaitingList(data.data || []);
    } catch (error) {
      console.error('Error fetching waiting list:', error);
    } finally {
      setWaitingFetched(true);
    }
  }, []);

  // Initial data fetch
  useEffect(() => {
    setLoading(true);
    fetchAppointments(selectedDate);
  }, [selectedDate, fetchAppointments]);

  useEffect(() => {
    fetchTimeOffs();
  }, [fetchTimeOffs]);

  // Resolve the barber's own id once from localStorage, then fetch the waiting list
  useEffect(() => {
    const stored = JSON.parse(localStorage.getItem('user') || '{}');
    if (stored.id) setBarberId(stored.id);
  }, []);

  useEffect(() => {
    if (barberId) {
      setWaitingFetched(false);
      fetchWaitingList(selectedDate, barberId);
    }
  }, [barberId, selectedDate, fetchWaitingList]);

  // Fetch the barber's services for the walk-in form
  useEffect(() => {
    const fetchServices = async () => {
      try {
        const stored = JSON.parse(localStorage.getItem('user') || '{}');
        const token = localStorage.getItem('token');
        if (!stored.id || !token) return;
        const res = await fetchWithRetry(`${API_URL}/api/v1/services/barber/${stored.id}`, {
          headers: { 'Authorization': `Bearer ${token}` },
          cache: 'no-store',
        });
        const data = await res.json();
        if (data.success && Array.isArray(data.data)) {
          setServices(data.data);
          if (data.data.length > 0) {
            // Arrived from a gap on the dashboard? Then the slot is a fixed
            // width, and defaulting to the first service would offer one that
            // does not fit it — a 15-minute hole would come up holding a
            // 60-minute service, with the requested hour greyed out as taken.
            // Prefer the longest service that still fits, so the prefilled time
            // is genuinely bookable.
            const offered = walkInGapMinutes.current;
            const fitting = offered
              ? data.data
                  .filter((s: any) => (s.duration_minutes || 30) <= offered)
                  .sort((a: any, b: any) => (b.duration_minutes || 30) - (a.duration_minutes || 30))[0]
              : null;
            setWalkInServiceId((fitting || data.data[0]).id);
          }
        }
      } catch (error) {
        console.error('Error fetching services:', error);
      }
    };
    fetchServices();
  }, []);

  // Auto-open walk-in modal when navigated from dashboard (?walkin=true), with
  // the tapped gap's hour and width attached (?time=HH:MM&minutes=N).
  useEffect(() => {
    if (searchParams.get('walkin') !== 'true') return;
    const requestedTime = searchParams.get('time');
    const requestedMinutes = Number(searchParams.get('minutes'));
    // Only trust a well-formed time; anything else falls back to the usual
    // next-half-hour default rather than blanking the slot grid.
    if (requestedTime && /^\d{2}:\d{2}$/.test(requestedTime)) setWalkInTime(requestedTime);
    if (Number.isFinite(requestedMinutes) && requestedMinutes > 0) {
      walkInGapMinutes.current = requestedMinutes;
    }
    setShowWalkIn(true);
    // Clean the URL so the modal doesn't re-open on refresh
    router.replace('/barber/calendar');
  }, [searchParams, router]);

  // Auto-refresh: keep appointments / time-offs / waiting list fresh without reloading.
  const reloadCalendar = useCallback(() => {
    fetchAppointments(selectedDate);
    fetchTimeOffs();
    if (barberId) fetchWaitingList(selectedDate, barberId);
  }, [selectedDate, barberId, fetchAppointments, fetchTimeOffs, fetchWaitingList]);

  // ⚡ Real-time: the server pushes an event the moment anything changes
  // (new booking, status change, waiting-list offer, walk-in, time-off, rota).
  useRealtime(
    ['appointment:changed', 'waiting:offer', 'waiting:changed', 'timeoff:changed', 'availability:changed'],
    reloadCalendar,
    { pollMs: 60000 } // 60s silent fallback only if the stream drops
  );

  // The walk-in time is never guessed from the host clock. Rounding "now" to
  // the next half hour could land outside the shop's own hours — 07:00 before
  // a 09:00 opening — a time the server then refused. It is filled from the
  // barber's real availability as soon as the slots arrive (below).
  const openWalkInModal = () => {
    setShowWalkIn(true);
  };

  // Fetch time slots when walk-in modal opens or service/date changes
  useEffect(() => {
    if (!showWalkIn || !walkInServiceId) return;
    const fetchSlots = async () => {
      setWalkInSlotsLoading(true);
      try {
        const stored = JSON.parse(localStorage.getItem('user') || '{}');
        const token = localStorage.getItem('token');
        if (!stored.id || !token) return;
        const svc = services.find((s: any) => s.id === walkInServiceId);
        const duration = svc?.duration_minutes || 30;
        const res = await fetchWithRetry(
          `${API_URL}/api/v1/barbers/${stored.id}/available-slots?date=${selectedDate}&duration=${duration}`,
          { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }
        );
        const data = await res.json();
        if (data.success && data.data?.slots) {
          const slots = data.data.slots;
          setWalkInSlots(slots);
          // Default (and re-validate) the chosen time against the slots the
          // server just confirmed. A still-bookable choice — a slot the barber
          // tapped, or the gap they arrived with — survives; anything else
          // moves to the first bookable slot, which is the opening time before
          // the shift and the next free slot during it. When the day has
          // nothing left the field stays empty rather than inventing a time.
          setWalkInTime((prev) => {
            const bookable = slots.filter((slot: any) => slot.available);
            if (bookable.some((slot: any) => slot.time === prev)) return prev;
            return bookable[0]?.time ?? '';
          });
        }
      } catch (e) { console.error('Failed to fetch slots:', e); }
      finally { setWalkInSlotsLoading(false); }
    };
    fetchSlots();
  }, [showWalkIn, walkInServiceId, selectedDate, services]);

  const bookWalkIn = async () => {
    if (!walkInServiceId || !walkInTime) {
      setToast({ title: t('common.error'), message: t('barber.calendar.walkInMissingFields'), ok: false });
      return;
    }
    setSubmittingWalkIn(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/appointments/walk-in`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          service_id: walkInServiceId,
          date: selectedDate,
          time: walkInTime,
          notes: walkInNotes.trim() || null,
          client_name: walkInName.trim() || null,
          client_phone: walkInPhone.trim() || null,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setShowWalkIn(false);
        setWalkInName('');
        setWalkInPhone('');
        setWalkInNotes('');
        setToast({ title: t('barber.calendar.walkInBookedTitle'), message: t('barber.calendar.walkInBooked', { time: walkInTime }) });
        fetchAppointments(selectedDate);
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'barber.calendar.walkInBookFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error booking walk-in:', error);
      setToast({ title: t('common.error'), message: t('barber.calendar.walkInBookFailed'), ok: false });
    } finally {
      setSubmittingWalkIn(false);
    }
  };

  const respondWalkInBump = async (hold: any, accept: boolean) => {
    const attempt = async () => {
      setWalkInActing(hold.id);
      const { ok } = await writeRequest(
        'write.act.walkInBump',
        () =>
          fetch(
            `${API_URL}/api/v1/waiting-list/walkin/${hold.id}/${accept ? 'accept' : 'decline'}`,
            {
              method: 'PUT',
              headers: authHeaders(),
            }
          ),
        { silentSuccess: true, retry: () => attempt() }
      );
      setWalkInActing(null);
      // Refresh either way: a failed answer can still mean the server moved
      // the hold on, and the barber needs to see the truth.
      fetchAppointments(selectedDate);
      if (barberId) fetchWaitingList(selectedDate, barberId);
      if (!ok) return;

      setToast({
        title: accept ? t('barber.calendar.walkInMoved', { time: String(hold.time).substring(0, 5) }) : t('barber.calendar.bumpDeclined'),
        message: accept ? t('barber.calendar.walkInMoved', { time: String(hold.time).substring(0, 5) }) : t('barber.calendar.bumpDeclined'),
      });
    };

    await attempt();
  };

  // ============================================
  // ACTIONS
  // ============================================
  const shiftDay = (delta: number) => {
    const d = new Date(selectedDate + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    setSelectedDate(toDateStr(d));
  };

  const updateStatus = async (appointment: any, status: string) => {
    // Previously a refusal collapsed into a generic "error" toast (and a
    // network failure into the console). Both now name the action, say it
    // wasn't applied, and offer a retry that re-runs the whole thing.
    const attempt = async () => {
      setActingId(appointment.id);
      const { ok, data } = await writeRequest(
        STATUS_ACTION[status] ?? 'write.act.updateStatus',
        () =>
          fetch(`${API_URL}/api/v1/appointments/${appointment.id}/status`, {
            method: 'PUT',
            headers: authHeaders(),
            body: JSON.stringify({ status }),
          }),
        // The toast below is more specific than a generic "Saved".
        { silentSuccess: true, retry: () => attempt() }
      );
      setActingId(null);
      if (!ok) {
        // Refused before the appointment's start: say which action was too
        // early and at what hour, instead of leaving the barber with a generic
        // failure. The server's guard itself is untouched.
        if (isNotStartedRefusal(data)) {
          const time = String(appointment.time).substring(0, 5);
          setToast({
            title: t('common.error'),
            message:
              status === 'completed'
                ? t('barber.calendar.tooEarlyToComplete', { time })
                : t('barber.calendar.tooEarlyToMark', { time }),
            ok: false,
          });
        }
        return;
      }

      setToast({
        title: t('toast.updated'),
        message: t('barber.calendar.statusChanged', { status: getStatusLabel(status) })
      });
      fetchAppointments(selectedDate);
    };

    await attempt();
  };

  const markNoShow = (appointment: any) => {
    // Open the in-app confirmation; the write only fires once the barber
    // accepts the penalty there.
    setNoShowTarget(appointment);
  };

  const confirmNoShow = async () => {
    const appointment = noShowTarget;
    if (!appointment) return;
    setNoShowTarget(null);

    const clientName = appointment.client_name || 'the client';
    const attempt = async () => {
      setActingId(appointment.id);
      const { ok, data } = await writeRequest(
        'write.act.noShow',
        () =>
          fetch(`${API_URL}/api/v1/appointments/${appointment.id}/no-show`, {
            method: 'PUT',
            headers: authHeaders(),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );
      setActingId(null);
      if (!ok) {
        // The penalty cannot start before the appointment does; the barber is
        // told exactly that, with the hour, rather than reading a vague error.
        if (isNotStartedRefusal(data)) {
          setToast({
            title: t('common.error'),
            message: t('barber.calendar.tooEarlyToMark', {
              time: String(appointment.time).substring(0, 5),
            }),
            ok: false,
          });
        }
        return;
      }

      setToast({
        title: t('toast.noShowRecorded'),
        message: t('barber.calendar.noShowRecorded', { client: clientName })
      });
      fetchAppointments(selectedDate);
    };

    await attempt();
  };

  const addTimeOff = async () => {
    if (!timeOffDate) return;
    
    const attempt = async () => {
      setAddingTimeOff(true);
      const { ok, data } = await writeRequest(
        'write.act.addTimeOff',
        () =>
          fetch(`${API_URL}/api/v1/barbers/time-off`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
              date: timeOffDate,
              reason: timeOffReason.trim() || t('barber.calendar.timeOff')
            }),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );
      setAddingTimeOff(false);
      if (!ok) return;

      setTimeOffs((prev) => [...prev, data.data]);
      setTimeOffReason('');
      setToast({
        title: t('toast.dayOffAdded'),
        message: t('barber.calendar.dayOffAdded', { date: timeOffDate })
      });
    };

    await attempt();
  };

  const removeTimeOff = async (id: string) => {
    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.removeTimeOff',
        () =>
          fetch(`${API_URL}/api/v1/barbers/time-off/${id}`, {
            method: 'DELETE',
            headers: authHeaders(),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );

      // Removing a day off used to fail in total silence: the console was the
      // only witness, and the day still looked deleted from the barber's view.
      if (!ok) return;

      setTimeOffs((prev) => prev.filter((t) => t.id !== id));
      setToast({
        title: t('toast.removed'),
        message: t('barber.calendar.dayOffRemoved')
      });
    };

    await attempt();
  };

  const handleImageError = (appointmentId: string) => {
    setFailedImages((prev) => new Set(prev).add(appointmentId));
  };

  // ============================================
  // COMPUTED VALUES
  // ============================================
  const isToday = selectedDate === toDateStr(new Date());
  const counts = {
    total: appointments.length,
    confirmed: appointments.filter((a) => a.status === 'confirmed').length,
    completed: appointments.filter((a) => a.status === 'completed').length,
  };
  const awaitingCheckIn = appointments.filter(isInCheckInWindow).length;
  const walkInHold = appointments.find((a) => a.booking_source === 'walkin_hold' && a.status === 'pending');
  const walkInHoldOldTime =
    (walkInHold?.notes || '').match(/from (\d{2}:\d{2})/)?.[1] || '';

  const getStatsText = () => {
    // Locale-aware list separator: Arabic uses ، while French/English use a comma.
    const sep = isRTL ? '،' : ', ';
    let text = isToday ? t('barber.calendar.today') : getTranslatedDay(selectedDate);
    text += ` — ${counted(t, 'barber.calendar.appointmentsCount', counts.total)}`;
    
    if (counts.confirmed > 0) {
      text += `${sep}${counted(t, 'barber.calendar.confirmedCount', counts.confirmed)}`;
    }
    if (counts.completed > 0) {
      text += `${sep}${counted(t, 'barber.calendar.completedCount', counts.completed)}`;
    }
    if (awaitingCheckIn > 0) {
      text += ` • ${t('barber.calendar.awaitingCheckIn', { count: awaitingCheckIn })}`;
    }
    return text;
  };

  // ============================================
  // LOADING STATE
  // ============================================
  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-amber-200 border-t-amber-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('barber.loadingCalendar')}</p>
        </div>
      </div>
    );
  }

  // ============================================
  // RENDER
  // ============================================
  return (
    <div className="space-y-3 sm:space-y-6">
      {/* Mobile Tip - Hidden when calendar is open */}
      <div className={`block lg:hidden ${showCalendar || showTimeOffCalendar ? 'opacity-0 pointer-events-none' : ''}`}>
        <div className="card p-3 sm:p-4 bg-gradient-to-br from-amber-50 to-gold-50 border-amber-100 animate-fade-up">
          <div className="flex items-start gap-2 sm:gap-3">
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <IconAlert width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
            </span>
            <div>
              <p className="text-xs sm:text-sm font-semibold text-gray-900">{t('barber.proTip')}</p>
              <p className="text-[9px] sm:text-xs text-gray-500 mt-0.5 leading-relaxed">
                {t('barber.calendar.proTipText')}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Header & Date Navigation */}
      <div className="card p-3 sm:p-5 animate-fade-up">
        <div className="flex flex-col gap-2 sm:gap-3">
          <div>
            <h2 className="section-title !text-base sm:!text-xl flex items-center gap-2">
              <IconCalendar width={16} height={16} className="sm:w-[18px] sm:h-[18px] text-amber-600" />
              {getFormattedDate(selectedDate)}
            </h2>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5 sm:mt-1">
              {getStatsText()}
            </p>
          </div>
          
          <div className={`flex items-center gap-1 sm:gap-2 flex-wrap ${isRTL ? 'flex-row-reverse' : ''}`}>
            <button 
              onClick={() => shiftDay(-1)} 
              className="w-8 h-8 sm:w-auto sm:px-3 sm:py-2 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-xl transition-colors flex items-center justify-center"
              aria-label={t('common.previousDay')}
            >
              {isRTL ? <IconChevronRight width={14} height={14} /> : <IconChevronLeft width={14} height={14} />}
            </button>
            
            <button 
              onClick={() => setSelectedDate(toDateStr(new Date()))} 
              className={`px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-xl text-[10px] sm:text-sm font-medium transition-colors ${
                isToday 
                  ? 'bg-amber-600 text-white shadow-[var(--shadow-gold)]' 
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {t('barber.calendar.today')}
            </button>
            
            <button 
              onClick={() => shiftDay(1)} 
              className="w-8 h-8 sm:w-auto sm:px-3 sm:py-2 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-xl transition-colors flex items-center justify-center"
              aria-label={t('common.nextDay')}
            >
              {isRTL ? <IconChevronLeft width={14} height={14} /> : <IconChevronRight width={14} height={14} />}
            </button>
            
            <button
              onClick={() => setShowCalendar(true)}
              className="px-2 sm:px-4 py-1.5 sm:py-2 bg-white border border-gray-200 hover:border-amber-300 rounded-xl text-[10px] sm:text-sm text-gray-700 transition-colors flex items-center gap-1 sm:gap-2"
            >
              <IconCalendar width={13} height={13} className="sm:w-[16px] sm:h-[16px] text-amber-600" />
              <span className="font-medium">{getButtonDateLabel(selectedDate)}</span>
            </button>

            <button
              onClick={openWalkInModal}
              className="px-2 sm:px-4 py-1.5 sm:py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[10px] sm:text-sm font-medium transition-colors flex items-center gap-1 sm:gap-2 shadow-[var(--shadow-gold)]"
            >
              <IconPlus width={13} height={13} className="sm:w-[16px] sm:h-[16px]" />
              <span className="font-medium">{t('barber.calendar.walkIn')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Calendar Modal */}
      {showCalendar && (
        <CustomCalendar
          selectedDate={selectedDate}
          onSelect={setSelectedDate}
          onClose={() => setShowCalendar(false)}
        />
      )}

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-6">
        {/* Appointments List */}
        <div className="lg:col-span-2 space-y-2 sm:space-y-3">
          {/* Walk-in bump prompt */}
          {walkInHold && (
            <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 text-white p-4 sm:p-5 shadow-lg animate-pop">
              <div className="absolute -top-10 -right-10 w-40 h-40 rounded-full bg-white/15 blur-2xl pointer-events-none" />
              <div className="relative">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <span className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
                      <IconArrowRight width={18} height={18} className="rotate-90 sm:rotate-0" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-bold">{t('barber.calendar.walkInBumpTitle')}</p>
                      <p className="text-xs text-amber-50/90 mt-0.5">
                        {t('barber.calendar.walkInBumpBody', {
                          name: walkInHold.client_name || t('barber.calendar.walkInClient'),
                          oldTime: walkInHoldOldTime || '—',
                          time: String(walkInHold.time).substring(0, 5),
                        })}
                      </p>
                    </div>
                  </div>
                  <div className={`flex items-center gap-2 shrink-0 ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <button
                      onClick={() => respondWalkInBump(walkInHold, true)}
                      disabled={walkInActing === walkInHold.id}
                      className="px-4 py-2 rounded-xl bg-white text-amber-700 text-sm font-bold transition-colors hover:bg-amber-50 disabled:opacity-50 flex items-center gap-1.5"
                    >
                      <IconCheck width={14} height={14} />
                      {t('barber.calendar.moveWalkIn')}
                    </button>
                    <button
                      onClick={() => respondWalkInBump(walkInHold, false)}
                      disabled={walkInActing === walkInHold.id}
                      className="px-4 py-2 rounded-xl bg-black/20 text-white text-sm font-semibold border border-white/25 transition-colors hover:bg-black/30 disabled:opacity-50"
                    >
                      {t('client.waitingList.decline')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {appointments.length === 0 ? (
            <div className="card p-6 sm:p-12 text-center animate-fade-up">
              <span className="empty-icon">
                <IconCalendar width={22} height={22} className="sm:w-[26px] sm:h-[26px]" />
              </span>
              <p className="text-gray-600 font-medium text-sm sm:text-base">{t('barber.noAppointmentsDay')}</p>
              <p className="text-xs sm:text-sm text-gray-400 mt-1">{t('barber.noAppointmentsDaySub')}</p>
            </div>
          ) : (
            appointments.map((appt, idx) => {
              const statusMeta = STATUS_META[appt.status] || STATUS_META.pending;
              const cred = appt.client_credibility ?? 50;
              const avatarUrl = getAvatarUrl(appt.client_avatar_url);
              const hasImageError = failedImages.has(appt.id);
              const showImage = avatarUrl && !hasImageError;
              
              return (
                <div
                  key={appt.id}
                  className={`card card-hover p-3 sm:p-5 animate-fade-up ${
                    appt.status === 'cancelled' ? 'opacity-60' : ''
                  } ${
                    isInCheckInWindow(appt) ? 'ring-2 ring-amber-300 border-amber-200 shadow-amber-100' : ''
                  }`}
                  style={{ animationDelay: `${idx * 40}ms` }}
                >
                  {/* Check-in Prompt */}
                  {isInCheckInWindow(appt) && (
                    <div className="mb-3 sm:mb-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 rounded-xl bg-gradient-to-r from-amber-50 via-amber-100/80 to-amber-50 border border-amber-200 px-3 sm:px-4 py-2.5 sm:py-3 animate-pop">
                      <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0">
                        <span className="w-7 h-7 sm:w-10 sm:h-10 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-md shadow-amber-500/40">
                          <IconClock width={14} height={14} className="sm:w-[18px] sm:h-[18px]" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[11px] sm:text-sm font-bold text-amber-900 truncate">
                            {t('barber.calendar.checkInPrompt', { client: appt.client_name || 'the client' })}
                          </p>
                          <p className="text-[9px] sm:text-xs text-amber-700/80 mt-0.5 truncate">
                            {appt.service_name} {t('barber.calendar.atTime', { time: appt.time })}
                          </p>
                        </div>
                      </div>
                      <div className={`flex items-center gap-1.5 sm:gap-2 shrink-0 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <button
                          onClick={() => updateStatus(appt, 'completed')}
                          disabled={actingId === appt.id}
                          className="btn-success !px-2.5 sm:!px-4 !py-1.5 sm:!py-2 !text-[9px] sm:!text-xs"
                        >
                          <IconCheck width={11} height={11} className="sm:w-[14px] sm:h-[14px]" />
                          {actingId === appt.id && <BtnSpinner />}
                          <span>{t('barber.calendar.yesHere')}</span>
                        </button>
                        <button
                          onClick={() => markNoShow(appt)}
                          disabled={actingId === appt.id}
                          className="btn-danger !px-2.5 sm:!px-4 !py-1.5 sm:!py-2 !text-[9px] sm:!text-xs"
                        >
                          <IconX width={11} height={11} className="sm:w-[14px] sm:h-[14px]" />
                          {actingId === appt.id && <BtnSpinner />}
                          <span>{t('barber.calendar.noShow')}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Appointment Details */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                    <div className="flex items-center gap-3 sm:gap-4 sm:w-24 lg:w-28 shrink-0">
                      <div className="text-center">
                        <p className="text-lg sm:text-2xl font-bold text-amber-700 leading-none">{appt.time}</p>
                        <p className="text-[9px] sm:text-[11px] text-gray-400 mt-0.5 sm:mt-1">
                          {formatDuration(t, appt.duration_minutes || 30)}
                        </p>
                      </div>
                    </div>

                    <div className="w-px h-6 sm:h-10 bg-gray-100 hidden sm:block" />

                    <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0">
                      <div className="relative w-8 h-8 sm:w-11 sm:h-11 flex-shrink-0">
                        {showImage ? (
                          <img
                            src={avatarUrl}
                            alt={appt.client_name || 'Client'}
                            className="w-full h-full rounded-full object-cover ring-2 ring-amber-100"
                            onError={() => handleImageError(appt.id)}
                          />
                        ) : (
                          <div className="w-full h-full rounded-full bg-gradient-to-br from-amber-400 to-amber-600 text-white flex items-center justify-center font-bold text-[10px] sm:text-sm ring-2 ring-amber-100">
                            {appt.client_name?.charAt(0)?.toUpperCase() || 'C'}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-900 text-xs sm:text-sm truncate">
                          {appt.client_name || t('barber.calendar.walkInClient')}
                        </p>
                        <p className="text-[9px] sm:text-sm text-gray-500 flex items-center gap-1 sm:gap-1.5">
                          <IconScissors width={10} height={10} className="sm:w-[13px] sm:h-[13px] text-amber-600" />
                          <span className="truncate">{appt.service_name}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 sm:gap-2">
                      <span className={`badge text-[9px] sm:text-xs ${statusMeta.cls}`}>
                        {isHold(appt) ? t('barber.calendar.waitingReply') : getStatusLabel(appt.status)}
                      </span>
                      <span
                        className="badge text-[9px] sm:text-xs"
                        style={{
                          backgroundColor: cred >= 80 ? '#10B98115' : cred >= 50 ? '#F59E0B15' : '#EF444415',
                          color: cred >= 80 ? '#10B981' : cred >= 50 ? '#F59E0B' : '#EF4444',
                        }}
                      >
                        <IconStar width={9} height={9} className="sm:w-[11px] sm:h-[11px]" />
                        {cred}%
                      </span>
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-1 sm:gap-2 mt-2 sm:mt-4 pt-2 sm:pt-4 border-t border-gray-100">
                    <span className="text-[9px] sm:text-xs text-gray-400 flex items-center gap-1 sm:gap-1.5 mr-auto">
                      <IconPhone width={10} height={10} className="sm:w-[12px] sm:h-[12px]" />
                      <span className="truncate max-w-[80px] sm:max-w-none">
                        {appt.client_phone || t('barber.calendar.noPhone')}
                      </span>
                    </span>

                    {isHold(appt) ? (
                      <span className="badge badge-amber ml-auto" title={t('barber.calendar.holdSlot')}>
                        <IconClock width={10} height={10} className="sm:w-[12px] sm:h-[12px]" />
                        {t('barber.calendar.waitingReply')}
                      </span>
                    ) : (
                    <>
                    {appt.status === 'pending' && (
                      <button
                        onClick={() => updateStatus(appt, 'confirmed')}
                        disabled={actingId === appt.id}
                        className="inline-flex items-center justify-center gap-1 sm:gap-2 px-2.5 sm:px-4 py-1.5 sm:py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[9px] sm:text-xs font-medium transition-colors shadow-[var(--shadow-gold)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                      >
                        <IconCheck width={11} height={11} className="sm:w-[14px] sm:h-[14px]" />
                        {actingId === appt.id && <BtnSpinner />}
                        <span>{t('barber.calendar.confirm')}</span>
                      </button>
                    )}
                    
                    {appt.status === 'confirmed' && (
                      <button
                        onClick={() => updateStatus(appt, 'completed')}
                        disabled={actingId === appt.id}
                        className="btn-success !px-2.5 sm:!px-4 !py-1.5 sm:!py-2 !text-[9px] sm:!text-xs"
                      >
                        <IconCheck width={11} height={11} className="sm:w-[14px] sm:h-[14px]" />
                        {actingId === appt.id && <BtnSpinner />}
                        <span>{t('barber.calendar.complete')}</span>
                      </button>
                    )}
                    
                    {(appt.status === 'pending' || appt.status === 'confirmed') &&
                      !isInCheckInWindow(appt) && isAppointmentDue(appt) && (
                      <button
                        onClick={() => markNoShow(appt)}
                        disabled={actingId === appt.id}
                        className="btn-danger !px-2.5 sm:!px-4 !py-1.5 sm:!py-2 !text-[9px] sm:!text-xs"
                      >
                        <IconX width={11} height={11} className="sm:w-[14px] sm:h-[14px]" />
                        {actingId === appt.id && <BtnSpinner />}
                        <span>{t('barber.calendar.markNoShow')}</span>
                      </button>
                    )}
                    
                    {(appt.status === 'pending' || appt.status === 'confirmed') && (
                      <button
                        onClick={() => updateStatus(appt, 'cancelled')}
                        disabled={actingId === appt.id}
                        className="btn-secondary !px-2.5 sm:!px-4 !py-1.5 sm:!py-2 !text-[9px] sm:!text-xs"
                      >
                        <IconX width={11} height={11} className="sm:w-[14px] sm:h-[14px]" />
                        {actingId === appt.id && <BtnSpinner dark />}
                        <span>{t('common.cancel')}</span>
                      </button>
                    )}
                    </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Time Off Panel */}
        <div className="space-y-3 sm:space-y-4">
          <div className="card p-3 sm:p-5 animate-fade-up">
            <h3 className="section-title flex items-center gap-2 text-sm sm:text-lg">
              <IconClock width={14} height={14} className="sm:w-[17px] sm:h-[17px] text-amber-600" />
              {t('barber.calendar.daysOff')}
            </h3>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5 sm:mt-1">
              {t('barber.blockDates')}
            </p>

            <div className="mt-3 sm:mt-4 space-y-2 sm:space-y-2.5">
              <div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setShowTimeOffCalendar(true)}
                    className="flex-1 px-3 sm:px-4 py-2 sm:py-2.5 bg-white border border-gray-200 hover:border-amber-300 rounded-xl text-xs sm:text-sm text-gray-700 transition-colors flex items-center justify-between"
                  >
                    <span className="text-xs sm:text-sm">{getFormattedDate(timeOffDate)}</span>
                    <IconCalendar width={14} height={14} className="sm:w-[16px] sm:h-[16px] text-amber-600" />
                  </button>
                </div>
                
                {/* Time Off Calendar Modal */}
                {showTimeOffCalendar && (
                  <CustomCalendar
                    selectedDate={timeOffDate}
                    onSelect={(date) => {
                      setTimeOffDate(date);
                      setShowTimeOffCalendar(false);
                    }}
                    onClose={() => setShowTimeOffCalendar(false)}
                    minDate={toDateStr(new Date())}
                  />
                )}
              </div>
              
              <input
                type="text"
                value={timeOffReason}
                onChange={(e) => setTimeOffReason(e.target.value)}
                placeholder={t('barber.calendar.reasonOptional')}
                className="input w-full text-xs sm:text-sm"
              />
              
              <button 
                onClick={addTimeOff} 
                disabled={addingTimeOff || !timeOffDate} 
                className="w-full px-3 sm:px-4 py-2 sm:py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-[var(--shadow-gold)] text-xs sm:text-sm"
              >
                <IconPlus width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
                {addingTimeOff ? t('common.saving') : t('barber.calendar.addDayOff')}
              </button>
            </div>

            <div className="mt-3 sm:mt-5 space-y-1.5 sm:space-y-2">
              {timeOffs.length === 0 ? (
                <p className="text-xs sm:text-sm text-gray-400 bg-gray-50 rounded-xl px-3 sm:px-4 py-2.5 sm:py-3 text-center">
                  {t('barber.calendar.noDaysOff')}
                </p>
              ) : (
                timeOffs.map((toff) => (
                  <div key={toff.id} className="flex items-center justify-between bg-amber-50 border border-amber-100 rounded-xl px-3 sm:px-4 py-2 sm:py-2.5">
                    <div>
                      <p className="text-xs sm:text-sm font-semibold text-amber-800">{toff.date}</p>
                      <p className="text-[9px] sm:text-xs text-amber-600/80 truncate max-w-[100px] sm:max-w-none">
                        {toff.reason || t('barber.calendar.timeOff')}
                      </p>
                    </div>
                    <button
                      onClick={() => removeTimeOff(toff.id)}
                      className="text-red-400 hover:text-red-600 transition-colors p-1"
                      aria-label={t('barber.calendar.removeDayOff', { date: toff.date })}
                    >
                      <IconTrash width={13} height={13} className="sm:w-[14px] sm:h-[14px]" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Waiting List Panel */}
          <div className="card p-3 sm:p-5 animate-fade-up">
            <div className="flex items-center justify-between">
              <h3 className="section-title flex items-center gap-2 text-sm sm:text-lg !mb-0">
                <IconUsers width={14} height={14} className="sm:w-[17px] sm:h-[17px] text-amber-600" />
                {t('barber.calendar.waitingList')}
              </h3>
              {waitingList.length > 0 && (
                <span className="badge badge-amber">{t('barber.calendar.waitingCount', { count: waitingList.length })}</span>
              )}
            </div>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5 sm:mt-1">
              {t('barber.calendar.waitingListSub')}
            </p>

            <div className="mt-3 sm:mt-4 space-y-1.5 sm:space-y-2">
              {waitingList.length === 0 ? (
                <p className="text-xs sm:text-sm text-gray-400 bg-gray-50 rounded-xl px-3 sm:px-4 py-2.5 sm:py-3 text-center">
                  {waitingFetched ? t('barber.calendar.waitingEmpty') : t('common.loading')}
                </p>
              ) : (
                waitingList.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center gap-2.5 bg-gray-50 border border-gray-100 rounded-xl px-3 sm:px-4 py-2 sm:py-2.5"
                  >
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center text-[10px] font-bold shrink-0 ${
                        entry.status === 'offered'
                          ? 'bg-amber-500 text-white'
                          : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      #{entry.position}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs sm:text-sm font-semibold text-gray-900 truncate">{entry.client_name}</p>
                      <p className="text-[9px] sm:text-[11px] text-gray-500 flex items-center gap-1">
                        <IconClock width={9} height={9} className="text-amber-600" />
                        {entry.preferred_time || '—'}
                        {entry.status === 'offered' && (
                          <span className="text-amber-600 font-medium">· {t('barber.calendar.waitingReply')}</span>
                        )}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Desktop Tip - Hidden when calendar is open */}
          <div className={`hidden lg:block ${showCalendar || showTimeOffCalendar ? 'opacity-0 pointer-events-none' : ''}`}>
            <div className="card p-4 sm:p-5 bg-gradient-to-br from-amber-50 to-gold-50 border-amber-100 animate-fade-up">
              <div className="flex items-start gap-3">
                <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <IconAlert width={15} height={15} className="sm:w-[17px] sm:h-[17px]" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-gray-900">{t('barber.proTip')}</p>
                  <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
                    {t('barber.calendar.proTipText')}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Walk-in Booking Modal */}
      {showWalkIn && (
        <>
          <div
            className="fixed inset-0 bg-black/30 backdrop-blur-sm z-[999] animate-fade-in"
            onClick={() => setShowWalkIn(false)}
          />
          <div
            className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white rounded-2xl shadow-2xl border border-gray-200 p-5 sm:p-6 w-[340px] sm:w-[420px] max-w-[calc(100vw-32px)] animate-pop z-[1000] max-h-[calc(100dvh-32px)] overflow-y-auto"
            role="dialog"
            aria-label={t('barber.calendar.walkInBookingAria')}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
                  <IconPlus width={15} height={15} />
                </span>
                {t('barber.calendar.walkInTitle')}
              </h3>
              <button
                onClick={() => setShowWalkIn(false)}
                className="w-8 h-8 flex items-center justify-center rounded-xl hover:bg-gray-100 text-gray-400 transition-colors"
                aria-label={t('common.close')}
              >
                <IconX width={16} height={16} />
              </button>
            </div>

            <p className="text-xs text-gray-500 mb-4">{getFormattedDate(selectedDate)}</p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  {t('barber.calendar.walkInSelectService')}
                </label>
                {services.length === 0 ? (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2.5">
                    {t('barber.calendar.walkInNoServices')}
                  </p>
                ) : (
                  <select
                    value={walkInServiceId}
                    onChange={(e) => setWalkInServiceId(e.target.value)}
                    className="input w-full text-sm"
                  >
                    {services.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} — {formatMoney(s.price, locale)} ({formatDuration(t, s.duration_minutes)})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                  {t('barber.calendar.walkInSelectTime')}
                </label>
                {walkInSlotsLoading ? (
                  <div className="flex items-center gap-2 text-xs text-gray-400 py-3">
                    <div className="w-4 h-4 border-2 border-gray-300 border-t-gold-500 rounded-full animate-spin" />
                    {t('client.checkingAvailability')}
                  </div>
                ) : walkInSlots.length === 0 ? (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2.5">
                    {t('client.noAvailableSlots')}
                  </p>
                ) : (
                  <>
                    {/* Legend */}
                    <div className="flex items-center gap-3 mb-2">
                      <span className="flex items-center gap-1 text-[9px] text-gray-500"><span className="w-2 h-2 rounded-full bg-emerald-400" /> {t('barber.slotAvailable')}</span>
                      <span className="flex items-center gap-1 text-[9px] text-gray-500"><span className="w-2 h-2 rounded-full bg-red-400" /> {t('barber.slotTaken')}</span>
                      <span className="flex items-center gap-1 text-[9px] text-gray-500"><span className="w-2 h-2 rounded-full bg-gray-300" /> {t('barber.slotBreak')}</span>
                    </div>
                    {/* Scrollable slot grid */}
                    <div className="max-h-[140px] overflow-y-auto rounded-xl border border-gray-200 bg-gray-50/50 p-2">
                      <div className="grid grid-cols-4 gap-1.5">
                        {walkInSlots.map((slot: any) => {
                          const isSelected = walkInTime === slot.time;
                          const isDisabled = !slot.available;
                          const isPast = slot.isPast;
                          const isBooked = slot.isBooked;
                          const isBreak = slot.isBreak;
                          return (
                            <button
                              key={slot.time}
                              type="button"
                              disabled={isDisabled}
                              onClick={() => !isDisabled && setWalkInTime(slot.time)}
                              className={
                                'px-1 py-1.5 rounded-lg text-[11px] font-semibold transition-all text-center border '
                                + (isSelected
                                    ? 'bg-gold-500 text-[#fff5e1] border-gold-600 shadow-md shadow-gold-500/30'
                                    : isBooked
                                        ? 'bg-red-50 text-red-400 border-red-100 cursor-not-allowed line-through'
                                        : isBreak
                                            ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                            : isPast
                                                ? 'bg-gray-50 text-gray-300 border-gray-100 cursor-not-allowed'
                                                : 'bg-white text-gray-700 border-gray-200 hover:border-gold-300 hover:bg-gold-50 cursor-pointer'
                                  )
                              }
                            >
                              {slot.time.substring(0, 5)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {walkInTime && (
                      <p className="text-[10px] text-gold-600 font-medium mt-1.5">
                        ✓ {t('barber.calendar.walkInSelected')}: {walkInTime.substring(0, 5)}
                      </p>
                    )}
                  </>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  {t('barber.calendar.walkInClientName')}
                </label>
                <input
                  type="text"
                  value={walkInName}
                  onChange={(e) => setWalkInName(e.target.value)}
                  className="input w-full text-sm"
                  placeholder={t('barber.calendar.walkInClient')}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  {t('barber.calendar.walkInClientPhone')}
                </label>
                <input
                  type="tel"
                  value={walkInPhone}
                  onChange={(e) => setWalkInPhone(e.target.value)}
                  className="input w-full text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  {t('barber.calendar.walkInNotes')}
                </label>
                <input
                  type="text"
                  value={walkInNotes}
                  onChange={(e) => setWalkInNotes(e.target.value)}
                  className="input w-full text-sm"
                />
              </div>
            </div>

            <div className="flex gap-2 mt-5">
              <button
                onClick={() => setShowWalkIn(false)}
                className="flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={bookWalkIn}
                disabled={submittingWalkIn || services.length === 0}
                className="flex-1 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-[var(--shadow-gold)]"
              >
                {submittingWalkIn && <BtnSpinner />}
                {submittingWalkIn ? t('common.saving') : t('barber.calendar.walkInBook')}
              </button>
            </div>
          </div>
        </>
      )}

      {/* No-show Confirmation — the question window.confirm() used to ask,
          now rendered in-app so the page never blocks. */}
      {noShowTarget && (
        <>
          <div
            className="fixed inset-0 bg-black/30 backdrop-blur-sm z-[999] animate-fade-in"
            onClick={() => setNoShowTarget(null)}
          />
          <div
            className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white rounded-2xl shadow-2xl border border-gray-200 p-5 sm:p-6 w-[340px] sm:w-[400px] max-w-[calc(100vw-32px)] animate-pop z-[1000]"
            role="alertdialog"
            aria-modal="true"
            aria-label={t('barber.calendar.noShow')}
          >
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <IconX width={16} height={16} />
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-gray-900">{t('barber.calendar.noShow')}</h3>
                <p className="text-xs text-gray-500 mt-1 leading-relaxed whitespace-pre-line">
                  {t('barber.calendar.noShowConfirm', {
                    client: noShowTarget.client_name || 'the client',
                    service: noShowTarget.service_name,
                  })}
                </p>
              </div>
            </div>
            <div className="flex gap-2 mt-5">
              <button
                onClick={() => setNoShowTarget(null)}
                className="flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={confirmNoShow}
                className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2"
              >
                <IconCheck width={14} height={14} />
                {t('common.confirm')}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-6 left-4 right-4 sm:left-1/2 sm:-translate-x-1/2 z-50 animate-pop max-w-md mx-auto">
          <div
            className={`flex items-center gap-2 sm:gap-3 rounded-2xl px-3 sm:px-5 py-2.5 sm:py-3 shadow-2xl border ${
              toast.ok === false ? 'bg-white border-red-200' : 'bg-white border-emerald-200'
            }`}
          >
            <span
              className={`w-6 h-6 sm:w-8 sm:h-8 rounded-xl flex items-center justify-center shrink-0 ${
                toast.ok === false ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-600'
              }`}
            >
              {toast.ok === false ? <IconX width={13} height={13} /> : <IconCheck width={13} height={13} />}
            </span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-gray-900 text-xs sm:text-sm">{toast.title}</p>
              <p className="text-[9px] sm:text-xs text-gray-500 truncate">{toast.message}</p>
            </div>
            <button 
              onClick={() => setToast(null)} 
              className="text-gray-300 hover:text-gray-500 ml-1"
              aria-label={t('common.close')}
            >
              <IconX width={13} height={13} className="sm:w-[14px] sm:h-[14px]" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function BarberCalendarPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="w-8 h-8 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    }>
      <BarberCalendarContent />
    </Suspense>
  );
}