// frontend/src/components/DayPicker.tsx
// The rolling day pills — the one date picker in the app.
//
// The booking flow drew a 7-pill grid; the reschedule modal drew a raw
// <input type="date">, which happily accepted a day the barber is closed and
// only told the client afterwards, with an empty slot list. Now both render the
// same row from the same generator, and the window is the caller's decision:
// pass more days and the row scrolls.

'use client';

import { localDateStr } from '@/lib/dates';

export type DayPickerDay = {
  date: string;
  dayName: string;
  dayNum: number;
  isToday?: boolean;
  isWorking?: boolean;
};

/**
 * The next `count` days, starting today.
 *
 * `isWorking` is optional so a caller without the barber's rota still gets a
 * usable row — an unknown day is offered rather than hidden, and the server
 * remains the one that decides.
 */
export function buildDayWindow({
  locale,
  count = 7,
  isWorking,
}: {
  locale: string;
  count?: number;
  isWorking?: (date: string) => boolean;
}): DayPickerDay[] {
  const days: DayPickerDay[] = [];
  const start = new Date();

  for (let i = 0; i < count; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const date = localDateStr(d);

    days.push({
      date,
      // Locale-aware SHORT day name (Sun, Mon… / dim., lun.… / الأحد، الاثنين…)
      // so long names like "Wednesday" never wrap inside the small pills.
      dayName: d.toLocaleDateString(
        locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US',
        { weekday: 'short' }
      ),
      dayNum: d.getDate(),
      isToday: i === 0,
      isWorking: isWorking ? isWorking(date) : true,
    });
  }

  return days;
}

const DayPicker = ({
  days,
  value,
  onChange,
}: {
  days: DayPickerDay[];
  value: string;
  onChange: (date: string) => void;
}) => (
  <div className="flex gap-1 overflow-x-auto pb-1">
    {days.map((d) => {
      const isWorking = d.isWorking ?? true;
      return (
        <button
          key={d.date}
          type="button"
          onClick={() => onChange(d.date)}
          disabled={!isWorking}
          className={`flex-1 min-w-[44px] py-2 rounded-xl text-sm font-medium transition-colors ${
            value === d.date
              ? 'bg-gradient-to-b from-gold-500 to-gold-600 text-white shadow-sm'
              : d.isToday
              ? 'bg-gold-50 text-gold-700 border border-gold-200'
              : isWorking
              ? 'bg-gray-50 text-gray-700 hover:bg-gray-100'
              : 'bg-gray-100 text-gray-400 cursor-not-allowed opacity-60'
          }`}
        >
          <span className="block text-[10px]">{d.dayName}</span>
          <span className="block text-base font-bold">{d.dayNum}</span>
        </button>
      );
    })}
  </div>
);

export default DayPicker;
