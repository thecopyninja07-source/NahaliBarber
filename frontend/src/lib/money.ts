// frontend/src/lib/money.ts
//
// The single source of truth for money in the app.
//
// WHY THIS EXISTS
// The shop is in Tunisia, so every amount the app shows is in Tunisian dinar
// (TND), which divides into 1000 millimes. Before this module the symbol was
// hardcoded as "€" in ~25 places across the three consoles, the booking modal
// and the landing page — so changing currency meant finding every one of them,
// and any new screen adding another "€" made the app inconsistent again.
//
// Everything that renders a price now calls formatMoney(), including the price a
// barber types when creating a service (that form is labelled from CURRENCY too),
// so a brand-new service automatically shows in dinar with no per-screen work.
//
// Presentation follows Tunisian convention: the symbol is a SUFFIX, a comma is
// the decimal separator, and trailing zeros are dropped, so 45 renders as
// "45 DT" and 22.5 as "22,500 DT". Arabic uses "د.ت".
//
// Zero imports on purpose: this is safe to use from a server component, a client
// component or a plain script.

export const CURRENCY = {
  /** ISO 4217 code — what a payment provider or an invoice would want. */
  code: 'TND',
  /** Latin symbol, the common way Tunisian shops show a price. */
  symbol: 'DT',
  /** Arabic symbol, used when the UI language is Arabic. */
  symbolAr: 'د.ت',
  /** The dinar divides into 1000 millimes. */
  decimals: 3,
} as const;

/** The symbol for a UI language ('en' | 'fr' | 'ar'). */
export function currencySymbol(locale?: string): string {
  return locale === 'ar' ? CURRENCY.symbolAr : CURRENCY.symbol;
}

/**
 * Render an amount in dinar: 45 → "45 DT", 22.5 → "22,500 DT", 0 → "0 DT".
 * A non-numeric or missing value renders as zero rather than "NaN DT".
 */
export function formatMoney(value: number | string | null | undefined, locale?: string): string {
  const n = Number(value);
  const amount = Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
  const text = amount
    .toFixed(CURRENCY.decimals)
    .replace(/\.?0+$/, '')   // drop trailing zeros: 45.000 → 45, 22.500 → 22.5
    .replace('.', ',');      // Tunisian decimal separator
  return `${text} ${currencySymbol(locale)}`;
}

/** The bare number, for chart axes and inputs that already carry a label. */
export function formatAmount(value: number | string | null | undefined): string {
  const n = Number(value);
  const amount = Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
  return amount.toFixed(CURRENCY.decimals).replace(/\.?0+$/, '').replace('.', ',');
}
