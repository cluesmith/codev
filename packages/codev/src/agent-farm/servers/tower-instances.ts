/**
 * Workspace instance lifecycle for tower server.
 * Spec 0105: Tower Server Decomposition — Phase 3
 *
 * Contains: instance discovery (getInstances), launch/stop lifecycle,
 * known workspace registration, and directory suggestion autocomplete.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { endsWithHostSeparator, expandHomePath } from '../../lib/host-paths.js';
import { encodeWorkspacePath } from '../lib/tower-client.js';
import { sanitizeAgentEnv, withTowerPort, ARCHITECT_WORKSPACE_ENV } from '../../lib/agent-env.js';
import { launchProgram, readyReporterProbe } from '../utils/reporter-injection.js';

const execAsync = promisify(exec);
import { getGlobalDb } from '../db/index.js';
import type { TerminalManager } from '../../terminal/pty-manager.js';
import type { SessionManager } from '../../terminal/session-manager.js';
import { defaultSessionOptions } from '../../terminal/index.js';
import type { TerminalType } from '@cluesmith/codev-sdk/tower-client';
import { isBuilderWorktreePath, parseBuilderWorktreePath } from '@cluesmith/codev-sdk/builder-worktree';
import type { WorkspaceTerminals, TerminalEntry, InstanceStatus, ShellperRowAuth } from './tower-types.js';
import {
  normalizeWorkspacePath,
  getWorkspaceName,
  isTempDirectory,
  resolveArchitectLaunch,
  olderResumeWarning,
  resolveArchitectChain,
  siblingRegistrationIsLive,
  buildArchitectCrashLoopFallback,
  buildArchitectCrashRelaunch,
  buildArchitectFreshLaunch,
  persistableCommand,
  logSessionIdentity,
} from './tower-utils.js';
import {
  reconcileArchitectSessionHolder,
  findOwnArchitectShellpers,
  reapShellpers,
  listProcessEntries,
  readAgentRoots,
  type ProcessEntry,
  type SessionHolder,
} from './architect-session-holder.js';
import { shellperTeardownIdentities } from '../../terminal/shellper-cmdline.js';
import {
  autoNumberArchitectName,
  validateArchitectName,
  DEFAULT_ARCHITECT_NAME,
} from '../utils/architect-name.js';
import { RetiredHarnessError } from '../utils/harness.js';
import type { IdentifiedHarness } from '../utils/config.js';
import { commandText, heldBeforeFirstStart, LaunchHarnessGoneError, type ChosenLaunch } from '../utils/launch-profiles.js';
import {
  architectLaunchFor,
  ArchitectLaunchRefusedError,
  type ArchitectLaunch,
  type ArchitectLaunchSpec,
} from './architect-launch.js';
import type { ArchitectState } from '../types.js';
import type { HeldStart, SignInNotChecked, SessionProcessNotEnded } from '@cluesmith/codev-types';
import { signInNotCheckedWords } from '../../lib/harness-checks.js';
import { architectKey, signInGate, workspaceArchitectsKey } from './sign-in-gate.js';
import { warnIfMailWillBeHeld } from './agent-profile.js';
import { setArchitect, setArchitectByName, getArchitects, getArchitectByName } from '../state.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { defaultProtectedPlaces, protectedRefusals, type ProtectedPlaces } from '../lib/workspace-places.js';
import type { WorkspaceKeyedMap } from './tower-terminals.js';

// ============================================================================
// Dependency interface
// ============================================================================

/** Dependencies injected by the orchestrator (tower-server.ts) */
export interface InstanceDeps {
  log: (level: 'INFO' | 'ERROR' | 'WARN', msg: string) => void;
  /** Tower's listening port, set as `CODEV_TOWER_PORT` on every architect launch (Spec 1595). */
  towerPort?: number;
  workspaceTerminals: WorkspaceKeyedMap<WorkspaceTerminals>;
  getTerminalManager: () => TerminalManager;
  shellperManager: SessionManager | null;
  /** Get or create a workspace's terminal registry entry */
  getWorkspaceTerminalsEntry: (workspacePath: string) => WorkspaceTerminals;
  /** Persist a terminal session row to SQLite */
  saveTerminalSession: (
    id: string, workspacePath: string, type: TerminalType,
    roleId: string | null, pid: number | null,
    shellperSocket?: string | null, shellperPid?: number | null, shellperStartTime?: number | null,
    label?: string | null, cwd?: string | null, command?: string | null,
    shellperAuth?: ShellperRowAuth | null,
  ) => void;
  /** Delete a terminal session row from SQLite */
  deleteTerminalSession: (id: string) => void;
  /** Delete all terminal session rows for a workspace */
  deleteWorkspaceTerminalSessions: (workspacePath: string) => void;
  /** Delete all file tabs for a workspace (Bugfix #474) */
  deleteFileTabsForWorkspace: (workspacePath: string) => void;
  /** Get terminal list for a workspace */
  getTerminalsForWorkspace: (
    workspacePath: string, proxyUrl: string,
  ) => Promise<{ terminals: TerminalEntry[] }>;
  /** Issue #2343: the places never added as a workspace. Default: this machine's ({@link defaultProtectedPlaces}). */
  protectedPlaces?: ProtectedPlaces;
  /** Set up Codev in a directory that has no `codev/`. Default: `npx codev adopt --yes` in it. */
  adopt?: (workspacePath: string) => Promise<void>;
}

// ============================================================================
// Module-private state
// ============================================================================

let _deps: InstanceDeps | null = null;

/**
 * Spec 786 Phase 3: workspaces currently mid-`stopInstance` shutdown.
 *
 * When a workspace is added to this set, the architect exit handlers (here and
 * in `tower-terminals.ts`) skip deleting the architect's `state.db.architect`
 * row — preserving the registration so the architect survives `afx workspace
 * stop` + `start` and is re-spawned by `launchInstance`'s sibling reconciliation
 * loop. Permanent exit (max-restart exhaustion, explicit `remove-architect`)
 * runs WITHOUT the workspace being in this set, so OQ-B's auto-delete behaviour
 * is preserved.
 *
 * `stopInstance` adds to the set before iterating kills and removes in a
 * `finally` block so the flag is always cleared even on error.
 *
 * Workspace paths are stored as resolved (realpath) paths to match the resolution
 * already done by `stopInstance` and the exit handlers.
 */
const intentionallyStopping = new Set<string>();

/**
 * Spec 786 Phase 3: is the workspace currently mid-graceful-stop?
 * Used by exit handlers (here AND in `tower-terminals.ts`) to decide whether to
 * delete the architect's persisted row. See `intentionallyStopping` above.
 *
 * Exported so `tower-terminals.ts`'s reconciliation exit handler can call it.
 */
export function isIntentionallyStopping(workspacePath: string): boolean {
  return intentionallyStopping.has(workspaceKey(workspacePath));
}

/**
 * Spec 786 Phase 3 / PR iter-2 race-fix: await a terminal's `'exit'` event
 * with a timeout safety so callers (`stopInstance`, `removeArchitect`) can
 * ensure the cascaded exit handler has finished BEFORE the
 * `intentionallyStopping` flag is cleared.
 *
 * Why this exists: `endTerminal` returns before the terminal's 'exit' event:
 * that event fires later, on its own tick. Without this await, the `finally` block in `stopInstance`
 * clears the flag before the exit handler runs — the handler then reads
 * `isIntentionallyStopping === false` and incorrectly deletes the persisted
 * architect row. Unit tests don't catch it because they mock timing.
 *
 * The timeout (5s) is belt-and-suspenders: if 'exit' never fires (e.g.
 * because the session was already gone), the promise still resolves so we
 * don't block the stop indefinitely.
 */
export function waitForTerminalExit(manager: TerminalManager, terminalId: string, timeoutMs = 5000): Promise<void> {
  const session = manager.getSession(terminalId);
  // Defensive: if the session is gone or doesn't look like an EventEmitter
  // (e.g. a test stub), there's nothing to wait for — resolve immediately so
  // callers aren't blocked.
  if (!session || typeof (session as { once?: unknown }).once !== 'function') {
    return Promise.resolve();
  }
  // The session may have already exited before we attach the listener below.
  // `once('exit')` only catches *future* emissions, so a session that already
  // fired 'exit' would otherwise wait out the full safety timeout. Bugfix #905
  // made shellper exits propagate earlier (EXIT is now replayed to clients that
  // connect after the PTY exits), which surfaced this: short-circuit instead.
  if ((session as { status?: string }).status === 'exited') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    session.once('exit', finish);
    setTimeout(finish, timeoutMs);
  });
}

// ============================================================================
// Public lifecycle
// ============================================================================

/** Initialize the instances module with dependencies. */
export function initInstances(deps: InstanceDeps): void {
  _deps = deps;
}

/** Tear down the instances module. */
export function shutdownInstances(): void {
  _deps = null;
}

/**
 * Whether the module has been wired up.
 *
 * Issue #1261: routes that call into this module need to tell "not wired yet"
 * apart from "no such thing", because those deserve different answers — 503
 * "try again" versus 404 "it isn't here". `stopTerminal()`'s `found` cannot
 * express the difference, so the DELETE route would land
 * on 404 for a terminal that exists. Tower's readiness gate now holds requests
 * until boot completes, so this should never be false at request time; it is
 * kept as a second line of defence.
 */
export function instancesReady(): boolean {
  return _deps !== null;
}

// ============================================================================
// Known workspace registration
// ============================================================================

/**
 * Register a workspace in the known_workspaces table so it persists across restarts
 * even when all terminal sessions are gone.
 *
 * A builder worktree is never a workspace (#1809), so this is a no-op for one. That
 * also stops boot reconcile from re-registering a live stray worktree architect it
 * reattaches: the session stays live, it just isn't recorded as a workspace.
 */
export function registerKnownWorkspace(workspacePath: string): void {
  // Spec 1658 (M6): one row per directory on Windows; identity on POSIX.
  workspacePath = workspaceKey(workspacePath);
  if (isBuilderWorktreePath(workspacePath)) {
    return;
  }
  try {
    const db = getGlobalDb();
    db.prepare(`
      INSERT INTO known_workspaces (workspace_path, name, last_launched_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(workspace_path) DO UPDATE SET last_launched_at = datetime('now')
    `).run(workspacePath, path.basename(workspacePath));
  } catch {
    // Table may not exist yet (pre-migration)
  }
}

/**
 * Known workspace paths with builder worktrees excluded (#1809). This is the list
 * for listing, cron and activation; a builder worktree is never a workspace.
 */
export function getKnownWorkspacePaths(): string[] {
  return getAllKnownWorkspacePaths().filter((p) => !isBuilderWorktreePath(p));
}

/**
 * The workspaces the machine's reads list (`getInstances`, so the agents read; and the owner's token
 * figures, Spec 2093): the known ones, builder worktrees excluded, without those in a temp
 * directory (test artifacts) or whose directory no longer exists. A remote one is listed as recorded.
 */
export function getListedWorkspacePaths(): string[] {
  return getKnownWorkspacePaths().filter((p) => p.startsWith('remote:') || (fs.existsSync(p) && !isTempDirectory(p)));
}

/**
 * Every known workspace path from known_workspaces, terminal_sessions, and the
 * in-memory cache, INCLUDING builder worktrees. Only stop/deactivate uses this:
 * a stray architect left running in a worktree (#1809) must still be stoppable.
 */
export function getAllKnownWorkspacePaths(): string[] {
  return collectWorkspacePaths(true);
}

