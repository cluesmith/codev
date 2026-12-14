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
 *
 * Spec 2245: every launch carries the lifecycle reporter (SC8), and the Machine Manager's runs in
 * the machine-scope store begin before each launch's process can report and end when it stops
 * (SC16).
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

const {
  initMachineManager, shutdownMachineManager, startMachineManager, getMachineManagerStatus, getMachineManagerTerminalId,
  isMachineManagerTerminal, buildMachineManagerRestartOptions, resolveMachineManagerLaunch, prepareMachineManagerHome,
  machineManagerAction,
} = await import('../servers/machine-manager.js');
const { machineManagerAgentState, MACHINE_SCOPE_KEY } = await import('../servers/agent-state/machine-scope.js');
const { lifecycleReporterDir, agentSettingsPath } = await import('../utils/lifecycle-reporter.js');
const { BUILTIN_HARNESSES, OPENCODE_HARNESS, toShellPath } = await import('../utils/harness.js');
const { getMachineManagerRecord } = await import('../state.js');
const { resolveMachineManagerShell } = await import('../utils/config.js');
const { encodeClaudeProjectDir } = await import('../utils/claude-session-discovery.js');

/** Spec 2245: the reporter's settings, installed in the test run's sandboxed agent-farm directory. */
// The harness hands --settings a forward-slash path (toShellPath, #1658): on Windows, not path.join's spelling.
// Issue #2274: the Machine Manager's launch hands Claude Code its own reporter settings file.
const REPORTER_SETTINGS = toShellPath(agentSettingsPath({ kind: 'machine-manager' }));

const SHELLPER_INFO = { pid: 424_242, startTime: 1, socketPath: '/var/run/codev/mm.sock', shellperSessionId: 'shellper-mm', secret: 'k' };

let root: string;
let savedEnv: Record<string, string | undefined>;
let client: { waitForReplay: ReturnType<typeof vi.fn> };
/** The fake terminal; `exitHandlers` are what `watchExit` registered on it. */
let pty: { attachShellper: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn>; restartOnExit: boolean; command: string; cwd: string };
let exitHandlers: Array<(code?: number, signal?: string | null) => void>;
let shellper: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
const log = vi.fn();

