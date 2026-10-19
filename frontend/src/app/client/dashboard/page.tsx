// frontend/src/app/(client)/dashboard/page.tsx
// Client Dashboard — Home screen with barbers, stats, and upcoming appointments

'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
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
} from '@/components/icons';
import { localTodayStr } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatDuration } from '@/lib/duration';
import BookingModal from '@/components/BookingModal';
import ProposalNotice, { isLiveProposal, useProposalClock } from '@/components/RescheduleProposal';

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
const UpcomingAppointment = ({ appointment, onConfirm, onAnswerProposal, answering, proposalNow }: any) => {
  const { t, locale } = useI18n();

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
            <p className="text-xs text-gray-400 mt-1">{formatDuration(t, appointment.duration_minutes || 30)}</p>
          </div>
          <div className="w-px h-12 bg-white/10 hidden sm:block" />
          <div>
            <p className="text-lg font-semibold">{appointment.service_name}</p>
            <p className="text-sm text-gray-400 mt-0.5 flex items-center gap-1.5">
              <IconScissors width={13} height={13} className="text-gold-500" />
              {appointment.barber_name}
            </p>
            <p className="text-sm text-gray-500 mt-0.5">{appointment.date}</p>
            {appointment.service_price != null && (
              <p className="text-base font-semibold text-gold-400 mt-1.5">
                {formatMoney(appointment.service_price, locale)}
              </p>
            )}
          </div>
        </div>

        {/* The barber's offer, if the shop has sent one. The times above stay
            as agreed — nothing moves unless the client accepts — so the notice
            has to carry the whole question, answers and deadline included. */}
        {isLiveProposal(appointment, proposalNow) && (
          <ProposalNotice
            appointment={appointment}
            onAnswer={onAnswerProposal}
            busy={answering === appointment.id}
            tone="dark"
            now={proposalNow}
          />
        )}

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

  // A barber the shop has not filled in yet has no specialties, so the modal
  // names the three the shop actually does — read from the dictionary, since
  // naming them in English is the same defect as an English "min".
  const specialties = Array.isArray(barber.specialties)
    ? barber.specialties
    : barber.specialties?.split(',') || [t('service.haircut'), t('service.beard'), t('service.shave')];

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
              {barber.since || t('client.profile.newBarber')}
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
// MAIN DASHBOARD
// ============================================
export default function ClientDashboardPage() {
  const { t, locale } = useI18n();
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
  // `ok: false` renders the same notice in red — the dashboard's notice used to
  // be success-only, which meant any failure either needed a native alert() or
  // got shown with a green tick.
  const [alertData, setAlertData] = useState<{ title: string; message: string; ok?: boolean } | null>(null);
  const [answeringProposal, setAnsweringProposal] = useState<string | null>(null);
  // One write per action at a time. The `answering` flag is React state: two
  // taps in the same tick both read the stale value and both fire. A ref updates
  // synchronously, so the second tap is refused before the first has answered —
  // the same guard the barber dashboard uses for moves.
  const writeInFlight = useRef<Set<string>>(new Set());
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
        // An unanswered proposal outranks "what's next": it is the only thing on
        // this screen with a deadline, and a client who never opens the
        // appointments page would otherwise never learn the time moved. Once
        // answered (or lapsed) the card returns to the nearest appointment.
        const asking = upcoming.find((a: any) => isLiveProposal(a));
        setUpcomingAppointment(asking || upcoming[0] || null);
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

  // The offered time carries a deadline, so the card has to tick it down — and
  // only while something is actually counting down.
  const proposalNow = useProposalClock(
    Boolean(upcomingAppointment && isLiveProposal(upcomingAppointment))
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
      message: t('client.bookingConfirmedMsg', {
        date,
        time,
        service: service.name,
        // The role label doubles as the placeholder name when the API sends
        // none, so the toast never says an English "Barber" to a French reader.
        barber: barber?.name || t('auth.barber'),
        price: formatMoney(service.price, locale),
      }),
    });
    setBookingVisible(false);
    fetchData();
  };

  const handleConfirmArrival = async (appointment: any) => {
    // This one had no guard at all — every tap was its own PUT /status.
    if (writeInFlight.current.has(`arrival-${appointment.id}`)) return;
    writeInFlight.current.add(`arrival-${appointment.id}`);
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
      } else {
        setAlertData({
          title: t('common.error'),
          message: translateApiError(t, data, 'client.dashboard.arrivalFailed'),
          ok: false,
        });
      }
    } catch (error) {
      console.error('Error confirming arrival:', error);
      setAlertData({ title: t('common.error'), message: t('client.dashboard.arrivalFailed'), ok: false });
    } finally {
      writeInFlight.current.delete(`arrival-${appointment.id}`);
    }
  };

  /**
   * Answering the barber's proposed time. Both outcomes are successes from the
   * client's side ("moved" and "kept" are equally fine), so both report through
   * the same notice; a refusal is the server's honest one — the slot went while
   * the offer was open, or its deadline passed — and the refetch shows reality.
   */
  const handleAnswerProposal = async (appointment: any, accept: boolean) => {
    if (writeInFlight.current.has(`answer-${appointment.id}`)) return;
    writeInFlight.current.add(`answer-${appointment.id}`);
    setAnsweringProposal(appointment.id);
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${API_URL}/api/v1/appointments/${appointment.id}/reschedule/respond`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ accept }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setAlertData({
          title: t(accept ? 'toast.rescheduled' : 'client.proposal.keptTitle'),
          message: t(accept ? 'client.proposal.accepted' : 'client.proposal.declined', {
            time: (data.data && data.data.time) || appointment.time,
          }),
        });
      } else {
        setAlertData({
          title: t('common.error'),
          message: translateApiError(t, data, 'client.proposal.failed'),
          ok: false,
        });
      }
      await fetchData();
    } catch (error) {
      console.error('Error answering the proposal:', error);
      setAlertData({ title: t('common.error'), message: t('client.proposal.failed'), ok: false });
    } finally {
      writeInFlight.current.delete(`answer-${appointment.id}`);
      setAnsweringProposal(null);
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
            onAnswerProposal={handleAnswerProposal}
            answering={answeringProposal}
            proposalNow={proposalNow}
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
        /* Booking failures must read above the open modal, so they ride to the
           page's styled notice (z-60) rather than a native alert() behind it. */
        onNotice={(notice: { title: string; message: string; ok?: boolean } | null) => setAlertData(notice)}
        selectedBarber={selectedBarber}
        token={typeof window !== 'undefined' ? localStorage.getItem('token') || undefined : undefined}
      />

      {alertData && (
        <div className="fixed bottom-24 left-4 right-4 max-w-md mx-auto z-[60]">
          <div className={`relative rounded-2xl bg-white border shadow-2xl p-5 animate-pop ${alertData.ok === false ? 'border-red-200' : 'border-emerald-200'}`}>
            <div className="flex items-start gap-3">
              <span className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${alertData.ok === false ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-600'}`}>
                {alertData.ok === false ? <IconX width={18} height={18} /> : <IconCheck width={18} height={18} />}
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