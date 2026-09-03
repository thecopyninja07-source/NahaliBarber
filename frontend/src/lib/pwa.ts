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
