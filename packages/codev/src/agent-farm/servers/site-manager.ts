/**
 * The Site Manager's session (Spec 2041): the one agent of a site, in machine scope.
 *
 * Tower starts one Site Manager when it starts, in its home `<agent-farm dir>/site-manager/`,
 * with the command and harness from the machine config only. It persists its terminal
 * session in machine scope (a `terminal_sessions` row with a NULL workspace, type
 * `site-manager`) and its resumable conversation id in the one-row `site_manager` table. The
 * shellper restarts its harness when it exits, with the architects' crash-loop guard; on a
 * Tower restart the startup reconcile hands its row here and it is reconnected to the same
 * live process, before the #341 orphan sweep.
 *
 * Its live terminal handle is held here, never in `workspaceTerminals`, whose keys are listed
 * as workspaces. Nothing here registers a workspace.
 *
 * Its states in this phase are `running`, `stopped`, `off` and `failed`; phase 4 adds
 * readiness (`starting`, `not-ready`) and the controls.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AGENT_FARM_DIR } from '../lib/tower-client.js';
import { loadMachineConfig } from '../../lib/config.js';
import { isUnderTestRunner } from '../../lib/test-env.js';
import { isWindows } from '../../lib/platform.js';
import { findOnHostPath } from '../../lib/host-executable.js';
import { sanitizeAgentEnv, withTowerPort } from '../../lib/agent-env.js';
import { getGlobalDb } from '../db/index.js';
import { getSiteManagerRecord, setSiteManagerRecord } from '../state.js';
import { resolveSiteManagerShell, type SiteManagerShell } from '../utils/config.js';
import { findSiteManagerRolePath } from '../utils/roles.js';
import { SITE_MANAGER_ENV, SITE_MANAGER_ENV_VALUE } from '../utils/site-manager-identity.js';
import { defaultSessionOptions } from '../../terminal/index.js';
import {
  isIdentityRefused,
  isShellperPidReused,
  type CrashLoopFallback,
  type FreshLaunch,
  type ReconnectRestartOptions,
  type SessionManager,
} from '../../terminal/session-manager.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { reconcileArchitectSessionHolder } from './architect-session-holder.js';
import { persistableCommand } from './tower-utils.js';
import {
  capRingSeed,
  deleteTerminalSession,
  getTerminalManager,
  processExists,
  rowReconnectAuth,
  rowShellperAuth,
  rowShellperSessionId,
  saveSiteManagerSession,
} from './tower-terminals.js';
import type { DbTerminalSession } from './tower-types.js';

// ============================================================================
// Names and switches
// ============================================================================

/** The test switch: `off` keeps the Site Manager off whatever the config says. */
export const SITE_MANAGER_SWITCH_ENV = 'CODEV_TOWER_SITE_MANAGER';
/** The test stub: replaces the Site Manager's command, never its harness config. */
export const SITE_MANAGER_COMMAND_ENV = 'CODEV_TOWER_SITE_MANAGER_COMMAND';
/** The role file Tower writes into the Site Manager's home on every launch. */
export const SITE_MANAGER_ROLE_FILE = '.site-manager-role.md';
const SITE_MANAGER_LABEL = 'Site Manager';
/** The architects' restart policy (`launchInstance`), so the crash-loop guard is theirs. */
const RESTART_DELAY_MS = 2000;
const MAX_RESTARTS = 50;

/** The Site Manager's home: `site-manager/` under Tower's agent-farm directory (#1515). */
export function siteManagerHome(agentFarmDir: string = AGENT_FARM_DIR): string {
  return path.join(agentFarmDir, 'site-manager');
}

// ============================================================================
// Settings
// ============================================================================

/** Whether this Tower runs a Site Manager, and with what. */
export type SiteManagerSettings =
  | { enabled: false; reason: string }
  | { enabled: true; shell: SiteManagerShell };

/**
 * Read the Site Manager's settings: the test switch, then the machine config's
 * `siteManager.enabled`, then its command and harness. Throws, naming the cause, on a
 * malformed config, a retired or unknown harness, or a test Tower that would start a real
 * harness.
 */
