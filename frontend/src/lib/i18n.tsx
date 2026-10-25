// frontend/src/lib/i18n.tsx
// Lightweight i18n: LanguageProvider + useI18n() hook + EN/FR/AR dictionaries.
// Arabic switches the document to RTL. Locale persists in localStorage.

'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { english, isLocale, loadLocale, LOCALES, type Dict, type Locale } from './i18n/translations';

const STORAGE_KEY = 'yourshop-lang';
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

/**
 * `t`, with one extra question attached: does THIS locale define the key
 * itself?
 *
 * It matters because t() falls back to English, which makes "absent here"
 * indistinguishable from "the English word" — and a counted noun needs the
 * difference. Arabic says "7 أيام" but "30 يوم", so a duration has to know
 * whether the form its count asks for really exists in the reader's language
 * before printing it. See countForm()/counted() in lib/duration.ts.
 */
type Translate = ((key: string, vars?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

type I18nContextType = {
  locale: Locale;
  setLocale: (l: Locale) => void;
  /** The same function as `t`, so helpers that receive nothing but `t` (the
   *  duration formatters) can still ask about a form. */
  t: Translate;
  has: (key: string) => boolean;
  dir: 'ltr' | 'rtl';
  /** BCP-47 tag for Intl date/number formatting, kept in step with the UI locale.
   * Centralised so no page re-derives it (or forgets to) and ships an en-US date
   * inside an Arabic or French interface. */
  dateLocale: string;
};

const I18nContext = createContext<I18nContextType | null>(null);

/**
 * Build a `t` for ONE dictionary — the provider's own lookup, with the English
 * fallback, the brand placeholders, `{var}` substitution and `has` attached.
 *
 * It takes the dictionary rather than the locale because the non-English ones
 * arrive on demand (see translations/index.ts), so "the dictionary for fr" is
 * not something this module can reach at any moment it likes.
 *
 * Exported because one consumer needs languages that are not the reader's: the
 * count review page (app/dev/locales) renders the same counted string in all
 * three dictionaries at once, and it must do that through the SAME lookup the
 * app ships — a second, hand-rolled t() there would show the reviewer strings
 * no reader ever sees.
 */
export function createTranslate(dict: Dict): Translate {
  const translate = ((key: string, vars?: Record<string, string | number>) => {
    let str = dict[key] ?? english[key] ?? key;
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
  }) as Translate;
  // Answers for this one locale only — the English fallback is deliberately not
  // consulted, because that fallback is exactly what `has` exists to tell apart
  // from "this language defines it".
  translate.has = (key: string) => Object.prototype.hasOwnProperty.call(dict, key);
  return translate;
}

// Read the saved locale before hydration so the document direction is correct
// on first paint (avoids an LTR flash for Arabic users).
function getInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // ignore
  }
  return 'en';
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('en');
  // Only the languages that had to be fetched. English is not in here: it is
  // the module constant the app ships with.
  const [loaded, setLoaded] = useState<Partial<Record<Locale, Dict>>>({});
  const [ready, setReady] = useState(false);

  // A stable reference per language, so `t` is memoised on the dictionary and
  // not rebuilt on every render.
  const dict = loaded[locale] ?? english;

  // Layout effects run BEFORE the browser's first paint, so the saved language
  // (from localStorage) is applied instantly — no pre-hydration <script> needed
  // and no LTR flash for Arabic users. The SSR HTML renders lang="en" (see the
  // suppressHydrationWarning on <html> in layout.tsx).
  useLayoutEffect(() => {
    const initial = getInitialLocale();
    let cancelled = false;

    const apply = (next: Locale) => {
      document.documentElement.lang = next;
      document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
      setLocaleState(next);
      setReady(true);
    };

    if (initial === 'en') {
      apply('en');
      return;
    }

    // The reader's language is not in the bundle, so the page waits for it and
    // the English the server already painted stays on screen meanwhile — no
    // blank frame, and never a half-translated one. The chunk is small and
    // cached after the first visit, so this is a same-frame hop for a returning
    // reader and one small request for a new one.
    loadLocale(initial).then((dictionary) => {
      if (cancelled) return;
      setLoaded((all) => ({ ...all, [initial]: dictionary }));
      apply(initial);
    });

    return () => {
      cancelled = true;
    };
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

  const setLocale = useCallback(
    (l: Locale) => {
      try {
        window.localStorage.setItem(STORAGE_KEY, l);
      } catch {
        // ignore
      }
      if (l === 'en' || loaded[l]) {
        setLocaleState(l);
        return;
      }
      // Switching to a language that has not been fetched yet: fetch first, so
      // the switch is one render of the new words rather than a flash of the
      // old ones.
      loadLocale(l).then((dictionary) => {
        setLoaded((all) => ({ ...all, [l]: dictionary }));
        setLocaleState(l);
      });
    },
    [loaded]
  );

  // Answers for the active locale only — the English fallback is deliberately
  // not consulted, because that fallback is exactly what `has` exists to
  // distinguish itself from.
  const has = useCallback(
    (key: string) => Object.prototype.hasOwnProperty.call(dict, key),
    [dict]
  );

  const t = useMemo<Translate>(() => createTranslate(dict), [dict]);

  const dateLocale = locale === 'fr' ? 'fr-FR' : locale === 'ar' ? 'ar' : 'en-US';

  return (
    <I18nContext.Provider
      value={{ locale, setLocale, t, has, dir: locale === 'ar' ? 'rtl' : 'ltr', dateLocale }}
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
