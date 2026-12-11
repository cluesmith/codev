/**
 * What uses a builder worktree (Spec 1448, part 3 of `afx cleanup`'s rule): processes running
 * from it, and integration paths that resolve into it.
 *
 * A process uses the worktree when its working directory is the worktree or inside it, or when
 * its command line names the worktree's path at a path boundary (`.builders/air-17` never
 * matches `.builders/air-1709`). Each user is then attributed to the session it runs in, by
 * walking its parents up to a session root: a live Codev terminal's process, or a shellper.
 *
 *   - The builder's own session (its recorded terminal, and that terminal's process tree) is not
 *     a blocker: cleanup stops it itself.
 *   - A shellper running in the worktree that no live Codev terminal owns is an orphan from a
 *     crashed or restarted session, as `afx cleanup` has always killed them (#389): not a blocker.
 *   - Another live Codev terminal opened in it is a blocker, named as that terminal (an
 *     `afx dev` server says how to stop it). A process another terminal started in the worktree
 *     is named as itself.
 *   - With Tower's terminal list unreadable, no shellper but the builder's own can be told from
 *     another terminal's, so each one blocks.
 *   - Anything else is a blocker named by pid and command line.
 *
 * The classifier is pure: the process table, the working directories and Tower's terminal list
 * are read by the caller (`cleanup-verdict.ts`) and handed in, so tests need no live process.
 */

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ProcessCensusEntry } from '../../lib/platform/processes.js';
import { readJsonStringField } from '../../terminal/shellper-config-field.js';
import { isUnreadShellper, shellperConfigOf } from '../../terminal/shellper-cmdline.js';
import { UNPRINTABLE_CHAR } from './unprintable.js';
import { printable } from './worktree-hold.js';

/** Which platform's path and command-line rules apply. */
export type HostKind = 'posix' | 'win32';

export function hostKind(platform: NodeJS.Platform = process.platform): HostKind {
  return platform === 'win32' ? 'win32' : 'posix';
}

/** A live Codev terminal, as Tower lists it. For a shellper-backed terminal, `pid` is the shellper's. */
export interface LiveTerminal {
  id: string;
  pid: number;
  label: string;
}

/** Tower's terminal list, or why it could not be read (`unreachable` when nothing answered). */
export type TerminalsRead = { ok: true; terminals: LiveTerminal[] } | { ok: false; reason: string; unreachable: boolean };

/** The label `afx dev` gives its terminal (`commands/dev.ts`). */
export const DEV_TERMINAL_PREFIX = 'Dev: ';

/**
 * Tower's `GET /api/terminals` body as the classifier's list. A terminal that has exited, or has
 * no process, is left out; a body of any other shape is a failed read, never an empty list.
 */
export function parseTerminalList(data: unknown): TerminalsRead {
  const bad: TerminalsRead = { ok: false, unreachable: false, reason: 'Tower returned a terminal list cleanup cannot read' };
  const list = typeof data === 'object' && data !== null ? (data as { terminals?: unknown }).terminals : undefined;
  if (!Array.isArray(list)) return bad;
  const terminals: LiveTerminal[] = [];
  for (const item of list as unknown[]) {
    if (typeof item !== 'object' || item === null) return bad;
    const { id, pid, label, status } = item as Record<string, unknown>;
    if (typeof id !== 'string' || typeof pid !== 'number' || !Number.isInteger(pid)) return bad;
    if (pid <= 0 || status === 'exited') continue;
    terminals.push({ id, pid, label: typeof label === 'string' ? label : '' });
  }
  return { ok: true, terminals };
}

export interface UsersInput {
  census: readonly ProcessCensusEntry[];
  /** Working directories by pid; null where the platform cannot tell (native Windows). */
  cwds: ReadonlyMap<number, string> | null;
  /** The worktree's path as git lists it. */
  worktree: string;
  /** Its real path (lowercase on Windows, as `comparablePath` spells it). */
  worktreeReal: string;
  terminals: TerminalsRead;
  /** The builder's recorded terminal id; null for a worktree with no registry row. */
  ownTerminalId: string | null;
  /** The shellper pid recorded for that terminal, which still names it while Tower is down. */
  recordedOwnPid: number | null;
  /** The cleanup process: it and its descendants are never users. */
  selfPid: number;
  host: HostKind;
}

