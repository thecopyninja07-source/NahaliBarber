// frontend/src/components/BookingModal.tsx
// The client booking flow — service, day, time, waiting list, notes.
//
// This used to live inside the dashboard, which left the appointments page with
// no way to book: its "Book" button just navigated to the dashboard. Keeping one
// implementation means both screens always offer the same services, the same
// availability truth and the same waiting-list escape hatch.

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { formatDuration } from '@/lib/duration';
import { translateApiError } from '@/lib/translateError';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { IconCheck, IconClock, IconUsers, IconX } from '@/components/icons';
import DayPicker, { buildDayWindow } from '@/components/DayPicker';
import SlotPicker from '@/components/SlotPicker';
import { localTodayStr } from '@/lib/dates';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

export type BookingNotice = { title: string; message: string; ok?: boolean };

type BookingModalProps = {
  visible: boolean;
  onClose: () => void;
  onConfirm: (service: any, date: string, time: string, notes: string, barber: any) => void;
  onNotice: (notice: BookingNotice | null) => void;
  selectedBarber: any;
  token?: string;
};

const BookingModal = ({ visible, onClose, onConfirm, onNotice, selectedBarber, token }: BookingModalProps) => {
  const { t, locale } = useI18n();
  const router = useRouter();
  // Same synchronous guard as the pages that mount this: a double-tap on Confirm
  // must not book twice. A ref, because two same-tick taps read stale state.
  const writeInFlight = useRef<Set<string>>(new Set());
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

  const barberId = selectedBarber?.id;

  // Only the selected barber's services. The full catalogue used to fill this
  // list, so a client could pair any barber with any service: the appointment
  // then carried another barber's name, duration and price (and the API now
  // rejects that pairing, which would have surfaced as a booking error here).
  const fetchServices = useCallback(async () => {
    if (!barberId) {
      setServices([]);
      return;
    }
    try {
      const response = await fetchWithRetry(`${API_URL}/api/v1/services/barber/${barberId}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.success) {
        setServices(data.data || []);
      }
    } catch (error) {
      console.error('Error fetching services:', error);
    }
  }, [token, barberId]);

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
        const slots = data.data.slots || [];
        setAvailableSlots(slots);
        // A picked time must survive the refetch: if it stopped being free the
        // stale selection would send a time the server refuses.
        setSelectedTime((prev) =>
          prev && !slots.some((slot: any) => slot.time === prev && slot.available) ? '' : prev
        );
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

  // Switching barber drops the chosen service and time — they belonged to the
  // previous barber, and submitting them would book a service he does not offer.
  useEffect(() => {
    setSelectedService(null);
    setSelectedTime('');
  }, [barberId]);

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
    if (writeInFlight.current.has('wait')) return;
    writeInFlight.current.add('wait');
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
        onNotice({
          title: t('common.error'),
          message: translateApiError(t, data, 'client.waitingList.joinError'),
          ok: false,
        });
      }
    } catch (error) {
      console.error('Error joining waiting list:', error);
      onNotice({ title: t('common.error'), message: t('client.waitingList.joinError'), ok: false });
    } finally {
      writeInFlight.current.delete('wait');
      setJoiningWait(false);
    }
  };

  // The server's own wording for "that slot is gone" (see
  // src/routes/appointments.js). Matched by message because these 409s carry no
  // errorCode — and matched exactly, so a 409 about working hours or a break
  // keeps its specific explanation instead of being read as a slot conflict.
  const SLOT_TAKEN_ERRORS = [
    'This time slot is already booked',
    'That time slot is already taken by another appointment',
    'This slot is no longer available',
  ];

  const isSlotTakenRefusal = (status: number, data: any) =>
    status === 409 && SLOT_TAKEN_ERRORS.includes(data?.error);

  const handleConfirm = async () => {
    if (!selectedService || !selectedDate || !selectedTime) {
      onNotice({
        title: t('common.error'),
        message: t('client.dashboard.selectServiceDate'),
        ok: false,
      });
      return;
    }

    if (writeInFlight.current.has('book')) return;
    writeInFlight.current.add('book');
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
      } else if (isSlotTakenRefusal(response.status, data)) {
        // Someone else took the slot between the grid load and this tap. The
        // stale button must not keep looking bookable: drop the selection,
        // reload the grid (the time will come back greyed out as taken) and
        // say what happened. The POST is never retried on its own.
        setSelectedTime('');
        fetchAvailableSlots();
        onNotice({
          title: t('common.error'),
          message: t('errors.slotJustBooked'),
          ok: false,
        });
      } else {
        onNotice({
          title: t('common.error'),
          message: translateApiError(t, data, 'client.dashboard.bookFailed'),
          ok: false,
        });
      }
    } catch (error) {
      console.error('Error booking:', error);
      onNotice({ title: t('common.error'), message: t('client.dashboard.bookFailed'), ok: false });
    } finally {
      writeInFlight.current.delete('book');
      setLoading(false);
    }
  };

  const days = buildDayWindow({ locale, count: 7, isWorking: isDayWorking });
  const hasFreeSlots = availableSlots.some((slot: any) => slot.available);

  // One rendering of the waiting-list escape hatch: it belongs under the grid
  // when the day is merely tight, and inside the day-full notice when the day
  // is completely gone.
  const joinBlock = joinedWaiting ? (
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
  );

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
                  {s.name} - {formatDuration(t, s.duration_minutes || s.duration)} - {formatMoney(s.price, locale)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">{t('client.date')} *</label>
            <DayPicker
              days={days}
              value={selectedDate}
              onChange={(date) => {
                setSelectedDate(date);
                setSelectedTime('');
              }}
            />
          </div>

          <div>
            <label className="label">
              {t('appointment.chooseTime')} *
              {fetchingSlots && <span className="text-xs text-gray-400 ml-2 font-normal">{t('common.loading')}</span>}
            </label>
            <SlotPicker
              slots={availableSlots}
              value={selectedTime}
              onSelect={setSelectedTime}
              loading={fetchingSlots}
              empty={
                /* Booking only offers what it can sell - showing what is taken,
                   and why, is the reschedule view's job. */
                selectedService ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-4 animate-pop">
                    <p className="text-sm font-bold text-amber-800 flex items-center gap-1.5">
                      <IconClock width={14} height={14} />
                      {t('client.waitingList.dayFull')}
                    </p>
                    <p className="text-xs text-amber-700/80 mt-0.5">{t('client.waitingList.dayFullSub')}</p>
                    {joinBlock}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 bg-gray-50 rounded-xl px-4 py-3">
                    {t('client.selectService')}
                  </p>
                )
              }
            />
            {!fetchingSlots && hasFreeSlots && joinBlock}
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

        {/* .modal-actions pins to the panel bottom so Book Now stays reachable without scrolling the pill grids */}
        <div className="modal-actions flex gap-3">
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

export default BookingModal;
