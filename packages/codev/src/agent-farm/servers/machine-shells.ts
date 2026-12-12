/**
 * Machine shells (Spec 2225): shells opened from Tower's machine page, belonging to no workspace.
 *
 * A machine shell is the shell a workspace shell runs, started in the person's home directory and
 * held by a session process (a shellper), so it outlives Tower. Its record is a `terminal_sessions`
 * row in machine scope: NULL workspace, type `shell`, its number as the role (`shell-<n>`), its name
 * as the label. Its terminal id, its session process's id and that row's key are one id, so a
 * reconnect after a Tower restart looks like a creation, and `afx rename` finds it by
 * `SHELLPER_SESSION_ID` with no lookup.
 *
 * Its live terminal is held by the terminal manager, never in `workspaceTerminals`: nothing here
 * registers a workspace.
 *
 * The record ends only when the shell has: the session manager's `session-exit` (its program
 * exited), a session process that is provably gone (no such process, or its number reused) or that
 * refuses its identity, or a Close. The terminal's own `exit` is not an end: it also fires when
 * Tower merely lost the connection. Tower stopping deletes nothing. Unlike the Machine Manager, a
 * machine shell is never started again once it has ended.
 *
 * Opening, closing, renaming and every reconnect run one at a time, so two opens at once get
 * different numbers and two renames at once different names.
 */

import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import type { MachineShell, MachineShellRefusalCode } from '@cluesmith/codev-types';
import { loadMachineConfig } from '../../lib/config.js';
import { defaultInteractiveShell } from '../../lib/platform.js';
import { commandLaunch } from '../../lib/platform/command-launch.js';
import type { Launch } from '../../lib/host-executable.js';
import { sanitizeAgentEnv, withTowerPort, TOWER_PORT_ENV } from '../../lib/agent-env.js';
import { getGlobalDb } from '../db/index.js';
import { resolveCommand } from '../utils/config.js';
import { defaultSessionOptions } from '../../terminal/index.js';
import { isIdentityRefused, isShellperPidReused, type SessionManager } from '../../terminal/session-manager.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';
import { persistableCommand, uniqueShellLabel } from './tower-utils.js';
import {
  capRingSeed,
  getTerminalManager,
  processExists,
  rowReconnectAuth,
  rowShellperSessionId,
  saveMachineShellSession,
} from './tower-terminals.js';
import type { DbTerminalSession } from './tower-types.js';

/** How often a shell Tower could not reach is tried again, at most: as long as Tower holds a lost connection's terminal. */
export const MACHINE_SHELL_RETRY_MS = 30_000;

export interface MachineShellsDeps {
  log: (level: 'INFO' | 'ERROR' | 'WARN', msg: string) => void;
  /** Tower's port, set as `CODEV_TOWER_PORT` and `TOWER_PORT` in each shell. */
  towerPort?: number;
  shellperManager: SessionManager | null;
  /**
   * End a connected terminal and its whole process tree (`stopTerminal`): whether Tower had it, and
   * the session process's pid when that outlived the kill.
   */
  stopTerminal: (terminalId: string) => Promise<{ found: boolean; notEndedPid: number | null }>;
}

/** A refusal the routes answer with its code. `message` is the sentence the page shows. */
export class MachineShellError extends Error {
  constructor(readonly code: MachineShellRefusalCode, message: string) {
    super(message);
    this.name = 'MachineShellError';
  }
}

// ============================================================================
// Module state
// ============================================================================

let _deps: MachineShellsDeps | null = null;
let _queue: Promise<unknown> = Promise.resolve();
/** Shells being closed: left out of the list, and their exit is Close's to record. */
const _closing = new Set<string>();
/**
 * Every terminal that has been a machine shell's in this Tower. Listings of workspace terminals
 * leave these out for as long as the terminal manager holds them. Terminal ids are never reused.
 */
const _machineShellTerminals = new Set<string>();
/** Shells Tower could not reach: when it last tried, and why it failed. */
const _unreachable = new Map<string, { at: number; reason: string }>();
/**
 * Sessions an open or a reconnect is waiting on, and whether their program's exit (`session-exit`)
 * came meanwhile. Only that exit proves the shell ended: the session manager also lets a session go
 * when it merely lost the connection (`declareSessionDead`), so its no longer holding one proves nothing.
 */
