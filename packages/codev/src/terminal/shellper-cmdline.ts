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

/** The file name of the shellper entry script, the argument a shellper's runtime runs. */
export const SHELLPER_MARKER = 'shellper-main.js';

/**
 * The command line as matchers should read it: the raw `ps` argv on POSIX, the
 * argv-unquoted text on Windows.
 */
export function shellperArgvText(cmdline: string): string {
  return shellperTransport().commandLineText(cmdline);
}

/** The runtime Tower starts a shellper with (`process.execPath`): `node` or `nodejs`, bare or as an absolute path. */
const RUNTIME = String.raw`(?:(?:/|[A-Za-z]:[\\/]|\\\\)(?:[^"]*?[\\/])?)?node(?:js)?(?:\.exe)?`;
/** `<runtime> <script>`, the script a path whose file name is `SHELLPER_MARKER`. */
const SHELLPER_HEAD = new RegExp(String.raw`^${RUNTIME}\s+(?:[^"]*?[\\/])?${SHELLPER_MARKER.replace('.', '\\.')}$`, 'i');
/** An option (`-e`, `--model`): a shellper's runtime is given its script and config, nothing else. */
const OPTION = /\s-\S/;

/**
 * The JSON config argument of a shellper, as text, from its argv text (`shellperArgvText`: the
 * `ps` argv, or a Windows command line already unquoted); null when the process is not a shellper.
 *
 * A process is a shellper by what it runs, `<runtime> <…/shellper-main.js> <json-config>` and
 * nothing else: the runtime, the entry script as its script argument (a path whose file name is
 * `SHELLPER_MARKER`), and the config as the last argument, a JSON object that runs to the end of
 * the line. The script's name anywhere else on a command line does not make a process a shellper
 * (#2201: an agent whose prompt names it, even a prompt that ends in a shellper's launch line).
 *
 * The limits, both ways. `ps` joins argv with spaces, so on POSIX a node process given no options
 * whose arguments happen to end in exactly such a line reads the same as a shellper (Windows argv
 * is unquoted first and has the same limit); every agent Codev starts carries options. And a real
 * shellper whose runtime is named other than `node`/`nodejs`, or whose runtime or script path holds
 * ` -` before a character, does not read as one: it is left running and named by whatever asks
 * (cleanup keeps the folder), never stopped as someone else's.
 */
export function shellperConfigArgument(argvText: string): string | null {
  const text = argvText.trim();
  for (let at = text.indexOf(SHELLPER_MARKER); at !== -1; at = text.indexOf(SHELLPER_MARKER, at + 1)) {
    const end = at + SHELLPER_MARKER.length;
    const gap = /^\s+/.exec(text.slice(end));
    if (!gap || text[end + gap[0].length] !== '{') continue;
    const head = text.slice(0, end);
    if (OPTION.test(head) || !SHELLPER_HEAD.test(head)) continue;
    const config = text.slice(end + gap[0].length);
    try {
      const value: unknown = JSON.parse(config);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) return config;
    } catch {
      // Not a config that runs to the end of the line: not this occurrence.
    }
  }
  return null;
}

/**
 * `shellperConfigArgument` of a command line as the process table reports it: Windows argv
 * quoting is undone first when `windows` (the host's platform unless given).
 */
export function shellperConfigOf(cmdline: string, windows: boolean = isWindows()): string | null {
  return shellperConfigArgument(windows ? unquoteWindowsCommandLine(cmdline) : cmdline);
}

/** Whether a process-table command line is a shellper's (`shellperConfigOf`). */
export function isShellperCommandLine(cmdline: string, windows: boolean = isWindows()): boolean {
  return shellperConfigOf(cmdline, windows) !== null;
}

/**
 * The `socketPath` of a POSIX shellper's config, read from its command line: the config argument,
 * parsed whole. Parsing it, rather than searching the line, means a path that appears in another
 * field (`cwd`, an argument, an environment variable's name or value) is never taken for the
 * socket (#2117). Null when the line is not a shellper's or the config names no socket.
 */
export function shellperSocketPath(cmdline: string): string | null {
  const config = shellperConfigArgument(cmdline);
  if (config === null) return null;
  const socketPath = (JSON.parse(config) as { socketPath?: unknown }).socketPath;
  return typeof socketPath === 'string' && socketPath !== '' ? socketPath : null;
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
 * False for a command line that is not a shellper's (`shellperConfigOf`).
 */
export function isShellperInScope(cmdline: string, socketDir: string): boolean {
  if (isWindows()) {
    const config = shellperConfigOf(cmdline, true);
    const configured = config === null ? null : readJsonStringField(config, 'socketDir');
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
    if (entry.pid === selfPid || !isShellperCommandLine(entry.cmdline)) continue;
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
