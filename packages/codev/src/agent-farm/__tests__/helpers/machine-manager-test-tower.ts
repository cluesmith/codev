/**
 * Spec 2041: an isolated test Tower that runs the stub Machine Manager harness
 * (`machine-manager-stub.mjs`), kept across restarts. Shared by the Machine Manager e2e tests. Every
 * Tower here is a throwaway on its own port, agent-farm directory, socket directory and HOME;
 * none is the live one.
 */

import { expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { writeAttentionChangesConfig } from './attention-changes-config.js';
import { readCompleteJsonl } from '../../../__tests__/helpers/complete-jsonl.js';
import {
  createIsolatedAgentFarmDir,
  endMachineManagerShellper,
  removeIsolatedAgentFarmDir,
  machineManagerShellperPid,
  startTower,
  type TowerHandle,
} from './tower-test-utils.js';
import { socketTempRoot } from './socket-temp-root.js';
import { freeLoopbackPorts } from './two-towers.js';

/** The screens the stub can draw (`machine-manager-stub-screens.mjs`). */
export type StubScreen = 'trust' | 'ready' | 'unreadable';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STUB = path.join(HERE, 'machine-manager-stub.mjs');
export const STUB_COMMAND = `${process.execPath} ${STUB}`;
/** The role a built package ships (`pnpm build` copies codev-skeleton/ to skeleton/). */
export const ROLE_SOURCE = path.resolve(HERE, '../../../../skeleton/roles/machine-manager.md');

if (/\s/.test(process.execPath) || /\s/.test(STUB)) {
  throw new Error(`the stub command is split on whitespace, so neither part may contain any: ${STUB_COMMAND}`);
}

// ---------------------------------------------------------------------------
// One isolated test Tower, kept across restarts
// ---------------------------------------------------------------------------

export interface StubRun {
  pid: number;
  args: string[];
  cwd: string;
  machineManager: string | null;
  architect: string | null;
  towerPort: string | null;
}

export interface MachineManagerRow {
  id: string;
  workspace_path: string | null;
  type: string;
  role_id: string | null;
  cwd: string | null;
  shellper_pid: number | null;
  label: string | null;
}

export class TestTower {
  handle: TowerHandle | null = null;
  readonly output: string[] = [];

  constructor(
    readonly port: number,
    readonly agentFarmDir: string,
    readonly socketDir: string,
    /** HOME of the Tower and its Machine Manager: its machine config and claude's transcripts. */
    readonly home: string,
    readonly env: Record<string, string>,
  ) {}

  static async create(extraEnv: Record<string, string> = {}): Promise<TestTower> {
    // Real paths, so the home Tower computes and the stub's cwd are the same string.
    const agentFarmDir = fs.realpathSync(createIsolatedAgentFarmDir());
    const socketDir = fs.mkdtempSync(path.join(socketTempRoot(), 'codev-sock-mm-'));
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-mm-home-')));
    const [port] = await freeLoopbackPorts(1);
    // Spec 2296: no message of Attention changes among what its Machine Manager receives.
    writeAttentionChangesConfig(home, false);
    return new TestTower(port, agentFarmDir, socketDir, home, {
      CODEV_AGENT_FARM_DIR: agentFarmDir,
      SHELLPER_SOCKET_DIR: socketDir,
      HOME: home,
      // `startTower` sets the switch off; this Tower runs the stub.
      CODEV_TOWER_MACHINE_MANAGER: '',
      CODEV_TOWER_MACHINE_MANAGER_COMMAND: STUB_COMMAND,
      // A husk grace of 0: the startup husk sweep would reap a shellper still being spawned
      // (unregistered, childless), so the Machine Manager starting at all proves it starts only
      // after that sweep. The preview then lists any unregistered, childless shellper at once.
      SHELLPER_HUSK_GRACE_MS: '0',
      ...extraEnv,
    });
  }

  get machineManagerHome(): string {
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
    // From Tower's first write: a Machine Manager that fails at once is logged (on stderr) before
    // the port even answers.
    const handle = await startTower(this.port, this.env, { onOutput: (chunk) => this.output.push(chunk) });
    this.handle = handle;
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

  /** Stop Tower, end its Machine Manager's shellper (no terminal cleanup reaches it), remove every directory. */
  async destroy(): Promise<void> {
    const pid = machineManagerShellperPid(this.dbPath);
    await this.stop();
    await endMachineManagerShellper(pid, this.socketDir);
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

  machineManagerRows(): MachineManagerRow[] {
    if (!fs.existsSync(this.dbPath)) return [];
    return this.query<MachineManagerRow>("SELECT * FROM terminal_sessions WHERE type = 'machine-manager'");
  }

  identity(): { session_id: string | null; harness: string | null } | null {
    return this.query<{ session_id: string | null; harness: string | null }>('SELECT session_id, harness FROM machine_manager WHERE id = 1')[0] ?? null;
  }

  runs(): StubRun[] {
    return readRuns(this.machineManagerHome);
  }

  /**
   * Tell the running stub to leave (`exit`: code 0; `crash`: code 1), to draw one of its
   * screens (`screen:<name>`, {@link StubScreen}), to run the built `afx` in its terminal
   * (`afx:<JSON arguments>`, the result in `stub-afx.json`), or to move to another conversation
   * (`switch:<id>`: it writes that one's transcript, Issue #2252).
   */
  command(what: 'exit' | 'crash' | `screen:${StubScreen}` | `afx:${string}` | `switch:${string}`): void {
    fs.writeFileSync(path.join(this.machineManagerHome, 'stub-command'), what);
  }

  /** The screen every later launch of the stub draws first (`stub-screen` in its home). */
  bootScreen(screen: StubScreen | null): void {
    fs.mkdirSync(this.machineManagerHome, { recursive: true });
    const file = path.join(this.machineManagerHome, 'stub-screen');
    if (screen === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, screen);
  }

  async post<T>(urlPath: string): Promise<T> {
    const res = await fetch(`${this.base}${urlPath}`, { method: 'POST' });
    expect(res.status, `${urlPath}: ${await res.clone().text()}`).toBe(200);
    return (await res.json()) as T;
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

/** The stub's runs, oldest first; a run still writing its line is not one yet (#2396). */
export function readRuns(home: string): StubRun[] {
  return readCompleteJsonl<StubRun>(path.join(home, 'stub-runs.jsonl'));
}

export async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A stub (the Machine Manager's, or `script`) launched under a command named `claude`, so the render gate resolves claude's screen
 * profile for it and Tower reads its readiness as it would a real claude's. A shell script in
 * `dir` that runs the stub with the arguments it is given. POSIX only.
 */
export function claudeNamedStub(dir: string, script: string = STUB): string {
  const file = path.join(dir, 'claude');
  fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return file;
}
