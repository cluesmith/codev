/**
 * Reading a shellper's JSON config out of a process-table command line
 * (Spec 1658).
 *
 * A shellper is launched as `node shellper-main.js <json-config>`, and the
 * sweeps identify their own shellpers by fields of that config (`socketDir`,
 * `cwd`, `CODEV_ARCHITECT_NAME`). Since #1697 the config on the command line is
 * only what identifies the process (`shellperCommandLineConfig`, its allowlist);
 * one started before carries the whole launch. Readers find the same fields in
 * both shapes. On POSIX, `ps` prints the argv verbatim, so
 * the JSON appears raw. On Windows the census reports the process's raw
 * command line, where the JSON argument carries Windows argv quoting: every
 * `"` is written `\"`, and backslashes before a quote are doubled. A path such
 * as `C:\Users\me` is JSON-escaped to `C:\\Users\\me` inside the config, so
 * substring matching against the real path fails there.
 *
 * These helpers undo the argv quoting (Windows only) and JSON-decode field
 * values, so every matcher compares decoded values on both platforms. Whether a
 * process is a shellper at all is `shellperConfigOf` (#2201): by what it runs,
 * the exact argv on Windows, the executable's name and the argv on POSIX.
 */

import { homedir } from 'node:os';
import path from 'node:path';
import { isWindows } from '../lib/platform.js';
import { sameWindowsPath } from '../lib/platform/windows/host-paths.js';
import { readJsonStringField } from './shellper-config-field.js';
import { splitWindowsCommandLine } from '../lib/platform/windows/command-line.js';
import { shellperTransport } from '../lib/platform/shellper-transport.js';
import { SHELLPER_SCRIPT_NAME as SHELLPER_MARKER } from './shellper-script.js';

/**
 * The command line as matchers should read it: the raw `ps` argv on POSIX, the
 * argv-unquoted text on Windows.
 */
export function shellperArgvText(cmdline: string): string {
  return shellperTransport().commandLineText(cmdline);
}

/**
 * One process as a process table reports it, for the readers here: a `ProcessCensusEntry` is one.
 */
export interface ProcessLine {
  /** The joined argv on POSIX (`ps -o args`), the raw command line on Windows. */
  readonly cmdline: string;
  /**
   * POSIX: the file name of the executable the process runs, as the kernel knows it: macOS
   * `ps -o ucomm`, Linux `/proc/<pid>/exe` (see `ProcessCensusEntry.program`). Its arguments cannot
   * change it (`ps -o comm` is argv[0] on macOS and can). Absent when it could not be read, and on
   * Windows, where the argv is exact instead.
   */
  readonly program?: string;
}

/** A runtime's file name, as Tower starts a shellper with it (`process.execPath`): `node` or `nodejs`. */
const NODE_RUNTIME = /^node(?:js)?(?:\.exe)?$/i;
/** The runtime in a joined POSIX argv: `node`/`nodejs`, bare or as an absolute path. */
const RUNTIME = String.raw`(?:(?:/|[A-Za-z]:[\\/]|\\\\)(?:[^"]*?[\\/])?)?node(?:js)?(?:\.exe)?`;
/** `<runtime> <script>`, the script a path whose file name is `SHELLPER_MARKER`. */
const SHELLPER_HEAD = new RegExp(String.raw`^${RUNTIME}\s+(?:[^"]*?[\\/])?${SHELLPER_MARKER.replace('.', '\\.')}$`, 'i');
/** An option (`-e`, `--model`): a shellper's runtime is given its script and config, nothing else. */
const OPTION = /\s-\S/;

