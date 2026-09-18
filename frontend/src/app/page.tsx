// frontend/src/app/page.tsx
// Barber Shop — Premium Landing Page

'use client';

import Link from "next/link";
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import InstallAppButton from "@/components/InstallAppButton";
import { useI18n } from "@/lib/i18n";
import { BRAND } from "@/lib/brand";
import {
  IconScissors,
  IconCalendar,
  IconClock,
  IconMessage,
  IconShield,
  IconAward,
  IconGift,
  IconSparkles,
  IconArrowRight,
  IconStar,
  IconPhone,
  IconMail,
  IconMapPin,
} from "@/components/icons";

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// The settings endpoint stores each day as "HH:MM-HH:MM", or the literal
// "closed" — not as { enabled, open, close } objects. Reading it as objects was
// why the old hero could never display today's hours or its open state.
interface ShopSettings {
  shop_name: string;
  address: string;
  phone: string;
  email: string;
  working_hours: Record<string, string>;
  timezone: string;
}

const services = [
  { icon: IconScissors, titleKey: "home.svcHaircut", descKey: "home.svcHaircutDesc", price: "25€", duration: "45 min" },
  { icon: IconSparkles, titleKey: "home.svcShave", descKey: "home.svcShaveDesc", price: "18€", duration: "30 min" },
  { icon: IconAward, titleKey: "home.svcBeard", descKey: "home.svcBeardDesc", price: "15€", duration: "25 min" },
  { icon: IconScissors, titleKey: "home.svcCombo", descKey: "home.svcComboDesc", price: "38€", duration: "70 min" },
];

const features = [
  { icon: IconCalendar, titleKey: "home.featBooking", descKey: "home.featBookingDesc" },
  { icon: IconMessage, titleKey: "home.featMessaging", descKey: "home.featMessagingDesc" },
  { icon: IconAward, titleKey: "home.featLoyalty", descKey: "home.featLoyaltyDesc" },
  { icon: IconShield, titleKey: "home.featCredibility", descKey: "home.featCredibilityDesc" },
  { icon: IconGift, titleKey: "home.featOffers", descKey: "home.featOffersDesc" },
  { icon: IconSparkles, titleKey: "home.featPremium", descKey: "home.featPremiumDesc" },
];

const reviews = [
  { name: "Youssef A.", textKey: "home.review1", rating: 5 },
  { name: "Karim B.", textKey: "home.review2", rating: 5 },
  { name: "Omar T.", textKey: "home.review3", rating: 5 },
];

// Hero ticker. Pure décor — the strip is aria-hidden, the real service list
// is the accessible content in the section below.
const ticker = [
  "home.svcHaircut",
  "home.svcShave",
  "home.svcBeard",
  "home.svcCombo",
  "home.featBooking",
  "home.featLoyalty",
  "home.featPremium",
  "home.featCredibility",
];