/**
 * Spec 2041: the workspaces `afx workspace remove` checks against, builder worktrees
 * excluded. As {@link getKnownWorkspacePaths}, except that a slot on the terminal map that
 * holds no terminal does not count. Reading a path's terminals leaves such a slot for any
 * path a reader asks about (`/api/overview?workspace=`, which `afx status` sends for the
 * directory it runs in), and that path is no workspace: counted, it made a directory that
 * never was one a removal target, and refused every workspace under it as lying inside
 * another. What counts is what `afx workspace list` shows, and the terminal-session rows.
 */
export function getRecordedWorkspacePaths(): string[] {
  return collectWorkspacePaths(false).filter((p) => !isBuilderWorktreePath(p));
}

/** The workspace paths Tower has recorded, and those on its terminal map: every slot, or only those holding a terminal. */
function collectWorkspacePaths(withEmptySlots: boolean): string[] {
  const workspacePaths = new Set<string>();

  // From known_workspaces table (persists even after all terminals are killed)
  try {
    const db = getGlobalDb();
    const workspaces = db.prepare('SELECT workspace_path FROM known_workspaces').all() as { workspace_path: string }[];
    for (const w of workspaces) {
      workspacePaths.add(w.workspace_path);
    }
  } catch {
    // Table may not exist yet
  }

  // From terminal_sessions table (catches any missed by known_workspaces). Spec 2041: a
  // machine-scope row (the Machine Manager's) is no workspace, so it is never listed as one.
  try {
    const db = getGlobalDb();
    const sessions = db.prepare('SELECT DISTINCT workspace_path FROM terminal_sessions WHERE workspace_path IS NOT NULL').all() as { workspace_path: string }[];
    for (const s of sessions) {
      workspacePaths.add(s.workspace_path);
    }
  } catch {
    // Table may not exist yet
  }

  // From in-memory cache (includes workspaces activated this session)
  if (_deps) {
    for (const [workspacePath, entry] of _deps.workspaceTerminals) {
      if (withEmptySlots || entry.architects.size > 0 || entry.builders.size > 0 || entry.shells.size > 0) {
        workspacePaths.add(workspacePath);
      }
    }
  }

  return Array.from(workspacePaths);
}

// ============================================================================
// Instance discovery
// ============================================================================

/** A workspace is running when Tower holds any terminal for it (Phase 4: no port check needed). */
export function holdsTerminals(terminals: readonly TerminalEntry[]): boolean {
  return terminals.length > 0;
}

/**
 * Issue #2156: whether the workspace is running, as {@link getInstances} reports it, for a route
 * that serves nothing of a stopped workspace. Ask {@link instancesReady} first: before Tower is
 * wired up there is no answer, and this throws.
 *
 * Not a pure read: like `getInstances`, it goes through `getTerminalsForWorkspace`, which rebuilds
 * the workspace's slot on the terminal map from SQLite and may reconnect a shellper whose session
 * is gone. That is what keeps a route's answer the same as the page's.
 */
export async function isWorkspaceRunning(workspacePath: string): Promise<boolean> {
  if (!_deps) throw new Error('Tower is still starting up');
  const { terminals } = await _deps.getTerminalsForWorkspace(workspacePath, `/workspace/${encodeWorkspacePath(workspacePath)}/`);
  return holdsTerminals(terminals);
}

/**
 * Get all instances with their status.
 */
export async function getInstances(): Promise<InstanceStatus[]> {
  if (!_deps) return []; // Module not yet initialized (startup window)

  const knownPaths = getListedWorkspacePaths();
  const instances: InstanceStatus[] = [];

  // Build a lookup of last_launched_at from known_workspaces
  const lastLaunchedMap = new Map<string, string>();
  try {
    const db = getGlobalDb();
    const rows = db.prepare('SELECT workspace_path, last_launched_at FROM known_workspaces').all() as { workspace_path: string; last_launched_at: string }[];
    for (const row of rows) {
      lastLaunchedMap.set(row.workspace_path, row.last_launched_at);
    }
  } catch {
    // Table may not exist yet (pre-migration)
  }

  for (const workspacePath of knownPaths) {
    // Encode workspace path for proxy URL
    const encodedPath = encodeWorkspacePath(workspacePath);
    const proxyUrl = `/workspace/${encodedPath}/`;

    // Get terminals from tower's registry
    // Phase 4 (Spec 0090): Tower manages terminals directly - no separate dashboard server
    const { terminals } = await _deps.getTerminalsForWorkspace(workspacePath, proxyUrl);
    const isActive = holdsTerminals(terminals);

    instances.push({
      workspacePath,
      workspaceName: getWorkspaceName(workspacePath),
      running: isActive,
      proxyUrl,
      architectUrl: `${proxyUrl}?tab=architect`,
      terminals,
      lastUsed: lastLaunchedMap.get(workspacePath),
    });
  }

  // Sort: running first (alphabetical), then non-running by most recently used
  instances.sort((a, b) => {
    if (a.running !== b.running) {
      return a.running ? -1 : 1;
    }
    if (a.running) {
      // Running: alphabetical
      return a.workspaceName.localeCompare(b.workspaceName);
    }
    // Non-running (recent): reverse chronological (most recently used first)
    const aTime = a.lastUsed ? new Date(a.lastUsed).getTime() : 0;
    const bTime = b.lastUsed ? new Date(b.lastUsed).getTime() : 0;
    return bTime - aTime;
  });

  return instances;
}

// ============================================================================
// Directory suggestions (pure — no module state)
// ============================================================================

/**
 * Get directory suggestions for autocomplete.
 */
export async function getDirectorySuggestions(inputPath: string): Promise<{ path: string; isWorkspace: boolean }[]> {
  // Default to home directory if empty
  if (!inputPath) {
    inputPath = homedir();
  }

  inputPath = expandHomePath(inputPath);

  // Relative paths are meaningless for the tower daemon — only absolute paths
  if (!path.isAbsolute(inputPath)) {
    return [];
  }

  // Determine the directory to list and the prefix to filter by
  let dirToList: string;
  let prefix: string;

  if (endsWithHostSeparator(inputPath)) {
    // User typed a complete directory path, list its contents
    dirToList = inputPath;
    prefix = '';
  } else {
    // User is typing a partial name, list parent and filter
    dirToList = path.dirname(inputPath);
    prefix = path.basename(inputPath).toLowerCase();
  }

  // Check if directory exists
  if (!fs.existsSync(dirToList)) {
    return [];
  }

  const stat = fs.statSync(dirToList);
  if (!stat.isDirectory()) {
    return [];
  }

  // Read directory contents
  const entries = fs.readdirSync(dirToList, { withFileTypes: true });

  // Filter to directories only, apply prefix filter, and check for codev/
  const suggestions: { path: string; isWorkspace: boolean }[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue; // Skip hidden directories

    const name = entry.name.toLowerCase();
    if (prefix && !name.startsWith(prefix)) continue;

    const fullPath = path.join(dirToList, entry.name);
    const isWorkspace = fs.existsSync(path.join(fullPath, 'codev'));

    suggestions.push({ path: fullPath, isWorkspace });
  }

  // Sort: workspaces first, then alphabetically
  suggestions.sort((a, b) => {
    if (a.isWorkspace !== b.isWorkspace) {
      return a.isWorkspace ? -1 : 1;
    }
    return a.path.localeCompare(b.path);
  });

  // Limit to 20 suggestions
  return suggestions.slice(0, 20);
}

// ============================================================================
// Instance lifecycle
// ============================================================================

/**
 * Issue #1150: liveness evidence for a persisted sibling architect row. A
 * matching `terminal_sessions` row means the sibling had a real terminal as of
 * the last Tower run (reconcileTerminalSessions sweeps stale rows at boot, so
 * survivors are meaningful). Rows are saved under the resolved workspace path,
 * but accept either form for symlink safety. A read failure returns false and
 * defers to the session-artifact check.
 */
function hasArchitectTerminalSession(name: string, resolvedPath: string, workspacePath: string): boolean {
  try {
    const row = getGlobalDb().prepare(
      "SELECT 1 FROM terminal_sessions WHERE type = 'architect' AND role_id = ? AND workspace_path IN (?, ?) LIMIT 1",
    ).get(name, resolvedPath, workspacePath);
    return row !== undefined;
  } catch {
    return false;
  }
}

/**
 * Issue #1150: ids of this architect's persisted terminal_sessions rows, for
 * the removeArchitect stale-state purge. A read failure returns [] — the purge
 * then covers whatever it can see.
 */
function findArchitectTerminalSessionIds(name: string, resolvedPath: string, workspacePath: string): string[] {
  try {
    const rows = getGlobalDb().prepare(
      "SELECT id FROM terminal_sessions WHERE type = 'architect' AND role_id = ? AND workspace_path IN (?, ?)",
    ).all(name, resolvedPath, workspacePath) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  } catch {
    return [];
  }
}

/** The refusal message for activating a builder worktree, or null for any other path. */
function builderWorktreeRefusal(workspacePath: string): string | null {
  const worktree = parseBuilderWorktreePath(workspacePath);
  if (!worktree) {
    return null;
  }
  return `Refusing to activate a builder worktree (${worktree.worktreePath}). `
    + `Builder worktrees are managed by their parent workspace; activate ${worktree.workspaceRoot} instead.`;
}

/**
 * Issue #2343: the refusal for a workspace at `realPath`, one sentence naming it and why, or null.
 * Refused at the places `afx workspace remove` refuses to delete, by the same function
 * (`lib/workspace-places.ts`): a filesystem root, the home directory or a directory holding it,
 * the agent-farm directory or the Machine Manager's home or anything inside or holding one. A
 * protected place is refused even when Tower recorded it before this check (a home added by
 * mistake): no architect starts there.
 *
 * Nesting is not refused here, unlike removal: a directory inside or holding a known workspace
 * adds as before, since a parent workspace with workspaces under it is an established way of
 * working (architect's decision on #2343).
 */
function workspacePlaceRefusal(realPath: string): string | null {
  const refusals = protectedRefusals(realPath, _deps?.protectedPlaces ?? defaultProtectedPlaces());
  if (refusals.length === 0) return null;
  const key = workspaceKey(realPath);
  const isKnown = getRecordedWorkspacePaths().some((p) => workspaceKey(p) === key);
  return `Refusing to ${isKnown ? 'start' : 'add'} a workspace: ${refusals.join('; ')}.`;
}

/** Spec 2104 S1: where a person names the architects' harness, for the not-checked words. */
const ARCHITECT_HARNESS_SETTING = "`shell.architectHarness` in the workspace's .codev/config.json";

/**
 * Spec 2104 S1 (#2102), Spec 2178 (R5): an architect's harness as far as Codev can identify it, for
 * the sign-in gate: its own launch's recorded harness (null when its command names none), and the
 * command's first word for the words that say so, read from the record so that an architect the
 * gate holds is not probed for its launch words (Issue #2417).
 */
function architectHarnessForGate(launch: ArchitectLaunch): IdentifiedHarness {
  const command = launch.spec.record.command;
  return { harness: launch.spec.record.harness, command: (Array.isArray(command) ? command[0] : command.split(/\s+/)[0]) ?? '' };
}

/** Whether `err` is a launch that cannot run (Spec 2178, #1338): a start refuses with its message. */
function isLaunchRefusal(err: unknown): err is Error {
  return err instanceof ArchitectLaunchRefusedError
    || err instanceof LaunchHarnessGoneError
    || err instanceof RetiredHarnessError;
}

