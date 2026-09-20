'use client';

import { useEffect, useRef } from 'react';
import { registerChromeRefresher } from './apiStatus';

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

/** Create (or reuse) the shared EventSource with retry logic. */
function getSharedES(): EventSource | null {
  const token = localStorage.getItem('token');
  if (!token) return null;

  // Token changed → fresh start
  if (sharedToken !== token) {
    destroySharedES();
    sharedToken = token;
    retryCount = 0;
  }

  // Already open and healthy → reuse
  if (sharedES && sharedES.readyState === EventSource.OPEN) {
    return sharedES;
  }

  // Already connecting (READY_STATE = 0) → don't duplicate
  if (sharedES && sharedES.readyState === EventSource.CONNECTING) {
    return sharedES;
  }

  // Exhausted retries → don't keep hammering the server
  if (retryCount >= MAX_RETRIES) {
    return null;
  }

  // Clean up any dead socket
  destroySharedES();
  sharedToken = token;

  const es = new EventSource(`${API_URL}/api/v1/events?token=${encodeURIComponent(token)}`);
  sharedES = es;

  // Carry every page's subscriptions onto the fresh socket, so a reconnect
  // restores push for pages that are already mounted and will never re-run
  // their subscribe effect.
  for (const entry of listenerRegistry) es.addEventListener(entry.event, entry.handler);

  es.onopen = () => {
    connected = true;
    retryCount = 0; // reset on successful connection
  };

  es.onerror = () => {
    connected = false;
    es.close();

    // Don't retry if token is gone (logged out)
    if (!localStorage.getItem('token')) {
      sharedES = null;
      return;
    }

    if (retryCount < MAX_RETRIES) {
      const delay = backoff(retryCount);
      retryCount++;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        // Force a fresh connection attempt
        sharedES = null;
        getSharedES();
      }, delay);
    }
  };

  return es;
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
