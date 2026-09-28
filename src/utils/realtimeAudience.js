// src/utils/realtimeAudience.js
// WHO an event belongs to, and what it looks like on the wire.
//
// This is the whole privacy rule of the SSE bus, kept free of the database and
// of HTTP so it can be reasoned about (and tested) on its own.
//
// An audience names the people an event concerns, in one or both ways:
//
//   users: ['<uuid>', ...]   — exactly these users (every screen they have open)
//   roles: ['barber', ...]   — every connected user holding one of these roles
//
// Both are matched against the connection's OWN identity, so a client can only
// ever be handed an event that names it or its role.
//
// ⚠️  There is deliberately no "match everything" audience, and no audience at
//     all matches NOBODY. Before this rule, `emit` wrote every event to every
//     open connection: one customer's phone sat through every other customer's
//     bookings, cancellations and messages — ids it can do nothing with, each one
//     triggering a refetch of its own data. A forgotten audience must fail
//     privately (nothing delivered, logged), never loudly-and-publicly.

/**
 * @param {Iterable} all - candidate connections, each `{ userId, role }`
 * @param {{users?: string[], roles?: string[]}} audience - who this concerns
 * @returns {Array} the matching connections (empty when nothing matches)
 */
function selectClients(all, audience) {
  const users = new Set(((audience && audience.users) || []).filter(Boolean));
  const roles = new Set(((audience && audience.roles) || []).filter(Boolean));
  if (users.size === 0 && roles.size === 0) return [];

  const selected = [];
  for (const client of all) {
    if (users.has(client.userId) || (client.role && roles.has(client.role))) {
      selected.push(client);
    }
  }
  return selected;
}

/** One Server-Sent Event frame, exactly as the browser's EventSource parses it. */
function encodeEvent(event, payload = {}) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

module.exports = { selectClients, encodeEvent };
