// frontend/src/app/(auth)/login/page.tsx
// Login Page — Premium design with demo access

'use client';

import { useState, useEffect, useRef } from 'react';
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
  IconMail,
  IconLock,
  IconEye,
  IconEyeOff,
  IconArrowRight,
  IconCheck,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

export default function LoginPage() {
  const router = useRouter();
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const emailRef = useRef<HTMLInputElement>(null);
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
    emailRef.current?.focus();
  }, []);

  // Arriving from reportAuthExpired(): explain why the session ended, so the
  // redirect does not look like a random logout.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('expired')) {
      setError(t('auth.sessionExpired'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!email || !password) {
      setError(t('auth.fillFields'));
      return;
    }

    // Answer an obviously malformed address here: the server would refuse it
    // too, and its refusal surfaces as "invalid email or password", which sends
    // the user hunting for a password problem instead of a typo.
    if (!isValidEmail(email)) {
      setError(t('auth.invalidEmail'));
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(`${API_URL}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password: password.trim(),
        }),
      });

      const data = await response.json();

      if (data.success) {
        const { user, token } = data.data;

        localStorage.setItem('token', token);
        localStorage.setItem('user', JSON.stringify(user));
        // Remember me → session survives closing the app.
        // Unchecked → session is cleared on the next app launch (SessionGuard).
        localStorage.setItem('rememberMe', rememberMe ? '1' : '0');
        // Server-readable mirror: src/proxy.ts guards portal routes before render.
        setSessionCookie(token, rememberMe);

        if (user.role === 'client') {
          router.push('/client/dashboard');
        } else if (user.role === 'barber') {
          router.push('/barber/dashboard');
        } else if (user.role === 'owner') {
          router.push('/owner/dashboard');
        } else {
          router.push('/');
        }
      } else {
        // Prefer the API's errorCode, which is already an i18n key; otherwise
        // fall back to matching its message. Anything unrecognised is reported
        // as bad credentials, which is the honest default here.
        const errorMsg = data.error || data.message || '';
        const errorCode = data.errorCode;

        let finalError = t('auth.invalidCreds');

        if (errorCode) {
          const translated = t(errorCode);
          if (translated && translated !== errorCode) finalError = translated;
        } else {
          const msg = errorMsg.toLowerCase();
          if (msg.includes('deactivated') || msg.includes('disabled') || msg.includes('inactive')) {
            finalError = t('auth.accountDeactivated');
          }
        }

        setError(finalError);
      }
    } catch (error) {
      // A thrown fetch means the API is unreachable, not that the credentials
      // were wrong. Surface it to the Errors dashboard — the app's monitor
      // captures uncaught errors but not console output, so a plain
      // console.error here would leave the owner with no visible signal.
      void reportError(error instanceof Error ? error : new Error('Login request failed'), {
        severity: 'error',
      });
      setError(t('auth.serverError'));
    }

    setLoading(false);
  };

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
            {t('login.brandTitle1')}
            <br />
            <span className="text-blue-400">{t('login.brandTitle2')}</span>
          </h2>
          <p className="mt-5 text-gray-400 leading-relaxed max-w-sm">
            {t('login.brandSub')}
          </p>

          <div className="mt-10 space-y-4">
            {[
              'login.feature1',
              'login.feature2',
              'login.feature3',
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
          © {new Date().getFullYear()} {BRAND.name} — {t('login.footer')}
        </p>
      </div>

      {/* ---------- RIGHT FORM PANEL ---------- */}
      {/* `relative` is what bounds the line art: `.lineart` is absolutely
          positioned, so it fills this panel and clips itself to it. Below lg
          this panel is the whole page — the brand panel above is `hidden` — so
          this is the only copy, and globals.css hides it from lg up. */}
      <div className="flex-1 flex items-center justify-center px-5 py-12 relative">
        <BarberLineArt className="auth-art" variant="auth" />
        {/* The entrance replaces the one-shot `animate-fade-up` this column
            used to carry: same rise, but staggered block by block so the
            heading lands before the form and the sign-up link last. `z-10`
            keeps the column above the absolutely positioned backdrop. */}
        <div className="w-full max-w-md relative z-10">
          {/* Mobile brand */}
          <div className="lg:hidden flex items-center justify-center gap-2.5 mb-8" data-reveal>
            <span className="brand-mark w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center text-white">
              <IconScissors width={17} height={17} />
            </span>
            <span className="font-display text-2xl font-bold text-gray-900 dark:text-gray-100">
              {BRAND.shortName} <span className="gradient-text">{BRAND.name.split(' ').slice(1).join(' ')}</span>
            </span>
          </div>

          <div className="text-center lg:text-left" data-reveal style={{ '--reveal-delay': '80ms' } as React.CSSProperties}>
            <h1 className="font-display text-4xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              <KineticWords text={t('auth.welcomeBack')} />
            </h1>
            <p className="mt-2 text-gray-500 dark:text-gray-400">{t('auth.subtitle')}</p>
          </div>

          <div className="card-beam-wrap" data-reveal style={{ '--reveal-delay': '160ms' } as React.CSSProperties}>
          <div ref={formCardRef} className="card border-beam spot-card p-7 sm:p-8">
            {error && (
              <div className="mb-5 p-3.5 bg-red-50 dark:bg-red-950/50 border border-red-100 dark:border-red-900/50 rounded-xl text-red-600 dark:text-red-400 text-sm whitespace-pre-line flex gap-2.5">
                <span>⚠</span>
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleLogin} className="auth-form space-y-5">
              <div>
                <label className="label">{t('auth.email')}</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                    <IconMail width={17} height={17} />
                  </span>
                  <input
                    ref={emailRef}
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

              <div>
                <label className="label">{t('auth.password')}</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400">
                    <IconLock width={17} height={17} />
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('login.passwordPlaceholder')}
                    className="input !pl-10 !pr-11"
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? t('common.hidePassword') : t('common.showPassword')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
                    tabIndex={-1}
                  >
                    {showPassword ? <IconEyeOff width={17} height={17} /> : <IconEye width={17} height={17} />}
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 rounded accent-blue-600 cursor-pointer"
                />
                <span className="text-sm text-gray-600 dark:text-gray-400">{t('auth.rememberMe')}</span>
              </label>

              <button type="submit" disabled={loading} className="btn-primary btn-shine w-full !py-3">
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <svg className="animate-spin -ml-1 h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    {t('auth.signingIn')}
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-2">
                    {t('auth.signIn')}
                    <IconArrowRight width={17} height={17} />
                  </span>
                )}
              </button>
            </form>
          </div>
          </div>

          <p className="mt-7 text-center text-sm text-gray-500 dark:text-gray-400" data-reveal style={{ '--reveal-delay': '260ms' } as React.CSSProperties}>
            {t('auth.newTo')}{' '}
            <Link href="/register" className="font-semibold text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300">
              {t('auth.createAccount')}
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}