export function resolveSiteManagerSettings(
  env: NodeJS.ProcessEnv = process.env,
  loadConfig: typeof loadMachineConfig = loadMachineConfig,
): SiteManagerSettings {
  const testSwitch = env[SITE_MANAGER_SWITCH_ENV] ?? '';
  if (testSwitch === 'off') {
    return { enabled: false, reason: `turned off for this Tower (${SITE_MANAGER_SWITCH_ENV}=off)` };
  }
  if (testSwitch !== '') {
    throw new Error(`${SITE_MANAGER_SWITCH_ENV} must be "off" or unset, got ${JSON.stringify(testSwitch)}`);
  }
  const config = loadConfig();
  if (config.siteManager?.enabled === false) {
    return {
      enabled: false,
      reason: 'turned off in ~/.codev/config.json (siteManager.enabled: false); set it to true, or remove it, to start it with Tower',
    };
  }
  const commandOverride = env[SITE_MANAGER_COMMAND_ENV] || undefined;
  if (!commandOverride && isUnderTestRunner()) {
    throw new Error(
      `a Tower under a test runner never starts a real harness for the Site Manager; ` +
      `set ${SITE_MANAGER_SWITCH_ENV}=off, or ${SITE_MANAGER_COMMAND_ENV} to a stub`,
    );
  }
  return { enabled: true, shell: resolveSiteManagerShell(config, commandOverride) };
}

// ============================================================================
// Status
// ============================================================================

export type SiteManagerSessionState = 'running' | 'stopped' | 'off' | 'failed';

/** What Tower knows of its Site Manager. Phase 4 grows this into the shared contract. */
export interface SiteManagerStatus {
  state: SiteManagerSessionState;
  /** Why it is off, stopped or failed, for a person to read. */
  reason?: string;
  /** The harness it runs, or would run, under. */
  harness?: string;
  /** Its terminal, while it has one. */
  terminalId: string | null;
  /** When this state began (ISO 8601). */
  since: string;
}

// ============================================================================
// Module state
// ============================================================================

export interface SiteManagerDeps {
  log: (level: 'INFO' | 'ERROR' | 'WARN', msg: string) => void;
  /** Tower's port, set as `CODEV_TOWER_PORT` in its terminal. */
  towerPort?: number;
  shellperManager: SessionManager | null;
  /** Tower's agent-farm directory; its home is `site-manager/` under it. */
  agentFarmDir: string;
}

/** The live Site Manager: its terminal, and the key its shellper session has in the SessionManager. */
interface LiveSiteManager {
  terminalId: string;
  sessionKey: string;
}

let _deps: SiteManagerDeps | null = null;
let _live: LiveSiteManager | null = null;
let _status: SiteManagerStatus = initialStatus();
/** One start at a time, so a start never yields two Site Managers. */
let _starting: Promise<void> | null = null;
/**
 * Every terminal that has been the Site Manager's in this Tower. Listings leave these out for
 * as long as the terminal manager holds them: an exited terminal stays there a while after
 * `_live` clears, and a stop clears `_live` before its terminal is gone. Terminal ids are never
 * reused, so remembering them is safe.
 */
const _siteManagerTerminals = new Set<string>();

function initialStatus(): SiteManagerStatus {
  return { state: 'stopped', reason: 'Tower has not started it yet', terminalId: null, since: new Date().toISOString() };
}

export function initSiteManager(deps: SiteManagerDeps): void {
  _deps = deps;
}

/** Forget the module state. The Site Manager's shellper outlives Tower, as every agent's does. */
export function shutdownSiteManager(): void {
  _deps = null;
  _live = null;
  _starting = null;
  _siteManagerTerminals.clear();
  _status = initialStatus();
}

export function getSiteManagerStatus(): SiteManagerStatus {
  return { ..._status };
}

/** The Site Manager's terminal id while it is live, else null. */
export function getSiteManagerTerminalId(): string | null {
  return _live?.terminalId ?? null;
}

/**
 * Whether `terminalId` is, or was, the Site Manager's: listings that show workspace terminals
 * leave it out, live or exited.
 */
export function isSiteManagerTerminal(terminalId: string): boolean {
  return _siteManagerTerminals.has(terminalId);
}

function setStatus(state: SiteManagerSessionState, details: { reason?: string; harness?: string } = {}): void {
  _status = {
    state,
    reason: details.reason,
    harness: details.harness ?? _status.harness,
    terminalId: _live?.terminalId ?? null,
    since: new Date().toISOString(),
  };
  const suffix = details.reason ? `: ${details.reason}` : '';
  _deps?.log(state === 'failed' ? 'ERROR' : 'INFO', `Site Manager ${state}${suffix}`);
}

