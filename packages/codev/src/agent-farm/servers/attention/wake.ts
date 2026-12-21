/**
 * Which changes on the Attention page wake a receiver of Tower's messages, and which ride along (Issue #2448).
 * A riding change has no message of its own: it waits, untold, for the next message a waking one causes, and is
 * told there as its item is then.
 *
 * A change wakes as one of three kinds, each named by the fixed word that starts its line:
 * - `WAITING`: an item filed, or back from ice (Spec 2496), that waits on the person, as it was last compared. One
 *   ruled, closed or put on ice since wakes nobody; putting one on ice always rides;
 * - `WORDS`: a ruling in the person's own words, alone or beside one of the item's listed words;
 * - `ANSWERED`: an answer to a request the person tracks (Spec 2299), which they rely on the Machine Manager to
 *   see, while it stands as last compared: the request still waits on the person, not replied to, set aside
 *   in Tracking or ended since;
 * - `STUCK`: a terminal still stuck {@link STUCK_STILL_MS} after Tower found it. One that clears inside that
 *   time wakes nobody, and until then its item is told in no message, so that it is not told riding and then
 *   missed when it does wake.
 *
 * Each receiver has its own list of the kinds that wake it; a kind not on it rides. Pure: the clock is handed in.
 */

import type { DbAttentionChange } from '../../db/types.js';
import { passed } from '../../utils/passed.js';
import { entryTracked, entryWaits } from './compare.js';
import { stuckDetail, type StuckState } from './snapshot.js';

/** How long a terminal must stay stuck, from when Tower found it, before it wakes anyone. */
export const STUCK_STILL_MS = 2 * 60_000;

/** The kinds of change that can wake a receiver, each with the word that starts its line. */
export const WAKING_WORDS = { waiting: 'WAITING', words: 'WORDS', answered: 'ANSWERED', stuck: 'STUCK' } as const;
export type WakingKind = keyof typeof WAKING_WORDS;
/** The word that starts the line of an item whose changes ride along. */
export const RIDING_WORD = 'ALSO';

/** The kinds that wake the Machine Manager. */
export const MACHINE_MANAGER_WAKING: readonly WakingKind[] = ['waiting', 'words', 'answered', 'stuck'];

/** An untold change, with the state last compared of its item: null once it is gone. */
export type UntoldRow = DbAttentionChange & { state: string | null };
/** An untold change a message may tell now, with the kind it wakes the receiver as, or null when it rides. */
export type WeighedRow = UntoldRow & { wakes: WakingKind | null };

/** The key of the item a change is about: one line of a message. */
export function changedItemKey(change: Pick<DbAttentionChange, 'workspace_path' | 'kind' | 'item_id'>): string {
  return JSON.stringify([change.workspace_path, change.kind, change.item_id]);
}

/** Whether the stuck state this change found has held since: it has not cleared, and no newer start came. */
function stillStuck(change: UntoldRow): boolean {
  return change.state !== null && (JSON.parse(change.state) as StuckState).since <= stuckDetail(change.detail).since;
}

/** The kind a change wakes as at `now`, whoever receives it; `pending` while a stuck one may yet wake; null when it rides. */
function wakingKind(change: UntoldRow, now: number): WakingKind | 'pending' | null {
  if (change.kind === 'item' && (change.what === 'filed' || change.what === 'thawed')) return entryWaits(change.state) ? 'waiting' : null;
  if (change.kind === 'item' && change.what === 'worded') return 'words';
  if (change.kind === 'request' && change.what === 'answered') return entryTracked(change.state) && entryWaits(change.state) ? 'answered' : null;
  if (change.kind === 'stuck' && change.what === 'appeared' && stillStuck(change)) {
    return passed(change.at, STUCK_STILL_MS, now) ? 'stuck' : 'pending';
  }
  return null;
}

/**
 * The untold changes, in order, as a receiver whose list is `waking` weighs them at `now`: those a message may
 * tell, each marked with the kind it wakes as. An item with a stuck change that may yet wake is left out whole.
 */
export function weighChanges(untold: readonly UntoldRow[], waking: readonly WakingKind[], now: number): WeighedRow[] {
  const kinds = untold.map((change) => wakingKind(change, now));
  const pending = new Set(untold.filter((_, i) => kinds[i] === 'pending' && waking.includes('stuck')).map(changedItemKey));
  return untold.flatMap((change, i) => {
    if (pending.has(changedItemKey(change))) return [];
    const kind = kinds[i];
    return [{ ...change, wakes: kind !== null && kind !== 'pending' && waking.includes(kind) ? kind : null }];
  });
}
