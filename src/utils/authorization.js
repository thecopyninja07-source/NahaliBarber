// src/utils/authorization.js
// WHO may do WHAT — the access rules that decide one account's reach into
// another account's data, in one place, free of the database and of HTTP so
// they can be reasoned about (and tested) on their own.
//
// These rules were previously written inline where they existed at all, and
// several endpoints had no rule at all: any logged-in account could read any
// customer's credibility score, any barber's revenue, the whole customer
// directory, write into a conversation it was not part of, and register itself
// as a barber. The predicates below are the single answer to "is this caller
// allowed to do this", so a route only has to ask one question and a test can
// pin the answer.
//
// Deliberately deny-by-default: an unknown role matches nothing.

/**
 * Does registering with this role require the caller to be an authenticated
 * owner? Barbers are staff: the shop decides who works there.
 * @param {string} role the role the request is asking for
 */
function roleNeedsOwnerSession(role) {
  return role === 'barber';
}

/**
 * Is the owner-registration secret satisfied?
 *
 * Fails CLOSED on a missing/blank configuration. The check this replaces
 * compared the header against the env var directly, so on a deployment where
 * OWNER_REGISTRATION_SECRET was never set the comparison was
 * `undefined !== undefined` — false — and any request that simply omitted the
 * header was accepted as an owner signup.
 *
 * @param {{expected?: string, provided?: string}} args
 */
function ownerSecretAccepted({ expected, provided }) {
  if (typeof expected !== 'string' || expected.trim() === '') return false;
  if (typeof provided !== 'string' || provided.trim() === '') return false;
  return provided === expected;
}

/**
 * A conversation has exactly two members. Anyone else — including somebody
 * holding a valid session and a leaked conversation id — is a stranger to it.
 *
 * @param {{user1_id?: string, user2_id?: string}|null} conversation
 * @param {string} userId
 */
function isConversationParticipant(conversation, userId) {
  if (!conversation || !userId) return false;
  return conversation.user1_id === userId || conversation.user2_id === userId;
}

/**
 * Who may read a client's credibility (score, no-shows, cancellations, streak)?
 *
 *   · the owner  — runs the shop, sees everyone;
 *   · the client — their own score, and nobody else's;
 *   · a barber   — the clients he has actually served. This mirrors the rule
 *                  the messaging endpoints already use ("people you have
 *                  appointments with") rather than inventing a new one.
 *
 * @param {{requesterId: string, requesterRole: string, clientId: string, hasRelationship?: boolean}} args
 */
function canViewCredibility({ requesterId, requesterRole, clientId, hasRelationship }) {
  if (requesterRole === 'owner') return true;
  if (requesterRole === 'client') return Boolean(requesterId) && requesterId === clientId;
  if (requesterRole === 'barber') return hasRelationship === true;
  return false;
}

/**
 * Who may read a barber's revenue figures?
 *
 *   · the owner  — it is his shop;
 *   · the barber — his own numbers (this is what his dashboard charts call).
 *
 * Nobody else. A client earning nothing has no business here, and neither has
 * a colleague.
 */
function canViewBarberRevenue({ requesterId, requesterRole, barberId }) {
  if (requesterRole === 'owner') return true;
  if (requesterRole === 'barber') return Boolean(requesterId) && requesterId === barberId;
  return false;
}

/**
 * May this caller create an appointment on `barberId`'s calendar?
 *
 *   · a client  — books any active barber (unchanged);
 *   · a barber  — only their OWN day. The barber portal takes walk-ins against
 *                 the signed-in barber's id; nothing in the app offers "book
 *                 for a colleague", and allowing an arbitrary id let one
 *                 barber fill another's calendar with ghost walk-ins;
 *   · an owner  — still refused here, as before (owners don't book through this
 *                 route).
 */
function canBookForBarber({ requesterId, requesterRole, barberId }) {
  if (requesterRole === 'client') return true;
  if (requesterRole === 'barber') return Boolean(requesterId) && requesterId === barberId;
  return false;
}

/**
 * Which population a messaging search may look in, mirroring `canMessage`:
 * a client may write to any barber, a barber only to clients he has an
 * appointment with, the owner to anyone. `null` means "no search for you".
 *
 * @returns {'everyone'|'barbers'|'own-clients'|null}
 */
function messageSearchScope(requesterRole) {
  if (requesterRole === 'owner') return 'everyone';
  if (requesterRole === 'client') return 'barbers';
  if (requesterRole === 'barber') return 'own-clients';
  return null;
}

module.exports = {
  roleNeedsOwnerSession,
  ownerSecretAccepted,
  isConversationParticipant,
  canViewCredibility,
  canViewBarberRevenue,
  canBookForBarber,
  messageSearchScope,
};
