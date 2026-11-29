/**
 * The overview's forge spend, in one place (#2017).
 *
 * `OverviewCache` (overview.ts) refetches each forge section on these timings, and the
 * projection below derives its calls-per-hour figures from the same constants, so the
 * projection and the cache cannot drift apart.
 */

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
