/**
 * One forge read of a PR's state (Spec 1229, contract 3).
 *
 * `readPrState` runs the `pr-view` concept once, bounded, and never throws: every failure is a
 * `not checked` state carrying the read's own reason, so no reader can mistake a failed read for
 * an open or absent PR. Under vitest the read is off unless a test opts in with
 * `CODEV_PORCH_TEST_REAL_IO=1`; unit tests inject answers with `setPrStateReaderForTests`, and
 * the bound applies to an injected reader exactly as to the forge.
 *
 * `readPrStates` reads several PRs for one listing: once per distinct PR, a few at a time, within
 * an overall deadline. `readPrView` is the same read, keeping the PR's head branch as well, for
 * `porch repair`, which looks for the branch's later records.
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
  /**
   * Called with the forge command's error text (stderr and message) when `pr-view` fails, so a
   * caller that keeps a rate-limit budget (Tower's overview) can record the failure against it.
   */
  onForgeError?: (errorText: string) => void;
}

export type PrStateReader = (n: number, options: PrStateReadOptions) => Promise<PrState>;

/** The reason a read the forge refused for its rate limit carries. */
export const RATE_LIMITED_REASON = 'rate-limited';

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

/** A PR's state as `pr-view` reported it, with its head branch when the answer names one. */
export interface PrView {
  state: PrState;
  /** The PR's head branch; null when the answer names none, or the state could not be read. */
  headRefName: string | null;
}

function notChecked(reason: string): PrView {
  return { state: { state: 'not checked', reason }, headRefName: null };
}

async function viewFromForge(n: number, options: PrStateReadOptions): Promise<PrView> {
  if (!porchRealIoEnabled()) return notChecked('forge reads are off under test');

  let config: ForgeConfig | null;
  try {
    config = loadForgeConfig(options.workspaceRoot);
  } catch (err) {
    return notChecked(`unavailable: ${firstLine(err instanceof Error ? err.message : String(err))}`);
  }
  if (getForgeCommand('pr-view', config) === null) return notChecked('pr-view disabled');

  const result = await executeForgeCommandDetailed('pr-view', { CODEV_PR_NUMBER: String(n) }, {
    cwd: options.cwd,
    workspaceRoot: options.workspaceRoot,
    forgeConfig: config,
    timeoutMs: options.timeoutMs,
  });
  if (result.error) {
    options.onForgeError?.(`${result.error.stderr}\n${result.error.message}`);
    if (result.error.timedOut) return notChecked(`timed out after ${seconds(options.timeoutMs)}`);
    if (isRateLimitError(`${result.error.stderr}\n${result.error.message}`)) return notChecked(RATE_LIMITED_REASON);
    const detail = firstLine(result.error.stderr) || firstLine(result.error.message);
    return notChecked(`unavailable: ${detail}`);
  }
  if (result.data === null) return notChecked('unavailable: pr-view returned no JSON');
  const state = prStateFromView(result.data);
  if (state.state === 'not checked') return { state, headRefName: null };
  const head = (result.data as Record<string, unknown>).headRefName;
  return { state, headRefName: typeof head === 'string' && head !== '' ? head : null };
}

/**
 * One bounded `pr-view` read that never throws. A reader injected with
 * `setPrStateReaderForTests` answers the state and names no head branch.
 */
export async function readPrView(n: number, options: PrStateReadOptions): Promise<PrView> {
  const timedOut = notChecked(`timed out after ${seconds(options.timeoutMs)}`);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<PrView>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), options.timeoutMs + DEADLINE_GRACE_MS);
  });
  const view = readerForTests
    ? readerForTests(n, options).then((state): PrView => ({ state, headRefName: null }))
    : viewFromForge(n, options);
  const read = view.catch((err: unknown): PrView => notChecked(`unavailable: ${firstLine(err instanceof Error ? err.message : String(err))}`));
  try {
    return await Promise.race([read, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function readPrState(n: number, options: PrStateReadOptions): Promise<PrState> {
  return (await readPrView(n, options)).state;
}

export interface PrStatesReadOptions {
  workspaceRoot: string;
  cwd: string;
  /** Bound on each read (`readPrState`'s `timeoutMs`). */
  perReadMs: number;
  /** Reads in flight at once. */
  concurrency: number;
  /**
   * Past this, no further read starts, and every PR not yet read is `not checked: timed out`.
   * A read already in flight finishes within its own bound, so the whole pass ends within the
   * deadline plus one read's bound.
   */
  deadlineMs: number;
}

/** Several PRs' states, one read per distinct PR number, bounded as `PrStatesReadOptions` says. */
export async function readPrStates(numbers: Iterable<number>, options: PrStatesReadOptions): Promise<Map<number, PrState>> {
  const queue = [...new Set(numbers)];
  const states = new Map<number, PrState>();
  const startedAt = Date.now();
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < queue.length && Date.now() - startedAt < options.deadlineMs) {
      const n = queue[nextIndex++];
      states.set(n, await readPrState(n, { workspaceRoot: options.workspaceRoot, cwd: options.cwd, timeoutMs: options.perReadMs }));
    }
  };
  const workers = Math.max(1, Math.min(options.concurrency, queue.length));
  await Promise.all(Array.from({ length: workers }, worker));
  for (const n of queue) {
    if (!states.has(n)) {
      states.set(n, { state: 'not checked', reason: `timed out: the ${seconds(options.deadlineMs)} forge pass ended before this read` });
    }
  }
  return states;
}
