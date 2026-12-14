/**
 * Porch Check Runner
 *
 * Runs check commands (npm test, npm run build, etc.)
 * with timeout support.
 */

import { execFile, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CheckResult, CheckDef, CheckStream } from './types.js';
import type { ArtifactResolver } from './artifacts.js';
import { executeForgeCommand, getForgeCommand, loadForgeConfig } from '../../lib/forge.js';
import { commandLaunch } from '../../lib/platform/command-launch.js';
import { killSessionTree, waitForTreeExit, type KillSessionTreeOptions, type KillSessionTreeResult } from '../../lib/process-tree.js';
import { isWindows } from '../../lib/platform.js';

const execFileAsync = promisify(execFile);

/** Default timeout for checks: 5 minutes. A check may set its own `timeout_ms`. */
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

/** After a timeout's SIGTERM, how long the check's process group gets before SIGKILL */
const KILL_GRACE_MS = 5000;

/** Signals porch forwards to a running check's process group */
const RELAYED_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * Lines of each of a failed check's two streams printed at the terminal; the rest is in its log (#1853).
 * Enough for a test runner's failure block and summary, which come last.
 */
export const OUTPUT_TAIL_LINES = 30;

/** Failed-check logs kept per project; the oldest are deleted first (#1853) */
export const MAX_CHECK_LOGS = 20;

// ============================================================================
// Check Execution
// ============================================================================

/** Environment variables passed to check commands */
export interface CheckEnv {
  PROJECT_ID: string;
  PROJECT_TITLE: string;
}

/** Where porch saves the full output of a failed shell check (#1853) */
export interface CheckLogTarget {
  /** The project's `checks/` directory, beside its status.yaml */
  dir: string;
  /** The phase the check ran for, as it appears in the file name (e.g. `implement-phase_2`) */
  phase: string;
}

/**
 * Run a single check command.
 *
 * While the check runs, this installs process-level SIGINT/SIGTERM/SIGHUP
 * listeners that re-raise the signal on porch itself, so call it only from
 * the short-lived porch CLI (porch check/done/approve in index.ts), never
 * from a long-running server.
 */
