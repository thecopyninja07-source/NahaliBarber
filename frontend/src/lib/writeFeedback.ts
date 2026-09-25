'use client';

/**
 * writeFeedback — the write-side of "never fail silently".
 *
 * WHY THIS EXISTS
 * ───────────────
 * Reads were fixed first: a failed GET raises the API banner and, when a page
 * loaded nothing at all, replaces the fake zeros with an explanation. Writes
 * were left behind, and they failed in three different silent ways:
 *
 *   1. `catch { console.error(...) }` — a network failure the user never sees.
 *   2. `if (data.success) { ... }` with NO else — the server said "no" and the
 *      UI did nothing at all. The user's screen looked like it worked.
 *   3. `alert(...)` — a browser dialog the user dismisses without reading,
 *      and which now has nowhere to live on mobile.
 *
 * So a barber could tap "Complete", get a 409, and see the appointment sit
 * there unchanged with no explanation. Worse, `owner/settings` had a DELETE
 * that ignored the response and reported success unconditionally.
 *
 * The rule here is the same one the read side uses: the failure is classified
 * ONCE, translated at render time, and never disappears on a timer. A failed
 * write stays on screen — naming the action that failed and what to do — until
 * it is resolved or dismissed, because unlike a read, the user just asked for
 * something to happen and needs to know whether it did.
 *
 * WHO RETRIES, AND WHEN
 * ────────────────────
 * This helper never repeats a request by itself. A POST that times out may
 * well have been applied, and an automatic retry would create a duplicate
 * reward or a double-booked slot. Recovery is an explicit "Try again" the user
 * chooses, which re-runs the whole action — request included — exactly once.
 * Call sites that pass `fetchWithRetry` still get its transport-level retry;
 * that choice belongs to the call site, not to this module.
 */

import { useSyncExternalStore } from 'react';
import { isOnline } from './offlineQueue';
import { registerRemountGuard, notifyServerReachedByWrite } from './apiStatus';

export type WriteFailureKind =
  /** The browser is offline, so the request never left. */
  | 'offline'
  /** Online, but the server could not be reached (down, DNS, CORS). */
  | 'unreachable'
  /** HTTP 429 — the request was refused by the rate limiter, not processed. */
  | 'throttled'
  /** HTTP 5xx — the server hit an error. */
  | 'server'
  /** HTTP 401/403 — the session is no longer valid. */
  | 'session'
  /** Any other refusal (400/404/409/422) or a 200 carrying `success: false`. */
  | 'rejected';

export interface WriteNotice {
  id: string;
  /** i18n key naming the action, e.g. `write.act.complete`. */
  action: string;
  status: 'failed' | 'success';
  kind?: WriteFailureKind;
  /**
   * For `rejected`: the raw API body, so the component can translate it with
   * the app's own error map. Storing a translated string here would freeze the
   * language at failure time and lose the mapping entirely.
   */
  apiError?: { error?: string; errorCode?: string } | null;
  /** For `throttled`: epoch ms when the refusal window resets, if known. */
  retryAt?: number | null;
  /**
   * Overrides the "Saved" headline and the "your change went through" line.
   * Not every accepted write is a completed change: a reschedule proposal is
   * *received* by the server while the appointment deliberately has not moved
   * yet, and saying "your change went through" there would be a lie.
   */
  successTitle?: string;
  successHint?: string;
  /** Re-runs the whole action (request + success handling). */
  retry?: () => void;
  /** A retry fired from this notice is in flight. */
  retrying?: boolean;
  at: number;
}

/** Failures are the point of this module, so they are the ones we keep. */
const MAX_FAILURES = 3;
/** Only one "Saved" confirmation at a time — it is reassurance, not history. */
const MAX_SUCCESSES = 1;
const SUCCESS_TTL_MS = 4000;

let notices: WriteNotice[] = [];
const listeners = new Set<() => void>();
const successTimers = new Map<string, ReturnType<typeof setTimeout>>();

