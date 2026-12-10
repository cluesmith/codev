/**
 * The notice a porch write prints once the project's PR has merged (Spec 1229, S11, contract 7).
 *
 * A record porch writes after the merge still lands on the builder's branch, but no PR carries
 * it to the base any more. The write goes ahead as it always has, and this says so on stderr:
 * the record stays on the branch and reaches the base only through `porch repair`.
 *
 * The forge read is made only once the project's merge-deciding gate (`pr`, or MAINTAIN's
 * `maintain-complete`) has been requested with a PR on record, at most once per process for a
 * given project and PR, after the write is complete, and bounded (`readPrState` abandons it at
 * most a second past `POST_MERGE_READ_TIMEOUT_MS`). No answer means no notice, and nothing here
 * fails the write.
 */

import { readPrState } from '../../lib/pr-state-read.js';
import { loadProtocol, mergeDecidingGate, mergePrOnRecord } from './protocol.js';
import type { ProjectState } from './types.js';

/** Bound on the notice's forge read. */
export const POST_MERGE_READ_TIMEOUT_MS = 5_000;

/** `<project id>#<PR>` for each read this process has made. */
const readsMade = new Set<string>();

/** Forget the reads made: for tests, each of which stands for a separate run. */
export function resetPostMergeNoticeForTests(): void {
  readsMade.clear();
}

/**
 * After a state record for `state` was committed and pushed to `branch` from `worktreeRoot`,
 * print the notice to stderr when the project's PR reads merged.
 */
export async function noticeIfMerged(worktreeRoot: string, state: ProjectState, branch: string): Promise<void> {
  let gate: string | null;
  let pr: number | null;
  try {
    const protocol = loadProtocol(worktreeRoot, state.protocol);
    gate = mergeDecidingGate(protocol);
    pr = mergePrOnRecord(protocol, state);
  } catch {
    return;
  }
  if (!gate || !state.gates[gate]?.requested_at || pr === null) return;
  const key = `${state.id}#${pr}`;
  if (readsMade.has(key)) return;

  readsMade.add(key);
  const read = await readPrState(pr, { workspaceRoot: worktreeRoot, cwd: worktreeRoot, timeoutMs: POST_MERGE_READ_TIMEOUT_MS });
  if (read.state !== 'merged') return;
  process.stderr.write(
    `porch: PR #${pr} merged at ${read.mergedAt}, before this record. The record is committed and pushed to ${branch}, ` +
    'but no PR carries it to the base any more: it stays on the branch, and reaches the base only through porch repair.\n',
  );
}
