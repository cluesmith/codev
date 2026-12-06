/**
 * Spec 2093 (R5): what one session record file adds to the token figures, per 6-minute block, and
 * the interface the reader drives each harness's counter through.
 */

import { blockStartOf } from '../../lib/usage-window.js';

/** Tokens of one kind split: input (cache writes included), cached input read, and output. */
export interface TokenCounts {
  input: number;
  cachedInput: number;
  output: number;
}

export const zeroCounts = (): TokenCounts => ({ input: 0, cachedInput: 0, output: 0 });

export function addCounts(into: TokenCounts, more: TokenCounts): void {
  into.input += more.input;
  into.cachedInput += more.cachedInput;
  into.output += more.output;
}

/**
 * How a complete line counted: `counted`, a usage line of the known shape; `unknown`, a line that is
 * a usage line by its kind (Claude's `assistant`, Codex's `token_count` with `info`) but not of the
 * known shape; `bad`, a line that did not parse; `other`, any other line.
 */
export type LineKind = 'counted' | 'unknown' | 'bad' | 'other';

/** One file's counter: fed its complete lines in order, it keeps the file's per-block sums. */
export interface FileCounter {
  /** The sums of each block inside the window so far, by the block's start. */
  readonly blocks: Map<number, TokenCounts>;
  /** A counted line was older than one before it. */
  readonly orderBroken: boolean;
  /** The first session directory a counted line named; null when none has. */
  readonly lineCwd: string | null;
  line(bytes: Buffer, windowStart: number): LineKind;
  /** Forget what belongs to blocks that have left the window. */
  prune(windowStart: number): void;
}

/** Add `counts` to the block holding `at`. */
export function addToBlock(blocks: Map<number, TokenCounts>, at: number, counts: TokenCounts): void {
  const block = blockStartOf(at);
  const sums = blocks.get(block);
  if (sums) addCounts(sums, counts);
  else blocks.set(block, { ...counts });
}

export function pruneBlocks(blocks: Map<number, unknown>, windowStart: number): void {
  for (const block of [...blocks.keys()]) {
    if (block < windowStart) blocks.delete(block);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A count field: a non-negative finite number; absent reads as 0 when `optional`. */
export function countField(value: unknown, optional: boolean): number | null {
  if (value === undefined && optional) return 0;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A line's `timestamp` in epoch ms; null when it has none that parses. */
export function timestampOf(record: Record<string, unknown>): number | null {
  if (typeof record.timestamp !== 'string') return null;
  const at = Date.parse(record.timestamp);
  return Number.isNaN(at) ? null : at;
}

/** The line parsed as a JSON object; `'bad'` when it does not parse, null when it is not an object. */
export function parseRecord(bytes: Buffer): Record<string, unknown> | 'bad' | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf-8'));
  } catch {
    return 'bad';
  }
  return isRecord(parsed) ? parsed : null;
}
