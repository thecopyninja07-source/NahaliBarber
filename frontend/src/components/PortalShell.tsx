// frontend/src/components/PortalShell.tsx
// Shared premium shell for all three portals (owner/barber/client)

'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import PushNotificationManager from '@/components/PushNotificationManager';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import ThemeToggle from '@/components/ThemeToggle';
import InstallAppButton from '@/components/InstallAppButton';
import ApiStatusBar from '@/components/ApiStatusBar';
import ApiErrorState from '@/components/ApiErrorState';
import WriteFeedback from '@/components/WriteFeedback';
import { useI18n } from '@/lib/i18n';
import { useRealtime } from '@/lib/useRealtime';
import { useApiStatus } from '@/lib/apiStatus';
import { reportAuthExpired } from '@/lib/sessionExpiry';
import { clearSessionCookie } from '@/lib/sessionCookie';
import { BRAND } from '@/lib/brand';
import {
  IconScissors,
  IconLogout,
  IconChevronLeft,
  IconChevronRight,
} from '@/components/icons';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// The boot-time session check runs once per tab load, not once per page mount:
// the token does not change between client-side navigations, and re-asking on
// every route change would add a request to each one.
let sessionChecked = false;

interface NavItem {
  href: string;
  label: string;
  labelKey?: string;
  icon: React.ReactNode;
}

interface PortalShellProps {
  role: 'owner' | 'barber' | 'client';
  roleLabel: string;
  navItems: NavItem[];
  accent: {
    badge: string;
    active: string;
    avatar: string;
    gradient: string;
    mobileActiveText: string;
    mobileActiveBg: string;
    mobileIndicator: string;
  };
  className?: string;
  children: React.ReactNode;
}

