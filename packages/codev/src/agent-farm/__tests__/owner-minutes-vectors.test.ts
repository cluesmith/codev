/**
 * Issue #2113 (R7): the R4 rule's test vectors, `fixtures/owner-time/owner-minutes-vectors.json`.
 * Codev Cloud runs the same file: it sums each (blockStart, workspace)'s inputs across a person's
 * Towers and applies the rule once. So does this test, through `ownerMinutes` itself, with each
 * row's workspace name standing as its path.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MINUTES_PER_BLOCK, ownerMinutes, type InputBlockRow } from '../lib/owner-minutes.js';
import { USAGE_BLOCK_MS, USAGE_WINDOW_BLOCKS, usageWindow } from '../lib/usage-window.js';

interface VectorRow {
  blockStart: number;
  workspace: string | null;
  inputs: number;
}

interface Vectors {
  blockMs: number;
  windowBlocks: number;
  minutesPerBlock: number;
  now: number;
  windowStart: number;
  cases: Array<{
    name: string;
    towers: Record<string, VectorRow[]>;
    minutes: Array<{ workspace: string | null; minutes: number }>;
  }>;
}

const vectors = JSON.parse(
  fs.readFileSync(fileURLToPath(new URL('./fixtures/owner-time/owner-minutes-vectors.json', import.meta.url)), 'utf-8'),
) as Vectors;

/** Every Tower's rows, summed per (blockStart, workspace), as the service sums them. */
function summed(towers: Record<string, VectorRow[]>): InputBlockRow[] {
  const sums = new Map<string, InputBlockRow>();
  for (const rows of Object.values(towers)) {
    for (const row of rows) {
      const key = JSON.stringify([row.blockStart, row.workspace]);
      const sum = sums.get(key) ?? { blockStart: row.blockStart, workspacePath: row.workspace, inputs: 0 };
      sum.inputs += row.inputs;
      sums.set(key, sum);
    }
  }
  return [...sums.values()];
}

describe('Issue #2113 — the R4 test vectors', () => {
  it('describe the rule this Tower runs: its block, window and minutes per block', () => {
    expect(vectors.blockMs).toBe(USAGE_BLOCK_MS);
    expect(vectors.windowBlocks).toBe(USAGE_WINDOW_BLOCKS);
    expect(vectors.minutesPerBlock).toBe(MINUTES_PER_BLOCK);
    expect(vectors.windowStart).toBe(usageWindow(vectors.now).start);
  });

  it('send only what the contract takes: rows on the grid, with input', () => {
    for (const { towers } of vectors.cases) {
      for (const row of Object.values(towers).flat()) {
        expect(row.blockStart % USAGE_BLOCK_MS).toBe(0);
        expect(Number.isInteger(row.inputs) && row.inputs > 0).toBe(true);
      }
    }
  });

  it('include cases where two Towers\' rows are summed before the rule is applied', () => {
    expect(vectors.cases.filter((c) => Object.keys(c.towers).length > 1).length).toBeGreaterThanOrEqual(4);
  });

  it.each(vectors.cases.map((c) => [c.name, c] as const))('%s', (_name, vector) => {
    const result = ownerMinutes(summed(vector.towers), vectors.now);
    expect(result.rows.map((row) => ({ workspace: row.path, minutes: row.minutes }))).toEqual(vector.minutes);
  });
});
