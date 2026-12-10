/**
 * The overview's forge spend, in one dependency-free place (Spec 1647).
 *
 * `OverviewCache` reads its refresh cadence from here, and `codev doctor`
 * projects the hourly cost from the same numbers, so the projection cannot
 * drift from what the cache actually does.
 */

/** Open lists: what porch/VS Code invalidation refreshes. */
export const LIST_TTL_MS = 180_000;
/** The two 24 h searches: invalidation never touches these. */
export const SEARCH_TTL_MS = 600_000;
/** GitHub identity is session-stable. */
export const USER_TTL_MS = 3_600_000;
/** A list refetches at most once per minute per workspace because of invalidation. */
export const INVALIDATE_DEBOUNCE_MS = 60_000;
/**
 * Spec 1229: how long the overview holds an `open` answer from `pr-view` (a builder's PR outside
 * the open list). Well inside the recently-merged list's 24 h window, so a merge during the hold
 * is caught by that list; past the hold the PR is read again, so a merge the list never showed
 * (no overview build for a day, or the list failing) cannot leave the gate waiting for good.
 */
export const OPEN_PR_STATE_TTL_MS = 3_600_000;

/** The four concepts `overview-bundle`'s two halves replace. */
export const OVERVIEW_CONSTITUENTS = ['pr-list', 'issue-list', 'recently-closed', 'recently-merged'] as const;
export type OverviewConstituent = (typeof OVERVIEW_CONSTITUENTS)[number];

/** The constituents that are open lists; the other two are the 24 h searches. */
const OPEN_LISTS: ReadonlySet<OverviewConstituent> = new Set(['pr-list', 'issue-list']);

/** Why a workspace's overview makes the four per-section calls. */
export type FourCallCause =
  /** The project overrides or disables at least one constituent. */
  | { kind: 'constituents'; overridden: OverviewConstituent[]; disabled: OverviewConstituent[] }
  /** The project sets `overview-bundle` to null. */
  | { kind: 'bundle-disabled' }
  /** The provider's preset disables `overview-bundle`. */
  | { kind: 'preset-disabled'; provider: string };

/**
 * How a workspace's overview fetches, decided from configuration alone.
 *
 * `bypassed` is non-empty only when the project overrides `overview-bundle`
 * itself: it lists the constituent overrides and disables that the bundle then
 * hides. `runnable` lists the constituents that resolve to a command.
 */
export type OverviewPlan =
  | { mode: 'bundled'; bypassed: Array<{ concept: OverviewConstituent; how: 'overridden' | 'disabled' }> }
  | { mode: 'four-call'; cause: FourCallCause; runnable: OverviewConstituent[] };

export interface HourlyForgeCalls {
  /** Nothing invalidates the overview. */
  idle: number;
  /** Invalidation arrives constantly, so every list refetches once per debounce window. */
  churn: number;
}

const HOUR_MS = 3_600_000;

/**
 * Forge calls (concept invocations) per hour for one watched workspace.
 * `user-identity` is excluded: it is hourly and independent of the mode.
 * Bundled, the open-lists half refreshes as a list and the searches half as a
 * search: 26 calls idle (46 GraphQL points on GitHub, at 2 and 1 a call), 66
 * under constant invalidation (126 points).
 */
export function projectHourlyForgeCalls(plan: OverviewPlan): HourlyForgeCalls {
  const list: HourlyForgeCalls = { idle: HOUR_MS / LIST_TTL_MS, churn: HOUR_MS / INVALIDATE_DEBOUNCE_MS };
  const search = HOUR_MS / SEARCH_TTL_MS;
  if (plan.mode === 'bundled') return { idle: list.idle + search, churn: list.churn + search };
  return plan.runnable.reduce<HourlyForgeCalls>(
    (total, concept) => OPEN_LISTS.has(concept)
      ? { idle: total.idle + list.idle, churn: total.churn + list.churn }
      : { idle: total.idle + search, churn: total.churn + search },
    { idle: 0, churn: 0 },
  );
}

/**
 * Spec 1229 (S3): the overview's other forge spend, beyond the lists. A builder's PR in neither
 * the open list nor the recently-merged list costs one `pr-view`. A merged answer is held for the
 * life of the Tower process, a closed one until it is open again, an open one for
 * `OPEN_PR_STATE_TTL_MS`; a failed read is retried after a list period. It is bounded by the live
 * builders' PRs, so it is stated beside the hourly figures rather than counted in them.
 */
export function describePrViewBound(): string {
  return `plus at most one pr-view per builder PR outside those lists, once per Tower run, or hourly while it reads open (a failed read retries after ${LIST_TTL_MS / 60_000} min)`;
}
