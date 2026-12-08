import type { ReactNode } from 'react';
import type { DecisionsFileProblem } from '@cluesmith/codev-types';

/**
 * What the Decisions tab says about a file-level problem, in its own words. Spec 2045: exported so
 * the Tower page's Machine list, which shows each workspace's file problems as one line, says exactly
 * what the tab says rather than a copy of it.
 */
export const DECISIONS_FILE_PROBLEM_TEXT: Record<DecisionsFileProblem, ReactNode> = {
  'open-missing': <>This file has no <code>## Open</code> section, so there is nothing to rule on.</>,
  'open-multiple': <>This file has more than one <code>## Open</code> section. Every item is read-only until there is one.</>,
  'ruled-multiple': <>This file has more than one <code>## Ruled</code> section; only the first is read.</>,
};
