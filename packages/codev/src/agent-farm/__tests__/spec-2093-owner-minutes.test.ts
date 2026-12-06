/**
 * Spec 2093 (R4, test scenario 1): the owner's minutes from recorded input counts. Pure: rows in,
 * minutes out, over the 240-block window ending with the block in progress.
 */

import { describe, it, expect } from 'vitest';
import { MINUTES_PER_BLOCK, compareByName, ownerMinutes } from '../lib/owner-minutes.js';
import type { InputBlockRow } from '../lib/owner-minutes.js';
import { USAGE_BLOCK_MS, USAGE_WINDOW_BLOCKS, blockStartOf, usageWindow } from '../lib/usage-window.js';

const B = USAGE_BLOCK_MS;
/** Three minutes into a block. */
const NOW = blockStartOf(Date.UTC(2026, 11, 5, 14, 3)) + 3 * 60 * 1000;
const WINDOW_START = usageWindow(NOW).start;
/** The window's block `i`: 0 is the oldest, 239 the one in progress. */
const block = (i: number) => WINDOW_START + i * B;

const ALPHA = '/w/alpha';
const BETA = '/w/beta';
const GAMMA = '/x/gamma';

/** Rows for one block: each workspace's inputs. */
function at(i: number, inputs: Record<string, number>, none = 0): InputBlockRow[] {
  const rows: InputBlockRow[] = Object.entries(inputs).map(([workspacePath, n]) => ({ blockStart: block(i), workspacePath, inputs: n }));
  if (none > 0) rows.push({ blockStart: block(i), workspacePath: null, inputs: none });
  return rows;
}

/** A coverage row: the block was run through, nothing was typed. */
const coverage = (blockStart: number): InputBlockRow => ({ blockStart, workspacePath: null, inputs: 0 });

const minutesOf = (rows: InputBlockRow[]) => Object.fromEntries(ownerMinutes(rows, NOW).rows.map((r) => [r.path ?? 'none', r.minutes]));

