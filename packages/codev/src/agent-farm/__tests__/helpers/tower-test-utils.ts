/**
 * Test utilities for tower integration tests.
 * Phase 4 (Spec 0090): Tower-only architecture - no dashboard-server.
 * Spec 0116: Socket isolation + cleanup helpers.
 */

import { spawn, execFileSync, ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import net from 'node:net';
import Database from 'better-sqlite3';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';
import { terminalWsProtocols } from '@cluesmith/codev-types';
import { socketTempRoot } from './socket-temp-root.js';

const TOWER_START_TIMEOUT = 15_000;

/**
 * WebSocket subprotocols carrying the shared local key, for authenticated
 * terminal/message sockets against the test Tower. Tower enforces request
 * authentication (advisory GHSA-xvjp-7748-v88v); a keyless upgrade is rejected
 * at the handshake. HTTP calls are keyed centrally in vitest-e2e-setup.ts.
 */
export function towerWsProtocols(): string[] | undefined {
  return terminalWsProtocols(ensureLocalKey());
}

// Path to compiled tower-server.js (4 levels up from helpers/ to packages/codev/)
const TOWER_SERVER_PATH = resolve(
  import.meta.dirname,
  '../../../../dist/agent-farm/servers/tower-server.js'
);

export interface TowerHandle {
  port: number;
  process: ChildProcess;
  socketDir: string;
  /**
   * The throwaway `~/.agent-farm` this Tower was pointed at (#1515). Nothing
   * the child writes — cloud config, local key, DB, logs — reaches the real one.
   */
  agentFarmDir: string;
  stop: () => Promise<void>;
}

export interface WorkspaceHandle {
  workspacePath: string;
  towerPort: number;
  encodedPath: string;
  deactivate: () => Promise<void>;
}

export interface TowerState {
  instances: Array<{
    workspacePath: string;
    workspaceName: string;
    running: boolean;
    terminals: Array<{
      type: string;
      id: string;
      label: string;
    }>;
  }>;
}

/**
 * Check if a port is listening
 */
export async function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(1000);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      resolve(false);
    });
    socket.connect(port, '127.0.0.1');
  });
}

/**
 * Wait for a port to start listening
 */
export async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const isUp = await isPortListening(port);
    if (isUp) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/**
 * Wait for a port to start listening, retrying as tightly as the event loop
 * allows.
 *
 * Issue #1261: waitForPort's 200ms cadence usually lands well after Tower's
 * boot sequence finishes, which is why the startup-window race stayed
 * invisible to the test suite. Tests that need to hit the instant of the bind
 * — before anything else has had a chance to run — use this instead.
 */
export async function waitForPortImmediate(port: number, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isPortListening(port)) return true;
  }
  return false;
}

/**
 * Find an available port starting from the given port
 */
async function findAvailablePort(startPort: number): Promise<number> {
  for (let port = startPort; port < startPort + 100; port++) {
    const inUse = await isPortListening(port);
    if (!inUse) return port;
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

/**
 * Build a throwaway agent-farm directory for a spawned test Tower (#1515).
 *
 * The child used to inherit `~/.agent-farm` wholesale: it read the developer's
 * real cloud credentials (so a tunnel-disconnect test deregistered their actual
 * Tower and deleted their actual credentials), and dropped `test-<port>.db`
 * files into the real directory.
 *
 * The shared local key is copied in rather than left to be regenerated: the
 * test process authenticates its own HTTP/WS calls with whatever key
 * `ensureLocalKey()` resolves in this process — the harness-sandboxed
 * directory since #1597, never the developer's real one (see
 * `vitest-setup.ts`, `vitest-e2e-setup.ts` and `towerWsProtocols()`) — so both
 * sides must present the same value or every request 401s. The key is the only
 * thing carried over — no cloud config, no DB, no log.
 */
export function createIsolatedAgentFarmDir(): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'codev-af-'));
  writeFileSync(resolve(dir, 'local-key'), ensureLocalKey(), { mode: 0o600 });
  registerForCleanup(dir);
  return dir;
}

/**
 * Every isolated dir created in this process, removed when it exits.
 *
 * These hold a copy of the shared local key, so they must not accumulate under
 * the system temp dir. `startTower()` removes its own in `stop()`; this is the
 * safety net for that path failing and the only cleanup for callers that spawn
 * Towers themselves. `rmSync(force)` makes the double-removal a no-op.
 */
const isolatedDirs = new Set<string>();
let exitHandlerRegistered = false;

