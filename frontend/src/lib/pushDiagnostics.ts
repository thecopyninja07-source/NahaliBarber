// frontend/src/lib/pushDiagnostics.ts
// "Why can't I turn notifications on?" — answered in one place.
//
// The push enable flow can fail for a dozen unrelated reasons, and the browser
// reports them as opaque strings ("AbortError", "Registration failed - push
// service not available"). This module turns both the environment and any thrown
// error into a small set of codes the UI can explain, with an actionable hint.
//
// Two entry points:
//   · diagnosePushEnvironment() — synchronous, no prompt, no network. Tells you
//     whether THIS device/browser/tab is even capable, and if not, why.
//   · classifyPushError(err, stage) — maps a failure during the enable flow.
//
// UI text lives in the i18n dictionaries under `pushIssue.<code>.title|hint`.

import { isStandalonePWA } from './pwa';

export type PushIssueCode =
  | 'ok'
  | 'unsupported'
  | 'insecure'
  | 'webview'
  | 'ios-install'
  | 'ios-version'
  | 'permission-blocked'
  | 'permission-default'
  | 'no-service-worker'
  | 'no-push-service'
  | 'server-config'
  | 'network'
  | 'unknown';

/** Where the enable flow was when it failed (used to pick the right code). */
export type PushFailStage = 'key' | 'service-worker' | 'subscribe' | 'save' | 'network';

export const PUSH_ISSUE_ICON: Record<PushIssueCode, string> = {
  ok: '🔔',
  unsupported: '🚫',
  insecure: '🔒',
  webview: '🧭',
  'ios-install': '🍎',
  'ios-version': '⬆️',
  'permission-blocked': '🔕',
  'permission-default': '🔔',
  'no-service-worker': '⚙️',
  'no-push-service': '🚫',
  'server-config': '🛠️',
  network: '📡',
  unknown: '⚠️',
};

/** Codes that no amount of retrying will fix on this device right now. */
const HARD_BLOCKERS: PushIssueCode[] = [
  'unsupported',
  'insecure',
  'webview',
  'ios-install',
  'ios-version',
  'permission-blocked',
  'no-push-service',
  'server-config',
];

export function isHardBlocker(code: PushIssueCode): boolean {
  return HARD_BLOCKERS.includes(code);
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

// The oldest iOS/iPadOS that can receive Web Push at all (March 2023).
const IOS_PUSH_MIN = { major: 16, minor: 4 };

/**
 * iOS/iPadOS version from a user-agent string, or null when it cannot be told.
 *
 * Two shapes matter:
 *  · iPhone/iPad: "... CPU iPhone OS 16_4 like Mac OS X ..." → 16.4
 *  · iPadOS in desktop-class mode: reports as a *Mac* ("Intel Mac OS X 10_15_7") —
 *    there is no iOS version to read, so we return null and treat that device as
 *    capable rather than blocking it on a guess.
 */
export function parseIosVersion(ua: string): { major: number; minor: number } | null {
  const m = /\bOS (\d+)[._](\d+)/.exec(ua || '');
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

function isPushCapableIos(version: { major: number; minor: number }): boolean {
  if (version.major !== IOS_PUSH_MIN.major) return version.major > IOS_PUSH_MIN.major;
  return version.minor >= IOS_PUSH_MIN.minor;
}

// Links opened from another app (Facebook, Instagram, TikTok, Gmail…) render in
// that app's embedded browser, where the Push API is unavailable. On phones this
// is the single most common reason "Enable notifications" does nothing.
const IN_APP_BROWSER_RE = /(FBAN|FBAV|FB_IAB|FB4A|Instagram|Messenger|Line\/|TikTok|SnapChat|Pinterest|MicroMessenger|GSA\/|; wv\))/i;

export function isInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return IN_APP_BROWSER_RE.test(navigator.userAgent || '');
}

function isSecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.isSecureContext === 'boolean') return window.isSecureContext;
  // Fallback for older browsers: https, or a loopback address.
  return (
    window.location.protocol === 'https:' ||
    /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname)
  );
}

export function pushApiAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window
  );
}

/**
 * Whether this environment can receive push at all — synchronous, no prompt.
 * Returns 'ok' when nothing obviously blocks it (the user may still need to
 * accept the permission prompt).
 */
export function diagnosePushEnvironment(): PushIssueCode {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'ok';

  // Order matters: an in-app browser is the most specific, most actionable case
  // and would otherwise be misreported as "unsupported".
  if (isInAppBrowser()) return 'webview';
  if (!isSecureContext()) return 'insecure';

  // iOS checked BEFORE the capability probe on purpose: iOS only gives Web Push
  // to web apps launched from the Home Screen, and in a plain Safari tab the
  // Push API (or the registration's pushManager) may be missing outright.
  // Reporting "unsupported" there would be a dead end, so the iOS guidance wins.
  if (isIosDevice()) {
    const version = parseIosVersion(navigator.userAgent || '');
    // Only gate on a version we actually read: telling a modern iPad (which
    // reports itself as a Mac) to "update iOS" would be worse than saying nothing.
    if (version && !isPushCapableIos(version)) return 'ios-version';
    if (!isStandalonePWA()) return 'ios-install';
  }

  if (!pushApiAvailable()) return 'unsupported';
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
    return 'permission-blocked';
  }
  return 'ok';
}

/** Map anything thrown while enabling to a code the user can act on. */
export function classifyPushError(error: unknown, stage: PushFailStage): PushIssueCode {
  const name = (error as { name?: string })?.name || '';
  const message = (error as { message?: string })?.message || '';
  const detail = `${name} ${message}`.toLowerCase();

  switch (stage) {
    case 'key':
    case 'network':
      return 'network';
    case 'service-worker':
      return 'no-service-worker';
    case 'save':
      return 'unknown';
    case 'subscribe':
      // Chromium without a reachable push provider (Brave, some Chromium builds,
      // push disabled by policy) rejects with "push service not available".
      if (detail.includes('push service') || detail.includes('not available')) return 'no-push-service';
      if (detail.includes('denied') || detail.includes('permission')) return 'permission-blocked';
      if (detail.includes('registration') || detail.includes('no service worker')) return 'no-service-worker';
      return 'unknown';
    default:
      return 'unknown';
  }
}

/** i18n keys for a code, or null when there is nothing to explain. */
export function pushIssueTextKeys(code: PushIssueCode): { title: string; hint: string } | null {
  if (!code || code === 'ok') return null;
  return { title: `pushIssue.${code}.title`, hint: `pushIssue.${code}.hint` };
}