const _exitWatch = new Map<string, boolean>();

/** Run `op` after every earlier one has finished; its own failure does not block the next. */
function serialise<T>(op: () => Promise<T>): Promise<T> {
  const run = _queue.then(op, op);
  _queue = run.catch(() => undefined);
  return run;
}

function onSessionExit(sessionId: string): void {
  if (_exitWatch.has(sessionId)) _exitWatch.set(sessionId, true);
  // A shell being closed: Close decides its record, from what the kill did.
  if (_closing.has(sessionId)) return;
  const row = machineShellRow(sessionId);
  if (!row) return;
  deleteRow(sessionId);
  _deps?.log('INFO', `Machine shell ${shellName(row)} (${sessionId}) exited; its record is removed`);
}

export function initMachineShells(deps: MachineShellsDeps): void {
  _deps = deps;
  deps.shellperManager?.on('session-exit', onSessionExit);
}

/** Forget the module state. Each shell's session process outlives Tower; the next Tower reconnects it. */
export function shutdownMachineShells(): void {
  _deps?.shellperManager?.off('session-exit', onSessionExit);
  _deps = null;
  _queue = Promise.resolve();
  _closing.clear();
  _unreachable.clear();
  _exitWatch.clear();
  _machineShellTerminals.clear();
}

/** Whether the module is wired up: before that, every request is `STARTING_UP`. */
export function machineShellsReady(): boolean {
  return _deps !== null;
}

/**
 * Whether `terminalId` is, or was, a machine shell's: listings that show workspace terminals leave
 * it out, live or ended.
 */
export function isMachineShellTerminal(terminalId: string): boolean {
  return _machineShellTerminals.has(terminalId);
}

/** Whether `id` is a machine shell's recorded id: one that has not ended. */
export function isMachineShellRow(id: string): boolean {
  return machineShellRow(id) !== null;
}

function requireDeps(): MachineShellsDeps {
  if (!_deps) throw new MachineShellError('STARTING_UP', 'Tower is still starting up. Try again shortly.');
  return _deps;
}

// ============================================================================
// Records
// ============================================================================

function machineShellRow(id: string): DbTerminalSession | null {
  const row = getGlobalDb()
    .prepare("SELECT * FROM terminal_sessions WHERE id = ? AND workspace_path IS NULL AND type = 'shell'")
    .get(id) as DbTerminalSession | undefined;
  return row ?? null;
}

/** Every machine shell's row, by number. */
function machineShellRows(): DbTerminalSession[] {
  const rows = getGlobalDb()
    .prepare("SELECT * FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'shell'")
    .all() as DbTerminalSession[];
  return rows.sort((a, b) => shellNumber(a) - shellNumber(b));
}

function deleteRow(id: string): void {
  getGlobalDb().prepare('DELETE FROM terminal_sessions WHERE id = ?').run(id);
  _unreachable.delete(id);
}

/** Its number, from its role (`shell-<n>`); 0 for a row that records none. */
function shellNumber(row: DbTerminalSession): number {
  const match = /^shell-(\d+)$/.exec(row.role_id ?? '');
  return match ? Number(match[1]) : 0;
}

function shellName(row: DbTerminalSession): string {
  return row.label ?? `Shell ${shellNumber(row)}`;
}

/**
 * A new shell's number and name: one more than the highest number listed, else 1; and "Shell <n>",
 * the number moved on past any name another shell has been renamed to.
 */
export function nextShellNumberAndName(rows: Array<Pick<DbTerminalSession, 'role_id' | 'label'>>): { number: number; name: string } {
  const names = new Set(rows.map((row) => row.label));
  let number = rows.reduce((highest, row) => Math.max(highest, shellNumber(row as DbTerminalSession)), 0) + 1;
  while (names.has(`Shell ${number}`)) number++;
  return { number, name: `Shell ${number}` };
}

// ============================================================================
// How a machine shell is started
// ============================================================================

/**
 * A machine shell's environment: Tower's own, less what a workspace shell also loses (the Claude
 * Code session markers; a builder's, an architect's workspace's and the Machine Manager's marks)
 * and less `CODEV_ARCHITECT_NAME`; plus its own id, which `afx rename` reads, and this Tower's port.
 */