export async function runCheck(
  name: string,
  command: string,
  cwd: string,
  env: CheckEnv,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<CheckResult> {
  const startTime = Date.now();

  return new Promise((resolve) => {
    let stdout = '';
    // Both streams as one, in the order porch read them: a test runner writes
    // its warnings first and its failures last, across both (#1853). That can
    // differ from the order they were written in, since the two pipes are read
    // separately (#2288). Each stream enters it a whole line at a time, so
    // chunks from the two never splice into each other mid-line.
    let transcript = '';
    const transcriptStreams: CheckStream[] = [];
    const partialLine: Record<CheckStream, string> = { stdout: '', stderr: '' };
    const record = (stream: CheckStream, text: string) => {
      const lines = (partialLine[stream] + text).split('\n');
      partialLine[stream] = lines.pop()!;
      for (const line of lines) {
        transcript += `${line}\n`;
        transcriptStreams.push(stream);
      }
    };
    /** The transcript, with each stream's unterminated last line */
    const fullTranscript = () => {
      for (const stream of ['stdout', 'stderr'] as const) {
        if (partialLine[stream]) record(stream, '\n');
      }
      return { transcript, transcript_streams: transcriptStreams };
    };
    let killed = false;

    // detached: the check leads its own process group, so a timeout can kill
    // the whole tree (#1814). Killing only the shell left its grandchildren
    // (test workers) holding stdout open, and 'close' never fired. detached
    // calls setsid, so the check also has no controlling terminal: one that
    // opens /dev/tty fails instead of prompting, which is intended.
    // On Windows there are no process groups (detached would only open a new
    // console), so the check runs hidden in the resolved Git Bash, never
    // cmd.exe, and its tree is tracked from the teardown snapshot instead (Spec 1658).
    const checkEnv = {
      ...process.env,
      PROJECT_ID: env.PROJECT_ID,
      PROJECT_TITLE: env.PROJECT_TITLE,
    };
    const proc = commandLaunch().spawnShellString(
      command,
      { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: checkEnv },
      { workspaceRoot: cwd, posixDetached: true, posixCollapseWhitespace: true },
    ) as ChildProcessByStdio<null, Readable, Readable>;

    // The first teardown's snapshot is what the close handler waits on.
    let firstKill: Promise<KillSessionTreeResult | null> | null = null;
    const killGroup = (
      signal: NodeJS.Signals,
      escalate: Pick<KillSessionTreeOptions, 'escalateAfterMs' | 'cancelEscalation'> = {},
    ): Promise<KillSessionTreeResult | null> => {
      if (proc.pid === undefined) return Promise.resolve(null);
      const result = killSessionTree(proc.pid, { signal, ...escalate }).catch((err: Error) => {
        process.stderr.write(`porch: ${err.message}\n`);
        return null;
      });
      if (firstKill === null) firstKill = result;
      return result;
    };

    // Leaving porch's process group also means a Ctrl+C at porch's terminal
    // no longer reaches the check. Relay porch's own interruption to the
    // check's tree, then re-raise it so porch dies of the signal as before.
    // The teardown reads the process table before it signals (Spec 1658 on
    // Windows, #1813 on POSIX), so porch waits for it before dying.
    const relay = (signal: NodeJS.Signals) => {
      stopRelaying();
      killGroup(signal).finally(() => process.kill(process.pid, signal));
    };
    const stopRelaying = () => {
      for (const signal of RELAYED_SIGNALS) process.removeListener(signal, relay);
    };
    for (const signal of RELAYED_SIGNALS) process.on(signal, relay);

    // Set up timeout. The SIGKILL escalation works from the SIGTERM teardown's own record
    // (#1813): a fresh table read once the shell has exited no longer finds a descendant in a
    // session of its own, reparented by then. Windows kills outright and has no escalation, so its
    // second pass reads the tree again, as before (Spec 1658).
    const escalation = new AbortController();
    let windowsPass: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => {
      killed = true;
      killGroup('SIGTERM', { escalateAfterMs: KILL_GRACE_MS, cancelEscalation: escalation.signal });
      if (isWindows()) windowsPass = setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS);
    }, timeoutMs);

    // Decoded by the stream, so a character split between two reads stays whole.
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');

    proc.stdout.on('data', (text: string) => {
      stdout += text;
      record('stdout', text);
    });

    proc.stderr.on('data', (text: string) => {
      record('stderr', text);
    });

    proc.on('close', async (code, signal) => {
      clearTimeout(timeout);

      if (killed) {
        // 'close' means the pipes closed, not that the group is gone: a member
        // that ignores SIGTERM and holds no pipe outlives the shell. Resolving
        // now would let porch exit before the SIGKILL escalation fires.
        if (proc.pid !== undefined) {
          const first = await firstKill;
          const snapshot = first?.snapshot ?? { rootPid: proc.pid, members: [] };
          await waitForTreeExit(proc.pid, snapshot, KILL_GRACE_MS + 1000);
        }
        escalation.abort();
        clearTimeout(windowsPass);
        stopRelaying();
        resolve({
          name,
          command,
          passed: false,
          output: stdout.trim(),
          error: `Timed out after ${timeoutMs / 1000}s (raise this check's timeout_ms if it needs longer)`,
          ...fullTranscript(),
          duration_ms: Date.now() - startTime,
        });
        return;
      }

      stopRelaying();
      const duration = Date.now() - startTime;
      if (code === 0) {
        resolve({
          name,
          command,
          passed: true,
          output: stdout.trim(),
          duration_ms: duration,
        });
      } else {
        // stderr is in the transcript; `error` says only why the check failed.
        resolve({
          name,
          command,
          passed: false,
          output: stdout.trim(),
          error: code !== null ? `Exit code ${code}` : `Killed by ${signal}`,
          ...fullTranscript(),
          duration_ms: duration,
        });
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timeout);
      stopRelaying();
      resolve({
        name,
        command,
        passed: false,
        error: err.message,
        ...fullTranscript(),
        duration_ms: Date.now() - startTime,
      });
    });
  });
}

