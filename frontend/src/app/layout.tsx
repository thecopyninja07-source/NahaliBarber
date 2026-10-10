// frontend/src/app/layout.tsx
// Root Layout - Wraps the entire app with PWA support

import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Playfair_Display } from "next/font/google";
import { LanguageProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import ServiceWorkerRegistration from "@/components/ServiceWorkerRegistration";
import ErrorMonitor from "@/components/ErrorMonitor";
import { SITE_URL, SHOP, localBusinessJsonLd } from "@/lib/seo";
import { BRAND } from "@/lib/brand";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const playfair = Playfair_Display({
  variable: "--font-playfair",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${BRAND.name} — ${BRAND.city} | ${BRAND.tagline}`,
    template: `%s | ${SHOP.name} ${SHOP.city}`,
  },
  description:
    `${BRAND.name} (${BRAND.tagline}) in ${BRAND.city}, Tunisia — book your haircut, beard trim or shave online with real-time availability.`,
  keywords: [
    ...SHOP.keywords,
    "barber booking",
    "online haircut booking",
    "حلاقة",
    "حجام",
    "booking barber",
    "coiffeur",
  ],
  // No `alternates.canonical` here. Set on the root layout it is inherited by
  // EVERY route, so /login, /register and all the dashboards were telling
  // search engines their canonical copy was the homepage — while sitemap.xml
  // listed /login and /register as pages to index. The two contradicted each
  // other and Google believed the stronger claim, which is the canonical.
  // Without it each page is its own canonical, which is what the sitemap says.
  // (A page needs a canonical of its own to consolidate ?utm_… variants; adding
  // one means a server-component layout or generateMetadata for that route —
  // page.tsx, login/page.tsx and register/page.tsx are 'use client'.)
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: SHOP.name,
    title: `${SHOP.name} — Barber Shop in ${SHOP.city}, Tunisia`,
    description:
      `Book your haircut and shave online at ${BRAND.name} in ${BRAND.city} — ${BRAND.tagline}, haircuts with real-time availability.`,
    images: [
      {
        url: `${SITE_URL}/app-icon.png`,
        width: 512,
        height: 512,
        alt: `${SHOP.name} — barber shop in ${SHOP.city}`,
      },
    ],
    locale: "en_US",
    alternateLocale: ["fr_FR", "ar_TN"],
  },
  twitter: {
    card: "summary",
    title: `${SHOP.name} — Barber Shop in ${SHOP.city}`,
    description: `Book haircuts and shaves online in ${BRAND.city}, Tunisia — ${BRAND.name}.`,
    images: [`${SITE_URL}/app-icon.png`],
  },
  // No explicit `manifest` — Next.js serves app/manifest.ts at
  // /manifest.webmanifest and links it automatically.
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: BRAND.name,
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: "#1a1a1a",
  // Let the page extend under the notch / status bar so safe-area insets
  // (env(safe-area-inset-*)) actually apply when installed as a PWA.
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning: lang/dir are applied client-side by
    // LanguageProvider's pre-paint layout effect (from localStorage), so the
    // SSR value ("en") intentionally differs for fr/ar users — this silences
    // that known mismatch. (No inline <script> here: React 19 warns about
    // script tags rendered in components, so the provider handles it instead.)
    <html
      lang="en"
      suppressHydrationWarning
      data-scroll-behavior="smooth"
      className={`${geistSans.variable} ${geistMono.variable} ${playfair.variable} h-full antialiased`}
    >
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta name="mobile-web-app-capable" content="yes" />
        {/* Structured data (Schema.org) for local search results */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(localBusinessJsonLd()) }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        <ThemeProvider>
          <LanguageProvider>{children}</LanguageProvider>
        </ThemeProvider>
        {/* Register on every page (incl. the landing page) so the app is
            installable as a PWA from anywhere. Idempotent — duplicate
            registrations are a no-op. */}
        <ServiceWorkerRegistration />
        {/* Auto-report unhandled JS errors + unhandledrejection to the backend */}
        <ErrorMonitor />
      </body>
    </html>
  );
}