export function machineShellEnv(baseEnv: NodeJS.ProcessEnv, towerPort: number | undefined, sessionId: string): Record<string, string> {
  const env = sanitizeAgentEnv(baseEnv);
  delete env.CODEV_ARCHITECT_NAME;
  env.SHELLPER_SESSION_ID = sessionId;
  const withPort = withTowerPort(env, towerPort);
  withPort.TOWER_PORT = withPort[TOWER_PORT_ENV];
  return withPort;
}

/** The machine config's `shell.shell`, or the host's default: read only where it is used (Windows). */
function machineConfiguredShell(): string {
  return resolveCommand(loadMachineConfig().shell?.shell, defaultInteractiveShell());
}

/** The home directory of the account Tower runs as: `$HOME`, or `USERPROFILE` on Windows. */
function homeDirectory(): string {
  const home = os.homedir();
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(home).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!home || !isDirectory) throw new Error(`the home directory ${home || '(none)'} is not there`);
  return home;
}

function couldNotOpen(reason: string): MachineShellError {
  return new MachineShellError('SHELL_FAILED', `Could not open a shell: ${reason}`);
}

// ============================================================================
// Open
// ============================================================================

/**
 * Open a machine shell. Refused at Tower's terminal limit before anything is started. A failure
 * after its session process started ends that process and drops its terminal and any record, so
 * nothing is listed or left running. Answers the shell, even one whose program has already exited
 * (its record is then gone too, and the page says it has ended).
 */
export function openMachineShell(): Promise<MachineShell> {
  return serialise(async () => {
    const deps = requireDeps();
    const manager = getTerminalManager();
    // A machine shell Tower cannot reach is no longer among the terminals it holds once its lost
    // connection's terminal is dropped, yet its process runs and its record stays: it counts too.
    const unheld = machineShellRows().filter((row) => !manager.getSession(row.id)).length;
    if (manager.atLimit(unheld)) {
      throw new MachineShellError('MAX_SESSIONS', `Tower has ${manager.maxSessions} terminals open, its limit. Close one and try again.`);
    }
    const shellperManager = deps.shellperManager;
    if (!shellperManager) throw couldNotOpen('Tower has no session processes, and a machine shell must survive a Tower restart');

    let home: string;
    let launch: Launch;
    try {
      home = homeDirectory();
      launch = commandLaunch().machineShell(machineConfiguredShell);
    } catch (err) {
      throw couldNotOpen((err as Error).message);
    }
    const { number, name } = nextShellNumberAndName(machineShellRows());
    const id = crypto.randomUUID();

    _exitWatch.set(id, false);
    try {
      let client: IShellperClient;
      try {
        client = await shellperManager.createSession({
          sessionId: id,
          command: launch.command,
          args: launch.args,
          cwd: home,
          env: machineShellEnv(process.env, deps.towerPort, id),
          ...defaultSessionOptions(),
        });
      } catch (err) {
        throw couldNotOpen((err as Error).message);
      }

      // From here on a failure must not leave a session process running unrecorded.
      let terminalMade = false;
      try {
        // Read before awaiting the replay: an instantly-exiting child can remove the session (#1198).
        const info = shellperManager.getSessionInfo(id);
        if (!info) throw new Error('its session process ended as soon as it started');
        const replay = await client.waitForReplay();

        _machineShellTerminals.add(id);
        manager.createSessionRaw({ label: name, cwd: home, id, command: launch.command, args: launch.args });
        terminalMade = true;
        const ptySession = manager.getSession(id);
        ptySession?.attachShellper(client, replay, info.pid, id);
        saveMachineShellSession({
          terminalId: id,
          number,
          name,
          shellperSocket: info.socketPath,
          shellperPid: info.pid,
          shellperStartTime: info.startTime,
          cwd: home,
          command: persistableCommand(ptySession) ?? launch.command,
          shellperAuth: { sessionId: info.shellperSessionId, secret: info.secret },
        });
        // Its exit may have come before its record, when there was nothing to remove: the record goes now.
        if (_exitWatch.get(id)) {
          deleteRow(id);
          deps.log('INFO', `Machine shell ${name} (${id}) exited as soon as it opened`);
          return { id, name, state: 'running' };
        }
        // Let go with no exit: only the connection was lost, and the shell may still run. The record stays.
        // Tower holds its terminal, in its close grace, so it is `running` as the list will say; once the
        // grace ends the list says `unreachable`, and from then a reconnect comes within 30 seconds.
        if (!shellperManager.holdsSession(id)) {
          deps.log('WARN', `Machine shell ${name} (${id}): Tower lost its connection to session process ${info.pid} as it opened; keeping its record`);
          return { id, name, state: 'running' };
        }
        deps.log('INFO', `Opened machine shell ${name} in ${home} → ${id} (session process ${info.pid})`);
        return { id, name, state: 'running' };
      } catch (err) {
        await rollbackOpen(deps, shellperManager, id, terminalMade);
        throw couldNotOpen((err as Error).message);
      }
    } finally {
      _exitWatch.delete(id);
    }
  });
}

