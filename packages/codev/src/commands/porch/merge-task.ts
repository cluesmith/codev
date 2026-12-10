/**
 * The merge task `porch next` hands at a project's final record (Spec 1229, contracts 4 and 7).
 *
 * Everything the base needs is written before the merge, so the merge must take exactly the
 * head that carries porch's final record. The task names the PR and that head and gives the
 * `pr-merge` command with both (`CODEV_PR_NUMBER`, `CODEV_PR_HEAD_SHA`), and only when three
 * identities agree: the local head, the push remote's tip of the branch, and the forge's head
 * for the PR. A disagreement, or a git read that fails, hands no merge command and says why.
 *
 * The reads run in this order: the PR on record; the forge's state for it (merged or closed
 * ends the project here, with no task); the local head; the pushed tip. A forge read that fails
 * does not hold the merge back: the task is handed marked `forge head not checked`, and the
 * preset's head binding still makes the forge refuse any other head.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { forgeEnvForPrintedCommand, getForgeCommand, loadForgeConfig, type ForgeConfig } from '../../lib/forge.js';
import { isFullCommitId, type PrState } from '../../lib/pr-state.js';
import { readPrState } from '../../lib/pr-state-read.js';
import { shellWord } from '../../lib/shell-quote.js';
import { porchRealIoEnabled } from '../../lib/real-io.js';
import { resolveWriteTarget } from './git-target.js';
import { mergePrOnRecord } from './protocol.js';
import type { PorchNextResponse, ProjectState, Protocol } from './types.js';

const execFileAsync = promisify(execFile);

/** Bound on each read the merge task makes over the network: the forge's PR state and the pushed tip. */
export const MERGE_TASK_READ_TIMEOUT_MS = 15_000;

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

async function runGit(cwd: string, args: string[], timeoutMs?: number): Promise<Read<string>> {
  if (!porchRealIoEnabled()) return { ok: false, reason: 'git reads are off under test' };
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf-8',
      windowsHide: true,
      // A credential prompt could never be answered here (#1919): fail the read instead.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      ...(timeoutMs ? { timeout: timeoutMs } : {}),
    });
    return { ok: true, value: stdout };
  } catch (err) {
    const e = err as { killed?: boolean; stderr?: string; message?: string };
    if (e.killed && timeoutMs) return { ok: false, reason: `git ${args.join(' ')} timed out after ${timeoutMs / 1000}s` };
    const detail = firstLine(e.stderr ?? '') || firstLine(e.message ?? String(err));
    return { ok: false, reason: `git ${args.join(' ')} failed: ${detail}` };
  }
}

async function readLocalHead(worktreeRoot: string): Promise<Read<string>> {
  const read = await runGit(worktreeRoot, ['rev-parse', '--verify', 'HEAD']);
  if (!read.ok) return read;
  const head = read.value.trim();
  if (!isFullCommitId(head)) return { ok: false, reason: `git rev-parse HEAD gave ${JSON.stringify(head)}, not a full commit id` };
  return { ok: true, value: head };
}

interface PushedTip {
  remote: string;
  branch: string;
  /** The push remote's tip of the branch, or null when the remote has no such branch. */
  tip: string | null;
}

async function readPushedTip(worktreeRoot: string): Promise<Read<PushedTip>> {
  if (!porchRealIoEnabled()) return { ok: false, reason: 'git reads are off under test' };
  let target;
  try {
    target = await resolveWriteTarget(worktreeRoot);
  } catch (err) {
    return { ok: false, reason: firstLine(err instanceof Error ? err.message : String(err)) };
  }
  if (!target.ok) return { ok: false, reason: target.message };
  const { pushRemote: remote, branch } = target.target;
  const ref = `refs/heads/${branch}`;
  const read = await runGit(worktreeRoot, ['ls-remote', remote, ref], MERGE_TASK_READ_TIMEOUT_MS);
  if (!read.ok) return read;
  for (const line of read.value.split('\n')) {
    const [sha, name] = line.trim().split('\t');
    if (name !== ref) continue;
    if (!isFullCommitId(sha)) return { ok: false, reason: `git ls-remote ${remote} ${ref} gave ${JSON.stringify(sha)}, not a full commit id` };
    return { ok: true, value: { remote, branch, tip: sha } };
  }
  return { ok: true, value: { remote, branch, tip: null } };
}