export type WorktreeBlocker =
  /** A process with no Codev session above it, or under a session that is not one cleanup stops. */
  | { kind: 'process'; pid: number; command: string }
  /** Another live Codev terminal running in the worktree. */
  | { kind: 'terminal'; pid: number; terminal: LiveTerminal }
  /** A shellper in the worktree whose owner cannot be told, because Tower's list is unreadable. */
  | { kind: 'unowned-shellper'; pid: number; towerUnreachable: boolean };

export interface WorktreeUsers {
  /** The shellpers cleanup stops itself: the builder's own and the orphans, as census entries (Windows teardown needs each one's creation time and config). */
  stop: ProcessCensusEntry[];
  /** Everything else using the worktree, one entry per process, terminal or shellper, by pid. */
  blockers: WorktreeBlocker[];
}

function pathApi(host: HostKind): path.PlatformPath {
  return host === 'win32' ? path.win32 : path.posix;
}

/** Whether `child` is `parent` or inside it. Both are compared as spelled (lowercased on Windows). */
export function isPathInside(child: string, parent: string, host: HostKind = hostKind()): boolean {
  const api = pathApi(host);
  const fold = (p: string): string => (host === 'win32' ? p.toLowerCase() : p);
  const rel = api.relative(fold(parent), fold(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel));
}

/** Characters that continue a path name: a match followed by one is a longer name (`air-17` in `air-1709`). */
const NAME_CHAR = /[A-Za-z0-9._~-]/;
/** Characters a path occurrence may not follow: one preceded by them is the tail of a longer path. */
const PATH_CHAR = /[A-Za-z0-9._~/\\-]/;

/** The spellings of the worktree a command line may carry. */
function spellings(input: Pick<UsersInput, 'worktree' | 'worktreeReal' | 'host'>): string[] {
  const forms = new Set<string>();
  for (const p of [input.worktree, input.worktreeReal]) {
    if (input.host === 'win32') {
      const lower = p.toLowerCase();
      forms.add(lower);
      forms.add(lower.replace(/\\/g, '/'));
      // A shellper's JSON config escapes each backslash.
      forms.add(lower.replace(/\\/g, '\\\\'));
    } else {
      forms.add(p);
    }
  }
  return [...forms].filter((f) => f !== '');
}

/** Whether `cmdline` names the worktree or a path inside it, at a path boundary on both sides. */
export function commandLineNames(cmdline: string, input: Pick<UsersInput, 'worktree' | 'worktreeReal' | 'host'>): boolean {
  const text = input.host === 'win32' ? cmdline.toLowerCase() : cmdline;
  for (const spelling of spellings(input)) {
    let at = text.indexOf(spelling);
    while (at !== -1) {
      const before = at === 0 ? '' : text[at - 1];
      const after = text[at + spelling.length] ?? '';
      if (!PATH_CHAR.test(before) && !NAME_CHAR.test(after)) return true;
      at = text.indexOf(spelling, at + 1);
    }
  }
  return false;
}

/**
 * Whether the process is a shellper: by what it runs (its program, then the script and config its
 * runtime is given), never by text on its command line (#2201). A process whose program the census
 * could not read is not one: it is a process in the folder, named, never stopped.
 */
function isShellper(entry: ProcessCensusEntry, host: HostKind): boolean {
  return shellperConfigOf(entry, host === 'win32') !== null;
}

/** A shellper's `cwd`, from its JSON config argument and nothing else on its command line. */
export function shellperCwd(entry: ProcessCensusEntry, host: HostKind): string | null {
  const config = shellperConfigOf(entry, host === 'win32');
  return config === null ? null : readJsonStringField(config, 'cwd');
}

/** Parent links are followed at most this far: a cycle in a stale table cannot loop. */
const MAX_DEPTH = 64;