/**
 * Remove an isolated agent-farm dir. Callers that create one directly should
 * call this in their teardown: vitest's pooled workers are not guaranteed to
 * run `process.on('exit')` handlers, so the net below is a backstop, not the
 * primary cleanup.
 */
export function removeIsolatedAgentFarmDir(dir: string): void {
  isolatedDirs.delete(dir);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

function registerForCleanup(dir: string): void {
  // A flag, not `isolatedDirs.size === 0`: the set drains as callers clean up,
  // so a size check would arm a fresh listener each time it empties and would
  // eventually trip MaxListeners on a long run.
  if (!exitHandlerRegistered) {
    exitHandlerRegistered = true;
    process.once('exit', () => {
      for (const d of isolatedDirs) {
        try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  }
  isolatedDirs.add(dir);
}

export interface StartTowerOptions {
  /**
   * Return the moment the port accepts a connection rather than on the next
   * 200ms poll tick. Issue #1261 tests need to race the bind itself.
   */
  returnAtBind?: boolean;
  /**
   * Every chunk Tower writes, from its first, on either stream. A listener attached once this
   * returns misses what Tower wrote while booting: stderr (every ERROR line) is already flowing
   * into the start's own capture by then.
   */
  onOutput?: (chunk: string) => void;
}

/**
 * Start the tower server for testing.
 * Creates an isolated socket directory for shellper sessions (Spec 0116).
 */
export async function startTower(
  port?: number,
  extraEnv?: Record<string, string>,
  opts?: StartTowerOptions,
): Promise<TowerHandle> {
  const actualPort = port ?? (await findAvailablePort(14100));

  // Spec 0116: Create isolated socket dir so tests don't pollute ~/.codev/run/
  // (under a root short enough for Unix sockets on POSIX; see socketTempRoot).
  const socketDir = mkdtempSync(join(socketTempRoot(), 'codev-sock-'));

  // #1515: isolate the agent-farm dir too, not just the DB name and sockets.
  const agentFarmDir = createIsolatedAgentFarmDir();

  const proc = spawn('node', [TOWER_SERVER_PATH, String(actualPort)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AF_TEST_DB: `test-${actualPort}.db`,
      SHELLPER_SOCKET_DIR: socketDir,
      CODEV_AGENT_FARM_DIR: agentFarmDir,
      // Spec 2041: a test Tower never starts a real-harness Machine Manager. A test that wants one
      // sets this to '' in `extraEnv` and gives a stub in CODEV_TOWER_MACHINE_MANAGER_COMMAND.
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      ...extraEnv,
    },
  });

  // Capture output for debugging
  let stderr = '';
  proc.stderr?.on('data', (d) => (stderr += d.toString()));
  const onOutput = opts?.onOutput;
  if (onOutput) {
    for (const stream of [proc.stdout, proc.stderr]) stream?.on('data', (d: Buffer) => onOutput(d.toString('utf8')));
  }

  // Wait for tower to start
  const started = opts?.returnAtBind
    ? await waitForPortImmediate(actualPort, TOWER_START_TIMEOUT)
    : await waitForPort(actualPort, TOWER_START_TIMEOUT);
  if (!started) {
    proc.kill();
    try { rmSync(socketDir, { recursive: true, force: true }); } catch { /* ignore */ }
    removeIsolatedAgentFarmDir(agentFarmDir);
    throw new Error(`Tower failed to start on port ${actualPort}. stderr: ${stderr}`);
  }

  return {
    port: actualPort,
    process: proc,
    socketDir,
    agentFarmDir,
    stop: async () => {
      proc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        proc.on('exit', () => resolve());
        setTimeout(() => {
          proc.kill('SIGKILL');
          resolve();
        }, 2000);
      });
      // Clean up isolated socket dir and agent-farm dir
      try { rmSync(socketDir, { recursive: true, force: true }); } catch { /* ignore */ }
      removeIsolatedAgentFarmDir(agentFarmDir);
    },
  };
}

/**
 * Stop a server process (standalone version for tests managing ChildProcess directly)
 */
export async function stopServer(proc: ChildProcess | null): Promise<void> {
  if (!proc) return;
  proc.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    proc.on('exit', () => resolve());
    setTimeout(() => {
      proc.kill('SIGKILL');
      resolve();
    }, 2000);
  });
}

/**
 * Kill all terminals via Tower API before stopping.
 * Shellper sessions survive Tower shutdown by design, so explicit
 * terminal deletion is needed to avoid orphaned processes.
 */
