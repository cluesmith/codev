import { useMemo } from 'react';
import type { StuckTerminal } from '@cluesmith/codev-types';
import { DecisionsView as SharedDecisionsView } from '@cluesmith/codev-workspace-views';
import type { DecisionsViewHost } from '@cluesmith/codev-workspace-views';
import { dashboardDecisionsHost } from '../lib/decisionsHost.js';

interface DecisionsViewProps {
  isActive: boolean;
  workspaceName?: string;
  /** Spec 2045 (R10): the item a `?tab=decisions&item=<id>` link named, until it has been brought into view. */
  focusItem?: string | null;
  onFocusItemConsumed?: () => void;
  /** Spec 2294: a stuck terminal's Open: shows its tab on this page. Pass the same function on every render. */
  onOpenSession: (terminal: StuckTerminal) => void;
}

/**
 * Spec 1819: the Decisions tab — the shared Decisions view (Spec 1963,
 * @cluesmith/codev-workspace-views) with the dashboard as its host. Stays mounted while the tab
 * exists (App.tsx), so its state — the drafts with it — survives tab switches.
 */
export function DecisionsView({ isActive, workspaceName, focusItem, onFocusItemConsumed, onOpenSession }: DecisionsViewProps) {
  // One host object for as long as Open's target is the same: the view keys its effects on the host.
  const host = useMemo<DecisionsViewHost>(() => ({ ...dashboardDecisionsHost, openSession: onOpenSession }), [onOpenSession]);
  return (
    <SharedDecisionsView
      host={host}
      isActive={isActive}
      workspaceName={workspaceName}
      focusItem={focusItem}
      onFocusItemConsumed={onFocusItemConsumed}
    />
  );
}