export function classifyWorktreeUsers(input: UsersInput): WorktreeUsers {
  const { census, host } = input;
  const byPid = new Map(census.map((e) => [e.pid, e]));
  const inWorktree = (p: string | null | undefined): boolean =>
    p != null && (isPathInside(p, input.worktreeReal, host) || isPathInside(p, input.worktree, host));
  const shellperInWorktree = (e: ProcessCensusEntry): boolean => inWorktree(shellperCwd(e, host));
  const uses = (e: ProcessCensusEntry): boolean =>
    inWorktree(input.cwds?.get(e.pid)) || shellperInWorktree(e) || commandLineNames(e.cmdline, input);

  const terminalsByPid = new Map<number, LiveTerminal>();
  if (input.terminals.ok) for (const t of input.terminals.terminals) terminalsByPid.set(t.pid, t);

  // The builder's own session roots: its terminal in Tower's list, and the shellper recorded for
  // it, when that pid is still a shellper in this worktree that Tower does not give to another.
  const own = new Set<number>();
  if (input.ownTerminalId !== null) {
    for (const t of terminalsByPid.values()) if (t.id === input.ownTerminalId) own.add(t.pid);
  }
  if (input.recordedOwnPid !== null) {
    const recorded = byPid.get(input.recordedOwnPid);
    const listedAs = terminalsByPid.get(input.recordedOwnPid);
    if (recorded && shellperInWorktree(recorded) && (listedAs === undefined || listedAs.id === input.ownTerminalId)) {
      own.add(recorded.pid);
    }
  }

  const sessionRoot = (entry: ProcessCensusEntry): ProcessCensusEntry | null => {
    let current: ProcessCensusEntry | undefined = entry;
    for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
      if (terminalsByPid.has(current.pid) || own.has(current.pid) || isShellper(current, host)) return current;
      if (current.ppid === current.pid) return null;
      current = byPid.get(current.ppid);
    }
    return null;
  };

  // Cleanup itself and its own children (the `git -C <worktree>` reads it runs while the table
  // is read) are never users.
  const isSelfOrChild = (entry: ProcessCensusEntry): boolean => {
    let current: ProcessCensusEntry | undefined = entry;
    for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
      if (current.pid === input.selfPid || current.ppid === input.selfPid) return true;
      if (current.ppid === current.pid) return false;
      current = byPid.get(current.ppid);
    }
    return false;
  };

  const stop = new Map<number, ProcessCensusEntry>();
  const blockers = new Map<string, WorktreeBlocker>();
  for (const entry of census) {
    if (!uses(entry) || isSelfOrChild(entry)) continue;
    const root = sessionRoot(entry);
    if (root) {
      if (own.has(root.pid)) {
        if (isShellper(root, host)) stop.set(root.pid, root);
        // A shellper's line whose program the census could not read is not stopped: named (#2201).
        else if (isUnreadShellper(root, host === 'win32')) blockers.set(`process:${root.pid}`, { kind: 'process', pid: root.pid, command: root.cmdline });
        continue;
      }
      // A terminal opened in the worktree (an `afx dev` server, a shell) is named as that
      // terminal; a process another terminal started there is named as itself.
      const terminal = terminalsByPid.get(root.pid);
      if (terminal && uses(root)) {
        blockers.set(`terminal:${terminal.id}`, { kind: 'terminal', pid: terminal.pid, terminal });
        continue;
      }
      if (isShellper(root, host) && shellperInWorktree(root)) {
        if (input.terminals.ok) stop.set(root.pid, root);
        else blockers.set(`shellper:${root.pid}`, { kind: 'unowned-shellper', pid: root.pid, towerUnreachable: input.terminals.unreachable });
        continue;
      }
    }
    blockers.set(`process:${entry.pid}`, { kind: 'process', pid: entry.pid, command: entry.cmdline });
  }
  return {
    stop: [...stop.values()].sort((a, b) => a.pid - b.pid),
    blockers: [...blockers.values()].sort((a, b) => a.pid - b.pid),
  };
}

