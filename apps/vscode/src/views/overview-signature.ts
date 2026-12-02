import type { OverviewData } from '@cluesmith/codev-types';
import {
  architectAttentionState,
  deriveAttention,
  formatAge,
  OVERVIEW_VOLATILE_FIELDS,
} from '@cluesmith/codev-sdk/builder-helpers';
import { builderRowLabel, classifyBuilderRow } from './builder-row.js';

/** Overview fields that move on almost every fetch (the sdk's `OVERVIEW_VOLATILE_FIELDS`). */
const VOLATILE_FIELDS: ReadonlySet<string> = new Set(OVERVIEW_VOLATILE_FIELDS);

/**
 * The part of an overview a redraw depends on, as a comparable string. Two overviews with the
 * same signature render the same rows, so a cache can skip its change event when a refetch
 * returns an equal signature.
 *
 * It is the payload without the volatile fields, plus what the rows render from those fields,
 * evaluated at `now`:
 * - each builder's row label through the row's own classifier and label helper: the attention
 *   state (5 min of PTY silence reads `working` as waiting, a stale `working` reads as idle) and
 *   the `[elapsed]` badge, which is minute-granular, then hourly, then daily;
 * - each architect's classified state;
 * - the ages the attention summaries show (gate and wait ages, `formatAge`).
 *
 * An agent without a lifecycle reporter changes state through `lastDataAt` alone, so this is what
 * carries the volatile fields' effect. It changes only when displayed text would, so a redraw
 * happens when, and only when, something on screen changes (Issue #2036).
 */
export function overviewSignature(data: OverviewData, now: number): string {
  const builderLabels = (data.builders ?? []).map(b => builderRowLabel(b, classifyBuilderRow(b, now), now, ''));
  const architectStates = (data.architects ?? []).map(a => architectAttentionState(a, now));
  const attention = deriveAttention(data, now);
  const ages = [
    ...attention.pendingGates.map(g => formatAge(g.since, now)),
    ...attention.waiting.map(w => formatAge(w.since, now)),
    ...attention.architects.map(a => formatAge(a.since, now)),
  ];
  const payload = JSON.stringify(data, (key, value: unknown) => {
    if (VOLATILE_FIELDS.has(key)) { return undefined; }
    return value;
  });
  return JSON.stringify([builderLabels, architectStates, ages]) + payload;
}
