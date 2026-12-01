/**
 * Whether the codex reviewer could read the workspace (#2037).
 *
 * On Windows with no sandbox selected, Codex refuses to start any command in read-only mode. The
 * reviewer then answers that it could not read anything, with a non-blocking `VERDICT: COMMENT`,
 * and porch passed the phase on it. The lane now counts the commands the reviewer ran and fails a
 * review that could not read, keyed on command results, never on the wording of the answer.
 *
 * Codex 0.167.0 emits a command's `Begin` only after its process exists, so a command refused
 * before it starts may leave no `command_execution` item at all. A blind code review can therefore
 * look exactly like a review that ran nothing. That case is decided by a sandboxed read
 * (`probeCodexSandboxRead`), not by the review type alone.
 */

import type { CommandExecutionItem } from '@openai/codex-sdk';
import { hostPlatform } from '../../lib/platform.js';
import type { CodexSandboxProbe, WindowsSandboxChoice } from './codex-isolation.js';
import { windowsSandboxRemedy } from './windows/codex-sandbox.js';

/** Commands the reviewer ran, and commands Codex refused before they started. */
export interface CodexCommandTally {
  ran: number;
  rejected: number;
}

export function emptyCommandTally(): CodexCommandTally {
  return { ran: 0, rejected: 0 };
}

/**
 * Count one completed `command_execution` item. A command with an exit code ran, whatever the code
 * (`grep` with no match exits 1 and still read the workspace). A `failed` or `declined` command
 * with no exit code never started. Codex emits `declined` though the SDK type lists only three
 * statuses, so the status is compared as a string.
 */
export function tallyCodexCommand(tally: CodexCommandTally, item: Pick<CommandExecutionItem, 'status' | 'exit_code'>): void {
  if (typeof item.exit_code === 'number') {
    tally.ran += 1;
    return;
  }
  const status: string = item.status;
  if (status === 'failed' || status === 'declined') tally.rejected += 1;
}

/**
 * Review types whose prompt does not carry the code, so the reviewer must read it from disk:
 * `impl` carries a diff stat, `pr` and `integration` a path to the diff file. `phase` inlines the
 * diff and `spec`, `plan` and general prompts carry their document, so those may run no command.
 */
export const CODEX_WORKSPACE_REVIEW_TYPES: readonly string[] = ['impl', 'pr', 'integration'];

export function reviewNeedsWorkspace(reviewType: string | null | undefined): boolean {
  return typeof reviewType === 'string' && CODEX_WORKSPACE_REVIEW_TYPES.includes(reviewType);
}

/** What the tally alone says: pass, blind, or ask the sandboxed read. */
export type CommandJudgement = 'pass' | 'blind' | 'probe';

/**
 * The rule. Any command that ran passes the review (a mixed run included). Commands that were all
 * refused make it blind, whatever the review type. No command at all is fine for a review whose
 * document is in the prompt; for a code review the sandboxed read decides.
 */
export function judgeCodexCommands(tally: CodexCommandTally, needsWorkspace: boolean): CommandJudgement {
  if (tally.ran > 0) return 'pass';
  if (tally.rejected > 0) return 'blind';
  return needsWorkspace ? 'probe' : 'pass';
}

/** The `[CODEX] commands:` line printed on every run. */
export function describeCommandTally(tally: CodexCommandTally): string {
  return `[CODEX] commands: ${tally.ran} ran, ${tally.rejected} rejected`;
}

/** The warning when a code review ran no command but the sandbox can read: the review is kept. */
export const NO_COMMANDS_BUT_SANDBOX_READS_WARNING =
  '[CODEX] warning: the reviewer ran no commands; the sandboxed read works, so the review is kept';

/**
 * Whether a sandboxed read that could not run fails the review. On Windows the read is the check
 * for the known blind-run cause, so it must succeed. Elsewhere it is a safety net against other
 * causes: a read that cannot run (a timeout, a broken `consult.codexPath`) proves nothing about the
 * review, so the review is kept with a warning. A read that runs and is refused fails everywhere.
 */
export function probeThatCannotRunFailsReview(platform: NodeJS.Platform = hostPlatform()): boolean {
  return platform === 'win32';
}

/** The warning when the read could not run off Windows: the review is kept. */
export function probeCouldNotRunWarning(detail: string): string {
  return `[CODEX] warning: the reviewer ran no commands and the sandboxed read that would check it did not run (${detail}); the review is kept`;
}

/**
 * Why a blind review failed, and how to get out of it. A sandbox that refuses commands refuses
 * them every time, and porch re-emits a consultation whose file is missing, so the message says
 * plainly that re-running will not help. Re-running is right only when the read itself could not run.
 */
export function blindRunMessage(
  tally: CodexCommandTally,
  probe: CodexSandboxProbe | null,
  probeByHand: string | null,
  windowsSandbox: WindowsSandboxChoice = { kind: 'not-windows' },
): string {
  const counted = `${tally.ran} commands ran (${tally.rejected} rejected)`;
  if (probe && !probe.ok && probe.kind === 'could-not-run') {
    return [
      `codex reviewer ran no commands, and the sandboxed read that would show whether it could read the workspace did not run: ${probe.detail}.`,
      'Re-run the consultation once the read can run.',
      ...(probeByHand ? [`Check with: ${probeByHand}`] : []),
    ].join('\n');
  }
  const why = probe && !probe.ok
    ? `${counted}, and a sandboxed read of ${probe.file} failed: ${probe.detail}.`
    : `${counted}.`;
  const lines = [
    `codex reviewer could not read the workspace: ${why}`,
    "Re-running this consultation will not help: Codex's sandbox refuses to start commands here.",
  ];
  if (windowsSandbox.kind !== 'not-windows') lines.push(...windowsSandboxRemedy(windowsSandbox));
  if (probeByHand) lines.push(`Check with: ${probeByHand}`);
  return lines.join('\n');
}