// ============================================================================
// Launch arguments
// ============================================================================

type Log = SiteManagerDeps['log'];

/** The environment of the Site Manager's terminal: its identity, never an architect's. */
export function siteManagerEnv(baseEnv: NodeJS.ProcessEnv, towerPort: number | undefined): Record<string, string> {
  const env = sanitizeAgentEnv(baseEnv);
  delete env.CODEV_ARCHITECT_NAME;
  env[SITE_MANAGER_ENV] = SITE_MANAGER_ENV_VALUE;
  return withTowerPort(env, towerPort);
}

/** Create the home if it is missing, and return it. */
export function ensureSiteManagerHome(agentFarmDir: string): string {
  const home = siteManagerHome(agentFarmDir);
  fs.mkdirSync(home, { recursive: true });
  return home;
}

/**
 * Write the role into the home, and return how the harness injects it. Throws when the role
 * cannot be found, which only a broken install can give.
 */
export function writeSiteManagerRole(home: string, opts: { homeDir?: string; skeletonDir?: string } = {}): { content: string; file: string } {
  const found = findSiteManagerRolePath(opts);
  if (!found) {
    throw new Error('the Site Manager role (roles/site-manager.md) was not found in ~/.codev/roles/ or the installed package');
  }
  const content = fs.readFileSync(found.path, 'utf-8');
  const file = path.join(home, SITE_MANAGER_ROLE_FILE);
  fs.writeFileSync(file, content);
  return { content, file };
}

function withRole(shell: SiteManagerShell, args: string[], role: { content: string; file: string }): { args: string[]; env: Record<string, string> } {
  const injection = shell.harness.buildRoleInjection(role.content, role.file);
  return { args: [...args, ...injection.args], env: injection.env };
}

/** Whether a stored conversation may be resumed: the harness's ownership check, if it has one. */
function sessionIsOwned(shell: SiteManagerShell, sessionId: string, home: string, homeDir?: string): boolean {
  const verify = shell.harness.session?.verifyOwnership;
  if (!verify) return true;
  try {
    return verify(sessionId, home, { homeDir });
  } catch {
    return false;
  }
}

/** The command and its base arguments, as architects split theirs. */
export function splitCommand(command: string): { command: string; baseArgs: string[] } {
  const parts = command.trim().split(/\s+/);
  return { command: parts[0], baseArgs: parts.slice(1) };
}

export interface SiteManagerLaunch {
  args: string[];
  env: Record<string, string>;
  /** The conversation this launch runs, to persist; null for a harness without resume. */
  sessionId: string | null;
  resumed: boolean;
  /** When resuming: the fresh launch the crash-loop guard degrades to. */
  fallback?: { args: string[]; env: Record<string, string>; sessionId: string };
}

/**
 * Resume the stored conversation, or start a fresh one: `resolveArchitectLaunch`'s rules for
 * the Site Manager. A harness without resume starts fresh with nothing to persist. A stored id
 * is resumed only when the harness confirms it (its transcript exists for this home) and no
 * foreign process holds it; otherwise a new id is minted and pinned. A resume carries no role
 * injection (the conversation has it) and a precomputed fresh fallback for the crash-loop guard.
 */
export function resolveSiteManagerLaunch(opts: {
  shell: SiteManagerShell;
  home: string;
  role: { content: string; file: string };
  storedSessionId: string | null;
  foreignHolder: boolean;
  homeDir?: string;
  log?: Log;
}): SiteManagerLaunch {
  const { shell, home, role, storedSessionId } = opts;
  const { baseArgs } = splitCommand(shell.command);
  const session = shell.harness.session;
  if (!session) {
    return { ...withRole(shell, baseArgs, role), sessionId: null, resumed: false };
  }
  const skipResume = process.env['CODEV_SKIP_RESUME'] === '1';
  const canResume = !skipResume && storedSessionId !== null && sessionIsOwned(shell, storedSessionId, home, opts.homeDir);
  if (canResume && opts.foreignHolder) {
    opts.log?.('WARN', `Site Manager stored session ${storedSessionId!.slice(0, 8)}… is held by a foreign process; minting a fresh session`);
  } else if (canResume) {
    const fallbackSessionId = crypto.randomUUID();
    const fresh = withRole(shell, [...baseArgs, ...session.newSessionArgs(fallbackSessionId)], role);
    return {
      args: [...baseArgs, ...session.resumeArgs(storedSessionId!)],
      env: {},
      sessionId: storedSessionId,
      resumed: true,
      fallback: { args: fresh.args, env: fresh.env, sessionId: fallbackSessionId },
    };
  }
  const sessionId = crypto.randomUUID();
  return { ...withRole(shell, [...baseArgs, ...session.newSessionArgs(sessionId)], role), sessionId, resumed: false };
}

