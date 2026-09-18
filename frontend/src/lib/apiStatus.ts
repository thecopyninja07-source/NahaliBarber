'use client';

/**
 * apiStatus — a single, shared view of "can we talk to the server right now?".
 *
 *
 * WHY THIS EXISTS
 * ───────────────
 * Every console page reads through `fetchWithRetry`, but each page handled
 * failure on its own — and most just `console.error`'d. So when the API was
 * unreachable or rate-limited, an owner saw a dashboard full of zeros and an
 * empty chart: indistinguishable from "the shop did no business today", with
 * no hint that anything was wrong. The failure was real but invisible.
 *
 * Rather than teach ten pages to describe the same problem, the failure is
 * reported ONCE at the choke point (`fetchWithRetry`) into this store, and the
 * console shell renders it. Any page — including pages written later —
 * gets the warning for free.
 *
 * TWO LEVELS OF WARNING
 * ─────────────────────
 *   1. `kind`     — the API is unhealthy; shown as a banner over the content.
 *   2. `blocked`  — the API is unhealthy AND this page never loaded during the
 *                   current visit, so its zeros are fiction. The shell swaps
 *                   the page for an explanation instead of lying.
 *
 * `blocked` deliberately requires that the page has NEVER loaded (this session):
 * hiding real data because a background refresh failed would be worse than
 * showing stale data with a banner.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';

export type ApiFailureKind = 'offline' | 'unreachable' | 'throttled' | 'server';

export interface PageLoadState {
  /** At least one request was attempted from this page. */
  attempted: boolean;
  /** At least one request from this page actually returned data (2xx). */
  loaded: boolean;
  /** A request from THIS page failed for infrastructure reasons. Tracked per
   *  page so another page's success can never resurface these zeros. */
  failed: boolean;
}

export interface ApiStatusSnapshot {
  /** null = the API is healthy as far as we know. */
  kind: ApiFailureKind | null;
  /** When the current failure episode started (epoch ms). */
  since: number;
  /** Rate-limit only: epoch ms when the window resets, or null if unknown. */
  retryAt: number | null;
  /** Per-pathname load bookkeeping, keyed by `location.pathname`. */
  pages: Record<string, PageLoadState>;
  /** The user hid the banner for this failure episode. */
  dismissed: boolean;
  /** A retry is in flight (so buttons can show progress and not double-fire). */
  retrying: boolean;
  /**
   * Bumped when a retry can only be served by re-mounting the page (its data
   * layer has no way to refetch itself). The shell keys the page subtree on
   * this, which re-runs its effects — a real retry without a browser reload.
   */
  retryToken: number;
}

const EMPTY: ApiStatusSnapshot = {
  kind: null,
  since: 0,
  retryAt: null,
  pages: {},
  dismissed: false,
  retrying: false,
  retryToken: 0,
};

// Fallback throttle window when the response headers aren't readable
// (cross-origin responses only expose `Retry-After`/`RateLimit-*` if the
// server opts in via Access-Control-Expose-Headers).
const DEFAULT_THROTTLE_MS = 60_000;

// A soft retry that produces neither success nor failure leaves the button
// spinning forever otherwise.
const RETRY_TIMEOUT_MS = 6_000;

let snapshot: ApiStatusSnapshot = EMPTY;
const listeners = new Set<() => void>();
let retryTimer: ReturnType<typeof setTimeout> | null = null;

// Which page instance the next report belongs to. Navigating to a path, or
// re-mounting it via a retry, gives the page brand-new (empty) React state, so
// its old "loaded" answer no longer describes what is on screen.
let visitedPath = '';
let visitedToken = 0;

function emit(patch: Partial<ApiStatusSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): ApiStatusSnapshot {
  return snapshot;
}

// Must be a stable reference: a fresh object here re-renders forever.
function getServerSnapshot(): ApiStatusSnapshot {
  return EMPTY;
}

function currentPath(): string {
  return typeof window === 'undefined' ? '' : window.location.pathname;
}

