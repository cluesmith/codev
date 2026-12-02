/**
 * Spec 2041 (plan phase 3): the Site Manager's session, against real test Towers running the
 * stub harness (`helpers/site-manager-stub.mjs`, given as CODEV_TOWER_SITE_MANAGER_COMMAND).
 *
 * - Test 1: a fresh Tower starts one Site Manager in machine scope, in its home, with its role.
 * - Test 2: a Tower restart reconnects the same shellper and process, starts no second one, and
 *   the husk preview shows nothing; in the test Tower and in the two-Tower harness.
 * - Test 3: when the harness exits Tower restarts it, resuming the stored conversation; a crash
 *   loop falls back to a fresh conversation; a clean exit reruns it fresh.
 * - Test 4 (configured-off half): a persisted live Site Manager is stopped, its row removed and
 *   its identity record kept, and none is started.
 * - Test 5: a missing or retired harness leaves Tower serving, with the reason logged.
 * - Test 6 (Tower half) and the acceptance checks, live and again after a restart: nothing about
 *   it is workspace-shaped (`/api/terminals`, `/api/workspaces`, `/api/status`, the address book
 *   `afx workspace list` prints, the deactivate route's known-workspace lookup, `known_workspaces`,
 *   the tunnel's terminal metadata).
 *
 * Every Tower here is a throwaway test Tower on its own port, agent-farm directory, socket
 * directory and HOME; none is the live one.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { AddressBookResponse } from '@cluesmith/codev-types';
import {
  createIsolatedAgentFarmDir,
  encodeWorkspacePath,
  endSiteManagerShellper,
  removeIsolatedAgentFarmDir,
  siteManagerShellperPid,
  startTower,
  type TowerHandle,
} from './helpers/tower-test-utils.js';
import { socketTempRoot } from './helpers/socket-temp-root.js';
import { freeLoopbackPorts, startTwoTowers } from './helpers/two-towers.js';
import { formatAddressBook } from '../commands/workspace-list.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUB = path.join(HERE, 'helpers', 'site-manager-stub.mjs');
const STUB_COMMAND = `${process.execPath} ${STUB}`;
/** The role a built package ships (`pnpm build` copies codev-skeleton/ to skeleton/). */
const ROLE_SOURCE = path.resolve(HERE, '../../../skeleton/roles/site-manager.md');

if (/\s/.test(process.execPath) || /\s/.test(STUB)) {
  throw new Error(`the stub command is split on whitespace, so neither part may contain any: ${STUB_COMMAND}`);
}

// ---------------------------------------------------------------------------
// One isolated test Tower, kept across restarts
// ---------------------------------------------------------------------------

interface StubRun {
  pid: number;
  args: string[];
  cwd: string;
  siteManager: string | null;
  architect: string | null;
  towerPort: string | null;
}

interface SiteManagerRow {
  id: string;
  workspace_path: string | null;
  type: string;
  role_id: string | null;
  cwd: string | null;
  shellper_pid: number | null;
  label: string | null;
}

class TestTower {
  handle: TowerHandle | null = null;
  readonly output: string[] = [];

  constructor(
    readonly port: number,
    readonly agentFarmDir: string,
    readonly socketDir: string,
    /** HOME of the Tower and its Site Manager: its machine config and claude's transcripts. */
    readonly home: string,
    readonly env: Record<string, string>,
  ) {}

  static async create(extraEnv: Record<string, string> = {}): Promise<TestTower> {
    // Real paths, so the home Tower computes and the stub's cwd are the same string.
    const agentFarmDir = fs.realpathSync(createIsolatedAgentFarmDir());
    const socketDir = fs.mkdtempSync(path.join(socketTempRoot(), 'codev-sock-sm-'));
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-sm-home-')));
    const [port] = await freeLoopbackPorts(1);
    return new TestTower(port, agentFarmDir, socketDir, home, {
      CODEV_AGENT_FARM_DIR: agentFarmDir,
      SHELLPER_SOCKET_DIR: socketDir,
      HOME: home,
      // `startTower` sets the switch off; this Tower runs the stub.
      CODEV_TOWER_SITE_MANAGER: '',
      CODEV_TOWER_SITE_MANAGER_COMMAND: STUB_COMMAND,
      // A husk grace of 0: the startup husk sweep would reap a shellper still being spawned
      // (unregistered, childless), so the Site Manager starting at all proves it starts only
      // after that sweep. The preview then lists any unregistered, childless shellper at once.
      SHELLPER_HUSK_GRACE_MS: '0',
      ...extraEnv,
    });
  }

