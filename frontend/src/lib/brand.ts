// frontend/src/lib/brand.ts
// ═══════════════════════════════════════════════════════════════
// 🔧 THE ONLY FILE YOU CHANGE WHEN COPYING FOR A NEW SHOP
// ═══════════════════════════════════════════════════════════════
// All pages, translations, SEO, and manifest import from here.
// Change these values and the entire app rebrands automatically.

export const BRAND = {
  // ── Identity ──────────────────────────────────────────────
  name: "Nahali Coiff",
  shortName: "Nahali",
  tagline: "Barber Shop & Grooming",

  // ── Location (used in SEO, meta tags, structured data) ────
  city: "Jdaida",
  region: "Manouba",
  country: "TN",
  streetAddress: "Jdaida, Manouba",
  postalCode: "1135",

  // ── Contact ───────────────────────────────────────────────
  phone: "+216 12 345 678",
  email: "contact@nahalicoiff.com",

  // Who the shop owner contacts to have their ACCOUNT closed. Owner accounts
  // are provisioned by whoever deployed this copy of the app (registration is
  // restricted), and the API deliberately refuses to delete them — so closing
  // one is a request to the deployer, not a button in the console. Point this
  // at the deployer's address, not the shop's public one.
  supportEmail: "contact@nahalicoiff.com",

  // ── SEO Keywords (Google indexes these) ───────────────────
  keywords: [
    "Nahali Coiff",
    "barber shop Jdaida",
    "haircut Jdaida",
    "7ajem Jdaida",
    "coiffeur Jdaida",
    "حلاق جديدة",
    "حجام جديدة",
    "salon Jdaida",
  ],

  // ── Services (shown in Google structured data) ────────────
  services: ["Haircut", "Beard trim", "Shave", "Hair & beard combo"],

  // ── Social links (add when available) ─────────────────────
  social: {
    facebook: "",
    instagram: "",
  },
} as const;