function persistSessionId(sessionId: string | null, harness: string, log: Log): void {
  try {
    setSiteManagerRecord({ sessionId, harness });
  } catch (err) {
    log('WARN', `Failed to persist the Site Manager's session id: ${(err as Error).message}`);
  }
}

/** #1149: when a resumed conversation crash-loops, degrade to the fresh fallback and record it. */
function crashLoopFallbackFor(launch: SiteManagerLaunch, baseEnv: Record<string, string>, shell: SiteManagerShell, log: Log): CrashLoopFallback | undefined {
  if (!launch.resumed || !launch.fallback) return undefined;
  const fallback = launch.fallback;
  return {
    args: fallback.args,
    env: { ...baseEnv, ...fallback.env },
    onApply: () => {
      log('WARN', `Site Manager resume of session ${launch.sessionId!.slice(0, 8)}… is unrecoverable; falling back to a fresh session`);
      persistSessionId(fallback.sessionId, shell.harnessName, log);
    },
  };
}

/**
 * #1264: a clean exit (the person quit the harness) reruns it fresh, never resumed, with the
 * role injected again and a new conversation id recorded.
 */
function freshLaunchFor(shell: SiteManagerShell, home: string, role: { content: string; file: string }, baseEnv: Record<string, string>, log: Log): FreshLaunch {
  return {
    next: () => {
      const { baseArgs } = splitCommand(shell.command);
      const session = shell.harness.session;
      if (!session) {
        const built = withRole(shell, baseArgs, role);
        return { args: built.args, env: { ...baseEnv, ...built.env } };
      }
      const sessionId = crypto.randomUUID();
      const built = withRole(shell, [...baseArgs, ...session.newSessionArgs(sessionId)], role);
      persistSessionId(sessionId, shell.harnessName, log);
      log('INFO', `Site Manager exited cleanly; rerunning with a fresh session ${sessionId.slice(0, 8)}… in ${home}`);
      return { args: built.args, env: { ...baseEnv, ...built.env } };
    },
  };
}

/**
 * The restart options for a reconnected Site Manager: when its harness exits, the shellper
 * reruns it resuming the stored conversation (no live-holder check: the holder at this point
 * is its own child, as for architects), with the crash-loop fallback and, when asked, the
 * clean-exit rerun.
 */
export function buildSiteManagerRestartOptions(opts: {
  shell: SiteManagerShell;
  home: string;
  towerPort: number | undefined;
  includeFreshLaunch: boolean;
  log: Log;
}): ReconnectRestartOptions {
  const { shell, home, log } = opts;
  const role = writeSiteManagerRole(home);
  const storedSessionId = getSiteManagerRecord()?.sessionId ?? null;
  const launch = resolveSiteManagerLaunch({ shell, home, role, storedSessionId, foreignHolder: false, log });
  if (launch.sessionId !== storedSessionId) persistSessionId(launch.sessionId, shell.harnessName, log);
  const baseEnv = siteManagerEnv(process.env, opts.towerPort);
  const restart: ReconnectRestartOptions = {
    command: splitCommand(shell.command).command,
    args: launch.args,
    cwd: home,
    env: { ...baseEnv, ...launch.env },
    restartDelay: RESTART_DELAY_MS,
    maxRestarts: MAX_RESTARTS,
  };
  if (opts.includeFreshLaunch) restart.freshLaunch = freshLaunchFor(shell, home, role, baseEnv, log);
  const crashLoopFallback = crashLoopFallbackFor(launch, baseEnv, shell, log);
  if (crashLoopFallback) restart.crashLoopFallback = crashLoopFallback;
  return restart;
}

// ============================================================================
// Reconnect (the startup reconcile's machine-scope branch, and on the fly)
// ============================================================================

