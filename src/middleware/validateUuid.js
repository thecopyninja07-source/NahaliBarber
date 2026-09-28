// src/middleware/validateUuid.js
// Path parameters are UUIDs, and a malformed one used to be handed straight to
// Postgres: the query failed with `invalid input syntax for type uuid: "..."`,
// the route's catch-all turned that into a 500, and the driver's own message
// was sent back to the client. A caller who typed the URL by hand, or a
// front-end that put a token where an id belongs, got an opaque server error
// instead of "that is not an id".
//
// Two entry points, because Express invokes them differently:
//
//   · router.param(name, uuidParam(label))  — covers every route that declares
//     that parameter, including routes added later. Express calls a param
//     callback as (req, res, next, value), so that form has to take four
//     arguments.
//   · requireUuid(name, label)             — for routes registered directly on
//     the app, which are called as (req, res, next) and read the value from
//     req.params.
//
// They cannot be the same function: `Layer.handle_request` treats any handler
// with length > 3 as an error handler and skips it, so a four-argument guard
// placed in a route's middleware chain is never called at all.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for the canonical 8-4-4-4-12 hex form. */
const isValidUuid = (value) => typeof value === 'string' && UUID_RE.test(value);

/** Answers 400 when the value is not a UUID. Returns true if it answered. */
function rejectBadUuid(res, value, label) {
  if (isValidUuid(value)) return false;
  res.status(400).json({ success: false, error: `Invalid ${label} format` });
  return true;
}

/**
 * Express `router.param` callback: 400 unless the matched value is a UUID.
 * @param {string} label - what the parameter names, e.g. 'appointment ID'
 */
function uuidParam(label = 'ID') {
  return (req, res, next, value) => {
    if (rejectBadUuid(res, value, label)) return;
    next();
  };
}

/**
 * Route middleware: 400 unless req.params[name] is a UUID.
 * @param {string} name - the parameter name, e.g. 'clientId'
 * @param {string} label - what it names, e.g. 'client ID'
 */
function requireUuid(name, label = 'ID') {
  return (req, res, next) => {
    if (rejectBadUuid(res, req.params && req.params[name], label)) return;
    next();
  };
}

module.exports = { isValidUuid, uuidParam, requireUuid };
