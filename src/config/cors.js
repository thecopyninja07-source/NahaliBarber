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
 * Is this setting configured to allow every origin? Unset (the documented
 * local-development default) and "*" both mean yes.
 */
function corsAllowsAnyOrigin(raw) {
  const origins = parseCorsOrigins(raw);
  return origins.length === 0 || origins.includes('*');
}

/**
 * May a browser origin call this API?
 *
 * THE one decision, shared. The error-report endpoint used to keep its own copy
 * of this test — it split the setting the same way but stopped there, knowing
 * neither "*" nor the trailing slash this file normalises. With CORS_ORIGIN="*"
 * the API therefore served every origin while that copy compared the literal
 * "*" against "https://shop.vercel.app", matched nothing, and dropped every
 * api-source report with a 200 {"success":true}. On a developer's machine the
 * setting is unset, so the copy allowed everything and the bug could not appear
 * — production silently lost the most common real-user error (a failed request)
 * while every local test passed.
 *
 * @param {string|undefined} origin  the request's Origin header
 * @param {string|undefined} raw     the CORS_ORIGIN setting
 * @returns {boolean}
 */
function isOriginAllowed(origin, raw) {
  if (corsAllowsAnyOrigin(raw)) return true;
  return parseCorsOrigins(raw).includes(String(origin ?? '').trim());
}

/**
 * cors() options for a CORS_ORIGIN value.
 *
 * Empty or containing "*" → any origin, credentials off (the browser has no
 * cookie to send: this API authenticates with Bearer tokens).
 * Otherwise → the normalised allow-list, with credentials on.
 */
function corsOptions(raw, exposed = EXPOSED_RATE_LIMIT_HEADERS) {
  if (corsAllowsAnyOrigin(raw)) {
    return { origin: '*', credentials: false, exposedHeaders: exposed };
  }
  return { origin: parseCorsOrigins(raw), credentials: true, exposedHeaders: exposed };
}

module.exports = {
  corsOptions,
  corsAllowsAnyOrigin,
  isOriginAllowed,
  parseCorsOrigins,
  EXPOSED_RATE_LIMIT_HEADERS,
};
