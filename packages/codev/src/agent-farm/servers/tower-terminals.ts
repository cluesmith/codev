/**
 * Terminal state management for tower server.
 * Spec 0105: Tower Server Decomposition — Phase 4
 *
 * Contains: terminal session CRUD, file tab persistence, shell ID allocation,
 * terminal reconciliation, and terminal list assembly.
 */

import fs from 'node:fs';
import path from 'node:path';
import { AGENT_FARM_DIR, encodeWorkspacePath } from '../lib/tower-client.js';
import type { TerminalType } from '@cluesmith/codev-sdk/tower-client';
import { isBuilderWorktreePath } from '@cluesmith/codev-sdk/builder-worktree';
import { architectLaunchFields, architectLaunchFor } from './architect-launch.js';
import { sanitizeAgentEnv, withTowerPort, ARCHITECT_WORKSPACE_ENV } from '../../lib/agent-env.js';
import { getGlobalDb } from '../db/index.js';
import {
  saveFileTab as saveFileTabToDb,
  deleteFileTab as deleteFileTabFromDb,
  deleteFileTabsForWorkspace as deleteFileTabsForWorkspaceFromDb,
  deleteFileTabsByPathPrefix as deleteFileTabsByPathPrefixFromDb,
  loadFileTabsForWorkspace as loadFileTabsFromDb,
} from '../utils/file-tabs.js';
import type { FileTab } from '../utils/file-tabs.js';
import { TerminalManager, DEFAULT_DISK_LOG_MAX_BYTES } from '../../terminal/index.js';

/**
 * Extract shellper session UUID from socket path (Spec 468).
 * Socket format: shellper-<UUID>.sock
 */
/**
 * #1198: cap the replay seeded into an adopted PtySession's ring buffer.
 * A long-lived full-screen TUI session's replay can be many MB of
 * newline-free history; seeding it whole means every subsequent viewer
 * attach ships the entire payload to xterm.js in one bracketed write
 * (multi-second parse, webview stalls). Seed only the most recent bytes:
 * the client's post-connect resize nudge repaints full-screen apps, and the
 * shellper retains the full history.
 */
// Exported for the Spec 1313 adopt-path regression test (#1361): a >1 MiB replay
// capped here to the last 1 MiB can seed the gate mirror born-torn → fail-safe HOLD.
export const RING_SEED_MAX_BYTES = 1024 * 1024; // 1MB

export function capRingSeed(replayData: Buffer, sessionId: string): Buffer {
  if (replayData.length <= RING_SEED_MAX_BYTES) return replayData;
  _deps?.log('INFO', `Session ${sessionId} replay is ${replayData.length} bytes; seeding the most recent ${RING_SEED_MAX_BYTES}`);
  return replayData.subarray(replayData.length - RING_SEED_MAX_BYTES);
}

function extractShellperSessionId(socketPath: string | null): string | null {
  if (!socketPath) return null;
  const match = path.basename(socketPath).match(/^shellper-(.+)\.sock$/);
  return match ? match[1] : null;
}

/**
 * The shellper session id for a row (Spec 1658): the persisted column, else the
 * legacy `shellper-<id>.sock` basename (pre-v19 POSIX rows), else the row id.
 */
export function rowShellperSessionId(dbSession: DbTerminalSession): string {
  return dbSession.shellper_session_id ?? extractShellperSessionId(dbSession.shellper_socket) ?? dbSession.id;
}

/** What a Windows reconnect needs from the row to authenticate (Spec 1658). */
export function rowReconnectAuth(dbSession: DbTerminalSession): ReconnectAuth {
  return {
    shellperSessionId: dbSession.shellper_session_id ?? extractShellperSessionId(dbSession.shellper_socket),
    secret: dbSession.shellper_secret,
  };
}

/** The row's shellper identity columns, carried forward when a row is re-saved. */
export function rowShellperAuth(dbSession: DbTerminalSession): ShellperRowAuth {
  return { sessionId: dbSession.shellper_session_id, secret: dbSession.shellper_secret };
}
import { isIdentityRefused, isShellperPidReused, type SessionManager, type ReconnectRestartOptions, type ReconnectAuth } from '../../terminal/session-manager.js';
import type { PtySession } from '../../terminal/pty-session.js';
import type { WorkspaceTerminals, TerminalEntry, DbTerminalSession, DbWorkspaceTerminalSession, ShellperRowAuth } from './tower-types.js';
import { isMachineManagerSession, isMachineShellSession, isWorkspaceSession } from './tower-types.js';
import {
  normalizeWorkspacePath,
  buildArchitectReconnectRestartOptions,
  persistableCommand,
  logSessionIdentity,
} from './tower-utils.js';
import { signalRecordedProcess } from './recorded-process.js';
import { setArchitectByName } from '../state.js';
import { isIntentionallyStopping } from './tower-instances.js';
import { isWindows } from '../../lib/platform.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { isHostPathAtOrUnder } from '../../lib/host-paths.js';
import { homedir, tmpdir } from 'node:os';

// ============================================================================
// Module-private state (lifecycle driven by orchestrator)
// ============================================================================

let _deps: TerminalDeps | null = null;

/**
 * A workspace-keyed map whose keys are canonical on Windows (Spec 1658, M6).
 *
 * Tower is handed workspace paths in more than one spelling on Windows (VS Code's
 * `c:\repo`, Git Bash's `C:\repo`, a raw `?workspace=` query parameter), and many
 * callsites look the registry up with the path exactly as they received it.
 * Canonicalizing inside the map's own accessors makes every one of them agree,
 * rather than relying on each callsite to normalize first. On POSIX `workspaceKey`
 * is the identity, so the map behaves exactly like a plain `Map` there.
 */
export class WorkspaceKeyedMap<V> extends Map<string, V> {
  override get(key: string): V | undefined {
    return super.get(workspaceKey(key));
  }

  override set(key: string, value: V): this {
    return super.set(workspaceKey(key), value);
  }

  override has(key: string): boolean {
    return super.has(workspaceKey(key));
  }

  override delete(key: string): boolean {
    return super.delete(workspaceKey(key));
  }
}

/** Workspace terminal registry — tracks which terminals belong to which workspace */
const workspaceTerminals = new WorkspaceKeyedMap<WorkspaceTerminals>();

/** Global TerminalManager instance (lazy singleton) */
let terminalManager: TerminalManager | null = null;

/** True while reconcileTerminalSessions() is running — blocks on-the-fly reconnection (Bugfix #274) */
let _reconciling = false;

// ============================================================================
// Dependency injection interface
// ============================================================================

/** Minimal dependencies required by the terminal module */
export interface TerminalDeps {
  /** Logging function */
  log: (level: 'INFO' | 'ERROR' | 'WARN', msg: string) => void;
  /** Tower's listening port, set as `CODEV_TOWER_PORT` on every architect restart env (Spec 1595). */
  towerPort?: number;
  /** Shellper session manager for persistent terminals */
  shellperManager: SessionManager | null;
  /** Register a known workspace path (from tower-instances) */
  registerKnownWorkspace: (workspacePath: string) => void;
  /** Get all known workspace paths (from tower-instances) */
  getKnownWorkspacePaths: () => string[];
  /**
   * Spec 2041: the startup reconcile's Machine Manager branch. Given the Machine Manager's
   * persisted rows, and only those (Spec 2225: a machine shell's row has no workspace either),
   * which the workspace passes below never judge, it reconnects one (or, when the Machine Manager
   * is configured off, stops it and removes its row). Runs inside the reconcile, so before the
   * #341 orphan sweep. Absent, the rows are left as they are.
   */
  adoptMachineManagerSessions?: (rows: DbTerminalSession[]) => Promise<void>;
  /**
   * Spec 2225: the startup reconcile's machine shell branch. Given the machine shells' persisted
   * rows, which the workspace passes below never judge, it reconnects each whose session process
   * answers and deletes the row of one provably gone, signalling nothing. Runs inside the
   * reconcile, so before the #341 orphan sweep. Absent, the rows are left as they are.
   */
  adoptMachineShells?: (rows: DbTerminalSession[]) => Promise<void>;
}

// ============================================================================
// Lifecycle
// ============================================================================

/** Initialize the terminal module with external dependencies */
export function initTerminals(deps: TerminalDeps): void {
  _deps = deps;
}

/** Check if reconciliation is currently in progress (Bugfix #274) */
export function isReconciling(): boolean {
  return _reconciling;
}

/**
 * Log through the terminal module's injected logger; a no-op before init.
 * Exists so sibling modules without their own `TerminalDeps` (the WS attach
 * handler's replay-snapshot fallback line, PIR #1354) share Tower's log sink.
 */
export function logTerminal(level: 'INFO' | 'ERROR' | 'WARN', msg: string): void {
  _deps?.log(level, msg);
}

// ============================================================================
// Startup-readiness barrier (#997)
// ============================================================================
//
// On a Tower restart the HTTP server begins serving before
// reconcileTerminalSessions() has re-registered persistent (shellper-backed)
// sessions in the workspaceTerminals map. During that window /api/state,
// /api/overview, and WS upgrades see a half-populated role→terminalId map and
// a client cannot distinguish "successor not registered yet" from "session
// gone". This barrier lets the readers of reconcile's output wait until the
// startup reconcile has settled exactly once.
//
// Unlike isReconciling() (false both before and after reconcile), this is a
// monotonic "has the startup reconcile completed" signal: it flips false→true
// once and stays true (outside test resets). It is resolved in
// reconcileTerminalSessions()'s finally — including the early !_deps return and
// a thrown reconcile — so a failed or skipped reconcile can never wedge serving
// forever (non-blocking-on-failure).