export async function cleanupAllTerminals(port: number): Promise<void> {
  try {
    const listRes = await fetch(`http://localhost:${port}/api/terminals`);
    if (listRes.ok) {
      const { terminals } = await listRes.json();
      for (const t of terminals) {
        await fetch(`http://localhost:${port}/api/terminals/${t.id}`, { method: 'DELETE' });
      }
    }
  } catch { /* Tower may already be down */ }
}

/**
 * PIDs of the processes whose command line names `socketDir`.
 *
 * A shellper's command line carries its socket path, so for a `TowerHandle.socketDir`
 * this is the list of shellpers that Tower started and that are still alive. Shellpers
 * outlive Tower by design, and `stop()` removing the socket directory does not end them:
 * a teardown that wants to know it leaked nothing asks here, after `stop()`.
 *
 * POSIX only (`ps`).
 */
export function pidsNamingSocketDir(socketDir: string): number[] {
  const listing = execFileSync('ps', ['-axo', 'pid=,command='], {
    encoding: 'utf-8',
    // A shellper's command line holds its whole environment; a machine with many of
    // them prints far more than the 1 MB default.
    maxBuffer: 256 * 1024 * 1024,
  });
  return listing
    .split('\n')
    .filter((line) => line.includes(socketDir))
    .map((line) => Number.parseInt(line.trim(), 10));
}

/**
 * Spec 2041: end every process whose command line names `socketDir`, the shellpers a test Tower
 * started there (its Machine Manager's and its workspaces'), which outlive it by design. Only for a
 * socket directory the caller made for its own run, after its Tower has stopped: SIGTERM, then
 * SIGKILL for any still there after 5 s, and only pids that named the directory when asked.
 * POSIX only (`ps`).
 */
export async function endShellpersNamingSocketDir(socketDir: string): Promise<void> {
  const pids = pidsNamingSocketDir(socketDir);
  const remaining = () => pidsNamingSocketDir(socketDir).filter((pid) => pids.includes(pid));
  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  }
  for (let i = 0; i < 50 && remaining().length > 0; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const pid of remaining()) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

/**
 * Spec 2041: the shellper pid of the Machine Manager in a test Tower's database, or null.
 *
 * `/api/terminals` never lists the Machine Manager, so `cleanupAllTerminals` cannot end it. A test
 * that enables one reads its pid here while the database still exists, stops its Tower, then
 * ends it with {@link endMachineManagerShellper}.
 */
export function machineManagerShellperPid(dbPath: string): number | null {
  if (!existsSync(dbPath)) return null;
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare("SELECT shellper_pid FROM terminal_sessions WHERE type = 'machine-manager'").get() as
      | { shellper_pid: number | null }
      | undefined;
    return row?.shellper_pid ?? null;
  } finally {
    db.close();
  }
}

/**
 * Spec 2041: end a Machine Manager shellper a stopped test Tower left behind, and only while that
 * pid is still a process naming the Tower's own socket directory (never a reused pid). Called
 * after the Tower stops: a live Tower would restart it. POSIX only, as {@link pidsNamingSocketDir}.
 */