/** Rows of the Site Manager's terminal sessions, which only it has in machine scope. */
function persistedSiteManagerRows(): DbTerminalSession[] {
  return getGlobalDb()
    .prepare('SELECT * FROM terminal_sessions WHERE workspace_path IS NULL')
    .all() as DbTerminalSession[];
}

function deleteRow(id: string): void {
  getGlobalDb().prepare('DELETE FROM terminal_sessions WHERE id = ?').run(id);
}

/** Whether a row's shellper is provably gone (dead, or its pid reused), so its row may go (#1686, #1877). */
async function rowIsProvablyDead(row: DbTerminalSession): Promise<boolean> {
  if (row.shellper_pid === null || !processExists(row.shellper_pid)) return true;
  return isShellperPidReused(row.shellper_pid, row.shellper_start_time);
}

/**
 * Reconnect the persisted Site Manager, or stop it when it is configured off. Called by the
 * startup reconcile with the machine-scope rows it set aside, before the #341 orphan sweep,
 * and by {@link startSiteManager} for a row the reconcile could not reach.
 *
 * - Enabled: the first row whose shellper answers becomes the live Site Manager, with restart
 *   options from the machine config. Any further live one is stopped: there is one Site Manager.
 * - Configured off: each live one is stopped and its row removed; the identity record stays.
 * - Settings unreadable (a malformed config, a retired harness): a live one is reconnected
 *   without an auto-restart, never killed on uncertainty (#1338's fail-closed rule).
 *
 * A row whose shellper is provably gone, or refused on identity, is deleted and its pid never
 * signaled. A row whose reconnect failed while its pid is alive is kept, as the workspace
 * reconcile keeps one (#1686).
 */
export async function adoptSiteManagerSessions(rows: DbTerminalSession[]): Promise<void> {
  const deps = _deps;
  if (!deps) return;
  let settings: SiteManagerSettings | null = null;
  try {
    settings = resolveSiteManagerSettings();
  } catch (err) {
    deps.log('WARN', `Site Manager settings unreadable; a live Site Manager is reconnected without restarting it: ${(err as Error).message}`);
  }
  const shellperManager = deps.shellperManager;
  if (!shellperManager) {
    deps.log('WARN', 'Shellper manager not initialized; cannot reconnect the Site Manager');
    return;
  }
  const home = siteManagerHome(deps.agentFarmDir);

  for (const row of rows) {
    if (!row.shellper_socket || row.shellper_pid === null || row.shellper_start_time === null) {
      deps.log('INFO', `Removing Site Manager row ${row.id}: it records no shellper`);
      deleteRow(row.id);
      continue;
    }
    // Adopt the first live one unless it is configured off; unknown settings still adopt.
    const keep = _live === null && settings?.enabled !== false;
    let restartOptions: ReconnectRestartOptions | undefined;
    if (keep && settings?.enabled) {
      try {
        // Recreated if it went missing, so the restart options (which write the role there)
        // can be built and a reconnected Site Manager keeps its auto-restart.
        ensureSiteManagerHome(deps.agentFarmDir);
        restartOptions = buildSiteManagerRestartOptions({
          shell: settings.shell, home, towerPort: deps.towerPort, includeFreshLaunch: true, log: deps.log,
        });
      } catch (err) {
        deps.log('WARN', `Site Manager restart options unavailable; reconnecting without an auto-restart: ${(err as Error).message}`);
      }
    }

    const client = await shellperManager.reconnectSession(
      row.id, row.shellper_socket, row.shellper_pid, row.shellper_start_time, restartOptions, rowReconnectAuth(row),
    );
    if (isIdentityRefused(client)) {
      deps.log('WARN', `Site Manager row ${row.id} refused reconnect on identity; removing the row without signaling pid ${row.shellper_pid}`);
      deleteRow(row.id);
      continue;
    }
    if (!client) {
      if (await rowIsProvablyDead(row)) {
        deps.log('INFO', `Site Manager row ${row.id}: its shellper is gone; removing the row`);
        deleteRow(row.id);
      } else {
        deps.log('WARN', `Site Manager row ${row.id}: reconnect failed but pid ${row.shellper_pid} is alive; leaving the row, retried on the next start`);
      }
      continue;
    }

    if (!keep) {
      const why = settings?.enabled === false ? settings.reason : 'a Site Manager is already live';
      deps.log('INFO', `Stopping Site Manager session ${row.id} (shellper ${row.shellper_pid}): ${why}`);
      await shellperManager.killSession(row.id);
      deleteRow(row.id);
      continue;
    }

    const replay = await client.waitForReplay();
    const manager = getTerminalManager();
    const identitySeed = row.command ?? restartOptions?.command ?? null;
    _siteManagerTerminals.add(row.id);
    manager.createSessionRaw({ label: SITE_MANAGER_LABEL, cwd: row.cwd ?? home, id: row.id, command: identitySeed ?? undefined });
    const ptySession = manager.getSession(row.id);
    if (ptySession) {
      ptySession.attachShellper(client, capRingSeed(replay, row.id), row.shellper_pid, rowShellperSessionId(row), replay);
      if (restartOptions) ptySession.restartOnExit = true;
      watchExit(ptySession, row.id);
    }
    deleteRow(row.id);
    saveSiteManagerSession({
      terminalId: row.id,
      pid: row.shellper_pid,
      shellperSocket: row.shellper_socket,
      shellperPid: row.shellper_pid,
      shellperStartTime: row.shellper_start_time,
      cwd: row.cwd ?? home,
      command: ptySession ? persistableCommand(ptySession) : identitySeed,
      shellperAuth: rowShellperAuth(row),
    });
    _live = { terminalId: row.id, sessionKey: row.id };
    setStatus('running', { harness: settings?.enabled ? settings.shell.harnessName : undefined });
    deps.log('INFO', `Reconnected the Site Manager → ${row.id} (shellper ${row.shellper_pid})`);
  }

  if (settings && !settings.enabled && _live === null) setStatus('off', { reason: settings.reason });
}