function mmRows(): unknown[] {
  return holder.db.prepare('SELECT id FROM terminal_sessions WHERE workspace_path IS NULL').all();
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-spawn-'));
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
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
    createSessionRaw: vi.fn(() => ({ id: 'mm-terminal' })),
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
    expect(getMachineManagerTerminalId()).toBe('mm-terminal');
    expect(mmRows()).toEqual([{ id: 'mm-terminal' }]);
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
    expect(mmRows()).toEqual([]);
  });

  it('saving the row fails: the terminal and the shellper session are both ended', async () => {
    holder.failSave = true;

    await startMachineManager();

    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    expect(holder.manager.killSession).toHaveBeenCalledWith('mm-terminal');
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(getMachineManagerTerminalId()).toBeNull();
    expect(getMachineManagerStatus()).toMatchObject({ state: 'failed', reason: 'database is locked' });
    expect(mmRows()).toEqual([]);
  });

  it('its terminal stays out of the listings after it ends, while the terminal manager still holds it', async () => {
    await startMachineManager();
    expect(isMachineManagerTerminal('mm-terminal')).toBe(true);

    for (const handler of exitHandlers) handler(1, null);

    expect(getMachineManagerTerminalId()).toBeNull();
    expect(getMachineManagerStatus().state).toBe('failed');
    expect(isMachineManagerTerminal('mm-terminal')).toBe(true);
    expect(mmRows()).toEqual([]);
    expect(isMachineManagerTerminal('some-workspace-terminal')).toBe(false);
  });

  it('after a rolled-back spawn, the next start makes the one Machine Manager', async () => {
    client.waitForReplay.mockRejectedValueOnce(new Error('socket closed'));
    await startMachineManager();

    await startMachineManager();

    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
    expect(getMachineManagerStatus().state).toBe('running');
    expect(mmRows()).toEqual([{ id: 'mm-terminal' }]);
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
    // Spec 2245: the resumed relaunch carries the lifecycle reporter too.
    expect(opts.crashRelaunch.next()!.args).toEqual(['--resume', id, '--settings', REPORTER_SETTINGS]);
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

describe('Spec 2245 — every Machine Manager launch carries the lifecycle reporter (SC8)', () => {
  let savedProfile: string | undefined;
  beforeEach(() => {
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

  const reporterArgs = ['--settings', REPORTER_SETTINGS];
  const endsWithReporter = (args: string[]) => expect(args.slice(-2)).toEqual(reporterArgs);
  const hasNoReporter = (args: string[]) => expect(args).not.toContain('--settings');
  /** The arguments of a relaunch or rerun that launches; fails the test on a stop or on none. */
  const launched = (next: { args: string[] } | { stop: true } | null): string[] => {
    if (next === null || !('args' in next)) throw new Error(`expected a launch, got ${JSON.stringify(next)}`);
    return next.args;
  };

  it('the reporter is installed in the run\'s sandbox, never under the person\'s own agent-farm directory', () => {
    expect(process.env.CODEV_AGENT_FARM_DIR).toBeTruthy();
    expect(lifecycleReporterDir()).toBe(path.join(path.resolve(process.env.CODEV_AGENT_FARM_DIR!), 'hooks'));
  });

  it('Claude Code: the fresh start, the clean-exit rerun and the crash relaunch, as spawned', async () => {
    await startMachineManager();
    const opts = shellper.createSession.mock.calls[0][0] as {
      args: string[];
      cwd: string;
      freshLaunch: { next: () => { args: string[] } };
      crashRelaunch: { next: () => { args: string[] } | null };
    };
    endsWithReporter(opts.args);
    endsWithReporter(opts.freshLaunch.next().args);
    writeConversation(opts.cwd, getMachineManagerRecord()!.sessionId!);
    endsWithReporter(opts.crashRelaunch.next()!.args);
  });

  it('Claude Code: the resume, its crash-loop fallback, and every restart option built at reconnect', async () => {
    await startMachineManager();
    const home = (shellper.createSession.mock.calls[0][0] as { cwd: string }).cwd;
    const conversation = getMachineManagerRecord()!.sessionId!;
    writeConversation(home, conversation);
    const shell = resolveMachineManagerShell({}, process.execPath);
    expect(shell.harnessName).toBe('claude');

    const restart = buildMachineManagerRestartOptions({ shell, home, towerPort: undefined, includeFreshLaunch: true, log });
    expect(restart.args.slice(0, 2)).toEqual(['--resume', conversation]);
    endsWithReporter(restart.args);
    endsWithReporter(restart.crashLoopFallback!.args);
    endsWithReporter(launched(restart.crashRelaunch!.next()));
    // Last: the clean-exit rerun records the fresh conversation it starts.
    endsWithReporter(launched(restart.freshLaunch!.next()));

    const launch = resolveMachineManagerLaunch({
      shell, home, role: prepareMachineManagerHome(home), storedSessionId: conversation,
    });
    expect(launch.resumed).toBe(true);
    endsWithReporter(launch.args);
    endsWithReporter(launch.fallback!.args);
  });

  it('a harness without a reporter (codex): no launch carries one', async () => {
    const shell = resolveMachineManagerShell({ shell: { machineManager: 'codex' } });
    expect(shell.harness.buildLifecycleReporterInjection).toBeUndefined();
    const home = path.join(root, 'agent-farm', 'site-manager');
    fs.mkdirSync(home, { recursive: true });
    const restart = buildMachineManagerRestartOptions({ shell, home, towerPort: undefined, includeFreshLaunch: true, log });
    hasNoReporter(restart.args);
    hasNoReporter(launched(restart.freshLaunch!.next()));
    expect(restart.crashRelaunch!.next()).toBeNull();
  });

  it('a harness with directory role files: none for OpenCode, which has no reporter; appended when such a harness has one', () => {
    const home = path.join(root, 'agent-farm', 'site-manager');
    fs.mkdirSync(home, { recursive: true });
    const role = prepareMachineManagerHome(home);
    const opencode = resolveMachineManagerShell({ shell: { machineManager: 'opencode' } });
    expect(opencode.harness.buildDirectoryRoleFiles).toBeDefined();
    hasNoReporter(resolveMachineManagerLaunch({ shell: opencode, home, role, storedSessionId: null }).args);

    // withRole's early return for directory role files appends the reporter too.
    const withReporter = {
      ...opencode,
      harness: { ...OPENCODE_HARNESS, buildLifecycleReporterInjection: BUILTIN_HARNESSES.claude.buildLifecycleReporterInjection },
    };
    expect(resolveMachineManagerLaunch({ shell: withReporter, home, role, storedSessionId: null }).args).toEqual(reporterArgs);
  });
});

describe('Spec 2245 — the Machine Manager\'s runs in the machine-scope store (SC16)', () => {
  const K = MACHINE_SCOPE_KEY;
  const machine = () => machineManagerAgentState();
  function report(at: number, event: 'turn-started' | 'tool-activity' = 'turn-started') {
    return { agent: { kind: 'machine-manager' as const }, sessionId: 'mm-1', event, at };
  }
  function liveSessionKey(): string {
    const calls = shellper.createSession.mock.calls;
    return (calls[calls.length - 1][0] as { sessionId: string }).sessionId;
  }

  it('before any start there is no run: a report is refused', () => {
    expect(machine().runStart).toBeNull();
    expect(machine().apply(report(Date.now()))).toBe('no-run');
  });

  it('the run begins before its process is created: a report stamped while createSession is pending is applied', async () => {
    let release!: (value: typeof client) => void;
    shellper.createSession.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const started = startMachineManager();
    await vi.waitFor(() => expect(shellper.createSession).toHaveBeenCalledTimes(1));
    expect(getMachineManagerTerminalId()).toBeNull();
    expect(machine().apply(report(Date.now()))).toBe('changed');

    release(client);
    await started;
    expect(getMachineManagerTerminalId()).toBe('mm-terminal');
    expect(machine().store.get(K, K)?.activity).toBe('working');
  });

  it('a spawn rolled back after its shellper started ends its run', async () => {
    client.waitForReplay.mockRejectedValueOnce(new Error('socket closed'));
    await startMachineManager();
    expect(getMachineManagerTerminalId()).toBeNull();
    expect(machine().runStart).toBeNull();
    expect(machine().apply(report(Date.now()))).toBe('no-run');
  });

  it('a shellper that could not be created ends the run its start began', async () => {
    shellper.createSession.mockRejectedValueOnce(new Error('no socket'));
    await startMachineManager();
    expect(getMachineManagerStatus().state).toBe('failed');
    expect(machine().runStart).toBeNull();
    expect(machine().apply(report(Date.now()))).toBe('no-run');
  });

  it('a relaunch of the live session begins a new run, even with no screen profile', async () => {
    await startMachineManager();
    const firstRun = machine().runStart!;
    expect(machine().apply(report(firstRun))).toBe('changed');

    vi.useFakeTimers({ toFake: ['Date'], now: firstRun + 5000 });
    try {
      shellper.emit('session-restart', liveSessionKey(), { restartCount: 1, delay: 2_000 });
      expect(machine().runStart).toBe(firstRun + 5000);
      expect(machine().store.get(K, K)).toBeUndefined();
      // The ended run's straggler, stamped before the relaunch.
      expect(machine().apply(report(firstRun + 4000, 'tool-activity'))).toBe('previous-run');
      expect(machine().store.get(K, K)).toBeUndefined();

      shellper.emit('session-fresh-restart', liveSessionKey(), { code: 0, signal: null });
      expect(machine().runStart).toBe(firstRun + 5000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a relaunch of another session changes nothing', async () => {
    await startMachineManager();
    const run = machine().runStart;
    expect(machine().apply(report(run!))).toBe('changed');
    shellper.emit('session-restart', 'some-builder-session', { restartCount: 1, delay: 2_000 });
    expect(machine().runStart).toBe(run);
    expect(machine().store.get(K, K)?.activity).toBe('working');
  });

  it('a stop ends the run', async () => {
    await startMachineManager();
    expect(machine().apply(report(machine().runStart!))).toBe('changed');
    await machineManagerAction('stop');
    expect(machine().runStart).toBeNull();
    expect(machine().store.get(K, K)).toBeUndefined();
    expect(machine().apply(report(Date.now()))).toBe('no-run');
  });

  it('its terminal ending for good ends the run', async () => {
    await startMachineManager();
    expect(machine().apply(report(machine().runStart!))).toBe('changed');
    for (const handler of exitHandlers) handler(1, null);
    expect(getMachineManagerStatus().state).toBe('failed');
    expect(machine().runStart).toBeNull();
    expect(machine().store.get(K, K)).toBeUndefined();
  });

  it('Tower\'s shutdown ends the run', async () => {
    await startMachineManager();
    expect(machine().runStart).not.toBeNull();
    shutdownMachineManager();
    expect(machine().runStart).toBeNull();
    initMachineManager({ log, shellperManager: shellper as never, agentFarmDir: path.join(root, 'agent-farm') });
  });
});
