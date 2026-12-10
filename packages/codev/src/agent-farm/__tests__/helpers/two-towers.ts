/**
 * Two test Towers connected to the stand-in relay over loopback (Spec 1967, plan phase 2,
 * layer B): the launcher every later two-Tower test runs on.
 *
 * Each Tower is a real built Tower process, started through `startTower` in
 * `tower-test-utils.ts`; spawn, readiness and teardown are not re-implemented here. What
 * this adds is what makes two of them a pair of Towers on one Codev Cloud account. For
 * each Tower the harness owns, writes before the start, and removes at the end:
 *
 * - an agent-farm directory (`CODEV_AGENT_FARM_DIR`) holding `cloud-config.json`, which
 *   points at the stand-in's loopback URL with this Tower's id, slug and key, and the
 *   shared `local-key`. Tower reads the config at startup and connects its tunnel;
 * - a socket directory (`SHELLPER_SOCKET_DIR`) and a throwaway `HOME`, so nothing reads
 *   the owner's `~/.codev` or writes under the real home directory;
 * - `AF_TEST_PEER_BACKOFF_MS`, the test-only retry base a Tower honours under
 *   `NODE_ENV=test` (from plan phase 8), so a retry takes milliseconds;
 * - `AF_TEST_TUNNEL_STABLE_MS`, so a tunnel counts as stable at once (Issue #2180). Tests here
 *   drop a tunnel seconds after it signs in, again and again; under the minute a Tower keeps
 *   everywhere else, each drop would lengthen the next reconnect, past `waitForTunnel`'s 30 s.
 *
 * `startTower` spreads these after its own defaults, so they win; it still sets
 * `NODE_ENV=test` and `AF_TEST_DB` from the port. The directories `startTower` makes for
 * itself go unused, and its `stop()` removes them. A restart calls it again with the same
 * port and the same values, so the Tower finds the same directories and database.
 *
 * Also here: workspaces with inert agents, and a CLI runner that runs a command of the
 * CLI in this process against either Tower, switching the mocked Tower port and the
 * database path per call (the pattern of `cross-workspace-addressing.e2e.test.ts`). The
 * built `afx` binary always connects to port 4100, the developer's live Tower, and is
 * never run. A test file wires the runner in with two `vi.mock` calls:
 *
 *   vi.mock('../lib/tower-client.js', async (importOriginal) =>
 *     (await import('./helpers/two-towers.js')).towerClientModuleFor(await importOriginal()));
 *   vi.mock('../db/index.js', async (importOriginal) =>
 *     (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()));
 *
 * Nothing here sends through the real Codev Cloud or touches the live Tower on port 4100.
 */

import { vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import net, { type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import Database from 'better-sqlite3';
import { StandInRelay, type StandInAccount, type StandInRelayOptions, type StandInTower } from './stand-in-relay.js';
import {
  createIsolatedAgentFarmDir,
  encodeWorkspacePath,
  isPortListening,
  endMachineManagerShellper,
  pidsNamingSocketDir,
  machineManagerShellperPid,
  removeIsolatedAgentFarmDir,
  startTower,
  waitFor,
  type TowerHandle,
} from './tower-test-utils.js';
import { socketTempRoot } from './socket-temp-root.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS, SETTLE_BEFORE_WRITE_MS } from '../../servers/mailbox-delivery.js';
import type * as TowerClientModule from '../../lib/tower-client.js';
import type * as DbModule from '../../db/index.js';

/** The retry base the harness gives its Towers, in milliseconds. */
export const HARNESS_PEER_BACKOFF_MS = 50;

/** How long the harness's Towers' tunnels must last to count as stable, in milliseconds. */
export const HARNESS_TUNNEL_STABLE_MS = 1;

/** An inert terminal: it stays alive, reads nothing, and shows no agent composer. */
export const INERT_SCRIPT = 'trap "" INT; while true; do sleep 3600; done';

// ===========================================================================
// One Tower of the pair
// ===========================================================================

export class HarnessTower {
  /** The running process, or `null` between a stop and a start. */
  handle: TowerHandle | null = null;
  /** Given by `startTwoTowers` before the first start; every restart reuses it. */
  port = 0;
  /** Every handle this Tower has had, so teardown can check what each left behind. */
  readonly handles: TowerHandle[] = [];
  /**
   * Everything this Tower's processes wrote to stdout, and to stderr once each start
   * returned, over every start. Reading stdout also keeps a chatty Tower from blocking on
   * a full pipe.
   */
  readonly output: string[] = [];
  /** Workspaces activated here, deactivated at teardown (which is what ends their shellpers). */
  readonly workspaces: string[] = [];
  /**
   * Spec 2041: the stub command this Tower runs as its Machine Manager, given by `startTwoTowers`;
   * null (the default) runs none. Teardown ends its shellper, which no deactivation reaches.
   */
  machineManagerCommand: string | null = null;
  /** Spec 2041: more environment for this Tower's process, given by `startTwoTowers` (`env`). */
  env: Record<string, string> = {};

  constructor(
    /** `a` or `b`, for messages. */
    readonly label: string,
    /** This Tower's row in the stand-in. */
    readonly record: StandInTower,
    readonly agentFarmDir: string,
    readonly socketDir: string,
    readonly home: string,
    private readonly relay: StandInRelay,
  ) {}

  get towerId(): string {
    return this.record.towerId;
  }

  get slug(): string {
    return this.record.slug;
  }

  /** This Tower's own database, in its own agent-farm directory. */
  get dbPath(): string {
    return join(this.agentFarmDir, `test-${this.port}.db`);
  }

  /** What the harness passes `startTower`, the same on every start. */
  get extraEnv(): Record<string, string> {
    return {
      CODEV_AGENT_FARM_DIR: this.agentFarmDir,
      SHELLPER_SOCKET_DIR: this.socketDir,
      HOME: this.home,
      AF_TEST_PEER_BACKOFF_MS: String(HARNESS_PEER_BACKOFF_MS),
      AF_TEST_TUNNEL_STABLE_MS: String(HARNESS_TUNNEL_STABLE_MS),
      // Spec 2041: `startTower` keeps the Machine Manager off; a stub turns it on here.
      ...(this.machineManagerCommand
        ? { CODEV_TOWER_MACHINE_MANAGER: '', CODEV_TOWER_MACHINE_MANAGER_COMMAND: this.machineManagerCommand }
        : {}),
      ...this.env,
    };
  }

  async start(): Promise<void> {
    if (this.handle) throw new Error(`Tower ${this.label} is already running`);
    if (this.port === 0) throw new Error(`Tower ${this.label} has no port: startTwoTowers gives each Tower one`);
    const handle = await startTower(this.port, this.extraEnv);
    this.handles.push(handle);
    const own: string[] = [];
    for (const stream of [handle.process.stdout, handle.process.stderr]) {
      stream?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        own.push(text);
        this.output.push(text);
      });
    }
    try {
      await this.boundByItsOwnProcess(handle, own);
    } catch (err) {
      await handle.stop();
      throw err;
    }
    this.handle = handle;
  }

  /**
   * `startTower` returns once anything answers on the port, and a Tower that loses the bind
   * to another process exits (Tower has no handler for EADDRINUSE). So the harness waits
   * for the line this process prints once it holds the port (`tower-server.ts`), and fails,
   * naming the port, if the process exits first or never prints it: it never goes on to
   * talk to whatever else answers there.
   */
  private async boundByItsOwnProcess(handle: TowerHandle, own: string[], timeoutMs = 20_000): Promise<void> {
    const listening = new RegExp(`Tower server listening at http://\\S+:${handle.port}(?!\\d)`);
    const deadline = Date.now() + timeoutMs;
    while (!listening.test(own.join(''))) {
      const exit = exitOf(handle);
      if (exit !== null) {
        throw new Error(
          `Tower ${this.label}: the process started for port ${handle.port} exited (${exit}) before it was listening; ` +
            `something else holds port ${handle.port}, and the harness will not talk to it. Output: ${own.join('').slice(-2_000)}`,
        );
      }
      if (Date.now() > deadline) {
        throw new Error(
          `Tower ${this.label}: the process started for port ${handle.port} never said it was listening there ` +
            `in ${timeoutMs} ms, and the harness will not talk to whatever answers. Output: ${own.join('').slice(-2_000)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Throws, naming the port, unless the process this Tower started is still running. */
  private assertItsOwnProcess(): void {
    if (!this.handle) throw new Error(`Tower ${this.label} (port ${this.port}) is not running`);
    const exit = exitOf(this.handle);
    if (exit !== null) {
      throw new Error(
        `Tower ${this.label}: its process on port ${this.port} has exited (${exit}); the harness will not talk to whatever answers there now`,
      );
    }
  }

  async stop(): Promise<void> {
    const handle = this.handle;
    if (!handle) return;
    this.handle = null;
    await handle.stop();
  }

  /**
   * Stop and start again on the same port, directories and database, so what Tower keeps
   * in its database (mail, peer state) is there again. Terminals are not: on startup Tower
   * ends the shellpers of every workspace under a temp directory and forgets their sessions
   * (`isTemporaryWorkspace` in `servers/tower-terminals.ts`), and a workspace under `root` is
   * under one. A test that needs an agent after a restart activates its workspace again. One
   * made by `listedWorkspaceDir` is not: deactivate it before a restart, or Tower reconnects its
   * terminals on startup, at a time the test does not control.
   */
  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  /** A call to this Tower's HTTP API (the e2e setup adds the local key), only while its own process runs. */
  async fetch(path: string, init?: RequestInit): Promise<Response> {
    this.assertItsOwnProcess();
    return fetch(`http://127.0.0.1:${this.port}${path}`, init);
  }

  async json<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await this.fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  /** `GET /api/tunnel/status`. */
  async tunnelStatus(): Promise<{ registered: boolean; state: string; towerId?: string; towerName?: string }> {
    return (await this.json<{ registered: boolean; state: string; towerId?: string; towerName?: string }>('GET', '/api/tunnel/status'))
      .body;
  }

  /** Until Tower says its tunnel is connected and the stand-in holds a live session for it. */
  async waitForTunnel(timeoutMs = 30_000): Promise<void> {
    let last = '';
    const connected = await waitFor(
      async () => {
        // Out of the catch below: a Tower whose process has gone fails now, not after the wait.
        this.assertItsOwnProcess();
        const status = await this.tunnelStatus().catch((err) => ({ state: `unreachable: ${err}` }));
        last = JSON.stringify(status);
        return status.state === 'connected' && this.relay.session(this.towerId) !== null;
      },
      timeoutMs,
      100,
    );
    if (!connected) throw new Error(`Tower ${this.label}'s tunnel to the stand-in never came up; last status: ${last}`);
  }

  // -------------------------------------------------------------------------
  // Workspaces and inert terminals
  // -------------------------------------------------------------------------

  /** Activate a workspace. The port can accept connections before Tower's instances are ready. */
  async activate(workspacePath: string): Promise<void> {
    let last = '';
    for (let attempt = 0; attempt < 30; attempt++) {
      const res = await this.fetch(`/api/workspaces/${encodeWorkspacePath(workspacePath)}/activate`, { method: 'POST' });
      if (res.ok) {
        if (!this.workspaces.includes(workspacePath)) this.workspaces.push(workspacePath);
        return;
      }
      last = `${res.status} ${await res.text()}`;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`Tower ${this.label}: workspace ${workspacePath} did not activate: ${last}`);
  }

  async deactivate(workspacePath: string): Promise<void> {
    const res = await this.fetch(`/api/workspaces/${encodeWorkspacePath(workspacePath)}/deactivate`, {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Tower ${this.label}: workspace ${workspacePath} did not deactivate: ${res.status}`);
    const index = this.workspaces.indexOf(workspacePath);
    if (index >= 0) this.workspaces.splice(index, 1);
  }

  /** A named architect in a running workspace (it runs the workspace's inert architect command). */
  async addArchitect(workspacePath: string, name: string): Promise<void> {
    const res = await this.json('POST', `/api/workspaces/${encodeWorkspacePath(workspacePath)}/architects`, { name });
    if (res.status >= 300) throw new Error(`Tower ${this.label}: add-architect ${name} failed: ${res.status}`);
  }

  /**
   * A builder as `afx spawn` leaves one: a worktree directory, a live inert terminal (running
   * `script`, by default the inert one), and its row in this Tower's database naming the
   * architect that spawned it. A test Tower has no spawn, so the row is written here, into
   * this Tower's own throwaway database.
   */
  async addBuilder(workspacePath: string, id: string, dirName: string, spawnedBy: string, script = INERT_SCRIPT): Promise<string> {
    const worktree = join(workspacePath, '.builders', dirName);
    mkdirSync(worktree, { recursive: true });
    const res = await this.json<unknown>('POST', '/api/terminals', {
      command: '/bin/sh',
      args: ['-c', script],
      cwd: worktree,
      cols: 80,
      rows: 24,
      workspacePath,
      type: 'builder',
      roleId: id,
      persistent: true,
    });
    if (res.status !== 201) throw new Error(`Tower ${this.label}: builder terminal failed: ${res.status} ${JSON.stringify(res.body)}`);
    const db = new Database(this.dbPath);
    try {
      db.prepare(
        `INSERT INTO builders (workspace_path, id, name, worktree, branch, type, status, spawned_by_architect)
         VALUES (?, ?, ?, ?, ?, 'spec', 'implementing', ?)`,
      ).run(workspacePath, id, id, worktree, `builder/${dirName}`, spawnedBy);
    } finally {
      db.close();
    }
    return worktree;
  }

  /** Change this Tower's database, for a state a test cannot wait for. Only while it is stopped. */
  writeDb(write: (db: Database.Database) => void): void {
    if (this.handle) throw new Error(`Tower ${this.label} is running: stop it before its database is changed`);
    const db = new Database(this.dbPath);
    try {
      write(db);
    } finally {
      db.close();
    }
  }

  /** Read this Tower's database (read-only). */
  readDb<T>(read: (db: Database.Database) => T): T {
    const db = new Database(this.dbPath, { readonly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  }
}

/**
 * The inert program as one executable file. A workspace's architect command is split on
 * whitespace and given further arguments by Tower, so it has to be a single word that
 * ignores whatever follows it.
 */
export function writeInertAgent(dir: string): string {
  const file = join(dir, 'inert-agent.sh');
  writeFileSync(file, `#!/bin/sh\n${INERT_SCRIPT}\n`, { mode: 0o755 });
  return file;
}

/** A workspace directory whose agents all run `agentCommand`. */
export function makeWorkspace(path: string, agentCommand: string): string {
  mkdirSync(join(path, 'codev'), { recursive: true });
  mkdirSync(join(path, '.agent-farm'), { recursive: true });
  mkdirSync(join(path, '.codev'), { recursive: true });
  writeFileSync(
    join(path, '.codev', 'config.json'),
    JSON.stringify({ shell: { architect: agentCommand, builder: 'bash', shell: 'bash' } }),
  );
  return path;
}

/**
 * Draw `screen` on a terminal through Tower's write route, for a program that echoes its input
 * (the `claude` echo programs of the two-Tower e2e), and return once the render gate would write
 * onto it at its first attempt.
 *
 * At a first attempt the gate writes only onto a screen that has had no output for
 * {@link SETTLE_BEFORE_WRITE_MS} and no input for {@link INPUT_SETTLE_BEFORE_WRITE_MS} (#1573,
 * #1473). The write route is input; the echo of `screen` is output, and arrives later. A fixed
 * sleep from the write assumes a prompt echo. Under load the echo lands late, the gate
 * holds the message `busy` (a safe hold, which its re-drain delivers a settle later) and a test
 * expecting delivery at the first attempt fails. So this waits for the echo itself, `marker` (text
 * `screen` shows) counted once more in the terminal's output, then twice the longer settle.
 */
export async function drawScreen(tower: HarnessTower, terminalId: string, screen: string, marker: string): Promise<void> {
  const shown = async (): Promise<number> => {
    const output = await tower.json<{ lines: string[] }>('GET', `/api/terminals/${terminalId}/output?lines=10000`);
    if (output.status !== 200) throw new Error(`the output of terminal ${terminalId}: ${output.status}`);
    return stripVTControlCharacters(output.body.lines.join('\n')).split(marker).length - 1;
  };
  const before = await shown();
  const res = await tower.fetch(`/api/terminals/${terminalId}/write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: screen }),
  });
  if (!res.ok) throw new Error(`writing to terminal ${terminalId}: ${res.status}`);
  if (!(await waitFor(async () => (await shown()) !== before, 15_000, 25))) {
    throw new Error(`terminal ${terminalId} never echoed the screen drawn on it ("${marker}")`);
  }
  await new Promise((resolve) => setTimeout(resolve, 2 * Math.max(SETTLE_BEFORE_WRITE_MS, INPUT_SETTLE_BEFORE_WRITE_MS)));
}

/**
 * A directory, of the caller's own prefix, for a workspace a Tower must list. Tower leaves out of
 * its listings, and so out of the machine reads, every workspace under a temp directory
 * (`isTempDirectory` in `servers/tower-utils.ts`: its TMPDIR and, on POSIX, anything under /tmp),
 * and `root` is under the system's temp directory, which on Linux is /tmp. Such a workspace goes
 * where the other e2e files put one Tower lists: a mkdtemp folder under
 * ~/.agent-farm/test-workspaces (as in tower-api.e2e). Nothing else there is touched; the caller
 * removes the folder in its afterAll, whatever the tests did.
 */
export function listedWorkspaceDir(prefix: string): string {
  const base = join(homedir(), '.agent-farm', 'test-workspaces');
  mkdirSync(base, { recursive: true });
  return realpathSync(mkdtempSync(join(base, prefix)));
}

/** A clean claude composer: the marker and a dim placeholder only (send-integration.e2e). */
export const CLAUDE_CLEAN = `\x1b[2J\x1b[H❯ \x1b[2mTry "fix the flaky test"\x1b[0m\r\n${'─'.repeat(22)}\r\n`;

/** Draw {@link CLAUDE_CLEAN} on a terminal whose `claude` echoes its input; see {@link drawScreen}. */
export function drawCleanClaude(tower: HarnessTower, terminalId: string): Promise<void> {
  return drawScreen(tower, terminalId, CLAUDE_CLEAN, 'Try "fix the flaky test"');
}

// ===========================================================================
// The pair
// ===========================================================================

export interface TwoTowersOptions {
  relay?: StandInRelayOptions;
  /** The two Towers' slugs on the one account. Default `mbp` and `devvm`. */
  slugs?: [string, string];
  /** The two Towers' ports. Default: two the OS gives as free (`freeLoopbackPorts`). */
  ports?: [number, number];
  /** Spec 2041: a stub command to run as a Tower's Machine Manager. Default: neither runs one. */
  machineManager?: { a?: string; b?: string };
  /** Spec 2041: more environment for a Tower's process, on every start (a test-only knob). */
  env?: { a?: Record<string, string>; b?: Record<string, string> };
  /**
   * Spec 2125: the Tower the account names its coordinator, set at the stand-in before either
   * Tower starts, so each one's first listing (after its tunnel's `auth_ok`) names it. Naming one
   * after the start races that listing: the call budget serves the cached one for 10 seconds.
   * Needs `relay.designation`.
   */
  coordinator?: 'a' | 'b';
}

/** How a process ended, or `null` while it runs. */
function exitOf(handle: TowerHandle): string | null {
  const { exitCode, signalCode } = handle.process;
  if (signalCode !== null) return `signal ${signalCode}`;
  if (exitCode !== null) return `code ${exitCode}`;
  return null;
}

/**
 * `count` distinct loopback ports the OS reports free: each is bound to port 0 and all are
 * held open together before any is released, so one call never returns a port twice, and
 * two harnesses in two processes never both probe the same fixed range. A port can still be
 * taken in the moment before its Tower binds it; `HarnessTower.start` then fails loudly.
 */
export async function freeLoopbackPorts(count: number): Promise<number[]> {
  const servers: net.Server[] = [];
  try {
    for (let i = 0; i < count; i++) {
      const server = net.createServer();
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
    }
    return servers.map((server) => (server.address() as AddressInfo).port);
  } finally {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }
}

/** What teardown left behind: every list empty is a clean stop. */
export interface TeardownReport {
  /** Tower processes that had not exited. */
  processes: number[];
  /** Shellpers still alive that name one of the Towers' socket directories. */
  shellpers: number[];
  /** Directories that still exist. */
  paths: string[];
  /** Whether the stand-in's port still accepts connections. */
  relayListening: boolean;
}

export interface TwoTowers {
  relay: StandInRelay;
  /** The one account both Towers are on. */
  owner: StandInAccount;
  a: HarnessTower;
  b: HarnessTower;
  /** A directory (its real path) for the test's workspaces, removed at teardown. */
  root: string;
  /** Deactivate every workspace, stop both Towers and the stand-in, remove every directory. */
  stop(): Promise<TeardownReport>;
}

function makeTower(label: string, record: StandInTower, relay: StandInRelay, cleanup: string[]): HarnessTower {
  const agentFarmDir = createIsolatedAgentFarmDir();
  writeFileSync(
    join(agentFarmDir, 'cloud-config.json'),
    `${JSON.stringify(
      { tower_id: record.towerId, tower_name: record.slug, api_key: record.apiKey, server_url: relay.url },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  // Under a root short enough for Unix socket paths (see socketTempRoot).
  const socketDir = mkdtempSync(join(socketTempRoot(), 'codev-sock-peer-'));
  const home = mkdtempSync(join(tmpdir(), 'codev-peer-home-'));
  cleanup.push(socketDir, home);
  return new HarnessTower(label, record, agentFarmDir, socketDir, home, relay);
}

/**
 * Start the stand-in, register two Towers on one account in it, and start both Towers
 * against it, one after the other, on two ports the OS gives as free (never a fixed range:
 * two harnesses at once, in two vitest forks, once both took 14100 and 14101, and each
 * talked to the other's Towers). Resolves once both tunnels are up.
 */
export async function startTwoTowers(options: TwoTowersOptions = {}): Promise<TwoTowers> {
  const [slugA, slugB] = options.slugs ?? ['mbp', 'devvm'];
  const relay = new StandInRelay(options.relay);
  await relay.start();
  const owner = relay.addAccount({ ownerId: 'usr_harness', ownerEmail: 'owner@example.com' });
  const dirs: string[] = [];
  const a = makeTower('a', relay.addTower({ account: owner, slug: slugA }), relay, dirs);
  const b = makeTower('b', relay.addTower({ account: owner, slug: slugB }), relay, dirs);
  if (options.coordinator !== undefined) relay.setCoordinator(owner, (options.coordinator === 'a' ? a : b).towerId);
  // The temp dir is behind a symlink on macOS (/var → /private/var); Tower keys a
  // workspace by its real path, and the CLI must name the same one.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codev-peer-ws-')));
  dirs.push(root);

  let stopped: Promise<TeardownReport> | null = null;
  const stop = (): Promise<TeardownReport> => (stopped ??= teardown(relay, [a, b], dirs));

  a.machineManagerCommand = options.machineManager?.a ?? null;
  b.machineManagerCommand = options.machineManager?.b ?? null;
  a.env = options.env?.a ?? {};
  b.env = options.env?.b ?? {};

  try {
    [a.port, b.port] = options.ports ?? ((await freeLoopbackPorts(2)) as [number, number]);
    await a.start();
    await b.start();
    await a.waitForTunnel();
    await b.waitForTunnel();
  } catch (err) {
    await stop();
    throw err;
  }
  return { relay, owner, a, b, root, stop };
}

async function teardown(relay: StandInRelay, towers: HarnessTower[], dirs: string[]): Promise<TeardownReport> {
  for (const tower of towers) {
    // Shellpers outlive Tower by design: deactivating each workspace is what ends them.
    // A failure here is not swallowed silently: the report below is what shows it.
    if (tower.handle) {
      for (const workspacePath of [...tower.workspaces]) await tower.deactivate(workspacePath).catch(() => {});
    }
    // Spec 2041: no deactivation ends the Machine Manager's shellper; read its pid while the
    // database exists, and end it once Tower (which would restart it) has stopped.
    const machineManagerPid = tower.machineManagerCommand ? machineManagerShellperPid(tower.dbPath) : null;
    await tower.stop();
    await endMachineManagerShellper(machineManagerPid, tower.socketDir);
    removeIsolatedAgentFarmDir(tower.agentFarmDir);
  }
  await relay.stop();

  const socketDirs = towers.map((tower) => tower.socketDir);
  let shellpers = socketDirs.flatMap((dir) => pidsNamingSocketDir(dir));
  for (let i = 0; i < 40 && shellpers.length > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    shellpers = socketDirs.flatMap((dir) => pidsNamingSocketDir(dir));
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });

  const handles = towers.flatMap((tower) => tower.handles);
  const candidates = [
    ...towers.map((tower) => tower.agentFarmDir),
    ...dirs,
    ...handles.flatMap((handle) => [handle.socketDir, handle.agentFarmDir]),
  ];
  return {
    processes: handles
      .filter((handle) => handle.process.exitCode === null && handle.process.signalCode === null)
      .map((handle) => handle.process.pid ?? -1),
    shellpers,
    paths: candidates.filter((path) => existsSync(path)),
    relayListening: relay.port !== 0 && (await isPortListening(relay.port)),
  };
}

// ===========================================================================
// The CLI, run in this process against either Tower
// ===========================================================================

/** Where the next CLI command connects and which database it opens. */
export const cliTarget = { port: 0, dbPath: '' };

/** The mocked `lib/tower-client.js`: every client connects to the current target's port. */
export function towerClientModuleFor(actual: typeof TowerClientModule): typeof TowerClientModule {
  class TowerClient extends actual.TowerClient {
    constructor() {
      super(cliTarget.port);
    }
  }
  return { ...actual, TowerClient, getTowerClient: () => new TowerClient() };
}

/** The mocked `db/index.js`: global.db is the current target's own database. */
export function dbModuleFor(actual: typeof DbModule): typeof DbModule {
  return { ...actual, getGlobalDbPath: () => cliTarget.dbPath };
}

/** Who runs a command: where its terminal is, and for an architect the name Tower gave it. */
export interface CliAgent {
  cwd: string;
  architect?: string;
  /** Spec 2041: the command runs in the Machine Manager's terminal, which Tower marks so. */
  machineManager?: boolean;
}

export interface CliRun {
  /** `null` when the command returned; the status it exited with otherwise. */
  exitCode: number | null;
  /** What the command returned, when it returned. */
  result: unknown;
  stdout: string[];
  stderr: string[];
}

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

function printed(args: unknown[]): string {
  return stripVTControlCharacters(args.map(String).join(' '));
}

/** Commands change the process's working directory and environment: one at a time. */
let cliQueue: Promise<unknown> = Promise.resolve();

/**
 * Run one CLI command as `agent`, against `tower`: its port and its database. Captures what
 * the command prints and how it ends; `process.exit` is caught, not taken.
 */
export function runCli(tower: HarnessTower, agent: CliAgent, command: () => Promise<unknown>): Promise<CliRun> {
  const run = cliQueue.then(() => runCliNow(tower, agent, command));
  cliQueue = run.catch(() => {});
  return run;
}

async function runCliNow(tower: HarnessTower, agent: CliAgent, command: () => Promise<unknown>): Promise<CliRun> {
  if (!tower.handle) throw new Error(`Tower ${tower.label} is not running`);
  cliTarget.port = tower.port;
  cliTarget.dbPath = tower.dbPath;
  const cwd = process.cwd();
  const architectName = process.env.CODEV_ARCHITECT_NAME;
  const machineManagerFlag = process.env.CODEV_MACHINE_MANAGER;
  const out: CliRun = { exitCode: null, result: undefined, stdout: [], stderr: [] };
  const log = vi.spyOn(console, 'log').mockImplementation((...args) => void out.stdout.push(printed(args)));
  const error = vi.spyOn(console, 'error').mockImplementation((...args) => void out.stderr.push(printed(args)));
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.stdout.push(...String(chunk).replace(/\n$/, '').split('\n'));
    return true;
  });
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exit(code ?? 0);
  }) as never);
  try {
    process.chdir(agent.cwd);
    if (agent.architect === undefined) delete process.env.CODEV_ARCHITECT_NAME;
    else process.env.CODEV_ARCHITECT_NAME = agent.architect;
    if (agent.machineManager === true) process.env.CODEV_MACHINE_MANAGER = '1';
    else delete process.env.CODEV_MACHINE_MANAGER;
    out.result = await command();
  } catch (err) {
    if (!(err instanceof Exit)) throw err;
    out.exitCode = err.code;
  } finally {
    process.chdir(cwd);
    if (architectName === undefined) delete process.env.CODEV_ARCHITECT_NAME;
    else process.env.CODEV_ARCHITECT_NAME = architectName;
    if (machineManagerFlag === undefined) delete process.env.CODEV_MACHINE_MANAGER;
    else process.env.CODEV_MACHINE_MANAGER = machineManagerFlag;
    log.mockRestore();
    error.mockRestore();
    write.mockRestore();
    exit.mockRestore();
  }
  return out;
}
