// frontend/src/components/SlotPicker.tsx
// The time pills — the one slot picker in the app.
//
// Both the booking flow and the reschedule modal read the same endpoint
// (/barbers/:id/available-slots, which already knows about bookings, live
// reschedule holds, breaks and the past), but each drew its own grid: the
// reschedule one showed taken slots struck through, the booking one silently
// hid them but offered the waiting list. Same data, two renderings, two places
// to fix. Now there is one grid and `showTaken` decides whether the slots that
// cannot be picked are displayed (with the reason) or omitted.

'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';

export type SlotPickerSlot = {
  time: string;
  available: boolean;
  isBooked?: boolean;
  isBreak?: boolean;
  isPast?: boolean;
};

type SlotPickerProps = {
  slots: SlotPickerSlot[];
  value: string;
  onSelect: (time: string) => void;
  loading?: boolean;
  /** Show the slots that are not free, struck through, instead of hiding them */
  showTaken?: boolean;
  /** Put the grid in a bordered, scrollable box (the reschedule modal's shape) */
  scrollable?: boolean;
  /** What to render when there is nothing to pick */
  empty?: ReactNode;
};

const SlotPicker = ({
  slots,
  value,
  onSelect,
  loading = false,
  showTaken = false,
  scrollable = false,
  empty = null,
}: SlotPickerProps) => {
  const { t } = useI18n();

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-gray-400 py-3">
        <div className="w-4 h-4 border-2 border-gray-300 border-t-emerald-500 rounded-full animate-spin" />
        {t('client.checkingAvailability')}
      </div>
    );
  }

  const visible = showTaken ? slots : slots.filter((slot) => slot.available);
  if (visible.length === 0) return <>{empty}</>;

  const grid = (
    <div className="grid grid-cols-4 gap-1.5">
      {visible.map((slot) => (
        <button
          key={slot.time}
          type="button"
          disabled={!slot.available}
          onClick={() => slot.available && onSelect(slot.time)}
          className={`py-2 rounded-xl text-sm font-medium transition-colors ${
            value === slot.time
              ? 'bg-gradient-to-b from-gold-500 to-gold-600 text-white shadow-sm'
              : slot.isBooked
              ? 'bg-red-50 text-red-400 border border-red-100 cursor-not-allowed line-through'
              : slot.isBreak
              ? 'bg-gray-100 text-gray-400 border border-gray-200 cursor-not-allowed'
              : slot.isPast
              ? 'bg-gray-50 text-gray-300 border border-gray-100 cursor-not-allowed'
              : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
          }`}
        >
          {slot.time.substring(0, 5)}
        </button>
      ))}
    </div>
  );

  return scrollable ? (
    <div className="max-h-[150px] overflow-y-auto rounded-xl border border-gray-200 bg-gray-50/50 p-2 mt-1">
      {grid}
    </div>
  ) : (
    grid
  );
};

export default SlotPicker;
