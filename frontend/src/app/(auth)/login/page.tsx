// frontend/src/app/(auth)/login/page.tsx
// Login Page — Premium design with demo access

'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import { useI18n } from '@/lib/i18n';
import { BRAND } from '@/lib/brand';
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

  useEffect(() => {
    if (emailRef.current) {
      emailRef.current.focus();
    }
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!email || !password) {
      setError(t('auth.fillFields'));
      return;
    }

    setLoading(true);

    try {
      console.log('📤 Sending login request:', { email });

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

      console.log('🔴 Response status:', response.status);

      const data = await response.json();
      console.log('🔴 FULL RESPONSE:', JSON.stringify(data, null, 2));
      console.log('🔴 data.success:', data.success);
      console.log('🔴 data.errorCode:', data.errorCode);
      console.log('🔴 data.error:', data.error);
      console.log('🔴 data.message:', data.message);

      if (data.success) {
        const { user, token } = data.data;

        localStorage.setItem('token', token);
        localStorage.setItem('user', JSON.stringify(user));
        // Remember me → session survives closing the app.
        // Unchecked → session is cleared on the next app launch (SessionGuard).
        localStorage.setItem('rememberMe', rememberMe ? '1' : '0');

        console.log('✅ Login successful:', user.name);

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
        const errorMsg = data.error || data.message || '';
        const errorCode = data.errorCode;

        console.log('🔴 errorMsg:', errorMsg);
        console.log('🔴 errorCode:', errorCode);

        let finalError = t('auth.invalidCreds');

        // ✅ Try to translate using errorCode first
        if (errorCode) {
          const translated = t(errorCode);
          console.log('🔴 t(errorCode) result:', translated);
          if (translated && translated !== errorCode) {
            finalError = translated;
            console.log('✅ Using translated error from errorCode');
          }
        } else {
          const msg = errorMsg.toLowerCase();
          console.log('🔴 Lowercase message:', msg);

          if (msg.includes('deactivated') || msg.includes('disabled') || msg.includes('inactive')) {
            finalError = t('auth.accountDeactivated');
            console.log('✅ Detected deactivated account');
          } else if (msg.includes('invalid') || msg.includes('incorrect')) {
            finalError = t('auth.invalidCreds');
            console.log('✅ Detected invalid credentials');
          } else {
            finalError = t('auth.invalidCreds');
            console.log('⚠️ No pattern matched, using fallback');
          }
        }

        console.log('🔴 FINAL ERROR SET:', finalError);
        setError(finalError);
      }
    } catch (error) {
      console.error('Login error:', error);
      setError(
        'Cannot connect to server.\n\nMake sure:\n1. Server is running (node server.js)\n2. Using correct port'
      );
    }

    setLoading(false);
  };

  return (
    <div className="min-h-dvh flex bg-gray-50 dark:bg-gray-950 relative">
      <div className="absolute top-4 end-4 z-50">
        <LanguageSwitcher />
      </div>
      {/* ---------- LEFT BRAND PANEL ---------- */}
      <div className="hidden lg:flex w-[45%] relative overflow-hidden bg-gradient-to-br from-gray-950 via-gray-900 to-gray-950 text-white flex-col justify-between p-12">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute -top-24 -right-24 w-96 h-96 rounded-full bg-gold-500/20 blur-3xl" />
          <div className="absolute bottom-0 -left-16 w-80 h-80 rounded-full bg-gold-600/10 blur-3xl" />
        </div>

        <Link href="/" className="relative flex items-center gap-2.5">
          <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-gold-400 to-gold-600 flex items-center justify-center shadow-lg">
            <IconScissors width={17} height={17} />
          </span>
          <span className="font-[var(--font-display)] text-2xl font-bold tracking-tight">
            {BRAND.shortName} <span className="text-gold-400">{BRAND.name.split(' ').slice(1).join(' ')}</span>
          </span>
        </Link>

        <div className="relative">
          <h2 className="font-[var(--font-display)] text-4xl font-bold leading-tight tracking-tight">
            {t('login.brandTitle1')}
            <br />
            <span className="text-gold-400">{t('login.brandTitle2')}</span>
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
                <span className="w-6 h-6 rounded-full bg-gold-500/20 text-gold-400 flex items-center justify-center flex-shrink-0">
                  <IconCheck width={13} height={13} />
                </span>
                {t(key)}
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-gray-500">
          © {new Date().getFullYear()} {BRAND.name} — {t('login.footer')}
        </p>
      </div>

      {/* ---------- RIGHT FORM PANEL ---------- */}
      <div className="flex-1 flex items-center justify-center px-5 py-12">
        <div className="w-full max-w-md animate-fade-up">
          {/* Mobile brand */}
          <div className="lg:hidden flex items-center justify-center gap-2.5 mb-8">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white">
              <IconScissors width={17} height={17} />
            </span>
            <span className="font-[var(--font-display)] text-2xl font-bold text-gray-900 dark:text-gray-100">
              {BRAND.shortName} <span className="gradient-text">{BRAND.name.split(' ').slice(1).join(' ')}</span>
            </span>
          </div>

          <div className="text-center lg:text-left">
            <h1 className="font-[var(--font-display)] text-4xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('auth.welcomeBack')}
            </h1>
            <p className="mt-2 text-gray-500 dark:text-gray-400">{t('auth.subtitle')}</p>
          </div>

          <div className="mt-8 card p-7 sm:p-8">
            {error && (
              <div className="mb-5 p-3.5 bg-red-50 dark:bg-red-950/50 border border-red-100 dark:border-red-900/50 rounded-xl text-red-600 dark:text-red-400 text-sm whitespace-pre-line flex gap-2.5">
                <span>⚠</span>
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-5">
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
                  className="w-4 h-4 rounded accent-gold-600 cursor-pointer"
                />
                <span className="text-sm text-gray-600 dark:text-gray-400">{t('auth.rememberMe')}</span>
              </label>

              <button type="submit" disabled={loading} className="btn-primary w-full !py-3">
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

          <p className="mt-7 text-center text-sm text-gray-500 dark:text-gray-400">
            {t('auth.newTo')}{' '}
            <Link href="/register" className="font-semibold text-gold-700 dark:text-gold-400 hover:text-gold-800 dark:hover:text-gold-300">
              {t('auth.createAccount')}
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}