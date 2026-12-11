/**
 * Tower command - launches the tower dashboard showing all instances
 */

import { resolve } from 'node:path';
import { existsSync, mkdirSync, appendFileSync, statSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { logger, fatal } from '../utils/logger.js';
import { spawn, type SpawnOptions } from 'node:child_process';
import { getConfig } from '../utils/config.js';
import { AGENT_FARM_DIR, TowerClient } from '../lib/tower-client.js';
import { towerPort } from '../lib/tower-port.js';
import { checkTower } from '../lib/tower-check.js';
import { listProcessCensus } from '../servers/process-census.js';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import Database from 'better-sqlite3';
import { openDatabase } from '../../lib/sqlite.js';
import { getGlobalDbPath } from '../db/index.js';
import { activeStateDbPath, planMigration } from '../db/consolidate.js';
import { sanitizeAgentEnv, findClaudeSessionMarkers } from '../../lib/agent-env.js';
import { getProcessesOnPort } from '../utils/port.js';
import { isWindows, windowsSystem32Path } from '../../lib/platform.js';
import { spawnableOnHost } from '../../lib/host-executable.js';
import { followFile } from '../../lib/file-follow.js';
import { defaultWindowsStopDeps, forceKillTowerWindows, pidList, stopTowerWindows } from './windows/tower-lifecycle.js';
import { cimRefusalMessage, daemonEnvironment, launchViaCim } from './windows/tower-lifecycle.js';
import { isInsideCodevSession } from '../../terminal/shellper-endpoint.js';
import { shellpersOfTower, towerSocketDir } from '../../terminal/shellper-cmdline.js';
import { findRetiredRoleOverride, retiredRoleMessage } from '../../lib/retired-names.js';

// Log file location
const LOG_FILE = resolve(AGENT_FARM_DIR, 'tower.log');

// Startup verification settings
const STARTUP_TIMEOUT_MS = 30000;
const STARTUP_CHECK_INTERVAL_MS = 200;

// Stop settings (#1198): how long towerStop waits for the SIGTERMed process
// to exit before escalating to SIGKILL, and how often it polls.
const STOP_EXIT_TIMEOUT_MS = 8000;
const STOP_CHECK_INTERVAL_MS = 200;

export interface TowerStartOptions {
  port?: number;
  wait?: boolean; // Defaults to true. Set false for fire-and-forget startup.
  dryRunMigration?: boolean; // Issue #1118: preview the state.db→global.db one-off and exit.
}

export interface TowerStopOptions {
  port?: number;
  forceKillAllChildProcesses?: boolean;
}

export function shouldWaitForTowerStart(options: TowerStartOptions = {}): boolean {
  return options.wait ?? true;
}

/**
 * Issue #1118: preview the one-time state.db→global.db migration for this start's
 * active state.db, without spawning the server or applying anything. Opens
 * global.db read-only (or an empty in-memory db if it doesn't exist yet) so the
 * preview is side-effect-free.
 */
async function previewStateDbMigration(): Promise<void> {
  const source = activeStateDbPath();
  const globalPath = getGlobalDbPath();

  logger.header('state.db → global.db migration (dry-run)');
  logger.kv('Active state.db', source);
  logger.kv('Target global.db', globalPath);
  logger.blank();

  if (!existsSync(source)) {
    logger.info('No active state.db at this path — nothing would be migrated on this start.');
    return;
  }

  let globalDb: Database.Database;
  if (existsSync(globalPath)) {
    globalDb = openDatabase(globalPath, { readonly: true });
  } else {
    globalDb = openDatabase(':memory:');
  }
  try {
    const plan = planMigration(globalDb, source);
    if (plan.total === 0) {
      logger.info('Active state.db has no rows to migrate.');
      return;
    }
    for (const s of plan.stats) {
      logger.kv(`  ${s.table}`, `${s.inserted} new, ${s.updated} newer (replace), ${s.skipped} older (skip)`);
    }
    logger.blank();
    logger.info('Dry-run only. Run `afx tower start` to apply the one-off on next boot.');
  } finally {
    globalDb.close();
  }
}

/**
 * Write to the tower log file
 */
function logToFile(message: string): void {
  try {
    mkdirSync(AGENT_FARM_DIR, { recursive: true });
    const timestamp = new Date().toISOString();
    appendFileSync(LOG_FILE, `[${timestamp}] ${message}\n`);
  } catch {
    // Ignore logging errors
  }
}

/**
 * Why `afx tower start` refuses a port whose holder accepted the connection but did not
 * answer (#1901): name the process, so the reader can see whether it is a Tower, and leave
 * replacing it to them.
 */
async function unresponsivePortMessage(
  port: number,
  tower: { error: string; route: string; elapsedMs: number },
): Promise<string> {
  const pids = getProcessesOnPort(port);
  let describe = (pid: number): string => `PID ${pid}`;
  if (pids.length > 0) {
    try {
      const census = await listProcessCensus();
      describe = (pid) => `PID ${pid}: ${census.find((p) => p.pid === pid)?.cmdline || '(command line not readable)'}`;
    } catch (err) {
      describe = (pid) => `PID ${pid} (process table unreadable: ${err instanceof Error ? err.message : String(err)})`;
    }
  }
  return [
    `A process is listening on port ${port} but did not answer ${tower.route} within ` +
      `${Math.round(tower.elapsedMs / 1000)} s (${tower.error}):`,
    ...(pids.length > 0 ? pids.map((pid) => `  ${describe(pid)}`) : ['  (no listening PID found)']),
    'If the machine is busy, wait and run afx tower start again.',
    'To replace it deliberately: afx tower stop, then afx tower start.',
  ].join('\n');
}

/**
 * Check if the tower server is actually responding
 */
async function isServerResponding(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    // /api/status is a keyed route (advisory GHSA-xvjp-7748-v88v). This readiness
    // probe is a trusted local caller, so it sends the shared local key like any
    // other client — otherwise it 401s forever and startup never detects "ready".
    const headers: Record<string, string> = {};
    try {
      headers[TOWER_KEY_HEADER] = ensureLocalKey();
    } catch {
      // Key unavailable — fall through unauthenticated (probe will just fail).
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/status',
        method: 'GET',
        timeout: 2000,
        headers,
      },
      (res) => {
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

/**
 * The three distinguishable outcomes of waiting for a freshly spawned Tower (Issue #1691).
 * - `started`: the port answered readiness within the budget.
 * - `exited`: the spawned daemon died before the port answered — a fast-exit refusal (the
 *   #1629 owner-lock guard) or any early boot failure. The launcher stops waiting the instant
 *   it observes the exit instead of burning the full timeout on a process already gone.
 * - `timeout`: the budget elapsed with the daemon still alive but not answering (a real hang).
 */
export type TowerStartupOutcome = 'started' | 'exited' | 'timeout';

/**
 * Wait for a freshly spawned Tower to become ready, returning which of the three outcomes
 * occurred. `isReady` is the readiness probe (port answering); `isDaemonAlive` reports whether
 * the spawned daemon process is still running. Both are injectable so the outcome logic can be
 * exercised deterministically without spawning a real server.
 *
 * The tower-server IS the daemon, so once it exits the port can never come up — hence a dead
 * daemon short-circuits to `exited`. A final readiness re-probe closes the benign race where the
 * daemon answered readiness in the same tick it was observed to exit.
 */
export async function waitForServerOutcome(
  isReady: () => Promise<boolean>,
  isDaemonAlive: () => boolean,
  opts: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<TowerStartupOutcome> {
  const timeoutMs = opts.timeoutMs ?? STARTUP_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? STARTUP_CHECK_INTERVAL_MS;
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    if (await isReady()) {
      return 'started';
    }
    if (!isDaemonAlive()) {
      // The daemon is gone before the port answered. Re-probe once to close the benign race
      // where it answered readiness in the same tick it was observed to exit.
      if (await isReady()) {
        return 'started';
      }
      return 'exited';
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  // Budget exhausted. The daemon may have exited during the final sleep — check once more so a
  // fast-exit landing on the deadline is reported as `exited`, not a misleading `timeout`.
  if (!isDaemonAlive()) {
    if (await isReady()) {
      return 'started';
    }
    return 'exited';
  }
  return 'timeout';
}

/** Current byte length of the tower log (0 if absent) — the boundary for {@link readLogSince}. */
function currentLogOffset(): number {
  try {
    return statSync(LOG_FILE).size;
  } catch {
    return 0;
  }
}

/**
 * Read everything appended to the tower log since `offset` bytes. Surfaces a fast-exiting
 * daemon's own output (e.g. the owner-lock guard's teaching error) verbatim, without dragging in
 * stale lines from previous runs. Returns '' if the file is gone or nothing new was written.
 */
function readLogSince(offset: number): string {
  try {
    const buf = readFileSync(LOG_FILE);
    return buf.subarray(Math.min(offset, buf.length)).toString('utf8').trim();
  } catch {
    return '';
  }
}

export { getProcessesOnPort } from '../utils/port.js';

/**
 * Start the tower dashboard
 */
export async function towerStart(options: TowerStartOptions = {}): Promise<void> {
  const port = towerPort(options.port);
  const wait = shouldWaitForTowerStart(options);

  // Issue #1118: `--dry-run-migration` previews the state.db→global.db one-off
  // against this start's active state.db and exits without spawning the server.
  // Opens global.db read-only so the preview never applies the migration.
  if (options.dryRunMigration) {
    await previewStateDbMigration();
    return;
  }

  // Only a refused connection means "start one" (#1901). A process that accepted the connection
  // but did not answer is, under load, usually a live Tower: stopping it is a human's decision
  // (afx tower stop), never a side effect of start.
  const tower = await checkTower(new TowerClient({ port, host: '127.0.0.1' }));
  if (tower.state === 'running') {
    logger.info(`Tower already running at http://localhost:${port}`);
    return;
  }
  if (tower.state === 'unresponsive') {
    logToFile(`Port ${port} held but ${tower.route} unanswered (${tower.error}); refusing to start`);
    fatal(await unresponsivePortMessage(port, tower));
  }

  // Issue #2126: an override of the Machine Manager's role under its old name is not read. Said here,
  // where a person sees it (Tower's log says it too); an old setting stops Tower itself, which says why.
  const retiredRole = findRetiredRoleOverride();
  if (retiredRole !== null) logger.warn(retiredRoleMessage(retiredRole));

  const config = getConfig();

  // Find tower server script
  const tsScript = resolve(config.serversDir, 'tower-server.ts');
  const jsScript = resolve(config.serversDir, 'tower-server.js');

  let command: string;
  let args: string[];

  if (existsSync(tsScript)) {
    // Dev mode: run with tsx
    command = 'npx';
    args = ['tsx', tsScript, String(port), '--log-file', LOG_FILE];
  } else if (existsSync(jsScript)) {
    // Prod mode: run compiled JS
    command = 'node';
    args = [jsScript, String(port), '--log-file', LOG_FILE];
  } else {
    fatal('Tower server not found');
  }

  logger.header('Starting Tower');
  logger.kv('Port', port);
  logger.kv('Log file', LOG_FILE);

  logToFile(`Starting tower server on port ${port}`);
  logToFile(`Command: ${command} ${args.join(' ')}`);

  // Issue #1219: scrub Claude Code session markers before daemonizing. Starting
  // Tower from inside a Claude Code session is routine, and the markers it plants
  // would otherwise bake into the daemon and cascade into every agent it spawns,
  // silently disabling transcript saving (and therefore resume) for all of them.
  const inheritedMarkers = findClaudeSessionMarkers(process.env);
  if (inheritedMarkers.length > 0) {
    logger.info(`Scrubbed inherited Claude Code session markers: ${inheritedMarkers.join(', ')}`);
    logToFile(`Scrubbed inherited Claude Code session markers: ${inheritedMarkers.join(', ')}`);
  }

  // Issue #1691: track the daemon's liveness and mark where its own log output begins, so the
  // readiness wait can distinguish a fast-exit (owner-lock refusal, early boot failure) from a
  // genuine hang — and, on a fast-exit, surface the daemon's teaching error verbatim instead of
  // a generic timeout. The offset is captured before the daemon starts (after the launcher's own
  // pre-spawn writes) so readLogSince() returns only what THIS daemon run appended.
  let daemonExited = false;
  let logOffsetAtSpawn = currentLogOffset();
  let isDaemonAlive = () => !daemonExited;

  if (isWindows() && isInsideCodevSession(process.env)) {
    // Spec 1658 Phase 4: launched from inside a codev session, a spawned daemon would sit in
    // that session's Job Object and stop with it; create it outside through CIM instead.
    let cimCommand = process.execPath;
    let cimArgs = args;
    if (command === 'npx') {
      cimCommand = windowsSystem32Path('cmd.exe');
      cimArgs = ['/d', '/c', 'npx', ...args];
    }
    logger.info('Inside a codev session: starting Tower outside the session job (CIM)');
    logToFile('Launcher is inside a codev session; creating the daemon through CIM Win32_Process.Create');
    logOffsetAtSpawn = currentLogOffset();
    const launched = await launchViaCim({
      command: cimCommand,
      args: cimArgs,
      cwd: process.cwd(),
      env: daemonEnvironment(sanitizeAgentEnv(process.env)),
    });
    if ('error' in launched) {
      logToFile(`CIM launch failed: ${launched.error}`);
      fatal(cimRefusalMessage(launched.error));
    }
    const daemonPid = launched.pid;
    logToFile(`Created tower server through CIM with PID ${daemonPid}`);
    isDaemonAlive = () => {
      try {
        process.kill(daemonPid, 0);
        return true;
      } catch (err) {
        // EPERM: alive, just not ours to signal (same rule as the Windows stop).
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    };
  } else {
    // Start tower server fully detached - stdio: 'ignore' ensures parent can exit
    const spawnOptions: SpawnOptions = {
      cwd: process.cwd(),
      env: sanitizeAgentEnv(process.env),
      detached: true,
      // Spec 1658: no console window for the daemon (ignored on POSIX).
      windowsHide: true,
      stdio: 'ignore', // Must be 'ignore' for true daemonization
    };
    let daemonCommand = command;
    let daemonArgs = args;
    if (isWindows()) {
      // Spec 1658: dev mode's `npx` is a .cmd shim, which spawn cannot run without a shell.
      const spawnable = spawnableOnHost(command, args);
      daemonCommand = spawnable.command;
      daemonArgs = spawnable.args;
      spawnOptions.windowsVerbatimArguments = spawnable.windowsVerbatimArguments;
    }
    const serverProcess = spawn(daemonCommand, daemonArgs, spawnOptions);

    if (!serverProcess.pid) {
      logToFile('Failed to spawn tower server process');
      fatal('Failed to start tower server');
    }

    // Detach from parent process
    serverProcess.unref();

    logToFile(`Spawned tower server with PID ${serverProcess.pid}`);

    serverProcess.on('exit', () => {
      daemonExited = true;
    });
    logOffsetAtSpawn = currentLogOffset();
  }

  const dashboardUrl = `http://localhost:${port}`;

  if (wait) {
    // Wait for server to actually start responding
    logger.info('Waiting for server to start...');
    const outcome = await waitForServerOutcome(
      () => isServerResponding(port),
      () => isDaemonAlive()
    );

    if (outcome === 'exited') {
      // The daemon died before the port came up: a refusal (the #1629 owner-lock guard) or an
      // early boot failure. Surface its own log output verbatim so the user sees the teaching
      // error, not a generic timeout indistinguishable from a real hang (Issue #1691).
      const reason = readLogSince(logOffsetAtSpawn);
      logToFile('Tower server exited during startup before responding');
      logger.error('Tower server exited during startup before it became ready:');
      if (reason) {
        console.error(`\n${reason}\n`);
      } else {
        logger.error(`No output was captured. Check logs at: ${LOG_FILE}`);
      }
      process.exit(1);
    }

    if (outcome === 'timeout') {
      logToFile(`Tower server failed to respond within ${STARTUP_TIMEOUT_MS}ms`);
      logger.error(`Tower server did not respond within ${STARTUP_TIMEOUT_MS / 1000}s and is still running (status unknown).`);
      logger.error(`Check logs at: ${LOG_FILE}`);
      process.exit(1);
    }

    logToFile(`Tower server started successfully at ${dashboardUrl}`);
    logger.blank();
    logger.success('Tower started!');
    logger.kv('Dashboard', dashboardUrl);
  } else {
    // Daemonize: return immediately without waiting
    logger.blank();
    logger.success('Tower starting in background...');
    logger.kv('Dashboard', dashboardUrl);
    logger.kv('Logs', `afx tower log`);
  }
}

/**
 * Stop the tower dashboard
 */
export async function towerStop(options: TowerStopOptions = {}): Promise<void> {
  const port = towerPort(options.port);
  const forceKill = options.forceKillAllChildProcesses || false;

  logger.header(forceKill ? 'Force-Killing Tower and All Child Processes' : 'Stopping Tower');

  if (isWindows()) {
    await towerStopWindows(port, forceKill);
    return;
  }

  const pids = getProcessesOnPort(port);

  if (pids.length === 0) {
    logger.info('Tower is not running');
    return;
  }

  if (forceKill) {
    // Shellper processes are spawned DETACHED from Tower — they intentionally
    // survive Tower restarts. So pgrep -P won't find them. We need to:
    // 1. Find this Tower's shellpers: those whose socket is in its socket
    //    directory (#2117: a machine-wide `pgrep -f shellper-main` reached
    //    another Tower's sessions)
    // 2. Find all their children (claude, bash, etc.)
    // 3. Kill the Tower daemon itself
    const { execSync } = await import('node:child_process');
    const allPids = new Set<number>();

    // Recursive function to collect entire subtree via pgrep -P
    function collectDescendants(pid: number): void {
      if (allPids.has(pid)) return;
      allPids.add(pid);
      try {
        // windows-console: posix-only (Windows stops through towerStopWindows, above)
        const output = execSync(`pgrep -P ${pid}`, { encoding: 'utf-8' }).trim();
        for (const line of output.split('\n')) {
          const childPid = parseInt(line, 10);
          if (!isNaN(childPid)) collectDescendants(childPid);
        }
      } catch { /* no children */ }
    }

    // Collect Tower daemon PIDs
    for (const pid of pids) {
      collectDescendants(pid);
    }

    // Collect this Tower's shellpers and their descendants (claude, bash, etc.);
    // another Tower's are left alone and named.
    const socketDir = towerSocketDir();
    const { ours, others, unread } = shellpersOfTower(await listProcessCensus(), socketDir);
    for (const pid of ours) collectDescendants(pid);
    if (others.length > 0) {
      logger.info(`Left ${others.length} shellper(s) of another Tower running (socket not in ${socketDir}): ${others.join(', ')}`);
    }
    if (unread.length > 0) {
      logger.warn(`Left ${unread.length} process(es) with a shellper's command line running: what they run could not be read: ${unread.join(', ')}`);
    }

    // Kill leaves first (reverse order: deepest descendants → root)
    const orderedPids = [...allPids].reverse();
    let killed = 0;
    for (const pid of orderedPids) {
      try {
        process.kill(pid, 'SIGKILL');
        killed++;
      } catch { /* already dead */ }
    }

    logger.success(`Force-killed ${killed} process(es) (tower + ${orderedPids.length - pids.length} shellper/children)`);
    return;
  }

  let stopped = 0;
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
      stopped++;
    } catch {
      // Process may have already exited
    }
  }

  // #1198: wait for the processes to actually exit before returning.
  // Returning right after SIGTERM let `afx tower stop && afx tower start`
  // overlap the old Tower's shellper teardown with the new Tower's adoption
  // pass — an unnecessary race window during every restart.
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + STOP_EXIT_TIMEOUT_MS;
  let survivors = pids.filter(isAlive);
  while (survivors.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, STOP_CHECK_INTERVAL_MS));
    survivors = survivors.filter(isAlive);
  }

  if (survivors.length > 0) {
    for (const pid of survivors) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Exited between the check and the kill
      }
    }
    logger.warn(`Tower did not exit within ${STOP_EXIT_TIMEOUT_MS / 1000}s; sent SIGKILL to PID${survivors.length > 1 ? 's' : ''} ${survivors.join(', ')}`);
  }

  if (stopped > 0) {
    logger.success(`Tower stopped (${stopped} process${stopped > 1 ? 'es' : ''}: PIDs ${pids.join(', ')})`);
  }
}

