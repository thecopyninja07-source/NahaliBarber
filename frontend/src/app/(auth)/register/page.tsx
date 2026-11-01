// frontend/src/app/(auth)/register/page.tsx
// Register Page — Premium design with client and owner options (barber removed)

'use client';

import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import ThemeToggle from '@/components/ThemeToggle';
import FlowField from '@/components/FlowField';
import BarberLineArt from '@/components/BarberLineArt';
import useSceneCamera from '@/components/useSceneCamera';
import CursorGlow from '@/components/CursorGlow';
import KineticWords from '@/components/KineticWords';
import usePageReveal from '@/components/usePageReveal';
import useWideLayout from '@/components/useWideLayout';
import { useI18n } from '@/lib/i18n';
import { BRAND } from '@/lib/brand';
import { reportError } from '@/lib/errorLogger';
import { isValidEmail } from '@/lib/validation';
import { setSessionCookie } from '@/lib/sessionCookie';
import {
  IconScissors,
  IconUser,
  IconMail,
  IconPhone,
  IconLock,
  IconEye,
  IconEyeOff,
  IconArrowRight,
  IconCheck,
  IconStore,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// Account-type tiles. Both roles share the brand ramp now — the old
// emerald "owner" accent made the two options read as different products.
const ACCOUNT_TYPES = [
  {
    key: 'client',
    label: 'auth.client',
    icon: IconUser,
    active: 'border-blue-500 bg-blue-50 text-blue-800 ring-2 ring-blue-500/20 dark:bg-blue-500/10 dark:text-blue-300',
    idle: 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/60 text-gray-500 dark:text-gray-400 hover:border-blue-300 dark:hover:border-blue-600',
  },
  {
    key: 'owner',
    label: 'auth.owner',
    icon: IconStore,
    active: 'border-blue-500 bg-blue-50 text-blue-800 ring-2 ring-blue-500/20 dark:bg-blue-500/10 dark:text-blue-300',
    idle: 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/60 text-gray-500 dark:text-gray-400 hover:border-blue-300 dark:hover:border-blue-600',
  },
];

// 0–4 password score: length bands plus character-class variety. Purely
// advisory — the meter is aria-hidden decoration, the real rule stays the
// 6-character minimum the API enforces.
const passwordScore = (pwd: string): number => {
  if (!pwd) return 0;
  let score = 0;
  if (pwd.length >= 6) score = 1;
  if (pwd.length >= 10) score = 2;
  if (score > 0 && /[A-Z]/.test(pwd) && /[0-9]/.test(pwd)) score += 1;
  if (score > 0 && /[^A-Za-z0-9]/.test(pwd)) score += 1;
  return Math.min(score, 4);
};

const PWD_STRENGTH_COLORS = [
  'bg-red-400',
  'bg-amber-400',
  'bg-blue-500',
  'bg-emerald-500',
];

const PWD_STRENGTH_LABELS = ['register.pwdWeak', 'register.pwdFair', 'register.pwdGood', 'register.pwdStrong'];

export default function RegisterPage() {
  const router = useRouter();
  const { t, dir } = useI18n();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [ownerSecret, setOwnerSecret] = useState('');
  const [userType, setUserType] = useState('client');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const nameRef = useRef<HTMLInputElement>(null);
  const formCardRef = useRef<HTMLDivElement>(null);

  // The panel's scene only exists where the panel does (lg+). On a phone the
  // brand panel is `display:none`, but React would still mount its flow-field
  // canvas, aurora and grid — a decorative scene nobody can see, at the exact
  // moment the page is trying to arrive. It now mounts only at lg+, where it
  // is on screen.
  const wide = useWideLayout();

  useEffect(() => {
    // Focusing on a phone opens the on-screen keyboard while the page is still
    // arriving: the viewport resizes and the browser runs a scroll/layout pass
    // in the middle of the entrance. Desktop keeps the focus it always had.
    if (!window.matchMedia('(pointer: fine)').matches) return;
    nameRef.current?.focus();
  }, []);

  // The brand panel is one 3D scene — the pointer orbits it exactly like
  // the landing hero, so the two pages feel like one product. It is armed
  // with the scene: on a phone there is no scene, and `wide` stays false.
  useSceneCamera(wide);

  // …and the landing's entrance: every block below is a `[data-reveal]`, so
  // it rises as it is reached, while the heading's words follow one after
  // another out of their masks. The promise that nothing stays hidden is the
  // hook's, not this page's — see components/usePageReveal.ts.
  usePageReveal();

  // Spotlight: the form card lights up under the cursor while fields are
  // filled in, echoing the landing's body cards without rotating a form.
  useEffect(() => {
    const card = formCardRef.current;
    if (!card) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const onMove = (e: PointerEvent) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--spot-x', `${(((e.clientX - rect.left) / rect.width) * 100).toFixed(1)}%`);
      card.style.setProperty('--spot-y', `${(((e.clientY - rect.top) / rect.height) * 100).toFixed(1)}%`);
      card.style.setProperty('--spot-o', '1');
    };
    const onLeave = () => card.style.setProperty('--spot-o', '0');

    card.addEventListener('pointermove', onMove, { passive: true });
    card.addEventListener('pointerleave', onLeave);
    return () => {
      card.removeEventListener('pointermove', onMove);
      card.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  // ✅ Helper function to translate error messages from API
  const translateError = (errorMessage: string): string => {
    // Check for deactivated account error
    if (errorMessage.includes('deactivated') || 
        errorMessage.includes('Your account has been deactivated') ||
        errorMessage.includes('account has been deactivated')) {
      return t('auth.accountDeactivated');
    }
    // Check for email already registered
    if (errorMessage.includes('Email already registered') || 
        errorMessage.includes('Email already exists')) {
      return t('auth.emailExists');
    }
    // Check for owner registration restriction
    if (errorMessage.includes('Owner registration is restricted')) {
      return t('auth.ownerSecretRestricted');
    }
    // Check for invalid credentials
    if (errorMessage.includes('Invalid email') || 
        errorMessage.includes('Invalid credentials')) {
      return t('auth.invalidCreds');
    }
    // Check for registration failed
    if (errorMessage.includes('Registration failed')) {
      return t('auth.registrationFailed');
    }
    // Return the original message if no translation found
    return errorMessage;
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!name.trim()) {
      setError(t('profile.nameRequired'));
      return;
    }
    if (!email.trim()) {
      setError(t('auth.emailRequired'));
      return;
    }
    // Same rule the API applies: catch "john@gmail" before the round trip.
    if (!isValidEmail(email)) {
      setError(t('auth.invalidEmail'));
      return;
    }
    if (!phone.trim()) {
      setError(t('auth.phoneRequired'));
      return;
    }
    if (!password.trim()) {
      setError(t('auth.passwordRequired'));
      return;
    }
    if (password.length < 6) {
      setError(t('auth.min6'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('auth.passwordsDoNotMatch'));
      return;
    }

    setLoading(true);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      const body: any = {
        email: email.trim().toLowerCase(),
        password: password.trim(),
        name: name.trim(),
        phone: phone.trim(),
        role: userType,
      };

      if (userType === 'owner') {
        // Owner registration is gated by a shared secret. It lives in an
        // inline field now — the native prompt() this replaces was the one
        // window-modal left in the flow, unstylable and untranslated.
        if (!ownerSecret.trim()) {
          setError(t('auth.ownerSecretRequired'));
          setLoading(false);
          return;
        }
        headers['x-owner-secret'] = ownerSecret.trim();
      }

      const response = await fetch(`${API_URL}/api/v1/auth/register`, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body),
      });

      const data = await response.json();

      if (data.success) {
        const { user, token } = data.data;

        localStorage.setItem('token', token);
        localStorage.setItem('user', JSON.stringify(user));
        // New accounts behave like "remember me" — stay logged in on reopen.
        localStorage.setItem('rememberMe', '1');
        // New accounts behave like "remember me" — mirror for src/proxy.ts.
        setSessionCookie(token, true);

        setSuccess(t('auth.registrationSuccess'));

        setTimeout(() => {
          if (user.role === 'client') {
            router.push('/client/dashboard');
          } else if (user.role === 'owner') {
            router.push('/owner/dashboard');
          } else {
            router.push('/');
          }
        }, 1500);
      } else {
        // ✅ Translate the error message from the API
        const translatedError = translateError(data.error || t('auth.registrationFailed'));
        setError(translatedError);
      }
    } catch (error) {
      // Unreachable API rather than a rejected signup — reported so it lands in
      // the owner's Errors dashboard instead of only the console.
      void reportError(error instanceof Error ? error : new Error('Registration request failed'), {
        severity: 'error',
      });
      setError(t('auth.serverError'));
    }

    setLoading(false);
  };

  // Only Client and Owner options (Barber removed)
  const accountTypes = ACCOUNT_TYPES;

  const isRTL = dir === 'rtl';

  return (
    <div className="cool-portal brand-theme min-h-dvh flex bg-gray-50 dark:bg-gray-950 relative">
      <CursorGlow />
      <div className="absolute top-4 end-4 z-50 flex items-center gap-2">
        <ThemeToggle compact />
        <LanguageSwitcher />
      </div>
      {/* ---------- LEFT BRAND PANEL ---------- */}
      <div className="panel-deep hidden lg:flex w-[45%] relative overflow-hidden text-white flex-col justify-between p-12">
        {/* The whole panel is one 3D scene: this wrapper carries the camera
            (useSceneCamera orbits .scene-3d) while the panel itself keeps
            overflow-hidden for the blurred aurora lobes. The wrapper is
            absolutely positioned, so mounting it late cannot move a pixel —
            which is why it can wait for `wide` instead of being rendered
            invisible on every phone. */}
        {wide && (
          <div className="scene-3d scene-3d--fill">
            <div className="aurora" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <FlowField onDark />
            <div className="grid-floor" aria-hidden="true" />
          </div>
        )}

        <Link href="/" data-reveal className="relative flex items-center gap-2.5">
          <span className="brand-mark w-9 h-9 rounded-xl bg-gradient-to-br from-blue-400 to-blue-600 flex items-center justify-center shadow-lg">
            <IconScissors width={17} height={17} />
          </span>
          <span className="font-display text-2xl font-bold tracking-tight">
            {BRAND.shortName} <span className="text-blue-400">{BRAND.name.split(' ').slice(1).join(' ')}</span>
          </span>
        </Link>

        <div className="relative" data-reveal style={{ '--reveal-delay': '120ms' } as React.CSSProperties}>
          <h2 className="font-display text-4xl font-bold leading-tight tracking-tight">
            {t('register.brandTitle1')}
            <br />
            <span className="text-blue-400">{t('register.brandTitle2')}</span>
          </h2>
          <p className="mt-5 text-gray-400 leading-relaxed max-w-sm">
            {t('register.brandSub')}
          </p>

          <div className="mt-10 space-y-4">
            {[
              'register.feature1',
              'register.feature2',
              'register.feature3',
            ].map((key, i) => (
              <div key={i} className="flex items-center gap-3 text-sm text-gray-300">
                <span className="w-6 h-6 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center flex-shrink-0">
                  <IconCheck width={13} height={13} />
                </span>
                {t(key)}
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-gray-500" data-reveal style={{ '--reveal-delay': '260ms' } as React.CSSProperties}>
          © {new Date().getFullYear()} {BRAND.name} — {t('register.footer')}
        </p>
      </div>

      {/* ---------- RIGHT FORM PANEL ---------- */}
      {/* `relative` is what bounds the line art: `.lineart` is absolutely
          positioned, so it fills this panel and clips itself to it. Below lg
          this panel is the whole page — the brand panel above is `hidden` — so
          this is the only copy, and globals.css hides it from lg up. */}
      <div className="flex-1 flex items-center justify-center px-5 py-12 relative">
        <BarberLineArt className="auth-art" variant="auth-tall" />
        {/* The entrance replaces the one-shot `animate-fade-up` this column
            used to carry: same rise, but staggered block by block so the
            heading lands before the form and the sign-in link last. `z-10`
            keeps the column above the absolutely positioned backdrop. */}
        <div className="w-full max-w-md relative z-10">
          <Link href="/login" data-reveal className={`text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 flex items-center gap-1.5 mb-6 ${isRTL ? 'flex-row-reverse' : ''}`}>
            ← {t('common.back')}
          </Link>

          {/* Mobile brand */}
          <div className="lg:hidden flex items-center justify-center gap-2.5 mb-6" data-reveal>
            <span className="brand-mark w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center text-white">
              <IconScissors width={17} height={17} />
            </span>
            <span className="font-display text-2xl font-bold text-gray-900 dark:text-gray-100">
              {BRAND.shortName} <span className="gradient-text">{BRAND.name.split(' ').slice(1).join(' ')}</span>
            </span>
          </div>

          <div
            className={`text-center lg:text-left ${isRTL ? 'lg:text-right' : ''}`}
            data-reveal
            style={{ '--reveal-delay': '80ms' } as React.CSSProperties}
          >
            <h1 className="font-display text-4xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              <KineticWords text={t('auth.createAccount')} />
            </h1>
            <p className="mt-2 text-gray-500 dark:text-gray-400">{t('register.subtitle')}</p>
          </div>

          <div className="card-beam-wrap" data-reveal style={{ '--reveal-delay': '160ms' } as React.CSSProperties}>
          <div ref={formCardRef} className="card border-beam spot-card p-7 sm:p-8">
            {error && (
              <div className="mb-5 p-3.5 bg-red-50 dark:bg-red-950/50 border border-red-100 dark:border-red-900/50 rounded-xl text-red-600 dark:text-red-400 text-sm whitespace-pre-line flex gap-2.5">
                <span>⚠</span>
                <span>{error}</span>
              </div>
            )}
            {success && (
              <div className="mb-5 p-3.5 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-100 dark:border-emerald-900/50 rounded-xl text-emerald-700 dark:text-emerald-400 text-sm flex gap-2.5">
                <span>✓</span>
                <span>{success}</span>
              </div>
            )}

            <form onSubmit={handleRegister} className="auth-form space-y-4">
              {/* Account Type - Only Client and Owner (Barber removed) */}
              <div>
                <label className="label">{t('auth.accountType')}</label>
                <div className="grid grid-cols-2 gap-2">
                  {accountTypes.map((acc) => (
                    <button
                      key={acc.key}
                      type="button"
                      onClick={() => {
                        setUserType(acc.key);
                        // A refusal tied to the previous tab ("Owner
                        // registration is restricted") must not outlive the
                        // switch to the other account type.
                        setError('');
                      }}
                      className={`py-3 rounded-xl border text-sm font-medium transition-all flex flex-col items-center gap-1.5 ${
                        userType === acc.key ? acc.active : acc.idle
                      }`}
                    >
                      <acc.icon width={20} height={20} />
                      {t(acc.label)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Owner registration is gated by a shared secret. Inline and
                  translated — the native prompt() this replaces was
                  unstylable and unreachable to screen readers. */}
              {userType === 'owner' && (
                <div>
                  <label className="label">{t('auth.ownerSecretLabel')}</label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                      <IconLock width={16} height={16} />
                    </span>
                    <input
                      type="password"
                      value={ownerSecret}
                      onChange={(e) => setOwnerSecret(e.target.value)}
                      placeholder={t('auth.ownerSecretPlaceholder')}
                      className="input !pl-10"
                      autoComplete="off"
                    />
                  </div>
                </div>
              )}

              {/* Name */}
              <div>
                <label className="label">{t('auth.fullName')}</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                    <IconUser width={16} height={16} />
                  </span>
                  <input
                    ref={nameRef}
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('register.namePlaceholder')}
                    className="input !pl-10"
                    autoComplete="name"
                  />
                </div>
              </div>

              {/* Email */}
              <div>
                <label className="label">{t('auth.email')}</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                    <IconMail width={16} height={16} />
                  </span>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t('auth.emailPlaceholder')}
                    className="input !pl-10"
                    autoCapitalize="none"
                    autoComplete="email"
                  />
                </div>
              </div>

              {/* Phone */}
              <div>
                <label className="label">{t('auth.phone')}</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                    <IconPhone width={16} height={16} />
                  </span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={t('register.phonePlaceholder')}
                    className="input !pl-10"
                    autoComplete="tel"
                  />
                </div>
              </div>

              {/* Password */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">{t('auth.password')}</label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                      <IconLock width={16} height={16} />
                    </span>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t('auth.min6')}
                      className="input !pl-10 !pr-9"
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? t('common.hidePassword') : t('common.showPassword')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
                      tabIndex={-1}
                    >
                      {showPassword ? <IconEyeOff width={15} height={15} /> : <IconEye width={15} height={15} />}
                    </button>
                  </div>
                  {/* Live strength meter — advisory only. */}
                  {password && (
                    <div className="mt-2 flex items-center gap-2" aria-hidden="true">
                      <div className="flex flex-1 gap-1">
                        {[0, 1, 2, 3].map((i) => (
                          <span
                            key={i}
                            className={`h-1 flex-1 rounded-full transition-colors duration-300 ${
                              i < Math.max(passwordScore(password), 1)
                                ? PWD_STRENGTH_COLORS[passwordScore(password) - 1]
                                : 'bg-gray-200 dark:bg-gray-700'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                        {t(PWD_STRENGTH_LABELS[Math.max(passwordScore(password), 1) - 1])}
                      </span>
                    </div>
                  )}
                </div>
                <div>
                  <label className="label">{t('auth.confirmPassword')}</label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                      <IconLock width={16} height={16} />
                    </span>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder={t('register.confirmPasswordPlaceholder')}
                      className="input !pl-10"
                      autoComplete="new-password"
                    />
                  </div>
                </div>
              </div>

              <button type="submit" disabled={loading} className="btn-primary btn-shine w-full !py-3 mt-1">
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <svg className="animate-spin -ml-1 h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    {t('register.creating')}
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-2">
                    {t('auth.createAccount')}
                    <IconArrowRight width={17} height={17} />
                  </span>
                )}
              </button>
            </form>
          </div>
          </div>

          <p
            className={`mt-6 text-center text-sm text-gray-500 dark:text-gray-400 ${isRTL ? 'text-right' : ''}`}
            data-reveal
            style={{ '--reveal-delay': '260ms' } as React.CSSProperties}
          >
            {t('auth.alreadyHave')}{' '}
            <Link href="/login" className="font-semibold text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300">
              {t('auth.signIn')}
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}