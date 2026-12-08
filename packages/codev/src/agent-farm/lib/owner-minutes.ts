/**
 * Spec 2093 (R4): the owner's minutes per workspace, from the input counts Tower records per
 * 6-minute block and workspace. Pure: the rows in, the minutes out.
 *
 * Over the window (240 blocks ending with the one in progress, `usage-window.ts`):
 *
 * - A block with at least one counted input is **active**. Coverage rows (no workspace, no input)
 *   make no block active.
 * - It goes to the workspace with the **most inputs** in it. A tie goes to the workspace of the
 *   last block before it that went to one (the previous block's workspace), when that workspace is
 *   among the tied; otherwise, and at the window's first active block, to the first of the tied by
 *   name. "No workspace" (the Machine Manager's terminal) is a workspace here, named last.
 * - A run of one or two empty blocks between two active blocks goes to the workspace of the block
 *   before the gap. Longer silence counts as nothing, and so does the run after the last active one.
 * - A workspace's minutes are its blocks times six. Each block goes to exactly one workspace, so
 *   the minutes add up to the owner's total.
 *
 * "Since": the record's oldest row, coverage included, when it is younger than the window.
 */

import { USAGE_BLOCK_MS, USAGE_WINDOW_BLOCKS, blockStartOf, usageWindow } from './usage-window.js';

/** Minutes in one block. */
export const MINUTES_PER_BLOCK = USAGE_BLOCK_MS / 60_000;
/** The longest run of empty blocks between two active ones that is filled. */
export const MAX_FILLED_GAP = 2;

/** One recorded count: a block, a workspace (null for none), and its inputs (0 for coverage). */
export interface InputBlockRow {
  /** Epoch ms, a block boundary. */
  blockStart: number;
  workspacePath: string | null;
  inputs: number;
}

export interface OwnerMinutes {
  /** Each workspace with minutes in the window (path null: in no workspace), most minutes first. */
  rows: Array<{ path: string | null; minutes: number }>;
  /** The record's oldest block (epoch ms) when it is younger than the window; null otherwise. */
  since: number | null;
}

/** The last path segment, the name a workspace is shown by. */
function nameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/** Order by name, then by path; no workspace last. */
export function compareByName(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const byName = nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0;
  if (byName !== 0) return byName;
  return a < b ? -1 : 1;
}

/** The workspace a block with these inputs goes to; `previous` is the last block's workspace. */
function winner(inputs: Map<string | null, number>, previous: string | null | undefined): string | null {
  let most = 0;
  for (const n of inputs.values()) most = Math.max(most, n);
  const tied = [...inputs].filter(([, n]) => n === most).map(([path]) => path);
  if (tied.length === 1) return tied[0];
  if (previous !== undefined && tied.includes(previous)) return previous;
  return tied.sort(compareByName)[0];
}

export function ownerMinutes(records: readonly InputBlockRow[], now: number): OwnerMinutes {
  const window = usageWindow(now);
  const current = blockStartOf(now);

  let oldest: number | null = null;
  // Each block in the window with inputs: the inputs per workspace.
  const blocks = new Map<number, Map<string | null, number>>();
  for (const row of records) {
    const start = blockStartOf(row.blockStart);
    if (oldest === null || start < oldest) oldest = start;
    if (start < window.start || start > current || !(row.inputs > 0)) continue;
    let inputs = blocks.get(start);
    if (!inputs) blocks.set(start, (inputs = new Map()));
    inputs.set(row.workspacePath, (inputs.get(row.workspacePath) ?? 0) + row.inputs);
  }

  // Each block's workspace, oldest first; undefined for an empty block.
  const assigned: Array<string | null | undefined> = [];
  let previous: string | null | undefined;
  for (let i = 0; i < USAGE_WINDOW_BLOCKS; i++) {
    const inputs = blocks.get(window.start + i * USAGE_BLOCK_MS);
    if (inputs === undefined) {
      assigned.push(undefined);
      continue;
    }
    previous = winner(inputs, previous);
    assigned.push(previous);
  }

  // Fill each run of one or two empty blocks between two active ones.
  let lastActive = -1;
  for (let i = 0; i < assigned.length; i++) {
    if (assigned[i] === undefined) continue;
    const gap = i - lastActive - 1;
    if (lastActive >= 0 && gap >= 1 && gap <= MAX_FILLED_GAP) {
      for (let j = lastActive + 1; j < i; j++) assigned[j] = assigned[lastActive];
    }
    lastActive = i;
  }

  const minutes = new Map<string | null, number>();
  for (const path of assigned) {
    if (path === undefined) continue;
    minutes.set(path, (minutes.get(path) ?? 0) + MINUTES_PER_BLOCK);
  }

  return {
    rows: [...minutes]
      .map(([path, m]) => ({ path, minutes: m }))
      .sort((a, b) => b.minutes - a.minutes || compareByName(a.path, b.path)),
    // With no row at all, nothing older than the block in progress is recorded.
    since: oldest === null ? current : oldest > window.start ? oldest : null,
  };
}