/** Undo an open that failed after its session process started. Each step is attempted whatever the others do. */
async function rollbackOpen(deps: MachineShellsDeps, shellperManager: SessionManager, id: string, terminalMade: boolean): Promise<void> {
  deps.log('WARN', `Opening a machine shell failed after its session process started; ending session ${id}`);
  if (terminalMade) {
    try {
      await getTerminalManager().killSession(id);
    } catch (err) {
      deps.log('WARN', `Could not remove machine shell terminal ${id}: ${(err as Error).message}`);
    }
  }
  try {
    await shellperManager.killSession(id);
  } catch (err) {
    deps.log('WARN', `Could not end machine shell session ${id}: ${(err as Error).message}`);
  }
  try {
    deleteRow(id);
  } catch (err) {
    deps.log('WARN', `Could not remove machine shell record ${id}: ${(err as Error).message}`);
  }
}

// ============================================================================
// Reconnect
// ============================================================================

type ReconnectOutcome = { kind: 'running' } | { kind: 'gone' } | { kind: 'unreachable'; reason: string };

/** Whether a row's session process is provably gone (dead, or its pid reused), so its row may go (#1686, #1877). */
async function rowIsProvablyGone(row: DbTerminalSession): Promise<boolean> {
  if (row.shellper_pid === null || !processExists(row.shellper_pid)) return true;
  return isShellperPidReused(row.shellper_pid, row.shellper_start_time);
}

function unreachable(row: DbTerminalSession, reason: string): ReconnectOutcome {
  _unreachable.set(row.id, { at: Date.now(), reason });
  return { kind: 'unreachable', reason };
}

function lostConnectionReason(pid: number | null): string {
  return `Tower lost its connection to its session process (pid ${pid}) and tries again within 30 seconds`;
}

/** Make its terminal, with its own id, and attach the connection to it. */
function attach(row: DbTerminalSession, client: IShellperClient, replay: Buffer, adopted: boolean): void {
  const manager = getTerminalManager();
  _machineShellTerminals.add(row.id);
  manager.createSessionRaw({ label: shellName(row), cwd: row.cwd ?? os.homedir(), id: row.id, command: row.command ?? undefined });
  const ptySession = manager.getSession(row.id);
  if (!ptySession) throw new Error(`Tower made no terminal for it`);
  ptySession.attachShellper(
    client,
    adopted ? capRingSeed(replay, row.id) : replay,
    row.shellper_pid!,
    rowShellperSessionId(row),
    adopted ? { mirrorSeed: replay, adopted: true } : undefined,
  );
}

/**
 * Reconnect one recorded shell, for a caller already in turn: at Tower's start, when the list is
 * read, and before a Close. Its session process is never signalled here.
 *
 * - Not answered and provably gone, or refused on identity: the row is deleted.
 * - Not answered but alive: kept, unreachable.
 * - Answered: its terminal is made with the same id, unless its exit came with the replay, when the
 *   row is deleted; or unless the connection was lost again before it was attached, when the row is
 *   kept, unreachable.
 */
