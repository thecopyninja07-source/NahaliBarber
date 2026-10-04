'use client';

import { useEffect, useRef } from 'react';
import { registerChromeRefresher } from './apiStatus';
import { reportAuthExpired } from './sessionExpiry';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

interface RealtimeOptions {
  /** Fallback silent polling interval in ms (0/null = disabled). Push is the primary path. */
  pollMs?: number | null;
  /** Also refresh when the tab regains focus (default true). */
  onFocus?: boolean;
  /**
   * True for shared chrome that lives outside the page subtree (the shell's
   * unread badge): it is refreshed on retry, because re-mounting the page
   * cannot reach it. Page data layers should leave this false — the page is
   * re-mounted wholesale on retry, so a second refresh would double requests.
   */
  chrome?: boolean;
}

// ────────────────────────────────────────────────────────────────────────────
// Shared SSE connection (one per login token).
//
// A browser allows ~6 concurrent connections per host on HTTP/1.1. Opening one
// EventSource per page mount leaked connections across client-side navigations
// (old sockets stayed open while new pages opened their own) — after a handful
// of navigations the pool filled up and every data fetch hung with
// "Failed to fetch". Sharing a single connection for the whole tab fixes it:
// pages only add/remove their own listeners.
//
// Retry strategy:
//  - On connection drop, wait with exponential backoff before reconnecting.
//  - Cap retries at MAX_RETRIES (10) → after that, stay closed (polling takes over).
//  - If the token changes (login / logout), reset retries and reconnect.
//  - Track connection health so the polling fallback activates when SSE is down.
//  - A reconnect builds a NEW EventSource, so the registry re-attaches the
//    mounted pages' listeners to it; without that, one dropped connection
//    would silently end push for the rest of the page's life.
// ────────────────────────────────────────────────────────────────────────────

const MAX_RETRIES = 10;
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30000;

let sharedES: EventSource | null = null;
let sharedToken: string | null = null;
let retryCount = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let connected = false; // tracks whether SSE is actively open

// Listeners registered by mounted pages. They live here, NOT on the socket,
// because the socket is replaced on every reconnect — a listener attached to
// the old EventSource would simply never fire again, and the page would go on
// looking healthy while quietly falling back to the slow poll.
type ListenerEntry = { event: string; handler: (e: MessageEvent) => void };
const listenerRegistry = new Set<ListenerEntry>();

function subscribe(entry: ListenerEntry) {
  listenerRegistry.add(entry);
  if (sharedES) sharedES.addEventListener(entry.event, entry.handler);
}

function unsubscribe(entry: ListenerEntry) {
  listenerRegistry.delete(entry);
  if (sharedES) sharedES.removeEventListener(entry.event, entry.handler);
}

/** Exponential backoff with jitter, capped at MAX_DELAY_MS */
function backoff(attempt: number): number {
  const exp = Math.min(BASE_DELAY_MS * Math.pow(1.5, attempt), MAX_DELAY_MS);
  return exp + Math.random() * BASE_DELAY_MS; // +0–1s jitter
}

/** Destroy the current connection and clean up timers. */
function destroySharedES() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sharedES) {
    sharedES.close();
    sharedES = null;
  }
  connected = false;
}

/**
 * Mint a stream ticket from the caller's Bearer token.
 *
 * The SSE URL must not carry the account JWT — URLs leak into proxy logs,
 * monitoring rows and error reports — so the JWT travels in an Authorization
 * header on this one POST, and the short-lived single-use ticket goes in the
 * stream URL. A ticket is consumed by the connection, and a reconnect mints a
 * new one.
 *
 * Returns null when the API refuses the session (401/403): no ticket will ever
 * authenticate, so retrying is pointless until the token itself changes.
 */