// ============================================================================
// Start
// ============================================================================

/**
 * Start the Site Manager unless it is live or configured off. Never throws and never blocks
 * Tower: a Site Manager that cannot start leaves its reason in its status. Serialised, so two
 * starts at once leave one Site Manager. A persisted session the reconcile could not reach is
 * reconnected first; one whose process is alive but cannot be reached is not started twice.
 */
export function startSiteManager(): Promise<void> {
  if (!_starting) {
    _starting = startOnce().finally(() => { _starting = null; });
  }
  return _starting;
}

async function startOnce(): Promise<void> {
  const deps = _deps;
  if (!deps || _live) return;
  let settings: SiteManagerSettings;
  try {
    settings = resolveSiteManagerSettings();
  } catch (err) {
    setStatus('failed', { reason: (err as Error).message });
    return;
  }
  if (!settings.enabled) {
    setStatus('off', { reason: settings.reason });
    return;
  }
  const harness = settings.shell.harnessName;
  try {
    const leftover = persistedSiteManagerRows();
    if (leftover.length > 0) {
      await adoptSiteManagerSessions(leftover);
      if (_live) return;
      const remaining = persistedSiteManagerRows();
      if (remaining.length > 0) {
        setStatus('failed', {
          harness,
          reason: `a Site Manager process (shellper pid ${remaining[0].shellper_pid}) is alive but Tower could not reconnect to it; it is not started twice`,
        });
        return;
      }
    }
    const { command } = splitCommand(settings.shell.command);
    if (findOnHostPath(command) === null) {
      setStatus('failed', { harness, reason: `its command "${command}" was not found on PATH; install the ${harness} harness, or set shell.siteManager in ~/.codev/config.json` });
      return;
    }
    await spawnSiteManager(deps, settings.shell);
  } catch (err) {
    setStatus('failed', { harness, reason: (err as Error).message });
  }
}