  get siteManagerHome(): string {
    return path.join(this.agentFarmDir, 'site-manager');
  }

  get dbPath(): string {
    return path.join(this.agentFarmDir, `test-${this.port}.db`);
  }

  get base(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Start, and wait until boot (reconcile included) is complete. */
  async start(): Promise<void> {
    const handle = await startTower(this.port, this.env);
    this.handle = handle;
    for (const stream of [handle.process.stdout, handle.process.stderr]) {
      stream?.on('data', (chunk: Buffer) => this.output.push(chunk.toString('utf8')));
    }
    await waitUntil(async () => {
      try {
        return (await fetch(`${this.base}/api/status`)).status === 200;
      } catch {
        return false;
      }
    }, 30_000, `Tower on ${this.port} to finish booting`);
  }

  async stop(): Promise<void> {
    const handle = this.handle;
    this.handle = null;
    await handle?.stop();
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  /** Stop Tower, end its Site Manager's shellper (no terminal cleanup reaches it), remove every directory. */
  async destroy(): Promise<void> {
    const pid = siteManagerShellperPid(this.dbPath);
    await this.stop();
    await endSiteManagerShellper(pid, this.socketDir);
    removeIsolatedAgentFarmDir(this.agentFarmDir);
    for (const dir of [this.socketDir, this.home]) fs.rmSync(dir, { recursive: true, force: true });
  }

  query<T>(sql: string, ...params: unknown[]): T[] {
    const db = new Database(this.dbPath, { readonly: true, fileMustExist: true });
    try {
      return db.prepare(sql).all(...params) as T[];
    } finally {
      db.close();
    }
  }

  siteManagerRows(): SiteManagerRow[] {
    if (!fs.existsSync(this.dbPath)) return [];
    return this.query<SiteManagerRow>("SELECT * FROM terminal_sessions WHERE type = 'site-manager'");
  }

  identity(): { session_id: string | null; harness: string | null } | null {
    return this.query<{ session_id: string | null; harness: string | null }>('SELECT session_id, harness FROM site_manager WHERE id = 1')[0] ?? null;
  }

  runs(): StubRun[] {
    return readRuns(this.siteManagerHome);
  }

  /** Tell the running stub to leave (`exit`: code 0; `crash`: code 1). */
  command(what: 'exit' | 'crash'): void {
    fs.writeFileSync(path.join(this.siteManagerHome, 'stub-command'), what);
  }

  async json<T>(urlPath: string): Promise<T> {
    const res = await fetch(`${this.base}${urlPath}`);
    expect(res.status, `${urlPath}: ${await res.clone().text()}`).toBe(200);
    return (await res.json()) as T;
  }

  log(): string {
    return this.output.join('');
  }

  /** {@link waitUntil}, with the end of this Tower's output in the error. */
  async waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
    try {
      await waitUntil(check, timeoutMs, what);
    } catch (err) {
      throw new Error(`${(err as Error).message}\n--- Tower output (end) ---\n${this.log().slice(-4_000)}`);
    }
  }
}

function readRuns(home: string): StubRun[] {
  try {
    return fs.readFileSync(path.join(home, 'stub-runs.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as StubRun);
  } catch {
    return [];
  }
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Test 6's Tower half and the acceptance checks: nothing about the Site Manager is a workspace. */
async function expectNothingWorkspaceShaped(tower: TestTower, terminalId: string): Promise<void> {
  const home = tower.siteManagerHome;

  const terminals = await tower.json<{ terminals: Array<{ id: string }> }>('/api/terminals');
  expect(terminals.terminals.map((t) => t.id)).not.toContain(terminalId);

  // No workspace was ever opened on this Tower, so every workspace listing is empty.
  const workspaces = await tower.json<{ workspaces: Array<{ path: string }> }>('/api/workspaces');
  expect(workspaces.workspaces).toEqual([]);
  const status = await tower.json<{ instances: Array<{ workspacePath: string }> }>('/api/status');
  expect(status.instances).toEqual([]);

  // The address book lists every known_workspaces row, and every workspaceTerminals key holding
  // an open terminal, unfiltered: a Site Manager registered as a workspace (by its home or an
  // empty key) would be here. It is what `afx workspace list` prints.
  const book = await tower.json<AddressBookResponse>('/api/address-book');
  expect(book.workspaces).toEqual([]);
  expect(formatAddressBook(book).join('\n')).not.toContain(home);

  // getAllKnownWorkspacePaths(), unfiltered, decides whether a workspace can be deactivated.
  const deactivate = await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(home)}/deactivate`, { method: 'POST' });
  expect(deactivate.status).toBe(404);

  expect(tower.query('SELECT workspace_path FROM known_workspaces')).toEqual([]);
  expect(tower.query("SELECT COUNT(*) AS n FROM terminal_sessions WHERE workspace_path = ''")).toEqual([{ n: 0 }]);
}

// ---------------------------------------------------------------------------
// Tests 1, 2, 3, 4 and 6 on one test Tower
// ---------------------------------------------------------------------------

describe.skipIf(process.platform === 'win32')('Spec 2041 — the Site Manager session on a test Tower', () => {
  let tower: TestTower;
  let terminalId = '';
  let shellperPid = 0;
  let firstSessionId = '';

  beforeAll(async () => {
    tower = await TestTower.create();
    await tower.start();
  }, 60_000);

  afterAll(async () => {
    await tower?.destroy();
  }, 60_000);

  it('test 1: one Site Manager in machine scope, in its home, with its role file', async () => {
    await tower.waitUntil(() => tower.siteManagerRows().length > 0 && tower.runs().length > 0, 30_000, 'the Site Manager to start');
    const role = fs.readFileSync(ROLE_SOURCE, 'utf8');

    const rows = tower.siteManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_path: null, type: 'site-manager', role_id: null, cwd: tower.siteManagerHome, label: 'Site Manager' });
    expect(tower.query('SELECT COUNT(*) AS n FROM terminal_sessions WHERE workspace_path IS NULL')).toEqual([{ n: 1 }]);
    terminalId = rows[0].id;
    shellperPid = rows[0].shellper_pid!;
    expect(alive(shellperPid)).toBe(true);

    expect(fs.statSync(tower.siteManagerHome).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(tower.siteManagerHome, '.site-manager-role.md'), 'utf8')).toBe(role);

    const runs = tower.runs();
    expect(runs).toHaveLength(1);
    const [run] = runs;
    expect(fs.realpathSync(run.cwd)).toBe(tower.siteManagerHome);
    expect(run).toMatchObject({ siteManager: '1', architect: null, towerPort: String(tower.port) });
    // A fresh claude launch: a pinned conversation id, and the role.
    expect(run.args).toEqual(['--session-id', expect.any(String), '--append-system-prompt', role]);
    firstSessionId = run.args[1];
    expect(tower.identity()).toEqual({ session_id: firstSessionId, harness: 'claude' });
    expect(tower.log()).toContain('Site Manager running');
  }, 60_000);

  it('test 6 and acceptance: nothing about the live Site Manager is workspace-shaped', async () => {
    await expectNothingWorkspaceShaped(tower, terminalId);
  }, 30_000);

  it('test 2: a Tower restart reconnects the same shellper and process, starts none, and shows no husk', async () => {
    const stubPid = tower.runs()[0].pid;
    await tower.restart();

    const rows = tower.siteManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: terminalId, shellper_pid: shellperPid, workspace_path: null });
    expect(alive(shellperPid)).toBe(true);
    expect(alive(stubPid)).toBe(true);
    expect(tower.log()).toContain(`Reconnected the Site Manager → ${terminalId}`);

    // Nothing started a second one, then or a moment later (Tower's own start runs after boot).
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(tower.runs()).toHaveLength(1);
    expect(tower.siteManagerRows()).toHaveLength(1);

    const husks = await tower.json<{ candidates: Array<{ pid: number }>; graceMs: number }>('/api/shellpers/husks');
    expect(husks.graceMs).toBe(0);
    expect(husks.candidates).toEqual([]);

    await expectNothingWorkspaceShaped(tower, terminalId);
  }, 60_000);

  it('test 3: an exit is restarted resuming the conversation; a crash loop falls back fresh; a clean exit reruns fresh', async () => {
    const role = fs.readFileSync(ROLE_SOURCE, 'utf8');

    // A crash: the reconnected session reruns the harness on the stored conversation.
    tower.command('crash');
    await tower.waitUntil(() => tower.runs().length === 2, 20_000, 'the harness to be restarted after a crash');
    expect(tower.runs()[1].args).toEqual(['--resume', firstSessionId]);
    expect(tower.identity()?.session_id).toBe(firstSessionId);

    // A crash loop: every resume fails at once, so the guard swaps to a fresh conversation.
    fs.writeFileSync(path.join(tower.siteManagerHome, 'stub-mode'), 'crash-resume');
    tower.command('crash');
    await tower.waitUntil(
      () => tower.runs().slice(2).some((run) => run.args[0] === '--session-id'),
      45_000,
      'the crash-loop fallback to start a fresh conversation',
    );
    const runs = tower.runs();
    const freshIndex = runs.findIndex((run, i) => i >= 2 && run.args[0] === '--session-id');
    for (const run of runs.slice(2, freshIndex)) expect(run.args).toEqual(['--resume', firstSessionId]);
    expect(freshIndex - 2).toBeLessThanOrEqual(3);
    const fallback = runs[freshIndex];
    expect(fallback.args).toEqual(['--session-id', expect.any(String), '--append-system-prompt', role]);
    const fallbackId = fallback.args[1];
    expect(fallbackId).not.toBe(firstSessionId);
    await tower.waitUntil(() => tower.identity()?.session_id === fallbackId, 5_000, 'the fallback conversation to be recorded');
    fs.rmSync(path.join(tower.siteManagerHome, 'stub-mode'));

    // A clean exit (the person quit it): rerun fresh, with the role and a new conversation.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const before = tower.runs().length;
    tower.command('exit');
    await tower.waitUntil(() => tower.runs().length === before + 1, 20_000, 'the harness to be rerun after a clean exit');
    const rerun = tower.runs()[before];
    expect(rerun.args).toEqual(['--session-id', expect.any(String), '--append-system-prompt', role]);
    expect(rerun.args[1]).not.toBe(fallbackId);
    expect(tower.identity()?.session_id).toBe(rerun.args[1]);

    // Still the one Site Manager, on the same terminal and shellper.
    expect(tower.siteManagerRows()).toMatchObject([{ id: terminalId, shellper_pid: shellperPid }]);
  }, 120_000);

  it('test 4: configured off, a persisted live Site Manager is stopped, its row removed and its identity kept', async () => {
    expect(shellperPid, 'test 1 recorded the Site Manager shellper').toBeGreaterThan(0);
    const identity = tower.identity();
    const runsBefore = tower.runs().length;
    await tower.stop();
    fs.mkdirSync(path.join(tower.home, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(tower.home, '.codev', 'config.json'), JSON.stringify({ siteManager: { enabled: false } }));
    await tower.start();

    expect(tower.siteManagerRows()).toEqual([]);
    await tower.waitUntil(() => !alive(shellperPid), 10_000, 'the Site Manager shellper to end');
    expect(tower.identity()).toEqual(identity);
    expect(tower.log()).toContain('Site Manager off: turned off in ~/.codev/config.json');

    // And none is started.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(tower.runs()).toHaveLength(runsBefore);
    expect(tower.siteManagerRows()).toEqual([]);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Test 5: a missing or retired harness
// ---------------------------------------------------------------------------

describe.skipIf(process.platform === 'win32')('Spec 2041 — a Site Manager that cannot start', () => {
  for (const [what, command, reason] of [
    ['missing', 'codev-no-such-harness-2041', /Site Manager failed: its command "codev-no-such-harness-2041" was not found on PATH/],
    ['retired', 'gemini', /Site Manager failed: .*retired/i],
  ] as const) {
    it(`test 5: a ${what} harness leaves Tower serving, with the reason`, async () => {
      const tower = await TestTower.create({ CODEV_TOWER_SITE_MANAGER_COMMAND: command });
      try {
        await tower.start();
        await tower.waitUntil(() => /Site Manager failed/.test(tower.log()), 15_000, 'the Site Manager to fail');
        expect(tower.log()).toMatch(reason);
        expect((await fetch(`${tower.base}/health`)).status).toBe(200);
        await tower.json('/api/status');
        expect(tower.siteManagerRows()).toEqual([]);
        expect(tower.runs()).toEqual([]);
      } finally {
        await tower.destroy();
      }
    }, 60_000);
  }
});

// ---------------------------------------------------------------------------
// Test 2 in the two-Tower harness, and the tunnel's terminal metadata
// ---------------------------------------------------------------------------

describe.skipIf(process.platform === 'win32')('Spec 2041 — the Site Manager in the two-Tower harness', () => {
  it('test 2: a restart of Tower a reconnects its Site Manager; the tunnel metadata never lists it', async () => {
    const towers = await startTwoTowers({ siteManager: { a: STUB_COMMAND } });
    try {
      const { a, b } = towers;
      const home = path.join(a.agentFarmDir, 'site-manager');
      const rowsOf = (dbPath: string): SiteManagerRow[] => {
        const db = new Database(dbPath, { readonly: true, fileMustExist: true });
        try {
          return db.prepare("SELECT * FROM terminal_sessions WHERE type = 'site-manager'").all() as SiteManagerRow[];
        } finally {
          db.close();
        }
      };
      await waitUntil(() => rowsOf(a.dbPath).length === 1 && readRuns(home).length === 1, 30_000, "Tower a's Site Manager to start");
      const [before] = rowsOf(a.dbPath);
      const stubPid = readRuns(home)[0].pid;

      await a.restart();
      await a.waitForTunnel();

      expect(rowsOf(a.dbPath)).toMatchObject([{ id: before.id, shellper_pid: before.shellper_pid, workspace_path: null }]);
      expect(alive(before.shellper_pid!)).toBe(true);
      expect(alive(stubPid)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(readRuns(home)).toHaveLength(1);
      const husks = (await (await a.fetch('/api/shellpers/husks')).json()) as { candidates: Array<{ pid: number }> };
      expect(husks.candidates.map((c) => c.pid)).not.toContain(before.shellper_pid);

      // Tunnel init gathers its metadata after the reconcile reconnected the Site Manager.
      const metadata = await towers.relay.tunnelRequest(a.towerId, { path: '/__tower/metadata' });
      expect(metadata.status).toBe(200);
      const body = JSON.parse(metadata.body.toString('utf8')) as {
        workspaces: Array<{ path: string }>;
        terminals: Array<{ id: string; workspacePath: string }>;
      };
      expect(body.terminals.map((t) => t.id)).not.toContain(before.id);
      expect(body.workspaces.map((w) => w.path)).not.toContain(home);

      // Tower b runs none: the harness keeps it off unless asked.
      expect(rowsOf(b.dbPath)).toEqual([]);
    } finally {
      const report = await towers.stop();
      expect(report.processes).toEqual([]);
      expect(report.shellpers).toEqual([]);
    }
  }, 120_000);
});
