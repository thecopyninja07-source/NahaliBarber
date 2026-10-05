// sessionCookie — a cookie mirror of the localStorage session.
//
// The server (src/proxy.ts) must know the visitor's role before a portal page
// renders, and it cannot read localStorage. So every path that stores or
// clears the session also stores or clears this cookie.
//
// It is a routing hint, not a second security boundary: the API still verifies
// the JWT on every request, and PortalAccessGate still checks the localStorage
// session after hydration. The cookie is JS-readable by necessity (only the
// client can set it), but the JWT already lives in localStorage, so it exposes
// nothing new — and API calls authenticate with the Authorization header,
// never with this cookie.

export const SESSION_COOKIE = 'nahali_session';

// Matches the JWT's own 7-day lifetime (generateToken in src/routes/auth.js).
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function secureFlag(): string {
  return typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
}

/**
 * Mirror the session into a cookie. `remember` false makes it a session
 * cookie, so closing the browser ends it — same as the localStorage
 * `rememberMe: '0'` rule on the landing page.
 */
export function setSessionCookie(token: string, remember: boolean): void {
  if (typeof document === 'undefined') return;
  const maxAge = remember ? `; Max-Age=${MAX_AGE_SECONDS}` : '';
  document.cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax${maxAge}${secureFlag()}`;
}

/** Remove the mirror on logout or when the API refuses the session. */
export function clearSessionCookie(): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${SESSION_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secureFlag()}`;
}
