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
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { isStandalonePWA } from '@/lib/pwa';
import { useRealtime } from '@/lib/useRealtime';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
const API_BASE = `${API_URL}/api`;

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
  const [isSupported, setIsSupported] = useState(false);
  const [isSubscribed, setIsSubscribed] = useState(false);

  // iOS Safari exposes the Push APIs since 16.4, but subscribing only works
  // when the app is INSTALLED to the Home Screen (standalone). If the user is
  // in a plain Safari tab, subscribe() rejects — so we detect that and give
  // them the exact install steps instead of a confusing generic error.
  const isIos =
    typeof navigator !== 'undefined' &&
    (/iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  const isIosStandalone = isIos && isStandalonePWA();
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
    } catch (err) {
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
    } catch (err) {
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
    checkSupport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const dismissPrompt = () => {
    setHidden(true);
    setExpanded(false);
    try {
      localStorage.setItem('pushPromptDismissed', 'true');
    } catch {
      // ignore storage errors
    }
  };

  // Re-open the notification UI from the quiet bell: subscribed users get the
  // manage card, others get the enable card. Nothing can ever get stuck off.
  const showFromBell = () => {
    setHidden(false);
    if (isSubscribed) setExpanded(true);
    refreshUnread();
    fetchNotifs();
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
    const supported = 'serviceWorker' in navigator && 'PushManager' in window;
    setIsSupported(supported);

    if (supported) {
      try {
        const registration = await navigator.serviceWorker.ready;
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
  };

  const subscribeToPush = async () => {
    if (!isSupported) {
      flash(t('notifications.notSupported'), 'info');
      return;
    }

    setLoading(true);
    setMessage(null);

    // iOS in a plain tab: installing to the Home Screen is a hard requirement
    // for web push — guide the user before attempting (avoids the confusing
    // 'push service not available' failure on iPhone).
    if (isIos && !isIosStandalone) {
      flash(t('notifications.iosRequired'), 'info');
      setLoading(false);
      return;
    }

    try {
      const permission = await Notification.requestPermission();

      if (permission !== 'granted') {
        flash(t('notifications.pleaseAllow'), 'info');
        setLoading(false);
        return;
      }

      const keyResponse = await fetch(`${API_BASE}/push/public-key`);
      const keyData = await keyResponse.json();

      if (!keyData.success) {
        throw new Error('Failed to get public key');
      }

      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyData.data.publicKey,
      });

      const token = localStorage.getItem('token');
      const subResponse = await fetch(`${API_BASE}/push/subscribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ subscription }),
      });

      const subData = await subResponse.json();

      if (subData.success) {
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
      } else {
        throw new Error(subData.error || 'Failed to save subscription');
      }
    } catch (error) {
      console.error('Error subscribing:', error);
      flash(t('notifications.failedEnable'), 'error');
    } finally {
      setLoading(false);
    }
  };

  const unsubscribeFromPush = async () => {
    setLoading(true);
    setMessage(null);

    try {
      const registration = await navigator.serviceWorker.ready;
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

  // Minimized state: a quiet bell keeps notifications manageable without any
  // status card or pill lingering on the page.
  if (hidden) {
    return (
      <button
        onClick={showFromBell}
        title={t('notifications.title')}
        aria-label={t('notifications.title')}
        className="fixed top-[calc(env(safe-area-inset-top)+5rem)] md:top-24 end-5 z-40 w-10 h-10 rounded-full bg-white border border-gray-200/70 shadow-[var(--shadow-card-lg)] flex items-center justify-center text-gray-500 hover:text-gold-700 hover:border-gold-300 transition-all duration-200 animate-pop"
      >
        🔔
        {badge}
      </button>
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
      className="w-[340px] max-w-[calc(100vw-2.5rem)] rounded-2xl bg-white shadow-[var(--shadow-card-lg)] border border-gray-200/70 overflow-hidden text-start animate-fade-up"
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
          className="relative inline-flex items-center gap-2.5 rounded-full bg-white border border-gray-200/70 shadow-[var(--shadow-card-lg)] pl-3 pr-4 py-2.5 text-sm font-semibold text-gray-700 hover:border-gold-300 hover:text-gold-700 transition-all duration-200 animate-pop"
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