let _startupReconcileSettled = false;
let _resolveStartupReady!: () => void;
let _startupReadyPromise = new Promise<void>((resolve) => { _resolveStartupReady = resolve; });

/** Defensive cap on how long a request waits for the barrier (env-overridable). */
const STARTUP_READY_TIMEOUT_MS = Math.max(
  parseInt(process.env.CODEV_STARTUP_READY_TIMEOUT_MS || '10000', 10) || 10000,
  0,
);

/** Mark the startup reconcile as settled (idempotent); releases any waiters. */
export function markStartupReconcileSettled(): void {
  if (_startupReconcileSettled) return;
  _startupReconcileSettled = true;
  _resolveStartupReady();
}

/** Synchronous readiness check — true once the startup reconcile completed (#997). Served by GET /health. */
export function isStartupReconcileSettled(): boolean {
  return _startupReconcileSettled;
}

/**
 * Await completion of the startup reconcile (#997). Resolves immediately once
 * settled. Bounded by `timeoutMs` (default {@link STARTUP_READY_TIMEOUT_MS}) as
 * defense against a pathological reconcile that never returns: on timeout it
 * logs and resolves anyway, so a single request degrades to possibly-incomplete
 * state rather than hanging forever. Pass 0 to wait indefinitely.
 */
export function whenStartupReconcileSettled(timeoutMs: number = STARTUP_READY_TIMEOUT_MS): Promise<void> {
  if (_startupReconcileSettled) return Promise.resolve();
  if (timeoutMs <= 0) return _startupReadyPromise;
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      _deps?.log('WARN', `Startup reconcile not settled within ${timeoutMs}ms — serving possibly-incomplete terminal state`);
      resolve();
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    _startupReadyPromise.then(finish);
  });
}

/** Test-only: reset the barrier to its pre-reconcile pending state. */
export function __resetStartupReconcileSettledForTest(): void {
  _startupReconcileSettled = false;
  _startupReadyPromise = new Promise<void>((resolve) => { _resolveStartupReady = resolve; });
}

/** Tear down the terminal module. Resolves once its local sessions' teardowns have signalled. */
export function shutdownTerminals(): Promise<void> {
  const done = terminalManager ? terminalManager.shutdown() : Promise.resolve();
  terminalManager = null;
  _deps = null;
  return done;
}

// ============================================================================
// Accessors for shared state
// ============================================================================

/** Get the workspace terminals registry (returns the Map reference) */
export function getWorkspaceTerminals(): WorkspaceKeyedMap<WorkspaceTerminals> {
  return workspaceTerminals;
}

/**
 * Get or create the global TerminalManager instance.
 * Uses a temporary directory as workspaceRoot since terminals can be for any workspace.
 */
export function getTerminalManager(): TerminalManager {
  if (!terminalManager) {
    // POSIX keeps its `/tmp` fallback; Windows has no HOME by default (Spec 1658).
    let workspaceRoot = process.env.HOME || '/tmp';
    if (isWindows()) {
      workspaceRoot = homedir();
    }
    terminalManager = new TerminalManager({
      workspaceRoot: workspaceRoot,
      logDir: path.join(AGENT_FARM_DIR, 'logs'),
      maxSessions: 100,
      ringBufferLines: 10000,
      diskLogEnabled: true,
      diskLogMaxBytes: DEFAULT_DISK_LOG_MAX_BYTES,
      reconnectTimeoutMs: 300_000,
    });
  }
  return terminalManager;
}

// ============================================================================
// Terminal session CRUD
// ============================================================================

/**
 * Get or create workspace terminal registry entry.
 * On first access for a workspace, hydrates file tabs from SQLite so
 * persisted tabs are available immediately (not just after /api/state).
 */
export function getWorkspaceTerminalsEntry(workspacePath: string): WorkspaceTerminals {
  // Spec 1658 (M6): one spelling per directory on Windows (identity on POSIX), so
  // the file tabs below load under the same key the registry stores.
  workspacePath = workspaceKey(workspacePath);
  let entry = workspaceTerminals.get(workspacePath);
  if (!entry) {
    entry = { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: loadFileTabsForWorkspace(workspacePath) };
    workspaceTerminals.set(workspacePath, entry);
  }
  // Migration: ensure fileTabs exists for older entries
  if (!entry.fileTabs) {
    entry.fileTabs = new Map();
  }
  // Migration (Spec 755): ensure architects exists for older entries
  if (!entry.architects) {
    entry.architects = new Map();
  }
  return entry;
}

/**
 * Get the wsTerminals entry for a workspace after rehydrating it from SQLite
 * and reconnecting any missing shellper sessions. Use this in any HTTP route
 * that reads wsTerminals to build a UI response — it ensures the read sees
 * a freshly-reconciled entry instead of whatever drift has accumulated since
 * the last write.
 *
 * Bugfix #718: /api/overview previously read wsTerminals directly while
 * /api/state had its own ad-hoc rehydration call. The two endpoints diverged
 * after any state-loss event (Tower restart with non-shellper sessions,
 * crashed builders, etc.), and the extension's sidebar showed empty while
 * the dashboard self-healed. Centralizing the read path here keeps every
 * future endpoint consistent without each having to remember to opt in.
 */
export async function getRehydratedTerminalsEntry(workspacePath: string): Promise<WorkspaceTerminals> {
  return (await getRehydratedWorkspace(workspacePath)).entry;
}

/**
 * {@link getRehydratedTerminalsEntry}, with the terminals the rehydrating read found: the list
 * `getInstances` decides `running` from (Issue #2156: /api/state reads nothing of a stopped
 * workspace's config, and asks this rather than reading the terminals a second time).
 */
export async function getRehydratedWorkspace(workspacePath: string): Promise<{ entry: WorkspaceTerminals; terminals: TerminalEntry[] }> {
  // #997: wait for the startup reconcile to finish re-registering persistent
  // sessions before reading the map, so /api/state and /api/overview return a
  // complete role→terminalId mapping on the first post-restart read.
  await whenStartupReconcileSettled();
  const proxyUrl = `/workspace/${encodeWorkspacePath(workspacePath)}/`;
  const { terminals } = await getTerminalsForWorkspace(workspacePath, proxyUrl);
  // Spec 2041: a read, so no get-or-create. A path with no slot (nothing running, and never
  // written to) is answered from an entry that is not kept: its file tabs, and no terminals.
  const entry = workspaceTerminals.get(workspaceKey(workspacePath))
    ?? { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: loadFileTabsForWorkspace(workspaceKey(workspacePath)) };
  return { entry, terminals };
}

/**
 * Generate next shell ID for a workspace
 */
export function getNextShellId(workspacePath: string): string {
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  let maxId = 0;
  for (const id of entry.shells.keys()) {
    const num = parseInt(id.replace('shell-', ''), 10);
    if (!isNaN(num) && num > maxId) maxId = num;
  }
  return `shell-${maxId + 1}`;
}

/**
 * Save a terminal session to SQLite.
 * Guards against race conditions by checking if workspace is still active.
 */