function emit() {
  // A fresh array so `useSyncExternalStore` sees a new identity.
  notices = [...notices];
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

// Must be referentially stable or React re-renders forever.
const EMPTY: WriteNotice[] = [];
function getSnapshot(): WriteNotice[] {
  return notices;
}
function getServerSnapshot(): WriteNotice[] {
  return EMPTY;
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function push(notice: WriteNotice) {
  const failures = notices.filter((n) => n.status === 'failed');
  const successes = notices.filter((n) => n.status === 'success');

  if (notice.status === 'failed') {
    // A newer failure for the same action supersedes the older one: the user
    // retried and it failed again, so two identical cards would be noise.
    const kept = failures.filter((n) => n.action !== notice.action);
    const trimmed = [...kept, notice].slice(-MAX_FAILURES);
    notices = [...successes, ...trimmed];
  } else {
    // A fresh success retires an earlier success for the same action.
    successes.filter((n) => n.action === notice.action).forEach((old) => clearTimer(old.id));
    const kept = successes.filter((n) => n.action !== notice.action).slice(-(MAX_SUCCESSES - 1));
    notices = [...kept, notice, ...failures];
  }

  emit();
}

function clearTimer(id: string) {
  const timer = successTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    successTimers.delete(id);
  }
}

function remove(id: string) {
  clearTimer(id);
  notices = notices.filter((n) => n.id !== id);
  emit();
}

// ─── Reporting ─────────────────────────────────────────────────────────────

export function reportWriteFailure(input: {
  action: string;
  kind: WriteFailureKind;
  apiError?: { error?: string; errorCode?: string } | null;
  retryAt?: number | null;
  retry?: () => void;
}) {
  if (typeof window === 'undefined') return;
  push({
    id: makeId(),
    action: input.action,
    status: 'failed',
    kind: input.kind,
    apiError: input.apiError ?? null,
    retryAt: input.retryAt ?? null,
    retry: input.retry,
    retrying: false,
    at: Date.now(),
  });
}

/**
 * A write landed. Clears that action's failure (so a successful retry closes
 * the card) and, unless silenced, shows a brief confirmation — which is what
 * finally replaces `alert(t('owner.settings.updated'))` on the owner console.
 */
export function reportWriteSuccess(
  action: string,
  opts?: { silent?: boolean; title?: string; hint?: string }
) {
  if (typeof window === 'undefined') return;

  // A write that lands disproves an "offline"/"unreachable" banner, which
  // would otherwise keep claiming the server is down while the user watches
  // their change go through.
  notifyServerReachedByWrite();

  // Resolve any outstanding failure for this action first.
  const stale = notices.filter((n) => n.status === 'failed' && n.action === action);
  stale.forEach((n) => clearTimer(n.id));
  if (stale.length) notices = notices.filter((n) => !stale.includes(n));

  if (opts?.silent) {
    emit();
    return;
  }

  const notice: WriteNotice = {
    id: makeId(),
    action,
    status: 'success',
    successTitle: opts?.title,
    successHint: opts?.hint,
    at: Date.now(),
  };
  push(notice);

  successTimers.set(
    notice.id,
    setTimeout(() => remove(notice.id), SUCCESS_TTL_MS)
  );
}

/** Fire a notice's retry, showing progress on that card while it runs. */
export function retryWrite(id: string) {
  const notice = notices.find((n) => n.id === id);
  if (!notice?.retry || notice.retrying) return;

  notices = notices.map((n) => (n.id === id ? { ...n, retrying: true } : n));
  emit();

  try {
    notice.retry();
  } catch {
    // The retry itself threw; leave the failure up so the user can see it.
    notices = notices.map((n) => (n.id === id ? { ...n, retrying: false } : n));
    emit();
    return;
  }

  // A retry that neither succeeds nor fails (e.g. the action returned early)
  // would leave the button spinning forever.
  setTimeout(() => {
    const live = notices.find((n) => n.id === id);
    if (live?.retrying) {
      notices = notices.map((n) => (n.id === id ? { ...n, retrying: false } : n));
      emit();
    }
  }, 8000);
}

/** Hide a notice (success dismisses immediately, failures are acknowledged). */
export function dismissWriteNotice(id: string) {
  remove(id);
}

/**
 * True while a failed write is still unresolved. The console's API banner
 * consults this before re-mounting a page as its retry: re-mounting resets the
 * page's React state, which would silently discard the very edit the notice is
 * asking the user to retry.
 */
export function hasPendingWrite(): boolean {
  return notices.some((n) => n.status === 'failed' && n.retry);
}

// ─── The call-site helper ──────────────────────────────────────────────────

export interface WriteResult {
  ok: boolean;
  /** Parsed JSON body, when the server sent one. */
  data: any;
  res?: Response;
}

/**
 * Perform a write and surface whatever went wrong, in one line at the call
 * site. Covers all three historical failure modes:
 *
 *   - the request threw       → offline / unreachable
 *   - the response was not ok → throttled / session / server / rejected
 *   - 200 but `success: false`→ rejected, using the API's own message
 *
 * Returns `ok: false` for every failure, so callers can stop immediately and
 * leave the user's state (open modal, typed values) untouched.
 *
 *   const attempt = () =>
 *     writeRequest('write.act.complete', () => fetch(url, init), {
 *       retry: () => attempt(),
 *     });
 *   const { ok } = await attempt();
 *   if (!ok) return;
 */
export async function writeRequest(
  action: string,
  request: () => Promise<Response>,
  opts?: {
    retry?: () => void;
    silentSuccess?: boolean;
    /** i18n key for the success headline (defaults to `write.savedTitle`). */
    successTitle?: string;
    /** i18n key for the success sub-line (defaults to `write.savedHint`). */
    successHint?: string;
  }
): Promise<WriteResult> {
  let res: Response;

  try {
    res = await request();
  } catch {
    // The request never produced a response. Offline is a different situation
    // from a down server, and the message must say which one it was.
    reportWriteFailure({
      action,
      kind: isOnline() ? 'unreachable' : 'offline',
      retry: opts?.retry,
    });
    return { ok: false, data: null };
  }

  const data = await readJson(res);

  if (res.status === 429) {
    reportWriteFailure({
      action,
      kind: 'throttled',
      retryAt: throttleResetMs(res),
      retry: opts?.retry,
    });
    return { ok: false, data, res };
  }

  // Only 401 is a session problem. In this API a 403 means "this action isn't
  // allowed for you" and always carries the reason ('Cannot edit owner
  // accounts', 'You can only cancel your own appointments', …), so folding it
  // into "your session expired" would replace a real explanation with a false
  // one — and 'rejected' below translates that message.
  if (res.status === 401) {
    reportWriteFailure({ action, kind: 'session', retry: opts?.retry });
    return { ok: false, data, res };
  }

  if (res.status >= 500) {
    reportWriteFailure({ action, kind: 'server', retry: opts?.retry });
    return { ok: false, data, res };
  }

  // A 4xx that isn't auth/limit is the server's own judgement (validation,
  // conflict, not-found) — pass its message through so the user learns why.
  if (!res.ok) {
    reportWriteFailure({ action, kind: 'rejected', apiError: apiMessage(data), retry: opts?.retry });
    return { ok: false, data, res };
  }

  // 2xx. Some routes here answer 200 with `{ success: false, error: ... }`,
  // which the old `if (data.success) {}` branches swallowed in silence.
  if (data && data.success === false) {
    reportWriteFailure({ action, kind: 'rejected', apiError: apiMessage(data), retry: opts?.retry });
    return { ok: false, data, res };
  }

  reportWriteSuccess(action, {
    silent: opts?.silentSuccess,
    title: opts?.successTitle,
    hint: opts?.successHint,
  });
  return { ok: true, data, res };
}

/** A response body that isn't JSON (a proxy's HTML 502, an empty 204) must
 *  not turn a clean failure report into a second, confusing throw. */
async function readJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function apiMessage(data: any): { error?: string; errorCode?: string } | null {
  if (!data || typeof data !== 'object') return null;
  return { error: data.error, errorCode: data.errorCode };
}

/**
 * When the refusal window ends, per the server's own headers.
 * Cross-origin responses only expose these if the server opts in via
 * Access-Control-Expose-Headers (it does — see server.js), otherwise we fall
 * back to a realistic guess rather than promising a countdown we can't keep.
 */
function throttleResetMs(res: Response): number {
  const raw = res.headers.get('Retry-After') ?? res.headers.get('RateLimit-Reset');
  const seconds = raw ? Number(raw) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Date.now() + seconds * 1000;
  return Date.now() + 60_000;
}

// ─── React binding ─────────────────────────────────────────────────────────

export function useWriteNotices(): WriteNotice[] {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

// ─── Remount guard ─────────────────────────────────────────────────────────
// Registered once at import. The API banner lives in the shell and has no idea
// a write is pending; without this it would happily re-mount the page and
// destroy the unsaved work its own message is asking the user to retry.

registerRemountGuard(hasPendingWrite);
