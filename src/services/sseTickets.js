// src/services/sseTickets.js
// Short-lived, single-use tickets for the SSE stream.
//
// The stream URL used to carry the account JWT (`/api/v1/events?token=<jwt>`).
// A URL ends up in more places than its author expects — proxy and access logs,
// error reports, monitoring tables, browser history — so a session token that
// travels in one is a session token that leaks. A ticket is a throwaway
// credential: it opens exactly one stream, and if it is never used it dies in a
// minute. A leaked URL then carries nothing worth having.
//
// In-memory on purpose: a ticket that does not outlive its 60-second window has
// no reason to survive a restart — a restart drops the open streams too, and
// clients mint a fresh ticket on the next reconnect.

const crypto = require('crypto');

const DEFAULT_TTL_MS = 60_000;

// Test hook: audits need to observe expiry without waiting a full minute.
// Read per issue, so an env override is picked up without code changes.
function ttlMs() {
  const raw = Number(process.env.SSE_TICKET_TTL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TTL_MS;
}

// Bound: a client-looping caller cannot grow this map without limit. Tickets
// are consumed by opening a stream, so the realistic population is "open tabs
// mid-handshake"; 5000 is far above any real shop.
const MAX_TICKETS = 5000;
const tickets = new Map(); // ticket -> { userId, expiresAt }

function sweep(now = Date.now()) {
  for (const [key, t] of tickets) {
    if (t.expiresAt <= now) tickets.delete(key);
  }
}

// Expired tickets must not linger because their owner never reconnects.
const sweepTimer = setInterval(() => sweep(), 60_000);
sweepTimer.unref();

/**
 * Mint a ticket for a user. Returns { ticket, expiresInMs }.
 * The caller's current token_version rides along so a mid-window revocation
 * (password change, deactivation) can be detected at redemption time.
 */
function issueTicket(userId, tokenVersion = 0) {
  sweep();
  if (tickets.size >= MAX_TICKETS) {
    // Map preserves insertion order — the oldest pending ticket is the one
    // least likely to still need its stream.
    const oldest = tickets.keys().next().value;
    if (oldest !== undefined) tickets.delete(oldest);
  }

  const ticket = crypto.randomBytes(32).toString('base64url');
  const ttl = ttlMs();
  tickets.set(ticket, {
    userId,
    tokenVersion: Math.floor(Number(tokenVersion)) || 0,
    expiresAt: Date.now() + ttl,
  });
  return { ticket, expiresInMs: ttl };
}

/**
 * Redeem a ticket. Single use: it is deleted on first sight whether or not it
 * had already expired. Returns `{ userId, tokenVersion }`, or null when the
 * ticket is unknown, already used, or past its expiry.
 */
function consumeTicket(ticket) {
  if (typeof ticket !== 'string' || ticket.length === 0) return null;
  const entry = tickets.get(ticket);
  if (!entry) return null;
  tickets.delete(ticket);
  if (entry.expiresAt <= Date.now()) return null;
  return { userId: entry.userId, tokenVersion: entry.tokenVersion };
}

module.exports = { issueTicket, consumeTicket, DEFAULT_TTL_MS };