export async function endMachineManagerShellper(pid: number | null, socketDir: string): Promise<void> {
  if (pid === null || !pidsNamingSocketDir(socketDir).includes(pid)) return;
  try { process.kill(pid, 'SIGTERM'); } catch { return; }
  for (let i = 0; i < 50; i++) {
    if (!pidsNamingSocketDir(socketDir).includes(pid)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
}

/**
 * Clean up test DB files created by a Tower instance.
 *
 * Since #1515 a spawned Tower writes its DB into the throwaway agent-farm dir
 * that `stop()` removes, so this only sweeps leftovers from before that fix.
 */
export function cleanupTestDb(port: number): void {
  const dbBase = resolve(homedir(), '.agent-farm', `test-${port}.db`);
  try { rmSync(dbBase, { force: true }); } catch { /* ignore */ }
  try { rmSync(`${dbBase}-wal`, { force: true }); } catch { /* ignore */ }
  try { rmSync(`${dbBase}-shm`, { force: true }); } catch { /* ignore */ }
}

/**
 * Create a temporary test workspace directory
 */
export function createTestWorkspace(): string {
  const workspacePath = mkdtempSync(resolve(tmpdir(), 'codev-test-'));

  // Create minimal codev structure
  mkdirSync(resolve(workspacePath, 'codev'), { recursive: true });
  mkdirSync(resolve(workspacePath, '.agent-farm'), { recursive: true });

  // Create minimal .codev/config.json
  mkdirSync(resolve(workspacePath, '.codev'), { recursive: true });
  writeFileSync(
    resolve(workspacePath, '.codev', 'config.json'),
    JSON.stringify({
      shell: { architect: 'bash', builder: 'bash', shell: 'bash' },
    })
  );

  return workspacePath;
}

/**
 * Clean up a test workspace directory
 */
export function cleanupTestWorkspace(workspacePath: string): void {
  try {
    rmSync(workspacePath, { recursive: true, force: true });
  } catch {
    // Ignore filesystem cleanup errors
  }
}

/**
 * Encode workspace path for tower proxy URL
 */
export function encodeWorkspacePath(workspacePath: string): string {
  return Buffer.from(workspacePath).toString('base64url');
}

/**
 * Activate a workspace via tower API
 * Phase 4: This replaces the old startDashboard function
 */
export async function activateWorkspace(
  towerPort: number,
  workspacePath: string
): Promise<WorkspaceHandle> {
  const encodedPath = encodeWorkspacePath(workspacePath);
  const response = await fetch(
    `http://localhost:${towerPort}/api/workspaces/${encodedPath}/activate`,
    { method: 'POST' }
  );

  if (!response.ok) {
    const error = await response.json();
    throw new Error(`Failed to activate workspace: ${error.error || response.status}`);
  }

  return {
    workspacePath,
    towerPort,
    encodedPath,
    deactivate: async () => {
      await fetch(
        `http://localhost:${towerPort}/api/workspaces/${encodedPath}/deactivate`,
        { method: 'POST' }
      );
    },
  };
}

/**
 * Deactivate a workspace via tower API
 */
export async function deactivateWorkspace(
  towerPort: number,
  workspacePath: string
): Promise<{ ok: boolean; stopped?: number[]; error?: string }> {
  const encodedPath = encodeWorkspacePath(workspacePath);
  const response = await fetch(
    `http://localhost:${towerPort}/api/workspaces/${encodedPath}/deactivate`,
    { method: 'POST' }
  );
  return response.json();
}

/**
 * Get tower state via API
 */
export async function getTowerState(towerPort: number): Promise<TowerState> {
  const response = await fetch(`http://localhost:${towerPort}/api/status`);
  if (!response.ok) {
    throw new Error(`Failed to get tower state: ${response.status}`);
  }
  return response.json();
}

/**
 * Get workspace state via tower API
 */
export async function getWorkspaceState(
  towerPort: number,
  workspacePath: string
): Promise<{
  architect: { port: number; pid: number; terminalId?: string } | null;
  builders: Array<{ id: string; terminalId?: string }>;
  utils: Array<{ id: string; terminalId?: string }>;
  workspaceName?: string;
}> {
  const encodedPath = encodeWorkspacePath(workspacePath);
  const response = await fetch(
    `http://localhost:${towerPort}/workspace/${encodedPath}/api/state`
  );
  if (!response.ok) {
    throw new Error(`Failed to get workspace state: ${response.status}`);
  }
  return response.json();
}

/**
 * Create a shell terminal for a workspace via tower API
 */
export async function createShellTerminal(
  towerPort: number,
  workspacePath: string
): Promise<{ id: string; terminalId: string }> {
  const encodedPath = encodeWorkspacePath(workspacePath);
  const response = await fetch(
    `http://localhost:${towerPort}/workspace/${encodedPath}/api/tabs/shell`,
    { method: 'POST' }
  );
  if (!response.ok) {
    const error = await response.json();
    throw new Error(`Failed to create shell: ${error.error || response.status}`);
  }
  return response.json();
}

/**
 * Delete a terminal tab via tower API
 */
export async function deleteTerminal(
  towerPort: number,
  workspacePath: string,
  tabId: string
): Promise<void> {
  const encodedPath = encodeWorkspacePath(workspacePath);
  const response = await fetch(
    `http://localhost:${towerPort}/workspace/${encodedPath}/api/tabs/${tabId}`,
    { method: 'DELETE' }
  );
  if (!response.ok && response.status !== 204) {
    const error = await response.json();
    throw new Error(`Failed to delete terminal: ${error.error || response.status}`);
  }
}

/**
 * Wait for a condition to be true
 */
export async function waitFor(
  condition: () => Promise<boolean>,
  timeoutMs: number,
  pollMs = 200
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await condition()) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return false;
}
