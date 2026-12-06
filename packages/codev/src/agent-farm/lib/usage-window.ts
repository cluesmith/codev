/**
 * Spec 2093 (R4, R5): the window the Overview's time and tokens are counted over. Time is cut into
 * 6-minute blocks aligned to the epoch; the window is the 240 most recent blocks, the one in progress
 * included, so it starts on a block boundary between 23 h 54 min and 24 h ago. Pure.
 */

/** One block: 6 minutes. */
export const USAGE_BLOCK_MS = 6 * 60 * 1000;
/** The window: the 240 most recent blocks, the one in progress included. */
export const USAGE_WINDOW_BLOCKS = 240;

/** The start of the block holding `epochMs`. */
export function blockStartOf(epochMs: number): number {
  return Math.floor(epochMs / USAGE_BLOCK_MS) * USAGE_BLOCK_MS;
}

/** The window ending at `now`: it starts on a block boundary 239 blocks before the current one. */
export function usageWindow(now: number): { start: number; end: number } {
  return { start: blockStartOf(now) - (USAGE_WINDOW_BLOCKS - 1) * USAGE_BLOCK_MS, end: now };
}
