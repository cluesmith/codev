/**
 * Spec 2225: the machine shells' module, in-process: a real global.db schema in a file, the real
 * terminal manager (a small limit where the limit is tested), and a fake session manager that can be
 * told to answer, not answer, refuse, exit before or after attaching, or lose its connection.
 *
 * Nothing here starts or signals a real process: the session processes are fakes, and Close's
 * `stopTerminal` is a recording stand-in.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { TerminalManager } from '../../terminal/pty-manager.js';
import { FakeSessionManager, fakeClient } from './helpers/spec-2225-fake-sessions.js';
import { isClaudeSessionMarker, ARCHITECT_WORKSPACE_ENV, BUILDER_WORKTREE_ENV, TOWER_PORT_ENV } from '../../lib/agent-env.js';
import { MACHINE_MANAGER_ENV, RETIRED_MACHINE_MANAGER_ENV } from '../utils/machine-manager-identity.js';
import { SHELLPER_CLOSE_GRACE_MS } from '../../terminal/pty-session.js';
import { sweepSessionLogs } from '../servers/session-log-sweep.js';

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  manager: null as unknown as import('../../terminal/pty-manager.js').TerminalManager,
  failSave: false,
  /** Pids that are running: anything else is provably gone. */
  alive: new Set<number>(),
  /** Pids whose number another process has taken. */
  reused: new Set<number>(),
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return {
    ...actual,
    getTerminalManager: () => holder.manager,
    processExists: (pid: number) => holder.alive.has(pid),
    saveMachineShellSession: (row: Parameters<typeof actual.saveMachineShellSession>[0]) => {
      if (holder.failSave) throw new Error('database is locked');
      actual.saveMachineShellSession(row);
    },
  };
});

vi.mock('../../terminal/session-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../terminal/session-manager.js')>();
  return { ...actual, isShellperPidReused: async (pid: number) => holder.reused.has(pid) };
});

const {
  initMachineShells, shutdownMachineShells, openMachineShell, listMachineShells, closeMachineShell, renameMachineShell,
  adoptMachineShells, isMachineShellTerminal, isMachineShellRow, machineShellEnv, nextShellNumberAndName, MachineShellError,
  MACHINE_SHELL_RETRY_MS,
} = await import('../servers/machine-shells.js');
type MachineShellErrorT = InstanceType<typeof MachineShellError>;

// ---------------------------------------------------------------------------
// Set-up
// ---------------------------------------------------------------------------

let root: string;
let home: string;
let shellper: FakeSessionManager;
let stopTerminal: ReturnType<typeof vi.fn>;
const log = vi.fn();
let savedEnv: Record<string, string | undefined>;
let killSpy: ReturnType<typeof vi.spyOn>;

function makeManager(maxSessions = 100): TerminalManager {
  return new TerminalManager({ workspaceRoot: root, logDir: path.join(root, 'logs'), maxSessions, diskLogEnabled: false });
}

function rows(): Array<{ id: string; workspace_path: string | null; type: string; role_id: string | null; label: string | null; cwd: string | null; shellper_pid: number | null }> {
  return holder.db.prepare("SELECT id, workspace_path, type, role_id, label, cwd, shellper_pid FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'shell' ORDER BY role_id").all() as never;
}

/** A recorded machine shell, as a Tower before this one left it. */
function insertShellRow(id: string, number: number, opts: { pid?: number | null; label?: string; socket?: string | null } = {}): void {
  const pid = opts.pid === undefined ? 60_000 + number : opts.pid;
  holder.db.prepare(`
    INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd, command)
    VALUES (?, NULL, 'shell', ?, ?, ?, ?, ?, ?, ?, '/bin/sh')
  `).run(id, `shell-${number}`, pid, opts.socket === undefined ? `/sock/shellper-${id}.sock` : opts.socket, pid, pid === null ? null : 7, opts.label ?? `Shell ${number}`, home);
}

async function refusal(promise: Promise<unknown>): Promise<MachineShellErrorT> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(MachineShellError);
    return err as MachineShellErrorT;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2225-shells-')));
  home = path.join(root, 'home');
  fs.mkdirSync(home);
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
  holder.manager = makeManager();
  holder.failSave = false;
  holder.alive.clear();
  holder.reused.clear();
  shellper = new FakeSessionManager(holder.alive);
  stopTerminal = vi.fn(async (id: string) => {
    // As `stopTerminal` does: the session manager lets the session go, the terminal goes.
    await shellper.killSession(id);
    await holder.manager.killSession(id);
    return { found: true, notEndedPid: null };
  });
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, SHELL: process.env.SHELL };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SHELL = '/bin/sh';
  log.mockClear();
  killSpy = vi.spyOn(process, 'kill');
  initMachineShells({ log, towerPort: 4321, shellperManager: shellper as never, stopTerminal });
});