async function spawnSiteManager(deps: SiteManagerDeps, shell: SiteManagerShell): Promise<void> {
  const shellperManager = deps.shellperManager;
  if (!shellperManager) {
    throw new Error('Tower has no shellper session manager, and the Site Manager runs only in a persistent terminal');
  }
  const home = ensureSiteManagerHome(deps.agentFarmDir);
  const role = writeSiteManagerRole(home);
  const storedSessionId = getSiteManagerRecord()?.sessionId ?? null;

  // #1224: our own superseded shellper holding the stored conversation is reclaimed; any other
  // holder is foreign, left alone, and a fresh conversation is started.
  let foreignHolder = false;
  if (storedSessionId && shell.harness.session) {
    ({ foreignHolder } = await reconcileArchitectSessionHolder({
      sessionId: storedSessionId,
      identity: { siteManagerHome: home },
      selfPid: process.pid,
      log: deps.log,
    }));
  }
  const launch = resolveSiteManagerLaunch({ shell, home, role, storedSessionId, foreignHolder, log: deps.log });
  if (launch.resumed) deps.log('INFO', `Resuming the Site Manager's session ${launch.sessionId!.slice(0, 8)}…`);

  const { command } = splitCommand(shell.command);
  const baseEnv = siteManagerEnv(process.env, deps.towerPort);
  const env = { ...baseEnv, ...launch.env };
  const sessionKey = crypto.randomUUID();
  const client = await shellperManager.createSession({
    sessionId: sessionKey,
    command,
    args: launch.args,
    cwd: home,
    env,
    crashLoopFallback: crashLoopFallbackFor(launch, baseEnv, shell, deps.log),
    freshLaunch: freshLaunchFor(shell, home, role, baseEnv, deps.log),
    ...defaultSessionOptions({ restartOnExit: true, restartDelay: RESTART_DELAY_MS, maxRestarts: MAX_RESTARTS }),
  });
  // From here on a failure must not leave a shellper running untracked: the next start would
  // make a second Site Manager. It is rolled back, and the error goes on to the caller.
  let terminalId: string | null = null;
  try {
    // Read before awaiting the replay: an instantly-exiting child can remove the session (#1198).
    const info = shellperManager.getSessionInfo(sessionKey);
    if (!info) throw new Error('its shellper session ended as soon as it started');
    const replay = await client.waitForReplay();

    const manager = getTerminalManager();
    const created = manager.createSessionRaw({ label: SITE_MANAGER_LABEL, cwd: home, command, args: launch.args });
    terminalId = created.id;
    _siteManagerTerminals.add(created.id);
    const ptySession = manager.getSession(created.id);
    if (ptySession) {
      ptySession.attachShellper(client, replay, info.pid, sessionKey);
      ptySession.restartOnExit = true;
      watchExit(ptySession, created.id);
    }
    saveSiteManagerSession({
      terminalId: created.id,
      pid: info.pid,
      shellperSocket: info.socketPath,
      shellperPid: info.pid,
      shellperStartTime: info.startTime,
      cwd: home,
      command: (ptySession ? persistableCommand(ptySession) : null) ?? command,
      shellperAuth: { sessionId: info.shellperSessionId, secret: info.secret },
    });
    persistSessionId(launch.sessionId, shell.harnessName, deps.log);
    _live = { terminalId: created.id, sessionKey };
    setStatus('running', { harness: shell.harnessName });
    deps.log('INFO', `Started the Site Manager (${shell.harnessName}) in ${home} → ${created.id}${isWindows() ? '' : ` (shellper ${info.pid})`}`);
  } catch (err) {
    await rollbackSpawn(deps.log, shellperManager, sessionKey, terminalId);
    throw err;
  }
}

/**
 * Undo a spawn that failed after its shellper started: end the shellper session, drop the
 * terminal and any row saved for it. Nothing is left that a later start could not see, so the
 * next start makes the only Site Manager. Each step is attempted whatever the others do.
 */
async function rollbackSpawn(log: Log, shellperManager: SessionManager, sessionKey: string, terminalId: string | null): Promise<void> {
  log('WARN', `Site Manager start failed after its shellper started; ending shellper session ${sessionKey}`);
  if (terminalId) {
    try {
      getTerminalManager().killSession(terminalId);
    } catch (err) {
      log('WARN', `Could not remove the Site Manager's terminal ${terminalId}: ${(err as Error).message}`);
    }
  }
  try {
    await shellperManager.killSession(sessionKey);
  } catch (err) {
    log('WARN', `Could not end the Site Manager's shellper session ${sessionKey}: ${(err as Error).message}`);
  }
  if (terminalId) deleteTerminalSession(terminalId);
}

/**
 * The terminal's permanent end (the shellper gave up restarting, or it was killed): forget it
 * and its row. The identity record stays, so the next start resumes the conversation.
 */
function watchExit(ptySession: PtySession, terminalId: string): void {
  ptySession.on('exit', (exitCode?: number, signal?: number | string | null) => {
    if (_live?.terminalId !== terminalId) return;
    _live = null;
    deleteTerminalSession(terminalId);
    setStatus('failed', {
      reason: `its terminal ended (exit code ${exitCode ?? 'none'}, signal ${signal ?? 'none'}) and was not restarted`,
    });
  });
}
