// frontend/src/app/client/layout.tsx
// Client Layout — Premium top-navbar shell

'use client';

import PortalShell from '@/components/PortalShell';
import {
  IconDashboard,
  IconCalendar,
  IconMessage,
  IconUser,
  IconUsers,
} from '@/components/icons';

const navItems = [
  { href: '/client/dashboard', label: 'Home', labelKey: 'nav.home', icon: <IconDashboard /> },
  { href: '/client/appointments', label: 'Appointments', labelKey: 'nav.appointments', icon: <IconCalendar /> },
  { href: '/client/waiting-list', label: 'Waiting List', labelKey: 'nav.waitingList', icon: <IconUsers /> },
  { href: '/client/messages', label: 'Messages', labelKey: 'nav.messages', icon: <IconMessage /> },
  { href: '/client/profile', label: 'Profile', labelKey: 'nav.profile', icon: <IconUser /> },
];

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <PortalShell
      role="client"
      roleLabel="Client"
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
