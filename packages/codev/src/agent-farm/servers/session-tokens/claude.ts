/**
 * Spec 2093 (R5): Claude Code's transcripts. Each `assistant` line carries its API message's
 * `message.id` and `message.usage`; one message spans several lines that repeat the same usage, so
 * a message counts once, in the block of its first line inside the window:
 *
 * - input = `input_tokens` + `cache_creation_input_tokens`;
 * - cached input = `cache_read_input_tokens`;
 * - output = `output_tokens`.
 *
 * The ids counted are kept with their block and forgotten when that block leaves the window, so an
 * id repeated across a block boundary counts once and the set never outgrows the window. Only lines
 * that can carry usage are parsed (a text test first).
 */

import { blockStartOf } from '../../lib/usage-window.js';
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

/** An assistant line's usage: its message, its time, and its counts. */
export interface ClaudeUsage {
  id: string;
  at: number;
  counts: TokenCounts;
  cwd: string | null;
}

/** The cheap test: only a line naming `"assistant"` (a JSON string, not text inside one) can be an assistant line. */
function mayCarryUsage(bytes: Buffer): boolean {
  return bytes.includes('"assistant"');
}

/** The usage of a parsed transcript line; null when it is not an assistant line of the known shape. */
export function claudeUsageOf(record: Record<string, unknown>): ClaudeUsage | null {
  if (record.type !== 'assistant' || !isRecord(record.message)) return null;
  const { id, usage } = record.message;
  if (typeof id !== 'string' || id === '' || !isRecord(usage)) return null;
  const at = timestampOf(record);
  const input = countField(usage.input_tokens, false);
  const output = countField(usage.output_tokens, false);
  const cacheWrite = countField(usage.cache_creation_input_tokens, true);
  const cacheRead = countField(usage.cache_read_input_tokens, true);
  if (at === null || input === null || output === null || cacheWrite === null || cacheRead === null) return null;
  return {
    id,
    at,
    counts: { input: input + cacheWrite, cachedInput: cacheRead, output },
    cwd: typeof record.cwd === 'string' && record.cwd !== '' ? record.cwd : null,
  };
}

/** A counted line's time, for the seek; null for any other line. */
export function claudeCountedAt(bytes: Buffer): number | null {
  if (!mayCarryUsage(bytes)) return null;
  const record = parseRecord(bytes);
  if (record === 'bad' || record === null) return null;
  return claudeUsageOf(record)?.at ?? null;
}

/** A transcript line's `cwd`, for the file's head; null when it names none. */
export function claudeCwdOf(bytes: Buffer): string | null {
  if (!bytes.includes('"cwd"')) return null;
  const record = parseRecord(bytes);
  if (record === 'bad' || record === null) return null;
  return typeof record.cwd === 'string' && record.cwd !== '' ? record.cwd : null;
}

export class ClaudeCounter implements FileCounter {
  readonly blocks = new Map<number, TokenCounts>();
  /** The messages counted, with the block each counted in. */
  private readonly seen = new Map<string, number>();
  private lastAt = -Infinity;
  orderBroken = false;
  lineCwd: string | null = null;

  line(bytes: Buffer, windowStart: number): LineKind {
    if (!mayCarryUsage(bytes)) return 'other';
    const record = parseRecord(bytes);
    if (record === 'bad') return 'bad';
    if (record === null || record.type !== 'assistant') return 'other';
    const usage = claudeUsageOf(record);
    if (usage === null) return 'unknown';
    if (usage.at < this.lastAt) this.orderBroken = true;
    else this.lastAt = usage.at;
    if (this.lineCwd === null) this.lineCwd = usage.cwd;
    if (usage.at < windowStart || this.seen.has(usage.id)) return 'counted';
    addToBlock(this.blocks, usage.at, usage.counts);
    this.seen.set(usage.id, blockStartOf(usage.at));
    return 'counted';
  }

  prune(windowStart: number): void {
    pruneBlocks(this.blocks, windowStart);
    for (const [id, block] of [...this.seen]) {
      if (block < windowStart) this.seen.delete(id);
    }
  }
}