function fileName(p: string): string {
  return p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
}

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * The config of a POSIX shellper from its joined argv, by the line's shape alone: `<runtime>
 * <…/shellper-main.js> <json-config>`, no option, the config a JSON object to the end of the line.
 * Not an identity on its own: `shellperConfigOf` also asks what the process runs.
 */
function configOfJoinedArgv(argvText: string): string | null {
  const text = argvText.trim();
  for (let at = text.indexOf(SHELLPER_MARKER); at !== -1; at = text.indexOf(SHELLPER_MARKER, at + 1)) {
    const end = at + SHELLPER_MARKER.length;
    const gap = /^\s+/.exec(text.slice(end));
    if (!gap || text[end + gap[0].length] !== '{') continue;
    const head = text.slice(0, end);
    if (OPTION.test(head) || !SHELLPER_HEAD.test(head)) continue;
    const config = text.slice(end + gap[0].length);
    if (isJsonObject(config)) return config;
  }
  return null;
}

/**
 * The config of a shellper from its exact argv: the runtime, the entry script, the config, and
 * nothing else.
 */
function configOfArgv(argv: readonly string[]): string | null {
  if (argv.length !== 3) return null;
  const [runtime, script, config] = argv;
  if (!NODE_RUNTIME.test(fileName(runtime)) || fileName(script).toLowerCase() !== SHELLPER_MARKER) return null;
  return isJsonObject(config) ? config : null;
}

/**
 * The JSON config argument of a shellper, as text; null when the process is not a shellper.
 *
 * A process is a shellper by what it runs, `<node> <…/shellper-main.js> <json-config>` and nothing
 * else: the script's name anywhere else on a command line does not make one (#2201: an agent whose
 * prompt names it, or ends in a shellper's launch line, or a program given such a line).
 *
 * - Windows (`windows`, the host's platform unless given): the argv is exact, split from the raw
 *   command line as `CommandLineToArgvW` does. Exactly three arguments: a runtime whose file name
 *   is `node`/`nodejs`(`.exe`), a script whose file name is `shellper-main.js`, a JSON object.
 * - POSIX: `ps` joins argv with spaces and cannot say where one argument ends, so the executable
 *   is asked separately: `program` must be `node`/`nodejs`, and the joined line must be the
 *   runtime, then the script as its script argument, then the config running to the end of the
 *   line, with no option (` -x`) anywhere before the config. A process whose program was not read
 *   is not a shellper. `program` is the kernel's: macOS `ps -o ucomm`, the exec'd file's name;
 *   Linux the file name of `/proc/<pid>/exe`, symlinks resolved and a ` (deleted)` suffix dropped
 *   (a Node upgrade under a running Tower), never `ucomm`, which there is the main thread's name
 *   (Node v26.15.0: `node-MainThread`). Version managers: Tower spawns with `process.execPath`, the
 *   real file, so the link names that file. Measured: the CI toolcache
 *   (`…/hostedtoolcache/node/<v>/x64/bin/node`), fnm (`…/fnm/node-versions/<v>/installation/bin/node`)
 *   and Homebrew (`…/Cellar/node/<v>/bin/node`) all resolve to a file named `node`; nvm, Volta,
 *   asdf and mise are not measured.
 *
 * The limits, both ways. POSIX: a process whose executable IS node, given no options, whose
 * arguments end in `<path>/shellper-main.js <JSON object>` reads as a shellper (for example
 * `node /x/launcher.js /opt/codev/dist/terminal/shellper-main.js {"cwd":…}`): the joined line
 * cannot tell its script from its arguments. Every agent Codev starts carries options. Windows:
 * the program is argv[0] as its parent wrote it. The other way: a real shellper whose runtime has
 * another name than `node`/`nodejs`, whose program the process table could not read, or (POSIX)
 * whose runtime or script path holds ` -` before a character, is not read as one: it is left
 * running, and named by whatever asks (cleanup keeps the folder), never stopped as someone else's.
 */
export function shellperConfigOf(proc: ProcessLine, windows: boolean = isWindows()): string | null {
  if (windows) return configOfArgv(splitWindowsCommandLine(proc.cmdline));
  if (proc.program === undefined || !NODE_RUNTIME.test(proc.program)) return null;
  return configOfJoinedArgv(proc.cmdline);
}

/** Whether a process is a shellper (`shellperConfigOf`). */
export function isShellperProcess(proc: ProcessLine, windows: boolean = isWindows()): boolean {
  return shellperConfigOf(proc, windows) !== null;
}

/**
 * POSIX: a process whose line has a shellper's shape but whose program the process table did not
 * give (another user's process, one gone between the reads, or a failed read). It is not a
 * shellper; a reader that stops shellpers names it rather than stop it.
 */
export function isUnreadShellper(proc: ProcessLine, windows: boolean = isWindows()): boolean {
  return !windows && proc.program === undefined && configOfJoinedArgv(proc.cmdline) !== null;
}

/**
 * `isUnreadShellper`, for the Tower whose socket directory is `socketDir`: its config's
 * `socketPath` is in that directory, the scope a read shellper gets (`isShellperInScope`). Another
 * user's shellper, whose program Linux will not show this user, names its own socket directory,
 * so it never holds up this Tower's readers. Always false on Windows, where nothing is unread.
 */
export function isUnreadShellperInScope(proc: ProcessLine, socketDir: string): boolean {
  if (isWindows() || proc.program !== undefined) return false;
  return socketPathInDir(socketPathOfConfig(configOfJoinedArgv(proc.cmdline)), socketDir);
}

/** The `socketPath` field of a config argument, parsed whole; null when absent or empty. */
function socketPathOfConfig(config: string | null): string | null {
  if (config === null) return null;
  const socketPath = (JSON.parse(config) as { socketPath?: unknown }).socketPath;
  return typeof socketPath === 'string' && socketPath !== '' ? socketPath : null;
}

/** Whether a POSIX `socketPath` is a socket directly in `socketDir`. */
function socketPathInDir(socketPath: string | null, socketDir: string): boolean {
  return socketPath !== null && path.posix.dirname(path.posix.normalize(socketPath)) === path.posix.resolve(socketDir);
}

/**
 * The `socketPath` of a POSIX shellper's config: the config argument, parsed whole. Parsing it,
 * rather than searching the line, means a path that appears in another field (`cwd`, an argument,
 * an environment variable's name or value) is never taken for the socket (#2117). Null when the
 * process is not a shellper or the config names no socket.
 */
export function shellperSocketPath(proc: ProcessLine): string | null {
  return socketPathOfConfig(shellperConfigOf(proc, false));
}

/**
 * Whether `proc` is the shellper serving `socketPath` (#2221): a shellper (`shellperConfigOf`)
 * whose config names exactly that endpoint, a session's own (a named pipe on Windows).
 */
export function isShellperOnSocket(proc: ProcessLine, socketPath: string): boolean {
  return socketPathOfConfig(shellperConfigOf(proc)) === socketPath;
}

/**
 * True when `proc` is a shellper launched by the Tower instance whose socket directory is
 * `socketDir`.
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
 * False for a process that is not a shellper (`shellperConfigOf`).
 */
export function isShellperInScope(proc: ProcessLine, socketDir: string): boolean {
  if (isWindows()) {
    const config = shellperConfigOf(proc, true);
    const configured = config === null ? null : readJsonStringField(config, 'socketDir');
    return configured !== null && sameWindowsPath(configured, socketDir);
  }
  return socketPathInDir(shellperSocketPath(proc), socketDir);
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
 * sessions on the same machine. `unread` are processes with a shellper's line for this Tower whose
 * program could not be read (`isUnreadShellperInScope`): in neither list, never stopped. `selfPid`
 * (the caller) is in none.
 */
export function shellpersOfTower(
  entries: ReadonlyArray<{ pid: number } & ProcessLine>,
  socketDir: string,
  selfPid: number = process.pid,
): { ours: number[]; others: number[]; unread: number[] } {
  const ours: number[] = [];
  const others: number[] = [];
  const unread: number[] = [];
  for (const entry of entries) {
    if (entry.pid === selfPid) continue;
    if (isUnreadShellperInScope(entry, socketDir)) unread.push(entry.pid);
    if (!isShellperProcess(entry)) continue;
    (isShellperInScope(entry, socketDir) ? ours : others).push(entry.pid);
  }
  return { ours, others, unread };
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
