/**
 * One forge read of a PR's state (Spec 1229, contract 3).
 *
 * `readPrState` runs the `pr-view` concept once, bounded, and never throws: every failure is a
 * `not checked` state carrying the read's own reason, so no reader can mistake a failed read for
 * an open or absent PR. Under vitest the read is off unless a test opts in with
 * `CODEV_PORCH_TEST_REAL_IO=1`; unit tests inject answers with `setPrStateReaderForTests`.
 */

import { executeForgeCommandDetailed, getForgeCommand, loadForgeConfig, type ForgeConfig } from './forge.js';
import { isRateLimitError } from './forge-rate-limit.js';
import { prStateFromView, type PrState } from './pr-state.js';
import { porchRealIoEnabled } from './real-io.js';

export interface PrStateReadOptions {
  /** Workspace root whose `.codev/config.json` holds the forge configuration. */
  workspaceRoot: string;
  /** Directory the forge command runs in. */
  cwd: string;
  /** Bound on the read; past it the state is `not checked: timed out after Ns`. */
  timeoutMs: number;
}

export type PrStateReader = (n: number, options: PrStateReadOptions) => Promise<PrState>;

/** Extra time past the command's own timeout before the read is abandoned outright. */
const DEADLINE_GRACE_MS = 1_000;

let readerForTests: PrStateReader | null = null;

/** Replace the forge read in a unit test; `null` restores it. */
export function setPrStateReaderForTests(reader: PrStateReader | null): void {
  readerForTests = reader;
}

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10}s`;
}

export async function readPrState(n: number, options: PrStateReadOptions): Promise<PrState> {
  if (readerForTests) return readerForTests(n, options);
  if (!porchRealIoEnabled()) return { state: 'not checked', reason: 'forge reads are off under test' };

  let config: ForgeConfig | null;
  try {
    config = loadForgeConfig(options.workspaceRoot);
  } catch (err) {
    return { state: 'not checked', reason: `unavailable: ${firstLine(err instanceof Error ? err.message : String(err))}` };
  }
  if (getForgeCommand('pr-view', config) === null) return { state: 'not checked', reason: 'pr-view disabled' };

  const timedOut: PrState = { state: 'not checked', reason: `timed out after ${seconds(options.timeoutMs)}` };
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<PrState>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), options.timeoutMs + DEADLINE_GRACE_MS);
  });
  const call = executeForgeCommandDetailed('pr-view', { CODEV_PR_NUMBER: String(n) }, {
    cwd: options.cwd,
    workspaceRoot: options.workspaceRoot,
    forgeConfig: config,
    timeoutMs: options.timeoutMs,
  }).then((result): PrState => {
    if (result.error) {
      if (result.error.timedOut) return timedOut;
      if (isRateLimitError(`${result.error.stderr}\n${result.error.message}`)) return { state: 'not checked', reason: 'rate-limited' };
      const detail = firstLine(result.error.stderr) || firstLine(result.error.message);
      return { state: 'not checked', reason: `unavailable: ${detail}` };
    }
    if (result.data === null) return { state: 'not checked', reason: 'unavailable: pr-view returned no JSON' };
    return prStateFromView(result.data);
  });
  try {
    return await Promise.race([call, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