/** What the sign-in gate says about starting a workspace's architects. */
type ArchitectsSignIn =
  /** Held back: their harness reports signed out. */
  | { held: HeldStart[] }
  /** Not held and not started: what was chosen for `main` could not be recorded. */
  | { refused: string }
  /** Started without a check: their command names no harness Codev knows. */
  | { notChecked: SignInNotChecked[] }
  /** Started: signed in, not known, or no gate. */
  | null;

/**
 * Spec 2178 (R2, R5): write what was chosen for architect `name` (`--profile`, `--cmd`) to its row
 * as its start is held for sign-in. The hold itself is in Tower's memory, so without this a Tower
 * restart or an ordinary start would run the earlier record, and an edit of the profile meanwhile
 * would run something nobody chose or approved.
 *
 * The row has no terminal, and keeps its conversation only when the chosen launch can resume it: one
 * of another harness, or one that is gone, is cleared in this same write. Returns the refusal when
 * the row cannot be written; the start is then not held, so a choice is never dropped quietly.
 */
function recordHeldChoice(workspacePath: string, resolvedPath: string, name: string, launch: ArchitectLaunch): string | null {
  try {
    const row = getArchitectByName(resolvedPath, name);
    const keepsConversation = row?.sessionId !== undefined && !launch.freshConversation
      && siblingRegistrationIsLive(workspacePath, row.sessionId, { launch: launch.spec });
    setArchitectByName(resolvedPath, name, {
      name,
      // The command as chosen, not `launch.argv`: building that probes Codex (Issue #2417), and a held
      // start launches nothing.
      cmd: commandText(launch.spec.record.command),
      startedAt: row?.startedAt ?? new Date().toISOString(),
      ...(keepsConversation ? { sessionId: row.sessionId } : {}),
      ...(launch.store ? { launch: launch.store } : {}),
    });
    return null;
  } catch (err) {
    return `Architect '${name}' was not started: ${launch.spec.record.harness} is not signed in, and the launch chosen for it `
      + `could not be recorded (${(err as Error).message}). Nothing is waiting to start; sign in, then start it again.`;
  }
}

/**
 * Spec 2104 S1 (#2102): hold the workspace's architects (`main` and its persisted siblings) back
 * while their harness reports signed out; the gate runs this launch again once it signs in. An
 * architect whose command names no harness Codev knows is not held: its start goes ahead with a
 * not-checked note for `main` (each sibling gets its own as it starts). Null when they may start,
 * which also forgets an earlier hold or note of them.
 *
 * Spec 2178: `chosen` is whether `mainLaunch` was chosen for this start; a hold then records it on
 * `main`'s row first, and the released launch, like any other, starts what that row records.
 */
async function checkArchitectsSignIn(
  workspacePath: string,
  resolvedPath: string,
  mainLaunch: ArchitectLaunch,
  chosen: boolean,
): Promise<ArchitectsSignIn> {
  const gate = signInGate();
  if (!gate) return null;
  // Spec 2178 (R5): checked on main's own record; its siblings wait for main, as before.
  const identified = architectHarnessForGate(mainLaunch);
  const key = workspaceArchitectsKey(resolvedPath);
  if (identified.harness === null) {
    return {
      notChecked: gate.noteNotChecked({
        key,
        workspacePath: resolvedPath,
        agents: [DEFAULT_ARCHITECT_NAME],
        who: `architect '${DEFAULT_ARCHITECT_NAME}' of ${workspacePath}`,
        words: signInNotCheckedWords(identified.command, ARCHITECT_HARNESS_SETTING),
      }),
    };
  }
  const harness = identified.harness;
  if ((await gate.mayStart(harness, `the architects of ${workspacePath}`)) !== 'no') {
    gate.release(key);
    return null;
  }
  if (chosen) {
    const refused = recordHeldChoice(workspacePath, resolvedPath, DEFAULT_ARCHITECT_NAME, mainLaunch);
    if (refused !== null) return { refused };
  }
  const agents = [DEFAULT_ARCHITECT_NAME];
  try {
    for (const a of getArchitects(resolvedPath)) if (a.name !== DEFAULT_ARCHITECT_NAME) agents.push(a.name);
  } catch (err) {
    _deps?.log('WARN', `Could not read the sibling architects of ${resolvedPath} to list them as held (${(err as Error).message}); they start with main`);
  }
  return {
    held: gate.holdBack({
      key,
      harness,
      agents,
      workspacePath: resolvedPath,
      // Spec 2178: it starts what main's row records by then, checked again (R4).
      start: async () => {
        const result = await launchInstance(workspacePath);
        if (!result.success) _deps?.log('ERROR', `Starting the held architects of ${workspacePath} failed: ${result.error}`);
      },
    }),
  };
}

/**
 * Launch a new agent-farm instance.
 * Phase 4 (Spec 0090): Tower manages terminals directly, no dashboard-server.
 * Auto-adopts non-codev directories and creates architect terminal.
 * On success `workspacePath` is the workspace's key as Tower lists it (real path, `workspaceKey`),
 * so a caller finds it in Tower's own reports by key, not by the path it typed (Issue #2061).
 *
 * `mainLaunch` (Spec 2178 R2, `afx workspace start --profile`/`--cmd`) is what to start `main` on,
 * replacing a record that survived a stop. It is checked (R3, R4) before any terminal, row or hold,
 * and refused while `main` runs: a running agent keeps what it was started on.
 */