/**
 * Load state to build on for whatever page instance is on screen right now.
 * A fresh visit (or a retry-driven re-mount) starts from nothing — otherwise a
 * page that loaded ten minutes ago would keep claiming it has data while
 * showing freshly-reset zeros.
 */
function currentPageState(): PageLoadState {
  const path = currentPath();
  const isSameInstance = visitedPath === path && visitedToken === snapshot.retryToken;
  if (isSameInstance) {
    return snapshot.pages[path] ?? { attempted: false, loaded: false, failed: false };
  }
  visitedPath = path;
  visitedToken = snapshot.retryToken;
  return { attempted: false, loaded: false, failed: false };
}

// ─── Reporting (called from the fetch layer) ────────────────────────────────

/**
 * The API misbehaved. `kind` is deliberately specific so the UI can explain
 * the actual situation instead of a vague "something went wrong".
 */
export function reportApiFailure(
  kind: ApiFailureKind,
  opts?: { retryAfterMs?: number | null }
) {
  if (typeof window === 'undefined') return;

  const path = currentPath();
  const prev = currentPageState();
  const pages = { ...snapshot.pages, [path]: { attempted: true, loaded: prev.loaded, failed: true } };

  // A different problem (or a fresh one) earns a fresh banner: a dismissal
  // must not silence a NEW failure.
  const isNewProblem = snapshot.kind !== kind;

  const retryAt =
    kind === 'throttled'
      ? Date.now() + (opts?.retryAfterMs ?? DEFAULT_THROTTLE_MS)
      : null;

  emit({
    kind,
    since: isNewProblem ? Date.now() : snapshot.since,
    retryAt,
    pages,
    dismissed: isNewProblem ? false : snapshot.dismissed,
    retrying: false,
  });

  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  // When the rate-limit window expires the app should heal itself rather than
  // waiting for the user to notice the countdown hit zero.
  if (kind === 'throttled' && retryAt) {
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (snapshot.kind === 'throttled') beginRetry();
    }, Math.max(1000, retryAt - Date.now() + 500));
  }
}

/**
 * The server answered. Any status counts as "reachable" — a 401 or 404 is a
 * working API telling us something, not an outage. Only a real response with
 * data (2xx) marks the page as loaded, so a page that 403s on everything is
 * never treated as "loaded" and never mistaken for healthy content.
 */
export function reportApiReachable(opts: { loaded: boolean }) {
  if (typeof window === 'undefined') return;

  const path = currentPath();
  const prev = currentPageState();
  const loaded = prev.loaded || opts.loaded;
  const failed = opts.loaded ? false : prev.failed;
  const changed =
    !prev.attempted || prev.loaded !== loaded || prev.failed !== failed || snapshot.kind !== null;

  if (!changed) return; // stay quiet: no re-render for the steady state

  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  emit({
    kind: null,
    since: 0,
    retryAt: null,
    pages: { ...snapshot.pages, [path]: { attempted: true, loaded, failed } },
    dismissed: false,
    retrying: false,
  });
}

/**
 * A write just succeeded, which is proof the API answered.
 *
 * Only the transport-level claims are cleared. "You're offline" and "the server
 * can't be reached" are disproved by any successful response. "The server hit
 * an error" and "too many requests" are endpoint-specific — one route working
 * says nothing about another — so those stay until a read clears them.
 */
export function notifyServerReachedByWrite() {
  if (typeof window === 'undefined') return;
  if (snapshot.kind !== 'offline' && snapshot.kind !== 'unreachable') return;
  emit({ kind: null, since: 0, retryAt: null, dismissed: false, retrying: false });
}

// ─── Remount guards ─────────────────────────────────────────────────────────
// A retry works by re-mounting the page. That is correct for a page whose
// reads failed — but it also resets the page's React state, which would
// silently discard, say, a half-typed shop name sitting in an open modal.
// Modules that hold unsaved user work register a guard here; while any guard
// says "not now", the retry refreshes the chrome only and leaves the page
// alone (the pending write has its own "Try again").

const remountGuards = new Set<() => boolean>();

