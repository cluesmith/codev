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
}

export function gitArgv(args: readonly string[], cwd: string, options: { timeoutMs?: number } = {}): Promise<GitArgvResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, windowsHide: true, timeout: options.timeoutMs ?? 30_000 },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ exitCode: 0, stdout, stderr });
          return;
        }
        const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
        const exitCode = typeof code === 'number' ? code : null;
        const why = exitCode === null ? err.message : stderr;
        resolve({ exitCode, stdout: stdout ?? '', stderr: why ?? '' });
      },
    );
  });
}

/** The first line of git's complaint, for a one-line reason. */
export function gitComplaint(result: GitArgvResult): string {
  const text = result.stderr.trim().split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  if (text !== '') return text.replace(/^(fatal|error): /, '');
  return result.exitCode === null ? 'git could not be run' : `git exited ${result.exitCode}`;
}
