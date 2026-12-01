/**
 * Coalesce agent-state changes into `overview-changed` notifications (Spec 1595, Issue #2036).
 *
 * Each `overview-changed` makes every connected surface refetch the overview, and serving
 * those refetches is synchronous work on Tower's event loop that stalls every relayed
 * terminal (Issue #2036 measured about 200 ms per event). So changes travel on two lanes,
 * collapsed per workspace:
 *
 * - **Transitions** (activity, background work, needs-input detail, liveness): one
 *   notification at the trailing edge of `AGENT_STATE_BROADCAST_DELAY_MS`, well inside the
 *   5-second visibility budget (SC1).
 * - **Timestamp-only** changes (a tool call while already `working` moves only the served
 *   `activityAt`, about one per tool call): at most one notification per
 *   `AGENT_STATE_TIMESTAMP_BROADCAST_MS`. A client's `activityAt` is therefore never more than
 *   that window plus the transition delay behind Tower's.
 *
 * A transition notification for a workspace cancels its pending timestamp notification: the
 * refetch the transition triggers already carries the latest `activityAt`.
 */

import type { AgentStateChange } from './store.js';

/** The coalescing window for transitions, in milliseconds. */
export const AGENT_STATE_BROADCAST_DELAY_MS = 500;

/**
 * The window for timestamp-only changes, in milliseconds: the freshness bound of a client's
 * `activityAt` while an agent keeps working without changing state (Issue #2036).
 */
export const AGENT_STATE_TIMESTAMP_BROADCAST_MS = 30_000;

export interface CoalesceDelays {
  transitionMs: number;
  timestampMs: number;
}

const DEFAULT_DELAYS: CoalesceDelays = {
  transitionMs: AGENT_STATE_BROADCAST_DELAY_MS,
  timestampMs: AGENT_STATE_TIMESTAMP_BROADCAST_MS,
};

/**
 * A change listener that calls `notify(workspacePath)` once per workspace per burst: a
 * transition `transitionMs` after the first transition in its burst, a timestamp-only change
 * `timestampMs` after the first such change unless a transition notifies first. Changes
 * arriving inside a pending window ride it.
 */
export function coalesceAgentStateChanges(
  notify: (workspacePath: string) => void,
  delays: Partial<CoalesceDelays> = {},
): (change: AgentStateChange) => void {
  const { transitionMs, timestampMs } = { ...DEFAULT_DELAYS, ...delays };
  const pendingTransitions = new Set<string>();
  const pendingTimestamps = new Map<string, ReturnType<typeof setTimeout>>();

  const cancelTimestamp = (workspacePath: string): void => {
    const timer = pendingTimestamps.get(workspacePath);
    if (timer === undefined) return;
    clearTimeout(timer);
    pendingTimestamps.delete(workspacePath);
  };

  return (change: AgentStateChange) => {
    const workspacePath = change.workspacePath;
    if (change.timestampOnly === true) {
      if (pendingTransitions.has(workspacePath) || pendingTimestamps.has(workspacePath)) return;
      const timer = setTimeout(() => {
        pendingTimestamps.delete(workspacePath);
        notify(workspacePath);
      }, timestampMs);
      timer.unref();
      pendingTimestamps.set(workspacePath, timer);
      return;
    }
    if (pendingTransitions.has(workspacePath)) return;
    pendingTransitions.add(workspacePath);
    const timer = setTimeout(() => {
      pendingTransitions.delete(workspacePath);
      cancelTimestamp(workspacePath);
      notify(workspacePath);
    }, transitionMs);
    timer.unref();
  };
}