export async function launchInstance(workspacePath: string, opts: { mainLaunch?: ChosenLaunch } = {}): Promise<{
  success: boolean;
  error?: string;
  adopted?: boolean;
  workspacePath?: string;
  /** Issue #2083: one line per architect started whose mail will be held `no-profile`. */
  mailNotices?: string[];
  /** Spec 2104 S1: one line per architect held back because its harness reports signed out. */
  held?: HeldStart[];
  /** Spec 2104 S1: one line per architect started without a sign-in check (its command names no known harness). */
  signInNotChecked?: SignInNotChecked[];
  /**
   * Spec 2178: one line per architect started on the default because its row had no launch record
   * (R6), started on another harness than it last ran (a fresh conversation), not started at all (a
   * sibling whose recorded launch cannot run), or, for `main`, not on the current workspace default (R5).
   */
  launchNotices?: string[];
}> {
  if (!_deps) return { success: false, error: 'Tower is still starting up. Try again shortly.' };

  // #1809: a builder worktree is never a workspace. Refuse before anything is
  // adopted, registered or spawned. Checked again after realpath below.
  const worktreeRefusal = builderWorktreeRefusal(workspacePath);
  if (worktreeRefusal) {
    return { success: false, error: worktreeRefusal };
  }

  // Validate path exists
  if (!fs.existsSync(workspacePath)) {
    return { success: false, error: `Path does not exist: ${workspacePath}` };
  }

  // Validate it's a directory
  const stat = fs.statSync(workspacePath);
  if (!stat.isDirectory()) {
    return { success: false, error: `Not a directory: ${workspacePath}` };
  }

  // A symlink can point into a worktree, so refuse on the real path too, still
  // before the adopt step below can run in it.
  const realPath = fs.realpathSync(workspacePath);
  const realPathRefusal = builderWorktreeRefusal(realPath);
  if (realPathRefusal) {
    return { success: false, error: realPathRefusal };
  }

  // Issue #2343: nor is a place `afx workspace remove` refuses, before anything is adopted, registered or started.
  const placeRefusal = workspacePlaceRefusal(realPath);
  if (placeRefusal) {
    return { success: false, error: placeRefusal };
  }

  // Spec 2178 (R3, R4): a launch chosen for main that cannot start is refused before the directory
  // is adopted or registered. It is resolved again below, when main starts.
  if (opts.mainLaunch) {
    try {
      architectLaunchFor(workspaceKey(fs.realpathSync(workspacePath)), DEFAULT_ARCHITECT_NAME, { mode: 'start', choice: opts.mainLaunch });
    } catch (err) {
      _deps.log('ERROR', (err as Error).message);
      return { success: false, error: (err as Error).message };
    }
  }

  // Auto-adopt non-codev directories
  const codevDir = path.join(workspacePath, 'codev');
  let adopted = false;
  if (!fs.existsSync(codevDir)) {
    try {
      // Run codev adopt --yes to set up the workspace
      if (_deps.adopt) {
        await _deps.adopt(workspacePath);
      } else {
        await execAsync('npx codev adopt --yes', {
          cwd: workspacePath,
          timeout: 30000,
          windowsHide: true,
        });
      }
      adopted = true;
      _deps.log('INFO', `Auto-adopted codev in: ${workspacePath}`);
    } catch (err) {
      return { success: false, error: `Failed to adopt codev: ${(err as Error).message}` };
    }
  }

  // Phase 4 (Spec 0090): Tower manages terminals directly
  // No dashboard-server spawning - tower handles everything
  try {
    // Ensure workspace has port allocation
    const resolvedPath = workspaceKey(fs.realpathSync(workspacePath));

    // Persist in known_workspaces so the workspace survives terminal cleanup
    registerKnownWorkspace(resolvedPath);

    // Initialize workspace terminal entry
    const entry = _deps.getWorkspaceTerminalsEntry(resolvedPath);

    // Create architect terminal if `main` is not already present.
    // Spec 755: this is the workspace-start path; it creates the default
    // 'main' architect. Additional named architects come via the Phase 2 CLI.
    // Spec 786 Phase 3: gate changed from `size === 0` to `!has('main')`. The
    // size-based gate was unsafe once `state.db.architect` can carry sibling
    // rows across stop+start — if a reconciliation path repopulated siblings
    // before launchInstance ran, the old gate would have skipped main creation
    // entirely. Gating on `main` specifically guarantees main is always
    // created/present after launchInstance returns success.
    const mailNotices: string[] = [];
    const held: HeldStart[] = [];
    const signInNotChecked: SignInNotChecked[] = [];
    const launchNotices: string[] = [];
    // Spec 2178 (R2, R5): a running main keeps what it was started on; choosing again needs a stop.
    if (opts.mainLaunch && entry.architects.has(DEFAULT_ARCHITECT_NAME)) {
      return {
        success: false,
        error: `Architect '${DEFAULT_ARCHITECT_NAME}' is running, and a running agent keeps what it was started on. ` +
          'To start it on another profile: `afx workspace stop`, then `afx workspace start --profile <name>` (or `--cmd` with `--harness`).',
        adopted,
      };
    }
    if (!entry.architects.has('main')) {
      // Spec 2178 (R5, R6): main runs what its row records (`TOWER_ARCHITECT_CMD`, the CI stub, in
      // place of a default's command); a row with no record starts on the default and is recorded.
      // A record that cannot run refuses the start, never falling back to the default.
      let mainLaunch: ArchitectLaunch;
      try {
        mainLaunch = architectLaunchFor(resolvedPath, DEFAULT_ARCHITECT_NAME, { mode: 'start', log: _deps.log, choice: opts.mainLaunch });
      } catch (err) {
        const errMsg = isLaunchRefusal(err)
          ? err.message
          : `Failed to create architect terminal: ${(err as Error).message}`;
        _deps.log('ERROR', errMsg);
        return { success: false, error: errMsg, adopted };
      }

      // Spec 2104 S1 (#2102): not started while their harness reports signed out.
      const signIn = await checkArchitectsSignIn(workspacePath, resolvedPath, mainLaunch, opts.mainLaunch !== undefined);
      if (signIn && 'refused' in signIn) {
        _deps.log('ERROR', signIn.refused);
        return { success: false, error: signIn.refused, adopted };
      }
      if (signIn && 'held' in signIn) {
        // Spec 2178 (R5): a choice on another harness gave up the conversation as it was recorded.
        const fresh = mainLaunch.freshConversation;
        if (fresh) _deps.log('INFO', fresh);
        return { success: true, adopted, workspacePath: resolvedPath, held: signIn.held, ...(fresh ? { launchNotices: [fresh] } : {}) };
      }
      if (signIn) signInNotChecked.push(...signIn.notChecked);

      const manager = _deps.getTerminalManager();

      try {
        // The command and its args; the role prompt is injected below.
        const cmdParts = mainLaunch.argv;
        const cmd = cmdParts[0];
        // The architect row's `cmd` column, kept for older readers.
        const architectCmd = cmdParts.join(' ');

        // Issue #832 / #1145: resume main's persisted conversation ONLY when its
        // workspace-scoped row carries a session id (which resolveArchitectLaunch
        // additionally ownership-verifies against the on-disk session store);
        // anything else spawns fresh with a newly minted id, persisted on the
        // architect row below so the next restart resumes it. This block only
        // handles `main`; sibling architects resume the same way via the
        // reconciliation loop at the end of launchInstance → addArchitect,
        // which reads each sibling's own row.
        //
        // The mtime-based jsonl-discovery fallback that used to run here for
        // legacy pre-#832 rows was removed by #1145: on a fresh workspace
        // (`codev adopt` / first touch) it resumed whatever Claude conversation
        // the user last held in this directory — hijacking personal sessions,
        // and roleless too, since the resume path skips role injection. Even
        // row-gated, mtime cannot distinguish the architect's last session from
        // a newer personal one in the same cwd, so the fallback is gone rather
        // than re-gated. A legacy row without an id costs one fresh spawn, then
        // self-heals onto the stored-UUID path. Discovery (`buildResume`)
        // survives for builder resume only, where the worktree cwd is private.
        // A global.db read failure also degrades to a fresh spawn — never
        // resume on uncertainty.
        let storedSessionId: string | null = null;
        try {
          storedSessionId = getArchitectByName(resolvedPath, DEFAULT_ARCHITECT_NAME)?.sessionId ?? null;
        } catch { /* global.db unreadable — spawn fresh */ }
        // Spec 2178 (R5): a conversation cannot move between harnesses. Not resuming it here clears
        // it from the row in the same write as the new record (the row takes the new id, or none).
        if (mainLaunch.freshConversation) storedSessionId = null;
        // Issue #1224: reconcile the stored session id against the live process
        // table before resuming (default 'main' recovers via `workspace start`,
        // so this launch path is main's mint-or-reclaim site). Reap our own
        // superseded main shellper; a foreign holder forces a fresh session.
        let foreignMainHolder = false;
        let mainHolderPlace: Exclude<SessionHolder, 'free'> | undefined;
        if (storedSessionId) {
          ({ foreignHolder: foreignMainHolder, foreignPlace: mainHolderPlace } = await reconcileArchitectSessionHolder({
            sessionId: storedSessionId,
            identity: { workspacePath: resolvedPath, architectName: DEFAULT_ARCHITECT_NAME },
            selfPid: process.pid,
            log: _deps.log,
            agents: () => readAgentRoots(),
          }));
        }
        // Issue #2275: a conversation that went on in a derived session (moved to Claude Code's
        // background daemon) is resumed where it went on, in this architect's own process.
        const mainChain = storedSessionId
          ? await resolveArchitectChain(workspacePath, DEFAULT_ARCHITECT_NAME, storedSessionId, { log: _deps.log })
          : undefined;
        // Spec 2410 (R4.5): what Codex takes, learned (once per Tower, within its limit) before the launch.
        await readyReporterProbe(mainLaunch.spec.provider, launchProgram(mainLaunch.spec.record.command));
        const { args: cmdArgs, env: harnessEnv, sessionId: mainSessionId, resumed, fallback, notice: chainNotice, resumedFrom } = resolveArchitectLaunch({
          workspacePath,
          name: DEFAULT_ARCHITECT_NAME,
          baseArgs: cmdParts.slice(1),
          storedSessionId,
          hasLiveHolder: () => foreignMainHolder,
          log: _deps.log,
          launch: mainLaunch.spec,
          ...(mainChain ? { chain: mainChain } : {}),
          ...(mainHolderPlace ? { holderPlace: mainHolderPlace } : {}),
        });
        if (chainNotice) launchNotices.push(chainNotice);
        // Issue #2314: never resume an older record of the conversation in silence.
        const olderWarning = resumedFrom ? olderResumeWarning(workspacePath, DEFAULT_ARCHITECT_NAME, resumedFrom) : undefined;
        if (olderWarning) {
          _deps.log('WARN', `${olderWarning} (${workspacePath})`);
          launchNotices.push(olderWarning);
        }
        if (resumed && mainSessionId) {
          _deps.log('INFO', `Resuming architect '${DEFAULT_ARCHITECT_NAME}' session ${mainSessionId.slice(0, 8)}… in ${workspacePath}`);
        }

        // Build env with Claude Code session markers removed so spawned Claude
        // processes don't detect a nested session (#1219), and merge harness env
        // vars. Spec 755: inject CODEV_ARCHITECT_NAME so afx spawn invocations
        // from inside this terminal can record the spawning architect. Spec 1595:
        // its workspace beside it, and Tower's port, for the lifecycle reporter.
        const cleanEnv = withTowerPort({
          ...sanitizeAgentEnv(process.env),
          ...harnessEnv,
          CODEV_ARCHITECT_NAME: DEFAULT_ARCHITECT_NAME,
          [ARCHITECT_WORKSPACE_ENV]: resolvedPath,
        } as Record<string, string>, _deps.towerPort);

        // Try shellper first for persistent session with auto-restart
        let shellperCreated = false;
        if (_deps.shellperManager) {
          try {
            const sessionId = crypto.randomUUID();
            // Issue #1149: if the resumed conversation fast-fails at runtime
            // (jsonl vanished after the bake, or corrupt), degrade to a fresh
            // launch instead of burning all 50 restarts on identical args.
            let crashLoopFallback;
            if (resumed && storedSessionId && fallback) {
              crashLoopFallback = buildArchitectCrashLoopFallback({
                workspacePath: resolvedPath,
                architectName: DEFAULT_ARCHITECT_NAME,
                storedSessionId,
                fallback,
                baseEnv: cleanEnv,
                log: _deps.log,
              });
            }
            const client = await _deps.shellperManager.createSession({
              sessionId,
              command: cmd,
              args: cmdArgs,
              cwd: workspacePath,
              env: cleanEnv,
              crashLoopFallback,
              // Issue #1264: a clean exit reruns the harness fresh (no --resume)
              // instead of ending the session. Built from the ORIGINAL baseArgs,
              // never from cmdArgs — those may already carry a `--resume`.
              freshLaunch: buildArchitectFreshLaunch({
                workspacePath: resolvedPath,
                architectName: DEFAULT_ARCHITECT_NAME,
                baseArgs: cmdParts.slice(1),
                baseEnv: cleanEnv,
                log: _deps.log,
                launch: mainLaunch.spec,
              }),
              // Issue #2066: a crash or kill resumes the conversation once it
              // exists; replaying a fresh launch's `--session-id` is refused then.
              crashRelaunch: buildArchitectCrashRelaunch({
                workspacePath: resolvedPath,
                architectName: DEFAULT_ARCHITECT_NAME,
                baseArgs: cmdParts.slice(1),
                baseEnv: cleanEnv,
                log: _deps.log,
                launch: mainLaunch.spec,
              }),
              ...defaultSessionOptions({ restartOnExit: true, restartDelay: 2000, maxRestarts: 50 }),
            });

            // Read session info BEFORE awaiting replay: an instantly-exiting
            // child's EXIT frame can remove the session during the await (#1198)
            const shellperInfo = _deps.shellperManager.getSessionInfo(sessionId)!;
            const replayData = await client.waitForReplay(); // #1198: fresh shellpers always send REPLAY (possibly empty)

            // Create a PtySession backed by the shellper client. Spec 1313:
            // thread the harness command/args so the render-gate resolves this
            // architect's profile directly (architects have no `.builder-start.sh`
            // backstop; without this, `afx send architect` always holds no-profile).
            const session = manager.createSessionRaw({
              label: 'Architect',
              cwd: workspacePath,
              command: cmd,
              args: cmdArgs,
            });
            const ptySession = manager.getSession(session.id);
            if (ptySession) {
              ptySession.attachShellper(client, replayData, shellperInfo.pid, sessionId);
              // Auto-restart is configured at the shellper level — tell PtySession
              // to keep WebSocket clients connected when the process exits.
              ptySession.restartOnExit = true;
            }

            // Spec 755: default architect is named 'main'; role_id stores the name.
            entry.architects.set('main', session.id);
            // PIR #1475: persist what the session reports. A fresh spawn is the
            // no-op case — the shellper's WELCOME echoes the `cmd` we just gave
            // it — but the accessor keeps one rule at every persist site: the row
            // records what is RUNNING, not what was requested.
            logSessionIdentity(_deps.log, 'architect-launch', session.id, ptySession, cmd);
            _deps.saveTerminalSession(session.id, resolvedPath, 'architect', 'main', shellperInfo.pid,
              shellperInfo.socketPath, shellperInfo.pid, shellperInfo.startTime, null, workspacePath,
              persistableCommand(ptySession) ?? cmd,
              { sessionId: shellperInfo.shellperSessionId, secret: shellperInfo.secret });

            // Spec 755: persist to local state.db (architect table) so afx
            // status / stop see the architect via loadState's scalar shim.
            // Bugfix #826: scoped by workspace_path.
            try {
              setArchitect(resolvedPath, {
                name: DEFAULT_ARCHITECT_NAME,
                cmd: architectCmd,
                startedAt: new Date().toISOString(),
                terminalId: session.id,
                sessionId: mainSessionId ?? undefined,
                ...(mainLaunch.store ? { launch: mainLaunch.store } : {}),
              });
            } catch (stateErr) {
              _deps.log('WARN', `Failed to persist architect to state.db: ${(stateErr as Error).message}`);
            }

            // Clean up cache/SQLite when the shellper session permanently exits
            // (e.g., max restarts exceeded or killed). With restartOnExit, this
            // only fires for permanent death — normal exits are suppressed by PtySession.
            if (ptySession) {
              ptySession.on('exit', (exitCode?: number, signal?: number | string | null) => {
                const currentEntry = _deps!.getWorkspaceTerminalsEntry(resolvedPath);
                let exitedName: string | null = null;
                for (const [name, tid] of currentEntry.architects) {
                  if (tid === session.id) {
                    exitedName = name;
                    currentEntry.architects.delete(name);
                    break;
                  }
                }
                _deps!.deleteTerminalSession(session.id);
                // Spec 786 Phase 3 / OQ-B: delete the persisted architect row
                // on permanent exit so state.db mirrors reality. Skip on
                // intentional stop so the row survives a graceful stop+start.
                if (exitedName && !isIntentionallyStopping(resolvedPath)) {
                  try {
                    setArchitectByName(resolvedPath, exitedName, null);
                  } catch { /* best-effort cleanup */ }
                }
                _deps!.log('INFO', `Architect shellper session exited for ${workspacePath} (code=${exitCode ?? null}, signal=${signal ?? null})`);
              });
            }

            shellperCreated = true;
            _deps.log('INFO', `Created shellper-backed architect session for workspace: ${workspacePath}`);
          } catch (shellperErr) {
            _deps.log('WARN', `Shellper creation failed for architect, falling back: ${(shellperErr as Error).message}`);
          }
        }

        // Fallback: non-persistent session (graceful degradation per plan)
        // Shellper is the only persistence backend for new sessions.
        if (!shellperCreated) {
          const session = await manager.createSession({
            command: cmd,
            args: cmdArgs,
            cwd: workspacePath,
            label: 'Architect',
            env: cleanEnv,
          });

          // Spec 755: default architect is named 'main'; role_id stores the name.
          entry.architects.set('main', session.id);
          _deps.saveTerminalSession(session.id, resolvedPath, 'architect', 'main', session.pid, null, null, null, null, workspacePath, cmd);

          // Spec 755: persist to local state.db so afx status / stop see it.
          // Bugfix #826: scoped by workspace_path.
          try {
            setArchitect(resolvedPath, {
              name: DEFAULT_ARCHITECT_NAME,
              cmd: architectCmd,
              startedAt: new Date().toISOString(),
              terminalId: session.id,
              sessionId: mainSessionId ?? undefined,
              ...(mainLaunch.store ? { launch: mainLaunch.store } : {}),
            });
          } catch (stateErr) {
            _deps.log('WARN', `Failed to persist architect to state.db: ${(stateErr as Error).message}`);
          }

          const ptySession = manager.getSession(session.id);
          if (ptySession) {
            ptySession.on('exit', () => {
              const currentEntry = _deps!.getWorkspaceTerminalsEntry(resolvedPath);
              let exitedName: string | null = null;
              for (const [name, tid] of currentEntry.architects) {
                if (tid === session.id) {
                  exitedName = name;
                  currentEntry.architects.delete(name);
                  break;
                }
              }
              _deps!.deleteTerminalSession(session.id);
              // Spec 786 Phase 3 / OQ-B: delete the persisted architect row
              // on permanent exit; preserve on intentional stop.
              if (exitedName && !isIntentionallyStopping(resolvedPath)) {
                try {
                  setArchitectByName(resolvedPath, exitedName, null);
                } catch { /* best-effort cleanup */ }
              }
              _deps!.log('INFO', `Architect pty exited for ${workspacePath}`);
            });
          }

          _deps.log('WARN', `Architect terminal for ${workspacePath} is non-persistent (shellper unavailable)`);
        }

        _deps.log('INFO', `Created architect terminal for workspace: ${workspacePath}`);
        const mainTerminalId = entry.architects.get('main');
        const mainNotice = warnIfMailWillBeHeld(
          _deps.log,
          mainTerminalId ? manager.getSession(mainTerminalId) : null,
          { kind: 'architect', scope: resolvedPath, name: DEFAULT_ARCHITECT_NAME },
          `architect '${DEFAULT_ARCHITECT_NAME}'`,
        );
        if (mainNotice) mailNotices.push(mainNotice);
        for (const notice of [mainLaunch.notice, mainLaunch.freshConversation, mainLaunch.notDefault]) {
          if (!notice) continue;
          _deps.log('INFO', notice);
          launchNotices.push(notice);
        }
      } catch (err) {
        const errMsg = `Failed to create architect terminal: ${(err as Error).message}`;
        _deps.log('ERROR', errMsg);
        return { success: false, error: errMsg, adopted };
      }
    }

    // Spec 786 Phase 3: re-spawn persisted sibling architects.
    //
    // After `main` is guaranteed present (above), iterate any non-main rows in
    // `state.db.architect` FOR THIS WORKSPACE and call `addArchitect()` for
    // each. This restores siblings that survived `afx workspace stop` (the
    // intentional-stop flag preserved their rows). The ordering is critical:
    // `addArchitect()` rejects when `entry.architects.size === 0`, so it MUST
    // run after main creation.
    //
    // Bugfix #826: `getArchitects(resolvedPath)` reads ONLY rows whose
    // `workspace_path` matches — migration v11 added that column to the
    // architect table as part of the composite primary key. Workspaces are
    // isolated by construction; the cross-workspace leak is eliminated at the
    // schema level rather than via per-call-site guards.
    //
    // Idempotency: skip names already in `entry.architects` so a re-entrant
    // launch (or a race with `reconcileTerminalSessions`) doesn't double-spawn.
    //
    // Issue #1150: a row is only trusted when it carries liveness evidence: a
    // matching `terminal_sessions` row, or a resumable session artifact per
    // `siblingRegistrationIsLive` (which exempts session-less harnesses). Rows
    // with neither are dead registrations, typically left behind by a removal
    // whose DB delete never stuck (wrong pre-#1118 state.db file, a stale
    // snapshot re-inserted by consolidation, WAL loss at OS-crash time); prune
    // them instead of resurrecting an architect the user removed.
    try {
      const persisted = getArchitects(resolvedPath);
      for (const a of persisted) {
        if (a.name === 'main') continue;
        if (entry.architects.has(a.name)) continue;
        if (
          !hasArchitectTerminalSession(a.name, resolvedPath, workspacePath) &&
          !persistedSiblingIsLive(workspacePath, resolvedPath, a)
        ) {
          try {
            setArchitectByName(resolvedPath, a.name, null);
            _deps.log('INFO', `Pruned dead sibling architect registration '${a.name}': no live terminal and no resumable session`);
          } catch (pruneErr) {
            _deps.log('WARN', `Failed to prune dead sibling architect registration '${a.name}': ${(pruneErr as Error).message}`);
          }
          continue;
        }
        const res = await addArchitect(workspacePath, a.name);
        if (!res.success) {
          _deps.log('WARN', `Failed to re-spawn persisted sibling architect '${a.name}': ${res.error}`);
          launchNotices.push(`Architect '${a.name}' was not started: ${res.error}`);
        } else if (res.held) {
          held.push(res.held);
        } else {
          if (res.signInNotChecked) signInNotChecked.push(res.signInNotChecked);
          if (res.mailNotice) mailNotices.push(res.mailNotice);
          if (res.launchNotice) launchNotices.push(res.launchNotice);
        }
      }
    } catch (siblingErr) {
      _deps.log('WARN', `Sibling reconciliation failed: ${(siblingErr as Error).message}`);
    }

    return {
      success: true,
      adopted,
      workspacePath: resolvedPath,
      ...(mailNotices.length > 0 ? { mailNotices } : {}),
      ...(held.length > 0 ? { held } : {}),
      ...(signInNotChecked.length > 0 ? { signInNotChecked } : {}),
      ...(launchNotices.length > 0 ? { launchNotices } : {}),
    };
  } catch (err) {
    return { success: false, error: `Failed to launch: ${(err as Error).message}` };
  }
}

