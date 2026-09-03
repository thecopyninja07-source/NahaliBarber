'use client';

// frontend/src/components/InstallAppButton.tsx
// "Get the App" install button.
// - Chrome / Edge / Android: tries the NATIVE install dialog via beforeinstallprompt
//   (the same dialog as "Install page as app…").
// - If the native dialog isn't offered (yet), the button ALWAYS shows on
//   install-capable browsers and opens a device-aware how-to modal instead:
//     iOS     → Share → Add to Home Screen (the only way to install AND to get
//               notifications on iPhone).
//     Android → Chrome menu → Install app / Add to Home screen.
//     Desktop → Browser menu → Install page as app.
// - variant="compact": icon-only (or icon+label) button for sidebars/navbars.
// - Hides itself once the app is already installed.

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/lib/i18n';
import { isStandalonePWA } from '@/lib/pwa';
import { IconDownload } from '@/components/icons';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type InstallMode = 'ios' | 'android' | 'desktop';

interface InstallAppButtonProps {
  tone?: 'light' | 'dark';
  variant?: 'full' | 'compact';
  showLabel?: boolean;
}

const TITLE_KEYS: Record<InstallMode, string> = {
  ios: 'install.iosTitle',
  android: 'install.androidTitle',
  desktop: 'install.desktopTitle',
};

const STEP_KEYS: Record<InstallMode, string[]> = {
  ios: ['install.iosStep1', 'install.iosStep2', 'install.iosStep3'],
  android: ['install.androidStep1', 'install.androidStep2', 'install.androidStep3'],
  desktop: ['install.desktopStep1', 'install.desktopStep2', 'install.desktopStep3'],
};

const DEVICE_EMOJI: Record<InstallMode, string> = {
  ios: '🍎',
  android: '🤖',
  desktop: '🖥️',
};

const BENEFIT_KEYS = ['install.benefit1', 'install.benefit2', 'install.benefit3'];

