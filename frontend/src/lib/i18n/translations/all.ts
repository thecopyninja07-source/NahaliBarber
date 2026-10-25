// frontend/src/lib/i18n/translations/all.ts
//
// Every dictionary, eagerly. Exactly one page needs this: /dev/locales, the
// reviewer's tool that prints English, French and Arabic side by side.
//
// It is deliberately separate from `index.ts`, which the whole app imports.
// Importing this module from anywhere a reader can reach would put French and
// Arabic back into that route's bundle, which is the thing the split exists to
// avoid.

import en from './en';
import fr from './fr';
import ar from './ar';
import type { Dict, Locale } from './index';

export const allTranslations: Record<Locale, Dict> = { en, fr, ar };