/**
 * Issue #1150's session-artifact half of a persisted sibling's liveness, judged by the sibling's
 * own launch (Spec 2178, R5): a recorded sibling by its recorded harness, so one on a session-less
 * custom harness (agy) is kept without a conversation id. An unrecorded one is judged as before,
 * by the workspace's harness, which is what it starts on. A record that cannot run keeps the row:
 * `addArchitect` then refuses it with the reason, and the person can still repair it.
 */
function persistedSiblingIsLive(workspacePath: string, resolvedPath: string, sibling: ArchitectState): boolean {
  // Pass the reconcile logger so a retired-harness prune (Issue #1338) logs
  // its real reason instead of being misattributed to the generic
  // "no resumable session" line below.
  const log = _deps!.log;
  // Spec 2178: one that has never run has neither of #1150's signs, and is not dead.
  if (heldBeforeFirstStart(sibling)) return true;
  if (sibling.launch === undefined) {
    return siblingRegistrationIsLive(workspacePath, sibling.sessionId ?? null, { log });
  }
  let launch: ArchitectLaunchSpec;
  try {
    launch = architectLaunchFor(resolvedPath, sibling.name, { mode: 'start', row: sibling }).spec;
  } catch (err) {
    log('INFO', `Keeping sibling architect registration '${sibling.name}' rather than pruning it: its launch cannot run (${(err as Error).message.split('\n')[0]})`);
    return true;
  }
  return siblingRegistrationIsLive(workspacePath, sibling.sessionId ?? null, { log, launch });
}

/**
 * Kill a terminal session, including its shellper auto-restart if applicable.
 * For shellper-backed sessions, calls SessionManager.killSession() which clears
 * the restart timer and removes the session before ending the shellper,
 * preventing it from auto-restarting the process.
 *
 * Issue #2176: it reports what it ended. `found` is whether Tower had the
 * terminal. For a shellper-backed terminal,
 * `shellperEnded` is whether its shellper process is gone: false when it
 * outlived the kill, or when SessionManager held no session for it (so it was
 * never signalled, only its child was, through the PtySession) and it is still
 * running. Null for a terminal with no shellper.
 */
async function endTerminal(
  manager: TerminalManager,
  terminalId: string,
): Promise<{ found: boolean; shellperEnded: boolean | null }> {
  if (!_deps) return { found: false, shellperEnded: null };

  const session = manager.getSession(terminalId);
  if (!session) return { found: false, shellperEnded: null };

  // If shellper-backed, disable auto-restart via SessionManager before killing the PtySession
  let shellperEnded: boolean | null = null;
  if (session.shellperBacked) {
    const killed = session.shellperSessionId && _deps.shellperManager
      ? await _deps.shellperManager.killSession(session.shellperSessionId)
      : false;
    // A session the manager no longer held may have ended on its own already.
    shellperEnded = killed || !processAlive(session.pid);
  }

  return { found: await manager.killSession(terminalId), shellperEnded };
}

/**
 * Issue #2176: stop a terminal as `endTerminal` does, and when its session process outlived
 * the kill, log an ERROR naming the terminal and the pid, and return the pid. `what` names the
 * stop in that line.
 */
export async function stopTerminal(
  manager: TerminalManager,
  terminalId: string,
  what: string,
): Promise<{ found: boolean; notEndedPid: number | null }> {
  const pid = manager.getSession(terminalId)?.pid;
  const { found, shellperEnded } = await endTerminal(manager, terminalId);
  if (shellperEnded !== false || pid === undefined) return { found, notEndedPid: null };
  _deps?.log('ERROR', `${what}: terminal ${terminalId} was stopped, but its session process (pid ${pid}) was not seen to end`);
  return { found, notEndedPid: pid };
}

