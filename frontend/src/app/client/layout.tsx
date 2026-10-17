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
        // The client portal wears the same warm identity as the landing: cream
        // ground, brass accents, warm-black dark mode. `.client-portal` is part
        // of the warm identity in globals.css, so the shop looks the same
        // before and after sign-in. The ink on a brass fill is the landing's
        // `--brand-ink` (#14110d), not white — white on brass is 2.9:1.
        accent={{
          badge: 'bg-gold-100 text-gold-800',
          active: 'bg-gradient-to-r from-gold-100 to-gold-50 text-gold-800 shadow-sm',
          avatar: 'bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d]',
          gradient: 'bg-gradient-to-br from-gold-500 to-gold-700 text-[#14110d]',
          mobileActiveText: 'text-gold-700',
          mobileActiveBg: 'bg-gold-50',
          mobileIndicator: 'from-gold-500 to-gold-600',
        }}
        className="cool-portal client-portal"
      >
        {children}
      </PortalShell>
    </PortalAccessGate>
  );
}
