/**
 * The overview's forge spend, in one place (#2017).
 *
 * `OverviewCache` (overview.ts) refetches each forge section on these timings, and the
 * projection below derives its calls-per-hour figures from the same constants, so the
 * projection and the cache cannot drift apart.
 */

import { resolveForgeBackend, type OverviewPath } from '../../lib/forge.js';
import { budgetKeyFor } from '../../lib/forge-rate-limit.js';
import { overviewPath } from '../../lib/github.js';

/** Open lists (and the bundle, which carries them): what porch/VS Code invalidation refreshes. */
export const LIST_TTL_MS = 180_000;
/** The two 24 h searches on the four-call path: invalidation never touches these. */
export const SEARCH_TTL_MS = 600_000;
/** GitHub identity is session-stable. */
export const USER_TTL_MS = 3_600_000;
/** A list refetches at most once per minute per workspace because of invalidation. */
export const INVALIDATE_DEBOUNCE_MS = 60_000;
/**
 * The bundle asks for the oldest open-issue slice unless the previous successful bundle
 * reported this many open issues or fewer: the newest slice (100) already holds them all.
 */
export const OLDEST_SLICE_THRESHOLD = 100;

// =============================================================================
// Spend projection
// =============================================================================

/** Forge calls per hour for one watched workspace on one budget: steady state and ceiling. */
export interface HourlySpendRow {
  /** Rate-limit budget key, as `budgetKeyFor` names it (`gh`, `gh:rest`, `linear`, …). */
  budget: string;
  /** Calls per hour with no invalidation: every cached section refetched on its TTL. */
  floor: number;
  /** Calls per hour under constant invalidation: lists refetched once per debounce window. */
  ceiling: number;
}

type FourCallConcept = 'pr-list' | 'issue-list' | 'recently-closed' | 'recently-merged' | 'user-identity';

/**
 * What the overview fetches for a workspace, with each fetch's budget (`null` = disabled).
 * The bundle path is one list fetch plus identity; the four-call path is two lists, two
 * searches and identity.
 */
export type OverviewSpendPlan =
  | { mode: 'bundle'; bundleBudget: string | null; identityBudget: string | null }
  | { mode: 'four-calls'; budgets: Record<FourCallConcept, string | null> };

const HOUR_MS = 3_600_000;
/** A list (or the bundle): refetched on its TTL, or once per debounce window when invalidated. */
const LIST_RATE = { floor: HOUR_MS / LIST_TTL_MS, ceiling: HOUR_MS / INVALIDATE_DEBOUNCE_MS };
/** A 24 h search: invalidation never touches it. */
const SEARCH_RATE = { floor: HOUR_MS / SEARCH_TTL_MS, ceiling: HOUR_MS / SEARCH_TTL_MS };
const IDENTITY_RATE = { floor: HOUR_MS / USER_TTL_MS, ceiling: HOUR_MS / USER_TTL_MS };

/**
 * Project the overview's forge calls per hour for one watched workspace, per budget. Rows are
 * merged by budget and sorted by name; disabled fetches are left out. Calls, not GraphQL
 * points: a call's point cost depends on the query and the repository.
 */
export function projectHourlyForgeCalls(plan: OverviewSpendPlan): HourlySpendRow[] {
  const fetches: Array<[string | null, { floor: number; ceiling: number }]> = plan.mode === 'bundle'
    ? [[plan.bundleBudget, LIST_RATE], [plan.identityBudget, IDENTITY_RATE]]
    : [
        [plan.budgets['pr-list'], LIST_RATE],
        [plan.budgets['issue-list'], LIST_RATE],
        [plan.budgets['recently-closed'], SEARCH_RATE],
        [plan.budgets['recently-merged'], SEARCH_RATE],
        [plan.budgets['user-identity'], IDENTITY_RATE],
      ];
  const rows = new Map<string, HourlySpendRow>();
  for (const [budget, rate] of fetches) {
    if (budget === null) continue;
    const row = rows.get(budget) ?? { budget, floor: 0, ceiling: 0 };
    row.floor += rate.floor;
    row.ceiling += rate.ceiling;
    rows.set(budget, row);
  }
  return [...rows.values()].sort((a, b) => (a.budget < b.budget ? -1 : a.budget > b.budget ? 1 : 0));
}

/** The overview path a workspace takes, and its projected forge calls per hour per budget. */
export function overviewSpendFor(workspaceRoot: string): { path: OverviewPath; rows: HourlySpendRow[] } {
  const path = overviewPath(workspaceRoot);
  const budget = (concept: string): string | null => {
    const backend = resolveForgeBackend(concept, { cwd: workspaceRoot });
    return backend === null ? null : budgetKeyFor(backend, concept);
  };
  const plan: OverviewSpendPlan = path.mode === 'bundle'
    ? { mode: 'bundle', bundleBudget: budget('overview-bundle'), identityBudget: budget('user-identity') }
    : {
        mode: 'four-calls',
        budgets: {
          'pr-list': budget('pr-list'),
          'issue-list': budget('issue-list'),
          'recently-closed': budget('recently-closed'),
          'recently-merged': budget('recently-merged'),
          'user-identity': budget('user-identity'),
        },
      };
  return { path, rows: projectHourlyForgeCalls(plan) };
}
