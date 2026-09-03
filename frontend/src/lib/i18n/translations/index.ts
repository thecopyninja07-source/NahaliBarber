import en from './en';
import fr from './fr';
import ar from './ar';

export type Locale = 'en' | 'fr' | 'ar';

export const LOCALES: { code: Locale; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'ar', label: 'العربية' },
];

export const translations: Record<Locale, Record<string, string>> = {
  en,
  fr,
  ar,
};
