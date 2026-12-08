/**
 * Spec 2041: a Machine Manager spawn that fails after its shellper started is rolled back.
 *
 * Once `createSession()` has started a shellper, any later failure (the replay, the terminal,
 * the database) must end that shellper, drop its terminal and any row, and leave nothing live:
 * otherwise the shellper runs untracked and the next start makes a second Machine Manager.
 * In-process, with the shellper and terminal managers as fakes and a real global.db schema.
 *
 * Also Bugfix #2066: the relaunch after a crash or kill resumes the recorded conversation once
 * it exists, since Claude refuses a replayed `--session-id` then.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  rolePath: '',
  failSave: false,
  manager: null as unknown as Record<string, ReturnType<typeof import('vitest').vi.fn>>,
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

vi.mock('../utils/roles.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/roles.js')>();
  return { ...actual, findMachineManagerRolePath: () => ({ path: holder.rolePath, source: 'bundled' as const }) };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return {
    ...actual,
    getTerminalManager: () => holder.manager,
    saveMachineManagerSession: (row: Parameters<typeof actual.saveMachineManagerSession>[0]) => {
      if (holder.failSave) throw new Error('database is locked');
      actual.saveMachineManagerSession(row);
    },
  };
});

const { initMachineManager, shutdownMachineManager, startMachineManager, getMachineManagerStatus, getMachineManagerTerminalId, isMachineManagerTerminal, buildMachineManagerRestartOptions } =
  await import('../servers/machine-manager.js');
const { getMachineManagerRecord } = await import('../state.js');
const { resolveMachineManagerShell } = await import('../utils/config.js');
const { encodeClaudeProjectDir } = await import('../utils/claude-session-discovery.js');

const SHELLPER_INFO = { pid: 424_242, startTime: 1, socketPath: '/var/run/codev/sm.sock', shellperSessionId: 'shellper-sm', secret: 'k' };

let root: string;
let savedEnv: Record<string, string | undefined>;
let client: { waitForReplay: ReturnType<typeof vi.fn> };
/** The fake terminal; `exitHandlers` are what `watchExit` registered on it. */
let pty: { attachShellper: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn>; restartOnExit: boolean; command: string; cwd: string };
let exitHandlers: Array<(code?: number, signal?: string | null) => void>;
let shellper: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
const log = vi.fn();

function smRows(): unknown[] {
  return holder.db.prepare('SELECT id FROM terminal_sessions WHERE workspace_path IS NULL').all();
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-spawn-'));
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(GLOBAL_SCHEMA);
  holder.rolePath = path.join(root, 'machine-manager.md');
  fs.writeFileSync(holder.rolePath, 'ROLE');
  holder.failSave = false;
  exitHandlers = [];
  pty = {
    attachShellper: vi.fn(),
    on: vi.fn((event: string, handler: (code?: number, signal?: string | null) => void) => {
      if (event === 'exit') exitHandlers.push(handler);
    }),
    restartOnExit: false,
    command: process.execPath,
    cwd: root,
  };
  holder.manager = {
    createSessionRaw: vi.fn(() => ({ id: 'sm-terminal' })),
    getSession: vi.fn(() => pty),
    killSession: vi.fn(() => true),
    listSessions: vi.fn(() => []),
  };
  client = { waitForReplay: vi.fn(async () => Buffer.alloc(0)) };
  // The shellper manager is an EventEmitter: the Machine Manager listens for harness relaunches.
  shellper = Object.assign(new EventEmitter(), {
    createSession: vi.fn(async () => client),
    getSessionInfo: vi.fn(() => SHELLPER_INFO),
    killSession: vi.fn(async () => {}),
    reconnectSession: vi.fn(async () => null),
  });
  savedEnv = {
    HOME: process.env.HOME,
    CODEV_TOWER_MACHINE_MANAGER: process.env.CODEV_TOWER_MACHINE_MANAGER,
    CODEV_TOWER_MACHINE_MANAGER_COMMAND: process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND,
  };
  process.env.HOME = path.join(root, 'home');
  delete process.env.CODEV_TOWER_MACHINE_MANAGER;
  // An absolute command that exists, so the PATH check passes; nothing is ever run.
  process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = process.execPath;
  log.mockClear();
  initMachineManager({ log, shellperManager: shellper as never, agentFarmDir: path.join(root, 'agent-farm') });
});

