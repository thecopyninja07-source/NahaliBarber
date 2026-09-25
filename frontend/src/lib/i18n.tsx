// frontend/src/lib/i18n.tsx
// Lightweight i18n: LanguageProvider + useI18n() hook + EN/FR/AR dictionaries.
// Arabic switches the document to RTL. Locale persists in localStorage.

'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { translations, LOCALES, type Locale } from './i18n/translations';

const STORAGE_KEY = 'yourshop-lang';
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

type I18nContextType = {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
  dir: 'ltr' | 'rtl';
  /** BCP-47 tag for Intl date/number formatting, kept in step with the UI locale.
   * Centralised so no page re-derives it (or forgets to) and ships an en-US date
   * inside an Arabic or French interface. */
  dateLocale: string;
};

const I18nContext = createContext<I18nContextType | null>(null);

// Read the saved locale before hydration so the document direction is correct
// on first paint (avoids an LTR flash for Arabic users).
function getInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY) as Locale | null;
    if (saved && translations[saved]) return saved;
  } catch {
    // ignore
  }
  return 'en';
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('en');
  const [ready, setReady] = useState(false);

  // Layout effects run BEFORE the browser's first paint, so the saved language
  // (from localStorage) is applied instantly — no pre-hydration <script> needed
  // and no LTR flash for Arabic users. The SSR HTML renders lang="en" (see the
  // suppressHydrationWarning on <html> in layout.tsx).
  useLayoutEffect(() => {
    const initial = getInitialLocale();
    document.documentElement.lang = initial;
    document.documentElement.dir = initial === 'ar' ? 'rtl' : 'ltr';
    setLocaleState(initial);
    setReady(true);
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
  }, [locale]);

  // Persist the language to the server so push notifications (bookings,
  // reminders, messages…) are sent in the user's language. Fires once per
  // session + on every actual language change (fire-and-forget).
  const lastSentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || lastSentRef.current === locale) return;
    lastSentRef.current = locale;
    try {
      const token = window.localStorage.getItem('token');
      if (!token) return;
      fetch(`${API_URL}/api/v1/users/locale`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ locale }),
      }).catch(() => {});
    } catch {
      // ignore storage/network errors
    }
  }, [locale, ready]);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try {
      window.localStorage.setItem(STORAGE_KEY, l);
    } catch {
      // ignore
    }
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const dict = translations[locale] || translations.en;
      let str = dict[key] ?? translations.en[key] ?? key;
      // Auto-replace BRAND placeholders in every translation
      for (const [k, v] of Object.entries(BRAND_VARS)) {
        str = str.replaceAll(`{${k}}`, String(v));
      }
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          str = str.replaceAll(`{${k}}`, String(v));
        }
      }
      return str;
    },
    [locale]
  );

  const dateLocale = locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US';

  return (
    <I18nContext.Provider
      value={{ locale, setLocale, t, dir: locale === 'ar' ? 'rtl' : 'ltr', dateLocale }}
    >
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within LanguageProvider');
  return ctx;
}

// BRAND placeholder — automatically replaced in every t() call
import { BRAND } from '@/lib/brand';
const BRAND_VARS = { BRAND: BRAND.name, BRAND_SHORT: BRAND.shortName } as const;

export { LOCALES };
export type { Locale };
