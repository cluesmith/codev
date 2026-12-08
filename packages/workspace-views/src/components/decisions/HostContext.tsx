import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { DecisionsViewHost } from '../../host.js';

/** The view's host, for the markdown it renders at every depth (bodies, answers, `## Ruled`). */
const HostContext = createContext<DecisionsViewHost | null>(null);

/**
 * Spec 2045: provides the host to every Decisions piece below it. The Decisions view wraps itself
 * in one; a page that shows a `DecisionCard` on its own (the Tower page's Machine list) wraps each
 * workspace's cards in one carrying that workspace's host.
 */
export function DecisionsHostProvider({ host, children }: { host: DecisionsViewHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useHost(): DecisionsViewHost {
  const host = useContext(HostContext);
  if (!host) throw new Error('DecisionsView markdown rendered outside its host');
  return host;
}