export default function PortalShell({ role, roleLabel, navItems, accent, className, children }: PortalShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t, locale } = useI18n();
  // Shared API health: draws the warning banner, and replaces a page that
  // loaded nothing with an explanation instead of a screen of zeros.
  const api = useApiStatus();

  const navLabel = (item: NavItem) => (item.labelKey ? t(item.labelKey) : item.label);
  const roleT = role === 'barber' ? t('auth.barber') : role === 'owner' ? t('auth.owner') : t('auth.client');
  const dateLocale = locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US';
  // Deterministic initial state for SSR: the server and the FIRST client
  // render must produce identical HTML or React throws a hydration error.
  // The responsive collapse/expand is applied by the effect below, right
  // after mount (a one-frame flash on narrow screens is the tradeoff).
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [user, setUser] = useState<any>(null);

  // Live unread-message badge on the Messages nav item.
  const [unread, setUnread] = useState(0);
  const myIdRef = useRef<string | null>(null);
  const hasMessagesNav = navItems.some((i) => i.href.includes('/messages'));

  const refreshUnread = useCallback(async () => {
    const token = localStorage.getItem('token');
    if (!token || !hasMessagesNav) return;
    try {
      const res = await fetch(`${API_URL}/api/v1/messages/unread/count`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) setUnread(data.data?.unread || 0);
    } catch (err) {
      // Badge is best-effort — never block the shell on it.
    }
  }, [hasMessagesNav]);

  useEffect(() => {
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      try {
        const parsed = JSON.parse(storedUser);
        setUser(parsed);
        myIdRef.current = parsed?.id || null;
      } catch {}
    } else {
      router.push('/login');
    }
    refreshUnread();
  }, [router, refreshUnread]);

  // Boot-time session check: a token that is expired, revoked (password change
  // / deactivation) or belongs to a deleted account must land on the login
  // screen, instead of leaving every page showing generic errors forever.
  useEffect(() => {
    if (sessionChecked) return;
    sessionChecked = true;
    const token = localStorage.getItem('token');
    if (!token) return;
    fetch(`${API_URL}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
      .then((res) => {
        if (res.status === 401 || res.status === 403) reportAuthExpired();
      })
      .catch(() => {
        // An unreachable API is not a session verdict — the API status bar owns it.
      });
  }, []);

  // Refetch the badge whenever the route changes (e.g. returning from the chat
  // after marking messages read).
  useEffect(() => {
    refreshUnread();
  }, [pathname, refreshUnread]);

  // ⚡ Real-time: badge updates the instant a message arrives (or is read).
  useRealtime(
    ['message:new', 'message:read'],
    (e?: MessageEvent) => {
      if (!e) return refreshUnread();
      try {
        const payload = e.data ? JSON.parse(e.data) : null;
        if (e.type === 'message:new' && payload?.receiverId && payload.receiverId !== myIdRef.current) {
          return; // a message between other users — not mine
        }
      } catch {}
      refreshUnread();
    },
    // `chrome`: this refreshes the shell's own badge, which lives outside the
    // page subtree and so is not touched when a retry re-mounts the page.
    { pollMs: 0, chrome: true }
  );

  // The barber portal re-themes its whole subtree from the `barber-portal`
  // class (see globals.css): green-charcoal dark canvas instead of the
  // console's navy. Popovers and modals — the language switcher, the install
  // prompt, the avatar uploader — render through a portal to <body>, i.e.
  // OUTSIDE that subtree, so they would keep the navy treatment. Mirroring the
  // class onto <body> while a barber route is mounted brings them along; the
  // cleanup drops it on unmount, so switching portals restores the other
  // surfaces on the next paint.
  useEffect(() => {
    if (role !== 'barber') return;
    document.body.classList.add('barber-portal');
    return () => document.body.classList.remove('barber-portal');
  }, [role]);

  const unreadBadge = (item: NavItem) => {
    if (!item.href.includes('/messages') || unread <= 0) return null;
    return (
      <span
        className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center shadow-sm"
        aria-label={`${unread} ${t('nav.unreadMessages')}`}
      >
        {unread > 99 ? '99+' : unread}
      </span>
    );
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 1023px)');
    const apply = () => setSidebarOpen(!mq.matches);
    apply();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(apply);
      return () => mq.removeListener(apply);
    }
    return undefined;
  }, []);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('rememberMe');
    clearSessionCookie();
    router.push('/');
  };

  const isActive = (href: string) =>
    pathname === href || pathname?.startsWith(href + '/');

  const getAvatarUrl = () => {
    if (!user?.avatar_url) return null;
    if (user.avatar_url.startsWith('http://') || user.avatar_url.startsWith('https://')) {
      return user.avatar_url;
    }
    return `${API_URL}${user.avatar_url}`;
  };

  const avatarUrl = getAvatarUrl();
  const activePage = navItems.find((item) => isActive(item.href));
  const activeLabel = activePage ? navLabel(activePage) : t('nav.dashboard');
  const isClient = role === 'client';

  // ✅ FIXED: Avatar with proper image display - using object-position center
  const avatar = (
    <div className="relative group">
      <button
        onClick={handleLogout}
        className={`flex items-center gap-3 text-left rounded-xl p-2 hover:bg-gray-100 transition-colors ${sidebarOpen ? 'w-full' : 'justify-center'}`}
        title={t('common.logout')}
      >
        <span className="relative flex-shrink-0">
          {avatarUrl ? (
            <div className="w-9 h-9 rounded-full ring-2 ring-white shadow flex-shrink-0 overflow-hidden bg-gray-100">
              <img
                src={avatarUrl}
                alt={user?.name || roleLabel}
                className="w-full h-full block"
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  objectPosition: 'center',
                  display: 'block'
                }}
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                  // Show initials fallback
                  const parent = e.currentTarget.parentElement;
                  if (parent) {
                    const initials = document.createElement('span');
                    initials.className = `w-9 h-9 rounded-full ${accent.avatar} flex items-center justify-center font-bold text-sm ring-2 ring-white shadow flex-shrink-0`;
                    initials.textContent = user?.name?.charAt(0)?.toUpperCase() || roleLabel.charAt(0);
                    parent.appendChild(initials);
                  }
                }}
              />
            </div>
          ) : (
            <span className={`w-9 h-9 rounded-full ${accent.avatar} flex items-center justify-center font-bold text-sm ring-2 ring-white shadow flex-shrink-0`}>
              {user?.name?.charAt(0)?.toUpperCase() || roleLabel.charAt(0)}
            </span>
          )}
          <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white" />
        </span>
        {sidebarOpen && (
          <span className="min-w-0 lg:block">
            <span className="block text-sm font-semibold text-gray-900 truncate max-w-[140px]">
              {user?.name || roleT}
            </span>
            <span className="block text-[11px] text-gray-500 truncate max-w-[140px]">
              {user?.email || ''}
            </span>
          </span>
        )}
      </button>
    </div>
  );

  // Mobile bottom tab bar
  const mobileTabBar = (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-gray-900 border-t border-gray-200/60 dark:border-gray-700/60 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.4)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex items-center justify-around px-2 pt-2 pb-1.5">
        {navItems.map((item) => {
          const active = isActive(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`relative flex flex-col items-center justify-center gap-1.5 flex-1 min-w-0 rounded-2xl py-2 px-1 transition-all duration-200 ${
                active ? accent.mobileActiveBg + ' ' + accent.mobileActiveText : 'text-gray-400 hover:text-gray-600'
              }`}
            >
              {unreadBadge(item)}
              <span className={`text-[22px] leading-none transition-transform duration-200 ${active ? 'scale-110' : ''}`}>{item.icon}</span>
              <span className={`text-[10px] leading-none ${active ? 'font-bold' : 'font-medium'}`}>
                {navLabel(item)}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );

  // ============================================================
  // CLIENT: top navbar + bottom mobile nav
  // ============================================================
  if (isClient) {
    return (
      <div className={`min-h-dvh bg-gray-50 dark:bg-gray-950 flex flex-col ${className || ''}`}>
        <nav className="sticky top-0 z-40 bg-white/85 dark:bg-gray-100/85 backdrop-blur-xl border-b border-gray-200/70 dark:border-gray-200/10 shadow-sm">
          <div className="pt-[env(safe-area-inset-top)]">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
              <div className="flex items-center justify-between h-16">
                <Link href="/client/dashboard" className="flex items-center gap-2.5 group min-w-0">
                  <span className={`w-9 h-9 rounded-xl ${accent.gradient} flex items-center justify-center text-white shadow-md group-hover:scale-105 transition-transform flex-shrink-0`}>
                    <IconScissors width={16} height={16} />
                  </span>
                  <div className="hidden sm:block leading-tight">
                    <span className="font-[var(--font-display)] text-lg font-bold text-gray-900 block">
                      {BRAND.shortName}
                    </span>
                    <span className="font-[var(--font-display)] text-sm font-semibold text-gold-600 block -mt-0.5">
                      {BRAND.name.split(' ').slice(1).join(' ')}
                    </span>
                  </div>
                  <span className="text-sm font-bold text-gray-900 truncate md:hidden">
                    {activeLabel}
                  </span>
                  <span className={`text-[10px] font-bold uppercase tracking-wider ${accent.badge} px-2 py-0.5 rounded-full hidden md:inline`}>
                    {roleT}
                  </span>
                </Link>

                <div className="hidden md:flex items-center gap-1">
                  {navItems.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`relative flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-medium transition-all ${
                        isActive(item.href)
                          ? accent.active + ' shadow-sm'
                          : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                      }`}
                    >
                      <span className="text-[18px]">{item.icon}</span>
                      {navLabel(item)}
                      {unreadBadge(item)}
                    </Link>
                  ))}
                </div>

                {/* Desktop right side */}
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <InstallAppButton variant="compact" showLabel={false} />
                  <ThemeToggle compact />
                  <LanguageSwitcher compact />
                  
                  {/* Logout button - visible on all screen sizes for client */}
                  <button
                    onClick={handleLogout}
                    className="flex items-center gap-1.5 px-2 py-2 text-sm text-gray-500 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors"
                    aria-label={t('common.logout')}
                  >
                    <IconLogout width={18} height={18} />
                    <span className="hidden sm:inline">{t('common.logout')}</span>
                  </button>
                  
                  <span className={`text-[10px] font-bold uppercase tracking-wider ${accent.badge} px-2 py-0.5 rounded-full hidden sm:inline-block`}>
                    {roleT}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </nav>

        <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-5">
          <h1 className="page-title hidden sm:block">{activeLabel}</h1>
          <p
            className="page-subtitle hidden sm:block"
            // The date string can differ if the server runs in a different
            // timezone than the browser — client wins after hydration.
            suppressHydrationWarning
          >
            {new Date().toLocaleDateString(dateLocale, {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
            })}
          </p>
        </div>

        {/* pt-16 on phones reserves the band the floating notification bell
            hovers over (see PushNotificationManager). Without it the bell sits
            on the first control of the page — the appointment filter chips, or
            the search field on the lists — and swallows taps meant for them.
            md:py-6 restores the normal rhythm once the bell moves aside. */}
        <main className="max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-16 pb-28 md:py-6 md:pb-6 flex-1">
          <ApiStatusBar />
          {api.blocked && <ApiErrorState />}          {/* The page stays MOUNTED while blocked — only hidden. Unmounting it
              would tear down its data layer, leaving nothing able to refetch
              and recover. `contents` keeps the wrapper layout-transparent;
              the key lets a retry re-mount pages that can't refetch by
              themselves. */}
          <div
            key={api.retryToken}
            className={api.blocked ? 'hidden' : 'contents'}
          >
            {children}
          </div>
          <PushNotificationManager />
        </main>

        <WriteFeedback />

        {mobileTabBar}
      </div>
    );
  }

  // ============================================================
  // OWNER / BARBER
  // ============================================================
  return (
    <div className={`min-h-dvh bg-gray-50 dark:bg-gray-950 ${className || ''}`}>
      <header className="md:hidden sticky top-0 z-40 bg-white/85 dark:bg-gray-100/85 backdrop-blur-xl border-b border-gray-200/70 dark:border-gray-200/10 shadow-sm">
        <div className="pt-[env(safe-area-inset-top)]">
          <div className="flex items-center justify-between gap-3 h-14 px-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className={`w-8 h-8 rounded-lg ${accent.gradient} flex items-center justify-center text-white shadow-md flex-shrink-0`}>
                <IconScissors width={15} height={15} />
              </span>
              <h1 className="text-base sm:text-lg font-bold text-gray-900 truncate">
                {activeLabel}
              </h1>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <InstallAppButton variant="compact" showLabel={false} />
              <ThemeToggle compact />
              <LanguageSwitcher compact />
              {/* Logout button on mobile header - next to language switcher */}
              <button
                onClick={handleLogout}
                className="p-2 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                aria-label={t('common.logout')}
              >
                <IconLogout width={18} height={18} />
              </button>
              <span className={`text-[10px] font-bold uppercase tracking-wider ${accent.badge} px-2 py-0.5 rounded-full hidden sm:inline-block`}>
                {roleT}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* ONE layout for both breakpoints, with `{children}` rendered exactly
          once. It used to be rendered twice — once in a desktop-only container
          and again in a `md:hidden` one — which mounted every page component
          twice: two analytics fetches, two SSE subscriptions and a duplicate
          copy of the whole page in the DOM (the hidden copy also produced the
          recharts "width/height of chart should be greater than 0" warnings).
          The responsive differences are now expressed with `md:` prefixes. */}
      <div className="md:flex md:h-dvh">
        {/* Sidebar */}
        <aside
          className={`${
            sidebarOpen ? 'w-64' : 'w-[72px]'
          } hidden bg-white dark:bg-gray-100 border-r border-gray-200/70 dark:border-gray-200/10 md:flex md:flex-col transition-all duration-300 shrink-0 shadow-sm`}
        >
          <div className={`flex items-center ${sidebarOpen ? 'justify-between px-4' : 'justify-center'} h-16 border-b border-gray-100`}>
            <Link href={navItems[0].href} className="flex items-center gap-2">
              <span className={`w-10 h-10 rounded-xl ${accent.gradient} flex items-center justify-center text-white shadow-md`}>
                <IconScissors width={18} height={18} />
              </span>
              {sidebarOpen && (
                <div className="leading-tight">
                  <span className="font-[var(--font-display)] text-lg font-bold text-gray-900 block">
                    {BRAND.shortName}
                  </span>
                  <span className="font-[var(--font-display)] text-sm font-semibold text-gold-600 block -mt-0.5">
                    {BRAND.name.split(' ').slice(1).join(' ')}
                  </span>
                </div>
              )}
            </Link>
          </div>

          <nav className={`flex-1 flex flex-col ${sidebarOpen ? 'px-3 py-4 gap-1' : 'px-0 py-6 gap-2'}`}>
            {navItems.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={navLabel(item)}
                  className={`nav-link relative ${active ? accent.active : ''} ${
                    sidebarOpen
                      ? ''
                      : 'flex-col justify-center items-center !px-0 py-3 mx-2 rounded-xl'
                  }`}
                >
                  <span className={`${sidebarOpen ? 'text-[19px]' : 'text-[22px]'} flex-shrink-0`}>{item.icon}</span>
                  {sidebarOpen && <span>{navLabel(item)}</span>}
                  {unreadBadge(item)}
                </Link>
              );
            })}
          </nav>

          {/* Sidebar bottom */}
          <div className={`border-t border-gray-100 ${sidebarOpen ? 'p-3 space-y-2' : 'py-3 flex flex-col items-center gap-3'}`}>
            <div>
              <InstallAppButton variant="compact" showLabel={sidebarOpen} />
            </div>
            
            <div>
              {avatar}
            </div>
            
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className={`flex items-center gap-2 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors text-xs font-medium ${
                sidebarOpen ? 'w-full px-3 py-2' : 'justify-center w-10 h-10'
              }`}
            >
              {sidebarOpen ? (
                <>
                  <IconChevronLeft width={15} height={15} />
                  {t('common.collapse')}
                </>
              ) : (
                <IconChevronRight width={15} height={15} />
              )}
            </button>
          </div>
        </aside>

        {/* Main column — desktop only (mobile uses the sticky header above
            and scrolls the document instead). */}
        <div className="md:flex md:min-w-0 md:flex-1 md:flex-col md:overflow-hidden">
          <header className="hidden bg-white/85 dark:bg-gray-100/85 backdrop-blur-xl border-b border-gray-200/70 dark:border-gray-200/10 px-4 sm:px-6 py-4 md:flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="page-title !text-xl sm:!text-2xl truncate">{activeLabel}</h1>
              <p
                className="text-xs text-gray-400 mt-0.5 truncate"
                // Timezone-safe: server and client may render different dates.
                suppressHydrationWarning
              >
                {new Date().toLocaleDateString(dateLocale, {
                  weekday: 'long',
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
              <ThemeToggle compact />
              <LanguageSwitcher compact />
              <div className="hidden lg:flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gray-100 text-gray-500 text-sm">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="font-medium">{roleT}</span>
              </div>
            </div>
          </header>

          {/* Mobile: a plain block, so the document scrolls and the sticky
              header behaves (`pb-36` clears the fixed tab bar).
              Desktop: the scroll container of the `h-dvh` column. */}
          {/* pt-16 on phones, md:pt-14 on desktop: both reserve the band the
              floating notification bell hovers over, so it never covers the
              first row of controls (the search fields and the Refresh/Add
              buttons). Without it the bell sat on top of them at every width —
              the desktop sweep never noticed because it only looked for console
              and network errors, not for what covers what. */}
          <main className="px-4 pt-16 pb-36 overscroll-contain md:flex-1 md:overflow-y-auto md:px-6 md:pb-6 md:pt-14">
            <ApiStatusBar />
            {api.blocked && <ApiErrorState />}            {/* See the client branch above: kept mounted (hidden) so it can
                heal itself, and keyed so a retry can re-mount it. */}
            <div
              key={api.retryToken}
              className={api.blocked ? 'hidden' : 'contents'}
            >
              {children}
            </div>
          </main>
        </div>
      </div>

      {/* Single bell instance for owner/barber — fixed position, so it can
          live outside both the desktop and mobile scroll containers. */}
      <PushNotificationManager />

      {/* Write results are fixed-position and shared, so one instance covers
          both the desktop scroll container and the mobile document scroll. */}
      <WriteFeedback />

      {mobileTabBar}
    </div>
  );
}