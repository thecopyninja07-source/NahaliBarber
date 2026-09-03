// frontend/src/app/owner/layout.tsx
// Owner Layout — Premium sidebar shell

'use client';

import PortalShell from '@/components/PortalShell';
import {
  IconDashboard,
  IconCalendar,
  IconUsers,
  IconScissors,
  IconSettings,
  IconAlert,
} from '@/components/icons';

const navItems = [
  { href: '/owner/dashboard', label: 'Dashboard', labelKey: 'nav.dashboard', icon: <IconDashboard /> },
  { href: '/owner/appointments', label: 'Appointments', labelKey: 'nav.appointments', icon: <IconCalendar /> },
  { href: '/owner/clients', label: 'Clients', labelKey: 'nav.clients', icon: <IconUsers /> },
  { href: '/owner/barbers', label: 'Barbers', labelKey: 'nav.barbers', icon: <IconScissors /> },
  { href: '/owner/errors', label: 'Errors', labelKey: 'nav.errors', icon: <IconAlert /> },
  { href: '/owner/settings', label: 'Settings', labelKey: 'nav.settings', icon: <IconSettings /> },
];

export default function OwnerLayout({ children }: { children: React.ReactNode }) {
  return (
    <PortalShell
      role="owner"
      roleLabel="Owner"
      navItems={navItems}
      accent={{
        badge: 'bg-gold-100 text-gold-800',
        active: 'bg-gradient-to-r from-gold-100 to-gold-50 text-gold-800 shadow-sm',
        avatar: 'bg-gradient-to-br from-gold-400 to-gold-600 text-white',
        gradient: 'bg-gradient-to-br from-gold-500 to-gold-700',
        mobileActiveText: 'text-gold-700',
        mobileActiveBg: 'bg-amber-50',
        mobileIndicator: 'from-gold-500 to-gold-600',
      }}
    >
      {children}
    </PortalShell>
  );
}
