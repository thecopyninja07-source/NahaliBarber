// frontend/src/app/robots.ts
// Served at /robots.txt.
//
// This used to be a static public/robots.txt with the site's address typed into
// its Sitemap line — a second copy of a fact that already lives in lib/seo.ts.
// Nothing kept the two in sync, so the deployed robots.txt pointed search
// engines at a placeholder domain ("https://your-app-name.vercel.app/sitemap.xml")
// while the file's own comment asked the reader to remember to update it.
// Generating it from SITE_URL means a custom domain is changed in one place.
//
// sitemap.xml is generated the same way (app/sitemap.ts), so the two always
// agree about where the site lives.

import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        // Public pages are indexable; the API is not a page, and neither is the
        // /dev review tool (app/dev/locales) — a translation workbench has no
        // business in a search result.
        allow: "/",
        disallow: ["/api/", "/dev/"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
