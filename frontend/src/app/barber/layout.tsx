// frontend/src/app/barber/layout.tsx
// Barber Layout — Premium sidebar shell

'use client';

import PortalShell from '@/components/PortalShell';
import PortalAccessGate from '@/components/PortalAccessGate';
import {
  IconDashboard,
  IconCalendar,
  IconMessage,
  IconSettings,
} from '@/components/icons';

const navItems = [
  { href: '/barber/dashboard', label: 'Dashboard', labelKey: 'nav.dashboard', icon: <IconDashboard /> },
  { href: '/barber/calendar', label: 'Calendar', labelKey: 'nav.calendar', icon: <IconCalendar /> },
  { href: '/barber/messages', label: 'Messages', labelKey: 'nav.messages', icon: <IconMessage /> },
  { href: '/barber/settings', label: 'Settings', labelKey: 'nav.settings', icon: <IconSettings /> },
];

export default function BarberLayout({ children }: { children: React.ReactNode }) {
  return (
    <PortalAccessGate role="barber">
      <PortalShell
        role="barber"
        roleLabel="Barber"
        navItems={navItems}
        accent={{
          badge: 'bg-emerald-100 text-emerald-800',
          active: 'bg-gradient-to-r from-emerald-100 to-emerald-50 text-emerald-800 shadow-sm',
          avatar: 'bg-gradient-to-br from-emerald-400 to-emerald-600 text-white',
          gradient: 'bg-gradient-to-br from-emerald-500 to-emerald-700 text-white',
          mobileActiveText: 'text-emerald-700',
          mobileActiveBg: 'bg-emerald-50',
          mobileIndicator: 'from-emerald-400 to-emerald-500',
        }}
        className="barber-portal"
      >
        {children}
      </PortalShell>
    </PortalAccessGate>
  );
}
