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
          badge: 'bg-gold-100 text-gold-800',
          active: 'bg-gradient-to-r from-gold-100 to-gold-50 text-gold-800 shadow-sm',
          avatar: 'bg-gradient-to-br from-gold-400 to-gold-600 text-[#fff5e1]',
          gradient: 'bg-gradient-to-br from-gold-500 to-gold-700 text-[#fff5e1]',
          mobileActiveText: 'text-gold-700',
          mobileActiveBg: 'bg-gold-50',
          mobileIndicator: 'from-gold-500 to-gold-600',
        }}
        className="barber-portal"
      >
        {children}
      </PortalShell>
    </PortalAccessGate>
  );
}