/** Windows: graceful stop over HTTP, single-pid fallback; see windows/tower-lifecycle.ts. */
async function towerStopWindows(port: number, forceKill: boolean): Promise<void> {
  const deps = defaultWindowsStopDeps({
    info: (m) => logger.info(m),
    warn: (m) => logger.warn(m),
    success: (m) => logger.success(m),
  });
  if (forceKill) {
    const killed = await forceKillTowerWindows(port, deps, towerSocketDir());
    if (killed === 0) {
      logger.info('Tower is not running');
      return;
    }
    logger.success(`Force-killed ${killed} process tree(s) (tower and shellper sessions)`);
    return;
  }
  const { stopped } = await stopTowerWindows(port, deps);
  if (stopped.length === 0) {
    logger.info('Tower is not running');
    return;
  }
  logger.success(`Tower stopped (${pidList(stopped)}); sessions keep running`);
}

export interface TowerLogOptions {
  follow?: boolean; // Tail the log file
  lines?: number; // Number of lines to show
}

/**
 * View or tail the tower log file
 */
export async function towerLog(options: TowerLogOptions = {}): Promise<void> {
  const { existsSync, readFileSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');

  if (!existsSync(LOG_FILE)) {
    logger.info('No tower logs found. Start the tower with: afx tower start');
    return;
  }

  if (options.follow) {
    // Tail -f the log file
    logger.info(`Following ${LOG_FILE} (Ctrl+C to stop)`);
    if (isWindows()) {
      // Spec 1658: no `tail` on native Windows; follow in Node.
      followFile(LOG_FILE, (text) => process.stdout.write(text));
      await new Promise(() => {});
      return;
    }
    // windows-console: posix-only (Windows follows the log in Node, above)
    const tail = spawn('tail', ['-f', LOG_FILE], { stdio: 'inherit' });
    tail.on('error', (err) => {
      logger.error(`Failed to tail log: ${err.message}`);
    });
    // Keep process running
    await new Promise(() => {});
  } else {
    // Show last N lines (default 50)
    const lines = options.lines || 50;
    const content = readFileSync(LOG_FILE, 'utf-8');
    const allLines = content.trim().split('\n');
    const lastLines = allLines.slice(-lines);
    console.log(lastLines.join('\n'));
  }
}

// Legacy export for backward compatibility
export const tower = towerStart;