/**
 * Headings the `spec_has_required_sections` check requires (issue #1279).
 *
 * These are guaranteed by the canonical spec template
 * (`protocols/spir/templates/spec.md`), which the specify prompt now delivers
 * inline via a `{{> }}` include. Deliberately a core subset, not the template's
 * full 20-heading list: the gate is a backstop against a wholesale departure
 * from the template, not a style linter.
 *
 * Calibrated against this repo's 166 existing specs, restricted to the 40 most
 * recent (the corpus written under mature SPIR). Absence rates there: Success
 * Criteria 0%, Problem Statement 5%, Desired State 5%, Current State 12% — all
 * four are near-universal in practice, so requiring them catches a template
 * departure without punishing normal work.
 *
 * `## Solution Approaches` (30% absent) and `## Open Questions` (15%) are
 * deliberately NOT required here: a spec with one obvious approach and no open
 * questions is legitimate, and a hard gate that fires on a third of good specs
 * trains people to route around it. Both are still checked — advisorily, where
 * judgement is possible — by the Structure focus area in the `spec-review`
 * consult type.
 */
export const REQUIRED_SPEC_SECTIONS = [
  '## Problem Statement',
  '## Current State',
  '## Desired State',
  '## Success Criteria',
] as const;

/**
 * Try to run an artifact-dependent check programmatically via the resolver.
 * Returns a CheckResult if the check name is recognized, null otherwise
 * (caller should fall back to shell execution).
 */
export function runArtifactCheck(
  name: string,
  command: string,
  resolver: ArtifactResolver,
  env: CheckEnv,
): CheckResult | null {
  const startTime = Date.now();
  const { PROJECT_ID: projectId, PROJECT_TITLE: title } = env;

  switch (name) {
    case 'spec_exists': {
      const content = resolver.getSpecContent(projectId, title);
      return {
        name,
        command,
        passed: content !== null,
        output: content !== null ? 'Spec found via resolver' : undefined,
        error: content === null ? 'Spec not found' : undefined,
        duration_ms: Date.now() - startTime,
      };
    }

    case 'spec_has_required_sections': {
      const content = resolver.getSpecContent(projectId, title);
      if (content === null) {
        return { name, command, passed: false, error: 'Spec not found', duration_ms: Date.now() - startTime };
      }
      const missing = REQUIRED_SPEC_SECTIONS.filter(h => !content.includes(h));
      return {
        name,
        command,
        passed: missing.length === 0,
        output: missing.length === 0
          ? `Found all ${REQUIRED_SPEC_SECTIONS.length} required sections`
          : undefined,
        error: missing.length === 0
          ? undefined
          : `Spec is missing ${missing.length} required section(s): ${missing.join(', ')}. `
            + 'The specify prompt delivers the canonical template inline — follow its headings '
            + 'rather than copying an earlier spec.',
        duration_ms: Date.now() - startTime,
      };
    }

    case 'plan_exists': {
      const content = resolver.getPlanContent(projectId, title);
      return {
        name,
        command,
        passed: content !== null,
        output: content !== null ? 'Plan found via resolver' : undefined,
        error: content === null ? 'Plan not found' : undefined,
        duration_ms: Date.now() - startTime,
      };
    }

    case 'has_phases_json': {
      const content = resolver.getPlanContent(projectId, title);
      if (content === null) {
        return { name, command, passed: false, error: 'Plan not found', duration_ms: Date.now() - startTime };
      }
      const has = /"phases"\s*:/.test(content);
      return {
        name,
        command,
        passed: has,
        output: has ? 'Found phases JSON block' : undefined,
        error: has ? undefined : 'No "phases": found in plan',
        duration_ms: Date.now() - startTime,
      };
    }

    case 'min_two_phases': {
      const content = resolver.getPlanContent(projectId, title);
      if (content === null) {
        return { name, command, passed: false, error: 'Plan not found', duration_ms: Date.now() - startTime };
      }
      const matches = content.match(/"id":\s*"[^"]*"/g);
      const count = matches ? matches.length : 0;
      return {
        name,
        command,
        passed: count >= 2,
        output: `Found ${count} phase(s)`,
        error: count < 2 ? `Only ${count} phase(s) found, need at least 2` : undefined,
        duration_ms: Date.now() - startTime,
      };
    }

    case 'review_has_arch_updates': {
      const content = resolver.getReviewContent(projectId, title);
      if (content === null) {
        return { name, command, passed: false, error: 'Review not found', duration_ms: Date.now() - startTime };
      }
      const has = content.includes('## Architecture Updates');
      return {
        name,
        command,
        passed: has,
        output: has ? 'Found Architecture Updates section' : undefined,
        error: has ? undefined : 'Missing "## Architecture Updates" section in review',
        duration_ms: Date.now() - startTime,
      };
    }

    case 'review_has_lessons_updates': {
      const content = resolver.getReviewContent(projectId, title);
      if (content === null) {
        return { name, command, passed: false, error: 'Review not found', duration_ms: Date.now() - startTime };
      }
      const has = content.includes('## Lessons Learned Updates');
      return {
        name,
        command,
        passed: has,
        output: has ? 'Found Lessons Learned Updates section' : undefined,
        error: has ? undefined : 'Missing "## Lessons Learned Updates" section in review',
        duration_ms: Date.now() - startTime,
      };
    }

    default:
      return null; // Not an artifact check — fall through to shell execution
  }
}

