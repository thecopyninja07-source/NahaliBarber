// frontend/src/app/(owner)/appointments/page.tsx
// Owner Appointments — Full management with filters (Premium design)

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { useRealtime } from '@/lib/useRealtime';
import {
  IconSearch,
  IconX,
  IconCalendar,
  IconPhone,
  IconClock,
  IconWallet,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconUser,
  IconScissors,
} from '@/components/icons';
import { localTodayStr } from '@/lib/dates';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { writeRequest } from '@/lib/writeFeedback';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// Name the action in the failure notice — "couldn't complete" is actionable,
// "something went wrong" is not.
const STATUS_ACTION: Record<string, string> = {
  completed: 'write.act.complete',
  cancelled: 'write.act.cancel',
  no_show: 'write.act.noShow',
};

interface Appointment {
  id: string;
  client_id: string;
  barber_id: string;
  service_id: string;
  service_name: string;
  service_price: number;
  date: string;
  time: string;
  duration_minutes: number;
  status: string;
  notes?: string;
  price?: number;
  duration?: number;
  client_name?: string;
  client_phone?: string;
  client_email?: string;
  client_avatar_url?: string;
  barber_name?: string;
  barber_phone?: string;
  barber_email?: string;
  barber_avatar_url?: string;
}

interface ContactPerson {
  name: string;
  phone: string;
  email: string;
  avatar_url?: string;
}

interface Stats {
  total: number;
  confirmed: number;
  pending: number;
  completed: number;
  cancelled: number;
}

interface Pagination {
  page: number;
  totalPages: number;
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
// STATUS BADGE
// ============================================
const StatusBadge = ({ status }: { status: string }) => {
  const { t } = useI18n();
  
  const statusMap: Record<string, { color: string; bg: string; label: string }> = {
    confirmed: { color: '#10B981', bg: '#10B98112', label: t('owner.confirmed') },
    completed: { color: '#3B82F6', bg: '#3B82F612', label: t('owner.completed') },
    pending: { color: '#F59E0B', bg: '#F59E0B12', label: t('owner.pending') },
    cancelled: { color: '#EF4444', bg: '#EF444412', label: t('owner.cancelled') },
  };

  const c = statusMap[status] || statusMap.pending;

  return (
    <span className="badge" style={{ backgroundColor: c.bg, color: c.color }}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: c.color }} />
      {c.label}
    </span>
  );
};

// ============================================
// FILTER CHIP
// ============================================
const FilterChip = ({ label, count, active, onClick }: any) => (
  <button
    onClick={onClick}
    className={`flex items-center gap-2 px-3 sm:px-4 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition-all whitespace-nowrap ${
      active
        ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
        : 'bg-white text-gray-600 border border-gray-200 hover:border-gold-300 hover:text-gold-700'
    }`}
  >
    {label}
    {count > 0 && (
      <span className={`text-xs px-2 py-0.5 rounded-full ${active ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-500'}`}>
        {count}
      </span>
    )}
  </button>
);