export function registerRemountGuard(block: () => boolean): () => void {
  remountGuards.add(block);
  return () => {
    remountGuards.delete(block);
  };
}

/** True when re-mounting the page would destroy unsaved user work. */
export function isRemountBlocked(): boolean {
  for (const guard of remountGuards) {
    try {
      if (guard()) return true;
    } catch {
      // A broken guard must not wedge the retry for everyone else.
    }
  }
  return false;
}

// ─── Chrome refresh registry ────────────────────────────────────────────────
// Shared chrome (the unread badge, notifications) lives OUTSIDE the page
// subtree, so a page re-mount does not refresh it. Chrome widgets register
// here so a retry can bring them up to date too. Pages must NOT register: they
// recover by re-mounting, and refreshing them twice would double the requests.

const chromeRefreshers = new Set<() => void>();

export function registerChromeRefresher(fire: () => void): () => void {
  chromeRefreshers.add(fire);
  return () => {
    chromeRefreshers.delete(fire);
  };
}

/** Refresh shared chrome widgets (badge, notifications) — never the page. */
export function refreshChrome() {
  chromeRefreshers.forEach((fire) => {
    try {
      fire();
    } catch {
      // One broken widget must not stop the others from recovering.
    }
  });
}

/**
 * Recover by re-mounting the page, which re-runs its data effects.
 *
 * This is deliberately unconditional. An earlier version tried to be clever
 * and refetch in place only when the page owned a refetch function — but any
 * widget can publish one, so a page that could NOT refetch was still told it
 * could, and "Try again" silently did nothing. Re-mounting always works, and
 * it is the honest meaning of retry: read this page's data again from scratch.
 * A browser reload would work too, but this keeps the shell, the scroll shell
 * and the SSE stream intact.
 */
function beginRetry() {
  // Chrome lives outside the page subtree, so a remount would not touch it —
  // refresh it either way, including on the guarded path below.
  refreshChrome();

  // Unsaved work wins over convenience: refresh the chrome, but do not
  // re-mount a page and throw away what the user was in the middle of.
  if (isRemountBlocked()) {
    emit({ retrying: false });
    return;
  }

  emit({ retrying: true, retryToken: snapshot.retryToken + 1 });

  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (snapshot.retrying) emit({ retrying: false });
  }, RETRY_TIMEOUT_MS);
}

/** Manual retry (banner / error-state button). Keeps the warning up until a
 *  request actually succeeds, so we never flash zeros while retrying. */
export function retryNow() {
  if (typeof window === 'undefined' || snapshot.retrying) return;
  beginRetry();
}

/** Hide the banner for the current failure episode (content stays visible). */
export function dismissApiWarning() {
  emit({ dismissed: true });
}

// ─── Auto-recovery ──────────────────────────────────────────────────────────

if (typeof window !== 'undefined') {
  // Coming back online is the most common recovery path — refetch immediately
  // instead of waiting for the next poll or a manual click.
  const onOnline = () => {
    if (snapshot.kind === 'offline' || snapshot.kind === 'unreachable') beginRetry();
  };
  window.addEventListener('online', onOnline);
}

// ─── React binding ──────────────────────────────────────────────────────────

export function useApiStatus() {
  const snapshotValue = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const pathname = usePathname();

  // Read the page's entry straight from state; `currentPageState()` re-bases it
  // on the next report, so there is nothing to synchronise here.
  const page = snapshotValue.pages[pathname] ?? { attempted: false, loaded: false, failed: false };

  // A page is only replaced when IT failed to load anything: real (even stale)
  // data always wins over an error screen.
  const blocked = page.attempted && !page.loaded && page.failed;

  return {
    ...snapshotValue,
    page,
    blocked,
    // Computed during render, so a component that also subscribes to the
    // write store re-evaluates this the moment a pending write appears.
    remountBlocked: isRemountBlocked(),
    // The banner is redundant when the whole page is already an explanation.
    visible: snapshotValue.kind !== null && !snapshotValue.dismissed && !blocked,
    retry: useCallback(() => retryNow(), []),
    dismiss: useCallback(() => dismissApiWarning(), []),
  };
}
