// src/services/realtime.js
// Real-time push: an in-memory event bus + a Server-Sent Events (SSE) endpoint.
//
// Any part of the backend can call
//   realtime.emit('appointment:changed', {...}, { users: [...], roles: [...] })
// when data changes, and the screens it concerns are notified INSTANTLY — no
// polling, no reload needed. The frontend just refetches the affected data when
// it receives the event.
//
// ⚠️  THE AUDIENCE IS NOT OPTIONAL. A connection used to receive every event the
//     server emitted, so one customer's phone sat through every other customer's
//     bookings, cancellations and messages — ids it can do nothing with, each one
//     triggering a refetch. An event without an audience is therefore DROPPED
//     (and logged), never broadcast: a forgotten audience must fail loudly and
//     privately, never loudly-and-publicly.
//
// Auth: POST /api/v1/events/ticket (Bearer JWT) → GET /api/v1/events?ticket=…
// The account JWT is NEVER put in the stream URL: it would leak through proxy
// logs, error reports and monitoring rows. The ticket is single-use and dies in
// a minute, so a leaked URL carries no session (see services/sseTickets.js).

const { EventEmitter } = require('events');
const User = require('../models/User');
const { selectClients, encodeEvent } = require('../utils/realtimeAudience');
const { issueTicket, consumeTicket } = require('./sseTickets');

const bus = new EventEmitter();
const clients = new Set(); // { res, userId, role }

/**
 * Push an event to the bus AND to the connected clients it concerns.
 * @param {string} event - e.g. 'appointment:changed', 'waiting:offer', 'message:new'
 * @param {object} payload - small JSON payload (ids are enough; clients refetch)
 * @param {{users?: string[], roles?: string[]}} audience - who this concerns;
 *   omitting it delivers to nobody (see utils/realtimeAudience.js)
 */
function emit(event, payload = {}, audience) {
  bus.emit(event, payload);

  const targets = selectClients(clients, audience);
  if (targets.length === 0) {
    // Not fatal: the screens it concerns still pick the change up on their next
    // focus-refresh or poll. But it is a bug in the caller, so say so loudly.
    if (!audience) {
      console.error(
        `⚠️  realtime.emit('${event}') was called without an audience — dropped ` +
        `rather than delivered to every open screen`
      );
    }
    return;
  }

  const data = encodeEvent(event, payload);
  for (const client of targets) {
    try {
      client.res.write(data);
    } catch (err) {
      clients.delete(client);
    }
  }
}

/**
 * Mint a stream ticket for the authenticated caller. The frontend calls this
 * with its Bearer token, then opens EventSource with the short-lived ticket.
 */
async function handleTicket(req, res) {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ success: false, error: 'Authentication required' });
  }
  const { ticket, expiresInMs } = issueTicket(req.user.id, req.user.token_version);
  res.json({ success: true, data: { ticket, expiresIn: Math.round(expiresInMs / 1000) } });
}

/**
 * SSE handler: redeems ?ticket= (single use), keeps the connection open and
 * streams the events addressed to that user.
 *
 * There is deliberately no ?token= path — an account JWT must never be accepted
 * from the URL, or it will end up in logs and monitoring rows.
 */
async function handleSSE(req, res) {
  const ticket = req.query.ticket;
  if (!ticket) {
    return res.status(401).json({ success: false, error: 'Missing ticket' });
  }

  const record = consumeTicket(ticket);
  if (!record) {
    return res.status(401).json({ success: false, error: 'Invalid or expired ticket' });
  }

  // Must not reject: this handler is async and Express does not catch it, so a
  // transient database error here becomes an unhandled rejection — which Node
  // treats as fatal and kills the whole server (every other route with it).
  let user;
  try {
    user = await User.findById(record.userId);
  } catch (err) {
    console.error('⚠️  SSE: user lookup failed —', err.message);
    return res.status(503).json({ success: false, error: 'Service temporarily unavailable' });
  }

  if (!user || user.is_active === false) {
    return res.status(401).json({ success: false, error: 'User not found' });
  }

  // A ticket inherits the token version it was minted with, so a password
  // change or deactivation between mint and connect revokes the ticket too.
  if ((Number(user.token_version) || 0) !== record.tokenVersion) {
    return res.status(401).json({ success: false, error: 'Invalid or expired ticket' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n'); // client reconnects within 5s if dropped

  // The connection carries its own identity, resolved once at connect time —
  // that is what lets `emit` address events to a person instead of a socket.
  const client = { res, userId: user.id, role: user.role };
  clients.add(client);

  // Heartbeat keeps proxies from closing idle connections.
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (err) {
      clearInterval(heartbeat);
      clients.delete(client);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(client);
  });
}

module.exports = { emit, handleSSE, handleTicket, selectClients, bus, clients };
