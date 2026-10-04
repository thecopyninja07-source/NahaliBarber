// frontend/src/lib/pwa.ts
// PWA / installed-app detection helpers.
// - Modern browsers (Chrome/Edge/Android/Firefox): matchMedia('(display-mode: standalone)')
// - iOS Safari: `navigator.standalone` is the classic, always-reliable check.
//   matchMedia alone can report false on some iOS versions even when the app
//   IS installed to the Home Screen, so we OR them together.

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;

  const displayModeStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;

  // iOS-only property (not in the TS lib types) — true when running from
  // the Home Screen icon.
  const nav = navigator as Navigator & { standalone?: boolean };
  const classicIOSStandalone = nav.standalone === true;

  return displayModeStandalone || classicIOSStandalone;
}

/**
 * Make sure a service worker is registered AND active, then hand back its
 * registration. Push subscriptions are bound to a registration, so this has to
 * succeed before `subscribe()` / `getSubscription()` can be called.
 *
 * Why not `await navigator.serviceWorker.ready` on its own: `ready` never
 * settles until SOME service worker becomes active for the scope. On a first
 * visit — and in dev, where the worker used to be intentionally unregistered —
 * that promise stays pending forever, which hung the "Enable notifications"
 * button on its spinner with no way out. So we register on demand and race
 * `ready` against a timeout, guaranteeing the caller always gets an answer.
 *
 * Returns null when push/notification APIs are unavailable or the worker could
 * not become active within `timeoutMs`.
 */
export async function ensureServiceWorker(
  timeoutMs = 10000
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;

  try {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (!existing) {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    }
  } catch (error) {
    // Registration can legitimately fail (blocked, insecure context, bad
    // scope…) — fall through to the timeout below instead of hanging.
    console.warn('Service worker registration failed:', error);
  }

  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout]);
  } catch {
    return null;
  }
}
