/**
 * Reading a shellper's JSON config out of a process-table command line
 * (Spec 1658).
 *
 * A shellper is launched as `node shellper-main.js <json-config>`, and the
 * sweeps identify their own shellpers by fields of that config (`socketDir`,
 * `cwd`, `CODEV_ARCHITECT_NAME`). On POSIX, `ps` prints the argv verbatim, so
 * the JSON appears raw. On Windows the census reports the process's raw
 * command line, where the JSON argument carries Windows argv quoting: every
 * `"` is written `\"`, and backslashes before a quote are doubled. A path such
 * as `C:\Users\me` is JSON-escaped to `C:\\Users\\me` inside the config, so
 * substring matching against the real path fails there.
 *
 * These helpers undo the argv quoting (Windows only) and JSON-decode field
 * values, so every matcher compares decoded values on both platforms.
 */

import { homedir } from 'node:os';
import path from 'node:path';
import { isWindows } from '../lib/platform.js';
import { sameWindowsPath } from '../lib/platform/windows/host-paths.js';
import { readJsonStringField } from './shellper-config-field.js';
import { unquoteWindowsCommandLine } from '../lib/platform/windows/command-line.js';
import { shellperTransport } from '../lib/platform/shellper-transport.js';

/** Marker identifying a Codev shellper process in a command line. */
export const SHELLPER_MARKER = 'shellper-main.js';

/**
 * The command line as matchers should read it: the raw `ps` argv on POSIX, the
 * argv-unquoted text on Windows.
 */
export function shellperArgvText(cmdline: string): string {
  return shellperTransport().commandLineText(cmdline);
}

/**
 * The `socketPath` of a POSIX shellper's config, read from its command line: the JSON argument
 * after the marker, parsed whole. Parsing it, rather than searching the line, means a path that
 * appears in another field (`cwd`, an argument, an environment variable's name or value) is never
 * taken for the socket (#2117). Null when the argument is missing or does not parse.
 */
export function shellperSocketPath(cmdline: string): string | null {
  const marker = cmdline.indexOf(SHELLPER_MARKER);
  const brace = marker < 0 ? -1 : cmdline.indexOf('{', marker);
  if (brace < 0) return null;
  try {
    const config: unknown = JSON.parse(cmdline.slice(brace).trim());
    const socketPath = typeof config === 'object' && config !== null ? (config as { socketPath?: unknown }).socketPath : undefined;
    return typeof socketPath === 'string' && socketPath !== '' ? socketPath : null;
  } catch {
    return null;
  }
}

/**
 * True when `cmdline` belongs to a shellper launched by the Tower instance
 * whose socket directory is `socketDir`.
 *
 * - POSIX: the config's `socketPath` is directly inside `socketDir`. Compared
 *   as a directory, so `/run` does not match `/run2`, and read from the parsed
 *   config, so another Tower's shellper whose `cwd` or environment names this
 *   directory is not taken for this one's (#2117: the force stop kills what this
 *   returns). A config that does not parse is not in scope.
 * - Windows: the pipe name does not contain the directory, so the config
 *   carries `socketDir` as its own field (Spec 1658 Phase 2); it is decoded and
 *   compared as a path.
 *
 * Does not check for the shellper marker; callers do that first.
 */
export function isShellperInScope(cmdline: string, socketDir: string): boolean {
  if (isWindows()) {
    const configured = readJsonStringField(unquoteWindowsCommandLine(cmdline), 'socketDir');
    return configured !== null && sameWindowsPath(configured, socketDir);
  }
  const socketPath = shellperSocketPath(cmdline);
  return socketPath !== null && path.posix.dirname(path.posix.normalize(socketPath)) === path.posix.resolve(socketDir);
}

/**
 * The shellper socket directory of the Tower this process runs for: `SHELLPER_SOCKET_DIR`, else
 * `~/.codev/run`. Tower starts its session manager with it, and `afx tower stop` reads it the
 * same way to tell that Tower's shellpers from another's.
 */
export function towerSocketDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SHELLPER_SOCKET_DIR || path.join(homedir(), '.codev', 'run');
}

/**
 * The shellpers in a process table that belong to the Tower whose socket directory is
 * `socketDir`, and the others (#2117): a force stop of one Tower must not reach another's
 * sessions on the same machine. `selfPid` (the caller) is in neither list.
 */
export function shellpersOfTower(
  entries: ReadonlyArray<{ pid: number; cmdline: string }>,
  socketDir: string,
  selfPid: number = process.pid,
): { ours: number[]; others: number[] } {
  const ours: number[] = [];
  const others: number[] = [];
  for (const entry of entries) {
    if (entry.pid === selfPid || !entry.cmdline.includes(SHELLPER_MARKER)) continue;
    (isShellperInScope(entry.cmdline, socketDir) ? ours : others).push(entry.pid);
  }
  return { ours, others };
}

/**
 * The teardown identity of each shellper in `pids`, read from process-table
 * entries: the census creation time (Windows; lets a teardown refuse a reused
 * pid) and the session Job Object name decoded from the config's `sessionId`
 * (Windows only, Spec 1658 Phase 3b). POSIX entries carry neither.
 */
export function shellperTeardownIdentities(
  entries: ReadonlyArray<{ pid: number; cmdline: string; creationTime?: number }>,
  pids: readonly number[],
): { startTimes: Map<number, number>; jobNames: Map<number, string> } {
  const startTimes = new Map<number, number>();
  const jobNames = new Map<number, string>();
  for (const entry of entries) {
    if (!pids.includes(entry.pid)) continue;
    if (entry.creationTime !== undefined) startTimes.set(entry.pid, entry.creationTime);
    const jobName = shellperTransport().sessionJobName(entry.cmdline);
    if (jobName !== null) jobNames.set(entry.pid, jobName);
  }
  return { startTimes, jobNames };
}
