// src/utils/routeShape.js
// Collapse a request path to a stable route shape for de-duplication and for
// what gets stored in the owner's error feed. Pure and dependency-free, so it
// can be unit-tested without a database.
//
// `/api/v1/credibility/<uuid-a>?trace=x` and `/api/v1/credibility/<uuid-b>` are
// the same route failing. Keying on the raw URL made every request its own
// fault (one row per call, unbounded), and persisted the query string verbatim
// — which for the SSE endpoint would mean a token in the monitoring table.

// A UUID anywhere in the path is an identifier, not part of the route.
const UUID_IN_PATH = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;

// A JWT-shaped credential in the path must never reach the monitoring table
// either — the same reason the query string is stripped below. Without this,
// `/api/v1/token/eyJ…` was stored verbatim as the row's url and digest.
//
// The shape itself comes from logger.js rather than being copied: two copies of
// "what a token looks like" is exactly how the CORS check drifted from the layer
// it was meant to mirror, and a matcher that over-reaches here is how a normal
// website address got swallowed on the other surface.
const { JWT_PATTERN_SOURCE } = require('./logger');
const CREDENTIAL_IN_PATH = new RegExp(`\\/${JWT_PATTERN_SOURCE}(?=[\\/?#]|$)`, 'g');

/** `GET /api/v1/credibility/<uuid>?x=1` → `GET /api/v1/credibility/:id` */
function routeShape(method, path) {
  const pathOnly = String(path || '-').split('?')[0].split('#')[0];
  const safePath = pathOnly
    .replace(CREDENTIAL_IN_PATH, '/[REDACTED]')
    .replace(UUID_IN_PATH, '/:id');
  return `${method || '-'} ${safePath}`;
}

module.exports = { routeShape };