async function mintTicket(token: string): Promise<string | null> {
  const res = await fetch(`${API_URL}/api/v1/events/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401 || res.status === 403) {
    // The session itself was refused (expired, revoked, deactivated): no
    // ticket will ever authenticate. Clear it and go to the login screen
    // instead of silently capping retries against a dead session.
    reportAuthExpired();
    return null;
  }
  if (!res.ok) throw new Error(`ticket request failed (${res.status})`);
  const body = await res.json().catch(() => null);
  return body?.data?.ticket ?? null;
}

/** Attach every mounted page's listeners to a freshly created socket. */
function wireSocket(es: EventSource) {
  for (const entry of listenerRegistry) es.addEventListener(entry.event, entry.handler);

  es.onopen = () => {
    connected = true;
    retryCount = 0; // reset on successful connection
  };

  es.onerror = () => {
    connected = false;
    es.close();
    scheduleReconnect();
  };
}

/** Replace the current socket with one opened by a fresh ticket. */
function openSharedES(ticket: string) {
  destroySharedES();
  const es = new EventSource(`${API_URL}/api/v1/events?ticket=${encodeURIComponent(ticket)}`);
  sharedES = es;
  wireSocket(es);
}

/** Wait and try again — unless logged out or out of retries. */
function scheduleReconnect() {
  // Don't retry if the token is gone (logged out)
  if (!localStorage.getItem('token')) {
    sharedES = null;
    return;
  }
  if (retryCount >= MAX_RETRIES) return;

  const delay = backoff(retryCount);
  retryCount++;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    sharedES = null; // force a fresh mint + socket
    void connectSharedES();
  }, delay);
}

let connecting = false;

/** Create (or reuse) the shared EventSource, minting a ticket when needed. */
async function connectSharedES(): Promise<void> {
  const token = localStorage.getItem('token');
  if (!token) {
    destroySharedES();
    sharedToken = null;
    return;
  }

  // Token changed (login / another account) → fresh start
  if (sharedToken !== token) {
    destroySharedES();
    sharedToken = token;
    retryCount = 0;
  }

  // Already open, or connecting → reuse
  if (sharedES && (sharedES.readyState === EventSource.OPEN || sharedES.readyState === EventSource.CONNECTING)) {
    return;
  }

  // Exhausted retries → don't keep hammering the server
  if (retryCount >= MAX_RETRIES) return;

  // One mint at a time
  if (connecting) return;
  connecting = true;
  try {
    const ticket = await mintTicket(token);
    if (!ticket) {
      // The session token itself was refused — every retry would be refused too.
      // Stay stopped until the token changes (a new login resets retryCount).
      destroySharedES();
      retryCount = MAX_RETRIES;
      return;
    }
    openSharedES(ticket);
  } catch {
    // Could not even mint (server unreachable) — treat it as a dropped stream.
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

/** Sync entry point used by the hook; the connection work happens in the background. */
function getSharedES(): EventSource | null {
  void connectSharedES();
  return sharedES;
}

/** Whether the SSE stream is currently connected (exported for polling logic). */
export function isRealtimeConnected(): boolean {
  return connected;
}

/**
 * Real-time data updates without reloading:
 *  1. Listens on a shared Server-Sent Events stream (GET /api/v1/events) and
 *     refetches the page's data the INSTANT the server broadcasts a matching event.
 *  2. Refreshes when the tab regains focus (cheap freshness net).
 *  3. Optional slow silent polling as a fallback — runs regardless of SSE state
 *     to ensure data freshness even when the stream is reconnecting.
 *
 * The shared EventSource reconnects with exponential backoff if the connection
 * drops, capping at MAX_RETRIES before falling back entirely to polling.
 * Pages detach their listeners on unmount (the connection stays open for the
 * session — the browser closes it when the tab unloads).
 */
export function useRealtime(
  events: string[],
  onEvent: (event?: MessageEvent) => void | Promise<void>,
  options: RealtimeOptions = {}
) {
  const fnRef = useRef(onEvent);
  fnRef.current = onEvent;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const busyRef = useRef(false);

  const fireRef = useRef<(e?: MessageEvent) => void>(() => {});
  fireRef.current = (e?: MessageEvent) => {
    if (busyRef.current) return;
    busyRef.current = true;
    Promise.resolve(fnRef.current(e)).finally(() => {
      busyRef.current = false;
    });
  };

  // 0) Chrome widgets publish their refetch so a retry can refresh them —
  //    pages recover by being re-mounted, so they do not register here.
  const chrome = options.chrome === true;
  useEffect(() => {
    if (!chrome) return;
    return registerChromeRefresher(() => fireRef.current());
  }, [chrome]);

  // 1) SSE push — the instant the server says data changed
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    getSharedES(); // open/reuse the connection (may be null while retrying)
    const entries = eventsRef.current.map((event) => ({
      event,
      handler: (e: MessageEvent) => fireRef.current(e),
    }));
    // Subscribing through the registry rather than the socket is what makes the
    // subscription outlive a reconnect.
    entries.forEach(subscribe);
    return () => {
      entries.forEach(unsubscribe);
      // NOTE: intentionally NOT closing the shared connection here — other
      // pages may still be listening. The socket dies with the tab.
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2) Fallback polling — always runs if pollMs > 0.
  //    When SSE is healthy, the fireRef guard (busyRef) prevents double-fires.
  //    When SSE is down, this keeps data fresh.
  const pollMs = options.pollMs || 0;
  useEffect(() => {
    if (pollMs <= 0) return;
    const id = setInterval(() => fireRef.current(), pollMs);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollMs]);

  // 3) Refresh on tab focus / visibility change
  const onFocus = options.onFocus !== false;
  useEffect(() => {
    if (!onFocus) return;
    const handler = () => {
      if (document.visibilityState === 'visible') fireRef.current();
    };
    document.addEventListener('visibilitychange', handler);
    window.addEventListener('focus', handler);
    return () => {
      document.removeEventListener('visibilitychange', handler);
      window.removeEventListener('focus', handler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onFocus]);
}