export default function Home() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [shopSettings, setShopSettings] = useState<ShopSettings | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [now, setNow] = useState<Date | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // ============================================
  // SESSION LIFECYCLE: remember-me + auto-open account
  // ============================================
  // - "Remember me" unchecked → the session lives only until the app closes.
  //   A fresh launch has empty sessionStorage, so clear it exactly once per
  //   launch (never on ordinary client-side navigation back to "/").
  // - Logged in → skip the landing page and open straight into the dashboard.
  useEffect(() => {
    try {
      if (
        localStorage.getItem('rememberMe') === '0' &&
        !sessionStorage.getItem('sessionCleared')
      ) {
        sessionStorage.setItem('sessionCleared', '1');
        localStorage.removeItem('token');
        localStorage.removeItem('user');
      }

      const token = localStorage.getItem('token');
      if (token) {
        let user: { role?: string } | null = null;
        const storedUser = localStorage.getItem('user');
        if (storedUser) {
          try {
            user = JSON.parse(storedUser);
          } catch {}
        }
        if (user?.role === 'client') router.replace('/client/dashboard');
        else if (user?.role === 'barber') router.replace('/barber/dashboard');
        else if (user?.role === 'owner') router.replace('/owner/dashboard');
        else setCheckingSession(false);
        return;
      }
      setCheckingSession(false);
    } catch {
      setCheckingSession(false);
    }
  }, [router]);

  // ============================================
  // FETCH SHOP SETTINGS
  // ============================================
  useEffect(() => {
    const fetchShopSettings = async () => {
      try {
        const response = await fetch(`${API_URL}/api/shop/settings`);
        const data = await response.json();
        if (data.success) {
          setShopSettings(data.data);
        }
      } catch {
        // Backend offline — use default shop info (fallback values)
      }
    };

    fetchShopSettings();
  }, []);

  // ============================================
  // LIVE CLOCK + SCROLL REVEAL
  // ============================================
  // Ticking clock for the shop card. Null until mount, so a server-rendered
  // pass can never disagree with the client about the time.
  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Arm the reveal — but only once we can prove this document is actually
  // rendering. A background tab or an off-screen webview freezes the animation
  // timeline, so a transition started there never advances; arming the hidden
  // state in that situation would leave a page that looks blank the moment it
  // is finally looked at, with no way back. Waiting a tick and checking that
  // the animation clock moved costs one load its entrance animation and
  // nothing else. Reduced motion opts out for its usual reason.
  useEffect(() => {
    if (checkingSession) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const clock = () => Number(document.timeline?.currentTime ?? 0);
    const before = clock();
    const id = window.setTimeout(() => {
      const rendering = document.visibilityState === 'visible' && clock() !== before;
      if (rendering) rootRef.current?.classList.add('reveal-ready');
    }, 120);

    return () => window.clearTimeout(id);
  }, [checkingSession]);

  // Reveal on scroll. The hidden state is opted into by the `reveal-ready`
  // class armed above; this only decides *when* each element comes in.
  //
  // Deliberately a scroll sweep rather than an IntersectionObserver. A landing
  // page must never need an event to arrive in order to become readable, and
  // both IO callbacks and animation frames are suspended while a document is
  // not being rendered (a background tab, an embedded webview) — which would
  // leave the whole page invisible. This reveals whatever is on screen
  // synchronously, then measures directly on scroll, and the listener detaches
  // itself once every element is in.
  useEffect(() => {
    if (checkingSession) return;
    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
    if (!targets.length) return;

    let pending = targets;
    let lastY = window.scrollY;
    let lastH = window.innerHeight;

    const inViewport = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      // A bottom margin, so an element starts rising just before it is fully
      // on screen rather than animating up from behind the fold.
      return rect.top < window.innerHeight * 0.92 && rect.bottom > 0;
    };

    const detach = () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };

    const sweep = () => {
      pending = pending.filter((el) => {
        if (!inViewport(el)) return true;
        el.classList.add('is-revealed');
        return false;
      });
      if (!pending.length) detach();
    };

    function onScroll() {
      // Only re-measure when the viewport actually moved. Cheap, and it means
      // the handler does no work at all during a rubber-band scroll.
      if (window.scrollY === lastY && window.innerHeight === lastH) return;
      lastY = window.scrollY;
      lastH = window.innerHeight;
      sweep();
    }

    sweep();
    if (pending.length) {
      window.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onScroll, { passive: true });
    }

    return detach;
  }, [checkingSession]);

  // ============================================
  // GET SHOP NAME WITH FALLBACK
  // ============================================
  const shopName = shopSettings?.shop_name || BRAND.shortName;
  const shopAddress = shopSettings?.address || '123 Barber Street, Tunis, Tunisia';
  const shopPhone = shopSettings?.phone || '+216 12 345 678';
  const shopEmail = shopSettings?.email || 'contact@yourshop.com';

  // ============================================
  // GET TODAY'S HOURS
  // ============================================
  const getTodayHours = (): { enabled: boolean; open: string; close: string } | null => {
    const hours = shopSettings?.working_hours as Record<string, unknown> | undefined;
    if (!hours) return null;
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const value = hours[days[new Date().getDay()]];

    // Two shapes exist in the wild: the API stores "09:00-18:00" (or
    // "closed"), while the owner settings form reads and writes
    // { enabled, open, close }. Accept both, so a save from the console can't
    // leave this card blank.
    if (value && typeof value === 'object') {
      const day = value as { enabled?: boolean; open?: string; close?: string };
      return day.enabled === false || !day.open
        ? { enabled: false, open: '', close: '' }
        : { enabled: true, open: day.open, close: day.close ?? '' };
    }

    const [open, close] = typeof value === 'string' ? value.split('-') : [];
    if (!open || !close) return { enabled: false, open: '', close: '' };
    return { enabled: true, open: open.trim(), close: close.trim() };
  };

  const todayHours = getTodayHours();
  const isOpenToday = todayHours?.enabled;

  // ---- live status ----------------------------------------------------
  // Everything below is derived from the hours the owner actually
  // configured, so the card states something true instead of showing a
  // decorative "open" badge that is right twice a day.
  const toMinutes = (value?: string) => {
    if (!value) return null;
    const [h, m] = value.split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  };
  const openMins = toMinutes(todayHours?.open);
  const closeMins = toMinutes(todayHours?.close);
  const nowMins = now ? now.getHours() * 60 + now.getMinutes() : null;

  const isOpenNow = !!(
    isOpenToday &&
    openMins != null &&
    closeMins != null &&
    nowMins != null &&
    nowMins >= openMins &&
    nowMins < closeMins
  );

  // Share of today's opening window already gone — drives the card's bar.
  const dayProgress =
    isOpenToday && openMins != null && closeMins != null && closeMins > openMins && nowMins != null
      ? Math.min(Math.max((nowMins - openMins) / (closeMins - openMins), 0), 1)
      : null;

  const minutesLeft = closeMins != null && nowMins != null ? Math.max(closeMins - nowMins, 0) : null;
  const leftLabel =
    minutesLeft == null
      ? null
      : `${Math.floor(minutesLeft / 60)}h ${String(minutesLeft % 60).padStart(2, '0')}m`;

  // While the session check runs, show a loading screen instead of flashing
  // the landing content at a user who is about to be redirected.
  if (checkingSession) {
    return (
      <div className="min-h-dvh bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 dark:text-gray-400 mt-4 font-medium">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="cool-portal min-h-dvh bg-gray-50 text-gray-900 dark:text-gray-100 font-sans">
      {/* ---------- NAV ---------- */}
      <header className="sticky top-0 z-40 backdrop-blur-xl bg-gray-50/80 border-b border-gray-200/70 dark:border-gray-200/10">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group min-w-0">
            <span className="brand-mark w-9 h-9 rounded-xl bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white shadow-[var(--shadow-gold)] group-hover:scale-105 transition-transform flex-shrink-0">
              <IconScissors width={18} height={18} />
            </span>
            <span className="font-[var(--font-display)] text-xl font-bold tracking-tight max-[420px]:hidden">
              {shopName} <span className="gradient-text">{t('home.barberShop')}</span>
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-gray-600 dark:text-gray-400">
            <a href="#services" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navServices')}</a>
            <a href="#features" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navFeatures')}</a>
            <a href="#reviews" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navReviews')}</a>
            <a href="#contact" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.contact')}</a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <ThemeToggle compact />
            <LanguageSwitcher compact />
            <Link href="/login" className="btn-secondary !px-3.5 !py-2 hidden min-[420px]:inline-flex">
              {t('home.signIn')}
            </Link>
            <Link href="/register" className="btn-primary !px-3.5 !py-2">
              {t('home.getStarted')}
            </Link>
          </div>
        </div>
      </header>

      {/* ---------- HERO — the console stage ---------- */}
      <section className="hero-stage relative overflow-hidden">
        {/* Console-flavoured backdrop: blue aurora, drifting blueprint grid,
            one slow beam, five drifting motes. */}
        <div className="aurora" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="grid-veil" aria-hidden="true" />
        <div className="beam" aria-hidden="true" />
        <div className="hero-particles" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>

        <div className="max-w-6xl mx-auto px-5 sm:px-8 pt-14 pb-16 sm:pt-20 sm:pb-24 relative">
          {/* Two columns from lg up: the pitch, and a live card driven by the
              hours the owner configured. */}
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-center lg:gap-12">
          <div className="max-w-2xl" data-reveal>
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-white/15 bg-white/5 text-blue-200 text-xs font-semibold uppercase tracking-widest backdrop-blur-sm">
              <IconSparkles width={14} height={14} />
              {t('home.heroBadge')}
            </span>

            <h1 className="mt-6 font-[var(--font-display)] text-5xl sm:text-6xl lg:text-6xl xl:text-7xl font-bold leading-[1.05] tracking-tight text-white">
              {t('home.heroTitle1')}
              <br />
              <span className="gradient-text gradient-text-pan">{t('home.heroTitle2')}</span>
            </h1>

            <p className="mt-6 text-lg sm:text-xl text-slate-300 leading-relaxed max-w-xl">
              {t('home.heroSub')}
            </p>

            <div className="mt-9 flex flex-col sm:flex-row items-stretch sm:items-center gap-3.5">
              <Link href="/register" className="btn-primary !px-8 !py-3.5 !text-base">
                {t('home.createFree')}
                <IconArrowRight width={18} height={18} />
              </Link>
              <Link href="/login" className="btn-secondary !px-8 !py-3.5 !text-base">
                {t('home.imBarber')}
              </Link>
              {/* The open/closed line that used to live here (twice, in
                  separate mobile and desktop variants) now sits in the live
                  card below, which is always rendered. */}
              <InstallAppButton />
            </div>

            <div className="mt-9 flex flex-wrap items-stretch gap-3">
              {[
                { value: '4.9', suffix: '★', label: t('home.avgRating') },
                { value: '1k+', suffix: '', label: t('home.happyClients') },
                { value: '24/7', suffix: '', label: t('home.onlineBooking') },
              ].map((stat, i) => (
                <div
                  key={stat.label}
                  data-reveal
                  style={{ '--reveal-delay': `${200 + i * 80}ms` } as React.CSSProperties}
                  className="rounded-2xl border border-white/10 bg-white/[0.04] px-5 py-3 backdrop-blur-sm"
                >
                  <p className="text-2xl font-bold tabular-nums leading-none text-white">
                    {stat.value}
                    {stat.suffix && <span className="text-gold-400">{stat.suffix}</span>}
                  </p>
                  <p className="mt-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">{stat.label}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Live shop card — real status, real hours, live clock. */}
          <aside
            data-reveal
            style={{ '--reveal-delay': '160ms' } as React.CSSProperties}
            className="card sheen relative p-5"
          >
            {/* Console radar ring — spins on a circle just outside the card,
                so it never crosses the content. */}
            <div className="radar-ring" aria-hidden="true" />

            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest">
                <span className="relative flex h-2 w-2">
                  {isOpenNow && (
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
                  )}
                  <span className={`relative inline-flex h-2 w-2 rounded-full ${isOpenNow ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                </span>
                <span className={isOpenNow ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'}>
                  {isOpenNow ? t('home.openNow') : t('home.closed')}
                </span>
              </span>

              <span className="inline-flex items-center gap-1.5 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400">
                <IconClock width={13} height={13} />
                {now
                  ? now.toLocaleTimeString(locale === 'ar' ? 'ar-TN' : locale === 'fr' ? 'fr-FR' : 'en-GB', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '--:--'}
              </span>
            </div>

            <p className="mt-4 text-[11px] font-semibold uppercase tracking-widest text-gray-400 dark:text-gray-500">
              {t('home.todayHours')}
            </p>

            {todayHours?.enabled ? (
              <>
                <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums text-gray-900 dark:text-gray-50">
                  {todayHours.open}
                  <span className="mx-1 text-gray-300 dark:text-gray-600">–</span>
                  {todayHours.close}
                </p>
                {dayProgress != null && (
                  <div className="mt-3">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-200/80 dark:bg-gray-200/20">
                      <div
                        className="h-full rounded-full transition-all duration-1000 ease-[cubic-bezier(0.22,1,0.36,1)]"
                        style={{
                          width: `${Math.max(Math.round(dayProgress * 100), 2)}%`,
                          background: 'var(--grad-primary)',
                        }}
                      />
                    </div>
                    {leftLabel && (
                      <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                        {t('home.hoursLeft', { time: leftLabel })}
                      </p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="mt-1 text-sm font-semibold text-gray-500 dark:text-gray-400">
                {todayHours ? t('home.closed') : t('home.checkHours')}
              </p>
            )}

            <div className="mt-5 space-y-2 border-t border-gray-100 pt-4 text-sm dark:border-gray-200/30">
              <a
                href={`tel:${shopPhone.replace(/\s/g, '')}`}
                className="flex items-center gap-2 tabular-nums text-gray-600 transition-colors hover:text-gold-600 dark:text-gray-300"
              >
                <IconPhone width={14} height={14} />
                {shopPhone}
              </a>
              <p className="flex items-start gap-2 text-gray-500 dark:text-gray-400">
                <IconMapPin width={14} height={14} className="mt-0.5 shrink-0" />
                <span className="break-anywhere">{shopAddress}</span>
              </p>
            </div>
          </aside>
          </div>
        </div>

        {/* Services ticker — one marquee strip closing the stage. */}
        <div className="marquee-strip" aria-hidden="true">
          <div className="marquee-track">
            {[0, 1].map((half) => (
              <div key={half} className="flex">
                {ticker.map((key) => (
                  <span key={`${half}-${key}`} className="marquee-item">{t(key)}</span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- SERVICES ---------- */}
      <section id="services" className="py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.theMenu')}</span>
            <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.craftedServices')}
            </h2>
            <span className="section-accent" aria-hidden="true" />
            <p className="mt-6 text-gray-600 dark:text-gray-400">{t('home.servicesSub')}</p>
          </div>

          <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {services.map((s, i) => (
              <div
                key={s.titleKey}
                data-reveal
                style={{ '--reveal-delay': `${i * 70}ms` } as React.CSSProperties}
                className="card card-hover sheen p-6 flex flex-col"
              >
                <span className="icon-tile w-12 h-12 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center">
                  <s.icon width={22} height={22} />
                </span>
                <h3 className="mt-5 text-lg font-semibold text-gray-900">{t(s.titleKey)}</h3>
                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400 leading-relaxed flex-1">{t(s.descKey)}</p>
                <div className="mt-5 flex items-center justify-between pt-4 border-t border-gray-100 dark:border-gray-200/30">
                  <span className="text-xl font-bold text-gray-900 dark:text-gray-100">{s.price}</span>
                  <span className="text-xs text-gray-400 dark:text-gray-500">{s.duration}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- FEATURES ---------- */}
      <section id="features" className="py-10 sm:py-16">
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.whyUs')}</span>
            <h2 className="mt-3 font-[var(--font-display)] text-3xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.everythingOnePlace')}
            </h2>
            <span className="section-accent" aria-hidden="true" />
            <p className="mt-2 sm:mt-4 text-sm sm:text-base text-gray-600 dark:text-gray-400">{t('home.featuresSub')}</p>
          </div>

          <div className="mt-6 sm:mt-10 grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-5">
            {features.map((f, i) => (
              <div
                key={f.titleKey}
                data-reveal
                style={{ '--reveal-delay': `${i * 60}ms` } as React.CSSProperties}
                className="card card-hover sheen p-3 sm:p-6 text-center"
              >
                <span className="icon-tile w-8 h-8 sm:w-11 sm:h-11 rounded-xl bg-gold-100 text-gold-700 flex items-center justify-center mx-auto">
                  <f.icon width={14} height={14} />
                </span>
                <h3 className="mt-1.5 sm:mt-4 font-semibold text-gray-900 dark:text-gray-100 text-[10px] sm:text-base leading-tight">
                  {t(f.titleKey)}
                </h3>
                <p className="hidden sm:block mt-1 sm:mt-1.5 text-xs sm:text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                  {t(f.descKey)}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- REVIEWS ---------- */}
      <section id="reviews" className="py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.testimonials')}</span>
            <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.lovedByClients')}
            </h2>
            <span className="section-accent" aria-hidden="true" />
          </div>

          <div className="mt-10 grid sm:grid-cols-3 gap-5">
            {reviews.map((r, i) => (
              <figure
                key={r.name}
                data-reveal
                style={{ '--reveal-delay': `${i * 80}ms` } as React.CSSProperties}
                className="card card-hover sheen p-6"
              >
                <div className="flex gap-0.5 text-gold-500">
                  {Array.from({ length: r.rating }).map((_, j) => (
                    <IconStar key={j} width={16} height={16} />
                  ))}
                </div>
                <blockquote className="mt-4 text-gray-700 dark:text-gray-300 leading-relaxed">
                  “{t(r.textKey)}”
                </blockquote>
                <figcaption className="mt-5 pt-4 border-t border-gray-100 dark:border-gray-200/30 flex items-center gap-3">
                  <span className="icon-tile w-9 h-9 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center text-sm font-bold">
                    {r.name.charAt(0)}
                  </span>
                  <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">{r.name}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- CONTACT SECTION ---------- */}
      <section id="contact" className="py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.visitUs')}</span>
            <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.getInTouch')}
            </h2>
            <span className="section-accent" aria-hidden="true" />
            <p className="mt-4 text-gray-600 dark:text-gray-400">{t('home.contactSub')}</p>
          </div>

          <div className="mt-10 grid grid-cols-3 gap-3 sm:gap-5" data-reveal>
            {/* Address */}
            <div className="card card-hover sheen p-3 sm:p-6 text-center">                <span className="icon-tile w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
                <IconMapPin width={18} height={18} />
              </span>
              <h3 className="mt-2 sm:mt-3 font-semibold text-gray-900 dark:text-gray-100 text-[10px] sm:text-base">{t('home.visitUs')}</h3>
              <p className="mt-1 sm:mt-1.5 text-[9px] sm:text-sm text-gray-500 dark:text-gray-400 leading-relaxed break-anywhere">
                {shopAddress}
              </p>
            </div>

            {/* Phone */}
            <div className="card card-hover sheen p-3 sm:p-6 text-center">                <span className="icon-tile w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
                <IconPhone width={18} height={18} />
              </span>
              <h3 className="mt-2 sm:mt-3 font-semibold text-gray-900 dark:text-gray-100 text-[10px] sm:text-base">{t('home.callUs')}</h3>
              <a 
                href={`tel:${shopPhone.replace(/\s/g, '')}`} 
                className="mt-1 sm:mt-1.5 text-[10px] sm:text-lg font-semibold text-gold-600 hover:text-gold-700 transition-colors"
              >
                {shopPhone}
              </a>
              <p className="mt-0.5 sm:mt-1 text-[7px] sm:text-xs text-gray-400 dark:text-gray-500">{t('home.availableBusinessHours')}</p>
            </div>

            {/* Email */}
            <div className="card card-hover sheen p-3 sm:p-6 text-center">                <span className="icon-tile w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
                <IconMail width={18} height={18} />
              </span>
              <h3 className="mt-2 sm:mt-3 font-semibold text-gray-900 dark:text-gray-100 text-[10px] sm:text-base">{t('home.emailUs')}</h3>
              <a 
                href={`mailto:${shopEmail}`} 
                className="mt-1 sm:mt-1.5 text-[9px] sm:text-sm text-gold-600 hover:text-gold-700 transition-colors break-anywhere"
              >
                {shopEmail}
              </a>
              <p className="mt-0.5 sm:mt-1 text-[7px] sm:text-xs text-gray-400 dark:text-gray-500">{t('home.emailResponse')}</p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------- CTA ---------- */}
      <section className="py-14 sm:py-20">
        <div className="max-w-4xl mx-auto px-5 sm:px-8">
          <div className="hero-stage relative overflow-hidden rounded-3xl p-10 sm:p-16 text-center text-white shadow-2xl" style={{ background: 'linear-gradient(to bottom right, #0b101c, #111728, #0b101c)' }}>
            {/* Console backdrop, three lobes + the same drifting grid as the
                hero, so the closing section echoes the opening one. */}
            <div className="aurora" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <div className="grid-veil" aria-hidden="true" />
            <div className="relative" data-reveal>
              <h2 className="font-[var(--font-display)] text-3xl sm:text-5xl font-bold tracking-tight">
                {t('home.readyCut')}
              </h2>
              <p className="mt-4 text-gray-300 dark:text-gray-400 max-w-lg mx-auto">
                {t('home.ctaSub')}
              </p>
              <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3.5">
                <Link
                  href="/register"
                  className="btn-primary !px-8 !py-3.5 !text-base bg-gradient-to-r from-gold-400 to-gold-600 hover:from-gold-500 hover:to-gold-700"
                >
                  {t('home.getStartedFree')}
                  <IconArrowRight width={18} height={18} />
                </Link>
                <Link
                  href="/login"
                  className="inline-flex items-center justify-center gap-2 rounded-xl px-8 py-3.5 text-sm font-semibold text-white border border-white/20 hover:bg-white/10 transition-all duration-200"
                >
                  {t('home.signIn')}
                </Link>
                <InstallAppButton tone="dark" />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ---------- FOOTER ---------- */}
      <footer className="relative py-8">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-gold-500/50 to-transparent" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            {/* Brand */}
            <div className="flex items-center gap-2.5">
              <span className="brand-mark w-8 h-8 rounded-lg bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white">
                <IconScissors width={15} height={15} />
              </span>
              <span className="font-[var(--font-display)] font-bold text-gray-900 dark:text-gray-100">
                {shopName} <span className="gradient-text">{t('home.barberShop')}</span>
              </span>
            </div>

            {/* Quick Links */}
            <div className="flex items-center gap-6 text-sm text-gray-500 dark:text-gray-400">
              <a href="#services" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navServices')}</a>
              <a href="#features" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navFeatures')}</a>
              <a href="#reviews" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navReviews')}</a>
              <a href="#contact" className="nav-underline hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.contact')}</a>
            </div>

            {/* Copyright */}
            <p className="text-xs text-gray-400 dark:text-gray-500">
              © {new Date().getFullYear()} {shopName} {t('home.barberShop')}
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}