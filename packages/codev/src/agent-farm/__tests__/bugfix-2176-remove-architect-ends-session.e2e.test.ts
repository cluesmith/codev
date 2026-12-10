/**
 * Bugfix #2176: removing an architect ends its session for good, after a Tower restart too.
 *
 * Tower holds a session it re-adopted after a restart under the terminal id, while the
 * terminal carries the shellper session id, and the kill looked the session up by that.
 * The lookup missed: only the child was signalled, the still-armed auto-restart relaunched
 * it two seconds later, and the shellper lived on with no registration. `afx workspace
 * stop` went the same way for `main`.
 *
 * A builder's terminal, which `afx cleanup` stops through `DELETE /api/terminals/:id`, missed
 * the same way (issue #2100, second form): the agent ended, the shellper stayed childless and
 * unregistered, and cleanup's re-check kept the worktree naming it.
 *
 * A real Tower with its own state and socket directories and its own port, restarted once
 * between adding the architect and removing it; a stand-in architect that records each
 * launch. POSIX only (`ps`).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import {
  createIsolatedAgentFarmDir,
  encodeWorkspacePath,
  endShellpersNamingSocketDir,
  pidsNamingSocketDir,
  removeIsolatedAgentFarmDir,
  stopServer,
  waitForPort,
} from './helpers/tower-test-utils.js';
import { socketTempRoot } from './helpers/socket-temp-root.js';

const PORT = 14961;
const BASE = `http://localhost:${PORT}`;
const TOWER_SERVER_PATH = resolve(import.meta.dirname, '../../../dist/agent-farm/servers/tower-server.js');
/** Longer than the 2 s delay before an architect's auto-restart relaunches it. */
const PAST_RESTART_DELAY_MS = 3000;
// Reconciliation does not re-adopt the sessions of a workspace under a temp directory,
// and Tower refuses to activate one inside a builder worktree.
const WORKSPACE_BASE = resolve(homedir(), '.cache', 'codev-e2e-workspaces');

interface ShellperRow { shellper_pid: number; shellper_socket: string }

