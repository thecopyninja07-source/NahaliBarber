// src/utils/logger.js
// Beautiful, professional logging — clean alignment, color-coded, easy to scan

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  red:    '\x1b[31m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  blue:   '\x1b[34m',
  magenta:'\x1b[35m',
  cyan:   '\x1b[36m',
  white:  '\x1b[37m',
  gray:   '\x1b[90m',
  bg: {
    red:    '\x1b[41m',
    green:  '\x1b[42m',
    yellow: '\x1b[43m',
    blue:   '\x1b[44m',
    cyan:   '\x1b[46m',
    gray:   '\x1b[100m',
  }
};

// Module styles: icon + color
const MODULES = {
  'AUTH':     { icon: '🔑', color: C.cyan },
  'AUTH-MW':  { icon: '🔐', color: C.cyan },
  'HTTP':     { icon: '🌐', color: C.gray },
  'WAITLIST': { icon: '📋', color: C.yellow },
  'WAIT':     { icon: '📋', color: C.yellow },
  'REMIND':   { icon: '⏰', color: C.blue },
  'BOOK':     { icon: '📅', color: C.green },
  'APPT':     { icon: '📅', color: C.green },
  'SERVER':   { icon: '🚀', color: C.bold },
  'DB':       { icon: '💾', color: C.yellow },
};

function getModule(mod) {
  if (!mod) return null;
  const upper = mod.toUpperCase();
  for (const [key, style] of Object.entries(MODULES)) {
    if (upper.startsWith(key)) return style;
  }
  return { icon: '•', color: C.white };
}

// Clock: 14:32:05
function clock() {
  const d = new Date();
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function pad(n) { return String(n).padStart(2, '0'); }

// ── Error dedup ──────────────────────────────────────────
const recentErrors = new Map();
const DEDUP_WINDOW = 60_000;

function shouldLog(msg, level) {
  if (level !== 'error') return true;
  const now = Date.now();
  const existing = recentErrors.get(msg);
  if (existing) {
    existing.count++;
    existing.lastSeen = now;
    return false;
  }
  recentErrors.set(msg, { count: 1, lastSeen: now });
  return true;
}

// Housekeeping must never be the reason a process stays alive (tests require
// this module too). In the server the HTTP listeners hold the process open.
const dedupTimer = setInterval(() => {
  const now = Date.now();
  for (const [msg, info] of recentErrors.entries()) {
    if (now - info.lastSeen > DEDUP_WINDOW && info.count > 1) {
      process.stdout.write(
        C.dim + clock() + C.reset + ' ' +
        C.bg.gray + C.white + ' ✕ ' + C.reset + ' ' +
        C.dim + '(' + info.count + 'x repeated)' + C.reset + ' ' +
        msg + '\n'
      );
      recentErrors.delete(msg);
    } else if (now - info.lastSeen > DEDUP_WINDOW * 2) {
      recentErrors.delete(msg);
    }
  }
}, 30_000);
dedupTimer.unref();

// ── Core log ─────────────────────────────────────────────
function log(level, mod, msg, data) {
  if (level === 'debug') return;
  if (!shouldLog(msg, level)) return;

  const ts = C.dim + clock() + C.reset;
  const modInfo = getModule(mod);

  // Status badge: colored background with icon
  const badges = {
    error: C.bg.red   + C.bold + ' ✕ ' + C.reset,
    warn:  C.bg.yellow + C.bold + ' ! ' + C.reset,
    info:  C.bg.green + C.bold + ' ✓ ' + C.reset,
  };

  const badge = badges[level] || ' • ';
  const module = modInfo
    ? ' ' + modInfo.icon + ' ' + modInfo.color + C.bold + mod.padEnd(10) + C.reset
    : '';

  let line = ts + ' ' + badge + module + msg;

  if (level === 'error' && data !== undefined && data !== null) {
    const str = typeof data === 'object' ? JSON.stringify(data) : String(data);
    const truncated = str.length > 120 ? str.substring(0, 120) + '…' : str;
    line += C.dim + ' ' + truncated + C.reset;
  }

  process.stdout.write(line + '\n');
}

// ── URL redaction ────────────────────────────────────────
// A URL can carry a credential in its query string (the SSE stream used to
// carry the account JWT; tickets are short-lived but still credentials). No log
// line may contain one: replace the VALUE of any sensitive parameter, leaving
// the name visible so the request stays diagnosable.
const SENSITIVE_PARAM = /([?&][^=\s&]*(?:token|ticket|secret|password|api[_-]?key)[^=\s&]*=)[^&\s]*/gi;

/**
 * What a JSON-based credential looks like, as a pattern both this file and
 * routeShape.js build their matcher from — one definition, so the two cannot
 * disagree about what a token is.
 *
 * Three or more dot-separated base64url segments whose first begins with "eyJ":
 * the base64url of `{"`, which is how every JWS and JWE header starts. That
 * prefix is the whole point. The earlier rule was "a long segment plus two
 * dot-separated follow-ups", which a plain website address satisfies perfectly:
 * `https://nahali-barber.vercel.app/client/dashboard` was stored as
 * `https://[REDACTED]/client/dashboard`, so the owner's monitoring page could
 * never say which site a row came from — the one field that tells a local test
 * apart from a real user. The padding an encoder may append is swallowed too, so
 * a padded token does not leave "==" behind.
 *
 * An opaque credential in a URL is still covered by SENSITIVE_PARAM below (any
 * ticket/token/secret/… parameter), which is where those normally appear.
 */
const JWT_PATTERN_SOURCE = 'eyJ[a-zA-Z0-9_-]{7,}(?:\\.[a-zA-Z0-9_-]{2,}){2,}=*';

/**
 * Collapse JWT-shaped credentials wherever a URL can carry them, so a token
 * never survives into server logs, monitoring tables or URLs.
 *
 *   /some/path/<jwt>          → /some/path/[REDACTED]
 *   /verify/<jwt>?step=2      → /verify/[REDACTED]?step=2
 *   /callback?next=<jwt>      → /callback?next=[REDACTED]
 *   /api/v1/events?ticket=xxx → /api/v1/events?ticket=***    (existing)
 *   https://shop.example.com/client    → unchanged (not a token)
 *
 * A path segment is preceded by `/`, a query value by `=`, hence the lookbehind.
 */
const JWT_SHAPE = new RegExp(`(?<=[\\/=])${JWT_PATTERN_SOURCE}(?=[\\/?#&\\s=]|$)`, 'g');

function redactUrl(url) {
  return String(url ?? '')
    .replace(JWT_SHAPE, '[REDACTED]')
    .replace(SENSITIVE_PARAM, '$1***');
}

// ── Public API ───────────────────────────────────────────
function createLogger(mod) {
  return {
    info:  (msg, data) => log('info',  mod, msg, data),
    warn:  (msg, data) => log('warn',  mod, msg, data),
    error: (msg, data) => log('error', mod, msg, data),
    debug: (msg, data) => log('debug', mod, msg, data),
  };
}

function createRequestLogger(req) {
  return createLogger(req.method || 'HTTP');
}

module.exports = { createLogger, createRequestLogger, log, redactUrl, JWT_PATTERN_SOURCE };
