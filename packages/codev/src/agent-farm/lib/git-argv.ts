/**
 * Run git from an argv array, never through a shell (Spec 1448). A hold's reason and a branch
 * name are user text: passed as one argv element each, nothing in them is interpreted.
 *
 * A non-zero exit is returned, not thrown, so each caller names what failed. A git that could
 * not be started at all (missing binary, missing cwd) comes back with `exitCode: null` and the
 * error in `stderr`: it never reads as a successful, empty result.
 */

import { execFile } from 'node:child_process';

export interface GitArgvResult {
  /** The exit code; null when git could not be started or was killed. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Set when Codev's own time limit killed git (#2137): the limit, in ms. */
  timedOutAfterMs?: number;
}

/** The limit a read runs under unless its caller names another. */
export const GIT_READ_LIMIT_MS = 30_000;

/**
 * `timeoutMs`: Codev's limit on the command, GIT_READ_LIMIT_MS by default. `null` sets none: a
 * step that changes state (a removal, a branch deletion, a prune) is never killed by its own
 * caller once it has begun, since a kill part-way leaves the change half made (#2137).
 */
export function gitArgv(args: readonly string[], cwd: string, options: { timeoutMs?: number | null } = {}): Promise<GitArgvResult> {
  const limit = options.timeoutMs === undefined ? GIT_READ_LIMIT_MS : options.timeoutMs;
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, windowsHide: true, timeout: limit ?? 0 },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ exitCode: 0, stdout, stderr });
          return;
        }
        const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
        const exitCode = typeof code === 'number' ? code : null;
        const why = exitCode === null ? err.message : stderr;
        const result: GitArgvResult = { exitCode, stdout: stdout ?? '', stderr: why ?? '' };
        // execFile kills on its timeout and reports the process as killed, with no exit code.
        if (limit !== null && limit > 0 && (err as { killed?: boolean }).killed === true && exitCode === null) result.timedOutAfterMs = limit;
        resolve(result);
      },
    );
  });
}

/** The first line of git's complaint, for a one-line reason; a timeout is worded as one. */
export function gitComplaint(result: GitArgvResult): string {
  if (result.timedOutAfterMs !== undefined) return `timed out after ${Math.round(result.timedOutAfterMs / 1000)} s`;
  const text = result.stderr.trim().split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  if (text !== '') return text.replace(/^(fatal|error): /, '');
  return result.exitCode === null ? 'git could not be run' : `git exited ${result.exitCode}`;
}
