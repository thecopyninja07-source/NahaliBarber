'use client';

// frontend/src/components/PushNotificationManager.tsx
// Push Notification Manager + in-app Notification Center — one floating bell.
//// - Not subscribed: a polished card floats in the top corner with a pitch,
//   status feedback and a one-tap "Enable" button. Can be dismissed forever.
// - Subscribed: a compact "Notifications On" pill appears briefly, then hides
//   itself — the status signal never lingers after the user is done with it.
// - After the pill/card hides (or is dismissed), a quiet 🔔 bell stays in the
//   top corner (mirrored: right for LTR, left for RTL) so notifications can
//   always be re-opened / managed later.
// - The bell doubles as the in-app notification center: it shows a live red
//   badge (SSE `notification:new` push, no polling) and, when opened, lists the
//   user's notifications — tap one to open it (marks it read), "Mark all as
//   read" clears the badge. The push on/off controls live in the same panel.
// - RTL-aware: positioned with `end-*`, text with `text-start`.

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { ensureServiceWorker } from '@/lib/pwa';
import {
  PUSH_ISSUE_ICON,
  classifyPushError,
  diagnosePushEnvironment,
  isHardBlocker,
  pushApiAvailable,
  pushIssueTextKeys,
  type PushIssueCode,
} from '@/lib/pushDiagnostics';
import { useRealtime } from '@/lib/useRealtime';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
const API_BASE = `${API_URL}/api`;

// The guide is a home-page ask: the three dashboards are where someone lands
// after signing in, and where "did my reminder get set?" is on their mind.
// Sign-in, booking, profile and the lists keep their own rhythm.
const HOME_PATHS = new Set(['/client/dashboard', '/barber/dashboard', '/owner/dashboard']);

type MsgType = 'success' | 'error' | 'info';

const MSG_STYLES: Record<MsgType, string> = {
  success: 'bg-emerald-50 border-emerald-200 text-emerald-700',
  error: 'bg-red-50 border-red-200 text-red-600',
  info: 'bg-gold-50 border-gold-200 text-gold-700',
};

interface NotifItem {
  id: string;
  title: string;
  message: string;
  type: string;
  is_read: boolean;
  data: { url?: string; params?: Record<string, unknown> } | null;
  created_at: string;
}

