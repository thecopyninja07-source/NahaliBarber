// frontend/src/app/(owner)/settings/page.tsx
// Owner Settings — Shop settings, credibility rules, loyalty rewards (Premium design)

'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { getRewardName, getRewardDescription } from '@/lib/rewards';
import { BRAND } from '@/lib/brand';
import AvatarUpload from '@/components/AvatarUpload';
import ConfirmDialog from '@/components/ConfirmDialog';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
// counted: the rewards list is a count of REWARDS, which Arabic inflects —
// مكافأة · مكافأتان · مكافآت · مكافأة.
import { counted } from '@/lib/duration';
import { writeRequest } from '@/lib/writeFeedback';
import { clearSessionCookie } from '@/lib/sessionCookie';
import {
  IconX,
  IconStore,
  IconSettings,
  IconShield,
  IconGift,
  IconTrash,
  IconLogout,
  IconPlus,
  IconPencil,
  IconChevronRight,
  IconAlert,
  IconClock,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

interface ShopSettings {
  name: string;
  address: string;
  phone: string;
  email: string;
  workingHours: WorkingHours;
}

interface WorkingHours {
  monday: DayHours;
  tuesday: DayHours;
  wednesday: DayHours;
  thursday: DayHours;
  friday: DayHours;
  saturday: DayHours;
  sunday: DayHours;
}

interface DayHours {
  enabled: boolean;
  open: string;
  close: string;
}

interface CredibilityRules {
  showUpBonus: number;
  noShowPenalty: number;
  streakBonus: number;
  minCredibility: number;
  lateCancellationPenalty: number;
  freeCancellationThreshold: number;
}

interface LoyaltyReward {
  id: string;
  name: string;
  description: string;
  points_required: number;
  // The API and the database call this `reward_type`. This page used to call it
  // `type`, which is why creating a reward always failed validation and the
  // type icon/label always fell back to a generic reward.
  reward_type: string;
  value: string;
  is_active: boolean;
}

// ============================================
// SETTINGS SECTION
// ============================================
const SettingsSection = ({ title, icon, badge, children }: any) => {
  const Icon = icon;
  return (
    <div className="card overflow-hidden animate-fade-up">
      <div className="flex items-center gap-3 px-4 sm:px-5 py-3 sm:py-4 bg-gradient-to-r from-gray-50 to-transparent border-b border-gray-100">
        <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gold-100 text-gold-700 flex items-center justify-center">
          <Icon width={15} height={15} className="sm:w-[17px] sm:h-[17px]" />
        </span>
        <h3 className="font-display text-sm sm:text-base font-bold text-gray-900">{title}</h3>
        {badge && <span className="badge-gray ml-auto text-[10px] sm:text-xs">{badge}</span>}
      </div>
      <div className="p-3 sm:p-4">{children}</div>
    </div>
  );
};

// ============================================
// SETTINGS ITEM
// ============================================
const SettingsItem = ({ icon, label, value, onClick, danger = false, rightElement, desc }: any) => {
  const renderIcon = () => {
    if (typeof icon === 'string') {
      return <span className="text-base">{icon}</span>;
    }
    const Icon = icon;
    return <Icon width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />;
  };

  // If there's a rightElement (like a Toggle), render as div without click handler
  if (rightElement) {
    return (
      <div
        className={`w-full flex items-center justify-between px-3 sm:px-4 py-2.5 sm:py-3.5 rounded-xl transition-all border border-transparent hover:bg-gray-50`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center flex-shrink-0 bg-gray-100 text-gray-500">
            {renderIcon()}
          </span>
          <div className="text-left min-w-0">
            <span className="block text-xs sm:text-sm font-medium truncate text-gray-700">{label}</span>
            {desc && <span className="block text-[10px] sm:text-xs text-gray-400 truncate">{desc}</span>}
          </div>
        </div>
        {rightElement}
      </div>
    );
  }

  // If no rightElement, render as clickable button
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center justify-between px-3 sm:px-4 py-2.5 sm:py-3.5 rounded-xl transition-all ${
        danger ? 'hover:bg-red-50' : 'hover:bg-gray-50 hover:border-gold-200'
      } ${!onClick ? 'cursor-default' : ''} border border-transparent`}
      disabled={!onClick}
    >
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <span className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${danger ? 'bg-red-50 text-red-500' : 'bg-gray-100 text-gray-500'}`}>
          {renderIcon()}
        </span>
        <div className="text-left min-w-0">
          <span className={`block text-xs sm:text-sm font-medium truncate ${danger ? 'text-red-600' : 'text-gray-700'}`}>{label}</span>
          {desc && <span className="block text-[10px] sm:text-xs text-gray-400 truncate">{desc}</span>}
        </div>
      </div>
      <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
        {value && <span className="text-xs sm:text-sm font-semibold text-gray-500">{value}</span>}
        {onClick && <IconChevronRight width={13} height={13} className="sm:w-[15px] sm:h-[15px] text-gray-300" />}
      </div>
    </button>
  );
};

