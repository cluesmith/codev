/**
 * Spec 2414, SC4: the `early` session of the measurements, `results/records.json` in
 * `codev/experiments/2414-codex-input-measurements/`. Two turns, each stopped by Esc 134 ms and 31 ms after
 * its Enter, before Codex recorded the prompt: each turn's record is a `task_started`, Codex's own developer
 * message, and `turn_aborted`, with no user message.
 *
 * {@link EARLY_TIMELINE} is the session's timeline as captured (each line's kind, ms from the record's first
 * line). {@link earlyEntries} is what Tower's allowlist gives of it for a legacy record: `session_meta`,
 * `task_started`, `thread_settings_applied` and the developer message are dropped, and each
 * `turn_aborted` interrupt becomes an `interrupted` marker. {@link earlyTurnStarts} is when each turn began,
 * the record's `task_started`, which stands for the reporter's turn start (both on the agent's machine).
 */

import type { ConversationEntry } from '@cluesmith/codev-types';

export interface TimelineLine {
  at: number;
  type: string;
  kind?: string;
  turn?: string;
  role?: string;
  reason?: string;
}

export const EARLY_TIMELINE: readonly TimelineLine[] = [
  { at: 0, type: 'session_meta' },
  { at: 1, type: 'event_msg', kind: 'task_started', turn: 'turn 1' },
  { at: 358, type: 'response_item', kind: 'message', role: 'developer' },
  { at: 359, type: 'event_msg', kind: 'turn_aborted', turn: 'turn 1', reason: 'interrupted' },
  { at: 2323, type: 'event_msg', kind: 'thread_settings_applied' },
  { at: 2325, type: 'event_msg', kind: 'task_started', turn: 'turn 2' },
  { at: 2544, type: 'response_item', kind: 'message', role: 'developer' },
  { at: 2545, type: 'event_msg', kind: 'turn_aborted', turn: 'turn 2', reason: 'interrupted' },
];

/** When the record's first line was written, in these tests (the capture keeps only the offsets from it). */
export const EARLY_START = Date.parse('2026-12-16T10:01:00.000Z');

const turnAborted = (line: TimelineLine) => line.type === 'event_msg' && line.kind === 'turn_aborted' && line.reason === 'interrupted';

/**
 * The session's entries, as Tower sends them, for the record begun at `start`. The line's index stands for
 * its byte offset in the entry's id, which the timeline does not keep.
 */
export function earlyEntries(start = EARLY_START): ConversationEntry[] {
  return EARLY_TIMELINE.flatMap((line, index): ConversationEntry[] =>
    turnAborted(line) ? [{ uuid: `codex:${index}`, timestamp: new Date(start + line.at).toISOString(), type: 'system', subtype: 'interrupted' }] : []);
}

/** When each turn began (epoch ms), for the record begun at `start`. */
export function earlyTurnStarts(start = EARLY_START): number[] {
  return EARLY_TIMELINE.flatMap(line => (line.type === 'event_msg' && line.kind === 'task_started' ? [start + line.at] : []));
}
