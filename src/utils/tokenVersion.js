// src/utils/tokenVersion.js
// Session revocation, as pure functions.
//
// WHY: a JWT is a 7-day bearer credential, and nothing about it can be changed
// once signed. Signing a `tv` (token version) claim into every token, and
// comparing it with `users.token_version` on every authenticated request, gives
// the server a kill switch: bump the column and every token issued before the
// bump is refused. Password changes and deactivations bump it.
//
// COMPATIBILITY: tokens issued before this feature carry no `tv`. They stay
// valid only while the account's version is 0 — i.e. it has never been bumped —
// so deploying this does not invalidate every open session at once. Newly
// issued tokens always carry `tv`.
//
// This module deliberately has NO imports (it must not pull in the database
// module, whose import boots the pool and runs migrations).

/** The account's current version. Missing/invalid reads as 0 (the column default). */
function tokenVersionOf(user) {
  const n = Number(user && user.token_version);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * The version presented by a token. `null` means "legacy token, no claim".
 * A malformed claim (non-numeric or negative) returns -1, which matches no
 * account version — a garbage claim must fail closed, not read as 0.
 */
function tokenVersionOfToken(decoded) {
  if (!decoded) return null;
  const raw = decoded.tv;
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : -1;
}

/**
 * May this token still be used for this account?
 *
 *  - no `tv` claim   → allowed only while the account has never bumped (v0)
 *  - `tv` === v      → allowed
 *  - anything else   → refused (stale or malformed)
 */
function tokenVersionAllows(user, decoded) {
  const current = tokenVersionOf(user);
  const presented = tokenVersionOfToken(decoded);
  if (presented === null) return current === 0;
  return presented === current;
}

module.exports = { tokenVersionOf, tokenVersionOfToken, tokenVersionAllows };
