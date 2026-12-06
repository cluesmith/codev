/**
 * Spec 2093 (R5): Codex's rollouts. Each `token_count` event carries `info.total_token_usage`, the
 * session's cumulative usage, so each one adds to its block the growth since the file's previous
 * one:
 *
 * - input = `input_tokens` − `cached_input_tokens`;
 * - cached input = `cached_input_tokens`;
 * - output = `output_tokens`.
 *
 * A repeated event adds nothing, and a figure that falls adds nothing for that kind. The baseline
 * for a file's first read is the last `token_count` before the window (the reader finds it by
 * reading back from where the seek lands), or zero when there is none, so a session begun days ago
 * counts only its growth inside the window. The session's directory is `session_meta.cwd`, on the
 * file's first line. Only lines that can be `token_count` events are parsed (a text test first).
 */

import {
  addToBlock,
  countField,
  isRecord,
  parseRecord,
  pruneBlocks,
  timestampOf,
  type FileCounter,
  type LineKind,
  type TokenCounts,
} from './counts.js';

/** A `token_count` event's cumulative usage, as the three kinds, and its time. */
export interface CodexTotals {
  at: number;
  totals: TokenCounts;
}

function mayBeTokenCount(bytes: Buffer): boolean {
  return bytes.includes('"token_count"');
}

/** A parsed rollout line's cumulative usage; null when it is not a `token_count` event of the known shape. */
export function codexTotalsOf(record: Record<string, unknown>): CodexTotals | null {
  if (record.type !== 'event_msg' || !isRecord(record.payload)) return null;
  const payload = record.payload;
  if (payload.type !== 'token_count' || !isRecord(payload.info) || !isRecord(payload.info.total_token_usage)) return null;
  const usage = payload.info.total_token_usage;
  const at = timestampOf(record);
  const input = countField(usage.input_tokens, false);
  const cached = countField(usage.cached_input_tokens, true);
  const output = countField(usage.output_tokens, false);
  if (at === null || input === null || cached === null || output === null) return null;
  return { at, totals: { input: Math.max(0, input - cached), cachedInput: cached, output } };
}

/** A line's cumulative usage when it is a `token_count` event of the known shape; null otherwise. */
export function codexTotalsOfLine(bytes: Buffer): CodexTotals | null {
  if (!mayBeTokenCount(bytes)) return null;
  const record = parseRecord(bytes);
  if (record === 'bad' || record === null) return null;
  return codexTotalsOf(record);
}

/** A counted line's time, for the seek; null for any other line. */
export function codexCountedAt(bytes: Buffer): number | null {
  return codexTotalsOfLine(bytes)?.at ?? null;
}

/** `session_meta.cwd` from a rollout's first line; null when it is not one naming a directory. */
export function codexCwdOf(bytes: Buffer): string | null {
  if (!bytes.includes('"session_meta"')) return null;
  const record = parseRecord(bytes);
  if (record === 'bad' || record === null || record.type !== 'session_meta' || !isRecord(record.payload)) return null;
  const cwd = record.payload.cwd;
  return typeof cwd === 'string' && cwd !== '' ? cwd : null;
}

function growth(from: TokenCounts, to: TokenCounts): TokenCounts {
  return {
    input: Math.max(0, to.input - from.input),
    cachedInput: Math.max(0, to.cachedInput - from.cachedInput),
    output: Math.max(0, to.output - from.output),
  };
}

export class CodexCounter implements FileCounter {
  readonly blocks = new Map<number, TokenCounts>();
  orderBroken = false;
  readonly lineCwd = null;
  private lastAt = -Infinity;
  /** The cumulative usage of the file's previous `token_count`: the baseline the next one grows from. */
  private previous: TokenCounts;

  constructor(baseline: TokenCounts | null) {
    this.previous = baseline ?? { input: 0, cachedInput: 0, output: 0 };
  }

  line(bytes: Buffer, windowStart: number): LineKind {
    if (!mayBeTokenCount(bytes)) return 'other';
    const record = parseRecord(bytes);
    if (record === 'bad') return 'bad';
    if (record === null) return 'other';
    const event = codexTotalsOf(record);
    if (event === null) {
      // A token_count event before any usage (`info` null: rate limits only) is not a usage line.
      const payload = isRecord(record.payload) ? record.payload : null;
      return payload?.type === 'token_count' && payload.info != null ? 'unknown' : 'other';
    }
    if (event.at < this.lastAt) this.orderBroken = true;
    else this.lastAt = event.at;
    const added = growth(this.previous, event.totals);
    // A figure that fell is the new baseline for that kind.
    this.previous = event.totals;
    if (event.at >= windowStart) addToBlock(this.blocks, event.at, added);
    return 'counted';
  }

  prune(windowStart: number): void {
    pruneBlocks(this.blocks, windowStart);
  }
}
