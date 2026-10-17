// frontend/src/app/client/layout.tsx
// Client Layout — Premium top-navbar shell

'use client';

import PortalShell from '@/components/PortalShell';
import PortalAccessGate from '@/components/PortalAccessGate';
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
    <PortalAccessGate role="client">
      <PortalShell
        role="client"
        roleLabel="Client"
        navItems={navItems}
        // The whole app now runs the cool blue accent — the warm brand gold was
        // retired app-wide by design decision. `.cool-portal` is the shared
        // page frame; `.cool-theme` is the accent identity that paints it (see
        // the identity section of globals.css).
        accent={{
          badge: 'bg-blue-100 text-blue-800',
          active: 'bg-gradient-to-r from-blue-100 to-blue-50 text-blue-800 shadow-sm',
          avatar: 'bg-gradient-to-br from-blue-400 to-blue-600 text-white',
          gradient: 'bg-gradient-to-br from-blue-500 to-blue-700',
          mobileActiveText: 'text-blue-700',
          mobileActiveBg: 'bg-blue-50',
          mobileIndicator: 'from-blue-500 to-blue-600',
        }}
        className="cool-portal cool-theme"
      >
        {children}
      </PortalShell>
    </PortalAccessGate>
  );
}
