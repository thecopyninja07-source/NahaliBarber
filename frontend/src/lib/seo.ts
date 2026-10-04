// frontend/src/lib/seo.ts
// SEO metadata + structured data — all shop identity comes from brand.ts.

import { BRAND } from "@/lib/brand";

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ||
  "https://your-app-name.vercel.app";

// Re-export BRAND as SHOP for backwards compat with layout.tsx etc.
export { BRAND as SHOP };

// Structured-data-only fields not in BRAND (GPS, price range)
const SEO_EXTRA = {
  latitude: 36.925,
  longitude: 10.0,
  // Tunisian dinar — the shop's prices are in DT, not euros.
  priceRange: "DT",
};

/**
 * JSON-LD structured data (Schema.org BarberShop) — helps Google show the
 * shop as a rich local-business result (name, address, phone, hours).
 */
export function localBusinessJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "BarberShop",
    name: BRAND.name,
    alternateName: BRAND.tagline,
    url: SITE_URL,
    image: `${SITE_URL}/app-icon.png`,
    logo: `${SITE_URL}/app-icon.png`,
    telephone: BRAND.phone,
    email: BRAND.email,
    priceRange: SEO_EXTRA.priceRange,
    address: {
      "@type": "PostalAddress",
      streetAddress: BRAND.streetAddress,
      addressLocality: BRAND.city,
      addressRegion: BRAND.region,
      postalCode: BRAND.postalCode,
      addressCountry: BRAND.country,
    },
    geo: {
      "@type": "GeoCoordinates",
      latitude: SEO_EXTRA.latitude,
      longitude: SEO_EXTRA.longitude,
    },
    openingHoursSpecification: [
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
        ],
        opens: "09:00",
        closes: "20:00",
      },
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: "Sunday",
        opens: "10:00",
        closes: "18:00",
      },
    ],
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "Barber services",
      itemListElement: BRAND.services.map((s, i) => ({
        "@type": "Offer",
        position: i + 1,
        itemOffered: { "@type": "Service", name: s },
      })),
    },
    makesOffer: BRAND.services.map((s) => ({
      "@type": "Offer",
      itemOffered: { "@type": "Service", name: s },
    })),
    sameAs: [BRAND.social.facebook, BRAND.social.instagram].filter(Boolean),
  };
}
