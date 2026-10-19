// frontend/src/components/PortalAccessGate.tsx
// PortalAccessGate — one frontend role check for all three portals.
//
// The API stays the real enforcement point (its role-scoped endpoints answer
// 401/403), but on its own it let a signed-in account load another role's
// shell — empty, yet visibly the wrong UI. Each portal layout wraps its content
// in this gate instead of repeating the check inline:
//
//   <PortalAccessGate role="owner"> …PortalShell… </PortalAccessGate>
//
// `checking` makes the first render identical on server and client
// (localStorage is unreadable during SSR), so hydration stays clean; the
// redirect happens right after mount. A signed-out visitor goes to /login; a
// signed-in visitor of the wrong role goes to their own portal's home.

'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';

export type PortalRole = 'client' | 'barber' | 'owner';

const HOME: Record<PortalRole, string> = {
  client: '/client/dashboard',
  barber: '/barber/dashboard',
  owner: '/owner/dashboard',
};

export default function PortalAccessGate({
  role: requiredRole,
  children,
}: {
  role: PortalRole;
  children: React.ReactNode;
}) {
  const router = useRouter();
  // This gate is the first thing every portal paints, so its two lines are the
  // first words a French or Arabic user reads — they used to be a hardcoded
  // English "Checking access…" and an English role name ("Barber access only").
  // The role label comes from auth.*, which is the same word the shell's own
  // badge shows.
  const { t } = useI18n();

  const [access, setAccess] = useState<'checking' | 'allowed' | 'denied'>('checking');

  useEffect(() => {
    let userRole: string | null = null;
    try {
      userRole = JSON.parse(localStorage.getItem('user') || 'null')?.role || null;
    } catch {}
    if (!localStorage.getItem('token') || !userRole) {
      router.replace('/login');
      setAccess('denied');
      return;
    }
    if (userRole !== requiredRole) {
      // Send the visitor to the portal that matches the role they do have.
      // Unknown roles have no home, so they restart at the login screen.
      router.replace((HOME as Record<string, string>)[userRole] || '/login');
      setAccess('denied');
      return;
    }
    setAccess('allowed');
  }, [router, requiredRole]);

  if (access !== 'allowed') {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3 bg-gray-50">
        {access === 'checking' ? (
          <div className="w-8 h-8 rounded-full border-2 border-blue-200 border-t-blue-600 animate-spin" />
        ) : (
          <span className="text-3xl" aria-hidden>🔒</span>
        )}
        <p className="text-sm font-medium text-gray-600">
          {access === 'checking'
            ? t('common.checkingAccess')
            : t('common.roleOnlyAccess', { role: t(`auth.${requiredRole}`) })}
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