/** A command line as a reason prints it: one line, unprintable characters escaped, cut to `max`. */
export function commandText(cmdline: string, max = 120): string {
  const flat = printable(cmdline.replace(/[ \t\r\n]+/g, ' ').trim());
  if (flat === '') return '(command line not readable)';
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// =============================================================================
// Integration paths
// =============================================================================

export type IntegrationSetting = { ok: true; paths: string[] } | { ok: false; reason: string };

/**
 * `cleanup.integrationPaths`: absent is none; otherwise an array of non-empty strings, each
 * absolute or starting with `~/`. `source` names the file that set it, for the reason.
 */
export function integrationPathsSetting(raw: unknown, source: string | null, host: HostKind = hostKind()): IntegrationSetting {
  if (raw === undefined) return { ok: true, paths: [] };
  const where = source ? ` (in ${source})` : '';
  const fail = (problem: string): IntegrationSetting => ({ ok: false, reason: `cleanup.integrationPaths ${problem}${where}` });
  if (!Array.isArray(raw)) return fail('must be an array of paths');
  for (const item of raw as unknown[]) {
    if (typeof item !== 'string' || item.trim() === '') return fail(`must contain only non-empty strings (got ${JSON.stringify(item)})`);
    if (UNPRINTABLE_CHAR.test(item)) return fail(`entry ${JSON.stringify(item)} contains a control character`);
    if (!item.startsWith('~/') && !pathApi(host).isAbsolute(item)) return fail(`entry ${JSON.stringify(item)} is relative; each must be absolute or start with ~/`);
  }
  return { ok: true, paths: raw as string[] };
}

/** Why an integration path counts against removal. */
export type IntegrationFinding = { path: string; kind: 'resolves-into' } | { path: string; kind: 'unreadable'; why: string };

const MISSING = new Set(['ENOENT', 'ENOTDIR']);
const MAX_LINKS = 40;

function errnoOf(err: unknown): string {
  return (err as NodeJS.ErrnoException)?.code ?? '';
}

function errnoText(err: unknown): string {
  switch (errnoOf(err)) {
    case 'EACCES':
      return 'permission denied';
    case 'EPERM':
      return 'operation not permitted';
    case 'ELOOP':
      return 'too many levels of symbolic links';
    default:
      return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Where `p` leads through every symbolic link, for a path that may not exist: the real path when
 * it does; when it does not, a link is followed by hand (so a dangling link still says where it
 * points), and a missing name is resolved through its parent. Any error but "missing" throws.
 */
function whereItLeads(p: string, budget: { links: number }): string {
  try {
    return realpathSync.native(p);
  } catch (err) {
    if (!MISSING.has(errnoOf(err))) throw err;
  }
  let isLink = false;
  try {
    isLink = lstatSync(p).isSymbolicLink();
  } catch (err) {
    if (!MISSING.has(errnoOf(err))) throw err;
    const parent = path.dirname(p);
    return parent === p ? p : path.join(whereItLeads(parent, budget), path.basename(p));
  }
  if (!isLink) return p;
  if (--budget.links < 0) throw Object.assign(new Error('too many levels of symbolic links'), { code: 'ELOOP' });
  return whereItLeads(path.resolve(path.dirname(p), readlinkSync(p)), budget);
}

/**
 * Each configured path that resolves into the worktree, or that could not be read. A path that
 * does not exist, and leads nowhere inside the worktree, is not a finding.
 */
export function probeIntegrationPaths(paths: readonly string[], worktreeReal: string, homeDir: string = homedir()): IntegrationFinding[] {
  const findings: IntegrationFinding[] = [];
  for (const configured of paths) {
    const expanded = configured.startsWith('~/') ? path.join(homeDir, configured.slice(2)) : configured;
    try {
      if (isPathInside(whereItLeads(path.resolve(expanded), { links: MAX_LINKS }), worktreeReal)) {
        findings.push({ path: configured, kind: 'resolves-into' });
      }
    } catch (err) {
      findings.push({ path: configured, kind: 'unreadable', why: errnoText(err) });
    }
  }
  return findings;
}
