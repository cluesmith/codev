/**
 * Spec 2294: the page's requests to show the Machine Manager in the pane, as a count of those made: the
 * pane acts on each once. Kept outside React, as the page can ask before the pane has drawn.
 */
export interface ManagerRequests {
  ask(): void;
  get(): number;
  subscribe(listener: () => void): () => void;
}

export function createManagerRequests(): ManagerRequests {
  let made = 0;
  const listeners = new Set<() => void>();
  return {
    ask() {
      made += 1;
      for (const listener of listeners) listener();
    },
    get: () => made,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