/**
 * The `pr-merge` command line for PR `pr` at `head`, and the forge variables it reads that nothing
 * sets. It carries only the forge settings the command reads (`forgeEnvForPrintedCommand`): the
 * task text reaches the terminal, Tower and logs, and a configuration key may hold a secret.
 */
function mergeCommandLine(
  command: string,
  forgeConfig: ForgeConfig | null,
  cwd: string,
  pr: number,
  head: string,
): { line: string; unset: string[] } {
  const given = { CODEV_PR_NUMBER: String(pr), CODEV_PR_HEAD_SHA: head };
  const { env, unset } = forgeEnvForPrintedCommand(command, forgeConfig, cwd, Object.keys(given));
  const assignments = Object.entries({ ...env, ...given }).map(([key, value]) => `${key}=${shellWord(value)}`);
  return { line: [...assignments, command].join(' '), unset };
}

/** The task's sentence for forge variables the merge command reads that nothing sets, or ''. */
function unsetNote(unset: string[]): string {
  if (unset.length === 0) return '';
  const names = unset.join(', ');
  return unset.length === 1
    ? `   The command reads ${names}, which this workspace's forge configuration does not set: the line above leaves it unset.\n\n`
    : `   The command reads ${names}, which this workspace's forge configuration does not set: the line above leaves them unset.\n\n`;
}

/**
 * The merge task for a project at its final record, or the reason there is none yet. Called by
 * `porch next` for a project in `verified` or `complete`.
 */