export default function PushNotificationManager() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [isSubscribed, setIsSubscribed] = useState(false);

  // The last reason notifications could not be enabled here (null = no known
  // problem). Stored as a code rather than a message so the panel renders a
  // persistent, localized explanation with a fix — instead of a flash the user
  // may miss while wondering why the button did nothing.
  const [issue, setIssue] = useState<PushIssueCode | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [msgType, setMsgType] = useState<MsgType>('info');
  const [expanded, setExpanded] = useState(false);
  // When true the corner UI is minimized to a quiet bell — the status card or
  // pill has been seen and the user is "done" with it.
  // Starts HIDDEN: a floating card must never auto-open and cover page
  // content (bookings, modals…). The bell is quiet by default and the panel
  // opens only when the user clicks it — the enable-pitch and notification
  // list live inside the panel.
  const [hidden, setHidden] = useState(true);
  const clearTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);

  // ── Home-page guide (option A) ────────────────────────────────────────
  // A card beside the bell with a dashed line to it. It is an ask, not a
  // one-time onboarding: it comes back on every visit to a home page while
  // notifications are off. A dismissal silences only the current visit.
  const pathname = usePathname();
  const isHome = !!pathname && HOME_PATHS.has(pathname);
  // Gates the guide until the subscription probe has actually run — without
  // it, an already-subscribed user would see the card flash on load.
  const [checked, setChecked] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideDismissed = useRef(false);

  // ── In-app notification center state ──────────────────────────────────
  const [unread, setUnread] = useState(0);
  const [notifs, setNotifs] = useState<NotifItem[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);
  const myIdRef = useRef<string | null>(null);

  // Show transient feedback (success/error/info) that auto-clears after 5s.
  const flash = useCallback((text: string, type: MsgType = 'info') => {
    setMessage(text);
    setMsgType(type);
    if (clearTimer.current) window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(() => setMessage(null), 5000);
  }, []);

  // Re-check whether this device can enable push at all, and surface a blocking
  // reason immediately (in-app browser, plain http, iPhone not installed, a
  // blocked permission…). Called on mount, whenever the panel is opened, and
  // before each attempt — so fixing it on the phone clears the message itself.
  const refreshDiagnosis = useCallback((): PushIssueCode => {
    const code = diagnosePushEnvironment();
    setIssue(code === 'ok' || code === 'permission-default' ? null : code);
    return code;
  }, []);

  useEffect(
    () => () => {
      if (clearTimer.current) window.clearTimeout(clearTimer.current);
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    },
    []
  );

  // Fetch the unread badge count (best-effort — never block the UI on it).
  const refreshUnread = useCallback(async () => {
    const token = localStorage.getItem('token');
    if (!token) return;
    try {
      const res = await fetch(`${API_BASE}/v1/notifications/unread/count`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) setUnread(data.data?.unread || 0);
    } catch {
      // badge is best-effort
    }
  }, []);

  // Fetch the notification list shown inside the bell panel.
  const fetchNotifs = useCallback(async () => {
    const token = localStorage.getItem('token');
    if (!token) return;
    setNotifLoading(true);
    try {
      const res = await fetch(`${API_BASE}/v1/notifications?limit=20`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) setNotifs(data.data || []);
    } catch {
      // list is best-effort
    } finally {
      setNotifLoading(false);
    }
  }, []);

  useEffect(() => {
    // Once the user dismisses the floating prompt, remember it so it never
    // comes back (the subscribed pill is never hidden — users must always be
    // able to turn notifications off).
    try {
      if (localStorage.getItem('pushPromptDismissed') === 'true') {
        // Don't re-show the enable card this session — the quiet bell remains.
        setHidden(true);
      }
      // The "On" pill shows only once per browser session, not on every page.
      if (sessionStorage.getItem('pushPillSeen') === '1') {
        setHidden(true);
      }
    } catch {
      // ignore storage errors (private mode, etc.)
    }
    // Remember who is logged in, so the live badge only reacts to events that
    // belong to this account (the SSE stream carries all users' events).
    try {
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        myIdRef.current = parsed?.id || null;
      }
    } catch {
      // ignore
    }
    refreshUnread();
    refreshDiagnosis();
    checkSupport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Each visit to a home page re-arms the guide. Navigating away closes it;
  // coming back shows it again. Dismissing only silences THIS visit.
  useEffect(() => {
    guideDismissed.current = false;
    setGuideOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!isHome || !checked || isSubscribed || guideDismissed.current) {
      setGuideOpen(false);
      return;
    }
    let hasSession = false;
    try {
      hasSession = !!localStorage.getItem('token');
    } catch {
      hasSession = false;
    }
    setGuideOpen(hasSession);
  }, [isHome, checked, isSubscribed, pathname]);

  // ⚡ Live badge: the instant a notification lands for THIS user, the unread
  // count refreshes (no polling). If the panel is open, the list refreshes too.
  const panelOpen = isSubscribed ? expanded : !hidden;
  useRealtime(
    ['notification:new'],
    (e?: MessageEvent) => {
      if (!e) {
        refreshUnread();
        if (panelOpen) fetchNotifs();
        return;
      }
      try {
        const payload = e.data ? JSON.parse(e.data) : null;
        if (payload?.userId && payload.userId !== myIdRef.current) {
          return; // a notification for another account — not mine
        }
      } catch {
        // ignore malformed payloads
      }
      refreshUnread();
      if (panelOpen) fetchNotifs();
    },
    { pollMs: 60000 }
  );

  const dismissGuide = () => {
    guideDismissed.current = true;
    setGuideOpen(false);
  };

  // Re-open the notification UI from the quiet bell: subscribed users get the
  // manage card, others get the enable card. Nothing can ever get stuck off.
  const showFromBell = () => {
    // The bell and the guide are two doors to the same panel; opening the
    // panel ends this visit's ask rather than stacking the two.
    dismissGuide();
    setHidden(false);
    if (isSubscribed) setExpanded(true);
    refreshUnread();
    fetchNotifs();
    refreshDiagnosis();
    try {
      localStorage.removeItem('pushPromptDismissed');
      sessionStorage.removeItem('pushPillSeen');
    } catch {
      // ignore storage errors
    }
  };

  // Auto-hide the "On" pill a few seconds after it appears, so the status
  // signal doesn't linger — unless the user is managing it (expanded).
  useEffect(() => {
    if (!isSubscribed || hidden || expanded) return;
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      setHidden(true);
      try {
        sessionStorage.setItem('pushPillSeen', '1');
      } catch {
        // ignore storage errors
      }
    }, 6000);
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, [isSubscribed, hidden, expanded]);

  const checkSupport = async () => {
    try {
      if (pushApiAvailable()) {
        try {
          const registration = await ensureServiceWorker();
          if (!registration) {
            setIsSubscribed(false);
            return;
          }
          const subscription = await registration.pushManager.getSubscription();
          setIsSubscribed(!!subscription);

          // Re-assert ownership: this browser's push endpoint belongs to the
          // CURRENTLY logged-in account. The server moves the endpoint to this
          // user (and removes it from any other account that previously used
          // this browser) — so switching accounts on the same device can never
          // leak another account's notifications onto this screen.
          if (subscription) {
            const token = localStorage.getItem('token');
            if (token) {
              try {
                await fetch(`${API_BASE}/push/subscribe`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                  },
                  body: JSON.stringify({ subscription }),
                });
              } catch (error) {
                console.error('Error re-asserting subscription:', error);
              }
            }
          }
        } catch (error) {
          console.error('Error checking subscription:', error);
        }
      }
    } finally {
      // The probe is over either way. Until it runs, the guide stays hidden so
      // a subscribed device never sees an "enable" card it does not need.
      setChecked(true);
    }
  };

  const subscribeToPush = async () => {
    setMessage(null);

    // Re-check the environment on every attempt: the user may have just fixed it
    // (installed to the Home Screen, unblocked the permission, reopened the link
    // in a real browser). When something still blocks push we explain it rather
    // than firing a permission prompt that cannot succeed.
    if (refreshDiagnosis() !== 'ok') {
      setExpanded(true);
      setHidden(false);
      return;
    }

    setLoading(true);
    setIssue(null);

    try {
      const permission = await Notification.requestPermission();

      if (permission === 'denied') {
        setIssue('permission-blocked');
        return;
      }
      if (permission !== 'granted') {
        // The prompt was dismissed without an answer — not an error; try again.
        setIssue('permission-default');
        return;
      }

      let keyData: { success?: boolean; data?: { publicKey?: string } };
      try {
        const keyResponse = await fetch(`${API_BASE}/push/public-key`);
        keyData = await keyResponse.json();
      } catch (error) {
        console.error('Error fetching push key:', error);
        setIssue('network');
        return;
      }

      if (!keyData?.data?.publicKey) {
        setIssue('server-config');
        return;
      }

      // A push subscription belongs to a service-worker registration, so make
      // sure one is registered and active first. ensureServiceWorker() registers
      // on demand and times out, so a missing worker can no longer leave the
      // button spinning forever.
      const registration = await ensureServiceWorker();
      if (!registration) {
        setIssue('no-service-worker');
        return;
      }

      let subscription: PushSubscription;
      try {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyData.data.publicKey,
        });
      } catch (error) {
        console.error('Error subscribing:', error);
        setIssue(classifyPushError(error, 'subscribe'));
        return;
      }

      const token = localStorage.getItem('token');
      let saved = false;
      try {
        const subResponse = await fetch(`${API_BASE}/push/subscribe`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ subscription }),
        });
        const subData = await subResponse.json();
        saved = !!subData?.success;
      } catch (error) {
        console.error('Error saving push subscription:', error);
        setIssue('network');
        return;
      }

      if (!saved) {
        setIssue('unknown');
        return;
      }

      setIssue(null);
      setIsSubscribed(true);
      setExpanded(true);
      setHidden(false);
      flash(t('notifications.enabled'), 'success');
      // The "On" confirmation disappears on its own once the user is done.
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(() => {
        setHidden(true);
        try {
          sessionStorage.setItem('pushPillSeen', '1');
        } catch {
          // ignore storage errors
        }
      }, 5000);
    } catch (error) {
      // Only genuinely unexpected throws land here now — each known failure
      // above is mapped to a specific code the user can act on.
      console.error('Error subscribing:', error);
      setIssue(classifyPushError(error, 'subscribe'));
    } finally {
      setLoading(false);
    }
  };

  const enableFromGuide = async () => {
    // The card's button is the shortest path: straight to the permission
    // prompt. Blockers (iPhone not installed, blocked permission, in-app
    // browser) open the panel with the reason and the fix instead, because no
    // prompt can appear there.
    dismissGuide();
    await subscribeToPush();
  };

  const unsubscribeFromPush = async () => {
    // Turning notifications off is an answer, not an invitation to ask again
    // the moment the bell comes back.
    dismissGuide();
    setLoading(true);
    setMessage(null);

    try {
      const registration = await ensureServiceWorker();
      if (!registration) {
        setIsSubscribed(false);
        setExpanded(false);
        setLoading(false);
        return;
      }
      const subscription = await registration.pushManager.getSubscription();

      if (!subscription) {
        setIsSubscribed(false);
        setExpanded(false);
        setLoading(false);
        return;
      }

      await subscription.unsubscribe();

      const token = localStorage.getItem('token');
      await fetch(`${API_BASE}/push/unsubscribe`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });

      setIsSubscribed(false);
      setExpanded(false);
      flash(t('notifications.disabled'), 'success');
      // Show the "disabled" confirmation briefly, then minimize to the bell
      // and remember the choice so it doesn't auto-pop next session.
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(() => {
        setHidden(true);
        try {
          localStorage.setItem('pushPromptDismissed', 'true');
        } catch {
          // ignore storage errors
        }
      }, 5000);
    } catch (error) {
      console.error('Error unsubscribing:', error);
      flash(t('notifications.failedDisable'), 'error');
    } finally {
      setLoading(false);
    }
  };

  const markRead = async (id: string, url?: string) => {
    const token = localStorage.getItem('token');
    if (token) {
      try {
        await fetch(`${API_BASE}/v1/notifications/${id}/read`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // best-effort
      }
    }
    setNotifs((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
    setUnread((u) => Math.max(0, u - 1));
    if (url && url.startsWith('/')) router.push(url);
  };

  const markAllRead = async () => {
    const token = localStorage.getItem('token');
    if (token) {
      try {
        await fetch(`${API_BASE}/v1/notifications/read-all`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // best-effort
      }
    }
    setNotifs((prev) => prev.map((n) => ({ ...n, is_read: true })));
    setUnread(0);
  };

  const formatTime = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleString(
        locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US',
        { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      );
    } catch {
      return '';
    }
  };

  // The in-app notification center is independent of web-push support: even
  // on browsers without PushManager the bell, badge and list keep working —
  // only the "Enable notifications" button shows the not-supported message.

  const badge = unread > 0 && (
    <span
      className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center shadow-sm"
      aria-label={`${unread} ${t('notifications.unread')}`}
    >
      {unread > 99 ? '99+' : unread}
    </span>
  );

  const guideSpinner = (
    <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
  );

  // Minimized state: a quiet bell keeps notifications manageable without any
  // status card or pill lingering on the page.
  if (hidden) {
    return (
      <>
        {guideOpen && !isSubscribed && (
          <>
            {/* A scrim focuses the ask, but the bell itself stays above it so
                the line's target is still the brightest thing on screen. */}
            <button
              type="button"
              aria-label={t('notifications.dismiss')}
              onClick={dismissGuide}
              className="fixed inset-0 z-40 bg-black/30 cursor-default"
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="notification-guide-title"
              className="fixed end-5 top-[calc(env(safe-area-inset-top)+9.5rem)] md:top-[10.5rem] z-50 w-[300px] max-w-[calc(100vw-2.5rem)] animate-fade-up"
            >
              {/* Dashed line up to the bell. `end-*` mirrors the whole guide
                  for Arabic without a separate RTL layout. */}
              <span
                aria-hidden="true"
                className="absolute -top-8 end-5 h-8 border-s border-dashed border-gold-400/70"
              />
              <span
                aria-hidden="true"
                className="absolute -top-[39px] end-[15px] h-0 w-0 border-x-[5px] border-x-transparent border-b-[7px] border-b-gold-400"
              />
              <div className="floating-surface rounded-2xl p-4 text-start">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-gold-700">
                  {t('notifications.guide.kicker')}
                </p>
                <h3
                  id="notification-guide-title"
                  className="mt-1.5 font-display text-base font-bold leading-snug text-gray-900"
                >
                  {t('notifications.guide.title')}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-gray-500">
                  {t('notifications.guide.body')}
                </p>
                <div className="mt-3.5 flex gap-2">
                  <button
                    onClick={enableFromGuide}
                    disabled={loading}
                    className="btn-primary flex-1 !py-2 text-xs"
                  >
                    {loading ? (
                      <>
                        {guideSpinner}
                        {t('notifications.enabling')}
                      </>
                    ) : (
                      t('notifications.guide.cta')
                    )}
                  </button>
                  <button
                    onClick={dismissGuide}
                    className="btn-secondary !py-2 text-xs"
                  >
                    {t('notifications.guide.later')}
                  </button>
                </div>
                <p className="mt-2 text-[10px] text-gray-400">{t('notifications.guide.fine')}</p>
              </div>
            </div>
          </>
        )}
        <button
          onClick={showFromBell}
          title={t('notifications.title')}
          aria-label={t('notifications.title')}
          className={`fixed top-[calc(env(safe-area-inset-top)+5rem)] md:top-24 end-5 w-10 h-10 rounded-full floating-surface flex items-center justify-center text-gray-500 hover:text-gold-700 hover:border-gold-300 transition-all duration-200 animate-pop ${
            guideOpen ? 'z-50 ring-2 ring-gold-400/70' : 'z-40'
          }`}
        >
          🔔
          {badge}
        </button>
      </>
    );
  }

  const msgBar =
    message !== null && (
      <p
        className={`mt-3 px-3 py-2 rounded-lg text-xs leading-relaxed border ${MSG_STYLES[msgType]}`}
      >
        {message}
      </p>
    );

  const spinner = (
    <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
  );

  // ============================================================
  // NOTIFICATION CENTER PANEL (shared by subscribed & not-subscribed)
  // ============================================================
  const centerPanel = (
    <div
      id="push-notifications-panel"
      className="w-[340px] max-w-[calc(100vw-2.5rem)] rounded-2xl floating-surface overflow-hidden text-start animate-fade-up"
    >
      {/* Header */}
      <div className="flex items-center gap-2.5 p-4 pb-3">
        <span className="w-9 h-9 rounded-xl bg-gold-100 text-gold-700 flex items-center justify-center flex-shrink-0">
          🔔
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-gray-900 leading-tight">{t('notifications.title')}</p>
          <p className="text-[11px] text-gray-500 font-medium truncate">
            {unread > 0 ? `${unread} ${t('notifications.unread')}` : t('notifications.allRead')}
          </p>
        </div>
        {unread > 0 && (
          <button
            onClick={markAllRead}
            className="text-[11px] font-semibold text-gold-700 hover:underline px-2 py-1 rounded-lg hover:bg-gold-50 transition-colors flex-shrink-0"
          >
            {t('notifications.markAllRead')}
          </button>
        )}
        <button
          onClick={() => {
            setHidden(true);
            setExpanded(false);
          }}
          aria-label={t('notifications.dismiss')}
          className="w-8 h-8 flex items-center justify-center rounded-lg bg-gray-100 text-gray-500 hover:bg-gray-200 hover:text-gray-700 transition-colors flex-shrink-0"
        >
          ✕
        </button>
      </div>

      {/* Push pitch (only when not yet subscribed) */}
      {!isSubscribed && (
        <p className="px-4 pb-3 text-xs text-gray-500 leading-relaxed">{t('notifications.subtitle')}</p>
      )}

      {msgBar}

      {/* Notification list */}
      <div className="max-h-[280px] overflow-y-auto border-t border-gray-100">
        {notifLoading && notifs.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-gray-400">{t('common.loading')}</p>
        ) : notifs.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-2xl mb-1.5">🔕</p>
            <p className="text-xs text-gray-400">{t('notifications.empty')}</p>
          </div>
        ) : (
          notifs.map((n) => (
            <button
              key={n.id}
              onClick={() => markRead(n.id, n.data?.url)}
              className="w-full text-start px-4 py-3 flex gap-3 hover:bg-gray-50 transition-colors border-b border-gray-50"
            >
              <span
                className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
                  n.is_read ? 'bg-gray-200' : 'bg-gold-500'
                }`}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-semibold text-gray-900 leading-snug">
                  {n.title}
                </span>
                <span className="block text-xs text-gray-500 leading-relaxed mt-0.5 line-clamp-2">
                  {n.message}
                </span>
                <span className="block text-[10px] text-gray-400 mt-1">{formatTime(n.created_at)}</span>
              </span>
            </button>
          ))
        )}
      </div>

      {/* Why notifications can't be enabled here — and what to do about it */}
      {!isSubscribed && issue !== null && (() => {
        const keys = pushIssueTextKeys(issue);
        if (!keys) return null;
        const hard = isHardBlocker(issue);
        return (
          <div
            role="status"
            className={`mx-3 mb-3 rounded-xl border px-3 py-2.5 text-start ${
              hard ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'
            }`}
          >
            <p className={`text-xs font-bold flex items-start gap-1.5 ${hard ? 'text-red-700' : 'text-amber-800'}`}>
              <span aria-hidden="true">{PUSH_ISSUE_ICON[issue]}</span>
              <span>{t(keys.title)}</span>
            </p>
            <p className={`text-[11px] leading-relaxed mt-1 ${hard ? 'text-red-600' : 'text-amber-700'}`}>
              {t(keys.hint)}
            </p>
          </div>
        );
      })()}

      {/* Push controls footer */}
      <div className="p-3 border-t border-gray-100 bg-gray-50/60">
        {isSubscribed ? (
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-600 min-w-0">
              <span className="relative flex h-2 w-2 flex-shrink-0">
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              <span className="truncate">{t('notifications.on')}</span>
            </span>
            <button
              onClick={unsubscribeFromPush}
              disabled={loading}
              className="text-xs font-semibold text-red-600 hover:bg-red-50 rounded-lg px-2.5 py-1.5 transition-colors disabled:opacity-50 flex-shrink-0"
            >
              {loading ? spinner : t('notifications.turnOff')}
            </button>
          </div>
        ) : (
          <button
            onClick={subscribeToPush}
            disabled={loading}
            className="w-full btn-primary !py-2 text-xs"
          >
            {loading ? (
              <>
                {spinner}
                {t('notifications.enabling')}
              </>
            ) : (
              <>🔔 {t('notifications.enable')}</>
            )}
          </button>
        )}
      </div>
    </div>
  );

  // ============================================================
  // SUBSCRIBED: compact pill + expandable notification center
  // ============================================================
  if (isSubscribed) {
    return (
      <div className="fixed top-[calc(env(safe-area-inset-top)+5rem)] md:top-24 end-5 z-40 flex flex-col items-end gap-2.5">
        {expanded && centerPanel}

        <button
          onClick={() => setExpanded(!expanded)}
          title={t('notifications.on')}
          aria-expanded={expanded}
          aria-controls="push-notifications-panel"
          className="relative inline-flex items-center gap-2.5 rounded-full floating-surface pl-3 pr-4 py-2.5 text-sm font-semibold text-gray-700 hover:border-gold-300 hover:text-gold-700 transition-all duration-200 animate-pop"
        >
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
          </span>
          🔔 {t('notifications.on')}
          {badge}
        </button>
      </div>
    );
  }

  // ============================================================
  // NOT SUBSCRIBED: floating notification center with enable card
  // ============================================================
  return (
    <div className="fixed top-[calc(env(safe-area-inset-top)+5rem)] md:top-24 end-5 z-40 w-[340px] max-w-[calc(100vw-2.5rem)] flex flex-col items-end">
      {centerPanel}
    </div>
  );
}