async function reconnectRow(id: string): Promise<ReconnectOutcome> {
  const deps = requireDeps();
  const row = machineShellRow(id);
  if (!row) return { kind: 'gone' };
  const manager = getTerminalManager();
  const existing = manager.getSession(id);
  if (existing?.status === 'running') return { kind: 'running' };
  if (existing) return unreachable(row, lostConnectionReason(row.shellper_pid));

  const shellperManager = deps.shellperManager;
  if (!shellperManager) return unreachable(row, 'Tower has no session processes to reach it with');
  if (!row.shellper_socket || row.shellper_pid === null || row.shellper_start_time === null) {
    deps.log('INFO', `Removing machine shell row ${id}: it records no session process`);
    deleteRow(id);
    return { kind: 'gone' };
  }

  // The session manager re-established a lost connection after Tower dropped the terminal: take it.
  const held = shellperManager.listSessions().get(id);
  if (held) {
    try {
      attach(row, held, Buffer.alloc(0), false);
    } catch (err) {
      return unreachable(row, (err as Error).message);
    }
    _unreachable.delete(id);
    deps.log('INFO', `Re-attached machine shell ${shellName(row)} → ${id}`);
    return { kind: 'running' };
  }

  _exitWatch.set(id, false);
  try {
    return await reconnectAndAttach(row, shellperManager, deps);
  } finally {
    _exitWatch.delete(id);
  }
}

/** `reconnectRow`'s connection to a recorded session process, with its exit watched for (`_exitWatch`). */
async function reconnectAndAttach(row: DbTerminalSession, shellperManager: SessionManager, deps: MachineShellsDeps): Promise<ReconnectOutcome> {
  const id = row.id;
  const client = await shellperManager.reconnectSession(
    id, row.shellper_socket!, row.shellper_pid!, row.shellper_start_time!, undefined, rowReconnectAuth(row),
  );
  if (isIdentityRefused(client)) {
    deps.log('WARN', `Machine shell row ${id} refused reconnect on identity; removing the row without signalling pid ${row.shellper_pid}`);
    deleteRow(id);
    return { kind: 'gone' };
  }
  if (!client) {
    if (await rowIsProvablyGone(row)) {
      deps.log('INFO', `Machine shell row ${id}: its session process is gone; removing the row`);
      deleteRow(id);
      return { kind: 'gone' };
    }
    deps.log('WARN', `Machine shell row ${id}: reconnect failed but pid ${row.shellper_pid} is alive; keeping the row`);
    return unreachable(row, `its session process (pid ${row.shellper_pid}) is running, but Tower could not connect to it; Tower tries again every 30 seconds, and ending that process removes it`);
  }

  const replay = await client.waitForReplay();
  // Its exit came with the replay: it ended while Tower was stopped, and its record goes.
  if (_exitWatch.get(id)) {
    deps.log('INFO', `Machine shell ${shellName(row)} (${id}) had exited; removing its record`);
    deleteRow(id);
    return { kind: 'gone' };
  }
  // Let go with no exit: the connection was lost again, and the shell may still run. The record stays.
  if (!shellperManager.holdsSession(id)) {
    deps.log('WARN', `Machine shell row ${id}: the connection to pid ${row.shellper_pid} was lost as it was made; keeping the row`);
    return unreachable(row, lostConnectionReason(row.shellper_pid));
  }
  try {
    attach(row, client, replay, true);
  } catch (err) {
    // The session manager keeps the connection: the next try takes it.
    return unreachable(row, (err as Error).message);
  }
  _unreachable.delete(id);
  deps.log('INFO', `Reconnected machine shell ${shellName(row)} → ${id} (session process ${row.shellper_pid})`);
  return { kind: 'running' };
}

/**
 * The startup reconcile's machine shell branch: reconnect each recorded shell, before the #341
 * orphan sweep. One row's failure does not stop the others.
 */
export function adoptMachineShells(rows: DbTerminalSession[]): Promise<void> {
  return serialise(async () => {
    const deps = _deps;
    if (!deps) return;
    for (const row of rows) {
      try {
        await reconnectRow(row.id);
      } catch (err) {
        deps.log('ERROR', `Machine shell row ${row.id}: reconnect failed: ${(err as Error).message}`);
      }
    }
  });
}

// ============================================================================
// List
// ============================================================================

/**
 * Every machine shell, by number. One whose terminal Tower holds and runs is `running`. Any other is
 * tried again, at most once every 30 seconds, and is `running`, gone from the list, or
 * `unreachable`. While Tower still holds a lost connection's terminal it is not tried: the terminal
 * manager drops that terminal 30 seconds after, and the next read tries. Shells being closed are
 * left out.
 */