afterEach(() => {
  shutdownMachineManager();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  holder.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Spec 2041 — a failed Machine Manager spawn is rolled back', () => {
  it('a healthy spawn is live, with its row (the baseline the failures differ from)', async () => {
    await startMachineManager();

    expect(getMachineManagerStatus().state).toBe('running');
    expect(getMachineManagerTerminalId()).toBe('sm-terminal');
    expect(smRows()).toEqual([{ id: 'sm-terminal' }]);
    expect(shellper.killSession).not.toHaveBeenCalled();
  });

  it('the replay fails: the shellper session is ended, nothing is live, no row', async () => {
    client.waitForReplay.mockRejectedValueOnce(new Error('socket closed'));

    await startMachineManager();

    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(holder.manager.createSessionRaw).not.toHaveBeenCalled();
    expect(getMachineManagerTerminalId()).toBeNull();
    expect(getMachineManagerStatus()).toMatchObject({ state: 'failed', reason: 'socket closed' });
    expect(smRows()).toEqual([]);
  });

  it('saving the row fails: the terminal and the shellper session are both ended', async () => {
    holder.failSave = true;

    await startMachineManager();

    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    expect(holder.manager.killSession).toHaveBeenCalledWith('sm-terminal');
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(getMachineManagerTerminalId()).toBeNull();
    expect(getMachineManagerStatus()).toMatchObject({ state: 'failed', reason: 'database is locked' });
    expect(smRows()).toEqual([]);
  });

  it('its terminal stays out of the listings after it ends, while the terminal manager still holds it', async () => {
    await startMachineManager();
    expect(isMachineManagerTerminal('sm-terminal')).toBe(true);

    for (const handler of exitHandlers) handler(1, null);

    expect(getMachineManagerTerminalId()).toBeNull();
    expect(getMachineManagerStatus().state).toBe('failed');
    expect(isMachineManagerTerminal('sm-terminal')).toBe(true);
    expect(smRows()).toEqual([]);
    expect(isMachineManagerTerminal('some-workspace-terminal')).toBe(false);
  });

  it('after a rolled-back spawn, the next start makes the one Machine Manager', async () => {
    client.waitForReplay.mockRejectedValueOnce(new Error('socket closed'));
    await startMachineManager();

    await startMachineManager();

    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
    expect(getMachineManagerStatus().state).toBe('running');
    expect(smRows()).toEqual([{ id: 'sm-terminal' }]);
  });
});

describe('Bugfix #2066 — a crash or kill resumes the Machine Manager\'s conversation once it exists', () => {
  let savedProfile: string | undefined;
  beforeEach(() => {
    // The conversation store is found under os.homedir(): HOME on POSIX, USERPROFILE on Windows.
    savedProfile = process.env.USERPROFILE;
    process.env.USERPROFILE = process.env.HOME;
  });
  afterEach(() => {
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
  });

  function writeConversation(cwd: string, id: string): void {
    const dir = path.join(process.env.HOME!, '.claude', 'projects', encodeClaudeProjectDir(cwd));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), `{"sessionId":"${id}"}\n`);
  }

  it('the first launch pins --session-id; its relaunch keeps it until the conversation exists, then resumes', async () => {
    await startMachineManager();
    const opts = shellper.createSession.mock.calls[0][0] as {
      args: string[];
      cwd: string;
      crashRelaunch: { next: () => { args: string[] } | null };
    };
    const id = getMachineManagerRecord()!.sessionId!;
    expect(opts.args.slice(0, 2)).toEqual(['--session-id', id]);

    expect(opts.crashRelaunch.next()).toBeNull();
    writeConversation(opts.cwd, id);
    expect(opts.crashRelaunch.next()!.args).toEqual(['--resume', id]);
  });

  it('the restart options for a reconnected Machine Manager carry it too', async () => {
    await startMachineManager();
    const shell = resolveMachineManagerShell({}, process.execPath);
    const restart = buildMachineManagerRestartOptions({
      shell, home: (shellper.createSession.mock.calls[0][0] as { cwd: string }).cwd, towerPort: undefined, includeFreshLaunch: false, log,
    });
    expect(restart.crashRelaunch).toBeDefined();
  });
});
