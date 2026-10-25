// frontend/src/lib/i18n/translations/index.ts
//
// English ships with the app. French and Arabic are fetched when read.
//
// Every page is wrapped in LanguageProvider, so whatever this module imports
// lands in the bundle of every route. All three dictionaries used to be
// imported eagerly, which meant an English visitor downloaded ~40 KB of
// gzipped French and Arabic they would never see, and every visitor paid to
// build three large objects before the first frame.
//
// English stays static for two reasons: it is what the server renders, and it
// is the fallback every lookup falls through to. The rest arrive through
// `loadLocale` — the provider fetches the reader's language first and switches
// to it when it lands (see i18n.tsx), so the page never shows a half-translated
// frame. A repeat visit has the chunk in the HTTP cache and settles within the
// same frame.

import en from './en';

export type Dict = Record<string, string>;
export type Locale = 'en' | 'fr' | 'ar';

export const LOCALES: { code: Locale; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'ar', label: 'العربية' },
];

/** The one dictionary that is always in memory. */
export const english: Dict = en;

const LOADERS: Record<Exclude<Locale, 'en'>, () => Promise<{ default: Dict }>> = {
  fr: () => import('./fr'),
  ar: () => import('./ar'),
};

export function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'fr' || value === 'ar';
}

/** Fetch a dictionary. English resolves at once, from the bundle. */
export function loadLocale(locale: Locale): Promise<Dict> {
  if (locale === 'en') return Promise.resolve(english);
  return LOADERS[locale]().then((module) => module.default);
}