export async function listMachineShells(): Promise<MachineShell[]> {
  requireDeps();
  const shells: MachineShell[] = [];
  for (const row of machineShellRows()) {
    if (_closing.has(row.id)) continue;
    const shell = await describe(row);
    if (shell) shells.push(shell);
  }
  return shells;
}

async function describe(row: DbTerminalSession): Promise<MachineShell | null> {
  const name = shellName(row);
  const ptySession = getTerminalManager().getSession(row.id);
  if (ptySession?.status === 'running') return { id: row.id, name, state: 'running' };
  if (ptySession) return { id: row.id, name, state: 'unreachable', reason: lostConnectionReason(row.shellper_pid) };

  const last = _unreachable.get(row.id);
  if (last && Date.now() - last.at < MACHINE_SHELL_RETRY_MS) {
    return { id: row.id, name, state: 'unreachable', reason: last.reason };
  }
  const outcome = await serialise(() => reconnectRow(row.id));
  if (outcome.kind === 'gone' || _closing.has(row.id)) return null;
  if (outcome.kind === 'running') return { id: row.id, name: shellName(machineShellRow(row.id) ?? row), state: 'running' };
  return { id: row.id, name, state: 'unreachable', reason: outcome.reason };
}

// ============================================================================
// Close
// ============================================================================

function notFound(id: string): MachineShellError {
  return new MachineShellError('NOT_FOUND', `No machine shell ${id} is open; it may have ended or been closed elsewhere.`);
}

/**
 * Close a machine shell: end its processes and remove its record. One whose terminal Tower does not
 * hold is reconnected first, once; still not reached, it is `UNREACHABLE` and nothing is signalled.
 * When its session process outlives the kill, the record stays and the answer says so.
 */
export function closeMachineShell(id: string): Promise<void> {
  return serialise(async () => {
    const deps = requireDeps();
    const row = machineShellRow(id);
    if (!row) throw notFound(id);
    const name = shellName(row);
    _closing.add(id);
    try {
      const ptySession = getTerminalManager().getSession(id);
      if (!ptySession) {
        const outcome = await reconnectRow(id);
        if (outcome.kind === 'gone') throw notFound(id);
        if (outcome.kind === 'unreachable') throw new MachineShellError('UNREACHABLE', `Could not close ${name}: ${outcome.reason}`);
      } else if (ptySession.status !== 'running') {
        throw new MachineShellError('UNREACHABLE', `Could not close ${name}: ${lostConnectionReason(row.shellper_pid)}`);
      }
      // Close ends a connected shell through its connection (`stopTerminal`), which takes its whole
      // process tree; `signalRecordedProcess` is for a process Tower knows only by a recorded id, and
      // Close never signals one: a shell it cannot connect to is UNREACHABLE above.
      let notEndedPid: number | null;
      try {
        ({ notEndedPid } = await deps.stopTerminal(id));
      } catch (err) {
        throw new MachineShellError('SHELL_FAILED', `Could not close ${name}: ${(err as Error).message}`);
      }
      if (notEndedPid !== null) {
        throw new MachineShellError('SHELL_FAILED', `Could not close ${name}: its session process (pid ${notEndedPid}) did not end`);
      }
      deleteRow(id);
      deps.log('INFO', `Closed machine shell ${name} (${id})`);
    } finally {
      _closing.delete(id);
    }
  });
}

// ============================================================================
// Rename
// ============================================================================

/**
 * Rename a machine shell (`afx rename` inside it), keeping its number: `requested`, or with "-1",
 * "-2", … added when another machine shell has that name. Answers the name given.
 */
export function renameMachineShell(id: string, requested: string): Promise<string> {
  return serialise(async () => {
    requireDeps();
    if (!machineShellRow(id)) throw notFound(id);
    const taken = new Set<string>();
    for (const row of machineShellRows()) {
      if (row.id !== id && row.label !== null) taken.add(row.label);
    }
    const name = uniqueShellLabel(requested, taken);
    getGlobalDb().prepare('UPDATE terminal_sessions SET label = ? WHERE id = ?').run(name, id);
    const ptySession = getTerminalManager().getSession(id);
    if (ptySession) ptySession.label = name;
    return name;
  });
}
