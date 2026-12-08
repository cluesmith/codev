/**
 * Spec 2045 (R8d): the clock the Machine view's ages are computed against. It ticks every 30 s while
 * anything listens, so "12 min" becomes "13 min" without a read; between ticks `now()` holds still,
 * so a render that reads it twice gets the same time (React's `useSyncExternalStore` needs that).
 */

import type { MachineTimers } from './machineReads.js';

/** Ages are worded to the minute; a tick every half minute keeps them at most that far behind. */
export const AGE_TICK_MS = 30_000;

export interface AgeClock {
  /** The time of the latest tick (epoch ms). */
  now(): number;
  /** Ticks run while at least one listener is subscribed. */
  subscribe(listener: () => void): () => void;
}

export function createAgeClock(deps: { now?: () => number; timers?: MachineTimers } = {}): AgeClock {
  const readClock = deps.now ?? Date.now;
  const timers: MachineTimers = deps.timers ?? {
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  };
  let current = readClock();
  let timer: unknown = null;
  const listeners = new Set<() => void>();

  function schedule() {
    timer = timers.setTimeout(() => {
      current = readClock();
      for (const listener of listeners) listener();
      schedule();
    }, AGE_TICK_MS);
  }

  return {
    now: () => current,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        // Waking after a quiet spell: catch up first, then tick.
        current = readClock();
        schedule();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== null) {
          timers.clearTimeout(timer);
          timer = null;
        }
      };
    },
  };
}
