import { useEffect } from 'react';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { getSSEEventsUrl, getWebKey } from '../lib/api.js';

/** What a listener learns about the frame beside its payload. */
export interface SSEFrameInfo {
  /** The frame came on a connection that followed an earlier one on this page: a reconnect. */
  reconnected: boolean;
}

/**
 * Called on every `data:` frame with its parsed payload (Spec 2136: the conversation view's setting
 * hook reads `conversation-view-setting` and `connected`), and with neither when the tab becomes
 * visible again. A frame whose data is not JSON gives no payload. Most listeners ignore both.
 */
type Listener = (payload?: unknown, info?: SSEFrameInfo) => void;

// Singleton SSE connection shared across all hooks in this tab.
//
// WHY fetch+ReadableStream instead of EventSource: the browser `EventSource`
// cannot set request headers, so it cannot carry the `codev-tower-key` header the
// Tower API now requires (advisory GHSA-xvjp-7748-v88v). A `fetch` streamed
// through a `ReadableStream` sends the header and parses the same `data: {...}`
// SSE wire format.
//
// WHY a singleton: browsers enforce a 6-connection-per-origin limit for
// HTTP/1.1. Each stream holds one persistent connection; without sharing, every
// hook that calls useSSE() would open its own, exhausting the limit and blocking
// other requests (fetch, WebSocket upgrades).
//
// VISIBILITY: when the tab is hidden the connection is aborted to free the slot;
// on re-focus it reconnects and fires a refresh so the UI catches up.
//
// NOTE: each browser tab gets its own module scope, so each open dashboard tab
// has one independent connection.
const listeners = new Set<Listener>();
let controller: AbortController | null = null;
/** How many connections this page has had answered: more than one means a reconnect. */
let connectionsMade = 0;
let visibilityListenerInstalled = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function notify(payload?: unknown, info?: SSEFrameInfo): void {
  for (const fn of listeners) fn(payload, info);
}

/** A frame's `data:` lines, joined as the SSE format joins them, parsed; undefined when not JSON. */
function framePayload(frame: string): unknown {
  const data = frame
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(line.startsWith('data: ') ? 6 : 5))
    .join('\n');
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return undefined;
  }
}

function connect(): void {
  if (controller || typeof fetch === 'undefined') return;
  if (typeof document !== 'undefined' && document.hidden) return;
  const ctrl = new AbortController();
  controller = ctrl;
  streamEvents(ctrl);
}

async function streamEvents(ctrl: AbortController): Promise<void> {
  const headers: Record<string, string> = {};
  const key = getWebKey();
  if (key) headers[TOWER_KEY_HEADER] = key;

  try {
    const response = await fetch(getSSEEventsUrl(), { headers, signal: ctrl.signal });
    if (!response.ok || !response.body) {
      // Non-200 (e.g. 401 without a key, or 503 at capacity) does not stream —
      // schedule a manual retry with jitter.
      if (controller === ctrl) {
        disconnect();
        scheduleReconnect();
      }
      return;
    }

    connectionsMade += 1;
    const info: SSEFrameInfo = { reconnected: connectionsMade > 1 };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // SSE frames are separated by a blank line; keep any partial trailing frame.
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';
      for (const frame of frames) {
        if (/^data:/m.test(frame)) notify(framePayload(frame), info);
      }
    }
  } catch {
    // Aborted (disconnect) or a network error — fall through to reconnect below.
  }

  // The stream ended or errored; if this is still the live connection, retry.
  if (controller === ctrl) {
    disconnect();
    scheduleReconnect();
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer || listeners.size === 0) return;
  const jitter = 2000 + Math.floor(Math.random() * 3000); // 2-5s
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, jitter);
}

function disconnect(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (controller) {
    controller.abort();
    controller = null;
  }
}

function handleVisibilityChange(): void {
  if (document.hidden) {
    disconnect();
  } else if (listeners.size > 0) {
    connect();
    // Notify listeners so the UI refreshes after being backgrounded.
    notify();
  }
}

function installVisibilityListener(): void {
  if (visibilityListenerInstalled || typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', handleVisibilityChange);
  visibilityListenerInstalled = true;
}

/**
 * Subscribe to SSE events from Tower. The callback fires on every SSE message
 * (including the initial "connected" event sent after reconnection), with the
 * message's parsed payload and whether its connection is a reconnect. Multiple
 * hooks share one streamed connection. Automatically disconnects when the tab
 * is hidden and reconnects on focus.
 */
export function useSSE(onEvent: Listener): void {
  useEffect(() => {
    listeners.add(onEvent);
    installVisibilityListener();
    connect();
    return () => {
      listeners.delete(onEvent);
      if (listeners.size === 0) {
        disconnect();
      }
    };
  }, [onEvent]);
}
