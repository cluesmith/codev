import type { MachineManagerState } from '@cluesmith/codev-types';

/**
 * The Machine Manager's state as the pane last learned it (Spec 2041): from the landing page's
 * status poll (`codevMachineManagerPane.update`), or from the answer to its Start (Spec 2045 R16: the
 * pane's one control). null until the first of those arrives.
 */
export interface MachineManagerStore {
  get(): MachineManagerState | null;
  set(state: MachineManagerState | null): void;
  subscribe(listener: () => void): () => void;
}

export function createMachineManagerStore(): MachineManagerStore {
  let current: MachineManagerState | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(state) {
      current = state;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
