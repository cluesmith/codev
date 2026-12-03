import { DecisionsView as SharedDecisionsView } from '@cluesmith/codev-workspace-views';
import { dashboardDecisionsHost } from '../lib/decisionsHost.js';

interface DecisionsViewProps {
  isActive: boolean;
  /** Spec 2045 (R10): the item a `?tab=decisions&item=<id>` link named, until it has been brought into view. */
  focusItem?: string | null;
  onFocusItemConsumed?: () => void;
}

/**
 * Spec 1819: the Decisions tab — the shared Decisions view (Spec 1963,
 * @cluesmith/codev-workspace-views) with the dashboard as its host. Stays mounted while the tab
 * exists (App.tsx), so its state — the drafts with it — survives tab switches.
 */
export function DecisionsView({ isActive, focusItem, onFocusItemConsumed }: DecisionsViewProps) {
  return (
    <SharedDecisionsView
      host={dashboardDecisionsHost}
      isActive={isActive}
      focusItem={focusItem}
      onFocusItemConsumed={onFocusItemConsumed}
    />
  );
}
