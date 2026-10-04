// frontend/src/lib/validation.ts
// Client-side mirrors of the API's own input rules.
//
// WHY THIS EXISTS
// ───────────────
// A malformed address ("john@gmail") used to travel all the way to the server
// and come back as a generic authentication failure, which reads like "wrong
// password" and sends the user hunting for a problem that isn't there. These
// checks answer at the field instead.
//
// The server stays authoritative — it validates again, and nothing here may
// reject a value the server would accept. The email pattern is deliberately
// the exact one used by src/utils/validation.js.

/** Same rule as the API's isValidEmail: one @, a dot, no whitespace. */
export function isValidEmail(value: string): boolean {
  if (!value) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