/** Whether `pid` names a running process (one this process may not signal counts). */
function processAlive(pid: number): boolean {
  // `kill(0, 0)` and `kill(-1, 0)` address a group or every process, and succeed.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Stop an agent-farm instance by killing all its terminals.
 * Phase 4 (Spec 0090): Tower manages terminals directly.
 */
export async function stopInstance(workspacePath: string): Promise<{
  success: boolean;
  error?: string;
  stopped: number[];
  /** Issue #2176: terminals stopped whose session process was still running after the kill. */
  sessionProcessesNotEnded?: SessionProcessNotEnded[];
}> {
  if (!_deps) return { success: false, error: 'Tower is still starting up. Try again shortly.', stopped: [] };

  const stopped: number[] = [];
  const notEnded: SessionProcessNotEnded[] = [];
  const manager = _deps.getTerminalManager();

  // Resolve symlinks for consistent lookup
  let resolvedPath = workspacePath;
  try {
    if (fs.existsSync(workspacePath)) {
      resolvedPath = workspaceKey(fs.realpathSync(workspacePath));
    }
  } catch {
    // Ignore - use original path
  }

  // Get workspace terminals
  const entry = _deps.workspaceTerminals.get(resolvedPath) || _deps.workspaceTerminals.get(workspacePath);

  // Spec 2104 S1: a stopped workspace's architects are no longer waiting to start on sign-in.
  const releasedHolds = signInGate()?.releaseWorkspace(resolvedPath) ?? 0;
  if (releasedHolds > 0) _deps.log('INFO', `Stopping ${resolvedPath}: forgot ${releasedHolds} start(s) held for sign-in`);

  // Spec 786 Phase 3: mark the workspace as "intentionally stopping" so the
  // architect exit handlers triggered by the upcoming kills know NOT to delete
  // the persisted `state.db.architect` rows. The flag is cleared in `finally`
  // so any thrown error still releases it. Without this, the cascaded exit
  // handlers in tower-instances.ts (4 handlers) and tower-terminals.ts (1
  // handler) would delete sibling rows on every stop — making it impossible
  // for siblings to survive `afx workspace stop` + `start`.
  intentionallyStopping.add(workspaceKey(resolvedPath));
  if (resolvedPath !== workspacePath) intentionallyStopping.add(workspaceKey(workspacePath));
  try {
    if (entry) {
      // Spec 786 Phase 3 / PR iter-2 race-fix: register exit-promises for
      // every terminal BEFORE we kill anything. `endTerminal` returns
      // before the terminal's 'exit' event, which fires later, on its own
      // tick. If we cleared the flag in `finally` before 'exit'
      // fired, the cascaded architect exit handler would see
      // `isIntentionallyStopping === false` and incorrectly delete the
      // persisted `state.db.architect` row — defeating the entire Phase 3
      // persistence story. We await all 'exit' events (with a 5s safety
      // timeout per terminal) before falling through to the finally.
      const exitPromises: Promise<void>[] = [];

      // Issue #2176: a stop is not refused when a session process outlives its
      // kill; the stop goes on, and the process is named in the result and the
      // log. The terminal's state goes as usual (each terminal's exit handler
      // drops its row anyway). The architect registrations, which an intentional
      // stop keeps, are what a retry reaps it by: `afx workspace start`, before
      // relaunching each architect, reaps our own shellper still holding that
      // architect's stored session (#1224). A finished builder's is stopped by
      // `afx cleanup`, which finds the worktree's shellpers itself; the husk
      // sweep reaps any childless one.
      const stopOne = async (terminalId: string, kind: 'architect' | 'shell' | 'builder', name: string): Promise<void> => {
        const session = manager.getSession(terminalId);
        if (!session) return;
        exitPromises.push(waitForTerminalExit(manager, terminalId));
        const { notEndedPid } = await stopTerminal(manager, terminalId, `Stopping ${resolvedPath}, ${kind} '${name}'`);
        stopped.push(session.pid);
        if (notEndedPid !== null) notEnded.push({ terminalId, pid: notEndedPid, kind, name });
      };

      // Kill all architects (disable shellper auto-restart if applicable)
      // Spec 755: iterate the named-architect Map instead of the old scalar.
      for (const [name, terminalId] of entry.architects) await stopOne(terminalId, 'architect', name);

      // Kill all shells (disable shellper auto-restart if applicable)
      for (const [name, terminalId] of entry.shells) await stopOne(terminalId, 'shell', name);

      // Kill all builders (disable shellper auto-restart if applicable)
      for (const [name, terminalId] of entry.builders) await stopOne(terminalId, 'builder', name);

      // Await every 'exit' event before clearing the intentional-stop flag.
      // Each promise has its own 5s safety timeout so a stuck process never
      // blocks the stop indefinitely.
      if (exitPromises.length > 0) {
        await Promise.all(exitPromises);
      }

      // Clear workspace from registry
      _deps.workspaceTerminals.delete(resolvedPath);
      _deps.workspaceTerminals.delete(workspacePath);

      // TICK-001: Delete all terminal sessions from SQLite
      // Spec 786 Phase 3 Cl2: this is a full wipe of `terminal_sessions` rows.
      // Sibling architect rows in `state.db.architect` are preserved by the
      // intentional-stop flag above; on next launchInstance, siblings are
      // re-spawned via addArchitect which creates fresh terminal_sessions rows.
      _deps.deleteWorkspaceTerminalSessions(resolvedPath);
      if (resolvedPath !== workspacePath) {
        _deps.deleteWorkspaceTerminalSessions(workspacePath);
      }

      // Bugfix #474: Delete all file tabs for this workspace
      _deps.deleteFileTabsForWorkspace(resolvedPath);
      if (resolvedPath !== workspacePath) {
        _deps.deleteFileTabsForWorkspace(workspacePath);
      }
    }
  } finally {
    intentionallyStopping.delete(workspaceKey(resolvedPath));
    if (resolvedPath !== workspacePath) intentionallyStopping.delete(workspaceKey(workspacePath));
  }

  if (stopped.length === 0) {
    return { success: true, error: 'No terminals found to stop', stopped };
  }

  return { success: true, stopped, ...(notEnded.length > 0 ? { sessionProcessesNotEnded: notEnded } : {}) };
}

// ============================================================================
// addArchitect (Spec 755) — register an additional named architect terminal
// ============================================================================

export interface AddArchitectResult {
  success: boolean;
  name?: string;
  terminalId?: string;
  error?: string;
  /** Issue #2083: set when this architect's mail will be held `no-profile`, to show who started it. */
  mailNotice?: string;
  /**
   * Spec 2104 S1: set when the architect was not started because its harness reports signed out
   * (`success` is true, with no terminal); Tower starts it within a minute of the sign-in.
   */
  held?: HeldStart;
  /** Spec 2104 S1: set when it was started without a sign-in check (its command names no known harness). */
  signInNotChecked?: SignInNotChecked;
  /**
   * Spec 2178: set when it started on the default because its row had no launch record (R6), or on
   * another harness than its row last ran, so on a fresh conversation (R5).
   */
  launchNotice?: string;
}

/**
 * Add a named architect terminal to an already-active workspace (Spec 755).
 *
 * Differs from `launchInstance` in that:
 *   - The workspace must already be running (a 'main' architect must exist).
 *   - Either accepts an explicit `name` (validated) or auto-numbers as
 *     `architect-<N>` (smallest unused integer ≥ 2).
 *   - Rejects collisions on already-registered names.
 *
 * On success returns the chosen name and the new terminal session ID.
 *
 * `choice` (Spec 2178 R2, `afx workspace add-architect --profile`/`--cmd`) is what to start it on;
 * without one it runs its row's record, else the workspace default. A choice is checked (R3, R4)
 * before any terminal, row or hold, and a start held for sign-in records it on the architect's row.
 */
export async function addArchitect(
  workspacePath: string,
  requestedName?: string,
  choice?: ChosenLaunch,
): Promise<AddArchitectResult> {
  if (!_deps) return { success: false, error: 'Tower is still starting up. Try again shortly.' };

  // Resolve symlinks for consistent lookup
  let resolvedPath = workspacePath;
  try {
    if (fs.existsSync(workspacePath)) {
      resolvedPath = workspaceKey(fs.realpathSync(workspacePath));
    }
  } catch {
    // Use original path on resolution failure
  }

  const entry = _deps.workspaceTerminals.get(resolvedPath) || _deps.workspaceTerminals.get(workspacePath);
  const gate = signInGate();
  if (!entry || entry.architects.size === 0) {
    // Spec 2104 S1: its architects are held for sign-in, which is the reason to give.
    const heldMain = gate?.heldStarts(resolvedPath).find((h) => h.agent === DEFAULT_ARCHITECT_NAME);
    if (heldMain) {
      return {
        success: false,
        error: `Workspace '${workspacePath}' has not started its architects: ${heldMain.words}. Add the architect once it is running.`,
      };
    }
    return {
      success: false,
      error: `Workspace '${workspacePath}' is not running. Start it with 'afx workspace start' first.`,
    };
  }
  // Spec 2104 S1: an architect held for sign-in is taken, as one that is running.
  const heldNames = gate?.heldAgents(resolvedPath) ?? new Set<string>();

  // Pick the architect's name: explicit or auto-numbered.
  // Spec 755: distinguish "no name supplied" (undefined, auto-number) from
  // "name supplied with empty value" (rejected — would otherwise silently
  // auto-number, bypassing validation).
  let name: string;
  if (requestedName !== undefined) {
    const trimmed = requestedName.trim();
    if (trimmed === '') {
      return {
        success: false,
        error: 'Architect name cannot be empty. Omit the name to auto-number, or supply a valid name.',
      };
    }
    const validationError = validateArchitectName(trimmed);
    if (validationError) {
      return { success: false, error: validationError };
    }
    if (entry.architects.has(trimmed)) {
      return {
        success: false,
        error: `Architect '${trimmed}' is already registered in this workspace.`,
      };
    }
    if (heldNames.has(trimmed)) {
      return {
        success: false,
        error: `Architect '${trimmed}' is already registered in this workspace, and waits for its harness to sign in.`,
      };
    }
    name = trimmed;
  } else {
    name = autoNumberArchitectName([...entry.architects.keys(), ...heldNames]);
  }

  // Spec 2178 (R5, R6): the architect runs what its row records: a sibling recreated at workspace
  // start runs its own record; a new one, or a row with no record, the workspace default, recorded
  // at this start. A record that cannot run refuses, never falling back to the default. Issue
  // #1338: a retired harness refuses here too, with its message. Nothing is created before this.
  let launch: ArchitectLaunch;
  try {
    launch = architectLaunchFor(resolvedPath, name, { mode: 'start', log: _deps.log, choice });
  } catch (err) {
    if (isLaunchRefusal(err)) return { success: false, error: err.message };
    throw err;
  }

  // Spec 2104 S1 (#2102): not started while its harness reports signed out; the gate adds it
  // once it signs in. Spec 2178 (R5): checked on its own record's harness.
  // An architect whose command names no harness Codev knows is not held: it starts with a note.
  let signInNotChecked: SignInNotChecked | undefined;
  if (gate) {
    const key = architectKey(resolvedPath, name);
    const identified = architectHarnessForGate(launch);
    const harness = identified.harness;
    if (harness === null) {
      [signInNotChecked] = gate.noteNotChecked({
        key,
        workspacePath: resolvedPath,
        agents: [name],
        who: `architect '${name}' of ${workspacePath}`,
        words: signInNotCheckedWords(identified.command, ARCHITECT_HARNESS_SETTING),
      });
    } else if ((await gate.mayStart(harness, `architect '${name}' of ${workspacePath}`)) === 'no') {
      const heldName = name;
      if (choice) {
        const refused = recordHeldChoice(workspacePath, resolvedPath, heldName, launch);
        if (refused !== null) {
          _deps.log('ERROR', refused);
          return { success: false, error: refused };
        }
      }
      const [held] = gate.holdBack({
        key,
        harness,
        agents: [heldName],
        workspacePath: resolvedPath,
        // Spec 2178: it starts what its row records by then, checked again (R4).
        start: async () => {
          const result = await addArchitect(workspacePath, heldName);
          if (!result.success) _deps?.log('ERROR', `Starting held architect '${heldName}' of ${workspacePath} failed: ${result.error}`);
        },
      });
      // Spec 2178 (R5): a choice on another harness gave up the conversation as it was recorded.
      if (launch.freshConversation) _deps.log('INFO', launch.freshConversation);
      return { success: true, name, held, ...(launch.freshConversation ? { launchNotice: launch.freshConversation } : {}) };
    } else {
      gate.release(key);
    }
  }

  const manager = _deps.getTerminalManager();
  const cmdParts = launch.argv;
  const cmd = cmdParts[0];
  // The architect row's `cmd` column, kept for older readers.
  const architectCmd = cmdParts.join(' ');
  // Issue #832: resume this sibling's persisted conversation when its row carries
  // a session id, else spawn fresh and mint one. The same call serves both a
  // user-driven `add-architect` (no row yet → fresh) and launchInstance's
  // reconcile loop re-spawning a persisted sibling after reboot (row has id →
  // resume). The returned id is persisted on the architect row below.
  let storedSessionId: string | null = null;
  try {
    storedSessionId = getArchitectByName(resolvedPath, name)?.sessionId ?? null;
  } catch { /* state.db unreadable — spawn fresh */ }
  // Spec 2178 (R5): a conversation cannot move between harnesses (see launchInstance).
  if (launch.freshConversation) storedSessionId = null;
  // Issue #1224: before deciding to resume, reconcile the stored session id
  // against the live process table. Reap our OWN superseded shellper(s) holding
  // it (mint-or-reclaim), and treat a foreign holder as "don't resume" so
  // resolveArchitectLaunch mints fresh instead of baking a colliding --resume.
  let foreignHolder = false;
  let holderPlace: Exclude<SessionHolder, 'free'> | undefined;
  if (storedSessionId) {
    ({ foreignHolder, foreignPlace: holderPlace } = await reconcileArchitectSessionHolder({
      sessionId: storedSessionId,
      identity: { workspacePath: resolvedPath, architectName: name },
      selfPid: process.pid,
      log: _deps.log,
      agents: () => readAgentRoots(),
    }));
  }
  // Issue #1338: a retired architect harness (e.g. gemini) makes
  // resolveArchitectLaunch throw at the launch boundary. This entry point (the
  // `add-architect` CLI / HTTP route) returns a result object rather than
  // throwing, so convert the retirement into a clean `{ success: false }` — the
  // caller in tower-routes.ts awaits this without its own try/catch, so an
  // uncaught throw would become an opaque 500 instead of the retirement message.
  // Scope the catch to the retirement only (mirrors launchInstance's fail path,
  // narrowed): every other error propagates unchanged. No worktree/porch/db
  // state is created before this point, so bailing here leaves nothing behind.
  // (Spec 2178: the launch above already resolved its harness, so this guards the same.)
  let resolved;
  try {
    // Issue #2275: as for 'main' in launchInstance.
    const chain = storedSessionId ? await resolveArchitectChain(workspacePath, name, storedSessionId, { log: _deps.log }) : undefined;
    // Spec 2410 (R4.5): as for 'main' in launchInstance.
    await readyReporterProbe(launch.spec.provider, launchProgram(launch.spec.record.command));
    resolved = resolveArchitectLaunch({
      workspacePath,
      name,
      baseArgs: cmdParts.slice(1),
      storedSessionId,
      hasLiveHolder: () => foreignHolder,
      log: _deps.log,
      launch: launch.spec,
      ...(chain ? { chain } : {}),
      ...(holderPlace ? { holderPlace } : {}),
    });
  } catch (err) {
    if (err instanceof RetiredHarnessError) return { success: false, error: err.message };
    throw err;
  }
  const { args: cmdArgs, env: harnessEnv, sessionId: conversationSessionId, resumed, fallback } = resolved;
  if (resumed && conversationSessionId) {
    _deps.log('INFO', `Resuming architect '${name}' session ${conversationSessionId.slice(0, 8)}… in ${workspacePath}`);
  }
  // Issue #2314: as for 'main' in launchInstance. Read before the launch writes to the record.
  const olderWarning = resolved.resumedFrom ? olderResumeWarning(workspacePath, name, resolved.resumedFrom) : undefined;
  if (olderWarning) _deps.log('WARN', `${olderWarning} (${workspacePath})`);

  // Spec 755: inject CODEV_ARCHITECT_NAME so the new architect terminal's
  // afx spawn invocations tag builders with this architect's name. Spec 1595:
  // its workspace beside it, and Tower's port, for the lifecycle reporter.
  const cleanEnv = withTowerPort({
    ...sanitizeAgentEnv(process.env),
    ...harnessEnv,
    CODEV_ARCHITECT_NAME: name,
    [ARCHITECT_WORKSPACE_ENV]: resolvedPath,
  } as Record<string, string>, _deps.towerPort);

  // Try shellper first; fall back to a non-persistent PTY if shellper is
  // unavailable (matches launchInstance's degradation).
  let sessionId: string | null = null;

  if (_deps.shellperManager) {
    try {
      const shellperSessionId = crypto.randomUUID();
      // Issue #1149: degrade a fast-failing resume to a fresh launch (see
      // matching block in launchInstance above).
      let crashLoopFallback;
      if (resumed && storedSessionId && fallback) {
        crashLoopFallback = buildArchitectCrashLoopFallback({
          workspacePath: resolvedPath,
          architectName: name,
          storedSessionId,
          fallback,
          baseEnv: cleanEnv,
          log: _deps.log,
        });
      }
      const client = await _deps.shellperManager.createSession({
        sessionId: shellperSessionId,
        command: cmd,
        args: cmdArgs,
        cwd: workspacePath,
        env: cleanEnv,
        crashLoopFallback,
        // Issue #1264: see the `main` launch path — same rule for siblings,
        // built from baseArgs so a `--resume` can never leak into the rerun.
        freshLaunch: buildArchitectFreshLaunch({
          workspacePath: resolvedPath,
          architectName: name,
          baseArgs: cmdParts.slice(1),
          baseEnv: cleanEnv,
          log: _deps.log,
          launch: launch.spec,
        }),
        // Issue #2066: see the `main` launch path.
        crashRelaunch: buildArchitectCrashRelaunch({
          workspacePath: resolvedPath,
          architectName: name,
          baseArgs: cmdParts.slice(1),
          baseEnv: cleanEnv,
          log: _deps.log,
          launch: launch.spec,
        }),
        ...defaultSessionOptions({ restartOnExit: true, restartDelay: 2000, maxRestarts: 50 }),
      });

      // Read session info BEFORE awaiting replay: an instantly-exiting
      // child's EXIT frame can remove the session during the await (#1198)
      const shellperInfo = _deps.shellperManager.getSessionInfo(shellperSessionId)!;
      const replayData = await client.waitForReplay(); // #1198: fresh shellpers always send REPLAY (possibly empty)

      // Spec 1313: thread the harness command/args so the render-gate resolves
      // this sibling architect's profile directly (no `.builder-start.sh` backstop).
      const session = manager.createSessionRaw({ label: `Architect (${name})`, cwd: workspacePath, command: cmd, args: cmdArgs });
      const ptySession = manager.getSession(session.id);
      if (ptySession) {
        ptySession.attachShellper(client, replayData, shellperInfo.pid, shellperSessionId);
        ptySession.restartOnExit = true;
      }

      entry.architects.set(name, session.id);
      // PIR #1475: hydrated identity wins; a fresh spawn echoes `cmd` (see the
      // main-architect launch above).
      logSessionIdentity(_deps.log, 'architect-launch-sibling', session.id, ptySession, cmd);
      _deps.saveTerminalSession(
        session.id, resolvedPath, 'architect', name, shellperInfo.pid,
        shellperInfo.socketPath, shellperInfo.pid, shellperInfo.startTime, null, workspacePath,
        persistableCommand(ptySession) ?? cmd,
        { sessionId: shellperInfo.shellperSessionId, secret: shellperInfo.secret },
      );

      // Spec 755: persist to local state.db so the architect appears in
      // getArchitects() and is included in legacy stop.ts cleanup.
      // Bugfix #826: scoped by workspace_path.
      try {
        setArchitectByName(resolvedPath, name, {
          name,
          cmd: architectCmd,
          startedAt: new Date().toISOString(),
          terminalId: session.id,
          sessionId: conversationSessionId ?? undefined,
          ...(launch.store ? { launch: launch.store } : {}),
        });
      } catch (stateErr) {
        _deps.log('WARN', `Failed to persist architect '${name}' to state.db: ${(stateErr as Error).message}`);
      }

      if (ptySession) {
        ptySession.on('exit', (exitCode?: number, signal?: number | string | null) => {
          const currentEntry = _deps!.getWorkspaceTerminalsEntry(resolvedPath);
          for (const [n, tid] of currentEntry.architects) {
            if (tid === session.id) {
              currentEntry.architects.delete(n);
              break;
            }
          }
          _deps!.deleteTerminalSession(session.id);
          // Spec 755: remove the architect row from local state.db too.
          // Spec 786 Phase 3: skip the row deletion when the workspace is
          // mid-intentional-stop so the sibling survives `afx workspace stop`.
          if (!isIntentionallyStopping(resolvedPath)) {
            try {
              setArchitectByName(resolvedPath, name, null);
            } catch { /* best-effort cleanup */ }
          }
          _deps!.log('INFO', `Architect shellper session '${name}' exited (code=${exitCode ?? null}, signal=${signal ?? null})`);
        });
      }

      sessionId = session.id;
      _deps.log('INFO', `Created shellper-backed architect '${name}' in workspace ${workspacePath}`);
    } catch (shellperErr) {
      _deps.log('WARN', `Shellper creation failed for architect '${name}', falling back: ${(shellperErr as Error).message}`);
    }
  }

  if (!sessionId) {
    try {
      const session = await manager.createSession({
        command: cmd,
        args: cmdArgs,
        cwd: workspacePath,
        label: `Architect (${name})`,
        env: cleanEnv,
      });

      entry.architects.set(name, session.id);
      _deps.saveTerminalSession(session.id, resolvedPath, 'architect', name, session.pid, null, null, null, null, workspacePath, cmd);

      try {
        // Bugfix #826: scoped by workspace_path.
        setArchitectByName(resolvedPath, name, {
          name,
          cmd: architectCmd,
          startedAt: new Date().toISOString(),
          terminalId: session.id,
          sessionId: conversationSessionId ?? undefined,
          ...(launch.store ? { launch: launch.store } : {}),
        });
      } catch (stateErr) {
        _deps.log('WARN', `Failed to persist architect '${name}' to state.db: ${(stateErr as Error).message}`);
      }

      const ptySession = manager.getSession(session.id);
      if (ptySession) {
        ptySession.on('exit', () => {
          const currentEntry = _deps!.getWorkspaceTerminalsEntry(resolvedPath);
          for (const [n, tid] of currentEntry.architects) {
            if (tid === session.id) {
              currentEntry.architects.delete(n);
              break;
            }
          }
          _deps!.deleteTerminalSession(session.id);
          // Spec 786 Phase 3: skip the row deletion when the workspace is
          // mid-intentional-stop so the sibling survives `afx workspace stop`.
          if (!isIntentionallyStopping(resolvedPath)) {
            try {
              setArchitectByName(resolvedPath, name, null);
            } catch { /* best-effort cleanup */ }
          }
          _deps!.log('INFO', `Architect pty '${name}' exited`);
        });
      }

      sessionId = session.id;
      _deps.log('WARN', `Architect '${name}' is non-persistent (shellper unavailable)`);
    } catch (err) {
      return { success: false, error: `Failed to create architect terminal: ${(err as Error).message}` };
    }
  }

  const mailNotice = warnIfMailWillBeHeld(
    _deps.log,
    _deps.getTerminalManager().getSession(sessionId!),
    { kind: 'architect', scope: resolvedPath, name },
    `architect '${name}'`,
  );
  const recordNotice = launch.notice ?? launch.freshConversation;
  if (recordNotice) _deps.log('INFO', recordNotice);
  // Issue #2275: what the launch did with a conversation that had moved on (logged where it was decided).
  const launchNotice = [olderWarning, [recordNotice, resolved.notice].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  return {
    success: true,
    name,
    terminalId: sessionId!,
    ...(mailNotice ? { mailNotice } : {}),
    ...(signInNotChecked ? { signInNotChecked } : {}),
    ...(launchNotice ? { launchNotice } : {}),
  };
}

// ============================================================================
// removeArchitect (Spec 786 Phase 4) — remove a named sibling architect
// ============================================================================

/**
 * Spec 786 Phase 4: remove a sibling architect.
 *
 * Refuses `main` (workspace-defining, undeletable). Refuses unknown names with
 * a 404-mappable error string. For known siblings, raises the intentional-stop
 * flag so the cascaded exit handler does NOT delete the row twice, kills the
 * sibling's PTY (disabling shellper auto-restart), then explicitly removes the
 * in-memory entry and persisted rows. Returns `{ success: true }` on success.
 *
 * Removing a sibling with in-flight builders is permitted (per OQ-A) — the
 * builders' subsequent `afx send architect` calls fall back to `main` via
 * `tower-messages.ts:336`.
 */
export async function removeArchitect(
  workspacePath: string,
  name: string,
): Promise<{ success: boolean; error?: string }> {
  if (!_deps) return { success: false, error: 'Tower is still starting up. Try again shortly.' };

  // Resolve symlinks for consistent lookup (matches addArchitect / stopInstance).
  let resolvedPath = workspacePath;
  try {
    if (fs.existsSync(workspacePath)) {
      resolvedPath = workspaceKey(fs.realpathSync(workspacePath));
    }
  } catch {
    // Use original path on resolution failure.
  }

  // Reserved-name check: `main` is workspace-defining and undeletable.
  if (name === DEFAULT_ARCHITECT_NAME) {
    return { success: false, error: "Cannot remove the default 'main' architect." };
  }

  const entry = _deps.workspaceTerminals.get(resolvedPath) || _deps.workspaceTerminals.get(workspacePath);
  // Spec 2104 S1: an architect held back for sign-in (added while signed out, or its crash
  // relaunch held) loses that start here. One that never started has nothing else to remove.
  const releasedHeld = signInGate()?.release(architectKey(resolvedPath, name)) ?? false;
  if (releasedHeld) {
    _deps.log('INFO', `Architect '${name}' of ${workspacePath}: its start, held for sign-in, is cancelled by its removal`);
  }
  if (!entry || entry.architects.size === 0) {
    // Spec 2178: one chosen but never started has a row and nothing running, so it goes now.
    let neverRan = false;
    try {
      const row = getArchitectByName(resolvedPath, name);
      neverRan = row !== null && heldBeforeFirstStart(row);
    } catch { /* registry unreadable: fall through to not-running */ }
    if (neverRan) setArchitectByName(resolvedPath, name, null);
    if (releasedHeld || neverRan) return { success: true };
    return {
      success: false,
      error: `Workspace '${workspacePath}' is not running. Start it with 'afx workspace start' first.`,
    };
  }

  const terminalId = entry.architects.get(name);
  if (!terminalId) {
    // Issue #1150: no live terminal, but persisted state may still exist in
    // EITHER table (a prior removal whose DB delete never stuck, or a stale
    // snapshot row re-inserted by the #1118 consolidation). Purge both the
    // registration row and any leftover terminal_sessions rows so this
    // command stays retryable after any partial removal — including the case
    // where only the terminal-session delete failed — and doubles as the
    // recovery tool for zombie state.
    let hasStaleRow = false;
    try {
      hasStaleRow = getArchitectByName(resolvedPath, name) !== null;
    } catch { /* registry unreadable: fall through to not-found */ }
    const staleTerminalIds = findArchitectTerminalSessionIds(name, resolvedPath, workspacePath);
    // Issue #1224 (symptom B): a shellper can outlive its registry row entirely
    // — a give-up husk or a stale remnant that deregistered while looping. With
    // no live terminal AND no rows, the historical code returned "not found"
    // while the process kept running, and remove-architect could not clear it.
    // Reap any of our own shellpers matching this identity so this command is
    // the recovery tool for a live-process-without-a-row zombie too.
    // One snapshot serves the identity match and the reap's pid-reuse check.
    let processSnapshot: ProcessEntry[] = [];
    try {
      processSnapshot = await listProcessEntries();
    } catch (err) {
      _deps.log('WARN', `Zombie shellper check for architect '${name}' skipped: ${(err as Error).message}`);
    }
    const zombiePids = await findOwnArchitectShellpers({
      identity: { workspacePath: resolvedPath, architectName: name },
      selfPid: process.pid,
      list: () => processSnapshot,
    });
    const zombieIdentities = shellperTeardownIdentities(processSnapshot, zombiePids);
    if (hasStaleRow || staleTerminalIds.length > 0 || zombiePids.length > 0) {
      // Issue #2176: this branch is the retry a removal that could not end its
      // session process points to. Reap first and check what survived: the
      // registration goes only once no session process of this architect runs,
      // so the retry never reports a removal while one is still alive.
      if (zombiePids.length > 0) {
        let reapError = '';
        try {
          await reapShellpers(zombiePids, { startTimes: zombieIdentities.startTimes, jobNames: zombieIdentities.jobNames });
        } catch (err) {
          reapError = ` (${(err as Error).message})`;
          _deps.log('WARN', `Zombie shellper reap for architect '${name}' incomplete: ${(err as Error).message}`);
        }
        const survivors = zombiePids.filter((pid) => processAlive(pid));
        if (survivors.length > 0) {
          const error =
            `Architect '${name}' was not removed: its session process (pid ${survivors.join(', ')}) was still running ` +
            `after Tower tried to end it${reapError}. The architect stays registered; retry ` +
            `'afx workspace remove-architect ${name}' to end it.`;
          _deps.log('ERROR', error);
          return { success: false, error };
        }
      }
      try {
        if (hasStaleRow) {
          setArchitectByName(resolvedPath, name, null);
        }
        for (const staleId of staleTerminalIds) {
          _deps.deleteTerminalSession(staleId);
        }
      } catch (err) {
        return {
          success: false,
          error: `Architect '${name}' has no live terminal, and deleting its stale state failed: ${(err as Error).message}. Retry 'afx workspace remove-architect ${name}'.`,
        };
      }
      _deps.log('INFO', `Purged stale architect state for '${name}' from workspace ${workspacePath} (no live terminal; registration=${hasStaleRow}, terminal rows=${staleTerminalIds.length}, zombie shellpers=${zombiePids.length})`);
      return { success: true };
    }
    if (releasedHeld) return { success: true };
    return { success: false, error: `Architect '${name}' not found in workspace '${workspacePath}'.` };
  }

  const manager = _deps.getTerminalManager();

  // Issue #2176: removal is a permanent stop. A shellper-backed session that
  // SessionManager does not hold cannot be ended from here: only its child
  // could be signalled, and the shellper would outlive the removal unregistered.
  // Refuse before anything is torn down, so the architect stays registered.
  // In practice the session manager has just dropped a session whose connection
  // died or whose program gave up; Tower drops the terminal moments later, and a
  // retry then reaches the stale-state branch above, which reaps by identity.
  // One whose process is already gone has nothing to end, so removal goes on.
  const ptySession = manager.getSession(terminalId);
  if (
    ptySession?.shellperBacked &&
    !(ptySession.shellperSessionId && _deps.shellperManager?.holdsSession(ptySession.shellperSessionId)) &&
    processAlive(ptySession.pid)
  ) {
    const error =
      `Architect '${name}' was not removed: Tower no longer holds its session process (pid ${ptySession.pid}), ` +
      `so it cannot end it yet. The architect stays registered. Tower drops its terminal within about ` +
      `15 seconds; retry 'afx workspace remove-architect ${name}' then to end the process.`;
    _deps.log('ERROR', error);
    return { success: false, error };
  }

  // Raise the intentional-stop flag so the cascaded exit handler does NOT also
  // delete the state.db row (we delete it explicitly below). Without this, the
  // exit handler would call setArchitectByName(name, null) — harmless but the
  // double-delete is wasteful and the intent (this is an intentional removal)
  // is clearer with the flag set.
  intentionallyStopping.add(workspaceKey(resolvedPath));
  if (resolvedPath !== workspacePath) intentionallyStopping.add(workspaceKey(workspacePath));
  try {
    // Spec 786 Phase 4 / PR iter-2 race-fix: register the exit-promise
    // BEFORE the kill so the listener is attached before node-pty can emit
    // 'exit'. Without awaiting it, the `finally` clears the flag too early
    // and the exit handler racing to re-delete the row sees the flag as
    // false. (In remove-architect's case, the double-delete would be
    // harmless — `setArchitectByName` is idempotent — but the same pattern
    // bites `stopInstance` where the row should NOT be deleted at all. Keep
    // both paths symmetric so a future contributor doesn't accidentally
    // diverge them.)
    const exitPromise = waitForTerminalExit(manager, terminalId);
    const { shellperEnded } = await endTerminal(manager, terminalId);
    entry.architects.delete(name);

    // Issue #2176: the terminal is gone, but its session process was not seen
    // to end. Keep the architect's registration (its terminal row goes with the
    // terminal: the exit handler drops it), so the architect stays registered
    // and a retry lands in the stale-state branch above, which reaps the process
    // by identity.
    if (shellperEnded === false) {
      await exitPromise;
      const errMsg =
        `Architect '${name}' was not removed: Tower stopped its terminal but could not confirm that its ` +
        `session process (pid ${ptySession?.pid}) ended. The architect stays registered; retry ` +
        `'afx workspace remove-architect ${name}' to end it.`;
      _deps.log('ERROR', errMsg);
      return { success: false, error: errMsg };
    }

    // Explicitly delete persisted rows (the intentional-stop flag suppressed
    // the exit-handler delete; we want the row gone for this remove path).
    // Bugfix #826: scoped by workspace_path.
    //
    // Issue #1150: these deletes ARE the removal, not optional cleanup. A
    // swallowed failure leaves a row that resurrects the architect on the
    // next workspace launch while the user was told "Removed". Collect
    // failures and surface them; the terminal teardown still completes, so a
    // retry lands in the stale-registration purge branch above.
    const deleteErrors: string[] = [];
    try {
      setArchitectByName(resolvedPath, name, null);
    } catch (err) {
      deleteErrors.push(`architect registration: ${(err as Error).message}`);
    }
    try {
      _deps.deleteTerminalSession(terminalId);
    } catch (err) {
      deleteErrors.push(`terminal session: ${(err as Error).message}`);
    }

    // Wait for the actual 'exit' event before clearing the flag.
    await exitPromise;
    // Issue #832: no session cleanup needed — the row delete above cleared the
    // persisted session_id, so a re-add with the same name starts fresh.

    if (deleteErrors.length > 0) {
      const errMsg =
        `Architect '${name}' terminal was stopped, but deleting its persisted state failed ` +
        `(${deleteErrors.join('; ')}). It may resurrect on the next workspace start. ` +
        `Retry 'afx workspace remove-architect ${name}' to purge it.`;
      _deps.log('ERROR', errMsg);
      return { success: false, error: errMsg };
    }
  } finally {
    intentionallyStopping.delete(workspaceKey(resolvedPath));
    if (resolvedPath !== workspacePath) intentionallyStopping.delete(workspaceKey(workspacePath));
  }

  _deps.log('INFO', `Removed architect '${name}' from workspace ${workspacePath}`);
  return { success: true };
}

