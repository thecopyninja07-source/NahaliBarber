// frontend/src/app/client/waiting-list/page.tsx
// Client Waiting List — join the line, see your position, and accept/decline
// offers when a slot frees up (with a live countdown).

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
  IconUsers,
  IconArrowRight,
  IconSparkles,
  IconBell,
} from '@/components/icons';
import { localTodayStr } from '@/lib/dates';
// counted: seconds and minutes are counted nouns in Arabic — ثانية/ثانيتان/
// ثوانٍ, دقيقة/دقيقتان/دقائق — so the countdowns and the offer's window go
// through the ladder instead of a fixed "{s} ثانية".
import { counted, formatDuration } from '@/lib/duration';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import ConfirmDialog from '@/components/ConfirmDialog';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// How long a waiting-list offer stays open. The server owns the real value
// (OFFER_WINDOW_MIN in src/services/waitingListService.js, default 5, and it
// puts the same number in the push notification), and the status endpoint does
// not send it back — so this page has to state it, and the two have to agree.
// It is minutes, which Arabic inflects (دقيقة · دقيقتان · دقائق), so the number
// goes through counted() instead of sitting inside the sentence.
const OFFER_WINDOW_MINUTES = 5;

export default function ClientWaitingListPage() {
  const { t, dateLocale } = useI18n();
  const router = useRouter();

  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  // Join form
  const [barbers, setBarbers] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [barberId, setBarberId] = useState('');
  const [date, setDate] = useState(() => localTodayStr());
  const [time, setTime] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [joining, setJoining] = useState(false);

  const [actingId, setActingId] = useState<string | null>(null);
  // The entry awaiting confirmation before leaving the waiting list.
  const [leaveTarget, setLeaveTarget] = useState<any | null>(null);
  const [toast, setToast] = useState<{ title: string; message: string; ok?: boolean } | null>(null);

  const authHeaders = () => {
    const token = localStorage.getItem('token');
    return { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
  };

  // ============================================
  // DATA
  // ============================================
  const fetchStatus = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }
      const res = await fetchWithRetry(`${API_URL}/api/v1/waiting-list/status`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) setEntries(data.data || []);
    } catch (error) {
      console.error('Error fetching waiting list status:', error);
    } finally {
      setLoading(false);
    }
  }, [router]);

  const fetchBarbers = useCallback(async () => {
    try {
      const res = await fetchWithRetry(`${API_URL}/api/v1/barbers`);
      const data = await res.json();
      if (data.success) setBarbers(data.data || []);
    } catch (error) {
      console.error('Error fetching barbers:', error);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
    fetchBarbers();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(tick);
    };
  }, [fetchStatus, fetchBarbers]);

  // Real-time: offers/joins/leaves push instantly — no 15s polling.
  useRealtime(
    ['waiting:changed', 'waiting:offer', 'appointment:changed'],
    () => fetchStatus(),
    { pollMs: 60000 } // fallback only if the SSE stream drops
  );

  // Fetch the barber's services when one is picked
  useEffect(() => {
    let cancelled = false;
    if (!barberId) {
      setServices([]);
      setServiceId('');
      return;
    }
    const fetchServices = async () => {
      try {
        const token = localStorage.getItem('token');
        const res = await fetchWithRetry(`${API_URL}/api/v1/services/barber/${barberId}`, {
          headers: token ? { 'Authorization': `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!cancelled && data.success) setServices(data.data || []);
      } catch (error) {
        console.error('Error fetching services:', error);
      }
    };
    fetchServices();
    return () => {
      cancelled = true;
    };
  }, [barberId]);

  // ============================================
  // ACTIONS
  // ============================================
  const joinList = async () => {
    if (!barberId || !date) {
      setToast({ title: t('common.error'), message: t('client.waitingList.joinSub'), ok: false });
      return;
    }
    setJoining(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/waiting-list/join`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          barber_id: barberId,
          preferred_date: date,
          preferred_time: time || null,
          service_id: serviceId || null,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setToast({
          title: t('client.waitingList.joinedTitle'),
          message: t('client.waitingList.position', { position: data.data.position || '?' }),
        });
        setTime('');
        setServiceId('');
        fetchStatus();
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.waitingList.joinError'), ok: false });
      }
    } catch (error) {
      console.error('Error joining:', error);
      setToast({ title: t('common.error'), message: t('client.waitingList.joinError'), ok: false });
    } finally {
      setJoining(false);
    }
  };

  const acceptOffer = async (entry: any) => {
    setActingId(entry.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/waiting-list/offer/${entry.id}/accept`, {
        method: 'PUT',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (data.success) {
        setToast({ title: t('client.waitingList.joinedTitle'), message: t('client.waitingList.offerAccepted') });
        fetchStatus();
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.waitingList.offerDeclined'), ok: false });
        fetchStatus();
      }
    } catch (error) {
      console.error('Error accepting:', error);
      setToast({ title: t('common.error'), message: t('client.waitingList.offerDeclined'), ok: false });
    } finally {
      setActingId(null);
    }
  };

  const declineOffer = async (entry: any) => {
    setActingId(entry.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/waiting-list/offer/${entry.id}/decline`, {
        method: 'PUT',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (data.success) {
        setToast({ title: t('client.waitingList.offerDeclined'), message: t('client.waitingList.offerDeclined') });
        fetchStatus();
      }
    } catch (error) {
      console.error('Error declining:', error);
    } finally {
      setActingId(null);
    }
  };

  // The in-app replacement for window.confirm() on leaving the list.
  const leaveList = (entry: any) => setLeaveTarget(entry);

  const doLeaveList = async () => {
    const entry = leaveTarget;
    if (!entry) return;
    setActingId(entry.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/waiting-list/leave`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ waiting_list_id: entry.id }),
      });
      const data = await res.json();
      if (data.success) {
        setToast({ title: t('client.waitingList.leave'), message: t('client.waitingList.leftMsg') });
        fetchStatus();
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.waitingList.leaveError'), ok: false });
      }
    } catch (error) {
      console.error('Error leaving:', error);
      setToast({ title: t('common.error'), message: t('client.waitingList.leaveError'), ok: false });
    } finally {
      setActingId(null);
      setLeaveTarget(null);
    }
  };

  // ============================================
  // RENDER HELPERS
  // ============================================
  const offered = entries.find((e) => e.status === 'offered' && e.offer_time);

  const secondsLeft = (entry: any) => {
    if (!entry.offer_expires_at) return null;
    const ms = new Date(entry.offer_expires_at).getTime() - now;
    return Math.max(0, Math.ceil(ms / 1000));
  };

  const fmtDate = (d: string) => {
    if (!d) return '';
    const date = new Date(d + 'T00:00:00');
    return date.toLocaleDateString(dateLocale, { month: 'short', day: 'numeric' });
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
    <div className="max-w-3xl mx-auto space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="animate-fade-up">
        <h2 className="section-title flex items-center gap-2">
          <IconUsers width={18} height={18} className="text-gold-600" />
          {t('client.waitingList.title')}
        </h2>
        <p className="text-xs text-gray-400 mt-0.5">{t('client.waitingList.subtitle')}</p>
      </div>

      {/* ===== ACTIVE OFFER ===== */}
      {offered && (
        <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-gold-500 via-amber-500 to-gold-600 p-5 sm:p-7 text-[#14110d] shadow-xl animate-pop">
          <div className="absolute -top-16 -right-16 w-56 h-56 rounded-full bg-white/15 blur-3xl pointer-events-none" />
          <div className="relative">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <p className="text-xs font-bold uppercase tracking-widest text-gold-100">
                {t('client.waitingList.offerTitle')}
              </p>
              {(() => {
                const s = secondsLeft(offered);
                if (s === null) return null;
                return s <= 0 ? (
                  <span className="badge bg-white/15 text-white">{t('client.waitingList.expired')}</span>
                ) : (
                  <span className="badge bg-white text-gold-700 font-bold tabular-nums">
                    {counted(t, 'client.waitingList.secondsLeft', s)}
                  </span>
                );
              })()}
            </div>

            <div className="mt-4 flex items-start gap-4">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
                <IconCalendar width={22} height={22} />
              </span>
              <div>
                <p className="text-3xl font-light tracking-tight">{offered.offer_time}</p>
                <p className="text-sm text-gold-50 mt-1">
                  {offered.offer_service} · {fmtDate(offered.preferred_date)}
                </p>
                <p className="text-xs text-gold-100/80 mt-1">
                  {counted(t, 'client.waitingList.offerBody', OFFER_WINDOW_MINUTES, {
                    time: offered.offer_time,
                    date: fmtDate(offered.preferred_date),
                    service: offered.offer_service || '—',
                  })}
                </p>
              </div>
            </div>

            <div className="flex gap-2 sm:gap-3 mt-5">
              <button
                onClick={() => acceptOffer(offered)}
                disabled={actingId === offered.id}
                className="flex-1 py-2.5 sm:py-3 rounded-xl bg-white text-gold-700 font-bold text-sm sm:text-base transition-all hover:bg-gold-50 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <IconCheck width={16} height={16} />
                {actingId === offered.id ? t('common.saving') : t('client.waitingList.accept')}
              </button>
              <button
                onClick={() => declineOffer(offered)}
                disabled={actingId === offered.id}
                className="flex-1 py-2.5 sm:py-3 rounded-xl bg-black/20 text-white font-semibold text-sm sm:text-base transition-all hover:bg-black/30 disabled:opacity-50 flex items-center justify-center gap-2 border border-white/20"
              >
                <IconX width={16} height={16} />
                {t('client.waitingList.decline')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== MY ENTRIES ===== */}
      <div className="card p-4 sm:p-5 animate-fade-up">
        <div className="flex items-center justify-between mb-3">
          <h3 className="section-title !text-base flex items-center gap-2">
            <IconClock width={15} height={15} className="text-gold-600" />
            {t('client.waitingList.title')}
          </h3>
          {entries.length > 0 && (
            <span className="badge badge-amber">{counted(t, 'client.waitingList.entriesCount', entries.length)}</span>
          )}
        </div>

        {entries.length === 0 ? (
          <div className="text-center py-8">
            <span className="empty-icon">
              <IconUsers width={22} height={22} />
            </span>
            <p className="text-gray-600 font-medium text-sm mt-3">{t('client.waitingList.noEntries')}</p>
            <p className="text-xs text-gray-400 mt-1 max-w-sm mx-auto">{t('client.waitingList.noEntriesSub')}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {entries.map((entry, idx) => {
              const isOffered = entry.status === 'offered';
              const s = isOffered ? secondsLeft(entry) : null;
              return (
                <div
                  key={entry.id}
                  className={`flex items-center gap-3 rounded-xl border p-3 sm:p-3.5 animate-fade-up ${
                    isOffered
                      ? 'border-amber-300 bg-amber-50/70 ring-1 ring-amber-200'
                      : 'border-gray-100 bg-gray-50/60'
                  }`}
                  style={{ animationDelay: `${idx * 40}ms` }}
                >
                  <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d] flex items-center justify-center font-bold shrink-0 text-xs">
                    #{entry.position}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">{entry.barber_name}</p>
                    <p className="text-[11px] text-gray-500 flex items-center gap-1 mt-0.5">
                      <IconCalendar width={10} height={10} className="text-gold-600" />
                      {fmtDate(entry.preferred_date)}
                      {entry.preferred_time && (
                        <>
                          <span>·</span>
                          <IconClock width={10} height={10} className="text-gold-600" />
                          {entry.preferred_time}
                        </>
                      )}
                    </p>
                  </div>
                  {isOffered ? (
                    <span className="badge badge-amber shrink-0">
                      {s !== null && s > 0
                        ? counted(t, 'client.waitingList.secondsLeft', s)
                        : t('client.waitingList.waitingReply')}
                    </span>
                  ) : (
                    <button
                      onClick={() => leaveList(entry)}
                      disabled={actingId === entry.id}
                      className="text-red-400 hover:text-red-600 text-xs font-medium transition-colors px-2 py-1.5 rounded-lg hover:bg-red-50 shrink-0 inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {actingId === entry.id && (
                        <span className="w-3 h-3 border-2 border-red-200 border-t-red-500 rounded-full animate-spin" />
                      )}
                      {t('client.waitingList.leave')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ===== JOIN FORM ===== */}
      <div className="card p-4 sm:p-5 animate-fade-up">
        <h3 className="section-title !text-base flex items-center gap-2">
          <IconSparkles width={15} height={15} className="text-gold-600" />
          {t('client.waitingList.joinTitle')}
        </h3>
        <p className="text-[11px] text-gray-400 mt-0.5">{t('client.waitingList.joinSub')}</p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
          <div className="sm:col-span-2">
            <label className="label">{t('client.waitingList.barber')} *</label>
            <select value={barberId} onChange={(e) => setBarberId(e.target.value)} className="input">
              <option value="">…</option>
              {barbers.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">{t('client.waitingList.preferredDate')} *</label>
            <input
              type="date"
              value={date}
              min={localTodayStr()}
              onChange={(e) => setDate(e.target.value)}
              className="input"
            />
          </div>

          <div>
            <label className="label">{t('client.waitingList.preferredTime')}</label>
            <input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className="input"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="label">{t('client.waitingList.service')}</label>
            <select value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="input">
              <option value="">—</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} — {formatDuration(t, s.duration_minutes || 30)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2 mt-4 text-[11px] text-gray-400 bg-amber-50 border border-amber-100 rounded-xl px-3.5 py-2.5">
          <IconBell width={13} height={13} className="text-amber-500 shrink-0" />
          {t('client.waitingList.tip')}
        </div>

        <button
          onClick={joinList}
          disabled={joining || !barberId || !date}
          className="btn-primary w-full mt-4"
        >
          {joining ? t('common.saving') : t('client.waitingList.join')}
          <IconArrowRight width={15} height={15} />
        </button>
      </div>

      {/* Leave confirmation — the question window.confirm() used to ask. */}
      <ConfirmDialog
        open={!!leaveTarget}
        danger
        title={t('client.waitingList.leave')}
        message={t('client.waitingList.leaveConfirm')}
        busy={actingId !== null}
        onConfirm={doLeaveList}
        onCancel={() => setLeaveTarget(null)}
      />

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