// ============================================
// ✅ FIXED: TOGGLE with RTL support
// ============================================
const Toggle = ({ checked, onChange }: { checked: boolean; onChange: () => void }) => {
  const { dir } = useI18n();
  const isRTL = dir === 'rtl';
  
  return (
    <label className="relative inline-flex items-center cursor-pointer" onClick={(e) => e.stopPropagation()}>
      <input type="checkbox" checked={checked} onChange={onChange} className="sr-only peer" />
      <div className={`toggle ${checked ? '!bg-gradient-to-r from-gold-500 to-gold-600' : ''}`}>
        <div 
          className={`toggle-knob !mt-0.5 transition-transform duration-200 ${
            checked 
              ? isRTL ? '-translate-x-5' : 'translate-x-5' 
              : 'translate-x-0.5'
          }`} 
        />
      </div>
    </label>
  );
};

// ============================================
// EDIT MODAL
// ============================================
const EditModal = ({ visible, onClose, onSave, title, value, onChange, multiline = false }: any) => {
  const { t } = useI18n();
  if (!visible) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md p-4 sm:p-6">
        <div className="flex items-center justify-between mb-4 sm:mb-5">
          <h3 className="section-title !text-lg sm:!text-xl">{title}</h3>
          <button onClick={onClose} aria-label={t('common.close')} className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          </button>
        </div>
        {multiline ? (
          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="input resize-none h-24 sm:h-28 !text-sm"
            placeholder={t('common.enterValue')}
          />
        ) : (
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="input !text-sm"
            placeholder={t('common.enterValue')}
            autoFocus
          />
        )}
        <div className="flex gap-3 mt-4 sm:mt-5">
          <button onClick={onClose} className="btn-secondary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('common.cancel')}</button>
          <button onClick={onSave} className="btn-primary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('common.save')}</button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// CREDIBILITY RULE MODAL
// ============================================
const CredibilityRuleModal = ({ visible, onClose, onSave, title, value, label, unit = 'pts' }: any) => {
  const { t } = useI18n();
  const [inputValue, setInputValue] = useState(value?.toString() || '0');

  useEffect(() => {
    setInputValue(value?.toString() || '0');
  }, [value]);

  if (!visible) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-sm p-4 sm:p-6">
        <div className="text-center">
          <span className="empty-icon w-12 h-12 sm:w-16 sm:h-16">
            <IconShield width={20} height={20} className="sm:w-[24px] sm:h-[24px]" />
          </span>
          <h3 className="section-title !text-lg sm:!text-xl">{title}</h3>
          <p className="text-xs sm:text-sm text-gray-500 mt-1">{t('owner.settings.enterValueFor', { label: label.toLowerCase() })}</p>
        </div>
        <div className="flex items-center justify-center gap-3 mt-4 sm:mt-5">
          <input
            type="number"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            className="input !w-28 sm:!w-32 !text-xl sm:!text-2xl !text-center !py-2 sm:!py-2.5"
            autoFocus
          />
          <span className="text-base sm:text-lg text-gray-500 font-medium">{unit}</span>
        </div>
        <div className="flex gap-3 mt-4 sm:mt-6">
          <button onClick={onClose} className="btn-secondary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('common.cancel')}</button>
          <button onClick={() => onSave(parseInt(inputValue) || 0)} className="btn-primary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('common.save')}</button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// WORKING HOURS MODAL
// ============================================
const WorkingHoursModal = ({ visible, onClose, onSave, hours }: any) => {
  const { t } = useI18n();
  const [localHours, setLocalHours] = useState(hours);

  useEffect(() => {
    if (hours) setLocalHours(hours);
  }, [hours]);

  if (!visible) return null;

  const dayNames: Record<string, string> = {
    monday: t('owner.days.monday'),
    tuesday: t('owner.days.tuesday'),
    wednesday: t('owner.days.wednesday'),
    thursday: t('owner.days.thursday'),
    friday: t('owner.days.friday'),
    saturday: t('owner.days.saturday'),
    sunday: t('owner.days.sunday'),
  };

  const handleToggle = (day: string) => {
    setLocalHours((prev: any) => ({
      ...prev,
      [day]: { ...prev[day], enabled: !prev[day].enabled },
    }));
  };

  const handleTimeChange = (day: string, field: string, value: string) => {
    setLocalHours((prev: any) => ({
      ...prev,
      [day]: { ...prev[day], [field]: value },
    }));
  };

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md p-4 sm:p-6">
        <div className="flex items-center justify-between mb-3 sm:mb-4">
          <div>
            <h3 className="section-title !text-lg sm:!text-xl">{t('owner.settings.workingHours')}</h3>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5">{t('owner.settings.hoursSub')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          </button>
        </div>

        <div className="space-y-1.5 sm:space-y-2">
          {Object.keys(localHours).map((day) => (
            <div key={day} className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 py-2 sm:py-3 px-2 sm:px-3 rounded-xl bg-gray-50">
              <div className="flex items-center gap-2 sm:gap-3 w-full sm:w-auto shrink-0">
                <div className="w-16 sm:w-20">
                  <span className={`text-[10px] sm:text-sm font-medium ${localHours[day].enabled ? 'text-gray-900' : 'text-gray-400'}`}>
                    {dayNames[day]}
                  </span>
                </div>
                <Toggle checked={localHours[day].enabled} onChange={() => handleToggle(day)} />
              </div>
              {localHours[day].enabled && (
                <div className="flex items-center gap-1.5 sm:gap-2 w-full sm:flex-1 sm:ml-auto">
                  <input
                    type="time"
                    value={localHours[day].open}
                    onChange={(e) => handleTimeChange(day, 'open', e.target.value)}
                    aria-label={`${dayNames[day]} open`}
                    className="input !py-1.5 !px-2 !text-xs sm:!text-sm flex-1 min-w-0"
                  />
                  <span className="text-gray-400 text-[10px] sm:text-sm shrink-0" aria-hidden="true">—</span>
                  <input
                    type="time"
                    value={localHours[day].close}
                    onChange={(e) => handleTimeChange(day, 'close', e.target.value)}
                    aria-label={`${dayNames[day]} close`}
                    className="input !py-1.5 !px-2 !text-xs sm:!text-sm flex-1 min-w-0"
                  />
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="flex gap-3 mt-4 sm:mt-6">
          <button onClick={onClose} className="btn-secondary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('common.cancel')}</button>
          <button onClick={() => onSave(localHours)} className="btn-primary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('owner.settings.saveHours')}</button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// LOYALTY REWARD CARD
// ============================================
const LoyaltyRewardCard = ({ reward, onEdit, onToggle }: { reward: LoyaltyReward; onEdit: (reward: LoyaltyReward) => void; onToggle: (reward: LoyaltyReward) => void }) => {
  const { t } = useI18n();
  const getTypeIcon = (type: string) => {
    switch (type) {
      case 'discount': return '💰';
      case 'free_service': return '🎁';
      case 'gift': return '🎀';
      default: return '🎯';
    }
  };

  const getTypeLabel = (type: string) => {
    switch (type) {
      case 'discount': return t('owner.settings.typeDiscount');
      case 'free_service': return t('owner.settings.typeFreeService');
      case 'gift': return t('owner.settings.typeGift');
      default: return t('owner.settings.typeReward');
    }
  };

  return (
    <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 p-3 sm:p-4 bg-gray-50 rounded-2xl border border-gray-100 ${!reward.is_active ? 'opacity-60' : ''}`}>
      <div className="flex items-center gap-2 sm:gap-3">
        <span className="w-9 h-9 sm:w-11 sm:h-11 rounded-xl bg-white border border-gray-200 flex items-center justify-center text-lg sm:text-xl">
          {getTypeIcon(reward.reward_type)}
        </span>
        <div>
          <p className="font-bold text-gray-900 text-sm sm:text-base">{getRewardName(reward, t)}</p>
          <p className="text-[10px] sm:text-xs text-gray-500 mt-0.5">{getRewardDescription(reward, t) || t('owner.settings.noDescription')}</p>
          <span className="text-[8px] sm:text-[10px] text-gray-400 uppercase tracking-wider font-semibold">{getTypeLabel(reward.reward_type)}</span>
        </div>
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2.5">
        <span className="text-xs sm:text-sm font-bold text-amber-600 whitespace-nowrap">{reward.points_required} {t('common.pts')}</span>
        <button
          onClick={() => onToggle(reward)}
          className={`px-2 sm:px-3 py-1 sm:py-1.5 text-[8px] sm:text-xs font-semibold rounded-lg transition-colors ${reward.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-200 text-gray-500'}`}
        >
          {reward.is_active ? t('owner.settings.active') : t('owner.settings.inactive')}
        </button>
        <button
          onClick={() => onEdit(reward)}
          className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg bg-gold-100 text-gold-700 hover:bg-gold-200 transition-colors"
          title={t('common.edit')}
        >
          <IconPencil width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
        </button>
      </div>
    </div>
  );
};

// ============================================
// LOYALTY REWARD MODAL
// ============================================
const LoyaltyRewardModal = ({ visible, onClose, onSave, onDelete, reward, isEditing, loading }: any) => {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [pointsRequired, setPointsRequired] = useState('');
  const [type, setType] = useState('free_service');
  const [value, setValue] = useState('');
  const [isActive, setIsActive] = useState(true);
  // Field validation used to be blocking browser alerts; an inline message
  // keeps the entered reward on screen and stays translated.
  const [formError, setFormError] = useState('');
  // window.confirm() replacement for deleting this reward.
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setFormError('');
    if (reward) {
      setName(reward.name || '');
      setDescription(reward.description || '');
      setPointsRequired(reward.points_required?.toString() || '');
      setType(reward.reward_type || 'free_service');
      setValue(reward.value || '');
      setIsActive(reward.is_active !== false);
    } else {
      setName('');
      setDescription('');
      setPointsRequired('');
      setType('free_service');
      setValue('');
      setIsActive(true);
    }
  }, [reward, visible]);

  if (!visible) return null;

  const rewardTypes = [
    { key: 'free_service', label: t('owner.settings.freeService') },
    { key: 'discount', label: t('owner.settings.discount') },
    { key: 'gift', label: t('owner.settings.gift') },
  ];

  const handleSave = () => {
    setFormError('');
    if (!name.trim()) {
      setFormError(t('owner.settings.rewardNameRequired'));
      return;
    }
    if (!pointsRequired || parseInt(pointsRequired) <= 0) {
      setFormError(t('owner.settings.validPointsRequired'));
      return;
    }
    onSave({
      name: name.trim(),
      description: description.trim(),
      points_required: parseInt(pointsRequired),
      // `reward_type` is what both the API and the database expect.
      reward_type: type,
      value: value.trim(),
      is_active: isActive,
    });
  };

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md p-4 sm:p-6">
        <div className="flex items-center justify-between mb-4 sm:mb-5">
          <div>
            <h3 className="section-title !text-lg sm:!text-xl">{isEditing ? t('owner.settings.editReward') : t('owner.settings.createReward')}</h3>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5">{t('owner.settings.rewardSub')}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors">
            <IconX width={14} height={14} className="sm:w-[16px] sm:h-[16px]" />
          </button>
        </div>

        <div className="space-y-3 sm:space-y-4">
          <div>
            <label className="label text-[10px] sm:text-xs">{t('owner.settings.rewardName')}</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('owner.settings.rewardNamePh')} className="input !text-sm" />
          </div>
          <div>
            <label className="label text-[10px] sm:text-xs">{t('owner.settings.description')}</label>
            <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('owner.settings.descriptionPh')} className="input !text-sm" />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-4">
            <div>
              <label className="label text-[10px] sm:text-xs">{t('owner.settings.pointsRequired')}</label>
              <input type="number" value={pointsRequired} onChange={(e) => setPointsRequired(e.target.value)} placeholder="50" className="input !text-sm" />
            </div>
            <div>
              <label className="label text-[10px] sm:text-xs">{t('owner.settings.valueOpt')}</label>
              <input type="text" value={value} onChange={(e) => setValue(e.target.value)} placeholder={t('owner.settings.valuePh')} className="input !text-sm" />
            </div>
          </div>
          <div>
            <label className="label text-[10px] sm:text-xs">{t('owner.settings.rewardType')}</label>
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
              {rewardTypes.map((rt) => (
                <button
                  key={rt.key}
                  onClick={() => setType(rt.key)}
                  className={`py-2 sm:py-2.5 rounded-xl text-[10px] sm:text-sm font-medium transition-all ${
                    type === rt.key
                      ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-sm'
                      : 'bg-gray-50 text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {rt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between px-1">
            <span className="text-xs sm:text-sm font-medium text-gray-700">{t('owner.settings.active')}</span>
            <Toggle checked={isActive} onChange={() => setIsActive(!isActive)} />
          </div>
        </div>

        {formError && (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-400/25 dark:bg-rose-950/60 dark:text-rose-100"
          >
            {formError}
          </p>
        )}

        <ConfirmDialog
          open={confirmDelete}
          danger
          title={t('owner.settings.delete')}
          message={t('owner.settings.deleteRewardConfirm')}
          busy={loading}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => onDelete(reward.id)}
        />

        <div className="flex gap-3 mt-4 sm:mt-6">
          {isEditing && (
            <button onClick={() => setConfirmDelete(true)} disabled={loading} className="btn-danger flex-1 !py-2 sm:!py-2.5 !text-sm disabled:opacity-60">
              <IconTrash width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
              {loading ? t('common.saving') : t('owner.settings.delete')}
            </button>
          )}
          <button onClick={onClose} className="btn-secondary flex-1 !py-2 sm:!py-2.5 !text-sm">{t('common.cancel')}</button>
          <button onClick={handleSave} disabled={loading} className="btn-primary flex-1 !py-2 sm:!py-2.5 !text-sm">
            {loading ? t('common.saving') : (isEditing ? t('owner.settings.update') : t('owner.settings.create'))}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================
// ACCOUNT DELETION REQUEST MODAL
// ============================================
//
// This console used to offer a "Delete Account" button that called
// `DELETE /api/v1/users/<your own id>`. That request could never succeed: the
// route refuses self-deletion outright ('You cannot delete your own account'),
// and refuses owner accounts for anyone else too ('Cannot delete owner
// accounts'). Worse, had it succeeded it would have deleted the shop's root
// account while leaving its barbers, clients, services and appointment history
// behind — with no way to re-provision it, since owner registration is
// restricted.
//
// So the console now agrees with the policy instead of contradicting it: it
// explains why the account can't be closed from here, and hands the owner a
// real, prefilled request to whoever deployed the app. No write is attempted,
// so no write feedback is needed.
const DeleteRequestModal = ({ visible, onClose, accountEmail }: any) => {
  const { t } = useI18n();

  if (!visible) return null;

  const mailto =
    `mailto:${BRAND.supportEmail}` +
    `?subject=${encodeURIComponent(t('owner.settings.deletionMailSubject', { shop: BRAND.name }))}` +
    `&body=${encodeURIComponent(t('owner.settings.deletionMailBody', { email: accountEmail }))}`;

  return (
    <div className="modal-overlay">
      <div className="modal-panel !max-w-md p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-red-50 text-red-500 flex items-center justify-center flex-shrink-0">
              <IconTrash width={16} height={16} />
            </span>
            <div className="min-w-0">
              <h3 className="section-title !text-lg sm:!text-xl">{t('owner.settings.requestDeletion')}</h3>
              <p className="text-[10px] sm:text-xs text-gray-400 mt-0.5">{t('owner.settings.requestDeletionSub')}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t('common.close')}
            className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors flex-shrink-0"
          >
            <IconX width={14} height={14} />
          </button>
        </div>

        <p className="mt-4 text-xs sm:text-sm leading-relaxed text-gray-600 dark:text-gray-300">
          {t('owner.settings.requestDeletionBody')}
        </p>

        <div className="mt-4 rounded-2xl bg-gray-50 border border-gray-100 px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wider font-semibold text-gray-400">
            {t('owner.settings.deletionSendTo')}
          </p>
          <p className="mt-0.5 text-xs sm:text-sm font-medium text-gray-800 break-all">
            {BRAND.supportEmail}
          </p>
        </div>

        <div className="flex gap-3 mt-4 sm:mt-6">
          <button onClick={onClose} className="btn-secondary flex-1 !py-2 sm:!py-2.5 !text-sm">
            {t('common.cancel')}
          </button>
          <a
            href={mailto}
            className="btn-primary flex-1 !py-2 sm:!py-2.5 !text-sm justify-center"
          >
            {t('owner.settings.deletionOpenMail')}
          </a>
        </div>
      </div>
    </div>
  );
};

// ============================================
// MAIN COMPONENT
// ============================================
export default function OwnerSettingsPage() {
  const router = useRouter();
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [owner, setOwner] = useState<any>(null);

  const [shop, setShop] = useState<ShopSettings>({
    name: '',
    address: '',
    phone: '',
    email: '',
    workingHours: {
      monday: { enabled: true, open: '09:00', close: '18:00' },
      tuesday: { enabled: true, open: '09:00', close: '18:00' },
      wednesday: { enabled: true, open: '09:00', close: '18:00' },
      thursday: { enabled: true, open: '09:00', close: '18:00' },
      friday: { enabled: true, open: '09:00', close: '18:00' },
      saturday: { enabled: true, open: '09:00', close: '14:00' },
      sunday: { enabled: false, open: '00:00', close: '00:00' },
    },
  });

  const [rules, setRules] = useState<CredibilityRules>({
    showUpBonus: 5,
    noShowPenalty: 15,
    streakBonus: 10,
    minCredibility: 30,
    lateCancellationPenalty: 8,
    freeCancellationThreshold: 100,
  });

  const [loyaltyEnabled, setLoyaltyEnabled] = useState(true);
  const [rewards, setRewards] = useState<LoyaltyReward[]>([]);

  const [editModal, setEditModal] = useState({ visible: false, field: '', value: '' });
  const [hoursModal, setHoursModal] = useState({ visible: false });
  const [credibilityModal, setCredibilityModal] = useState({ visible: false, field: '', title: '', value: 0, label: '', unit: 'pts' });
  const [rewardModalVisible, setRewardModalVisible] = useState(false);
  // Replaces the old "Delete Account" button, which called an API that cannot
  // delete an owner account (or any self-deletion).
  const [deleteRequestVisible, setDeleteRequestVisible] = useState(false);
  const [editingReward, setEditingReward] = useState<LoyaltyReward | null>(null);
  const [rewardLoading, setRewardLoading] = useState(false);

  const getToken = () => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('token') || '';
    }
    return '';
  };

  const fetchSettings = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return;
      }

      const profileRes = await fetchWithRetry(`${API_URL}/api/v1/auth/me`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const profileData = await profileRes.json();
      if (profileData.success) {
        setOwner(profileData.data);
      }

      const shopRes = await fetchWithRetry(`${API_URL}/api/v1/shop/settings`);
      const shopData = await shopRes.json();
      if (shopData.success) {
        setShop({
          name: shopData.data.shop_name || t('owner.settings.defaultShopName'),
          address: shopData.data.address || '',
          phone: shopData.data.phone || '',
          email: shopData.data.email || '',
          workingHours: shopData.data.working_hours || {
            monday: { enabled: true, open: '09:00', close: '18:00' },
            tuesday: { enabled: true, open: '09:00', close: '18:00' },
            wednesday: { enabled: true, open: '09:00', close: '18:00' },
            thursday: { enabled: true, open: '09:00', close: '18:00' },
            friday: { enabled: true, open: '09:00', close: '18:00' },
            saturday: { enabled: true, open: '09:00', close: '14:00' },
            sunday: { enabled: false, open: '00:00', close: '00:00' },
          },
        });
        setLoyaltyEnabled(shopData.data.loyalty_enabled !== undefined ? shopData.data.loyalty_enabled : true);
      }

      const rulesRes = await fetchWithRetry(`${API_URL}/api/v1/owner/credibility/rules`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const rulesData = await rulesRes.json();
      if (rulesData.success) {
        setRules({
          showUpBonus: rulesData.data.show_up_bonus || 5,
          noShowPenalty: rulesData.data.no_show_penalty || 15,
          streakBonus: rulesData.data.streak_bonus || 10,
          minCredibility: rulesData.data.min_credibility || 30,
          lateCancellationPenalty: rulesData.data.late_cancellation_penalty || 8,
          freeCancellationThreshold: rulesData.data.free_cancellation_threshold || 100,
        });
      }

      const rewardsRes = await fetchWithRetry(`${API_URL}/api/v1/loyalty/rewards`);
      const rewardsData = await rewardsRes.json();
      if (rewardsData.success) {
        setRewards(rewardsData.data || []);
      }
    } catch (error) {
      console.error('Error fetching settings:', error);
    } finally {
      setLoading(false);
    }
  }, [router, t]);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  const handleAvatarUploadSuccess = (avatarUrl: string) => {
    setOwner((prev: any) => ({ ...prev, avatar_url: avatarUrl }));
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      const user = JSON.parse(storedUser);
      user.avatar_url = avatarUrl;
      localStorage.setItem('user', JSON.stringify(user));
    }
    fetchSettings();
  };

  const handleAvatarDeleteSuccess = () => {
    setOwner((prev: any) => ({ ...prev, avatar_url: null }));
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      const user = JSON.parse(storedUser);
      user.avatar_url = null;
      localStorage.setItem('user', JSON.stringify(user));
    }
    fetchSettings();
  };

  const handleEdit = (field: string, currentValue: any) => {
    setEditModal({ visible: true, field, value: currentValue || '' });
  };

  const handleSaveEdit = async () => {
    const { field, value } = editModal;
    const updateData: any = { ...shop };
    if (field === 'name') updateData.name = value;
    else if (field === 'address') updateData.address = value;
    else if (field === 'phone') updateData.phone = value;
    else if (field === 'email') updateData.email = value;

    const token = localStorage.getItem('token');
    // The retry re-runs this whole action, not just the request: repeating
    // only the network call would leave the modal showing the stale value.
    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.saveSettings',
        () =>
          fetch(`${API_URL}/api/v1/shop/settings`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
              shop_name: updateData.name,
              address: updateData.address,
              phone: updateData.phone,
              email: updateData.email,
            }),
          }),
        { retry: () => attempt() }
      );

      // On failure the modal stays open with the typed value intact, so the
      // operator can retry it — the old alert threw the edit away.
      if (!ok) return;

      setShop(updateData);
      setEditModal({ visible: false, field: '', value: '' });
    };

    await attempt();
  };

  const handleSaveWorkingHours = async (hours: any) => {
    const token = localStorage.getItem('token');
    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.saveHours',
        () =>
          fetch(`${API_URL}/api/v1/shop/settings`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ working_hours: hours }),
          }),
        { retry: () => attempt() }
      );

      if (!ok) return;

      setShop(prev => ({ ...prev, workingHours: hours }));
      setHoursModal({ visible: false });
    };

    await attempt();
  };

  const handleCredibilityRule = (field: string, title: string, value: number, label: string, unit: string = 'pts') => {
    setCredibilityModal({ visible: true, field, title, value: value || 0, label, unit });
  };

  const handleSaveCredibilityRule = async (newValue: number) => {
    const { field } = credibilityModal;
    const updates = { ...rules, [field]: newValue };

    const token = localStorage.getItem('token');
    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.saveRules',
        () =>
          fetch(`${API_URL}/api/v1/owner/credibility/rules`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
              show_up_bonus: updates.showUpBonus,
              no_show_penalty: updates.noShowPenalty,
              streak_bonus: updates.streakBonus,
              min_credibility: updates.minCredibility,
              late_cancellation_penalty: updates.lateCancellationPenalty,
              free_cancellation_threshold: updates.freeCancellationThreshold,
            }),
          }),
        { retry: () => attempt() }
      );

      if (!ok) return;

      setRules(updates);
      setCredibilityModal({ visible: false, field: '', title: '', value: 0, label: '', unit: 'pts' });
    };

    await attempt();
  };

  const handleLoyaltyToggle = async (value: boolean) => {
    setLoyaltyEnabled(value);
    const token = localStorage.getItem('token');
    // The retry re-runs the whole toggle so the optimistic switch and the
    // server agree again once it lands.
    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.saveLoyalty',
        () =>
          fetch(`${API_URL}/api/v1/shop/settings`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ loyalty_enabled: value }),
          }),
        // The switch has already moved, so a "Saved" card would be noise — but
        // a failure still speaks, and the switch goes back to where it was.
        { silentSuccess: true, retry: () => attempt() }
      );

      // Never leave the switch claiming a setting the server doesn't have.
      if (!ok) setLoyaltyEnabled(!value);
    };

    await attempt();
  };

  const handleCreateReward = async (payload: any) => {
    setRewardLoading(true);
    const token = localStorage.getItem('token');
    // The retry re-runs the whole action (including the list update and the
    // dialog close), not just the request.
    const attempt = async () => {
      const { ok, data: result } = await writeRequest(
        'write.act.createReward',
        () =>
          fetch(`${API_URL}/api/v1/loyalty/rewards`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
          }),
        { retry: () => attempt() }
      );

      setRewardLoading(false);
      // A refused creation must not add a row or close the dialog: without
      // this, `result.data` is the error body and the list gains a phantom
      // reward while the modal reports success-by-closing.
      if (!ok) return;

      setRewards(prev => [...prev, result.data]);
      setRewardModalVisible(false);
      setEditingReward(null);
    };

    await attempt();
  };

  const handleUpdateReward = async (payload: any) => {
    setRewardLoading(true);
    const token = localStorage.getItem('token');
    const attempt = async () => {
      const { ok, data: result } = await writeRequest(
        'write.act.updateReward',
        () =>
          fetch(`${API_URL}/api/v1/loyalty/rewards/${editingReward?.id}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
          }),
        { retry: () => attempt() }
      );

      setRewardLoading(false);
      if (!ok) return;

      setRewards(prev => prev.map((r: any) => r.id === editingReward?.id ? result.data : r));
      setRewardModalVisible(false);
      setEditingReward(null);
    };

    await attempt();
  };

  // The confirmation is in the reward modal (see LoyaltyRewardModal); this is
  // the write it runs.
  const handleDeleteReward = async (id: string) => {
    const token = localStorage.getItem('token');
    const attempt = async () => {
      setRewardLoading(true);
      const { ok } = await writeRequest(
        'write.act.deleteReward',
        () =>
          fetch(`${API_URL}/api/v1/loyalty/rewards/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` },
          }),
        { retry: () => attempt() }
      );
      setRewardLoading(false);

      // This used to ignore the response entirely and announce success even
      // when the server had stored nothing — the reward stayed in the database
      // while the list claimed it was gone.
      if (!ok) return;

      setRewards(prev => prev.filter((r: any) => r.id !== id));
      setRewardModalVisible(false);
      setEditingReward(null);
    };

    await attempt();
  };

  const handleToggleReward = async (reward: LoyaltyReward) => {
    const newStatus = !reward.is_active;
    const token = localStorage.getItem('token');
    const attempt = async () => {
      const { ok } = await writeRequest(
        'write.act.updateReward',
        () =>
          fetch(`${API_URL}/api/v1/loyalty/rewards/${reward.id}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ is_active: newStatus }),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );

      if (!ok) return;

      setRewards(prev => prev.map((r: any) =>
        r.id === reward.id ? { ...r, is_active: newStatus } : r
      ));
    };

    await attempt();
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('owner.settings.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="animate-fade-up">
        <h2 className="page-title text-xl sm:text-2xl md:text-3xl">{t('owner.settings.title')}</h2>
        <p className="page-subtitle text-xs sm:text-sm">{t('owner.settings.subtitle')}</p>
      </div>

      {/* Owner Profile — full-width banner so the identity details can breathe */}
      <SettingsSection title={t('owner.settings.ownerProfile')} icon={IconSettings}>
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6 p-3 sm:p-4">
          <AvatarUpload
            currentAvatar={owner?.avatar_url}
            userName={owner?.name}
            onUploadSuccess={handleAvatarUploadSuccess}
            onDeleteSuccess={handleAvatarDeleteSuccess}
            size="large"
            token={getToken()}
          />
          <div className="grid flex-1 min-w-0 grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-6">
            <div className="min-w-0">
              <p className="label mb-0.5">{t('owner.settings.owner')}</p>
              <p className="text-sm font-semibold text-gray-900 truncate">
                {owner?.name || t('owner.settings.owner')}
              </p>
            </div>
            <div className="min-w-0">
              <p className="label mb-0.5">{t('owner.settings.email')}</p>
              <p className="text-sm font-medium text-gray-600 truncate">{owner?.email || '—'}</p>
            </div>
            <div className="min-w-0">
              <p className="label mb-0.5">{t('owner.settings.phone')}</p>
              <p className="text-sm font-medium text-gray-600 truncate">{owner?.phone || '—'}</p>
            </div>
          </div>
        </div>
      </SettingsSection>

      {/* Shop + Credibility share one row on wide screens.
          `items-start` keeps each card at its natural height — stretching them
          would leave a bordered void under the shorter one. */}
      <div className="grid grid-cols-1 items-start gap-4 sm:gap-6 xl:grid-cols-2">
      {/* Shop */}
      <SettingsSection title={t('owner.settings.shop')} icon={IconStore}>
        <div className="space-y-0.5 sm:space-y-1">
          <SettingsItem icon="✂️" label={t('owner.settings.shopName')} value={shop.name} onClick={() => handleEdit('name', shop.name)} />
          <SettingsItem icon="📍" label={t('owner.settings.address')} value={shop.address} onClick={() => handleEdit('address', shop.address)} />
          <SettingsItem icon="📞" label={t('owner.settings.phone')} value={shop.phone} onClick={() => handleEdit('phone', shop.phone)} />
          <SettingsItem icon="✉️" label={t('owner.settings.email')} value={shop.email} onClick={() => handleEdit('email', shop.email)} />
          <SettingsItem icon={IconClock} label={t('owner.settings.workingHours')} desc={t('owner.settings.hoursDesc')} onClick={() => setHoursModal({ visible: true })} />
        </div>
      </SettingsSection>

      {/* Credibility Rules */}
      <SettingsSection title={t('owner.settings.credibilityRules')} icon={IconShield}>
        <div className="space-y-0.5 sm:space-y-1">
          <SettingsItem icon="👍" label={t('owner.settings.showUpBonus')} value={`+${rules.showUpBonus} ${t('common.pts')}`} desc={t('owner.settings.showUpBonusDesc')} onClick={() => handleCredibilityRule('showUpBonus', t('owner.settings.showUpBonus'), rules.showUpBonus, t('owner.settings.showUpBonusDesc'))} />
          <SettingsItem icon="👎" label={t('owner.settings.noShowPenalty')} value={`-${rules.noShowPenalty} ${t('common.pts')}`} desc={t('owner.settings.noShowPenaltyDesc')} onClick={() => handleCredibilityRule('noShowPenalty', t('owner.settings.noShowPenalty'), rules.noShowPenalty, t('owner.settings.noShowPenaltyDesc'))} />
          <SettingsItem icon="⏰" label={t('owner.settings.lateCancellation')} value={`-${rules.lateCancellationPenalty} ${t('common.pts')}`} desc={t('owner.settings.lateCancellationDesc')} onClick={() => handleCredibilityRule('lateCancellationPenalty', t('owner.settings.lateCancellation'), rules.lateCancellationPenalty, t('owner.settings.lateCancellationDesc'))} />
          <SettingsItem icon="🔥" label={t('owner.settings.streakBonus')} value={`+${rules.streakBonus} ${t('common.pts')}`} desc={t('owner.settings.streakBonusDesc')} onClick={() => handleCredibilityRule('streakBonus', t('owner.settings.streakBonus'), rules.streakBonus, t('owner.settings.streakBonusDesc'))} />
          <SettingsItem icon="🛡️" label={t('owner.settings.minCredibility')} value={`${rules.minCredibility}%`} desc={t('owner.settings.minCredibilityDesc')} onClick={() => handleCredibilityRule('minCredibility', t('owner.settings.minCredibility'), rules.minCredibility, t('owner.settings.minCredibilityDesc'), '%')} />
          <SettingsItem icon="🎫" label={t('owner.settings.freeCancellation')} value={`${rules.freeCancellationThreshold}%`} desc={t('owner.settings.freeCancellationDesc')} onClick={() => handleCredibilityRule('freeCancellationThreshold', t('owner.settings.freeCancellation'), rules.freeCancellationThreshold, t('owner.settings.freeCancellationDesc'), '%')} />
        </div>
      </SettingsSection>
      </div>

      {/* Loyalty Rewards */}
      <SettingsSection title={t('owner.settings.loyaltyRewards')} icon={IconGift}>
        <div className="space-y-0.5 sm:space-y-1">
          <SettingsItem
            icon={IconSettings}
            label={t('owner.settings.enableLoyalty')}
            desc={t('owner.settings.loyaltyDesc')}
            rightElement={<Toggle checked={loyaltyEnabled} onChange={() => handleLoyaltyToggle(!loyaltyEnabled)} />}
          />

          <div className="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-3">
            <span className="text-xs sm:text-sm text-gray-500 font-medium">{counted(t, 'owner.settings.rewardsCount', rewards.length)}</span>
            <button
              onClick={() => {
                setEditingReward(null);
                setRewardModalVisible(true);
              }}
              className="btn-primary !px-3 sm:!px-4 !py-1.5 sm:!py-2 !text-xs sm:!text-sm"
            >
              <IconPlus width={12} height={12} className="sm:w-[14px] sm:h-[14px]" />
              {t('owner.settings.addReward')}
            </button>
          </div>

          {rewards.length > 0 ? (
            <div className="grid grid-cols-1 gap-1.5 px-0.5 sm:grid-cols-2 sm:gap-2 sm:px-1 2xl:grid-cols-3">
              {rewards.map((reward) => (
                <LoyaltyRewardCard
                  key={reward.id}
                  reward={reward}
                  onEdit={(r: LoyaltyReward) => {
                    setEditingReward(r);
                    setRewardModalVisible(true);
                  }}
                  onToggle={handleToggleReward}
                />
              ))}
            </div>
          ) : (
            <div className="text-center py-6 sm:py-8 text-gray-500">
              <span className="empty-icon w-12 h-12 sm:w-16 sm:h-16">
                <IconGift width={20} height={20} className="sm:w-[24px] sm:h-[24px]" />
              </span>
              <p className="text-xs sm:text-sm font-medium">{t('owner.settings.noRewards')}</p>
              <p className="text-[10px] sm:text-xs text-gray-400 mt-1">{t('owner.settings.noRewardsSub')}</p>
            </div>
          )}
        </div>
      </SettingsSection>

      {/* Danger Zone */}
      <SettingsSection title={t('owner.settings.dangerZone')} icon={IconAlert}>
        <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2 sm:gap-1">
          <SettingsItem
            icon={IconLogout}
            label={t('common.logout')}
            danger
            onClick={() => {
              localStorage.removeItem('token');
              clearSessionCookie();
              localStorage.removeItem('user');
              localStorage.removeItem('rememberMe');
              router.push('/');
            }}
          />
          <SettingsItem
            icon={IconTrash}
            label={t('owner.settings.requestDeletion')}
            desc={t('owner.settings.requestDeletionDesc')}
            danger
            onClick={() => setDeleteRequestVisible(true)}
          />
        </div>
      </SettingsSection>

      {/* Modals */}
      <EditModal
        visible={editModal.visible}
        onClose={() => setEditModal({ visible: false, field: '', value: '' })}
        onSave={handleSaveEdit}
        title={t('owner.settings.editField', { field: t('owner.settings.' + (editModal.field === 'name' ? 'shopName' : editModal.field)) })}
        value={editModal.value}
        onChange={(v: string) => setEditModal(prev => ({ ...prev, value: v }))}
        multiline={editModal.field === 'address'}
      />

      <WorkingHoursModal
        visible={hoursModal.visible}
        onClose={() => setHoursModal({ visible: false })}
        onSave={handleSaveWorkingHours}
        hours={shop.workingHours}
      />

      <CredibilityRuleModal
        visible={credibilityModal.visible}
        onClose={() => setCredibilityModal({ visible: false, field: '', title: '', value: 0, label: '', unit: 'pts' })}
        onSave={handleSaveCredibilityRule}
        title={credibilityModal.title}
        value={credibilityModal.value}
        label={credibilityModal.label}
        unit={credibilityModal.unit}
      />

      <DeleteRequestModal
        visible={deleteRequestVisible}
        onClose={() => setDeleteRequestVisible(false)}
        accountEmail={owner?.email || ''}
      />

      <LoyaltyRewardModal
        visible={rewardModalVisible}
        onClose={() => {
          setRewardModalVisible(false);
          setEditingReward(null);
        }}
        onSave={editingReward ? handleUpdateReward : handleCreateReward}
        onDelete={handleDeleteReward}
        reward={editingReward}
        isEditing={!!editingReward}
        loading={rewardLoading}
      />
    </div>
  );
}