// frontend/src/app/barber/settings/page.tsx
// Barber Settings — Premium dual-theme design matching dashboard

'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTheme } from '@/lib/theme';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { formatDuration } from '@/lib/duration';
import AvatarUpload from '@/components/AvatarUpload';
import ConfirmDialog from '@/components/ConfirmDialog';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
import { writeRequest } from '@/lib/writeFeedback';
import {
  IconUser,
  IconLock,
  IconScissors,
  IconClock,
  IconPlus,
  IconPencil,
  IconTrash,
  IconX,
  IconCheck,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ── Dark theme palette ─────────────────────────────────────
const dark = {
  bg: '#0a0908',
  card: 'linear-gradient(160deg, rgba(33,26,23,0.97), rgba(21,16,15,0.99))',
  cardBorder: 'rgba(200,50,92,0.2)',
  cardHoverBorder: 'rgba(200,50,92,0.35)',
  surface: '#171210',
  surfaceAlt: '#120e0c',
  text: '#fff5e1',
  textSecondary: '#d8cabb',
  textMuted: '#8a7a6a',
  accent: '#c8325c',
  accentLight: '#e2708a',
  accentDark: '#a8123a',
  accentSubtle: 'rgba(200,50,92,0.08)',
  accentBorder: 'rgba(200,50,92,0.18)',
  red: '#ef4444',
  redSubtle: 'rgba(239,68,68,0.08)',
  shadow: '0 4px 32px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.02)',
  shadowHover: '0 8px 40px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.03)',
  inputBg: 'rgba(200,50,92,0.05)',
  inputBorder: 'rgba(200,50,92,0.2)',
  inputFocus: 'rgba(200,50,92,0.45)',
  ringBg: 'rgba(200,50,92,0.09)',
  toggleOff: '#2a201f',
  toastBg: 'rgba(33,26,23,0.97)',
  toastBorder: 'rgba(200,50,92,0.2)',
};

// ── Light theme palette ────────────────────────────────────
const light = {
  bg: '#fff5e1',
  card: '#fffdf9',
  cardBorder: 'rgba(168,18,58,0.14)',
  cardHoverBorder: 'rgba(168,18,58,0.28)',
  surface: '#faf1de',
  surfaceAlt: '#f4e9d6',
  text: '#1c1a16',
  textSecondary: '#6b5a56',
  textMuted: '#a89b83',
  accent: '#a8123a',
  accentLight: '#c8325c',
  accentDark: '#8f0f34',
  accentSubtle: 'rgba(168,18,58,0.06)',
  accentBorder: 'rgba(168,18,58,0.16)',
  red: '#dc2626',
  redSubtle: 'rgba(220,38,38,0.06)',
  shadow: '0 1px 3px rgba(0,0,0,0.04), 0 4px 16px rgba(0,0,0,0.06)',
  shadowHover: '0 2px 8px rgba(0,0,0,0.06), 0 8px 24px rgba(0,0,0,0.1)',
  inputBg: '#fffaf2',
  inputBorder: 'rgba(168,18,58,0.2)',
  inputFocus: 'rgba(168,18,58,0.5)',
  ringBg: 'rgba(168,18,58,0.08)',
  toggleOff: '#ddcfb4',
  toastBg: '#fffdf9',
  toastBorder: 'rgba(168,18,58,0.16)',
};

type Theme = typeof dark;

// ── Card ───────────────────────────────────────────────────
const Card = ({ children, className = '', t }: { children: React.ReactNode; className?: string; t: Theme }) => (
  <div
    className={className}
    style={{
      background: t.card,
      border: `1px solid ${t.cardBorder}`,
      borderRadius: '16px',
      boxShadow: t.shadow,
      transition: 'all 0.3s cubic-bezier(0.4,0,0.2,1)',
    }}
  >
    {children}
  </div>
);

// ── Section Icon Badge ─────────────────────────────────────
const SectionIcon = ({ icon: Icon, t }: { icon: any; t: Theme }) => (
  <div
    className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
    style={{ background: t.accentSubtle, border: `1px solid ${t.accentBorder}` }}
  >
    <Icon width={17} height={17} style={{ color: t.accentLight }} />
  </div>
);

// ── Input ──────────────────────────────────────────────────
const Input = ({ label, value, onChange, type = 'text', placeholder, t, disabled = false, error }: {
  label: string; value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  type?: string; placeholder?: string; t: Theme; disabled?: boolean; error?: string;
}) => (
  <div>
    <label className="block text-[11px] font-semibold uppercase tracking-wider mb-1.5" style={{ color: t.textMuted }}>{label}</label>
    <input
      type={type}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      disabled={disabled}
      className="w-full px-3.5 py-2.5 rounded-xl text-sm outline-none transition-all"
      style={{
        background: t.inputBg,
        border: `1px solid ${error ? t.red : t.inputBorder}`,
        color: t.text,
        opacity: disabled ? 0.6 : 1,
      }}
      aria-invalid={error ? true : undefined}
      onFocus={(e) => { e.currentTarget.style.borderColor = error ? t.red : t.inputFocus; e.currentTarget.style.boxShadow = `0 0 0 3px ${t.accent}15`; }}
      onBlur={(e) => { e.currentTarget.style.borderColor = error ? t.red : t.inputBorder; e.currentTarget.style.boxShadow = 'none'; }}
    />
    {error && <p className="text-[11px] mt-1 font-medium" style={{ color: t.red }}>{error}</p>}
  </div>
);

// ── Primary Button ─────────────────────────────────────────
const BtnPrimary = ({ children, onClick, disabled, t, className = '' }: {
  children: React.ReactNode; onClick?: () => void; disabled?: boolean; t: Theme; className?: string;
}) => (
  <button
    onClick={onClick}
    disabled={disabled}
    className={`px-6 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 ${className}`}
    style={{
      background: `linear-gradient(135deg, ${t.accent}, ${t.accentDark})`,
      color: '#fff',
      boxShadow: `0 4px 16px ${t.accent}30`,
    }}
  >
    {children}
  </button>
);

// ── Secondary Button ───────────────────────────────────────
const BtnSecondary = ({ children, onClick, disabled, t, className = '' }: {
  children: React.ReactNode; onClick?: () => void; disabled?: boolean; t: Theme; className?: string;
}) => (
  <button
    onClick={onClick}
    disabled={disabled}
    className={`px-6 py-2.5 rounded-xl text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
    style={{
      background: t.surface,
      color: t.textSecondary,
      border: `1px solid ${t.cardBorder}`,
    }}
  >
    {children}
  </button>
);

// ── Toggle Switch ──────────────────────────────────────────
const Toggle = ({ checked, onChange, t }: { checked: boolean; onChange: () => void; t: Theme }) => (
  <button
    onClick={onChange}
    className="relative w-10 h-[22px] rounded-full transition-colors flex-shrink-0"
    style={{ background: checked ? t.accent : t.toggleOff }}
  >
    <span
      className="absolute top-[3px] w-4 h-4 rounded-full bg-white shadow transition-all duration-300 ease-in-out"
      style={{ right: checked ? '3px' : 'auto', left: checked ? 'auto' : '3px' }}
    />
  </button>
);

export default function BarberSettingsPage() {
  const { t, dir, locale } = useI18n();
  const { resolvedTheme } = useTheme();
  const T = resolvedTheme === 'dark' ? dark : light;
  const router = useRouter();
  const isRTL = dir === 'rtl';

  const [user, setUser] = useState<any>(null);
  const [token, setToken] = useState('');
  const [loading, setLoading] = useState(true);

  // Profile form
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Services
  const [services, setServices] = useState<any[]>([]);
  const [serviceModal, setServiceModal] = useState(false);
  const [editingService, setEditingService] = useState<any>(null);
  const [svcName, setSvcName] = useState('');
  const [svcDesc, setSvcDesc] = useState('');
  const [svcPrice, setSvcPrice] = useState('');
  const [svcDuration, setSvcDuration] = useState('30');
  const [savingService, setSavingService] = useState(false);
  // Field-level validation for the service form: the submit used to fail as a
  // single distant toast (or silently), leaving the barber to guess which box
  // was missing. Each message now sits under its own field.
  const [svcErrors, setSvcErrors] = useState<{ name?: string; price?: string; duration?: string }>({});
  const [confirmService, setConfirmService] = useState<any | null>(null);
  const [deletingServiceId, setDeletingServiceId] = useState<string | null>(null);

  // Availability
  const [availability, setAvailability] = useState<any[]>([]);
  const [savingAvailability, setSavingAvailability] = useState(false);

  const [toast, setToast] = useState<{ title: string; message: string; ok?: boolean } | null>(null);

  useEffect(() => {
    const tok = localStorage.getItem('token');
    if (!tok) { router.push('/login'); return; }
    setToken(tok);
    loadData(tok);
  }, [router]);

  // Auto-dismiss toast
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  const loadData = async (tok: string) => {
    try {
      const meRes = await fetchWithRetry(`${API_URL}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${tok}` } });
      const meData = await meRes.json();
      if (meData.success) {
        setUser(meData.data);
        setName(meData.data.name || '');
        setPhone(meData.data.phone || '');
      }
      const svcRes = await fetchWithRetry(`${API_URL}/api/v1/services/barber/${meData.data?.id}`, { headers: { Authorization: `Bearer ${tok}` } });
      const svcData = await svcRes.json();
      if (svcData.success) setServices(svcData.data || []);

      if (meData.data?.id) {
        const avRes = await fetchWithRetry(`${API_URL}/api/v1/barbers/${meData.data.id}/availability`, { headers: { Authorization: `Bearer ${tok}` } });
        const avData = await avRes.json();
        if (avData.success) {
          const existing = avData.data || [];
          const full = DAY_LABELS.map((_, i) => {
            const found = existing.find((d: any) => d.day_of_week === i);
            return found || { day_of_week: i, is_working: i !== 0, start_time: '09:00', end_time: '18:00', break_start: '', break_end: '' };
          });
          setAvailability(full);
        }
      }
    } catch (e) { console.error('Settings load error:', e); }
    finally { setLoading(false); }
  };

  const saveProfile = async () => {
    if (!name.trim()) { setToast({ title: t('common.error'), message: t('profile.nameRequired'), ok: false }); return; }
    // The retry re-runs the whole save (request plus the local user cache),
    // so a successful retry leaves the app exactly as a first-try success.
    const attempt = async () => {
      setSavingProfile(true);
      const { ok, data } = await writeRequest(
        'write.act.saveProfile',
        () =>
          fetch(`${API_URL}/api/v1/auth/profile`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name.trim(), phone: phone.trim() }),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );
      setSavingProfile(false);
      if (!ok) return;

      const stored = JSON.parse(localStorage.getItem('user') || '{}');
      stored.name = name.trim(); stored.phone = phone.trim();
      localStorage.setItem('user', JSON.stringify(stored));
      setUser(data.data);
      setToast({ title: t('common.saved'), message: t('profile.updated') });
    };

    await attempt();
  };

  const changePassword = async () => {
    if (!currentPassword || !newPassword) { setToast({ title: t('common.error'), message: t('profile.fillPasswords'), ok: false }); return; }
    if (newPassword.length < 6) { setToast({ title: t('common.error'), message: t('profile.passwordTooShort'), ok: false }); return; }
    // A wrong current password comes back as a 400, which the notice now
    // translates to "Current password is incorrect" instead of the generic
    // "couldn't reach the server" the old catch-all fell back to.
    const attempt = async () => {
      setSavingPassword(true);
      const { ok } = await writeRequest(
        'write.act.changePassword',
        () =>
          fetch(`${API_URL}/api/v1/auth/password`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword, newPassword }),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );
      setSavingPassword(false);
      if (!ok) return;

      setCurrentPassword('');
      setNewPassword('');
      setToast({ title: t('toast.passwordChanged'), message: t('profile.passwordChanged') });
    };

    await attempt();
  };

  const openNewService = () => { setEditingService(null); setSvcName(''); setSvcDesc(''); setSvcPrice(''); setSvcDuration('30'); setSvcErrors({}); setServiceModal(true); };
  const openEditService = (svc: any) => { setEditingService(svc); setSvcName(svc.name); setSvcDesc(svc.description || ''); setSvcPrice(String(svc.price)); setSvcDuration(String(svc.duration_minutes)); setSvcErrors({}); setServiceModal(true); };

  const saveService = async () => {
    // Mirrors the server's reasons (name/price/duration required, no negative
    // price, at least 5 minutes) so the barber learns at the field, not from a
    // refused request.
    const errors: { name?: string; price?: string; duration?: string } = {};
    if (!svcName.trim()) errors.name = t('barber.settings.serviceNameRequired');
    if (!svcPrice) errors.price = t('barber.settings.priceRequired');
    else if (!Number.isFinite(Number(svcPrice)) || Number(svcPrice) < 0) errors.price = t('barber.settings.priceInvalid');
    if (!svcDuration) errors.duration = t('barber.settings.durationRequired');
    else if (!Number.isFinite(Number(svcDuration)) || Number(svcDuration) < 5) errors.duration = t('errors.durationTooShort');
    setSvcErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const attempt = async () => {
      setSavingService(true);
      const body = { name: svcName.trim(), description: svcDesc.trim(), price: parseFloat(svcPrice), duration_minutes: parseInt(svcDuration) };
      const { ok } = await writeRequest(
        'write.act.saveService',
        () =>
          fetchWithRetry(
            editingService ? `${API_URL}/api/v1/services/${editingService.id}` : `${API_URL}/api/v1/services`,
            { method: editingService ? 'PUT' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
            // Updating an existing service (PUT) is safe to replay; creating a
            // new one (POST) is not — a retry there can insert it twice.
            { retryNonIdempotent: !!editingService }
          ),
        { silentSuccess: true, retry: () => attempt() }
      );
      if (!ok) { setSavingService(false); return; }

      setServiceModal(false);
      const svcRes = await fetchWithRetry(`${API_URL}/api/v1/services/barber/${user.id}`, { headers: { Authorization: `Bearer ${token}` } });
      const svcData = await svcRes.json();
      if (svcData.success) setServices(svcData.data || []);
      setSavingService(false);
      setToast({ title: editingService ? t('barber.settings.serviceUpdated') : t('barber.settings.serviceCreated'), message: t('common.saved') });
    };

    await attempt();
  };

  const deleteService = (svc: any) => setConfirmService(svc);

  const doDeleteService = async () => {
    const svc = confirmService;
    if (!svc) return;
    setConfirmService(null);

    const attempt = async () => {
      setDeletingServiceId(svc.id);
      const { ok } = await writeRequest(
        'write.act.deleteService',
        () =>
          // DELETE is idempotent: a replay either deletes again (no-op) or
          // answers 404 for a service that is already gone.
          fetchWithRetry(
            `${API_URL}/api/v1/services/${svc.id}`,
            { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
            { retryNonIdempotent: true }
          ),
        { silentSuccess: true, retry: () => attempt() }
      );

      // A failed delete used to vanish into the console entirely.
      setDeletingServiceId(null);
      if (!ok) return;

      setServices((prev) => prev.filter((s) => s.id !== svc.id));
      setToast({ title: t('toast.deleted'), message: t('barber.settings.serviceRemoved') });
    };

    await attempt();
  };

  const updateDay = (index: number, patch: any) => { setAvailability((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d))); };

  const saveAvailability = async () => {
    const attempt = async () => {
      setSavingAvailability(true);
      const { ok } = await writeRequest(
        'write.act.saveAvailability',
        () =>
          fetch(`${API_URL}/api/v1/barbers/availability`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ availability: availability.map((d) => ({ day_of_week: d.day_of_week, is_working: d.is_working, start_time: d.start_time, end_time: d.end_time, break_start: d.break_start || null, break_end: d.break_end || null })) }),
          }),
        { silentSuccess: true, retry: () => attempt() }
      );
      setSavingAvailability(false);
      if (!ok) return;

      setToast({ title: t('toast.availabilitySaved'), message: t('barber.settings.availabilitySaved') });
    };

    await attempt();
  };

  const getDayName = (index: number) => {
    const dayNames = [t('days.0'), t('days.1'), t('days.2'), t('days.3'), t('days.4'), t('days.5'), t('days.6')];
    return dayNames[index] || DAY_LABELS[index];
  };

  // ── Loading ──────────────────────────────────────────────
  if (loading || !user) {
    return (
      <div className="flex items-center justify-center" style={{ minHeight: '60vh' }}>
        <div className="text-center">
          <div className="w-10 h-10 rounded-full animate-spin mx-auto" style={{ border: `3px solid ${T.ringBg}`, borderTopColor: T.accent }} />
          <p className="text-xs mt-4 font-medium" style={{ color: T.textMuted }}>{t('barber.settings.loadingSettings')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 w-full">
      {/* ═══════════ Profile ═══════════ */}
      <Card className="p-5 sm:p-6 animate-fade-up" t={T}>
        <div className="flex items-center gap-3 mb-1">
          <SectionIcon icon={IconUser} t={T} />
          <div>
            <h3 className="text-base font-bold" style={{ color: T.text }}>{t('barber.settings.profile')}</h3>
            <p className="text-[11px]" style={{ color: T.textMuted }}>{t('barber.settings.profileSub')}</p>
          </div>
        </div>

        <div className="mt-5 flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
          <div className={isRTL ? 'order-2 sm:order-1' : 'order-1'}>
            <AvatarUpload
              currentAvatar={user.avatar_url}
              userName={user.name}
              token={token}
              size="xl"
              onUploadSuccess={(url) => setUser((u: any) => ({ ...u, avatar_url: url }))}
              onDeleteSuccess={() => setUser((u: any) => ({ ...u, avatar_url: null }))}
            />
          </div>
          <div className={isRTL ? 'order-1 sm:order-2 text-center sm:text-right' : 'order-2 text-center sm:text-left'}>
            <p className="font-bold text-lg" style={{ color: T.text }}>{user.name}</p>
            <p className="text-sm mt-0.5" style={{ color: T.textSecondary }}>{user.email}</p>
            <span
              className="inline-block text-[10px] font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full mt-2"
              style={{ background: T.accentSubtle, color: T.accentLight, border: `1px solid ${T.accentBorder}` }}
            >
              {t('auth.barber')}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 mt-6">
          <Input label={t('barber.settings.fullName')} value={name} onChange={(e) => setName(e.target.value)} t={T} />
          <Input label={t('barber.settings.phone')} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('auth.phonePlaceholder')} t={T} />
        </div>
        <div className="mt-4 flex justify-end">
          <BtnPrimary onClick={saveProfile} disabled={savingProfile} t={T}>
            {savingProfile ? t('common.saving') : t('barber.settings.saveProfile')}
          </BtnPrimary>
        </div>
      </Card>

      {/* ═══════════ Password ═══════════ */}
      <Card className="p-5 sm:p-6 animate-fade-up" t={T}>
        <div className="flex items-center gap-3 mb-5">
          <SectionIcon icon={IconLock} t={T} />
          <div>
            <h3 className="text-base font-bold" style={{ color: T.text }}>{t('barber.settings.changePassword')}</h3>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          <Input label={t('barber.settings.currentPassword')} value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} type="password" t={T} />
          <Input label={t('barber.settings.newPassword')} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} type="password" placeholder={t('barber.settings.minCharsPh')} t={T} />
        </div>
        <div className="mt-4 flex justify-end">
          <BtnSecondary onClick={changePassword} disabled={savingPassword} t={T}>
            {savingPassword ? t('common.saving') : t('barber.settings.updatePassword')}
          </BtnSecondary>
        </div>
      </Card>

      {/* ═══════════ Services ═══════════ */}
      <Card className="p-5 sm:p-6 animate-fade-up" t={T}>
        <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${isRTL ? 'sm:flex-row-reverse' : ''}`}>
          <div className="flex items-center gap-3">
            <SectionIcon icon={IconScissors} t={T} />
            <div>
              <h3 className="text-base font-bold" style={{ color: T.text }}>{t('barber.settings.services')}</h3>
              <p className="text-[11px]" style={{ color: T.textMuted }}>{t('barber.settings.servicesSub')}</p>
            </div>
          </div>
          <BtnPrimary onClick={openNewService} t={T} className="!px-4 !py-2 !text-xs w-full sm:w-auto">
            <IconPlus width={14} height={14} />
            {t('barber.settings.newService')}
          </BtnPrimary>
        </div>

        {services.length === 0 ? (
          <div className="text-center py-10 mt-4 rounded-xl" style={{ background: T.accentSubtle, border: `1px dashed ${T.cardBorder}` }}>
            <IconScissors width={24} height={24} style={{ color: T.textMuted, margin: '0 auto' }} />
            <p className="text-sm font-medium mt-3" style={{ color: T.textSecondary }}>{t('barber.settings.noServices')}</p>
            <p className="text-xs mt-1" style={{ color: T.textMuted }}>{t('barber.settings.servicesEmptySub')}</p>
          </div>
        ) : (
          <div className="mt-4 space-y-2">
            {services.map((svc) => (
              <div
                key={svc.id}
                className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 rounded-xl px-4 py-3.5 ${isRTL ? 'sm:flex-row-reverse' : ''}`}
                style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}
              >
                <div className="min-w-0">
                  <p className="font-semibold text-sm" style={{ color: T.text }}>{svc.name}</p>
                  <p className="text-xs truncate" style={{ color: T.textMuted }}>{svc.description || t('barber.settings.noDescription')}</p>
                </div>
                <div className={`flex items-center gap-2 sm:gap-3 shrink-0 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-sm font-bold" style={{ color: T.accentLight }}>{formatMoney(svc.price, locale)}</span>
                  <span className="text-xs flex items-center gap-1" style={{ color: T.textMuted }}>
                    <IconClock width={12} height={12} />{formatDuration(t, svc.duration_minutes)}
                  </span>
                  <button onClick={() => openEditService(svc)} className="p-1.5 rounded-lg transition-colors" style={{ color: T.textMuted }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = T.accentLight; e.currentTarget.style.background = T.accentSubtle; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = T.textMuted; e.currentTarget.style.background = 'transparent'; }}
                  >
                    <IconPencil width={14} height={14} />
                  </button>
                  <button onClick={() => deleteService(svc)} disabled={deletingServiceId === svc.id} className="p-1.5 rounded-lg transition-colors disabled:opacity-60" style={{ color: T.textMuted }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = T.red; e.currentTarget.style.background = T.redSubtle; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = T.textMuted; e.currentTarget.style.background = 'transparent'; }}
                  >
                    {deletingServiceId === svc.id ? (
                      <span className="block w-3.5 h-3.5 rounded-full animate-spin" style={{ border: `2px solid ${T.textMuted}55`, borderTopColor: T.red }} />
                    ) : (
                      <IconTrash width={14} height={14} />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* ═══════════ Availability ═══════════ */}
      <Card className="p-5 sm:p-6 animate-fade-up" t={T}>
        <div className="flex items-center gap-3 mb-5">
          <SectionIcon icon={IconClock} t={T} />
          <div>
            <h3 className="text-base font-bold" style={{ color: T.text }}>{t('barber.settings.availability')}</h3>
            <p className="text-[11px]" style={{ color: T.textMuted }}>{t('barber.settings.availabilitySub')}</p>
          </div>
        </div>

        <div className="space-y-2">
          {availability.map((day, i) => (
            <div key={i} className="rounded-xl px-4 py-3" style={{ background: T.surface, border: `1px solid ${T.cardBorder}` }}>
              <div className="flex items-center justify-between w-full gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <Toggle checked={day.is_working} onChange={() => updateDay(i, { is_working: !day.is_working })} t={T} />
                  <span className="text-sm font-semibold truncate" style={{ color: day.is_working ? T.text : T.textMuted }}>
                    {getDayName(i)}
                  </span>
                </div>
                {!day.is_working && (
                  <span className="text-[10px] font-medium px-2 py-0.5 rounded-full" style={{ background: T.surfaceAlt, color: T.textMuted }}>
                    {t('barber.settings.dayOff')}
                  </span>
                )}
              </div>

              {day.is_working && (
                <div className="mt-3 space-y-2.5">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider sm:w-32 shrink-0" style={{ color: T.textMuted }}>
                      {t('barber.settings.workHours')}
                    </span>
                    <div className="flex items-center gap-2 w-full">
                      <input
                        type="time"
                        value={day.start_time || '09:00'}
                        onChange={(e) => updateDay(i, { start_time: e.target.value })}
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-sm outline-none transition-all"
                        style={{ background: T.inputBg, border: `1px solid ${T.inputBorder}`, color: T.text }}
                      />
                      <span style={{ color: T.textMuted }} className="text-xs shrink-0">–</span>
                      <input
                        type="time"
                        value={day.end_time || '18:00'}
                        onChange={(e) => updateDay(i, { end_time: e.target.value })}
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-sm outline-none transition-all"
                        style={{ background: T.inputBg, border: `1px solid ${T.inputBorder}`, color: T.text }}
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                    <span className="text-[11px] font-medium sm:w-32 shrink-0" style={{ color: T.textMuted }}>
                      {t('barber.settings.breakOptional')}
                    </span>
                    <div className="flex items-center gap-2 w-full">
                      <input
                        type="time"
                        value={day.break_start || ''}
                        onChange={(e) => updateDay(i, { break_start: e.target.value })}
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-sm outline-none transition-all"
                        style={{ background: T.inputBg, border: `1px solid ${T.inputBorder}`, color: T.text, opacity: 0.7 }}
                      />
                      <span style={{ color: T.textMuted }} className="text-xs shrink-0">–</span>
                      <input
                        type="time"
                        value={day.break_end || ''}
                        onChange={(e) => updateDay(i, { break_end: e.target.value })}
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-sm outline-none transition-all"
                        style={{ background: T.inputBg, border: `1px solid ${T.inputBorder}`, color: T.text, opacity: 0.7 }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end">
          <BtnPrimary onClick={saveAvailability} disabled={savingAvailability} t={T}>
            <IconCheck width={15} height={15} />
            {savingAvailability ? t('common.saving') : t('barber.settings.saveAvailability')}
          </BtnPrimary>
        </div>
      </Card>

      {/* ═══════════ Service Modal ═══════════ */}
      {serviceModal && (
        <div className="modal-overlay">
          <div className="modal-panel !max-w-md p-5 sm:p-6" style={{ background: T.card, border: `1px solid ${T.cardBorder}`, borderRadius: '20px', boxShadow: '0 24px 64px rgba(0,0,0,0.4)' }}>
            <div className={`flex items-center justify-between mb-5 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <div>
                <h3 className="text-lg font-bold" style={{ color: T.text }}>{editingService ? t('barber.settings.editService') : t('barber.settings.newService')}</h3>
                <p className="text-[11px] mt-0.5" style={{ color: T.textMuted }}>{t('barber.settings.serviceSub')}</p>
              </div>
              <button
                onClick={() => setServiceModal(false)}
                className="w-8 h-8 flex items-center justify-center rounded-lg transition-colors"
                style={{ background: T.surface, color: T.textMuted, border: `1px solid ${T.cardBorder}` }}
              >
                <IconX width={14} height={14} />
              </button>
            </div>

            <div className="space-y-3">
              <Input label={t('barber.settings.serviceName')} value={svcName} onChange={(e) => { setSvcName(e.target.value); if (svcErrors.name) setSvcErrors((p) => ({ ...p, name: undefined })); }} placeholder={t('barber.settings.serviceNamePh')} t={T} error={svcErrors.name} />
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.textMuted }}>{t('barber.settings.description')}</label>
                <textarea
                  value={svcDesc}
                  onChange={(e) => setSvcDesc(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl text-sm outline-none resize-none h-16 transition-all"
                  style={{ background: T.inputBg, border: `1px solid ${T.inputBorder}`, color: T.text }}
                  placeholder={t('barber.settings.whatsIncluded')}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input label={t('barber.settings.price')} value={svcPrice} onChange={(e) => { setSvcPrice(e.target.value); if (svcErrors.price) setSvcErrors((p) => ({ ...p, price: undefined })); }} type="number" placeholder="25" t={T} error={svcErrors.price} />
                <Input label={t('barber.settings.duration')} value={svcDuration} onChange={(e) => { setSvcDuration(e.target.value); if (svcErrors.duration) setSvcErrors((p) => ({ ...p, duration: undefined })); }} type="number" placeholder="30" t={T} error={svcErrors.duration} />
              </div>
            </div>

            <div className={`flex gap-3 mt-5 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <BtnSecondary onClick={() => setServiceModal(false)} t={T} className="flex-1">
                {t('common.cancel')}
              </BtnSecondary>
              <BtnPrimary onClick={saveService} disabled={savingService} t={T} className="flex-1">
                {savingService ? t('common.saving') : editingService ? t('barber.settings.updateService') : t('barber.settings.createService')}
              </BtnPrimary>
            </div>
          </div>
        </div>
      )}

      {/* Service delete confirmation — the question window.confirm() used to ask. */}
      <ConfirmDialog
        open={!!confirmService}
        danger
        title={t('common.delete')}
        message={confirmService ? t('barber.settings.deleteServiceConfirm', { name: confirmService.name }) : ''}
        busy={deletingServiceId !== null}
        onCancel={() => setConfirmService(null)}
        onConfirm={doDeleteService}
      />

      {/* ═══════════ Toast ═══════════ */}
      {toast && (
        <div className="fixed bottom-6 left-4 right-4 sm:left-1/2 sm:-translate-x-1/2 z-50 animate-pop max-w-md mx-auto">
          <div
            className="flex items-center gap-3 rounded-2xl px-4 sm:px-5 py-3 shadow-2xl"
            style={{
              background: T.toastBg,
              border: `1px solid ${toast.ok === false ? T.red + '30' : T.accent + '30'}`,
              boxShadow: '0 12px 40px rgba(0,0,0,0.3)',
            }}
          >
            <span
              className="w-7 h-7 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: toast.ok === false ? T.redSubtle : T.accentSubtle, color: toast.ok === false ? T.red : T.accentLight }}
            >
              {toast.ok === false ? <IconX width={14} height={14} /> : <IconCheck width={14} height={14} />}
            </span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-sm" style={{ color: T.text }}>{toast.title}</p>
              <p className="text-xs truncate" style={{ color: T.textSecondary }}>{toast.message}</p>
            </div>
            <button onClick={() => setToast(null)} className="ml-1 p-1" style={{ color: T.textMuted }}>
              <IconX width={14} height={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