// ============================================
// APPOINTMENT CARD - Mobile Optimized with side by side layout
// ============================================
const AppointmentCard = ({ appointment, onStatusUpdate, onContact }: any) => {
  const { t, dateLocale, locale } = useI18n();
  const [clientImageError, setClientImageError] = useState(false);
  const [barberImageError, setBarberImageError] = useState(false);

  const formatTime = (timeStr: string) => {
    if (!timeStr) return '';
    if (/^\d{2}:\d{2}$/.test(timeStr)) return timeStr;
    const parts = timeStr.split(':');
    if (parts.length >= 2) {
      return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
    }
    return timeStr;
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return t('barber.dashboard.unknown');
    const date = new Date(dateStr + 'T00:00:00');
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    if (date.toDateString() === today.toDateString()) return t('owner.today');
    if (date.toDateString() === tomorrow.toDateString()) return t('owner.tomorrow');
    return date.toLocaleDateString(dateLocale, { month: 'short', day: 'numeric' });
  };

  const getClientAvatarUrl = () => {
    if (!appointment.client_avatar_url) return null;
    if (appointment.client_avatar_url.startsWith('http://') || appointment.client_avatar_url.startsWith('https://')) {
      return appointment.client_avatar_url;
    }
    return `${API_URL}${appointment.client_avatar_url}`;
  };

  const getBarberAvatarUrl = () => {
    if (!appointment.barber_avatar_url) return null;
    if (appointment.barber_avatar_url.startsWith('http://') || appointment.barber_avatar_url.startsWith('https://')) {
      return appointment.barber_avatar_url;
    }
    return `${API_URL}${appointment.barber_avatar_url}`;
  };

  const clientAvatarUrl = getClientAvatarUrl();
  const barberAvatarUrl = getBarberAvatarUrl();
  const showClientImage = clientAvatarUrl && !clientImageError;
  const showBarberImage = barberAvatarUrl && !barberImageError;

  return (
    <div className="card card-hover p-3 sm:p-5 animate-fade-up">
      <div className="flex items-center justify-between mb-2 sm:mb-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-800 flex flex-col items-center justify-center flex-shrink-0">
            <span className="text-[10px] sm:text-sm font-bold leading-none">{formatTime(appointment.time)}</span>
          </div>
          <div>
            <p className="font-semibold text-gray-900 text-sm sm:text-base">{formatDate(appointment.date)}</p>
            <p className="text-[10px] sm:text-xs text-gray-400">{appointment.date}</p>
          </div>
        </div>
        <button
          onClick={() => onStatusUpdate(appointment)}
          className="flex items-center gap-1.5 px-2 py-1 rounded-full border border-gray-200 hover:bg-gray-50 transition-colors group"
          title={t('owner.updateStatus')}
        >
          <StatusBadge status={appointment.status} />
        </button>
      </div>

      {/* Client & Barber side by side on all screen sizes */}
      <div className="grid grid-cols-2 gap-2 sm:gap-4">
        {/* Client - Left side */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center font-bold overflow-hidden flex-shrink-0">
            {showClientImage ? (
              <img 
                src={clientAvatarUrl} 
                alt={appointment.client_name || 'Client'} 
                className="w-full h-full object-cover"
                style={{ 
                  objectFit: 'cover',
                  width: '100%',
                  height: '100%',
                  display: 'block'
                }}
                onError={() => setClientImageError(true)} 
              />
            ) : (
              <IconUser width={14} height={14} className="sm:w-[18px] sm:h-[18px]" />
            )}
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-gray-900 text-xs sm:text-sm truncate">{appointment.client_name || t('barber.dashboard.unknown')}</p>
            <p className="text-[10px] sm:text-xs text-gray-400 truncate">{appointment.client_phone || ''}</p>
          </div>
        </div>

        {/* Barber - Right side */}
        <div className="flex items-center gap-2 sm:gap-3 justify-end">
          <div className="text-right min-w-0">
            <p className="font-semibold text-gray-900 text-xs sm:text-sm truncate">{appointment.barber_name || t('barber.dashboard.unknown')}</p>
            <p className="text-[10px] sm:text-xs text-gray-400 truncate">{appointment.service_name}</p>
          </div>
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 text-white flex items-center justify-center font-bold overflow-hidden flex-shrink-0">
            {showBarberImage ? (
              <img 
                src={barberAvatarUrl} 
                alt={appointment.barber_name || t('auth.barber')} 
                className="w-full h-full object-cover"
                style={{ 
                  objectFit: 'cover',
                  width: '100%',
                  height: '100%',
                  display: 'block'
                }}
                onError={() => setBarberImageError(true)} 
              />
            ) : (
              <IconScissors width={14} height={14} className="sm:w-[18px] sm:h-[18px]" />
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 sm:gap-4 mt-2 sm:mt-4 pt-2 sm:pt-4 border-t border-gray-100">
        {appointment.duration_minutes && (
          <div className="flex items-center gap-1.5 text-[10px] sm:text-sm text-gray-500">
            <IconClock width={12} height={12} className="sm:w-[14px] sm:h-[14px] text-gray-400" />
            <span>{appointment.duration_minutes} {t('owner.min')}</span>
          </div>
        )}
        {appointment.service_price && (
          <div className="flex items-center gap-1.5 text-[10px] sm:text-sm font-semibold text-amber-600">
            <IconWallet width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
            <span>{formatMoney(appointment.service_price, locale)}</span>
          </div>
        )}
        {appointment.notes && (
          <div className="flex items-center gap-1.5 text-[10px] sm:text-sm text-gray-400 truncate max-w-full">
            <span>📝</span>
            <span className="truncate max-w-[120px] sm:max-w-[160px]">{appointment.notes}</span>
          </div>
        )}
      </div>

      <div className="flex gap-1.5 sm:gap-2 mt-2 sm:mt-4 pt-2 sm:pt-4 border-t border-gray-100">
        <button
          onClick={() => onContact(appointment, 'client')}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 sm:py-2.5 rounded-xl bg-gold-50 text-gold-700 text-[10px] sm:text-sm font-semibold hover:bg-gold-100 transition-colors"
        >
          <IconUser width={12} height={12} className="sm:w-[15px] sm:h-[15px]" />
          {t('owner.client')}
        </button>
        <button
          onClick={() => onContact(appointment, 'barber')}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 sm:py-2.5 rounded-xl bg-amber-50 text-amber-700 text-[10px] sm:text-sm font-semibold hover:bg-amber-100 transition-colors"
        >
          <IconScissors width={12} height={12} className="sm:w-[15px] sm:h-[15px]" />
          {t('owner.barber')}
        </button>
      </div>
    </div>
  );
};

// ============================================
// CONTACT MODAL
// ============================================
const ContactModal = ({
  visible,
  person,
  type,
  onClose,
}: {
  visible: boolean;
  person: ContactPerson | null;
  type: string;
  onClose: () => void;
}) => {
  const { t } = useI18n();
  const [imageError, setImageError] = useState(false);

  if (!visible || !person) return null;

  const isClient = type === 'client';

  const getAvatarUrl = () => {
    if (!person.avatar_url) return null;
    if (person.avatar_url.startsWith('http://') || person.avatar_url.startsWith('https://')) {
      return person.avatar_url;
    }
    return `${API_URL}${person.avatar_url}`;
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
    if (!person.phone) return;
    const formatted = formatPhoneForWhatsApp(person.phone);
    if (formatted) {
      window.open(`https://wa.me/${formatted}`, '_blank');
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="section-title !text-xl">{isClient ? t('owner.contactClient') : t('owner.contactBarber')}</h3>
            <p className="text-xs text-gray-400 mt-0.5">{t('owner.reachOut')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={16} height={16} />
          </button>
        </div>

        <div className="text-center mb-6">
          <div className={`w-16 h-16 rounded-full ${isClient ? 'bg-gradient-to-br from-gold-400 to-gold-600' : 'bg-gradient-to-br from-amber-400 to-amber-600'} text-white flex items-center justify-center mx-auto mb-3 overflow-hidden shadow-lg`}>
            {showImage ? (
              <img 
                src={avatarUrl} 
                alt={person.name} 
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
              <span className="text-2xl font-bold">{person.name?.charAt(0)?.toUpperCase() || '?'}</span>
            )}
          </div>
          <p className="text-lg font-bold text-gray-900">{person.name}</p>
          <div className="flex items-center justify-center gap-4 mt-2 text-sm text-gray-500">
            {/* The VALUE is isolated (ltr-run), not the row: a phone number or an
                email inside an Arabic page must keep its own left-to-right order,
                but the icon in front of it should stay where the layout puts it. */}
            <span className="flex items-center gap-1.5">
              <IconPhone width={14} height={14} />
              <span className="ltr-run">{person.phone || t('owner.noPhone')}</span>
            </span>
            <span>•</span>
            <span className="flex items-center gap-1.5">
              ✉️ <span className="ltr-run">{person.email || t('owner.noEmail')}</span>
            </span>
          </div>
        </div>

        <div className="flex gap-3">
          <button
            onClick={() => {
              if (person.phone) {
                window.location.href = `tel:${person.phone}`;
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
// STATUS UPDATE MODAL
// ============================================
const StatusUpdateModal = ({
  visible,
  currentStatus,
  onClose,
  onUpdate,
}: {
  visible: boolean;
  currentStatus: string | undefined;
  onClose: () => void;
  onUpdate: (status: string) => void;
}) => {
  const { t } = useI18n();

  if (!visible) return null;

  const statuses = [
    { key: 'confirmed', label: t('owner.confirmed'), color: '#10B981', dot: 'bg-emerald-500' },
    { key: 'pending', label: t('owner.pending'), color: '#F59E0B', dot: 'bg-amber-500' },
    { key: 'completed', label: t('owner.completed'), color: '#3B82F6', dot: 'bg-blue-500' },
    { key: 'cancelled', label: t('owner.cancelled'), color: '#EF4444', dot: 'bg-red-500' },
  ];

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-sm">
        <div className="text-center mb-5">
          <h3 className="section-title !text-xl">{t('owner.updateStatus')}</h3>
          <p className="text-sm text-gray-500 mt-1">{t('owner.changeStatus')}</p>
        </div>

        <div className="space-y-2">
          {statuses.map((s) => (
            <button
              key={s.key}
              onClick={() => onUpdate(s.key)}
              className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl border transition-all ${
                currentStatus === s.key
                  ? 'border-gold-500 bg-gold-50 shadow-sm'
                  : 'border-gray-200 hover:border-gold-300 hover:bg-gray-50'
              }`}
            >
              <div className="flex items-center gap-3">
                <span className={`w-2.5 h-2.5 rounded-full ${s.dot}`} />
                <span className={`font-medium ${currentStatus === s.key ? 'text-gold-800' : 'text-gray-700'}`}>
                  {s.label}
                </span>
              </div>
              {currentStatus === s.key && (
                <span className="w-6 h-6 rounded-full bg-gold-500 text-white flex items-center justify-center">
                  <IconCheck width={13} height={13} />
                </span>
              )}
            </button>
          ))}
        </div>

        <button onClick={onClose} className="btn-secondary w-full mt-4">
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
};

// ============================================
// CALENDAR MODAL
// ============================================
const CalendarModal = ({ visible, onClose, onSelect, selected }: any) => {
  const { t } = useI18n();
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [tempSelected, setTempSelected] = useState(selected || localTodayStr());

  useEffect(() => {
    if (visible) {
      setTempSelected(selected || localTodayStr());
    }
  }, [visible, selected]);

  const monthNames = [
    t('months.0') || 'January', 
    t('months.1') || 'February', 
    t('months.2') || 'March', 
    t('months.3') || 'April',
    t('months.4') || 'May', 
    t('months.5') || 'June', 
    t('months.6') || 'July', 
    t('months.7') || 'August',
    t('months.8') || 'September', 
    t('months.9') || 'October', 
    t('months.10') || 'November', 
    t('months.11') || 'December'
  ];
  
  const dayNames = [
    t('days.0')?.substring(0, 2) || 'Su',
    t('days.1')?.substring(0, 2) || 'Mo',
    t('days.2')?.substring(0, 2) || 'Tu',
    t('days.3')?.substring(0, 2) || 'We',
    t('days.4')?.substring(0, 2) || 'Th',
    t('days.5')?.substring(0, 2) || 'Fr',
    t('days.6')?.substring(0, 2) || 'Sa'
  ];

  const getDays = () => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrevMonth = new Date(year, month, 0).getDate();

    const days = [];
    for (let i = firstDay - 1; i >= 0; i--) {
      days.push({ date: daysInPrevMonth - i, month: month - 1, year, isCurrentMonth: false });
    }
    for (let i = 1; i <= daysInMonth; i++) {
      const isToday = new Date(year, month, i).toDateString() === new Date().toDateString();
      const dayOfWeek = new Date(year, month, i).getDay();
      days.push({ date: i, month, year, isCurrentMonth: true, isToday, isWeekend: dayOfWeek === 0 || dayOfWeek === 6 });
    }
    const remaining = 42 - days.length;
    for (let i = 1; i <= remaining; i++) {
      days.push({ date: i, month: month + 1, year, isCurrentMonth: false });
    }
    return days;
  };

  const days = getDays();

  const isSelected = (day: any) => {
    if (!tempSelected) return false;
    const d = new Date(tempSelected);
    return day.date === d.getDate() && day.month === d.getMonth() && day.year === d.getFullYear();
  };

  const handleSelect = (day: any) => {
    if (day.isCurrentMonth) {
      const dateStr = `${day.year}-${String(day.month + 1).padStart(2, '0')}-${String(day.date).padStart(2, '0')}`;
      setTempSelected(dateStr);
    }
  };

  const handleConfirm = () => {
    if (tempSelected) {
      onSelect(tempSelected);
      onClose();
    }
  };

  const handleClear = () => {
    onSelect('all');
    onClose();
  };

  if (!visible) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-sm">
        <div className="flex items-center justify-between mb-4">
          <button
            onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1))}
            aria-label={t('common.previousMonth')}
            className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
          >
            <IconChevronLeft width={16} height={16} />
          </button>
          <span className="font-semibold text-gray-900">
            {monthNames[currentMonth.getMonth()]} {currentMonth.getFullYear()}
          </span>
          <button
            onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1))}
            aria-label={t('common.nextMonth')}
            className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
          >
            <IconChevronRight width={16} height={16} />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 mb-2">
          {dayNames.map((d) => (
            <div key={d} className="text-center text-xs text-gray-400 py-1 font-semibold">{d}</div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {days.map((day, index) => {
            const selected = isSelected(day);
            const today = day.isToday;
            return (
              <button
                key={index}
                onClick={() => handleSelect(day)}
                className={`aspect-square flex items-center justify-center rounded-full text-sm transition-all ${
                  !day.isCurrentMonth ? 'text-gray-300' : day.isWeekend ? 'text-gray-400' : 'text-gray-700'
                } ${selected ? 'bg-gradient-to-b from-gold-500 to-gold-600 text-white font-bold shadow-sm' : ''} ${
                  today && !selected ? 'border border-gold-500 text-gold-700 font-semibold' : ''
                } ${!selected && day.isCurrentMonth ? 'hover:bg-gray-100' : ''}`}
              >
                {day.date}
              </button>
            );
          })}
        </div>

        <div className="flex gap-3 mt-5">
          <button onClick={handleClear} className="btn-secondary flex-1">
            {t('common.clear') || 'Clear'}
          </button>
          <button onClick={onClose} className="btn-secondary flex-1">
            {t('common.cancel')}
          </button>
          <button onClick={handleConfirm} className="btn-primary flex-1">
            {t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// STATS BAR - Mobile Optimized
// ============================================
const StatsBar = ({ stats }: { stats: Stats }) => {
  const { t } = useI18n();
  return (
  <div className="card p-3 sm:p-4">
    <div className="grid grid-cols-3 sm:grid-cols-5 gap-1 sm:gap-2">
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-gray-900">{stats.total}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.total')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-emerald-600">{stats.confirmed}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.confirmed')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-amber-600">{stats.pending}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.pending')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-blue-600">{stats.completed}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.completed')}</p>
      </div>
      <div className="text-center">
        <p className="text-base sm:text-xl font-bold text-red-500">{stats.cancelled}</p>
        <p className="text-[8px] sm:text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5">{t('owner.cancelled')}</p>
      </div>
    </div>
  </div>
  );
};

// ============================================
// MAIN COMPONENT
// ============================================
export default function OwnerAppointmentsPage() {
  const { t, dateLocale } = useI18n();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [filteredAppointments, setFilteredAppointments] = useState<Appointment[]>([]);
  const [page, setPage] = useState(1);
  const [, setTotalPages] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDate, setSelectedDate] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [calendarVisible, setCalendarVisible] = useState(false);
  const [contactModalVisible, setContactModalVisible] = useState(false);
  const [statusModalVisible, setStatusModalVisible] = useState(false);
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [contactPerson, setContactPerson] = useState<ContactPerson | null>(null);
  const [contactType, setContactType] = useState('client');

  const statusOptions = [
    { key: 'all', label: t('owner.all') || 'All' },
    { key: 'confirmed', label: t('owner.confirmed') },
    { key: 'pending', label: t('owner.pending') },
    { key: 'completed', label: t('owner.completed') },
    { key: 'cancelled', label: t('owner.cancelled') },
  ];

  // ============================================
  // fetchAppointments
  // ============================================
  const fetchAppointments = useCallback(async (pageNum = 1, append = false, silent = false) => {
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

      let url = `${API_URL}/api/v1/appointments/owner?page=${pageNum}&limit=20`;
      
      if (selectedDate && selectedDate !== 'all') {
        url += `&date=${selectedDate}`;
      }
      
      if (statusFilter && statusFilter !== 'all') {
        url += `&status=${statusFilter}`;
      }

      const response = await fetchWithRetry(url, {
        headers: { 'Authorization': `Bearer ${token}` },
      });

      const data = await response.json();

      if (data.success) {
        const newData: Appointment[] = data.data || [];
        const pagination: Pagination = data.pagination || { page: 1, totalPages: 1 };

        if (append) {
          setAppointments(prev => [...prev, ...newData]);
        } else {
          setAppointments(newData);
        }

        setPage(pagination.page);
        setTotalPages(pagination.totalPages);
        setHasMore(pagination.page < pagination.totalPages);
        
        applyFilters(newData, statusFilter, searchQuery);
      } else {
        console.error('❌ API error:', data.error);
      }
    } catch (error) {
      console.error('Error fetching appointments:', error);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [router, selectedDate, statusFilter, searchQuery]);

  // ============================================
  // applyFilters
  // ============================================
  const applyFilters = (data: Appointment[], status: string, search: string) => {
    let filtered = [...data];

    if (status !== 'all') {
      filtered = filtered.filter(a => a.status === status);
    }

    if (search.trim()) {
      const query = search.toLowerCase().trim();
      filtered = filtered.filter(a =>
        (a.client_name?.toLowerCase().includes(query)) ||
        (a.barber_name?.toLowerCase().includes(query)) ||
        (a.service_name?.toLowerCase().includes(query))
      );
    }

    setFilteredAppointments(filtered);
  };

  // ============================================
  // handleSearchChange
  // ============================================
  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    applyFilters(appointments, statusFilter, value);
  };

  // ============================================
  // handleStatusFilterChange
  // ============================================
  const handleStatusFilterChange = (status: string) => {
    setStatusFilter(status);
    setAppointments([]);
    setPage(1);
  };

  // ============================================
  // clearFilters
  // ============================================
  const clearFilters = () => {
    setStatusFilter('all');
    setSearchQuery('');
    setSelectedDate('all');
    setAppointments([]);
    setPage(1);
  };

  // ============================================
  // loadMore
  // ============================================
  const loadMore = () => {
    if (!loadingMore && hasMore && !loading) {
      fetchAppointments(page + 1, true);
    }
  };

  // ============================================
  // useEffect
  // ============================================
  useEffect(() => {
    fetchAppointments(1, false);
  }, [fetchAppointments]);

  // ⚡ Real-time: status changes and new bookings appear instantly.
  useRealtime(
    ['appointment:changed', 'waiting:changed'],
    () => fetchAppointments(1, false, true),
    { pollMs: 120000 }
  );

  // ============================================
  // getStats
  // ============================================
  const getStats = (): Stats => {
    const total = filteredAppointments.length;
    const confirmed = filteredAppointments.filter(a => a.status === 'confirmed').length;
    const pending = filteredAppointments.filter(a => a.status === 'pending').length;
    const completed = filteredAppointments.filter(a => a.status === 'completed').length;
    const cancelled = filteredAppointments.filter(a => a.status === 'cancelled').length;
    return { total, confirmed, pending, completed, cancelled };
  };

  const stats = getStats();

  // ============================================
  // handleStatusUpdate
  // ============================================
  const handleStatusUpdate = async (newStatus: string) => {
    if (!selectedAppointment) return;

    const token = localStorage.getItem('token');
    if (!token) return;

    // Captured because a retry runs after the dialog state may have changed.
    const appointment = selectedAppointment;
    const attempt = async () => {
      const { ok } = await writeRequest(
        STATUS_ACTION[newStatus] ?? 'write.act.updateStatus',
        () =>
          fetch(`${API_URL}/api/v1/appointments/${appointment.id}/status`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ status: newStatus }),
          }),
        // The list refetches on success, so the change is visible on its own.
        { silentSuccess: true, retry: () => attempt() }
      );

      // The dialog used to close either way, so a refused change looked exactly
      // like a successful one. Now it stays open until the status really moved.
      if (!ok) return;

      setStatusModalVisible(false);
      setSelectedAppointment(null);
      setAppointments([]);
      setPage(1);
      await fetchAppointments(1, false);
    };

    await attempt();
  };

  // ============================================
  // handleContact
  // ============================================
  const handleContact = (appointment: Appointment, type: string) => {
    const person: ContactPerson = {
      name: type === 'client'
        ? appointment.client_name || t('barber.dashboard.unknown')
        : appointment.barber_name || t('barber.dashboard.unknown'),
      phone: type === 'client'
        ? appointment.client_phone || ''
        : appointment.barber_phone || '',
      email: type === 'client'
        ? appointment.client_email || ''
        : appointment.barber_email || '',
      avatar_url: type === 'client'
        ? appointment.client_avatar_url
        : appointment.barber_avatar_url,
    };
    setContactPerson(person);
    setContactType(type);
    setContactModalVisible(true);
  };

  // ============================================
  // formatDisplayDate
  // ============================================
  const formatDisplayDate = (dateStr: string) => {
    if (!dateStr || dateStr === 'all') return t('owner.allDates') || 'All Dates';
    const date = new Date(dateStr + 'T00:00:00');
    const today = new Date();
    if (date.toDateString() === today.toDateString()) return t('owner.today') || 'Today';
    return date.toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' });
  };

  // ============================================
  // Loading State
  // ============================================
  if (loading && appointments.length === 0) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('owner.loadingAppointments')}</p>
        </div>
      </div>
    );
  }

  // ============================================
  // Render
  // ============================================
  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 animate-fade-up">
        <div className="flex-1 relative">
          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
            <IconSearch width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          </span>
          <input
            type="text"
            placeholder={t('owner.searchAppointments')}
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            className="input !pl-9 sm:!pl-10 !py-2 sm:!py-2.5 !text-sm"
          />
          {searchQuery && (
            <button
              onClick={() => handleSearchChange('')}
              aria-label={t('common.clear')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
            >
              <IconX width={14} height={14} className="sm:w-[15px] sm:h-[15px]" />
            </button>
          )}
        </div>

        <button
          onClick={() => setCalendarVisible(true)}
          className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2 sm:py-2.5 bg-white border border-gray-200 rounded-xl hover:border-gold-300 transition-all whitespace-nowrap text-sm font-medium text-gray-700"
        >
          <IconCalendar width={14} height={14} className="sm:w-[16px] sm:h-[16px] text-gold-600" />
          <span>{formatDisplayDate(selectedDate)}</span>
        </button>

        {(selectedDate !== 'all' || statusFilter !== 'all' || searchQuery) && (
          <button
            onClick={clearFilters}
            className="px-3 py-2 sm:py-2.5 bg-gray-100 text-gray-500 rounded-xl hover:bg-gray-200 transition-colors flex items-center gap-1.5 text-sm"
          >
            <IconX width={14} height={14} className="sm:w-[14px] sm:h-[14px]" />
            {t('owner.clearFilters') || 'Clear Filters'}
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 sm:gap-2">
        {statusOptions.map((option) => {
          const count = appointments.filter((a: Appointment) =>
            option.key === 'all' || a.status === option.key
          ).length;
          return (
            <FilterChip
              key={option.key}
              label={option.label}
              count={count}
              active={statusFilter === option.key}
              onClick={() => handleStatusFilterChange(option.key)}
            />
          );
        })}
      </div>

      <StatsBar stats={stats} />

      <div className="space-y-2 sm:space-y-3">
        {filteredAppointments.length > 0 ? (
          <>
            {filteredAppointments.map((appt: Appointment) => (
              <AppointmentCard
                key={appt.id}
                appointment={appt}
                onStatusUpdate={(a: Appointment) => {
                  setSelectedAppointment(a);
                  setStatusModalVisible(true);
                }}
                onContact={handleContact}
              />
            ))}
            {hasMore && (
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full py-3 text-center text-gray-500 hover:text-gold-700 bg-white border border-gray-200 rounded-xl hover:bg-gold-50 transition-colors disabled:opacity-50 font-medium text-sm"
              >
                {loadingMore ? (t('owner.loadingMore') || 'Loading more...') : (t('owner.loadMore') || 'Load more appointments')}
              </button>
            )}
          </>
        ) : (
          <div className="card p-12 text-center">
            <span className="empty-icon">
              <IconCalendar width={26} height={26} />
            </span>
            <p className="text-lg font-bold text-gray-900">{t('owner.noAppointmentsFound')}</p>
            <p className="text-sm text-gray-500 mt-1">
              {searchQuery
                ? t('owner.noResultsFor', { query: searchQuery }) || `No results found for "${searchQuery}"`
                : selectedDate !== 'all'
                ? t('owner.noAppointmentsOn', { date: formatDisplayDate(selectedDate) }) || `No appointments on ${formatDisplayDate(selectedDate)}`
                : statusFilter !== 'all'
                ? t('owner.noStatusAppointments', { status: statusFilter }) || `No ${statusFilter} appointments found`
                : t('owner.noAppointmentsFound')}
            </p>
            {(searchQuery || statusFilter !== 'all' || selectedDate !== 'all') && (
              <button onClick={clearFilters} className="btn-primary mt-5">
                {t('owner.clearFilters') || 'Clear Filters'}
              </button>
            )}
          </div>
        )}
      </div>

      <CalendarModal
        visible={calendarVisible}
        onClose={() => setCalendarVisible(false)}
        onSelect={(date: string) => {
          setSelectedDate(date);
          setAppointments([]);
          setPage(1);
        }}
        selected={selectedDate === 'all' ? null : selectedDate}
      />

      <ContactModal
        visible={contactModalVisible}
        person={contactPerson}
        type={contactType}
        onClose={() => {
          setContactModalVisible(false);
          setContactPerson(null);
        }}
      />

      <StatusUpdateModal
        visible={statusModalVisible}
        currentStatus={selectedAppointment?.status}
        onClose={() => {
          setStatusModalVisible(false);
          setSelectedAppointment(null);
        }}
        onUpdate={handleStatusUpdate}
      />
    </div>
  );
}