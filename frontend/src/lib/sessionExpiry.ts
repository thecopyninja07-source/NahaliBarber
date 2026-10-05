/**
 * sessionExpiry — one definition of "the API refused our session".
 *
 * An expired JWT, a revoked token (password change / deactivation) or a
 * deleted account all answer 401 with a machine-readable `code`. Nothing the
 * page can do fixes that; retrying is exactly what produced the old generic
 * error loops. So every place that can discover it — fetchWithRetry on a coded
 * 401 that carried a token, the realtime ticket mint, the portal shell's boot
 * check — lands here, and here we clear the dead credentials and send the user
 * to the login screen exactly once.
 */

import { clearSessionCookie } from './sessionCookie';

const LOGIN_PATH = '/login?expired=1';

/** Prevents a dashboard firing ten 401s at once from scheduling ten redirects. */
let redirecting = false;

export function reportAuthExpired(): void {
  if (typeof window === 'undefined') return;

  try {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
  } catch {
    // Storage can be blocked (private mode / storage disabled). The redirect
    // below still applies; the pages will re-check on their next mount.
  }

  // Outside the try on purpose: a blocked localStorage must not leave the
  // server-readable cookie alive, or the proxy would keep serving portal
  // pages to a session the client has already given up on.
  clearSessionCookie();

  if (redirecting) return;
  redirecting = true;

  // Hard navigation on purpose: every provider, cache and page state is
  // rebuilt from scratch, so no component can keep rendering the dead session.
  window.location.replace(LOGIN_PATH);
}

/** Test/ops visibility into whether a redirect has already been scheduled. */
export function isRedirectingToLogin(): boolean {
  return redirecting;
}
