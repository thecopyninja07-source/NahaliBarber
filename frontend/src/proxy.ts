// src/proxy.ts — Next 16's replacement for middleware.ts.
//
// Server-side portal guard. PortalAccessGate already keeps a signed-in account
// out of another role's UI, but it only runs after hydration — until then the
// wrong shell is served to anyone who types the URL. This runs before render,
// so a direct visit is answered with a redirect instead of a page.
//
// It reads the session cookie mirrored by lib/sessionCookie.ts (the server
// cannot see localStorage). The JWT signature is deliberately NOT verified
// here: this is a routing guard, not the security boundary. Every API call
// still verifies the token, and the client gate still runs after hydration —
// a forged cookie buys a shell whose data requests all answer 401.
//
// Rules mirror PortalAccessGate exactly:
//   · no session / unreadable token → /login (cookie cleared)
//   · expired token                → /login?expired=1 (cookie cleared)
//   · wrong role                   → that role's own portal home
//   · correct role                 → the page renders
//
// The landing page is deliberately NOT guarded. A signed-in visitor at / sees
// the landing like anyone else: redirecting them to a portal turned a stale
// cookie into a trap — / sent them to a dashboard, the dashboard's 401 sent
// them to /login, and the logo sent them back to /. Visitors who want their
// dashboard reach it from the header.

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { SESSION_COOKIE } from './lib/sessionCookie';

const HOME: Record<string, string> = {
  client: '/client/dashboard',
  barber: '/barber/dashboard',
  owner: '/owner/dashboard',
};

function readSession(token: string | undefined): { role: string | null; expired: boolean } {
  if (!token) return { role: null, expired: false };
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8')
    ) as { role?: unknown; exp?: unknown };
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
      return { role: null, expired: true };
    }
    return { role: typeof payload.role === 'string' ? payload.role : null, expired: false };
  } catch {
    // Malformed cookie value — treat it as a dead session rather than a pass.
    return { role: null, expired: true };
  }
}

function bounce(request: NextRequest, target: string) {
  const response = NextResponse.redirect(new URL(target, request.url));
  response.cookies.delete(SESSION_COOKIE);
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const requiredRole = pathname.split('/')[1];
  if (!(requiredRole in HOME)) return NextResponse.next();

  const session = readSession(request.cookies.get(SESSION_COOKIE)?.value);

  if (!session.role) {
    return bounce(request, session.expired ? '/login?expired=1' : '/login');
  }
  if (session.role !== requiredRole) {
    // Unknown roles have no home, so they restart at the login screen.
    return NextResponse.redirect(new URL(HOME[session.role] || '/login', request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/client/:path*', '/barber/:path*', '/owner/:path*'],
};
