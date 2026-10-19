// frontend/src/app/page.tsx
// Barber Shop — Premium Landing Page

'use client';

import Link from "next/link";
import { Fragment, useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import InstallAppButton from "@/components/InstallAppButton";
import BarberLineArt from "@/components/BarberLineArt";
import useSceneCamera from "@/components/useSceneCamera";
import CursorGlow from "@/components/CursorGlow";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { clearSessionCookie } from "@/lib/sessionCookie";
import { BRAND } from "@/lib/brand";
import {
  IconScissors,
  IconCalendar,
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

// Prices are amounts in Tunisian dinar and are rendered through formatMoney, so
// the card cannot drift from the currency the booking flow uses. Amounts and
// durations mirror the seeded services, so the landing page advertises what the
// barber's menu actually offers.
//
// The duration is a NUMBER of minutes, not a "30 min" string: the unit belongs
// to the reader's language ("30 min" / "30 د"), and the number has to sit
// inside the translated string for Arabic to lay the pair out right.
const services = [
  { icon: IconScissors, titleKey: "home.svcHaircut", descKey: "home.svcHaircutDesc", price: 20, minutes: 30 },
  { icon: IconSparkles, titleKey: "home.svcShave", descKey: "home.svcShaveDesc", price: 15, minutes: 20 },
  { icon: IconAward, titleKey: "home.svcBeard", descKey: "home.svcBeardDesc", price: 12, minutes: 20 },
  { icon: IconScissors, titleKey: "home.svcCombo", descKey: "home.svcComboDesc", price: 30, minutes: 40 },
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

// Kinetic headline helper: splits a title into per-word overflow masks so
// each word can rise into place on the hero reveal (staggered by --word-i).
// `startAt` offsets the stagger for the second line so the whole headline
// reads as one continuous phrase. Purely presentational — text unchanged.
const KineticWords = ({ text, className, startAt = 0 }: { text: string; className?: string; startAt?: number }) => (
  <>
    {text.split(' ').map((word, i, arr) => (
      <Fragment key={`${i}-${word}`}>
        <span className="word-mask" style={{ '--word-i': startAt + i } as React.CSSProperties}>
          <span className={className}>{word}</span>
        </span>
        {i < arr.length - 1 ? ' ' : ''}
      </Fragment>
    ))}
  </>
);

export default function Home() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [shopSettings, setShopSettings] = useState<ShopSettings | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [now, setNow] = useState<Date | null>(null);
  const [heroVisible, setHeroVisible] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);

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
        clearSessionCookie();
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

  // ============================================
  // NAV STATE: transparent over the hero stage
  // ============================================
  // The header starts out sitting on the navy hero, where a frosted cream
  // bar reads as a smudge — so it is transparent with light text there, and
  // frosts into the page theme once the body sections scroll under it. The
  // flip point is the hero's bottom edge (minus the header's own height),
  // not a fixed offset, so the transparent state lasts exactly as long as
  // there is navy behind it. Styling lives in globals.css under .landing-nav.
  useEffect(() => {
    const onScroll = () => {
      const heroH = heroRef.current?.offsetHeight ?? 600;
      setHeroVisible(window.scrollY < heroH - 64);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  // ============================================
  // CINEMATIC FADE: the hero copy sinks back as you scroll away
  // ============================================
  // A light-touch depth cue that costs one style write per frame and stops
  // paying the moment the stage is gone. The kanji-free sibling of parallax:
  // content recedes while the backdrop holds, so the exit reads as camera
  // pull-back rather than a flat page sliding up.
  useEffect(() => {
    if (checkingSession) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const content = document.querySelector<HTMLElement>('[data-hero-fade]');
    if (!content) return;

    let raf = 0;
    const apply = () => {
      raf = 0;
      const p = Math.min(Math.max(window.scrollY / (window.innerHeight * 0.85), 0), 1);
      content.style.opacity = (1 - p * 0.85).toFixed(3);
      content.style.transform = `translateY(${(p * 36).toFixed(1)}px) scale(${(1 - p * 0.04).toFixed(4)})`;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };

    apply();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [checkingSession]);

  // The pointer camera for every `.scene-3d` on the page (the hero and the
  // closing CTA) lives in the shared hook — same behaviour the auth pages use.
  useSceneCamera(!checkingSession);

  // ============================================
  // BODY CARDS: no pointer tilt, no cursor spotlight
  // ============================================
  // The sections' cards used to rotate toward the pointer and light up under
  // it, on top of their hover lift. With the hero reduced to a pitch and one
  // button, three answers to a single pointer read as noise, so the cards keep
  // only the lift: `.card-hover` in globals.css. (The auth pages' form card
  // still carries its spotlight through `.spot-card`.)

  // ============================================
  // SCROLL PARALLAX: the stage layers recede at different depths
  // ============================================
  // Each hero layer gets a scroll-driven `translate` at its own rate, so the
  // stage reads as a real 3D scene while it scrolls away. `translate` is the
  // independent property — it composes with (never fights) the CSS keyframe
  // animations, which all run on `transform`. rAF-coalesced, and skipped
  // entirely for reduced-motion users.
  useEffect(() => {
    if (checkingSession) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!heroRef.current) return;
    const hero = heroRef.current;
    const layers = [
      { el: hero.querySelector<HTMLElement>('.aurora'), rate: 0.12 },
      { el: hero.querySelector<HTMLElement>('.grid-floor'), rate: 0.22 },
      { el: hero.querySelector<HTMLElement>('.hero-content'), rate: -0.06 },
    ].filter((l): l is { el: HTMLElement; rate: number } => !!l.el);
    if (!layers.length) return;

    let raf = 0;
    const apply = () => {
      raf = 0;
      const y = window.scrollY;
      // Scroll-progress hairline rides the same rAF tick — one listener,
      // two cues (parallax depth + nav progress).
      const max = document.documentElement.scrollHeight - window.innerHeight;
      rootRef.current?.style.setProperty('--scroll-progress', max > 0 ? (y / max).toFixed(4) : '0');
      if (y > window.innerHeight) return; // the stage is long gone — stop paying
      for (const { el, rate } of layers) {
        el.style.translate = `0 ${(-y * rate).toFixed(1)}px`;
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };

    apply();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [checkingSession]);

  // ============================================
  // MAGNETIC CTA: the hero buttons lean toward a nearby pointer
  // ============================================
  // Fine pointers only. The pull fades with distance (1 - d/reach), so it
  // feels like a soft magnet rather than a joystick, and it is written to
  // --mag-x/y where .magnetic's springy transition does the rest.
  useEffect(() => {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const buttons = Array.from(document.querySelectorAll<HTMLElement>('.hero-actions .magnetic'));
    if (!buttons.length) return;

    const REACH = 90; // px of attraction beyond the button's own edge
    const onMove = (e: PointerEvent) => {
      for (const btn of buttons) {
        const rect = btn.getBoundingClientRect();
        const dx = e.clientX - (rect.left + rect.width / 2);
        const dy = e.clientY - (rect.top + rect.height / 2);
        const dist = Math.hypot(dx, dy);
        const reach = Math.max(rect.width, rect.height) / 2 + REACH;
        if (dist < reach) {
          const pull = 1 - dist / reach;
          btn.style.setProperty('--mag-x', `${(dx * pull * 0.25).toFixed(1)}px`);
          btn.style.setProperty('--mag-y', `${(dy * pull * 0.25).toFixed(1)}px`);
        } else {
          btn.style.setProperty('--mag-x', '0px');
          btn.style.setProperty('--mag-y', '0px');
        }
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [checkingSession]);

  // Arm the reveal — but only once we can prove this document is actually
  // PAINTING. A webview that is not being composited (embedded, occluded,
  // throttled) freezes the rendering lifecycle, so a transition started there
  // never advances; arming the hidden state in that situation leaves a page of
  // empty section headings and star rows with no way back, because the clock
  // keeps running and nothing else ever retries.
  //
  // The animation clock is not proof of the second one: it advances with wall
  // time even while the view is not being rendered, which is how the page got
  // armed in exactly the state it was supposed to refuse. Frames are the
  // proof, so ask for two of them. A load that cannot produce them keeps its
  // entrance animation unspent and simply renders the page; reduced motion
  // opts out for its usual reason.
  //
  // The class goes on <html>, and it does not wait for the session check.
  // Both matter, and for the same reason: the landing content only mounts once
  // that check has answered. A class added to the page's own root afterwards
  // can only hide what the user has already seen — a flash, never an entrance
  // — so the hero and its headline would have to open unanimated, which is
  // exactly what the reveal exists to do. Armed on the document element while
  // the loader is still on screen, the sections are born in the hidden state
  // and the first sweep has something to animate from.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let raf = 0;
    let frames = 0;
    const tick = () => {
      frames += 1;
      if (frames >= 2 && document.visibilityState === 'visible') {
        document.documentElement.classList.add('reveal-ready');
        return;
      }
      // A view that keeps reporting itself hidden while frames arrive would
      // otherwise spin here for the life of the page; past ~2s the page is
      // simply left unarmed (and therefore visible).
      if (frames < 120) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      document.documentElement.classList.remove('reveal-ready');
    };
  }, []);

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

    // Every reveal is a promise that the element is readable a moment later,
    // and a frozen document breaks it. Frames can stop AFTER the page has been
    // armed — an occluded or embedded view stops being rendered while the tab
    // still reports itself visible — and from then on a transition starts and
    // never advances: whatever was coming in stays at opacity 0 for good.
    //
    // So each reveal is followed by a look, and the whole reveal is shown
    // outright (`.reveal-failsafe` in globals.css) when the look finds a
    // promise this page cannot keep — instead of leaving empty headings and
    // star rows behind until an event the frozen view will never deliver.
    //
    // The first test is the promise itself: a reveal that ran is opaque by the
    // time the look happens, so an element still reading zero long after its
    // transition should have finished was never painted.
    //
    // The second covers what is INSIDE such an element — the headline's word
    // masks, the review stars — because those animate on their own clocks and
    // can be left mid-flight even once the block around them has landed. It
    // has to be proved, not guessed: an animation that has not started reports
    // `null` rather than zero, and one that started in this very frame
    // legitimately reads zero, so a single glance would rescue healthy pages at
    // the first hover. The clock is therefore read twice, a quarter second
    // apart, and only one that did not move between the two counts as frozen.
    const checks = new Set<number>();
    const wait = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        checks.delete(id);
        fn();
      }, ms);
      checks.add(id);
    };
    const rescue = () => {
      rootRef.current?.classList.add('reveal-failsafe');
      stop();
    };
    const verify = (el: HTMLElement) => {
      wait(() => {
        // Only a page that is ON SCREEN needs rescuing: a background tab is
        // expected to stall, and it resumes its animations when it comes back.
        if (document.visibilityState !== 'visible') return;
        if (Number.parseFloat(getComputedStyle(el).opacity) < 1) {
          rescue();
          return;
        }
        const stalled = el
          .getAnimations({ subtree: true })
          .filter((a) => a.playState === 'running' && a.currentTime === 0);
        if (!stalled.length) return;
        wait(() => {
          if (document.visibilityState !== 'visible') return;
          if (!stalled.some((a) => a.currentTime === 0)) return;
          rescue();
        }, 250);
      }, 1500);
    };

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

    const stop = () => {
      detach();
      checks.forEach((id) => window.clearTimeout(id));
      checks.clear();
    };

    const sweep = () => {
      pending = pending.filter((el) => {
        if (!inViewport(el)) return true;
        el.classList.add('is-revealed');
        verify(el);
        return false;
      });
      // Nothing left to come in: the scroll listeners go. The reveal checks
      // stay armed — they clear themselves once they have looked.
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

    return stop;
  }, [checkingSession]);

  // ============================================
  // GET SHOP NAME WITH FALLBACK
  // ============================================
  // The fallbacks are the shop's OWN identity from brand.ts, not a second copy
  // of it: they used to be English sample data ("123 Barber Street, Tunis" and
  // "contact@yourshop.com"), which is what a customer saw whenever the settings
  // request had not answered yet — a different address and a different email
  // from the ones this deployment is configured with.
  const shopName = shopSettings?.shop_name || BRAND.shortName;
  const shopAddress = shopSettings?.address || BRAND.streetAddress;
  const shopPhone = shopSettings?.phone || BRAND.phone;
  const shopEmail = shopSettings?.email || BRAND.email;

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

  // The live open/closed line that used to ride the hero's card, now read by
  // the phone card in the Contact section. Same two sources as before: the
  // clock comparison above and today's configured hours.
  const hoursLabel =
    isOpenToday && isOpenNow && todayHours
      ? `${t('home.openNow')} · ${todayHours.open}–${todayHours.close}`
      : todayHours?.enabled
        ? t('home.closed')
        : t('home.checkHours');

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
    <div ref={rootRef} className="cool-portal landing min-h-dvh bg-gray-50 text-gray-900 dark:text-gray-100 font-sans">
      <CursorGlow />
      {/* ---------- NAV ---------- */}
      {/* -mb-16 lets the navy hero slide underneath the bar, so the
          transparent over-hero state actually has the hero behind it. */}
      <header data-hero={heroVisible} className="landing-nav -mb-16 sticky top-0 z-40 backdrop-blur-xl bg-gray-50/80 border-b border-gray-200/70 dark:border-gray-200/10">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group min-w-0">
            <span className="brand-mark w-9 h-9 rounded-xl bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white shadow-[var(--shadow-gold)] group-hover:scale-105 transition-transform flex-shrink-0">
              <IconScissors width={18} height={18} />
            </span>
            <span className="landing-brand font-display text-xl font-bold tracking-tight max-[420px]:hidden">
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
        <div className="scroll-progress" aria-hidden="true" />
      </header>

      {/* ---------- HERO — the console stage ---------- */}
      <section ref={heroRef} className="hero-stage relative overflow-hidden">
        {/* Everything inside `.scene-3d` shares one perspective space: this
            is the camera the pointer orbits. The backdrop layers are pushed
            deep, and the copy and the live card sit forward — so a couple of
            degrees of rotation slides the planes past each other instead of
            moving the whole hero as one flat sheet. */}
        <div className="scene-3d">
        {/* The living layer: six monoline barber tools — pole, scissors,
            brush, comb, razor, dryer — each drawing itself in, holding and
            unwinding on its own clock, so the stage reads as hand-made and
            never falls into lockstep. Pure CSS stroke-dashoffset, and it
            freezes itself whenever the hero is off screen or the tab is
            hidden. */}
        <BarberLineArt />
        {/* Brass aurora and the drifting blueprint grid. */}
        <div className="aurora" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="grid-floor" aria-hidden="true" />
        <div className="beam" aria-hidden="true" />

        {/* Top padding clears the overlapping header (4rem) with room to breathe.
            The padding grew when the second column left: the same stage with one
            short column on it needed the air back. */}
        <div className="max-w-6xl mx-auto px-5 sm:px-8 pt-28 pb-24 sm:pt-36 sm:pb-32 relative">
          {/* One column, one thought. The pitch is now the only thing on the
              stage: the live shop card that used to sit beside it took the
              stat pills' place in the eye, and everything it carried either
              already lives in the Contact section (phone, address, email) or
              moved there with it (today's state, on the phone card). */}
          <div className="hero-3d hero-content" data-hero-fade>
          <div className="max-w-2xl" data-reveal>
            <span className="inline-flex items-center px-3.5 py-1.5 rounded-full border border-white/15 bg-white/5 text-blue-200 text-xs font-semibold uppercase tracking-widest backdrop-blur-sm">
              {t('home.heroBadge')}
            </span>

            <h1 className="mt-6 font-display text-5xl sm:text-7xl lg:text-7xl xl:text-[5.5rem] font-bold leading-[1.02] tracking-[-0.03em] text-white">
              <KineticWords text={t('home.heroTitle1')} />
              <br />
              <KineticWords text={t('home.heroTitle2')} className="gradient-text gradient-text-pan" startAt={2} />
            </h1>

            <p className="mt-6 text-lg sm:text-xl lg:text-2xl text-slate-300 leading-relaxed max-w-xl">
              {t('home.heroSub')}
            </p>

            {/* One action. A barber is not stranded: Sign In sits in the
                header, and the closing panel below carries both buttons plus
                the install-app one. */}
            <div className="hero-actions mt-9 flex items-stretch sm:items-center gap-3.5">
              <Link href="/register" className="magnetic btn-primary btn-shine !px-8 !py-3.5 !text-base">
                {t('home.heroCta')}
                <IconArrowRight width={18} height={18} />
              </Link>
            </div>
          </div>
        </div>
        </div>
        </div>

        {/* Cinematic scroll cue closes the stage. */}
        <div className="scroll-cue" aria-hidden="true">
          <span className="scroll-cue-track"><span className="scroll-cue-dot" /></span>
          <span className="scroll-cue-label">{t('home.scrollCue')}</span>
        </div>
      </section>

      {/* ---------- SERVICES ---------- */}
      <section id="services" className="band relative overflow-hidden py-16 sm:py-24 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="halo halo-blue" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="eyebrow">{t('home.theMenu')}</span>
            <h2 className="mt-3 font-display text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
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
                  <span className="text-xl font-bold text-gray-900 dark:text-gray-100">{formatMoney(s.price, locale)}</span>
                  <span className="text-xs text-gray-400 dark:text-gray-500">{t('units.min', { n: s.minutes })}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- FEATURES ---------- */}
      <section id="features" className="relative overflow-hidden py-16 sm:py-24 bg-gray-100/60 dark:bg-transparent">
        <div className="halo halo-gold" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="eyebrow">{t('home.whyUs')}</span>
            <h2 className="mt-3 font-display text-3xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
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
      <section id="reviews" className="band relative overflow-hidden py-16 sm:py-24 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="halo halo-gold" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="eyebrow">{t('home.testimonials')}</span>
            <h2 className="mt-3 font-display text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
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
                  <span className="icon-tile w-9 h-9 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white ring-2 ring-white dark:ring-gray-200/20 shadow-sm flex items-center justify-center text-sm font-bold">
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
      <section id="contact" className="band relative overflow-hidden py-16 sm:py-24 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="halo halo-blue" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal>
            <span className="eyebrow">{t('home.visitUs')}</span>
            <h2 className="mt-3 font-display text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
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
              {/* The live open/closed state came down here with the shop card.
                  “Are you open?” is a question you ask the number you would
                  call, and the hero no longer has room for it. */}
              <p className={`mt-0.5 sm:mt-1 text-[7px] sm:text-xs ${isOpenNow ? 'font-semibold text-emerald-600 dark:text-emerald-400' : 'text-gray-400 dark:text-gray-500'}`}>
                {hoursLabel}
              </p>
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
      {/* An ordinary band, not a second stage. The hero is the only place the
          page performs now, so the closing panel makes the same offer in the
          same voice as the sections above it: a heading, one line, the
          buttons. That also removed the last reason for a `hero-stage` here —
          its aurora, floor and light sweep were the hero's own, twice. */}
      <section className="py-16 sm:py-24">
        <div className="max-w-3xl mx-auto px-5 sm:px-8" data-reveal>
          <div className="card p-8 sm:p-12 text-center">
            <h2 className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.readyCut')}
            </h2>
            <span className="section-accent" aria-hidden="true" />
            <p className="mt-4 text-gray-600 dark:text-gray-400 max-w-lg mx-auto">
              {t('home.ctaSub')}
            </p>
            <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3.5">
              <Link href="/register" className="magnetic btn-primary btn-shine !px-8 !py-3.5 !text-base">
                {t('home.getStartedFree')}
                <IconArrowRight width={18} height={18} />
              </Link>
              <Link href="/login" className="magnetic btn-secondary btn-shine !px-8 !py-3.5 !text-base">
                {t('home.signIn')}
              </Link>
              <InstallAppButton />
            </div>
          </div>
        </div>
      </section>

      {/* ---------- FOOTER ---------- */}
      <footer className="relative py-8 bg-gray-100/50 dark:bg-transparent">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-blue-500/50 to-transparent" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            {/* Brand */}
            <div className="flex items-center gap-2.5">
              <span className="brand-mark w-8 h-8 rounded-lg bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white">
                <IconScissors width={15} height={15} />
              </span>
              <span className="font-display font-bold text-gray-900 dark:text-gray-100">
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

            {/* Copyright + the builder's signature */}
            <div className="flex flex-col items-center gap-1 sm:items-end">
              <p className="text-xs text-gray-400 dark:text-gray-500">
                © {new Date().getFullYear()} {shopName} {t('home.barberShop')}
              </p>
              {/* The credit reads in the visitor's language, but the name keeps
                  the wordmark's own gradient — a signature, not shop copy. */}
              <p className="text-xs text-gray-400 dark:text-gray-500">
                {t('home.poweredBy')}{' '}
                <span className="gradient-text font-semibold tracking-wide">Kakashi</span>
              </p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}