export function saveTerminalSession(
  terminalId: string,
  workspacePath: string,
  type: TerminalType,
  roleId: string | null,
  pid: number | null,
  shellperSocket: string | null = null,
  shellperPid: number | null = null,
  shellperStartTime: number | null = null,
  label: string | null = null,
  cwd: string | null = null,
  command: string | null = null,
  shellperAuth: ShellperRowAuth | null = null,
): void {
  try {
    const normalizedPath = normalizeWorkspacePath(workspacePath);

    // Race condition guard: only save if workspace is still in the active registry
    // This prevents zombie rows when stop races with session creation
    if (!workspaceTerminals.has(normalizedPath) && !workspaceTerminals.has(workspacePath)) {
      _deps?.log('INFO', `Skipping session save - workspace no longer active: ${workspacePath}`);
      return;
    }

    // #2221: a terminal with no shellper records when its own process started, which is how a later
    // reconcile tells that process from one that has taken its id. The row's own `created_at`
    // cannot say: the write waits for the database, longer than start times are matched to.
    const startTime = shellperPid === null ? terminalManager?.getSession(terminalId)?.startedAt ?? null : shellperStartTime;

    const db = getGlobalDb();
    db.prepare(`
      INSERT OR REPLACE INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd, command, shellper_session_id, shellper_secret)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(terminalId, normalizedPath, type, roleId, pid, shellperSocket, shellperPid, startTime, label, cwd, command,
      shellperAuth?.sessionId ?? null, shellperAuth?.secret ?? null);
    _deps?.log('INFO', `Saved terminal session to SQLite: ${terminalId} (${type}) for ${path.basename(normalizedPath)}`);
  } catch (err) {
    _deps?.log('WARN', `Failed to save terminal session: ${(err as Error).message}`);
  }
}

/**
 * Spec 2041: save the Machine Manager's terminal session, in machine scope (NULL workspace).
 * Unlike {@link saveTerminalSession} there is no workspace registry to guard against, and
 * nothing is registered as a known workspace. Throws on failure: the caller decides.
 */
export function saveMachineManagerSession(row: {
  terminalId: string;
  pid: number | null;
  shellperSocket: string | null;
  shellperPid: number | null;
  shellperStartTime: number | null;
  cwd: string;
  command: string | null;
  shellperAuth: ShellperRowAuth | null;
}): void {
  getGlobalDb().prepare(`
    INSERT OR REPLACE INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd, command, shellper_session_id, shellper_secret)
    VALUES (?, NULL, 'machine-manager', NULL, ?, ?, ?, ?, 'Machine Manager', ?, ?, ?, ?)
  `).run(row.terminalId, row.pid, row.shellperSocket, row.shellperPid, row.shellperStartTime, row.cwd, row.command,
    row.shellperAuth?.sessionId ?? null, row.shellperAuth?.secret ?? null);
  _deps?.log('INFO', `Saved the Machine Manager's terminal session to SQLite: ${row.terminalId}`);
}

/**
 * Spec 2225: save a machine shell's terminal session, in machine scope (NULL workspace, type
 * `shell`), its number as the role (`shell-<n>`) and its name as the label. Its terminal id,
 * its session process's id and the row's key are one id. Throws on failure: the caller decides.
 */
export function saveMachineShellSession(row: {
  terminalId: string;
  number: number;
  name: string;
  shellperSocket: string;
  shellperPid: number;
  shellperStartTime: number;
  cwd: string;
  command: string | null;
  shellperAuth: ShellperRowAuth | null;
}): void {
  getGlobalDb().prepare(`
    INSERT OR REPLACE INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd, command, shellper_session_id, shellper_secret)
    VALUES (?, NULL, 'shell', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(row.terminalId, `shell-${row.number}`, row.shellperPid, row.shellperSocket, row.shellperPid, row.shellperStartTime,
    row.name, row.cwd, row.command, row.shellperAuth?.sessionId ?? null, row.shellperAuth?.secret ?? null);
  _deps?.log('INFO', `Saved machine shell ${row.name}'s terminal session to SQLite: ${row.terminalId}`);
}

/**
 * Update the label of a terminal session in SQLite (Spec 468).
 */
export function updateTerminalLabel(terminalId: string, label: string): void {
  try {
    const db = getGlobalDb();
    db.prepare('UPDATE terminal_sessions SET label = ? WHERE id = ?').run(label, terminalId);
  } catch (err) {
    _deps?.log('WARN', `Failed to update terminal label: ${(err as Error).message}`);
  }
}

/**
 * Update the launch command of a terminal session in SQLite (PIR #1475).
 *
 * For attach sites that are NOT followed by a row rewrite — currently just the
 * in-place `session-reconnected` re-attach in `tower-server.ts`, where a freshly
 * connected client can bring a changed identity to an existing `PtySession` with
 * no save behind it. Sites that already re-save the row (the two reconcile paths)
 * must pass the hydrated value into `saveTerminalSession` instead: they DELETE and
 * re-INSERT the row, which would silently wipe an UPDATE written at attach time.
 *
 * No-ops when the value is unchanged, so a steady-state Tower writes at most once
 * per session.
 *
 * Never DOWNGRADES a known row to NULL. `null` here means "this attach produced no
 * identity" — a legacy shellper, or a WELCOME whose payload failed validation — and
 * that is an absence of news, not news that the recorded command is wrong. Writing
 * it through would erase a good row and, worse, hand the Spec 1313 self-heal a
 * NULL it would then re-heal from config, converting a rejected frame into a
 * silent identity change. Only a stated identity may rewrite the row.
 */
export function updateTerminalCommand(terminalId: string, command: string | null): void {
  if (command === null) return;
  try {
    const db = getGlobalDb();
    const row = db.prepare('SELECT command FROM terminal_sessions WHERE id = ?').get(terminalId) as
      | { command: string | null }
      | undefined;
    if (!row || row.command === command) return;
    db.prepare('UPDATE terminal_sessions SET command = ? WHERE id = ?').run(command, terminalId);
    _deps?.log('INFO', `Terminal ${terminalId} identity updated: ${row.command ?? 'null'} -> ${command ?? 'null'}`);
  } catch (err) {
    _deps?.log('WARN', `Failed to update terminal command: ${(err as Error).message}`);
  }
}

/**
 * Get a terminal session row by its primary key (Spec 468).
 */
export function getTerminalSessionById(terminalId: string): DbTerminalSession | null {
  try {
    const db = getGlobalDb();
    return db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get(terminalId) as DbTerminalSession | null;
  } catch {
    return null;
  }
}

/**
 * Get labels of all active shell sessions in a workspace (Spec 468, for dedup).
 */
export function getActiveShellLabels(workspacePath: string, excludeId?: string): string[] {
  try {
    const db = getGlobalDb();
    const normalizedPath = normalizeWorkspacePath(workspacePath);
    if (excludeId) {
      const rows = db.prepare(
        "SELECT label FROM terminal_sessions WHERE workspace_path = ? AND type = 'shell' AND label IS NOT NULL AND id != ?"
      ).all(normalizedPath, excludeId) as Array<{ label: string }>;
      return rows.map(r => r.label);
    }
    const rows = db.prepare(
      "SELECT label FROM terminal_sessions WHERE workspace_path = ? AND type = 'shell' AND label IS NOT NULL"
    ).all(normalizedPath) as Array<{ label: string }>;
    return rows.map(r => r.label);
  } catch {
    return [];
  }
}

/**
 * Check if a terminal session is persistent (shellper-backed).
 * A session is persistent if it can survive a Tower restart.
 */
export function isSessionPersistent(_terminalId: string, session: PtySession): boolean {
  return session.shellperBacked;
}

/**
 * Delete a terminal session from SQLite
 */
export function deleteTerminalSession(terminalId: string): void {
  try {
    const db = getGlobalDb();
    db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run(terminalId);
  } catch (err) {
    _deps?.log('WARN', `Failed to delete terminal session: ${(err as Error).message}`);
  }
}

/**
 * Remove a terminal from the in-memory workspace registry.
 * Scans all workspaces to find and remove the terminal by its ID.
 * This is needed when a single terminal is killed (e.g. afx cleanup)
 * to keep the in-memory state consistent with SQLite.
 * Bugfix #290: afx cleanup didn't remove terminals from in-memory registry.
 */
export function removeTerminalFromRegistry(terminalId: string): void {
  for (const [, entry] of workspaceTerminals) {
    for (const [name, tid] of entry.architects) {
      if (tid === terminalId) {
        entry.architects.delete(name);
        return;
      }
    }
    for (const [builderId, tid] of entry.builders) {
      if (tid === terminalId) {
        entry.builders.delete(builderId);
        return;
      }
    }
    for (const [shellId, tid] of entry.shells) {
      if (tid === terminalId) {
        entry.shells.delete(shellId);
        return;
      }
    }
  }
}

/**
 * Delete all terminal sessions for a workspace from SQLite.
 * Normalizes path to ensure consistent cleanup regardless of how path was provided.
 */
export function deleteWorkspaceTerminalSessions(workspacePath: string): void {
  try {
    const normalizedPath = normalizeWorkspacePath(workspacePath);
    const db = getGlobalDb();

    // Delete both normalized and raw path to handle any inconsistencies
    db.prepare('DELETE FROM terminal_sessions WHERE workspace_path = ?').run(normalizedPath);
    if (normalizedPath !== workspacePath) {
      db.prepare('DELETE FROM terminal_sessions WHERE workspace_path = ?').run(workspacePath);
    }
  } catch (err) {
    _deps?.log('WARN', `Failed to delete workspace terminal sessions: ${(err as Error).message}`);
  }
}

/**
 * Get terminal sessions from SQLite for a workspace.
 * Normalizes path for consistent lookup.
 */
export function getTerminalSessionsForWorkspace(workspacePath: string): DbWorkspaceTerminalSession[] {
  try {
    const normalizedPath = normalizeWorkspacePath(workspacePath);
    const db = getGlobalDb();
    const rows = db.prepare('SELECT * FROM terminal_sessions WHERE workspace_path = ?').all(normalizedPath) as DbTerminalSession[];
    return rows.filter(isWorkspaceSession);
  } catch {
    return [];
  }
}

// ============================================================================
// File tab persistence
// ============================================================================

/**
 * Save a file tab to SQLite for persistence across Tower restarts.
 * Thin wrapper around utils/file-tabs.ts with error handling and path normalization.
 */
export function saveFileTab(id: string, workspacePath: string, filePath: string, createdAt: number): void {
  try {
    const normalizedPath = normalizeWorkspacePath(workspacePath);
    saveFileTabToDb(getGlobalDb(), id, normalizedPath, filePath, createdAt);
  } catch (err) {
    _deps?.log('WARN', `Failed to save file tab: ${(err as Error).message}`);
  }
}

/**
 * Delete a file tab from SQLite.
 * Thin wrapper around utils/file-tabs.ts with error handling.
 */
export function deleteFileTab(id: string): void {
  try {
    deleteFileTabFromDb(getGlobalDb(), id);
  } catch (err) {
    _deps?.log('WARN', `Failed to delete file tab: ${(err as Error).message}`);
  }
}

/**
 * Delete all file tabs for a workspace from SQLite and clear in-memory state.
 * Called when a workspace is stopped or fully cleaned up (Bugfix #474).
 */
export function deleteFileTabsForWorkspace(workspacePath: string): void {
  try {
    const normalizedPath = normalizeWorkspacePath(workspacePath);
    deleteFileTabsForWorkspaceFromDb(getGlobalDb(), normalizedPath);
    if (normalizedPath !== workspacePath) {
      deleteFileTabsForWorkspaceFromDb(getGlobalDb(), workspacePath);
    }
    // Clear in-memory file tabs
    const entry = workspaceTerminals.get(normalizedPath) || workspaceTerminals.get(workspacePath);
    if (entry?.fileTabs) {
      entry.fileTabs.clear();
    }
  } catch (err) {
    _deps?.log('WARN', `Failed to delete workspace file tabs: ${(err as Error).message}`);
  }
}

/**
 * Delete file tabs whose file_path is inside a given directory.
 * Used during builder cleanup to remove tabs pointing into a deleted worktree (Bugfix #474).
 * Also evicts matching entries from the in-memory registry.
 */
export function deleteFileTabsByPathPrefix(pathPrefix: string): number {
  try {
    const deleted = deleteFileTabsByPathPrefixFromDb(getGlobalDb(), pathPrefix);
    // Ensure trailing slash for boundary-safe in-memory matching
    const safePrefix = pathPrefix.endsWith(path.sep) ? pathPrefix : pathPrefix + path.sep;
    // Evict matching entries from in-memory registries
    for (const [, entry] of workspaceTerminals) {
      if (entry.fileTabs) {
        for (const [id, tab] of entry.fileTabs) {
          if (tab.path.startsWith(safePrefix)) {
            entry.fileTabs.delete(id);
          }
        }
      }
    }
    return deleted;
  } catch (err) {
    _deps?.log('WARN', `Failed to delete file tabs by path prefix: ${(err as Error).message}`);
    return 0;
  }
}

/**
 * Load file tabs for a workspace from SQLite.
 * Thin wrapper around utils/file-tabs.ts with error handling and path normalization.
 */
export function loadFileTabsForWorkspace(workspacePath: string): Map<string, FileTab> {
  try {
    const normalizedPath = normalizeWorkspacePath(workspacePath);
    return loadFileTabsFromDb(getGlobalDb(), normalizedPath);
  } catch (err) {
    _deps?.log('WARN', `Failed to load file tabs: ${(err as Error).message}`);
  }
  return new Map<string, FileTab>();
}

// ============================================================================
// Process utilities
// ============================================================================

/**
 * Check if a process is running
 */
export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Terminal reconciliation
// ============================================================================

/** POSIX temp roots a reconnect skips; Windows uses the host temp dir (Spec 1658). */
const POSIX_TEMP_ROOTS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

/** True when a workspace lives in a temp directory, so its sessions are not reconnected. */
function isTemporaryWorkspace(workspacePath: string): boolean {
  if (isWindows()) {
    const roots = [tmpdir()];
    try {
      roots.push(fs.realpathSync(tmpdir()));
    } catch { /* the unresolved form is enough */ }
    return roots.some(d => isHostPathAtOrUnder(workspacePath, d));
  }
  return POSIX_TEMP_ROOTS.some(d => isHostPathAtOrUnder(workspacePath, d));
}

/**
 * Reconcile terminal sessions on startup.
 *
 * DUAL-SOURCE STRATEGY (shellper + SQLite):
 *
 * Phase 1 — Shellper reconnection:
 *   For SQLite rows with shellper_socket IS NOT NULL, attempt to reconnect
 *   via SessionManager.reconnectSession(). Shellper processes survive Tower
 *   restarts as detached OS processes.
 *
 * Phase 2 — SQLite sweep:
 *   Any rows not matched in Phase 1 are stale → clean up.
 *
 * File tabs are the exception: they have no backing process, so SQLite is
 * the sole source of truth for their persistence (see file_tabs table).
 */
export async function reconcileTerminalSessions(): Promise<void> {
  if (!_deps) {
    // Nothing to reconcile (e.g. a non-server context). Still release the
    // readiness barrier so handlers gating on it don't wait forever (#997).
    markStartupReconcileSettled();
    return;
  }

  _reconciling = true;
  try {
    await _reconcileTerminalSessionsInner();
  } finally {
    _reconciling = false;
    // #997: the startup reconcile has completed (or failed) — release request
    // handlers waiting on the readiness barrier. Idempotent: a later reconcile
    // call (none today, but defensively) is harmless.
    markStartupReconcileSettled();
  }
}

async function _reconcileTerminalSessionsInner(): Promise<void> {
  if (!_deps) return; // Redundant guard for TypeScript narrowing
  const manager = getTerminalManager();
  const db = getGlobalDb();

  let shellperReconnected = 0;
  let orphanReconnected = 0;
  let killed = 0;
  let cleaned = 0;
  // Bugfix #1686: rows kept because reconnect failed but death was not proven
  // (the shellper pid is still alive). Counted so a reconcile that only
  // preserved rows does not misreport "No terminal sessions to reconcile".
  let unconfirmed = 0;

  // Track matched session IDs across all phases
  const matchedSessionIds = new Set<string>();
  // Spec 1658: rows whose reconnect was refused on identity (the endpoint is
  // provably not this session's shellper). Phase 2 deletes them even when the
  // recorded pid is alive, and never signals that pid: it is not ours.
  const identityRefusedIds = new Set<string>();

  // Issue #2221: rows a Phase 1 skip already dealt with; Phase 2 does not judge them again.
  const sweptIds = new Set<string>();

  /**
   * Deal with a row that will not be reconnected: end the process it recorded as `pid`, if that is
   * still running, and delete it. Every signal the reconcile sends is sent here (#2221), and only
   * to a process that matches what the row recorded. A live process that cannot be matched is left
   * alone and its row kept, as the failed reconnect below keeps one (#1686): a shellper's for a
   * later pass, another terminal's until its workspace's terminals are next listed, which deletes
   * it without a signal (`getTerminalsForWorkspace`).
   */
  const sweepRow = async (row: DbWorkspaceTerminalSession, pid: number | null): Promise<void> => {
    sweptIds.add(row.id);
    const result = await signalRecordedProcess(row, pid);
    const what = `${row.type} for ${path.basename(row.workspace_path)}`;
    if (result.outcome === 'unconfirmed') {
      _deps?.log('WARN', `Terminal session ${row.id}: pid ${pid} is alive but not identified as the process recorded (${result.reason}) — not signaled, leaving row untouched (${what})`);
      unconfirmed++;
      return;
    }
    if (result.outcome === 'signaled') {
      _deps?.log('INFO', `Killing orphaned process: PID ${pid} (${what})`);
      killed++;
    } else if (result.outcome === 'reused') {
      _deps?.log('INFO', `Terminal session ${row.id}: pid ${pid} was reused by another process (${result.reason}) — deleting stale row, pid not signaled (${what})`);
    }
    db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run(row.id);
    cleaned++;
  };

  // ---- Phase 1: Shellper reconnection ----
  let everyDbSession: DbTerminalSession[];
  try {
    everyDbSession = db.prepare('SELECT * FROM terminal_sessions').all() as DbTerminalSession[];
  } catch (err) {
    _deps.log('WARN', `Failed to read terminal sessions: ${(err as Error).message}`);
    everyDbSession = [];
  }

  // Spec 2041: a machine-scope row (the Machine Manager's, or since Spec 2225 a machine shell's)
  // has no workspace, so neither pass below may judge it: the missing-workspace and temporary-
  // workspace checks would end its process and delete its row on every Tower start. It is set
  // aside here, never probed, swept or signaled, and each kind goes to its own owner: the Machine
  // Manager is handed only its own rows, since it ends every live one past the first.
  const allDbSessions: DbWorkspaceTerminalSession[] = everyDbSession.filter(isWorkspaceSession);
  const machineManagerRows = everyDbSession.filter(isMachineManagerSession);
  const machineShellRows = everyDbSession.filter(isMachineShellSession);
  if (machineManagerRows.length > 0) {
    _deps.log('INFO', `Leaving ${machineManagerRows.length} machine-scope session row(s) to the Machine Manager`);
    if (_deps.adoptMachineManagerSessions) {
      try {
        await _deps.adoptMachineManagerSessions(machineManagerRows);
      } catch (err) {
        _deps.log('ERROR', `Machine Manager reconcile failed: ${(err as Error).message}`);
      }
    }
  }
  // Its own try/catch, so one kind's failure does not skip the other.
  if (machineShellRows.length > 0) {
    _deps.log('INFO', `Leaving ${machineShellRows.length} machine shell session row(s) to the machine shells`);
    if (_deps.adoptMachineShells) {
      try {
        await _deps.adoptMachineShells(machineShellRows);
      } catch (err) {
        _deps.log('ERROR', `Machine shell reconcile failed: ${(err as Error).message}`);
      }
    }
  }

  const shellperSessions = allDbSessions.filter(s => s.shellper_socket !== null);
  if (shellperSessions.length > 0) {
    _deps.log('INFO', `Found ${shellperSessions.length} shellper session(s) in SQLite — reconnecting...`);
  }

  // Pre-filter: remove sessions with invalid workspace paths
  interface ProbeTask {
    dbSession: DbWorkspaceTerminalSession;
    restartOptions?: ReconnectRestartOptions;
  }
  const probeTasks: ProbeTask[] = [];

  for (const dbSession of shellperSessions) {
    const workspacePath = dbSession.workspace_path;

    // Skip sessions whose workspace path doesn't exist or is in temp directory
    let skipReason: string | null = null;
    if (!fs.existsSync(workspacePath)) skipReason = `workspace path no longer exists: ${workspacePath}`;
    else if (isTemporaryWorkspace(workspacePath)) skipReason = `workspace is in temp directory: ${workspacePath}`;
    if (skipReason !== null) {
      _deps.log('INFO', `Skipping shellper session ${dbSession.id} — ${skipReason}`);
      await sweepRow(dbSession, dbSession.shellper_pid);
      continue;
    }

    if (!_deps.shellperManager) {
      _deps.log('WARN', `Shellper manager not initialized — cannot reconnect ${dbSession.id}`);
      continue;
    }

    // Build restart options for architect sessions (synchronous, no I/O)
    let restartOptions: ReconnectRestartOptions | undefined;
    if (dbSession.type === 'architect') {
      // Spec 2178 (R5): the restart is re-baked from the architect's row, its launch record,
      // never from current config, resolved by the same `architectLaunchFor` every fresh launch
      // uses (so `TOWER_ARCHITECT_CMD` still stands in for a default's command, as Spec 1313
      // needs for the legacy-row identity heal: restartOptions.command doubles as it). A record
      // that cannot run configures no auto-restart.
      // Spec 1595: Tower's port, for the restarted agent's lifecycle reporter.
      const cleanEnv = withTowerPort(sanitizeAgentEnv(process.env), _deps.towerPort);
      // Spec 786 Phase 2: preserve architect identity across shellper auto-
      // restart. Without this, the new claude process would inherit Tower's
      // CODEV_ARCHITECT_NAME (or none), and builders spawned by a restarted
      // sibling would lose affinity to the sibling. The `|| 'main'` fallback
      // covers legacy rows where role_id is null (v13 backfill should have
      // populated them; this is belt-and-suspenders). Spec 1595: the
      // workspace travels beside the name.
      const architectName = dbSession.role_id || 'main';
      cleanEnv['CODEV_ARCHITECT_NAME'] = architectName;
      cleanEnv[ARCHITECT_WORKSPACE_ENV] = workspacePath;
      // Issue #832/#1149/#1264: bake `--resume <storedId>` + a #1264 clean-exit
      // fresh-launch factory + a #1149 crash-loop fallback into the auto-restart
      // args, so a claude crash inside a live shellper revives the SAME
      // conversation. Issue #1338: a retired harness returns `undefined` here
      // (fail closed — no auto-restart into the retired binary), never a fallback
      // that relaunches it. `includeFreshLaunch: true` — this is the startup
      // reconcile path that also wires the #1264 clean-exit rerun.
      restartOptions = buildArchitectReconnectRestartOptions({
        workspacePath,
        architectName,
        launch: () => architectLaunchFor(workspacePath, architectName, { mode: 'relaunch' }),
        cleanEnv,
        includeFreshLaunch: true,
        log: _deps.log,
      });
    }

    probeTasks.push({ dbSession, restartOptions });
  }

  // Probe shellper sockets in parallel with bounded concurrency (Spec 0122 Phase 2)
  const CONCURRENCY_LIMIT = 5;
  type ProbeResult = { dbSession: DbWorkspaceTerminalSession; client: import('../../terminal/shellper-client.js').IShellperClient | null; replayData: Buffer | null; restartOptions?: ReconnectRestartOptions };
  const probeResults: ProbeResult[] = [];

  for (let i = 0; i < probeTasks.length; i += CONCURRENCY_LIMIT) {
    const batch = probeTasks.slice(i, i + CONCURRENCY_LIMIT);
    const results = await Promise.allSettled(
      batch.map(async (task): Promise<ProbeResult> => {
        const client = await _deps!.shellperManager!.reconnectSession(
          task.dbSession.id,
          task.dbSession.shellper_socket!,
          task.dbSession.shellper_pid!,
          task.dbSession.shellper_start_time!,
          task.restartOptions,
          rowReconnectAuth(task.dbSession),
        );
        if (isIdentityRefused(client)) {
          identityRefusedIds.add(task.dbSession.id);
          return { dbSession: task.dbSession, client: null, replayData: null, restartOptions: task.restartOptions };
        }
        if (!client) {
          return { dbSession: task.dbSession, client: null, replayData: null, restartOptions: task.restartOptions };
        }
        // #1198: the REPLAY frame often arrives in a separate socket read
        // after WELCOME, so a synchronous getReplayData() here raced it and
        // adopted terminals rendered blank until new output arrived. Wait
        // briefly for it. #1215: run this wait inside the same bounded-
        // concurrency batch as the connect, so waits for up to
        // CONCURRENCY_LIMIT sessions overlap instead of stacking in the
        // sequential loop below (worst case for a mostly-idle, pre-upgrade
        // fleet of shellpers was ~10s serialized; see waitForReplay() for
        // how the per-session cost itself is also bounded for legacy peers).
        // Kept UNCAPPED here; the attach below caps the ring seed and feeds the
        // mirror the full replay (PIR #1354).
        const replayData = await client.waitForReplay();
        return { dbSession: task.dbSession, client, replayData, restartOptions: task.restartOptions };
      }),
    );

    for (const result of results) {
      if (result.status === 'fulfilled') {
        probeResults.push(result.value);
      } else {
        // Find the corresponding task for error logging
        const idx = results.indexOf(result);
        const task = batch[idx];
        _deps.log('WARN', `Failed to reconnect shellper session ${task.dbSession.id}: ${result.reason?.message ?? result.reason}`);
      }
    }
  }

  // Process probe results sequentially (shared state mutations)
  for (const { dbSession, client, replayData, restartOptions } of probeResults) {
    if (!client) {
      // Bugfix #1686: reconnect returning null does NOT prove death (it also
      // covers a connect refused by another Tower client, or a transient
      // socket/fd hiccup). Death is confirmed in the Phase 2 sweep, which keeps
      // a row whose pid is still alive — so this log defers the verdict rather
      // than asserting "dead" up front.
      _deps.log('INFO', `Shellper session ${dbSession.id} reconnect failed — deferring to Phase 2 sweep for death confirmation`);
      continue; // Phase 2 confirms death before any cleanup
    }

    const workspacePath = dbSession.workspace_path;
    const sessionCwd = dbSession.cwd ?? workspacePath;
    const label = dbSession.label || (dbSession.type === 'architect' ? 'Architect' : (dbSession.role_id || 'unknown'));

    // Create a PtySession backed by the reconnected shellper client.
    // Reuse the persisted terminal id (#991) so the session keeps its identity
    // across the restart — clients holding `/ws/terminal/<id>` reconnect to the
    // same valid url instead of a dead one. Use stored cwd (worktree path for
    // builders) instead of workspace_path (Bugfix #506).
    // Spec 1313: restore the launch command so the render-gate can resolve this
    // reconnected session's profile. Architects have no `.builder-start.sh`
    // backstop, so without this a reconciled architect reverts to no-profile
    // after a Tower restart and `afx send architect` never delivers. The
    // `?? restartOptions?.command` heals pre-existing rows (persisted before this
    // column existed → `command` NULL): restartOptions.command is cmdParts[0] from
    // the CURRENT config, so an upgraded architect resolves on the first restart
    // rather than staying broken until it is manually relaunched.
    // PIR #1475: this remains the SEED — the fallback the session reports until
    // (and unless) the attached shellper states its own identity via WELCOME.
    const identitySeed = dbSession.command ?? restartOptions?.command ?? null;
    const session = manager.createSessionRaw({
      label, cwd: sessionCwd, id: dbSession.id,
      command: identitySeed ?? undefined,
    });
    const ptySession = manager.getSession(session.id);
    if (ptySession) {
      const shellperSessId = rowShellperSessionId(dbSession);
      // replayData is only null when client is null (probe batch above),
      // which the `if (!client)` guard already excluded — fall back to
      // empty defensively rather than asserting.
      const fullReplay = replayData ?? Buffer.alloc(0);
      // Ring seed capped (client fallback payload, 1 MiB); mirror seeded with the
      // full replay so the snapshot serves the real screen (PIR #1354).
      ptySession.attachShellper(client, capRingSeed(fullReplay, dbSession.id), dbSession.shellper_pid!, shellperSessId, { mirrorSeed: fullReplay, adopted: true });
      // Architect sessions with a live auto-restart config keep WebSocket clients
      // connected on exit. Gate on `restartOptions`: a retired-harness architect
      // (#1338) resolves to `undefined` here, so `reconnectSession` was told NOT to
      // configure an auto-restart (SessionManager mirrors this exactly with
      // `restartOnExit: hasRestart`). Setting the PTY flag true anyway would make
      // PtySession hold WebSocket clients in a "restarting…" wait for a process that
      // can never come back — the flag must track whether a restart is real.
      if (dbSession.type === 'architect' && restartOptions) {
        ptySession.restartOnExit = true;
      }
    }

    // Register in workspaceTerminals Map
    const entry = getWorkspaceTerminalsEntry(workspacePath);
    if (dbSession.type === 'architect') {
      // Spec 755: role_id stores the architect's name. The v13 backfill
      // populates 'main' for legacy rows where role_id was null.
      entry.architects.set(dbSession.role_id || 'main', session.id);
    } else if (dbSession.type === 'builder') {
      entry.builders.set(dbSession.role_id || dbSession.id, session.id);
    } else if (dbSession.type === 'shell') {
      entry.shells.set(dbSession.role_id || dbSession.id, session.id);
    }

    // Refresh the SQLite row. The id is preserved (#991), so this re-saves the
    // session under the same terminal id with its refreshed shellper info.
    // PIR #1475: persist the identity the session now reports — the shellper's
    // own WELCOME statement when it made one, else the seed above (persisted
    // command, then the legacy heal). This is the site's ONE persist mechanism:
    // the row is deleted and re-inserted here, so an update written back at
    // attach time would be wiped.
    logSessionIdentity(_deps.log, 'reconcile-adopt', session.id, ptySession, dbSession.command);
    db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run(dbSession.id);
    saveTerminalSession(session.id, workspacePath, dbSession.type, dbSession.role_id, dbSession.shellper_pid,
      dbSession.shellper_socket, dbSession.shellper_pid, dbSession.shellper_start_time, dbSession.label, sessionCwd,
      ptySession ? persistableCommand(ptySession) : identitySeed, rowShellperAuth(dbSession));
    _deps.registerKnownWorkspace(workspacePath);

    // Clean up on exit (only fires for permanent death when restartOnExit is set)
    if (ptySession) {
      ptySession.on('exit', () => {
        const currentEntry = getWorkspaceTerminalsEntry(workspacePath);
        let exitedArchitectName: string | null = null;
        if (dbSession.type === 'architect') {
          // Spec 755: remove the entry whose terminalId matches session.id.
          for (const [name, tid] of currentEntry.architects) {
            if (tid === session.id) {
              exitedArchitectName = name;
              currentEntry.architects.delete(name);
              break;
            }
          }
        }
        deleteTerminalSession(session.id);
        // Spec 786 Phase 3 / OQ-B: delete the persisted architect row on
        // permanent exit; preserve on intentional stop. Symmetric with the
        // four exit handlers in tower-instances.ts.
        if (exitedArchitectName && !isIntentionallyStopping(workspacePath)) {
          try {
            setArchitectByName(workspacePath, exitedArchitectName, null);
          } catch { /* best-effort cleanup */ }
        }
      });
    }

    matchedSessionIds.add(dbSession.id);
    shellperReconnected++;
    _deps.log('INFO', `Reconnected shellper session → ${session.id} (${dbSession.type} for ${path.basename(workspacePath)})`);

    // Drain this session's seed parse before adopting the next (PIR #1354): the
    // parse runs in the emulator's own small time slices (never blocking serving),
    // and sequencing bounds the transient seed backlog to ONE session's replay
    // instead of the whole fleet's. Skipped for seeds the ring cap wouldn't have
    // trimmed — for those the mirror work is unchanged from before this feature.
    // Last in the pass (#2277): a program that ended while Tower was stopped is told of during this
    // wait, and what removes its terminal and its row (the exit handler above) must be there by then.
    if (ptySession && (replayData?.length ?? 0) > RING_SEED_MAX_BYTES) {
      await ptySession.gateScreen?.read();
    }
  }

  // ---- Phase 2: Sweep stale SQLite rows ----
  for (const session of allDbSessions) {
    if (matchedSessionIds.has(session.id) || sweptIds.has(session.id)) continue;

    const existing = manager.getSession(session.id);
    if (existing && existing.status !== 'exited') continue;

    // Bugfix #1686: a shellper-backed row reaches here when Phase 1 failed to
    // reconnect to it. But reconnectSession() returns null for transient reasons
    // too — a socket connect refused because another Tower client already owns
    // the shellper (one-client-per-shellper), or a boot-time socket/fd hiccup —
    // not just for a genuinely dead process. Treating that failure as death and
    // SIGTERMing the still-live pid is what destroyed 53 live sessions in the
    // #1629 incident. Destroy only what is proven dead, and the sole proof of
    // death is the pid being down: a live shellper pid is never signaled and its
    // row is never deleted here, regardless of socket-file state (a transiently
    // absent socket is the same transient-failure class and must not kill a live
    // agent). The row is left in place (WARN) and retried on a later
    // reconcile/adoption pass; a pid-dead row still deletes below as before.
    //
    // Spec 1658: an identity refusal IS proof. The shellper answered (or its
    // pipe is gone) and is not this row's, so the live pid belongs to some other
    // process: delete the row, and never signal that pid.
    if (identityRefusedIds.has(session.id)) {
      _deps.log('WARN', `Shellper session ${session.id} refused reconnect on identity — removing row without signaling pid ${session.shellper_pid} (${session.type} for ${path.basename(session.workspace_path)})`);
      db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run(session.id);
      cleaned++;
      continue;
    }
    if (session.shellper_socket) {
      const shellperAlive = session.shellper_pid != null && processExists(session.shellper_pid);
      if (shellperAlive) {
        // Bugfix #1877: a live pid whose start time does not match the recorded
        // shellper's was reused by an unrelated process (typically after a
        // reboot), so it is proven not ours: the row is stale and is deleted.
        // The pid belongs to someone else, so it is never signaled — and this
        // must `continue` before the stale-row branch below, which would
        // SIGTERM `session.pid` (persisted equal to `shellper_pid`).
        if (await isShellperPidReused(session.shellper_pid!, session.shellper_start_time)) {
          _deps.log('INFO', `Shellper session ${session.id}: pid ${session.shellper_pid} was reused by another process (start time mismatch) — deleting stale row, pid not signaled (${session.type} for ${path.basename(session.workspace_path)})`);
          db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run(session.id);
          cleaned++;
          continue;
        }
        _deps.log('WARN', `Shellper session ${session.id} failed to reconnect but pid ${session.shellper_pid} is alive — leaving row untouched (a live pid is never signaled), retried next reconcile/adoption pass (${session.type} for ${path.basename(session.workspace_path)})`);
        unconfirmed++;
        continue;
      }
    }

    // Stale row — kill orphaned process if any, then delete
    await sweepRow(session, session.pid);
  }

  const total = shellperReconnected + orphanReconnected;
  if (total > 0 || killed > 0 || cleaned > 0 || unconfirmed > 0) {
    _deps.log('INFO', `Reconciliation complete: ${shellperReconnected} shellper, ${orphanReconnected} orphan, ${killed} killed, ${cleaned} stale rows cleaned, ${unconfirmed} unconfirmed (kept)`);
  } else {
    _deps.log('INFO', 'No terminal sessions to reconcile');
  }
}

// ============================================================================
// Builder-worktree row prune (#1809)
// ============================================================================

/** Counts from one prune pass, returned for tests and logged as one INFO line. */
export interface BuilderWorktreePruneResult {
  /** Worktree paths whose rows were deleted. */
  pruned: number;
  /** known_workspaces + architect + terminal_sessions rows deleted. */
  rowsDeleted: number;
  /** Worktree paths kept because a live session is attached; reported, never killed. */
  live: string[];
}

/**
 * Delete global.db rows that recorded a builder worktree as a workspace (#1809).
 *
 * Before #1809 Tower activated a worktree like any folder, leaving known_workspaces
 * and architect rows (and their stray `main` architects) under `.builders/`.
 * Activation now refuses worktrees; this pass removes what was left behind.
 *
 * Runs once per boot, AFTER reconcile (so the in-memory map holds every reattached
 * session) and BEFORE the #341 orphan sweep, so liveness is decided before anything
 * is killed. It never signals a process: a path with a live session keeps its rows
 * and is reported at WARN every boot until it is stopped; the next boot after that
 * prunes it. Idempotent.
 */
export function pruneBuilderWorktreeWorkspaces(): BuilderWorktreePruneResult {
  const result: BuilderWorktreePruneResult = { pruned: 0, rowsDeleted: 0, live: [] };
  const log = _deps?.log ?? (() => {});
  let db: ReturnType<typeof getGlobalDb>;
  try {
    db = getGlobalDb();
  } catch {
    return result;
  }

  const candidates = new Set<string>();
  for (const table of ['known_workspaces', 'architect', 'terminal_sessions']) {
    try {
      const rows = db.prepare(`SELECT DISTINCT workspace_path FROM ${table} WHERE workspace_path LIKE '%.builders%'`)
        .all() as { workspace_path: string }[];
      for (const row of rows) {
        if (isBuilderWorktreePath(row.workspace_path)) {
          candidates.add(row.workspace_path);
        }
      }
    } catch {
      // Table may not exist yet (pre-migration)
    }
  }

  const deleteRows = db.transaction((workspacePath: string): number => {
    let deleted = 0;
    for (const table of ['known_workspaces', 'architect', 'terminal_sessions']) {
      try {
        deleted += db.prepare(`DELETE FROM ${table} WHERE workspace_path = ?`).run(workspacePath).changes;
      } catch {
        // Table may not exist yet (pre-migration)
      }
    }
    return deleted;
  });

  for (const workspacePath of candidates) {
    const live = liveSessionsForWorkspace(db, workspacePath);
    if (live.attached.length > 0 || live.unattached.length > 0) {
      result.live.push(workspacePath);
      log('WARN', strayWarning(workspacePath, live));
      continue;
    }
    result.rowsDeleted += deleteRows(workspacePath);
    result.pruned++;
  }

  log('INFO', `Builder-worktree prune: ${result.pruned} paths pruned, ${result.rowsDeleted} rows deleted, ${result.live.length} live kept`);
  return result;
}

/** Live sessions for one worktree path, split by whether Tower holds them. */
interface WorktreeLiveSessions {
  /** Terminal ids reconcile reattached into the in-memory map: `afx workspace stop` reaches these. */
  attached: string[];
  /** Persisted sessions whose pid is up but which Tower did NOT reattach. stopInstance only kills
   *  what the in-memory map holds, so `afx workspace stop` cannot reach these. */
  unattached: Array<{ id: string; pid: number }>;
}

/**
 * Sessions still alive for a workspace path: anything reconcile reattached into the in-memory
 * map, plus any terminal_sessions row whose shellper pid or process pid is up (the bugfix #1686
 * rule: a live pid is proof of life). The map is keyed by the normalized path, so it is looked up
 * under both spellings; a differently-spelled DB row must not hide a live session.
 */
function liveSessionsForWorkspace(db: ReturnType<typeof getGlobalDb>, workspacePath: string): WorktreeLiveSessions {
  const attached = new Set<string>();
  for (const key of new Set([workspacePath, normalizeWorkspacePath(workspacePath)])) {
    const entry = workspaceTerminals.get(key);
    if (!entry) continue;
    for (const map of [entry.architects, entry.builders, entry.shells]) {
      for (const terminalId of map.values()) {
        attached.add(terminalId);
      }
    }
  }
  const unattached: WorktreeLiveSessions['unattached'] = [];
  try {
    const rows = db.prepare('SELECT id, pid, shellper_pid FROM terminal_sessions WHERE workspace_path = ?')
      .all(workspacePath) as { id: string; pid: number | null; shellper_pid: number | null }[];
    for (const row of rows) {
      if (attached.has(row.id)) continue;
      if (row.shellper_pid != null && processExists(row.shellper_pid)) {
        unattached.push({ id: row.id, pid: row.shellper_pid });
      } else if (row.pid != null && processExists(row.pid)) {
        unattached.push({ id: row.id, pid: row.pid });
      }
    }
  } catch {
    // Table may not exist yet (pre-migration)
  }
  return { attached: Array.from(attached), unattached };
}

/**
 * The WARN for a kept stray, naming a remedy that actually works for what was found: an attached
 * session stops with `afx workspace stop` (the deactivate route keeps the unfiltered path list); an
 * unattached one is out of Tower's reach, so the operator is pointed at its pid instead. Tower never
 * signals either itself.
 */
function strayWarning(workspacePath: string, live: WorktreeLiveSessions): string {
  const parts = [`Stray architect in a builder worktree: ${workspacePath}. Left running and its rows kept.`];
  if (live.attached.length > 0) {
    parts.push(`Attached terminals (${live.attached.join(', ')}): stop them with \`afx workspace stop\` from that worktree.`);
  }
  if (live.unattached.length > 0) {
    const list = live.unattached.map((s) => `${s.id} pid ${s.pid}`).join(', ');
    parts.push(`Not attached to Tower (${list}): \`afx workspace stop\` cannot reach these; `
      + 'confirm each pid is the stray (its cwd is the worktree) and stop it by pid.');
  }
  return parts.join(' ');
}

// ============================================================================
// Terminal list assembly
// ============================================================================

/**
 * Get terminal list for a workspace from tower's registry.
 * Phase 4 (Spec 0090): Tower manages terminals directly, no dashboard-server fetch.
 * Returns architect, builders, and shells with their URLs.
 */
export async function getTerminalsForWorkspace(
  workspacePath: string,
  proxyUrl: string
): Promise<{ terminals: TerminalEntry[] }> {
  const manager = getTerminalManager();
  const terminals: TerminalEntry[] = [];

  // Query SQLite first, then augment with shellper reconnection
  const dbSessions = getTerminalSessionsForWorkspace(workspacePath);

  // Use normalized path for cache consistency
  const normalizedPath = normalizeWorkspacePath(workspacePath);

  // Build a fresh entry from SQLite, then replace atomically to avoid
  // destroying in-memory state that was registered via POST /api/terminals.
  // Previous approach cleared the cache then rebuilt, which lost terminals
  // if their SQLite rows were deleted by external interference (e.g., tests).
  const freshEntry: WorkspaceTerminals = { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() };

  // Load file tabs from SQLite (persisted across restarts)
  const existingEntry = workspaceTerminals.get(normalizedPath);
  if (existingEntry && existingEntry.fileTabs.size > 0) {
    // Use in-memory state if already populated (avoids redundant DB reads)
    freshEntry.fileTabs = existingEntry.fileTabs;
  } else {
    freshEntry.fileTabs = loadFileTabsForWorkspace(workspacePath);
  }

  for (const dbSession of dbSessions) {
    // Verify session still exists in TerminalManager (runtime state)
    let session = manager.getSession(dbSession.id);

    // Spec 1658: set when the on-the-fly reconnect proves the endpoint is not
    // this row's shellper.
    let identityRefused = false;
    if (!session && dbSession.shellper_socket && _deps?.shellperManager && !_reconciling) {
      // PTY session gone but shellper may still be alive — reconnect on-the-fly
      // Skip during reconciliation to avoid racing with reconcileTerminalSessions()
      // which also reconnects to shellpers (Bugfix #274).
      try {
        // Restore auto-restart for architect sessions (same as startup reconciliation)
        let restartOptions: ReconnectRestartOptions | undefined;
        if (dbSession.type === 'architect') {
          // Spec 2178 (R5): re-baked from the architect's launch record, as on the
          // reconcile path above (which also explains the Spec 1313 identity heal).
          const cleanEnv = withTowerPort(sanitizeAgentEnv(process.env), _deps?.towerPort);
          // Spec 786 Phase 2: preserve architect identity across shellper auto-
          // restart (see matching block in reconcileTerminalSessionsInner above).
          const architectName = dbSession.role_id || 'main';
          cleanEnv['CODEV_ARCHITECT_NAME'] = architectName;
          cleanEnv[ARCHITECT_WORKSPACE_ENV] = dbSession.workspace_path;
          // Issue #832/#1149: revive the same conversation on auto-restart via the
          // stored session id, with the #1149 crash-loop fallback (see matching
          // block in reconcileTerminalSessionsInner above). Issue #1338: a retired
          // harness returns `undefined` (fail closed — no auto-restart into the
          // retired binary). `includeFreshLaunch: false` — the on-the-fly reconnect
          // path does not wire the #1264 clean-exit rerun (unchanged from before).
          restartOptions = buildArchitectReconnectRestartOptions({
            workspacePath: dbSession.workspace_path,
            architectName,
            launch: () => architectLaunchFor(dbSession.workspace_path, architectName, { mode: 'relaunch' }),
            cleanEnv,
            includeFreshLaunch: false,
            log: _deps.log,
          });
        }

        _deps.log('INFO', `On-the-fly shellper reconnect for ${dbSession.id}`);
        const client = await _deps.shellperManager.reconnectSession(
          dbSession.id,
          dbSession.shellper_socket,
          dbSession.shellper_pid!,
          dbSession.shellper_start_time!,
          restartOptions,
          rowReconnectAuth(dbSession),
        );
        if (isIdentityRefused(client)) {
          identityRefused = true;
        } else if (client) {
          // #1198: wait for the REPLAY frame instead of racing it (see the
          // matching change in the startup adoption pass above). Uncapped —
          // the ring seed is capped at the attach below, while the mirror
          // gets the full replay (PIR #1354).
          const replayData = await client.waitForReplay();
          const label = dbSession.label || (dbSession.type === 'architect' ? 'Architect' : (dbSession.role_id || dbSession.id));
          // Reuse the persisted terminal id (#991) so the session keeps its
          // identity across the reconnect — clients holding `/ws/terminal/<id>`
          // stay valid. Use stored cwd (worktree path for builders) instead of
          // workspace_path (Bugfix #506).
          // PIR #1475: the seed, superseded by the shellper's WELCOME identity
          // once attached (see the startup reconcile path above).
          const identitySeed = dbSession.command ?? restartOptions?.command ?? null;
          const newSession = manager.createSessionRaw({
            label, cwd: dbSession.cwd ?? dbSession.workspace_path, id: dbSession.id,
            command: identitySeed ?? undefined, // Spec 1313: restore/heal identity (see reconcile path)
          });
          const ptySession = manager.getSession(newSession.id);
          if (ptySession) {
            const shellperSessId = rowShellperSessionId(dbSession);
            // Capped ring seed, full mirror seed (PIR #1354) — single-session path,
            // so no cross-session parse sequencing is needed here.
            ptySession.attachShellper(client, capRingSeed(replayData, dbSession.id), dbSession.shellper_pid!, shellperSessId, { mirrorSeed: replayData, adopted: true });
            // Gate on `restartOptions` (same rationale as the reconcile path above):
            // a retired-harness architect (#1338) resolves to `undefined`, so holding
            // clients for an auto-restart that was never configured would strand the
            // pane in a "restarting…" wait. `restartOptions` is in scope from the
            // architect block above.
            if (dbSession.type === 'architect' && restartOptions) {
              ptySession.restartOnExit = true;
            }

            // Clean up on exit (only fires for permanent death when restartOnExit is set)
            ptySession.on('exit', () => {
              const currentEntry = getWorkspaceTerminalsEntry(dbSession.workspace_path);
              let exitedArchitectName: string | null = null;
              if (dbSession.type === 'architect') {
                // Spec 755: remove the entry whose terminalId matches newSession.id.
                for (const [name, tid] of currentEntry.architects) {
                  if (tid === newSession.id) {
                    exitedArchitectName = name;
                    currentEntry.architects.delete(name);
                    break;
                  }
                }
              }
              deleteTerminalSession(newSession.id);
              // Spec 786 Phase 3 / OQ-B: delete the persisted architect row on
              // permanent exit; preserve on intentional stop. Symmetric with
              // the five other exit handlers (4 in tower-instances.ts, 1 in
              // the reconciliation path above).
              if (exitedArchitectName && !isIntentionallyStopping(dbSession.workspace_path)) {
                try {
                  setArchitectByName(dbSession.workspace_path, exitedArchitectName, null);
                } catch { /* best-effort cleanup */ }
              }
            });
          }
          // Refresh the SQLite row under the same (preserved) id.
          logSessionIdentity(_deps.log, 'reconnect-onthefly', newSession.id, ptySession, dbSession.command);
          deleteTerminalSession(dbSession.id);
          saveTerminalSession(newSession.id, dbSession.workspace_path, dbSession.type, dbSession.role_id, dbSession.shellper_pid,
            dbSession.shellper_socket, dbSession.shellper_pid, dbSession.shellper_start_time, dbSession.label, dbSession.cwd,
            ptySession ? persistableCommand(ptySession) : identitySeed, rowShellperAuth(dbSession));
          dbSession.id = newSession.id;
          session = manager.getSession(newSession.id);
          _deps.log('INFO', `On-the-fly reconnect succeeded for ${newSession.id} (id preserved)`);
        }
      } catch (err) {
        _deps.log('WARN', `On-the-fly reconnect failed for ${dbSession.id}: ${(err as Error).message}`);
      }
    }

    if (!session) {
      // Bugfix #1686: the same guard as reconcile Phase 2, applied to this
      // sibling delete site. The on-the-fly reconnect above returns null for
      // transient reasons too (socket connect refused because another Tower
      // client owns the shellper, or a boot-time socket/fd hiccup), not just
      // for a dead process. Dropping the row on that failure alone is how a row
      // the Phase 2 guard just preserved would be deleted by the first
      // /api/state or /api/overview read whose reconnect fails again — making
      // Phase 2's "retried next reconcile/adoption pass" promise false. Destroy
      // only what is proven dead: a live shellper pid is never deleted here,
      // regardless of socket-file state; the row is kept for a later pass.
      // Spec 1658: an identity refusal is proof the pid is not this row's
      // shellper, so the row goes (the pid is never signaled here either way).
      if (dbSession.shellper_socket && !identityRefused) {
        const shellperAlive = dbSession.shellper_pid != null && processExists(dbSession.shellper_pid);
        if (shellperAlive) {
          // Bugfix #1877: same proof as reconcile Phase 2 — a reused pid is not
          // our shellper, so the row is deleted and the pid is never signaled.
          if (await isShellperPidReused(dbSession.shellper_pid!, dbSession.shellper_start_time)) {
            _deps?.log('INFO', `On-the-fly reconnect for ${dbSession.id}: pid ${dbSession.shellper_pid} was reused by another process (start time mismatch) — deleting stale row, pid not signaled (${dbSession.type})`);
            deleteTerminalSession(dbSession.id);
            continue;
          }
          _deps?.log('WARN', `On-the-fly reconnect for ${dbSession.id} failed but pid ${dbSession.shellper_pid} is alive — leaving row untouched (a live pid is never signaled), retried next reconcile/adoption pass (${dbSession.type})`);
          continue;
        }
      }
      // Stale row, nothing to reconnect — clean up
      deleteTerminalSession(dbSession.id);
      continue;
    }

    if (dbSession.type === 'architect') {
      // Spec 755: role_id stores the architect's name; v13 backfill ensures
      // legacy null role_ids become 'main' before this point. We register
      // every named architect into freshEntry.architects; the actual emission
      // of one terminal entry per architect (with tab id `architect` for main
      // and `architect:<name>` for siblings) happens in the dedicated loop
      // after this main pass (Spec 786 Phase 5 — replaces the Spec 755 v1
      // single-entry collapse).
      const architectName = dbSession.role_id || 'main';
      freshEntry.architects.set(architectName, dbSession.id);
    } else if (dbSession.type === 'builder') {
      const builderId = dbSession.role_id || dbSession.id;
      freshEntry.builders.set(builderId, dbSession.id);
      terminals.push({
        type: 'builder',
        id: builderId,
        label: builderId,
        url: `${proxyUrl}?tab=${builderId}`,
        active: true,
      });
    } else if (dbSession.type === 'shell') {
      const shellId = dbSession.role_id || dbSession.id;
      freshEntry.shells.set(shellId, dbSession.id);
      const shellLabel = session?.label || dbSession.label || `Shell ${shellId.replace('shell-', '')}`;
      terminals.push({
        type: 'shell',
        id: shellId,
        label: shellLabel,
        url: `${proxyUrl}?tab=${shellId}`,
        active: true,
      });
    }
  }

  // Also merge in-memory entries that may not be in SQLite yet
  // (e.g., registered via POST /api/terminals but SQLite row was lost)
  if (existingEntry) {
    // Spec 755: merge each named architect entry the fresh build missed.
    // Note: we register every architect but defer emitting the Architect
    // terminal entry to the single post-loop push below.
    for (const [name, terminalId] of existingEntry.architects) {
      if (freshEntry.architects.has(name)) continue;
      const session = manager.getSession(terminalId);
      if (session && session.status === 'running') {
        freshEntry.architects.set(name, terminalId);
      }
    }
    for (const [builderId, terminalId] of existingEntry.builders) {
      if (!freshEntry.builders.has(builderId)) {
        const session = manager.getSession(terminalId);
        if (session && session.status === 'running') {
          freshEntry.builders.set(builderId, terminalId);
          terminals.push({
            type: 'builder',
            id: builderId,
            label: builderId,
            url: `${proxyUrl}?tab=${builderId}`,
            active: true,
          });
        }
      }
    }
    for (const [shellId, terminalId] of existingEntry.shells) {
      if (!freshEntry.shells.has(shellId)) {
        const session = manager.getSession(terminalId);
        if (session && session.status === 'running') {
          freshEntry.shells.set(shellId, terminalId);
          terminals.push({
            type: 'shell',
            id: shellId,
            label: session.label || `Shell ${shellId.replace('shell-', '')}`,
            url: `${proxyUrl}?tab=${shellId}`,
            active: true,
          });
        }
      }
    }
  }

  // Spec 786 Phase 5: emit ONE entry per registered architect. Replaces the
  // Spec 755 v1 collapse that emitted a single "Architect" entry regardless of
  // how many architects existed. The Spec 761 `architectTabId` convention is
  // preserved: `main` always gets the bare `'architect'` id (for deep-link
  // stability), siblings get `architect:<name>`. Iteration order is `main`
  // first (sorted to handle the case where `launchInstance`'s sibling
  // reconciliation could otherwise insert siblings before main).
  const architectNames = [...freshEntry.architects.keys()].sort((a, b) => {
    if (a === 'main') return -1;
    if (b === 'main') return 1;
    return 0;
  });
  // Spec 2178 (R7): what each was started on, from one read of the workspace's architect rows.
  const launchOf = architectNames.length > 0 ? architectLaunchFields(workspacePath) : null;
  for (const architectName of architectNames) {
    const terminalId = freshEntry.architects.get(architectName)!;
    const session = manager.getSession(terminalId);
    if (!session) continue;
    const tabId = architectName === 'main' ? 'architect' : `architect:${architectName}`;
    terminals.push({
      type: 'architect',
      id: tabId,
      label: architectName,
      url: `${proxyUrl}?tab=${tabId}`,
      active: true,
      // Spec 786 Phase 5: extra fields for `afx status` and other enumerators.
      architectName,
      pid: session.pid || undefined,
      // No port assigned to architect terminals today; preserved as an extension
      // point for future per-architect HTTP surfaces.
      // Spec 786 Phase 5: the actual PtySession id (the `id` above is the tab
      // id per Spec 761). Surfaced so `afx status` can show terminal-attach-
      // ready identifiers.
      terminalId,
      ...launchOf!(architectName),
    });
  }

  // Atomically replace the cache entry. A read creates no slot (Spec 2041): a path that had
  // none and runs nothing gets none, so asking about a path never makes it a workspace.
  if (existingEntry || freshEntry.architects.size > 0 || freshEntry.builders.size > 0 || freshEntry.shells.size > 0) {
    workspaceTerminals.set(normalizedPath, freshEntry);
  }

  return { terminals };
}
