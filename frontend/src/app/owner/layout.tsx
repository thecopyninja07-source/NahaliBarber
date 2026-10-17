// frontend/src/app/owner/layout.tsx
// Owner Layout — Premium sidebar shell

'use client';

import PortalShell from '@/components/PortalShell';
import PortalAccessGate from '@/components/PortalAccessGate';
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
    <PortalAccessGate role="owner">
      <PortalShell
        role="owner"
        roleLabel="Owner"
        navItems={navItems}
        // The console runs on a cool blue accent — `.cool-portal` is the shared
        // page frame and `.cool-theme` the cool identity, while `.owner-portal`
        // re-points the console's own ramp on top of it (see globals.css).
        accent={{
          badge: 'bg-blue-100 text-blue-800',
          active: 'bg-gradient-to-r from-blue-100 to-blue-50 text-blue-800 shadow-sm',
          avatar: 'bg-gradient-to-br from-blue-400 to-blue-600 text-white',
          gradient: 'bg-gradient-to-br from-blue-500 to-blue-700 text-white',
          mobileActiveText: 'text-blue-700',
          mobileActiveBg: 'bg-blue-50',
          mobileIndicator: 'from-blue-500 to-blue-600',
        }}
        className="cool-portal cool-theme owner-portal"
      >
        {children}
      </PortalShell>
    </PortalAccessGate>
  );
}
