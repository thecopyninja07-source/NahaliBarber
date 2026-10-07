'use strict';
// src/config/cors.js — turn CORS_ORIGIN into cors() options.
//
// CORS_ORIGIN is a comma-separated allow-list of the browser origins allowed to
// call this API, e.g. "https://shop.vercel.app,http://localhost:3000". Two ways
// of writing it used to fail closed: the API answered every request normally,
// but the browser threw the response away because no Access-Control-Allow-Origin
// came back, so the site looked broken with nothing in the server logs.
//
//   • "*" — was passed through as a one-entry allow-list, and the cors package
//           compares allow-list entries literally against the request Origin,
//           so the literal "*" matched nothing.
//   • a trailing slash ("https://shop.vercel.app/") — a browser Origin never
//           carries a path, so the string compare never matched.
//
// Both now resolve to what the operator obviously meant. An unset value keeps
// its documented meaning of "any origin" (the local-development default).
//
// Open origin is safe for this API: authenticated calls carry a Bearer token in
// an Authorization header, never a cookie, so an allowed origin still cannot act
// on a visitor's behalf the way a credentialed request could.

// Rate-limit headers are not CORS-safelisted, so the browser cannot read them
// unless we expose them. The console uses them to show an accurate
// "try again in Ns" instead of a guessed window.
const EXPOSED_RATE_LIMIT_HEADERS = [
  'Retry-After',
  'RateLimit-Reset',
  'RateLimit-Remaining',
  'RateLimit-Limit',
  'RateLimit-Policy',
];

/** Split CORS_ORIGIN into normalised, non-empty origins. Keeps "*" as-is. */
function parseCorsOrigins(raw) {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, '')) // a browser Origin never ends in "/"
    .filter(Boolean);
}

/**
 * cors() options for a CORS_ORIGIN value.
 *
 * Empty or containing "*" → any origin, credentials off (the browser has no
 * cookie to send: this API authenticates with Bearer tokens).
 * Otherwise → the normalised allow-list, with credentials on.
 */
function corsOptions(raw, exposed = EXPOSED_RATE_LIMIT_HEADERS) {
  const origins = parseCorsOrigins(raw);
  if (origins.length === 0 || origins.includes('*')) {
    return { origin: '*', credentials: false, exposedHeaders: exposed };
  }
  return { origin: origins, credentials: true, exposedHeaders: exposed };
}

module.exports = { corsOptions, parseCorsOrigins, EXPOSED_RATE_LIMIT_HEADERS };
