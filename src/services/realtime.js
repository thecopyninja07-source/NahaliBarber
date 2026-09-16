// src/services/realtime.js
// Real-time push: an in-memory event bus + a Server-Sent Events (SSE) endpoint.
//
// Any part of the backend can call  realtime.emit('appointment:changed', {...})
// when data changes, and every connected client (barber / client / owner screen)
// is notified INSTANTLY — no polling, no reload needed. The frontend just
// refetches the affected data when it receives the event.
//
// Endpoint: GET /api/v1/events?token=<jwt>   (native EventSource on the client)

const { EventEmitter } = require('events');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

const bus = new EventEmitter();
const clients = new Set(); // { res, userId }

/**
 * Push an event to the bus AND to every connected SSE client.
 * @param {string} event - e.g. 'appointment:changed', 'waiting:offer', 'message:new'
 * @param {object} payload - small JSON payload (ids are enough; clients refetch)
 */
function emit(event, payload = {}) {
  bus.emit(event, payload);
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(data);
    } catch (err) {
      clients.delete(client);
    }
  }
}

/**
 * SSE handler: validates ?token=, keeps the connection open, streams events.
 */
async function handleSSE(req, res) {
  const token = req.query.token;
  if (!token) {
    return res.status(401).json({ success: false, error: 'Missing token' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }

  // Must not reject: this handler is async and Express does not catch it, so a
  // transient database error here becomes an unhandled rejection — which Node
  // treats as fatal and kills the whole server (every other route with it).
  let user;
  try {
    user = await User.findById(decoded.id);
  } catch (err) {
    console.error('⚠️  SSE: user lookup failed —', err.message);
    return res.status(503).json({ success: false, error: 'Service temporarily unavailable' });
  }

  if (!user || user.is_active === false) {
    return res.status(401).json({ success: false, error: 'User not found' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n'); // client reconnects within 5s if dropped

  const client = { res, userId: user.id };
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

module.exports = { emit, handleSSE, bus, clients };
