import { Fragment, type ReactNode } from 'react';
import type { DecisionsFileProblem } from '@cluesmith/codev-types';

const FIXED_TEXT: Record<Exclude<DecisionsFileProblem, 'items-outside-open'>, ReactNode> = {
  'open-missing': <>This file has no <code>## Open</code> section, so there is nothing to rule on.</>,
  'open-multiple': <>This file has more than one <code>## Open</code> section. Every item is read-only until there is one.</>,
  'ruled-multiple': <>This file has more than one <code>## Ruled</code> section; only the first is read.</>,
};

/**
 * What the Decisions tab says about a file-level problem, in its own words. Spec 2045: exported so
 * the Tower page's Machine list, which shows each workspace's file problems as one line, says exactly
 * what the tab says rather than a copy of it. `outsideOpen` is the document's own (Issue #2437): the
 * ids of the items the file holds outside `## Open`, which the tab does not show.
 */
export function decisionsFileProblemText(problem: DecisionsFileProblem, outsideOpen: readonly string[] = []): ReactNode {
  if (problem !== 'items-outside-open') return FIXED_TEXT[problem];
  if (outsideOpen.length === 0) return <>This file has items outside <code>## Open</code>, not shown here.</>;
  const ids = outsideOpen.map((id, k) => <Fragment key={k}>{k > 0 && ', '}<code>{id}</code></Fragment>);
  const count = outsideOpen.length === 1 ? '1 item' : `${outsideOpen.length} items`;
  return <>This file has {count} outside <code>## Open</code>, not shown here: {ids}.</>;
}
