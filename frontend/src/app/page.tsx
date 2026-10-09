// frontend/src/app/page.tsx
// Barber Shop — Premium Landing Page

'use client';

import Link from "next/link";
import { Fragment, useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import InstallAppButton from "@/components/InstallAppButton";
import FlowField from "@/components/FlowField";
import useSceneCamera from "@/components/useSceneCamera";
import CursorGlow from "@/components/CursorGlow";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { clearSessionCookie } from "@/lib/sessionCookie";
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

// Prices are amounts in Tunisian dinar and are rendered through formatMoney, so
// the card cannot drift from the currency the booking flow uses. Amounts and
// durations mirror the seeded services, so the landing page advertises what the
// barber's menu actually offers.
const services = [
  { icon: IconScissors, titleKey: "home.svcHaircut", descKey: "home.svcHaircutDesc", price: 20, duration: "30 min" },
  { icon: IconSparkles, titleKey: "home.svcShave", descKey: "home.svcShaveDesc", price: 15, duration: "20 min" },
  { icon: IconAward, titleKey: "home.svcBeard", descKey: "home.svcBeardDesc", price: 12, duration: "20 min" },
  { icon: IconScissors, titleKey: "home.svcCombo", descKey: "home.svcComboDesc", price: 30, duration: "40 min" },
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

// Count-up — animates a number from 0 to `to` on mount with a soft
// ease-out. Skips the animation entirely for reduced-motion users and
// hidden documents (a frozen rAF clock would strand it at zero), so the
// final value is what renders in every degraded case.
const CountUp = ({ to, decimals = 0, duration = 1400 }: { to: number; decimals?: number; duration?: number }) => {
  const [val, setVal] = useState(to);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (document.hidden) return;
    setVal(0);
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min((now - t0) / duration, 1);
      setVal(to * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, duration]);
  return <>{val.toFixed(decimals)}</>;
};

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
  const tiltRef = useRef<HTMLElement>(null);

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
  // 3D TILT: pointer-driven, desktop only
  // ============================================
  // The live card lives in the hero's 3D space. A fine pointer drives its
  // rotation and the glare position via CSS variables; touch devices and
  // reduced-motion users get the CSS sway instead, so the tilt never fights
  // them. Setting data-tilt="on" on first entry also disables the sway.
  useEffect(() => {
    const el = tiltRef.current;
    if (!el) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const onMove = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width;
      const py = (e.clientY - rect.top) / rect.height;
      el.style.setProperty('--tilt-y', `${((px - 0.5) * 10).toFixed(2)}deg`);
      el.style.setProperty('--tilt-x', `${((0.5 - py) * 8).toFixed(2)}deg`);
      el.style.setProperty('--glare-x', `${(px * 100).toFixed(1)}%`);
      el.style.setProperty('--glare-y', `${(py * 100).toFixed(1)}%`);
    };
    const onEnter = () => el.setAttribute('data-tilt', 'on');
    const onLeave = () => {
      el.setAttribute('data-tilt', 'off');
      el.style.setProperty('--tilt-x', '0deg');
      el.style.setProperty('--tilt-y', '0deg');
      el.style.setProperty('--glare-x', '30%');
      el.style.setProperty('--glare-y', '20%');
    };

    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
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
  // BODY-CARD 3D TILT + CURSOR SPOTLIGHT: every card answers the pointer
  // ============================================
  // One listener set per card rather than a delegated rule, so each card
  // owns its own easing: the pointer's position inside the card sets a
  // small rotation and leaving eases it back to flat instead of snapping.
  // The rotation is written to `transform` while the scroll reveal writes
  // `translate`, so the two never contend. The same coordinates also aim
  // the card's spotlight (--spot-*), so a section responds even when the
  // tilt is imperceptible. At most one rAF per card that is actually in
  // play, and none once it has settled.
  useEffect(() => {
    if (checkingSession) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const cards = Array.from(document.querySelectorAll<HTMLElement>('.tilt3d'));
    if (!cards.length) return;

    const teardown: Array<() => void> = [];

    for (const card of cards) {
      let raf = 0;
      let x = 0;
      let y = 0;
      let tx = 0;
      let ty = 0;

      const step = () => {
        x += (tx - x) * 0.16;
        y += (ty - y) * 0.16;
        card.style.setProperty('--tilt-x', `${x.toFixed(2)}deg`);
        card.style.setProperty('--tilt-y', `${y.toFixed(2)}deg`);
        if (Math.abs(tx - x) < 0.03 && Math.abs(ty - y) < 0.03) {
          x = tx;
          y = ty;
          raf = 0;
          // Flat again and no longer hovered — drop the hook so the card
          // goes back to having no transform at all.
          if (tx === 0 && ty === 0) card.removeAttribute('data-tilt');
          return;
        }
        raf = requestAnimationFrame(step);
      };

      const onEnter = () => {
        card.setAttribute('data-tilt', 'on');
        card.style.setProperty('--spot-o', '1');
      };
      const onMove = (e: PointerEvent) => {
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        // Ranges mirror the hero card's tilt, so the whole page answers the
        // pointer with one personality: the surface leans away from it.
        const px = (e.clientX - rect.left) / rect.width - 0.5;
        const py = (e.clientY - rect.top) / rect.height - 0.5;
        tx = -py * 6;
        ty = px * 8;
        // The spotlight rides the raw pointer position — CSS paints it.
        card.style.setProperty('--spot-x', `${(px * 100 + 50).toFixed(1)}%`);
        card.style.setProperty('--spot-y', `${(py * 100 + 50).toFixed(1)}%`);
        if (!raf) raf = requestAnimationFrame(step);
      };
      const onLeave = () => {
        tx = 0;
        ty = 0;
        card.style.setProperty('--spot-o', '0');
        if (!raf) raf = requestAnimationFrame(step);
      };

      card.addEventListener('pointerenter', onEnter);
      card.addEventListener('pointermove', onMove);
      card.addEventListener('pointerleave', onLeave);
      teardown.push(() => {
        card.removeEventListener('pointerenter', onEnter);
        card.removeEventListener('pointermove', onMove);
        card.removeEventListener('pointerleave', onLeave);
        if (raf) cancelAnimationFrame(raf);
      });
    }

    return () => teardown.forEach((fn) => fn());
  }, [checkingSession]);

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
    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal], [data-reveal-3d]'));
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
            <span className="landing-brand font-[var(--font-display)] text-xl font-bold tracking-tight max-[420px]:hidden">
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
        {/* The living layer: an autonomous flow field on canvas. Particles
            wander a smooth noise field as fading trails and swirl around
            the pointer — the page visibly reacts to you. It suspends itself
            whenever the hero is off screen or the tab is hidden. */}
        <FlowField />
        {/* Console-flavoured backdrop: blue aurora and the drifting
            blueprint grid. */}
        <div className="aurora" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="grid-floor" aria-hidden="true" />
        <div className="beam" aria-hidden="true" />

        {/* Top padding clears the overlapping header (4rem) with room to breathe. */}
        <div className="max-w-6xl mx-auto px-5 sm:px-8 pt-28 pb-16 sm:pt-32 sm:pb-24 relative">
          {/* Two columns from lg up: the pitch, and a live card driven by the
              hours the owner configured. */}
          <div className="hero-3d hero-content grid gap-8 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-center lg:gap-12" data-hero-fade>
          <div className="max-w-2xl" data-reveal>
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-white/15 bg-white/5 text-blue-200 text-xs font-semibold uppercase tracking-widest backdrop-blur-sm">
              <IconSparkles width={14} height={14} />
              {t('home.heroBadge')}
            </span>

            <h1 className="mt-6 font-[var(--font-display)] text-5xl sm:text-7xl lg:text-7xl xl:text-[5.5rem] font-bold leading-[1.02] tracking-[-0.03em] text-white">
              <KineticWords text={t('home.heroTitle1')} />
              <br />
              <KineticWords text={t('home.heroTitle2')} className="gradient-text gradient-text-pan" startAt={2} />
            </h1>

            <p className="mt-6 text-lg sm:text-xl lg:text-2xl text-slate-300 leading-relaxed max-w-xl">
              {t('home.heroSub')}
            </p>

            <div className="hero-actions mt-9 flex flex-col sm:flex-row items-stretch sm:items-center gap-3.5">
              <Link href="/register" className="magnetic btn-primary btn-shine !px-8 !py-3.5 !text-base">
                {t('home.createFree')}
                <IconArrowRight width={18} height={18} />
              </Link>
              <Link href="/login" className="magnetic btn-secondary btn-shine !px-8 !py-3.5 !text-base">
                {t('home.imBarber')}
              </Link>
              {/* The open/closed line that used to live here (twice, in
                  separate mobile and desktop variants) now sits in the live
                  card below, which is always rendered. */}
              <InstallAppButton />
            </div>

            <div className="mt-9 flex flex-wrap items-stretch gap-3">
              {[
                { value: 4.9, decimals: 1, suffix: '★', label: t('home.avgRating') },
                { value: 1, decimals: 0, suffix: 'k+', label: t('home.happyClients') },
                { value: 24, decimals: 0, suffix: '/7', label: t('home.onlineBooking') },
              ].map((stat, i) => (
                <div
                  key={stat.label}
                  data-reveal
                  style={{ '--reveal-delay': `${200 + i * 80}ms` } as React.CSSProperties}
                  className="rounded-2xl border border-white/10 bg-white/[0.04] px-5 py-3 backdrop-blur-sm"
                >
                  <p className="text-2xl font-bold tabular-nums leading-none text-white">
                    <CountUp to={stat.value} decimals={stat.decimals} />
                    {stat.suffix && <span className="text-gold-400">{stat.suffix}</span>}
                  </p>
                  <p className="mt-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">{stat.label}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Live shop card — real status, real hours, live clock. The
              border beam (a conic highlight chasing the card's edge) marks
              it as the one live instrument on the stage. */}
          <div className="card-beam-wrap">
          <aside
            ref={tiltRef}
            data-reveal
            style={{ '--reveal-delay': '160ms' } as React.CSSProperties}
            className="card tilt-card border-beam relative p-5"
          >
            {/* 3D layers: the gyro ring wobbles behind the card (and tilts
                with it); the glare layer follows the pointer. */}
            <div className="gyro" aria-hidden="true" />

            <div className="relative tilt-float">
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
            </div>

            <div className="tilt-glare" aria-hidden="true" />
          </aside>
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
      <section id="services" className="relative overflow-hidden py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="halo halo-blue" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal-3d>
            <span className="eyebrow">{t('home.theMenu')}</span>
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
                className="card card-hover sheen tilt3d p-6 flex flex-col"
              >
                <span className="icon-tile w-12 h-12 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center">
                  <s.icon width={22} height={22} />
                </span>
                <h3 className="mt-5 text-lg font-semibold text-gray-900">{t(s.titleKey)}</h3>
                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400 leading-relaxed flex-1">{t(s.descKey)}</p>
                <div className="mt-5 flex items-center justify-between pt-4 border-t border-gray-100 dark:border-gray-200/30">
                  <span className="text-xl font-bold text-gray-900 dark:text-gray-100">{formatMoney(s.price, locale)}</span>
                  <span className="text-xs text-gray-400 dark:text-gray-500">{s.duration}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- FEATURES ---------- */}
      <section id="features" className="relative overflow-hidden py-14 sm:py-16 bg-gray-100/60 dark:bg-transparent">
        <div className="halo halo-gold" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal-3d>
            <span className="eyebrow">{t('home.whyUs')}</span>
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
                className="card card-hover sheen tilt3d p-3 sm:p-6 text-center"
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
      <section id="reviews" className="relative overflow-hidden py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="halo halo-gold" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal-3d>
            <span className="eyebrow">{t('home.testimonials')}</span>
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
                className="card card-hover sheen tilt3d p-6"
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
      <section id="contact" className="relative overflow-hidden py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="halo halo-blue" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 sm:px-8 relative">
          <div className="text-center max-w-xl mx-auto" data-reveal-3d>
            <span className="eyebrow">{t('home.visitUs')}</span>
            <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.getInTouch')}
            </h2>
            <span className="section-accent" aria-hidden="true" />
            <p className="mt-4 text-gray-600 dark:text-gray-400">{t('home.contactSub')}</p>
          </div>

          <div className="mt-10 grid grid-cols-3 gap-3 sm:gap-5" data-reveal>
            {/* Address */}
            <div className="card card-hover sheen tilt3d p-3 sm:p-6 text-center">                <span className="icon-tile w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
                <IconMapPin width={18} height={18} />
              </span>
              <h3 className="mt-2 sm:mt-3 font-semibold text-gray-900 dark:text-gray-100 text-[10px] sm:text-base">{t('home.visitUs')}</h3>
              <p className="mt-1 sm:mt-1.5 text-[9px] sm:text-sm text-gray-500 dark:text-gray-400 leading-relaxed break-anywhere">
                {shopAddress}
              </p>
            </div>

            {/* Phone */}
            <div className="card card-hover sheen tilt3d p-3 sm:p-6 text-center">                <span className="icon-tile w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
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
            <div className="card card-hover sheen tilt3d p-3 sm:p-6 text-center">                <span className="icon-tile w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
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
          <div className="hero-stage relative overflow-hidden rounded-3xl p-10 sm:p-16 text-center text-white shadow-2xl">
            {/* The same camera scene as the hero, so the closing section
                echoes the opening one: backdrop deep, orrery floating. */}
            <div className="scene-3d">
            {/* Console backdrop: three lobes + the same drifting grid as the
                hero, so the closing section echoes the opening one. */}
            <div className="aurora" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <div className="grid-floor" aria-hidden="true" />
            <div className="beam" aria-hidden="true" />
            <div className="relative" data-reveal-3d>
              <h2 className="font-[var(--font-display)] text-3xl sm:text-5xl font-bold tracking-tight">
                {t('home.readyCut')}
              </h2>
              <p className="mt-4 text-gray-300 dark:text-gray-400 max-w-lg mx-auto">
                {t('home.ctaSub')}
              </p>
              <div className="hero-actions mt-8 flex flex-col sm:flex-row items-center justify-center gap-3.5">
                <Link
                  href="/register"
                  className="magnetic btn-primary btn-shine !px-8 !py-3.5 !text-base"
                >
                  {t('home.getStartedFree')}
                  <IconArrowRight width={18} height={18} />
                </Link>
                <Link
                  href="/login"
                  className="magnetic btn-shine inline-flex items-center justify-center gap-2 rounded-xl px-8 py-3.5 text-sm font-semibold text-white border border-white/20 hover:bg-white/10 transition-all duration-200"
                >
                  {t('home.signIn')}
                </Link>
                <InstallAppButton tone="dark" />
              </div>
            </div>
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