describe('Spec 2093 — the owner\'s minutes (R4)', () => {
  it('the window is 240 blocks ending with the one in progress', () => {
    expect(USAGE_WINDOW_BLOCKS).toBe(240);
    expect(block(239)).toBe(blockStartOf(NOW));
    expect(WINDOW_START % B).toBe(0);
    expect(NOW - WINDOW_START).toBeGreaterThan(23 * 3600_000 + 54 * 60_000);
    expect(NOW - WINDOW_START).toBeLessThanOrEqual(24 * 3600_000);
    expect(MINUTES_PER_BLOCK).toBe(6);
  });

  it('one workspace: its active blocks times six', () => {
    expect(minutesOf([...at(10, { [ALPHA]: 3 }), ...at(50, { [ALPHA]: 1 }), ...at(239, { [ALPHA]: 9 })])).toEqual({ [ALPHA]: 18 });
  });

  it('a block goes to the workspace with the most inputs in it', () => {
    expect(minutesOf([...at(10, { [ALPHA]: 2, [BETA]: 5 }), ...at(40, { [ALPHA]: 4, [BETA]: 1 })])).toEqual({ [ALPHA]: 6, [BETA]: 6 });
  });

  it('a tie goes to the previous block\'s workspace', () => {
    // Block 20 to beta; block 21 ties alpha and beta: beta, though alpha comes first by name.
    expect(minutesOf([...at(20, { [BETA]: 1 }), ...at(21, { [ALPHA]: 2, [BETA]: 2 })])).toEqual({ [BETA]: 12 });
    // The previous block's workspace is the last block before it that went to one, gaps aside.
    expect(minutesOf([...at(20, { [BETA]: 1 }), ...at(30, { [ALPHA]: 2, [BETA]: 2 })])).toEqual({ [BETA]: 12 });
  });

  it('a tie whose previous workspace is not among the tied goes to the first by name', () => {
    expect(minutesOf([...at(20, { [GAMMA]: 1 }), ...at(21, { [BETA]: 2, [ALPHA]: 2 })])).toEqual({ [GAMMA]: 6, [ALPHA]: 6 });
  });

  it('a tie at the window\'s first active block goes to the first by name', () => {
    expect(minutesOf(at(0, { [BETA]: 1, [ALPHA]: 1 }))).toEqual({ [ALPHA]: 6 });
    // By the name, the last path segment, not by the whole path.
    expect(minutesOf(at(5, { '/a/zeta': 1, '/z/beta': 1 }))).toEqual({ '/z/beta': 6 });
  });

  it.each([
    [1, true],
    [2, true],
    [3, false],
  ])('a gap of %i empty block(s) between two active ones is filled: %s', (gap, filled) => {
    const rows = [...at(100, { [ALPHA]: 1 }), ...at(101 + gap, { [BETA]: 1 })];
    expect(minutesOf(rows)).toEqual(filled ? { [ALPHA]: 6 + gap * 6, [BETA]: 6 } : { [ALPHA]: 6, [BETA]: 6 });
  });

  it('silence after the last active block is not filled', () => {
    expect(minutesOf(at(237, { [ALPHA]: 1 }))).toEqual({ [ALPHA]: 6 });
  });

  it('inputs in no workspace count toward "no workspace", and compete for the block', () => {
    expect(minutesOf([...at(10, {}, 4), ...at(11, { [ALPHA]: 1 }, 3)])).toEqual({ none: 12 });
    expect(compareByName(null, ALPHA)).toBe(1);
    expect(minutesOf(at(12, { [ALPHA]: 2 }, 2))).toEqual({ [ALPHA]: 6 });
  });

  it('coverage rows add nothing', () => {
    const rows = Array.from({ length: USAGE_WINDOW_BLOCKS }, (_, i) => coverage(block(i)));
    expect(ownerMinutes(rows, NOW).rows).toEqual([]);
    expect(minutesOf([...rows, ...at(7, { [ALPHA]: 1 })])).toEqual({ [ALPHA]: 6 });
  });

  it('inputs older than the window, or after now, count nothing', () => {
    expect(minutesOf([
      { blockStart: WINDOW_START - B, workspacePath: ALPHA, inputs: 5 },
      { blockStart: blockStartOf(NOW) + B, workspacePath: ALPHA, inputs: 5 },
    ])).toEqual({});
  });

  it('a block older than the window does not fill a gap into it', () => {
    // Block -1 is out of the window: block 1 has no active block before it to fill from.
    expect(minutesOf([{ blockStart: WINDOW_START - B, workspacePath: ALPHA, inputs: 5 }, ...at(1, { [BETA]: 1 })])).toEqual({ [BETA]: 6 });
  });

  it('every block goes to exactly one workspace: the minutes add up to the active and filled blocks', () => {
    const rows = [
      ...at(0, { [ALPHA]: 1 }), ...at(1, { [BETA]: 1 }), ...at(3, { [ALPHA]: 1, [BETA]: 3 }),
      ...at(9, { [GAMMA]: 2 }), ...at(239, {}, 1),
    ];
    const result = ownerMinutes(rows, NOW).rows;
    // Active 0, 1, 3, 9, 239; block 2 filled (one-block gap); 4–8 not (five).
    expect(result.reduce((sum, r) => sum + r.minutes, 0)).toBe(6 * 6);
    expect(minutesOf(rows)).toEqual({ [ALPHA]: 6, [BETA]: 18, [GAMMA]: 6, none: 6 });
  });

  describe('since', () => {
    it('is the oldest row, coverage included, when it is younger than the window', () => {
      expect(ownerMinutes([coverage(block(200)), ...at(220, { [ALPHA]: 1 })], NOW).since).toBe(block(200));
    });

    it('is null when the record reaches back past the window\'s start', () => {
      expect(ownerMinutes([coverage(WINDOW_START - 3 * B), ...at(220, { [ALPHA]: 1 })], NOW).since).toBeNull();
      expect(ownerMinutes([coverage(WINDOW_START)], NOW).since).toBeNull();
    });

    it('is the block in progress with no row at all', () => {
      expect(ownerMinutes([], NOW)).toEqual({ rows: [], since: blockStartOf(NOW) });
    });
  });
});
