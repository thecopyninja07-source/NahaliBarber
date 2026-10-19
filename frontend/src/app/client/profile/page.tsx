// frontend/src/app/(client)/profile/page.tsx
// Client Profile — Avatar, profile info, loyalty rewards, credibility, password

'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { translateApiError } from '@/lib/translateError';
import { getRewardName, getRewardDescription } from '@/lib/rewards';
import AvatarUpload from '@/components/AvatarUpload';
import { fetchWithRetry } from '@/lib/fetchWithRetry';
// Points are a counted noun in Arabic — 1 نقطة, 2 نقطتين, 3–10 نقاط, 11+ نقطة —
// so every count the loyalty card prints goes through the ladder rather than
// into a fixed "{points} نقطة".
import { counted } from '@/lib/duration';
import ConfirmDialog from '@/components/ConfirmDialog';
import {
  IconUser,
  IconLock,
  IconAward,
  IconShield,
  IconGift,
  IconCheck,
  IconX,
  IconSparkles,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

const TIER_META: Record<string, { label: string; cls: string; range: [number, number] }> = {
  Bronze: { label: 'Bronze', cls: 'bg-orange-100 text-orange-700', range: [0, 100] },
  Silver: { label: 'Silver', cls: 'bg-gray-200 text-gray-700', range: [100, 200] },
  Gold: { label: 'Gold', cls: 'bg-gold-100 text-gold-800', range: [200, 500] },
  Platinum: { label: 'Platinum', cls: 'bg-indigo-100 text-indigo-700', range: [500, Infinity] },
};

// Loyalty tier → i18n key so the name shows in the viewer's language.
const TIER_KEY: Record<string, string> = {
  Bronze: 'common.tiers.Bronze',
  Silver: 'common.tiers.Silver',
  Gold: 'common.tiers.Gold',
  Platinum: 'common.tiers.Platinum',
};

export default function ClientProfilePage() {
  const { t } = useI18n();
  const router = useRouter();
  const [user, setUser] = useState<any>(null);
  const [token, setToken] = useState('');
  const [loading, setLoading] = useState(true);

  // Profile
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Loyalty
  const [loyalty, setLoyalty] = useState<any>(null);
  const [rewards, setRewards] = useState<any[]>([]);
  const [redeemingId, setRedeemingId] = useState<string | null>(null);
  // The reward awaiting confirmation before it is redeemed.
  const [redeemTarget, setRedeemTarget] = useState<any | null>(null);

  // Credibility
  const [credibility, setCredibility] = useState<any>(null);

  const [toast, setToast] = useState<{ title: string; message: string; ok?: boolean } | null>(null);

  useEffect(() => {
    const t = localStorage.getItem('token');
    if (!t) {
      router.push('/login');
      return;
    }
    setToken(t);
    loadData(t);
  }, [router]);

  const loadData = async (t: string) => {
    try {
      const meRes = await fetchWithRetry(`${API_URL}/api/v1/auth/me`, {
        headers: { 'Authorization': `Bearer ${t}` },
      });
      const meData = await meRes.json();
      if (meData.success) {
        setUser(meData.data);
        setName(meData.data.name || '');
        setPhone(meData.data.phone || '');
      }

      const userId = meData.data?.id;

      if (userId) {
        const [loyalRes, credRes, rewRes] = await Promise.all([
          fetch(`${API_URL}/api/v1/loyalty/${userId}`, {
            headers: { 'Authorization': `Bearer ${t}` },
          }),
          fetch(`${API_URL}/api/v1/credibility/${userId}`, {
            headers: { 'Authorization': `Bearer ${t}` },
          }),
          fetch(`${API_URL}/api/v1/loyalty/rewards`),
        ]);
        const loyalData = await loyalRes.json();
        if (loyalData.success) setLoyalty(loyalData.data);

        const credData = await credRes.json();
        if (credData.success) setCredibility(credData.data);

        const rewData = await rewRes.json();
        if (rewData.success) setRewards(rewData.data || []);
      }
    } catch (error) {
      console.error('Error loading profile:', error);
    } finally {
      setLoading(false);
    }
  };

  const saveProfile = async () => {
    if (!name.trim()) {
      setToast({ title: t('common.error'), message: t('profile.nameRequired'), ok: false });
      return;
    }
    setSavingProfile(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/auth/profile`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), phone: phone.trim() }),
      });
      const data = await res.json();
      if (data.success) {
        const stored = JSON.parse(localStorage.getItem('user') || '{}');
        stored.name = name.trim();
        stored.phone = phone.trim();
        localStorage.setItem('user', JSON.stringify(stored));
        setUser(data.data);
        setToast({ title: t('common.saved'), message: t('profile.updated') });
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'profile.updateServerFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error saving profile:', error);
      setToast({ title: t('common.error'), message: t('profile.saveFailed'), ok: false });
    } finally {
      setSavingProfile(false);
    }
  };

  const changePassword = async () => {
    if (!currentPassword || !newPassword) {
      setToast({ title: t('common.error'), message: t('profile.fillPasswords'), ok: false });
      return;
    }
    if (newPassword.length < 6) {
      setToast({ title: t('common.error'), message: t('profile.passwordTooShort'), ok: false });
      return;
    }
    setSavingPassword(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/auth/password`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (data.success) {
        setCurrentPassword('');
        setNewPassword('');
        setToast({ title: t('toast.passwordChanged'), message: t('profile.passwordChanged') });
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'profile.changeServerFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error changing password:', error);
      setToast({ title: t('common.error'), message: t('profile.changeFailed'), ok: false });
    } finally {
      setSavingPassword(false);
    }
  };

  // The in-app replacement for window.confirm() on redeeming a reward.
  const redeemReward = (reward: any) => setRedeemTarget(reward);

  const doRedeemReward = async () => {
    const reward = redeemTarget;
    if (!reward) return;

    setRedeemingId(reward.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/loyalty/redeem`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reward_id: reward.id }),
      });
      const data = await res.json();
      if (data.success) {
        setToast({
          title: t('client.profile.redeemedTitle', { name: data.data.reward }),
          // Two counts in one line, each through its own ladder: in Arabic the
          // spent points and the remaining ones inflect separately, so one call
          // cannot answer both. They meet on the app's own separator.
          message: [
            counted(t, 'client.profile.redeemedSpent', data.data.points_spent),
            counted(t, 'client.profile.redeemedRemaining', data.data.remaining_points),
          ].join(' · '),
        });
        loadData(token);
      } else {
        setToast({ title: t('common.error'), message: translateApiError(t, data, 'client.profile.redeemServerFailed'), ok: false });
      }
    } catch (error) {
      console.error('Error redeeming reward:', error);
      setToast({ title: t('common.error'), message: t('client.profile.redeemFailed'), ok: false });
    } finally {
      setRedeemingId(null);
      setRedeemTarget(null);
    }
  };

  if (loading || !user) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  const points = loyalty?.points || 0;
  const tier = loyalty?.tier || 'Bronze';
  const tierMeta = TIER_META[tier] || TIER_META.Bronze;
  const nextTier = tier === 'Bronze' ? 'Silver' : tier === 'Silver' ? 'Gold' : tier === 'Gold' ? 'Platinum' : null;
  const nextTierRange = nextTier ? TIER_META[nextTier].range : null;
  const progressToNext = nextTierRange
    ? Math.min(100, Math.round(((points - tierMeta.range[0]) / (nextTierRange[0] - tierMeta.range[0])) * 100))
    : 100;

  const credScore = credibility?.score ?? 50;
  const credColor = credScore >= 80 ? '#10B981' : credScore >= 50 ? '#F59E0B' : '#EF4444';

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* ============ Profile Header ============ */}
      <div className="card p-6 animate-fade-up">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5">
          <AvatarUpload
            currentAvatar={user.avatar_url}
            userName={user.name}
            token={token}
            size="xl"
            onUploadSuccess={(url) => setUser((u: any) => ({ ...u, avatar_url: url }))}
            onDeleteSuccess={() => setUser((u: any) => ({ ...u, avatar_url: null }))}
          />
          <div className="flex-1">
            <h2 className="page-title !text-2xl">{user.name}</h2>
            <p className="text-sm text-gray-500 mt-0.5">{user.email}</p>
            <div className="flex flex-wrap gap-2 mt-3">
              <span className={`badge ${tierMeta.cls}`}>
                <IconAward width={12} height={12} />
                {/* The badge names the tier in the reader's language — the
                    loyalty card below has always done this; the header was
                    still printing the raw English tier name from the API. */}
                {t('client.profile.tier', { tier: t(TIER_KEY[tier] || 'common.tiers.Bronze') })}
              </span>
              <span className="badge" style={{ backgroundColor: credColor + '15', color: credColor }}>
                <IconShield width={12} height={12} />
                {credScore}% {t('client.profile.credibility')}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ============ Loyalty + Credibility ============ */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Loyalty */}
        <div className="card p-6 animate-fade-up">
          <div className="flex items-center justify-between">
            <h3 className="section-title flex items-center gap-2">
              <IconAward width={17} height={17} className="text-gold-600" />
              {t('client.profile.loyaltyPoints')}
            </h3>
            <span className={`badge ${tierMeta.cls}`}>{t('client.profile.tier', { tier: t(TIER_KEY[tier] || 'common.tiers.Bronze') })}</span>
          </div>

          <div className="mt-5 flex items-end justify-between">
            <div>
              <p className="text-5xl font-bold text-gray-900 tracking-tight">{points}</p>
              <p className="text-sm text-gray-400 mt-1">{t('client.pointsEarned')}</p>
            </div>
            <div className="text-right">
              <p className="text-sm font-semibold text-gray-600">
                {nextTier ? t('client.profile.nextTier', { tier: t('client.profile.tier', { tier: t(TIER_KEY[nextTier] || 'common.tiers.Bronze') }) }) : t('client.profile.maxTier')}
              </p>
              <p className="text-xs text-gray-400 mt-0.5">
                {nextTierRange ? counted(t, 'client.profile.pointsNeeded', nextTierRange[0]) : t('client.profile.vip')}
              </p>
            </div>
          </div>

          <div className="h-3 bg-gray-100 rounded-full overflow-hidden mt-4">
            <div
              className="h-full rounded-full bg-gradient-to-r from-gold-400 to-gold-600 transition-all duration-700"
              style={{ width: `${progressToNext}%` }}
            />
          </div>

          <div className="mt-5 pt-4 border-t border-gray-100 flex items-center justify-between text-xs text-gray-400">
            <span>{counted(t, 'client.profile.visitsCompleted', credibility?.total_completed || 0)}</span>
            <span>{counted(t, 'client.profile.noShows', credibility?.total_no_shows || 0)}</span>
          </div>
        </div>

        {/* Credibility */}
        <div className="card p-6 animate-fade-up">
          <h3 className="section-title flex items-center gap-2">
            <IconShield width={17} height={17} className="text-emerald-600" />
            {t('client.profile.credibilityScore')}
          </h3>
          <p className="text-xs text-gray-400 mt-1">{t('client.showingUpKeeps')}</p>

          <div className="mt-5 flex items-center gap-5">
            <div className="relative w-24 h-24 shrink-0">
              <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
                <circle cx="50" cy="50" r="42" fill="none" stroke="#F0EFEB" strokeWidth="10" />
                <circle
                  cx="50"
                  cy="50"
                  r="42"
                  fill="none"
                  stroke={credColor}
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeDasharray={`${(credScore / 100) * 264} 264`}
                  className="transition-all duration-700"
                />
              </svg>
              <span className="absolute inset-0 flex items-center justify-center text-2xl font-bold text-gray-900">
                {credScore}
              </span>
            </div>
            <div className="space-y-2 flex-1">
              <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-2.5">
                <span className="text-sm text-gray-500">{t('owner.completed')}</span>
                <span className="font-bold text-emerald-600">{credibility?.total_completed || 0}</span>
              </div>
              <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-2.5">
                <span className="text-sm text-gray-500">{t('client.noShows')}</span>
                <span className="font-bold text-red-500">{credibility?.total_no_shows || 0}</span>
              </div>
              <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-2.5">
                <span className="text-sm text-gray-500">{t('client.cancellations')}</span>
                <span className="font-bold text-amber-600">{credibility?.total_cancellations || 0}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ============ Rewards Store ============ */}
      <div className="card p-6 animate-fade-up">
        <h3 className="section-title flex items-center gap-2">
          <IconGift width={17} height={17} className="text-gold-600" />
          {t('client.profile.rewardsStore')}
        </h3>
        <p className="text-xs text-gray-400 mt-1">{t('client.profile.rewardsStoreSub')}</p>

        {rewards.length === 0 ? (
          <div className="text-center py-12 mt-4">
            <span className="empty-icon">
              <IconGift width={26} height={26} />
            </span>
            <p className="text-sm font-medium text-gray-600">{t('client.noRewards')}</p>
            <p className="text-xs text-gray-400 mt-1">{t('client.noRewardsSub')}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5">
            {rewards.map((reward) => {
              const canAfford = points >= reward.points_required;
              return (
                <div
                  key={reward.id}
                  className={`relative bg-gray-50 rounded-2xl p-5 border transition-all ${
                    canAfford ? 'border-gold-200 hover:border-gold-400 hover:shadow-[var(--shadow-card-lg)]' : 'border-gray-100 opacity-70'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="w-10 h-10 rounded-xl bg-white border border-gold-100 text-gold-600 flex items-center justify-center shadow-sm">
                      <IconSparkles width={18} height={18} />
                    </span>
                    <span className="badge-blue">{reward.points_required} {t('common.pts')}</span>
                  </div>
                  <p className="font-bold text-gray-900 mt-3">{getRewardName(reward, t)}</p>
                  <p className="text-xs text-gray-500 mt-1 leading-relaxed min-h-[32px]">
                    {getRewardDescription(reward, t) || reward.reward_type?.replace('_', ' ') || t('client.profile.reward')}
                  </p>
                  <button
                    onClick={() => redeemReward(reward)}
                    disabled={!canAfford || redeemingId === reward.id}
                    className={`w-full mt-4 ${canAfford ? 'btn-primary !py-2 !text-xs' : 'btn-secondary !py-2 !text-xs cursor-not-allowed'}`}
                  >
                    <IconCheck width={13} height={13} />
                    {redeemingId === reward.id 
                      ? t('common.saving') 
                      : canAfford 
                        ? t('client.profile.redeem') 
                        : counted(t, 'client.profile.needMore', reward.points_required - points)
                    }
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ============ Edit Profile ============ */}
      <div className="card p-6 animate-fade-up">
        <h3 className="section-title flex items-center gap-2">
          <IconUser width={17} height={17} className="text-gold-600" />
          {t('client.profile.editProfile')}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
          <div>
            <label className="label">{t('auth.fullName')}</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className="input" />
          </div>
          <div>
            <label className="label">{t('auth.phone')}</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('auth.phonePlaceholder')} className="input" />
          </div>
        </div>
        <button onClick={saveProfile} disabled={savingProfile} className="btn-primary mt-4">
          {savingProfile ? t('common.saving') : t('client.profile.saveProfile')}
        </button>
      </div>

      {/* ============ Password ============ */}
      <div className="card p-6 animate-fade-up">
        <h3 className="section-title flex items-center gap-2">
          <IconLock width={17} height={17} className="text-gold-600" />
          {t('barber.settings.changePassword')}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
          <div>
            <label className="label">{t('barber.settings.currentPassword')}</label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="input"
            />
          </div>
          <div>
            <label className="label">{t('barber.settings.newPassword')}</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="input"
              placeholder={t('barber.settings.minCharsPh')}
            />
          </div>
        </div>
        <button onClick={changePassword} disabled={savingPassword} className="btn-secondary mt-4">
          {savingPassword ? t('common.saving') : t('barber.settings.updatePassword')}
        </button>
      </div>

      {/* Redeem confirmation — the question window.confirm() used to ask. */}
      <ConfirmDialog
        open={!!redeemTarget}
        title={t('client.profile.redeem')}
        message={counted(t, 'client.profile.redeemConfirm', redeemTarget?.points_required ?? 0, {
          name: redeemTarget?.name ?? '',
        })}
        busy={redeemingId !== null}
        onConfirm={doRedeemReward}
        onCancel={() => setRedeemTarget(null)}
      />

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 animate-pop">
          <div
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 shadow-2xl border ${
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
            <div>
              <p className="font-bold text-gray-900 text-sm">{toast.title}</p>
              <p className="text-xs text-gray-500">{toast.message}</p>
            </div>
            <button onClick={() => setToast(null)} aria-label={t('common.close')} className="text-gray-300 hover:text-gray-500 ml-2">
              <IconX width={14} height={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}