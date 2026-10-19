// frontend/src/app/dev/layout.tsx
//
// The review tools under /dev. One page lives here today — /dev/locales, which
// prints every counted string in the dictionaries at every rung of Arabic's
// number ladder (see lib/countInventory.ts).
//
// It is a tool for whoever is reviewing a translation, not a screen a customer
// ever reaches, so it asks search engines to leave it alone here rather than in
// each page, and it deliberately renders WITHOUT a portal shell: a reviewer
// looking for a wrong noun wants the string, not a sidebar around it.
//
// The page is still part of the production build — its content is the
// dictionaries, which every client already downloads.

import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Counted strings',
  robots: { index: false, follow: false },
};

export default function DevLayout({ children }: { children: React.ReactNode }) {
  return children;
}
