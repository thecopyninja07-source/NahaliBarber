// src/utils/errorEnvironment.js
// WHERE an error came from: the owner's own machine, or the deployed site.
//
// The owner's error page had no way to tell those apart. Every row landed in one
// list with one count, so a fault seen forty times on the developer's laptop and
// a fault seen once by a real customer read as the same thing — and the page was
// forty times more alarmed about the first. Worse, both servers write to the
// SAME client_errors table: the local `npm start` and the Render deployment use
// the same DATABASE_URL, so production history and development history are
// physically interleaved.
//
// Two questions, two answers, and the difference matters:
//
//   environmentOf(url, nodeEnv)   — decided when a row is WRITTEN. A row that
//     carries a page address is classified by that address. A row that carries
//     no address (the backend recorder stores a route shape like "GET /api/v1/x",
//     and push failures store "push:send") happened wherever THAT server runs,
//     so its own NODE_ENV decides.
//
//   environmentFromUrl(url)       — decided for rows written before the column
//     existed. Only the stored address can speak for them, and a route shape
//     cannot: those stay 'unknown' rather than being guessed, because guessing
//     from the reader's own NODE_ENV would label every one of the owner's old
//     local crashes as production the moment the deployed API read them.
//
// The values are the usual ones: 'production', 'development', 'unknown'.

const PRODUCTION = 'production';
const DEVELOPMENT = 'development';
const UNKNOWN = 'unknown';
const ENVIRONMENTS = [PRODUCTION, DEVELOPMENT, UNKNOWN];

// A route shape, as utils/routeShape.js produces it ("GET /api/v1/errors"), and
// the "push:send" style url the push recorder uses.
const NO_ADDRESS = /^(?:[A-Z]{3,7} \S|push:)/;

// Anything a browser on the owner's own network reports from. Loopback, the
// three private IPv4 ranges, and the link-local range carriers use. Compare on
// the HOSTNAME only, so a public address with "localhost" in its path is not
// mistaken for a local one.
const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+)$/i;

/** The hostname of a stored page address, or null when there is no address. */
function hostOf(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

/**
 * The environment a NEW row belongs to.
 *
 * @param {string|undefined} url      the page address the report carries
 * @param {string|undefined} nodeEnv  the writing server's NODE_ENV
 */
function environmentOf(url, nodeEnv = process.env.NODE_ENV) {
  const raw = String(url ?? '').trim();
  if (!NO_ADDRESS.test(raw)) {
    const host = hostOf(raw);
    if (host) return PRIVATE_HOST.test(host) ? DEVELOPMENT : PRODUCTION;
  }
  // No usable address: the row came from the server itself (a route shape, a
  // push failure, or a report whose page address was never sent), so the only
  // thing that can speak for it is that server's own environment.
  return nodeEnv === PRODUCTION ? PRODUCTION : DEVELOPMENT;
}

/**
 * The environment of an EXISTING row that predates the column. Returns
 * 'unknown' when the stored address cannot say — a route shape carries no host,
 * and claiming anything there would be an invention.
 */
function environmentFromUrl(url) {
  const host = hostOf(url);
  if (!host) return UNKNOWN;
  return PRIVATE_HOST.test(host) ? DEVELOPMENT : PRODUCTION;
}

module.exports = {
  ENVIRONMENTS,
  PRODUCTION,
  DEVELOPMENT,
  UNKNOWN,
  environmentOf,
  environmentFromUrl,
};