/**
 * Run multiple checks for a phase.
 * Accepts either Record<string, string> (legacy) or Record<string, CheckDef>.
 * `timeoutMs` applies to each check that carries no `timeout_ms` of its own.
 *
 * Special handling: `pr_exists` checks are routed through the forge concept
 * command dispatcher instead of running the protocol.json command directly.
 * This allows per-project forge configuration while keeping protocol JSON unchanged.
 *
 * With a `log` target, each failed shell check's full output is saved there and
 * its path recorded on the result (#1853).
 */
export async function runPhaseChecks(
  checks: Record<string, string | CheckDef>,
  cwd: string,
  env: CheckEnv,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  resolver?: ArtifactResolver,
  overriddenChecks?: Set<string>,
  log?: CheckLogTarget,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  for (const [name, checkVal] of Object.entries(checks)) {
    const command = typeof checkVal === 'string' ? checkVal : checkVal.command;

    // Try resolver-based check first (handles artifact-dependent checks programmatically).
    // Skip resolver fast-path if the user overrode this check via .codev/config.json —
    // their custom command should run instead.
    if (resolver && !overriddenChecks?.has(name)) {
      const artifactResult = runArtifactCheck(name, command, resolver, env);
      if (artifactResult) {
        results.push(artifactResult);
        if (!artifactResult.passed) break;
        continue;
      }
    }

    const checkCwd = typeof checkVal === 'object' && checkVal.cwd
      ? path.resolve(cwd, checkVal.cwd)
      : cwd;
    const checkTimeoutMs = typeof checkVal === 'object' && checkVal.timeout_ms !== undefined
      ? checkVal.timeout_ms
      : timeoutMs;

    // Intercept pr_exists: route through forge concept command
    if (name === 'pr_exists') {
      const result = await runPrExistsViaConcept(name, checkCwd);
      results.push(result);
      if (!result.passed) break;
      continue;
    }

    const result = await runCheck(name, command, checkCwd, env, checkTimeoutMs);
    results.push(result);

    // Stop on first failure
    if (!result.passed) {
      if (log) saveCheckLog(log, result, checkCwd);
      break;
    }
  }

  return results;
}

/**
 * Save a failed check's full output, so the failure can still be read after a
 * retry passes (#1853). A file that cannot be written is reported on the result
 * rather than thrown, so the check's own failure is still printed.
 */
function saveCheckLog(target: CheckLogTarget, result: CheckResult, cwd: string): void {
  const savedAt = new Date().toISOString();
  // Timestamp first, so file names sort oldest to newest.
  const fileName = [savedAt.replace(/[:.]/g, '-'), target.phase, result.name]
    .map(part => part.replace(/[^A-Za-z0-9_-]/g, '_'))
    .join('-') + '.log';
  const logPath = path.join(target.dir, fileName);
  const header = [
    `check:    ${result.name}`,
    `phase:    ${target.phase}`,
    `command:  ${result.command}`,
    `cwd:      ${cwd}`,
    `result:   ${result.error}`,
    `duration: ${((result.duration_ms ?? 0) / 1000).toFixed(1)}s`,
    `saved at: ${savedAt}`,
  ];

  try {
    fs.mkdirSync(target.dir, { recursive: true });
    // Per-run output, never project state. Ignored from inside the directory
    // because adopters' .gitignore carries no rule for codev/projects/.
    const gitignore = path.join(target.dir, '.gitignore');
    if (!fs.existsSync(gitignore)) fs.writeFileSync(gitignore, '*\n');
    fs.writeFileSync(
      logPath,
      `${header.join('\n')}\n\n--- stdout and stderr, in the order porch read them ---\n${result.transcript ?? ''}`,
    );
    result.log_path = logPath;
    // Never the file just written, whatever names sort after it.
    const older = fs.readdirSync(target.dir).filter(f => f.endsWith('.log') && f !== fileName).sort();
    for (const old of older.slice(0, -(MAX_CHECK_LOGS - 1))) fs.rmSync(path.join(target.dir, old));
  } catch (err) {
    result.log_error = err instanceof Error ? err.message : String(err);
  }
}

