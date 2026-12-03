import type { SiteManagerState } from '@cluesmith/codev-types';

/**
 * The Site Manager's state as the pane last learned it (Spec 2041): from the landing page's
 * status poll (`codevSiteManagerPane.update`), or from the answer to its Start (Spec 2045 R16: the
 * pane's one control). null until the first of those arrives.
 */
export interface SiteManagerStore {
  get(): SiteManagerState | null;
  set(state: SiteManagerState | null): void;
  subscribe(listener: () => void): () => void;
}

export function createSiteManagerStore(): SiteManagerStore {
  let current: SiteManagerState | null = null;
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