afterEach(async () => {
  shutdownMachineShells();
  await holder.manager.shutdown();
  killSpy.mockRestore();
  vi.useRealTimers();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  holder.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Open
// ---------------------------------------------------------------------------

describe('Spec 2225 — opening a machine shell', () => {
  it('opens Shell 1 in the home directory with one id for terminal, session process and record', async () => {
    const shell = await openMachineShell();

    expect(shell).toEqual({ id: expect.any(String), name: 'Shell 1', state: 'running' });
    const created = shellper.created[0];
    expect(created.sessionId).toBe(shell.id);
    const program = process.platform === 'win32'
      // On Windows the machine config's `shell.shell`; this home has none, so the default, Windows PowerShell.
      ? { command: expect.stringMatching(/\\powershell\.exe$/i), args: ['-NoLogo'] }
      // On POSIX, `$SHELL`.
      : { command: '/bin/sh', args: [] };
    expect(created).toMatchObject({ ...program, cwd: home });
    expect(created.restartOnExit).toBe(false);
    expect(holder.manager.getSession(shell.id)?.status).toBe('running');
    expect(rows()).toEqual([{ id: shell.id, workspace_path: null, type: 'shell', role_id: 'shell-1', label: 'Shell 1', cwd: home, shellper_pid: shellper.pids.get(shell.id) }]);
    expect(await listMachineShells()).toEqual([shell]);
    expect(isMachineShellTerminal(shell.id)).toBe(true);
    expect(isMachineShellRow(shell.id)).toBe(true);
  });

  it("the session log sweep keeps an open shell's log: its id is among the terminals Tower holds", async () => {
    const shell = await openMachineShell();
    const logDir = path.join(root, 'logs');
    fs.mkdirSync(logDir);
    const aged = (Date.now() - 30 * 24 * 60 * 60_000) / 1000;
    for (const name of [`${shell.id}.log`, 'gone-terminal.log']) {
      fs.writeFileSync(path.join(logDir, name), 'x');
      fs.utimesSync(path.join(logDir, name), aged, aged);
    }

    // As Tower's own sweep is called (`tower-server.ts`).
    const result = sweepSessionLogs({ logDir, retentionMs: 24 * 60 * 60_000, activeSessionIds: holder.manager.listSessions().map((s) => s.id) });

    expect(result).toMatchObject({ deleted: 1, skippedActive: 1 });
    expect(fs.readdirSync(logDir)).toEqual([`${shell.id}.log`]);
  });

  it('numbers each new shell one past the highest listed, and reuses a number that has gone', async () => {
    const one = await openMachineShell();
    const two = await openMachineShell();
    expect(two.name).toBe('Shell 2');

    await closeMachineShell(one.id);
    expect((await openMachineShell()).name).toBe('Shell 3');

    for (const shell of await listMachineShells()) await closeMachineShell(shell.id);
    expect(await listMachineShells()).toEqual([]);
    expect((await openMachineShell()).name).toBe('Shell 1');
  });

  it('skips a number whose name another shell has been renamed to, and keeps the number in the record', async () => {
    await openMachineShell();
    const two = await openMachineShell();
    await renameMachineShell(two.id, 'Shell 3');

    const next = await openMachineShell();

    expect(next.name).toBe('Shell 4');
    expect(rows().map((row) => [row.role_id, row.label])).toEqual([['shell-1', 'Shell 1'], ['shell-2', 'Shell 3'], ['shell-4', 'Shell 4']]);
  });

  it('two opens at once get different numbers', async () => {
    const [a, b] = await Promise.all([openMachineShell(), openMachineShell()]);

    expect([a.name, b.name].sort()).toEqual(['Shell 1', 'Shell 2']);
    expect(rows().map((row) => row.role_id)).toEqual(['shell-1', 'shell-2']);
  });

  it('lists by number, whatever the names', async () => {
    const one = await openMachineShell();
    const two = await openMachineShell();
    await renameMachineShell(one.id, 'zeta');
    await renameMachineShell(two.id, 'alpha');

    expect((await listMachineShells()).map((shell) => shell.name)).toEqual(['zeta', 'alpha']);
  });

  it('nextShellNumberAndName: 1 with none; past the highest; past a clashing name', () => {
    expect(nextShellNumberAndName([])).toEqual({ number: 1, name: 'Shell 1' });
    expect(nextShellNumberAndName([{ role_id: 'shell-4', label: 'x' }, { role_id: 'shell-2', label: 'y' }])).toEqual({ number: 5, name: 'Shell 5' });
    expect(nextShellNumberAndName([{ role_id: 'shell-1', label: 'Shell 2' }, { role_id: 'shell-3', label: 'Shell 4' }])).toEqual({ number: 5, name: 'Shell 5' });
  });
});

describe('Spec 2225 — a machine shell\'s environment', () => {
  it('drops what a workspace shell drops, and CODEV_ARCHITECT_NAME; adds its id and this Tower\'s port', () => {
    const base = {
      PATH: '/usr/bin',
      KEEP_ME: 'yes',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      [BUILDER_WORKTREE_ENV]: '/w/.builders/b',
      [ARCHITECT_WORKSPACE_ENV]: '/w',
      [MACHINE_MANAGER_ENV]: '1',
      [RETIRED_MACHINE_MANAGER_ENV]: '1',
      CODEV_ARCHITECT_NAME: 'main',
      [TOWER_PORT_ENV]: '4100',
    };

    const env = machineShellEnv(base, 4321, 'shell-id');

    expect(Object.keys(env).filter(isClaudeSessionMarker)).toEqual([]);
    for (const gone of [BUILDER_WORKTREE_ENV, ARCHITECT_WORKSPACE_ENV, MACHINE_MANAGER_ENV, RETIRED_MACHINE_MANAGER_ENV, 'CODEV_ARCHITECT_NAME']) {
      expect(env).not.toHaveProperty(gone);
    }
    expect(env).toMatchObject({ PATH: '/usr/bin', KEEP_ME: 'yes', SHELLPER_SESSION_ID: 'shell-id', TOWER_PORT: '4321', [TOWER_PORT_ENV]: '4321' });
  });

  it('is what the session process is started with', async () => {
    process.env.CODEV_ARCHITECT_NAME = 'main';
    try {
      const shell = await openMachineShell();
      const { env } = shellper.created[0];
      expect(env.SHELLPER_SESSION_ID).toBe(shell.id);
      expect(env[TOWER_PORT_ENV]).toBe('4321');
      expect(env.TOWER_PORT).toBe('4321');
      expect(env).not.toHaveProperty('CODEV_ARCHITECT_NAME');
    } finally {
      delete process.env.CODEV_ARCHITECT_NAME;
    }
  });
});

describe('Spec 2225 — opening refused or failed: nothing listed, nothing left running', () => {
  function nothingLeft(): void {
    expect(rows()).toEqual([]);
    expect(holder.manager.listSessions()).toEqual([]);
    expect(shellper.sessions.size).toBe(0);
  }

  it('at Tower\'s terminal limit: the plain message, and nothing is started', async () => {
    holder.manager = makeManager(2);
    holder.manager.createSessionRaw({ label: 'workspace shell', cwd: root });
    await openMachineShell();

    const err = await refusal(openMachineShell());

    expect(err.code).toBe('MAX_SESSIONS');
    expect(err.message).toBe('Tower has 2 terminals open, its limit. Close one and try again.');
    expect(shellper.created).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  it('a recorded machine shell whose terminal Tower does not hold (unreachable) still counts against the limit', async () => {
    holder.manager = makeManager(2);
    holder.manager.createSessionRaw({ label: 'workspace shell', cwd: root });
    // Its session process runs, but Tower lost the connection and has dropped its terminal.
    insertShellRow('s-unreachable', 1);
    holder.alive.add(60_001);

    const err = await refusal(openMachineShell());

    expect(err.code).toBe('MAX_SESSIONS');
    expect(err.message).toBe('Tower has 2 terminals open, its limit. Close one and try again.');
    expect(shellper.created).toEqual([]);
    expect(shellper.reconnects).toEqual([]);
    expect(rows().map((row) => row.id)).toEqual(['s-unreachable']);
  });

  it('a machine shell Tower holds counts once, not again for its record', async () => {
    holder.manager = makeManager(2);
    await openMachineShell();

    await openMachineShell();

    expect(shellper.created).toHaveLength(2);
    expect(rows()).toHaveLength(2);
  });

  it('a terminal that has just ended still counts against the limit', async () => {
    holder.manager = makeManager(1);
    const shell = await openMachineShell();
    shellper.client(shell.id).emit('exit', { code: 0, signal: null });

    const err = await refusal(openMachineShell());

    expect(err.code).toBe('MAX_SESSIONS');
    expect(shellper.created).toHaveLength(1);
  });

  it('no home directory', async () => {
    process.env.HOME = path.join(root, 'no-such-home');
    process.env.USERPROFILE = process.env.HOME;

    const err = await refusal(openMachineShell());

    expect(err.code).toBe('SHELL_FAILED');
    expect(err.message).toMatch(/^Could not open a shell: the home directory .* is not there$/);
    expect(shellper.created).toEqual([]);
    nothingLeft();
  });

  it('no session processes: refused, never opened as one that dies with Tower', async () => {
    shutdownMachineShells();
    initMachineShells({ log, towerPort: 4321, shellperManager: null, stopTerminal });

    const err = await refusal(openMachineShell());

    expect(err.code).toBe('SHELL_FAILED');
    expect(err.message).toMatch(/^Could not open a shell: /);
    nothingLeft();
  });

  it('the session process cannot be started', async () => {
    shellper.createError = new Error('spawn failed: EACCES');

    const err = await refusal(openMachineShell());

    expect(err.message).toBe('Could not open a shell: spawn failed: EACCES');
    nothingLeft();
  });

  it('the session process ends before it can be read: it is ended, nothing kept', async () => {
    shellper.noInfo = true;

    const err = await refusal(openMachineShell());

    expect(err.message).toBe('Could not open a shell: its session process ended as soon as it started');
    expect(shellper.kills).toEqual([shellper.created[0].sessionId]);
    nothingLeft();
  });

  it('its record cannot be saved: the terminal and the session process are both ended', async () => {
    holder.failSave = true;

    const err = await refusal(openMachineShell());

    expect(err.message).toBe('Could not open a shell: database is locked');
    const id = shellper.created[0].sessionId;
    expect(shellper.kills).toEqual([id]);
    expect(holder.manager.getSession(id)).toBeUndefined();
    nothingLeft();
  });

  it('a shell whose program exits at once is answered, and then is not listed', async () => {
    shellper.exitDuringReplay = true;

    const shell = await openMachineShell();

    expect(shell.name).toBe('Shell 1');
    expect(rows()).toEqual([]);
    expect(await listMachineShells()).toEqual([]);
    expect(shellper.kills).toEqual([]);
  });

  it('its connection lost as it opens, with no exit: the record stays, and it is answered as the list reads it', async () => {
    shellper.lostDuringReplay = true;

    const shell = await openMachineShell();

    // Tower holds its terminal, so it is running, as the list says; not "tries again within 30
    // seconds" while that terminal's close grace has not begun to count.
    expect(shell).toEqual({ id: shell.id, name: 'Shell 1', state: 'running' });
    expect(await listMachineShells()).toEqual([shell]);
    expect(rows()).toHaveLength(1);
    expect(shellper.kills).toEqual([]);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('before Tower has wired the module: STARTING_UP', async () => {
    shutdownMachineShells();

    expect((await refusal(openMachineShell())).code).toBe('STARTING_UP');
    expect((await refusal(listMachineShells())).code).toBe('STARTING_UP');
    expect((await refusal(closeMachineShell('x'))).code).toBe('STARTING_UP');
  });
});

// ---------------------------------------------------------------------------
// Ending, losing the connection, Tower stopping
// ---------------------------------------------------------------------------

describe('Spec 2225 — what ends a machine shell, and what does not', () => {
  it('its program exits: the record goes, and it is not listed', async () => {
    const shell = await openMachineShell();

    shellper.client(shell.id).emit('exit', { code: 0, signal: null });

    expect(rows()).toEqual([]);
    expect(await listMachineShells()).toEqual([]);
    expect(shellper.reconnects).toEqual([]);
  });

  it('a lost connection deletes nothing: unreachable while Tower holds the terminal, then tried again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const shell = await openMachineShell();
    const pid = shellper.pids.get(shell.id)!;
    const pty = holder.manager.getSession(shell.id)!;

    // The connection closes with no exit, and the session manager's recovery gives up on it; the
    // terminal waits out its grace, then reads as exited (code -1).
    const client = shellper.client(shell.id);
    shellper.sessions.delete(shell.id);
    client.emit('close');
    await vi.advanceTimersByTimeAsync(SHELLPER_CLOSE_GRACE_MS + 1);

    expect(pty.status).toBe('exited');
    expect(rows()).toHaveLength(1);
    const [listed] = await listMachineShells();
    expect(listed).toMatchObject({ id: shell.id, state: 'unreachable' });
    expect(listed.reason).toContain(`pid ${pid}`);
    expect(shellper.reconnects).toEqual([]);

    // The terminal manager drops the exited terminal 30 seconds on; the next read reconnects.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(holder.manager.getSession(shell.id)).toBeUndefined();
    expect(await listMachineShells()).toEqual([{ id: shell.id, name: 'Shell 1', state: 'running' }]);
    expect(shellper.reconnects).toEqual([shell.id]);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('Tower stopping deletes nothing, and a later exit event reaches no one', async () => {
    const shell = await openMachineShell();
    const client = shellper.client(shell.id);

    shutdownMachineShells();
    await holder.manager.shutdown();
    client.emit('exit', { code: 0, signal: null });

    expect(rows()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Reconnect at Tower's start
// ---------------------------------------------------------------------------

describe('Spec 2225 — reconnecting recorded shells at Tower\'s start', () => {
  function adoptAll(): Promise<void> {
    return adoptMachineShells(holder.db.prepare("SELECT * FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'shell'").all() as never);
  }

  afterEach(() => {
    // No outcome signals anything: no kill through the session manager, Close or a pid.
    expect(shellper.kills).toEqual([]);
    expect(stopTerminal).not.toHaveBeenCalled();
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('one that answers: its terminal is made with the same id, seeded with its screen, and listed running', async () => {
    insertShellRow('s1', 1);
    insertShellRow('s2', 2, { label: 'logs' });
    holder.alive.add(60_001).add(60_002);

    await adoptAll();

    expect(shellper.reconnects).toEqual(['s1', 's2']);
    expect(holder.manager.getSession('s1')?.status).toBe('running');
    expect(holder.manager.getSession('s1')?.label).toBe('Shell 1');
    expect(holder.manager.getOutput('s1')?.lines.join('\n')).toContain('previous screen');
    expect(await listMachineShells()).toEqual([
      { id: 's1', name: 'Shell 1', state: 'running' },
      { id: 's2', name: 'logs', state: 'running' },
    ]);
    expect(rows()).toHaveLength(2);
    expect(isMachineShellTerminal('s1')).toBe(true);
  });

  it('one whose process is gone: its record goes', async () => {
    insertShellRow('s1', 1);
    shellper.reconnect = 'no-answer';

    await adoptAll();

    expect(rows()).toEqual([]);
    expect(await listMachineShells()).toEqual([]);
  });

  it('one whose process number another process has taken: its record goes, that process untouched', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    holder.reused.add(60_001);
    shellper.reconnect = 'no-answer';

    await adoptAll();

    expect(rows()).toEqual([]);
  });

  it('one that refuses its identity: its record goes', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'refuse';

    await adoptAll();

    expect(rows()).toEqual([]);
  });

  it('one that exited while Tower was stopped: its exit comes with the replay, and its record goes', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'exit-with-replay';

    await adoptAll();

    expect(rows()).toEqual([]);
    expect(holder.manager.getSession('s1')).toBeUndefined();
    expect(await listMachineShells()).toEqual([]);
  });

  it('one whose connection is lost again during its replay, with no exit: kept, unreachable, no terminal made', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'lost-during-replay';

    await adoptAll();

    expect(rows()).toHaveLength(1);
    expect(holder.manager.getSession('s1')).toBeUndefined();
    expect(await listMachineShells()).toEqual([{
      id: 's1',
      name: 'Shell 1',
      state: 'unreachable',
      reason: 'Tower lost its connection to its session process (pid 60001) and tries again within 30 seconds',
    }]);
    expect(shellper.reconnects).toEqual(['s1']);
  });

  it('a record with no session process is removed', async () => {
    insertShellRow('s1', 1, { pid: null, socket: null });

    await adoptAll();

    expect(rows()).toEqual([]);
    expect(shellper.reconnects).toEqual([]);
  });

  it('one alive but unreachable is kept, unreachable with a reason naming its process, tried again only after 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'no-answer';

    await adoptAll();

    expect(rows()).toHaveLength(1);
    const [listed] = await listMachineShells();
    expect(listed).toMatchObject({ id: 's1', name: 'Shell 1', state: 'unreachable' });
    expect(listed.reason).toContain('pid 60001');
    expect(shellper.reconnects).toEqual(['s1']);

    vi.setSystemTime(Date.now() + MACHINE_SHELL_RETRY_MS - 1);
    await listMachineShells();
    expect(shellper.reconnects).toEqual(['s1']);

    vi.setSystemTime(Date.now() + 2);
    shellper.reconnect = 'answer';
    expect(await listMachineShells()).toEqual([{ id: 's1', name: 'Shell 1', state: 'running' }]);
    expect(shellper.reconnects).toEqual(['s1', 's1']);
  });

  it('one row\'s failure does not stop the others', async () => {
    insertShellRow('s1', 1);
    insertShellRow('s2', 2);
    holder.alive.add(60_001).add(60_002);
    shellper.throwFor.add('s1');

    await adoptAll();

    expect(log).toHaveBeenCalledWith('ERROR', expect.stringContaining('Machine shell row s1: reconnect failed'));
    expect(holder.manager.getSession('s2')?.status).toBe('running');
    expect(rows()).toHaveLength(2);
  });

  it('at Tower\'s terminal limit, one that answers is kept, unreachable with the reason', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    holder.manager = makeManager(1);
    holder.manager.createSessionRaw({ label: 'workspace shell', cwd: root });

    await adoptAll();

    expect(rows()).toHaveLength(1);
    const [listed] = await listMachineShells();
    expect(listed).toMatchObject({ id: 's1', state: 'unreachable' });
    expect(listed.reason).toMatch(/Maximum 1 sessions/);
  });

  it('the session manager still holding a connection Tower has no terminal for: that connection is taken', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.sessions.set('s1', fakeClient());

    await adoptAll();

    expect(shellper.reconnects).toEqual([]);
    expect(await listMachineShells()).toEqual([{ id: 's1', name: 'Shell 1', state: 'running' }]);
  });
});

// ---------------------------------------------------------------------------
// Close
// ---------------------------------------------------------------------------

describe('Spec 2225 — closing a machine shell', () => {
  it('ends it through its connection and removes its record', async () => {
    const shell = await openMachineShell();

    await closeMachineShell(shell.id);

    expect(stopTerminal).toHaveBeenCalledWith(shell.id);
    expect(rows()).toEqual([]);
    expect(await listMachineShells()).toEqual([]);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('closed twice, or closed elsewhere first: NOT_FOUND the second time', async () => {
    const shell = await openMachineShell();
    await closeMachineShell(shell.id);

    expect((await refusal(closeMachineShell(shell.id))).code).toBe('NOT_FOUND');
  });

  it('the Machine Manager\'s id, a workspace shell\'s or an unknown one is NOT_FOUND, and nothing is stopped', async () => {
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, label) VALUES ('mm', NULL, 'machine-manager', 'Machine Manager')").run();
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, role_id, label) VALUES ('ws', '/w', 'shell', 'shell-1', 'Shell 1')").run();

    for (const id of ['mm', 'ws', 'nope']) {
      expect((await refusal(closeMachineShell(id))).code).toBe('NOT_FOUND');
    }
    expect(stopTerminal).not.toHaveBeenCalled();
    expect(isMachineShellRow('mm')).toBe(false);
    expect(isMachineShellRow('ws')).toBe(false);
  });

  it('its session process outlives the kill: SHELL_FAILED naming it, and it stays listed', async () => {
    const shell = await openMachineShell();
    stopTerminal.mockResolvedValueOnce({ found: true, notEndedPid: 1234 });

    const err = await refusal(closeMachineShell(shell.id));

    expect(err.code).toBe('SHELL_FAILED');
    expect(err.message).toBe('Could not close Shell 1: its session process (pid 1234) did not end');
    expect(rows()).toHaveLength(1);
  });

  it('its exit, heard while it is being closed, is Close\'s to record', async () => {
    const shell = await openMachineShell();
    const client = shellper.client(shell.id);
    stopTerminal.mockImplementationOnce(async () => {
      client.emit('exit', { code: 143, signal: null });
      return { found: true, notEndedPid: 1234 };
    });

    await refusal(closeMachineShell(shell.id));

    expect(rows()).toHaveLength(1);
  });

  it('one Tower holds no terminal for is reconnected once; unreachable, it is refused and nothing is signalled', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'no-answer';

    const err = await refusal(closeMachineShell('s1'));

    expect(err.code).toBe('UNREACHABLE');
    expect(err.message).toContain('pid 60001');
    expect(shellper.reconnects).toEqual(['s1']);
    expect(stopTerminal).not.toHaveBeenCalled();
    expect(killSpy).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(1);
  });

  it('one Tower holds no terminal for, which answers: reconnected, then closed', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);

    await closeMachineShell('s1');

    expect(stopTerminal).toHaveBeenCalledWith('s1');
    expect(rows()).toEqual([]);
  });

  it('one Tower holds no terminal for, whose process is gone: NOT_FOUND, its record gone', async () => {
    insertShellRow('s1', 1);
    shellper.reconnect = 'no-answer';

    expect((await refusal(closeMachineShell('s1'))).code).toBe('NOT_FOUND');
    expect(rows()).toEqual([]);
  });

  it('one Tower holds no terminal for, whose program had exited: its exit comes with the replay; NOT_FOUND, its record gone', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'exit-with-replay';

    expect((await refusal(closeMachineShell('s1'))).code).toBe('NOT_FOUND');
    expect(stopTerminal).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('one Tower holds no terminal for, whose connection is lost again during its replay: UNREACHABLE, its record kept, nothing signalled', async () => {
    insertShellRow('s1', 1);
    holder.alive.add(60_001);
    shellper.reconnect = 'lost-during-replay';

    const err = await refusal(closeMachineShell('s1'));

    expect(err.code).toBe('UNREACHABLE');
    expect(err.message).toContain('pid 60001');
    expect(stopTerminal).not.toHaveBeenCalled();
    expect(killSpy).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(1);
  });

  it('a shell being closed is left out of the list read meanwhile', async () => {
    const one = await openMachineShell();
    const two = await openMachineShell();
    let release!: () => void;
    stopTerminal.mockImplementationOnce(async (id: string) => {
      await new Promise<void>((resolve) => { release = resolve; });
      await shellper.killSession(id);
      await holder.manager.killSession(id);
      return { found: true, notEndedPid: null };
    });

    const closing = closeMachineShell(one.id);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect((await listMachineShells()).map((shell) => shell.id)).toEqual([two.id]);
    release();
    await closing;
    expect((await listMachineShells()).map((shell) => shell.id)).toEqual([two.id]);
  });
});

// ---------------------------------------------------------------------------
// Rename
// ---------------------------------------------------------------------------

describe('Spec 2225 — renaming a machine shell', () => {
  it('renames it, keeping its number, in its record and its terminal', async () => {
    const shell = await openMachineShell();

    expect(await renameMachineShell(shell.id, 'build')).toBe('build');

    expect(rows()[0]).toMatchObject({ role_id: 'shell-1', label: 'build' });
    expect(holder.manager.getSession(shell.id)?.label).toBe('build');
    expect(await listMachineShells()).toEqual([{ id: shell.id, name: 'build', state: 'running' }]);
  });

  it('a name another machine shell has gets "-1", then "-2"; a workspace shell\'s name does not count', async () => {
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, role_id, label) VALUES ('ws', '/w', 'shell', 'shell-1', 'logs-9')").run();
    const one = await openMachineShell();
    const two = await openMachineShell();
    const three = await openMachineShell();
    await renameMachineShell(one.id, 'logs');

    expect(await renameMachineShell(two.id, 'logs')).toBe('logs-1');
    expect(await renameMachineShell(three.id, 'logs')).toBe('logs-2');
    expect(await renameMachineShell(one.id, 'logs')).toBe('logs');
    expect(await renameMachineShell(one.id, 'logs-9')).toBe('logs-9');
  });

  it('two renames at once get different names', async () => {
    const one = await openMachineShell();
    const two = await openMachineShell();

    const names = await Promise.all([renameMachineShell(one.id, 'x'), renameMachineShell(two.id, 'x')]);

    expect(names.sort()).toEqual(['x', 'x-1']);
  });

  it('an id that is not a machine shell\'s is NOT_FOUND', async () => {
    expect((await refusal(renameMachineShell('nope', 'x'))).code).toBe('NOT_FOUND');
  });
});
