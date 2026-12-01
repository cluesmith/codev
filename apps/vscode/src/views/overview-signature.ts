import type { OverviewData } from '@cluesmith/codev-types';
import { architectAttentionState } from '@cluesmith/codev-sdk/builder-helpers';
import { classifyBuilderRow } from './builder-row.js';

/**
 * Overview fields that move on almost every fetch without changing what a view renders
 * directly (Issue #2036): `idleMs` is computed against Tower's clock on every request,
 * `lastDataAt` moves on each PTY output frame, and an agent state's `activityAt` on each
 * accepted lifecycle report. A whole-payload comparison that included them would never match.
 */
const VOLATILE_FIELDS: ReadonlySet<string> = new Set(['idleMs', 'lastDataAt', 'activityAt']);

/**
 * The part of an overview a redraw depends on, as a comparable string. Two overviews with the
 * same signature render the same rows, so a cache can skip its change event when a refetch
 * returns an equal signature.
 *
 * It is the payload without the volatile fields, plus the rendered attention state of every
 * builder and architect evaluated at `now`, through the same classifiers the rows use. The
 * volatile timestamps feed those states (5 min of PTY silence reads `working` as waiting, a
 * stale `working` reads as idle, the background-work bound), and an agent without a lifecycle
 * reporter changes state through `lastDataAt` alone, so the classified state is what carries
 * their effect. The states are discrete, so they add no per-request churn.
 *
 * What it does not carry is the minute-granular elapsed text derived from those timestamps;
 * callers bound that with a periodic fire.
 */
export function overviewSignature(data: OverviewData, now: number): string {
  const builderStates = (data.builders ?? []).map(b => classifyBuilderRow(b, now));
  const architectStates = (data.architects ?? []).map(a => architectAttentionState(a, now));
  const payload = JSON.stringify(data, (key, value: unknown) => {
    if (VOLATILE_FIELDS.has(key)) { return undefined; }
    return value;
  });
  return JSON.stringify([builderStates, architectStates]) + payload;
}
