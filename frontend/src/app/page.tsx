// frontend/src/app/page.tsx
// Barber Shop — Premium Landing Page

'use client';

import Link from "next/link";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import InstallAppButton from "@/components/InstallAppButton";
import { useI18n } from "@/lib/i18n";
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

interface ShopSettings {
  shop_name: string;
  address: string;
  phone: string;
  email: string;
  working_hours: {
    monday: { enabled: boolean; open: string; close: string };
    tuesday: { enabled: boolean; open: string; close: string };
    wednesday: { enabled: boolean; open: string; close: string };
    thursday: { enabled: boolean; open: string; close: string };
    friday: { enabled: boolean; open: string; close: string };
    saturday: { enabled: boolean; open: string; close: string };
    sunday: { enabled: boolean; open: string; close: string };
  };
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

export default function Home() {
  const { t } = useI18n();
  const router = useRouter();
  const [shopSettings, setShopSettings] = useState<ShopSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingSession, setCheckingSession] = useState(true);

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
      } finally {
        setLoading(false);
      }
    };

    fetchShopSettings();
  }, []);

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
  const getTodayHours = () => {
    if (!shopSettings?.working_hours) return null;
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const today = days[new Date().getDay()];
    return shopSettings.working_hours[today as keyof typeof shopSettings.working_hours];
  };

  const todayHours = getTodayHours();
  const isOpenToday = todayHours?.enabled;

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
    <div className="min-h-dvh bg-gray-50 text-gray-900 dark:text-gray-100 font-sans">
      {/* ---------- NAV ---------- */}
      <header className="sticky top-0 z-40 backdrop-blur-xl bg-gray-50/80 border-b border-gray-200/70 dark:border-gray-200/10">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group min-w-0">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white shadow-[var(--shadow-gold)] group-hover:scale-105 transition-transform flex-shrink-0">
              <IconScissors width={18} height={18} />
            </span>
            <span className="font-[var(--font-display)] text-xl font-bold tracking-tight max-[420px]:hidden">
              {shopName} <span className="gradient-text">{t('home.barberShop')}</span>
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-gray-600 dark:text-gray-400">
            <a href="#services" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navServices')}</a>
            <a href="#features" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navFeatures')}</a>
            <a href="#reviews" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navReviews')}</a>
            <a href="#contact" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.contact')}</a>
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

      {/* ---------- HERO ---------- */}
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[900px] h-[500px] rounded-full bg-gradient-to-br from-gold-200/50 via-gold-100/30 to-transparent blur-3xl" />
          <div className="absolute top-40 -left-24 w-72 h-72 rounded-full bg-gold-300/20 blur-3xl" />
        </div>

        <div className="max-w-6xl mx-auto px-5 sm:px-8 pt-14 pb-16 sm:pt-20 sm:pb-24 relative">
          <div className="max-w-3xl animate-fade-up">
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-gold-100 dark:bg-gold-900/40 text-gold-800 dark:text-gold-400 text-xs font-semibold uppercase tracking-widest">
              <IconSparkles width={14} height={14} />
              {t('home.heroBadge')}
            </span>

            <h1 className="mt-6 font-[var(--font-display)] text-5xl sm:text-6xl lg:text-7xl font-bold leading-[1.05] tracking-tight text-gray-950 dark:text-white">
              {t('home.heroTitle1')}
              <br />
              <span className="gradient-text">{t('home.heroTitle2')}</span>
            </h1>

            <p className="mt-6 text-lg sm:text-xl text-gray-600 dark:text-gray-300 leading-relaxed max-w-xl">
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
              <div className="flex items-center gap-2 sm:gap-3">
                <InstallAppButton />
                {isOpenToday !== undefined && (
                  <div className="flex items-center gap-1 sm:hidden">
                    <span className={`text-xs font-semibold whitespace-nowrap ${isOpenToday ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
                      {isOpenToday ? t('home.open') : t('home.closed')}
                    </span>
                    {isOpenToday && todayHours && (
                      <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">
                        {todayHours.open}–{todayHours.close}
                      </span>
                    )}
                    {!isOpenToday && (
                      <span className="text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap">
                        {t('home.checkHours')}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-4 sm:gap-6">
              <div className="flex items-center gap-2">
                <p className="text-2xl font-bold text-gray-900 dark:text-gray-100">4.9<span className="text-gold-500">★</span></p>
                <p className="text-xs text-gray-500 dark:text-gray-400">{t('home.avgRating')}</p>
              </div>

              <div className="w-px h-8 bg-gray-200 dark:bg-gray-700 hidden sm:block" />

              <div className="flex items-center gap-2">
                <p className="text-2xl font-bold text-gray-900 dark:text-gray-100">1k+</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">{t('home.happyClients')}</p>
              </div>

              <div className="w-px h-8 bg-gray-200 dark:bg-gray-700 hidden sm:block" />

              <div className="flex items-center gap-2">
                <p className="text-2xl font-bold text-gray-900 dark:text-gray-100">24/7</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">{t('home.onlineBooking')}</p>
              </div>

              <div className="w-px h-8 bg-gray-200 dark:bg-gray-700 hidden sm:block" />

              {isOpenToday !== undefined && (
                <div className="hidden sm:flex items-center gap-1.5">
                  <span className={`text-sm font-semibold whitespace-nowrap ${isOpenToday ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
                    {isOpenToday ? t('home.open') : t('home.closed')}
                  </span>
                  {isOpenToday && todayHours && (
                    <span className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">
                      {todayHours.open}–{todayHours.close}
                    </span>
                  )}
                  {!isOpenToday && (
                    <span className="text-sm text-gray-400 dark:text-gray-500 whitespace-nowrap">
                      {t('home.checkHours')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ---------- SERVICES ---------- */}
      <section id="services" className="py-14 sm:py-16 bg-white border-y border-gray-200/70 dark:border-gray-200/30">
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="text-center max-w-xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.theMenu')}</span>              <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.craftedServices')}
            </h2>
            <p className="mt-6 text-gray-600 dark:text-gray-400">{t('home.servicesSub')}</p>
          </div>

          <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {services.map((s, i) => (
              <div
                key={s.titleKey}
                className="card card-hover p-6 flex flex-col animate-fade-up"
                style={{ animationDelay: `${i * 70}ms` }}
              >
                <span className="w-12 h-12 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center">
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
          <div className="text-center max-w-xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.whyUs')}</span>              <h2 className="mt-3 font-[var(--font-display)] text-3xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.everythingOnePlace')}
            </h2>
            <p className="mt-2 sm:mt-4 text-sm sm:text-base text-gray-600 dark:text-gray-400">{t('home.featuresSub')}</p>
          </div>

          <div className="mt-6 sm:mt-10 grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-5">
            {features.map((f, i) => (
              <div
                key={f.titleKey}
                className="card card-hover p-3 sm:p-6 text-center animate-fade-up"
                style={{ animationDelay: `${i * 60}ms` }}
              >
                <span className="w-8 h-8 sm:w-11 sm:h-11 rounded-xl bg-gold-100 text-gold-700 flex items-center justify-center mx-auto">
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
          <div className="text-center max-w-xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.testimonials')}</span>              <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.lovedByClients')}
            </h2>
          </div>

          <div className="mt-10 grid sm:grid-cols-3 gap-5">
            {reviews.map((r, i) => (
              <figure
                key={r.name}
                className="card card-hover p-6 animate-fade-up"
                style={{ animationDelay: `${i * 80}ms` }}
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
                  <span className="w-9 h-9 rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-white flex items-center justify-center text-sm font-bold">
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
          <div className="text-center max-w-xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-widest text-gold-600">{t('home.visitUs')}</span>              <h2 className="mt-3 font-[var(--font-display)] text-4xl sm:text-5xl font-bold tracking-tight text-gray-950 dark:text-gray-50">
              {t('home.getInTouch')}
            </h2>
            <p className="mt-4 text-gray-600 dark:text-gray-400">{t('home.contactSub')}</p>
          </div>

          <div className="mt-10 grid grid-cols-3 gap-3 sm:gap-5">
            {/* Address */}
            <div className="card card-hover p-3 sm:p-6 text-center">
              <span className="w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
                <IconMapPin width={18} height={18} />
              </span>
              <h3 className="mt-2 sm:mt-3 font-semibold text-gray-900 dark:text-gray-100 text-[10px] sm:text-base">{t('home.visitUs')}</h3>
              <p className="mt-1 sm:mt-1.5 text-[9px] sm:text-sm text-gray-500 dark:text-gray-400 leading-relaxed break-anywhere">
                {shopAddress}
              </p>
            </div>

            {/* Phone */}
            <div className="card card-hover p-3 sm:p-6 text-center">
              <span className="w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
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
            <div className="card card-hover p-3 sm:p-6 text-center">
              <span className="w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-gold-100 to-gold-200 text-gold-700 flex items-center justify-center mx-auto">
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
          <div className="relative overflow-hidden rounded-3xl p-10 sm:p-16 text-center text-white shadow-2xl" style={{ background: 'linear-gradient(to bottom right, #0f0d0a, #1c1a16, #0f0d0a)' }}>
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute -top-20 right-0 w-80 h-80 rounded-full bg-gold-500/20 blur-3xl" />
              <div className="absolute -bottom-24 left-0 w-80 h-80 rounded-full bg-gold-600/15 blur-3xl" />
            </div>
            <div className="relative">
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
      <footer className="border-t border-gray-200/70 dark:border-gray-200/10 py-8 dark:bg-[#0f0d0a]">
        <div className="max-w-6xl mx-auto px-5 sm:px-8">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            {/* Brand */}
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-gradient-to-br from-gold-500 to-gold-700 flex items-center justify-center text-white">
                <IconScissors width={15} height={15} />
              </span>
              <span className="font-[var(--font-display)] font-bold text-gray-900 dark:text-gray-100">
                {shopName} <span className="gradient-text">{t('home.barberShop')}</span>
              </span>
            </div>

            {/* Quick Links */}
            <div className="flex items-center gap-6 text-sm text-gray-500 dark:text-gray-400">
              <a href="#services" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navServices')}</a>
              <a href="#features" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navFeatures')}</a>
              <a href="#reviews" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.navReviews')}</a>
              <a href="#contact" className="hover:text-gray-900 dark:hover:text-gray-100 transition-colors">{t('home.contact')}</a>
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