export async function buildMergeTask(
  workspaceRoot: string,
  worktreeRoot: string,
  state: ProjectState,
  protocol: Protocol,
): Promise<PorchNextResponse> {
  const id = state.id;
  const completed = `Project ${id} has completed the ${state.protocol} protocol.`;
  const complete = (summary: string, task?: { subject: string; activeForm: string; description: string }): PorchNextResponse => ({
    status: 'complete',
    phase: state.phase,
    iteration: state.iteration,
    summary,
    ...(task ? { tasks: [{ ...task, sequential: true }] } : {}),
  });
  const beforeMerge = (what: string, body: string): PorchNextResponse => ({
    status: 'tasks',
    phase: state.phase,
    iteration: state.iteration,
    tasks: [{
      subject: `Before the merge: ${what}`,
      activeForm: `Before the merge: ${what}`,
      description: `${body}\n\nPorch hands no merge command until this is resolved. Then run: porch next ${id}`,
      sequential: true,
    }],
  });

  const pr = mergePrOnRecord(protocol, state);
  if (pr === null) {
    if (!protocol.phases.some((phase) => phase.gate === 'pr')) {
      return complete(
        `${completed} If this project opened a PR, record it with ` +
        `porch done ${id} --pr <N> --branch <branch> and run porch next ${id} for the merge task.`,
      );
    }
    return beforeMerge(
      'record the PR',
      `No PR is on record for project ${id}, so porch cannot name the PR to merge or the head to merge.\n\n` +
      `Record it:\n\n  porch done ${id} --pr <N> --branch <branch>`,
    );
  }

  const forge: PrState = await readPrState(pr, { workspaceRoot, cwd: worktreeRoot, timeoutMs: MERGE_TASK_READ_TIMEOUT_MS });
  if (forge.state === 'merged') {
    return complete(`${completed} PR #${pr} merged at ${forge.mergedAt}; there is nothing left to merge.`);
  }
  if (forge.state === 'closed') {
    return complete(
      `${completed} PR #${pr} is closed without merge; nothing to merge. If another PR replaces it, record it with ` +
      `porch done ${id} --pr <N> --branch <branch> and run porch next ${id}.`,
    );
  }

  const local = await readLocalHead(worktreeRoot);
  if (!local.ok) {
    return beforeMerge('read the local head', `Porch could not read this worktree's head, so it cannot name the head to merge.\n  ${local.reason}`);
  }
  const head = local.value;

  const pushed = await readPushedTip(worktreeRoot);
  if (!pushed.ok) {
    return beforeMerge('read the pushed branch', `Porch could not read the pushed tip of this branch, so it cannot tell whether head ${head} is pushed.\n  ${pushed.reason}`);
  }
  const { remote, branch, tip } = pushed.value;
  if (tip !== head) {
    return beforeMerge(
      'push first',
      `Push first: the local head is not the pushed tip of the branch, and the merge must take the head that carries porch's final record.\n` +
      `  Local head: ${head}\n` +
      `  Pushed tip: ${tip ?? `none: ${remote} has no branch ${branch}`} (${remote}/${branch})\n\n` +
      `If the local branch is ahead, push it: git push ${remote} HEAD. If the remote is ahead, bring its commits into this worktree first.`,
    );
  }

  let forgeNote: string;
  if (forge.state === 'not checked') {
    forgeNote = `forge head not checked: ${forge.reason}. The head is bound by the merge command, so the forge still refuses any other head.`;
  } else if (forge.headSha === undefined) {
    forgeNote = `forge head not checked: pr-view supplied no head for PR #${pr}. The head is bound by the merge command, so the forge still refuses any other head.`;
  } else if (forge.headSha !== head) {
    return beforeMerge(
      `PR #${pr} points at another head`,
      `PR #${pr} points at another head than this branch's pushed head.\n` +
      `  PR #${pr} head (forge): ${forge.headSha}\n` +
      `  Local head = pushed tip: ${head} (${remote}/${branch})\n\n` +
      `If you pushed a moment ago, the forge may not have caught up yet: run porch next ${id} again shortly. ` +
      `Otherwise PR #${pr} is not this branch's PR: record the right one with porch done ${id} --pr <N> --branch ${branch}.`,
    );
  } else {
    forgeNote = `The forge reports the same head for PR #${pr}.`;
  }

  const forgeConfig = loadForgeConfig(workspaceRoot);
  const command = getForgeCommand('pr-merge', forgeConfig);
  if (command === null) {
    return complete(completed, {
      subject: `PR #${pr} is complete for review`,
      activeForm: `Handing PR #${pr} to the maintainers`,
      description:
        `PR #${pr} is complete for review at head ${head}. ${forgeNote}\n\n` +
        `This workspace's forge configuration disables pr-merge, so you do not merge: the project ends when the maintainers ` +
        `merge PR #${pr}. Porch records nothing after that merge; everything the base needs is on this head.\n\n` +
        `Tell the architect:\n\n` +
        `  afx send architect "Project ${id} complete for review: PR #${pr} at ${head.slice(0, 12)}. The project ends when the maintainers merge it."`,
    });
  }

  const merge = mergeCommandLine(command, forgeConfig, worktreeRoot, pr, head);
  return complete(completed, {
    subject: `Merge PR #${pr} at ${head.slice(0, 12)}`,
    activeForm: `Merging PR #${pr}`,
    description:
      `Merge PR #${pr} at head ${head}. Porch's final record is on this head and pushed to ${remote}/${branch}. ${forgeNote}\n\n` +
      `1. Check the PR:\n\n` +
      `   codev check pr ${pr}\n\n` +
      `   Merge only when it reports CLEAR for head ${head} (its header shows "head ${head.slice(0, 12)}"). ` +
      `On ATTENTION, or another head, do not merge: resolve what it names, then run porch next ${id} again.\n\n` +
      `2. Merge exactly this head, with a merge commit. Do NOT squash merge:\n\n` +
      `   ${merge.line}\n\n` +
      unsetNote(merge.unset) +
      `   The pr-merge preset passes the head to the forge, which refuses the merge if PR #${pr}'s head is no longer ${head}. ` +
      `A hand-written pr-merge override binds the head only if it uses CODEV_PR_HEAD_SHA. ` +
      `The line carries only the forge settings the command reads as shell variables ($CODEV_…), in itself, in a script it names or in a file that script sources; ` +
      `a setting read any other way is not printed.\n\n` +
      `3. After the merge, porch records nothing that reaches the base. Tell the architect:\n\n` +
      `   afx send architect "Project ${id} complete. PR merged. Ready for cleanup."`,
  });
}