describe.skipIf(process.platform === 'win32')('Bugfix #2176: removing an architect ends its session', () => {
  let runDir: string;
  let launchLog: string;
  let socketDir: string;
  let agentFarmDir: string;
  let workspacePath: string;
  let encoded: string;
  let tower: ChildProcess | null = null;
  let builderTerminalId: string;

  function startTower(): ChildProcess {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      AF_TEST_DB: `test-${PORT}.db`,
      SHELLPER_SOCKET_DIR: socketDir,
      CODEV_AGENT_FARM_DIR: agentFarmDir,
      CODEV_TOWER_MACHINE_MANAGER: 'off',
    };
    // Would override the workspace's stand-in architect command.
    delete env.TOWER_ARCHITECT_CMD;
    return spawn('node', [TOWER_SERVER_PATH, String(PORT)], { stdio: 'ignore', env });
  }

  const launches = (name: string): number =>
    existsSync(launchLog) ? readFileSync(launchLog, 'utf-8').split('\n').filter((line) => line === name).length : 0;

  const pidAlive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };

  async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await condition()) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return condition();
  }

  /** A terminal's shellper, as Tower recorded it. */
  function recordedShellper(type: 'architect' | 'builder', roleId: string): ShellperRow {
    const db = new Database(join(agentFarmDir, `test-${PORT}.db`), { readonly: true, fileMustExist: true });
    try {
      const row = db
        .prepare('SELECT shellper_pid, shellper_socket FROM terminal_sessions WHERE type = ? AND role_id = ?')
        .get(type, roleId) as ShellperRow | undefined;
      if (!row) throw new Error(`no terminal row for ${type} '${roleId}'`);
      return row;
    } finally {
      db.close();
    }
  }
  const architectShellper = (name: string): ShellperRow => recordedShellper('architect', name);

  /** The workspace's builder entries, by builder id (the terminal's role id). */
  async function builderIds(): Promise<string[]> {
    const res = await fetch(`${BASE}/api/workspaces/${encoded}/status`);
    if (!res.ok) return [];
    const body = (await res.json()) as { terminals?: Array<{ type: string; id: string }> };
    return (body.terminals ?? []).filter((t) => t.type === 'builder').map((t) => t.id);
  }

  async function architectLabels(): Promise<string[]> {
    const res = await fetch(`${BASE}/api/workspaces/${encoded}/status`);
    if (!res.ok) return [];
    const body = (await res.json()) as { terminals?: Array<{ type: string; label: string }> };
    return (body.terminals ?? []).filter((t) => t.type === 'architect').map((t) => t.label);
  }

  beforeAll(async () => {
    runDir = mkdtempSync(join(tmpdir(), 'codev-2176-'));
    launchLog = join(runDir, 'launches.log');
    socketDir = mkdtempSync(join(socketTempRoot(), 'codev-sock-'));
    agentFarmDir = createIsolatedAgentFarmDir();
    mkdirSync(WORKSPACE_BASE, { recursive: true });
    workspacePath = mkdtempSync(join(WORKSPACE_BASE, 'bugfix-2176-'));
    encoded = encodeWorkspacePath(workspacePath);

    const standIn = join(runDir, 'architect.sh');
    writeFileSync(standIn, `#!/bin/sh\necho "$CODEV_ARCHITECT_NAME" >> '${launchLog}'\nexec sleep 600\n`);
    chmodSync(standIn, 0o755);
    for (const dir of ['codev', '.codev', '.agent-farm']) mkdirSync(join(workspacePath, dir), { recursive: true });
    writeFileSync(
      join(workspacePath, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect: standIn, builder: 'bash', shell: 'bash' } }),
    );

    tower = startTower();
    expect(await waitForPort(PORT, 15_000)).toBe(true);
    const activate = await fetch(`${BASE}/api/workspaces/${encoded}/activate`, { method: 'POST' });
    expect(activate.ok).toBe(true);
    const add = await fetch(`${BASE}/api/workspaces/${encoded}/architects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'quill' }),
    });
    expect(add.ok).toBe(true);
    expect(await waitFor(() => launches('main') === 1 && launches('quill') === 1, 10_000)).toBe(true);
    // A builder's terminal, created the way `afx spawn` creates one.
    const created = await fetch(`${BASE}/api/terminals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: '/bin/sh', args: ['-c', 'exec sleep 600'], cwd: workspacePath, cols: 80, rows: 24,
        persistent: true, workspacePath, type: 'builder', roleId: 'bugfix-9001', label: 'stand-in builder',
      }),
    });
    expect(created.ok).toBe(true);
    const terminal = (await created.json()) as { id: string; persistent: boolean };
    expect(terminal.persistent).toBe(true);
    builderTerminalId = terminal.id;

    // The restart: Tower re-adopts both sessions from their rows.
    await stopServer(tower);
    tower = startTower();
    expect(await waitForPort(PORT, 15_000)).toBe(true);
    expect(await waitFor(async () => (await architectLabels()).includes('quill'), 15_000)).toBe(true);
    expect(await waitFor(async () => (await builderIds()).includes('bugfix-9001'), 15_000)).toBe(true);
  }, 90_000);

  afterAll(async () => {
    await stopServer(tower);
    // Shellpers outlive Tower by design; end the ones this run started, whatever the outcome.
    if (socketDir) await endShellpersNamingSocketDir(socketDir);
    for (const dir of [socketDir, runDir, workspacePath]) {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
    if (agentFarmDir) removeIsolatedAgentFarmDir(agentFarmDir);
    // Only once empty: another run may be using it.
    try { rmdirSync(WORKSPACE_BASE); } catch { /* not empty, or already gone */ }
  });

  it('remove-architect ends the re-adopted session, and nothing is relaunched', async () => {
    const shellper = architectShellper('quill');
    expect(pidAlive(shellper.shellper_pid)).toBe(true);

    const res = await fetch(`${BASE}/api/workspaces/${encoded}/architects/quill`, { method: 'DELETE' });
    expect(res.status).toBe(200);

    expect(await waitFor(() => !pidAlive(shellper.shellper_pid), 10_000)).toBe(true);
    await new Promise((r) => setTimeout(r, PAST_RESTART_DELAY_MS));
    expect(pidsNamingSocketDir(shellper.shellper_socket)).toEqual([]);
    expect(launches('quill')).toBe(1);
  }, 30_000);

  it("stopping a builder's re-adopted terminal, as afx cleanup does, ends its shellper", async () => {
    const shellper = recordedShellper('builder', 'bugfix-9001');
    expect(pidAlive(shellper.shellper_pid)).toBe(true);

    const res = await fetch(`${BASE}/api/terminals/${builderTerminalId}`, { method: 'DELETE' });
    expect(res.ok).toBe(true);

    expect(await waitFor(() => !pidAlive(shellper.shellper_pid), 10_000)).toBe(true);
    expect(pidsNamingSocketDir(shellper.shellper_socket)).toEqual([]);
  }, 30_000);

  it('workspace stop ends the re-adopted main session, and nothing is relaunched', async () => {
    const shellper = architectShellper('main');
    expect(pidAlive(shellper.shellper_pid)).toBe(true);

    const res = await fetch(`${BASE}/api/workspaces/${encoded}/deactivate`, { method: 'POST' });
    expect(res.ok).toBe(true);

    expect(await waitFor(() => !pidAlive(shellper.shellper_pid), 10_000)).toBe(true);
    await new Promise((r) => setTimeout(r, PAST_RESTART_DELAY_MS));
    expect(pidsNamingSocketDir(shellper.shellper_socket)).toEqual([]);
    expect(launches('main')).toBe(1);
  }, 30_000);
});