export default function InstallAppButton({
  tone = 'light',
  variant = 'full',
  showLabel = false,
}: InstallAppButtonProps) {
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [mode, setMode] = useState<InstallMode>('desktop');
  const deferredRef = useRef<BeforeInstallPromptEvent | null>(null);

  // We only know the browser (navigator) AFTER hydration, so we render nothing
  // until mounted — otherwise the server HTML (no navigator → null) would
  // mismatch the client's first render (navigator exists → button shows).
  useEffect(() => setMounted(true), []);

  // Already running as an installed app (desktop PWA, Android, or iOS standalone)?
  const standalone = isStandalonePWA();

  // Chrome / Edge / Opera / Samsung (desktop + Android) support native install.
  const isChromium =
    typeof navigator !== 'undefined' &&
    /Chrome|Edg\/|OPR|SamsungBrowser/i.test(navigator.userAgent);

  // iOS Safari — no native install prompt; Add to Home Screen is the only route.
  // Note: iPads on iPadOS 13+ report a Mac user-agent, so we catch them via the
  // touch capability (Macs can't install this app anyway).
  const isIos =
    typeof navigator !== 'undefined' &&
    (/iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  const isAndroid =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

  useEffect(() => {
    if (standalone) {
      setInstalled(true);
      return;
    }

    const onBeforePrompt = (event: Event) => {
      // Chrome/Edge fire this when the site is installable. We prevent the
      // automatic mini-infobar so WE control when the dialog appears.
      event.preventDefault();
      deferredRef.current = event as BeforeInstallPromptEvent;
    };

    const onAppInstalled = () => {
      setInstalled(true);
      deferredRef.current = null;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowHelp(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('beforeinstallprompt', onBeforePrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforePrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [standalone]);

  const handleClick = useCallback(async () => {
    const prompt = deferredRef.current;

    // 1) Chrome / Edge / Android: fire the native install dialog
    if (prompt) {
      setInstalling(true);
      try {
        await prompt.prompt();
        const choice = await prompt.userChoice;
        if (choice.outcome === 'accepted') {
          setInstalled(true);
          deferredRef.current = null;
        }
      } catch (error) {
        console.error('Install prompt error:', error);
      } finally {
        setInstalling(false);
      }
      return;
    }

    // 2) No native prompt available (yet): show the right device guide.
    setMode(isIos ? 'ios' : isAndroid ? 'android' : 'desktop');
    setShowHelp(true);
  }, [isIos, isAndroid]);

  // Hide until hydrated, when the app is already installed, or on browsers that
  // can't install web apps at all (Firefox / Safari on desktop).
  if (!mounted || installed || (!isChromium && !isIos)) return null;

  const label = t('install.button');

  // Rendered through a portal to <body> so the fixed overlay is always
  // positioned against the viewport — an animated/transformed ancestor (e.g.
  // the hero's animate-fade-up) would otherwise hijack its containing block
  // and push the modal off-center.
  const modal =
    showHelp &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={t(TITLE_KEYS[mode])}
    >
      {/* Backdrop — click to close */}
      <div
        className="absolute inset-0 bg-gray-950/50 backdrop-blur-sm"
        onClick={() => setShowHelp(false)}
      />
      {/* m-auto keeps the card perfectly centered on screen, and scrolls it
          gracefully on short viewports instead of clipping. */}
      <div className="relative m-auto w-full max-w-md rounded-2xl bg-white shadow-2xl border border-gray-200 overflow-hidden animate-modal-in">
        {/* Gold accent bar */}
        <div className="h-1.5 bg-gradient-to-r from-gold-500 to-gold-600" />
        <div className="p-6 text-start">
        <button
          onClick={() => setShowHelp(false)}
          aria-label={t('notifications.dismiss')}
          className="absolute top-4 end-4 w-8 h-8 flex items-center justify-center rounded-lg bg-gray-100 text-gray-500 hover:bg-gray-200 hover:text-gray-700 transition-colors"
        >
          ✕
        </button>

        {/* Header: device + title */}
        <div className="flex items-center gap-3 pe-8">
          <span className="w-12 h-12 rounded-xl bg-gold-100 flex items-center justify-center text-2xl flex-shrink-0">
            {DEVICE_EMOJI[mode]}
          </span>
          <div>
            <p className="text-base font-bold text-gray-900 leading-tight">
              {t(TITLE_KEYS[mode])}
            </p>
            <p className="text-[11px] text-gray-400 mt-0.5">{t('install.tagline')}</p>
          </div>
        </div>

        {/* Why install — the payoff first */}
        <div className="mt-4 space-y-1.5">
          {BENEFIT_KEYS.map((key) => (
            <div
              key={key}
              className="flex items-center gap-2.5 rounded-lg bg-gray-50 border border-gray-100 px-3 py-2"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-gold-500 flex-shrink-0" />
              <span className="text-xs text-gray-700 leading-snug">{t(key)}</span>
            </div>
          ))}
        </div>

        {/* Device-specific steps */}
        <p className="mt-4 text-[10px] font-semibold uppercase tracking-widest text-gray-400">
          {t('install.stepsLabel')}
        </p>
        <ol className="mt-2 space-y-3 text-sm text-gray-700">
          {STEP_KEYS[mode].map((key, i) => (
            <li key={key} className="flex gap-3 items-start">
              <span className="w-6 h-6 rounded-full bg-gold-100 text-gold-700 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">
                {i + 1}
              </span>
              <span className="leading-relaxed">{t(key)}</span>
            </li>
          ))}
        </ol>

        {/* Footer note */}
        {mode === 'ios' ? (
          <p className="mt-4 text-[11px] text-gold-700 bg-gold-50 border border-gold-100 rounded-lg px-3 py-2 leading-relaxed">
            ⚠️ {t('install.iosNote')}
          </p>
        ) : (
          <p className="mt-4 text-[11px] text-gray-400 leading-relaxed">
            💡 {t('install.fallbackNote')}
          </p>
        )}
        </div>
      </div>
      </div>,
      document.body
    );

  // ============================================================
  // COMPACT: sidebar / navbar button
  // ============================================================
  if (variant === 'compact') {
    return (
      <div className="relative">
        <button
          onClick={handleClick}
          disabled={installing}
          title={label}
          aria-label={label}
          className={
            showLabel
              ? 'w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium text-gray-600 hover:text-gold-700 hover:bg-gold-50 border border-gray-200 hover:border-gold-300 transition-all duration-200 disabled:opacity-60'
              : 'inline-flex items-center justify-center w-10 h-10 rounded-xl border border-gray-200 text-gray-500 hover:text-gold-700 hover:border-gold-300 hover:bg-gold-50 transition-all duration-200 disabled:opacity-60'
          }
        >
          {installing ? (
            <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin flex-shrink-0" />
          ) : (
            <IconDownload width={17} height={17} className="flex-shrink-0" />
          )}
          {showLabel && <span>{installing ? t('install.installing') : label}</span>}
        </button>
        {modal}
      </div>
    );
  }

  // ============================================================
  // FULL: landing page button
  // ============================================================
  const buttonClass =
    tone === 'dark'
      ? 'inline-flex items-center justify-center gap-2 rounded-xl px-8 py-3.5 text-sm font-semibold text-white border border-white/25 bg-white/5 hover:bg-white/10 transition-all duration-200 disabled:opacity-60'
      : 'btn-secondary !px-8 !py-3.5 !text-base';

  return (
    <div className="relative">
      <button onClick={handleClick} disabled={installing} className={buttonClass}>
        {installing ? (
          <>
            <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
            {t('install.installing')}
          </>
        ) : (
          <>
            <IconDownload width={18} height={18} />
            {label}
          </>
        )}
      </button>
      {modal}
    </div>
  );
}