/**
 * Run pr_exists check via the forge concept command dispatcher.
 * Gets the current branch name from git, then uses the pr-exists concept.
 */
async function runPrExistsViaConcept(
  name: string,
  cwd: string,
): Promise<CheckResult> {
  const startTime = Date.now();
  const forgeConfig = loadForgeConfig(cwd);
  const forgeCmd = getForgeCommand('pr-exists', forgeConfig) ?? 'pr-exists (concept)';

  try {
    // Get current branch name
    const { stdout: branchName } = await execFileAsync('git', ['branch', '--show-current'], { cwd, windowsHide: true });

    const result = await executeForgeCommand('pr-exists', {
      CODEV_BRANCH_NAME: branchName.trim(),
    }, { cwd, workspaceRoot: cwd });

    // The concept returns a truthy value (string "true", boolean true, or number > 0)
    const passed = result === true || result === 'true' || (typeof result === 'number' && result > 0);

    return {
      name,
      command: forgeCmd,
      passed,
      output: String(result),
      duration_ms: Date.now() - startTime,
    };
  } catch (err: unknown) {
    return {
      name,
      command: forgeCmd,
      passed: false,
      error: err instanceof Error ? err.message : String(err),
      duration_ms: Date.now() - startTime,
    };
  }
}

// ============================================================================
// Result Formatting
// ============================================================================

/**
 * The last `max` lines of `text`. A failing command's useful lines come last:
 * the first ones are tool and config warnings (#1853).
 *
 * With `streams`, the stream each line came from, it is the last `max` lines of
 * each stream, left in place. Porch can read all of one pipe before any of the
 * other, so the end of one stream can sit far above the end of the text (#2288).
 */
function lastLines(text: string, max: number, streams: CheckStream[] = []): string[] {
  const lines = text.trimEnd().split('\n');
  const kept = new Map<CheckStream | undefined, number>();
  const tail: string[] = [];
  let omitted = 0;
  const markOmitted = () => {
    if (omitted > 0) tail.push(`... (${omitted} earlier lines)`);
    omitted = 0;
  };
  for (let i = lines.length - 1; i >= 0; i--) {
    const count = kept.get(streams[i]) ?? 0;
    if (count === max) {
      omitted++;
      continue;
    }
    markOmitted();
    kept.set(streams[i], count + 1);
    tail.push(lines[i]);
  }
  markOmitted();
  return tail.reverse();
}

/**
 * Format check results for terminal output
 */
export function formatCheckResults(results: CheckResult[]): string {
  const lines: string[] = [];

  for (const result of results) {
    const status = result.passed ? '✓' : '✗';
    const duration = result.duration_ms
      ? ` (${(result.duration_ms / 1000).toFixed(1)}s)`
      : '';

    lines.push(`  ${status} ${result.name}${duration}`);

    if (result.passed) continue;
    const details = [
      ...(result.error ? lastLines(result.error, OUTPUT_TAIL_LINES) : []),
      ...(result.transcript?.trim() ? lastLines(result.transcript, OUTPUT_TAIL_LINES, result.transcript_streams) : []),
    ];
    if (result.log_path) details.push(`Full output: ${result.log_path}`);
    if (result.log_error) details.push(`Full output could not be saved: ${result.log_error}`);
    for (const line of details) {
      lines.push(`    ${line}`);
    }
  }

  return lines.join('\n');
}

/**
 * Check if all results passed
 */
export function allChecksPassed(results: CheckResult[]): boolean {
  return results.every(r => r.passed);
}
