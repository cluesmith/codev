/**
 * Issue #2252: the Machine Manager's record follows the conversation it is in.
 *
 * - A reconnect never replaces the record's conversation with a minted one. A record naming a
 *   conversation with no transcript takes the one transcript written since its shellper started
 *   (the conversation its harness moved to while Tower was not told); with none it is kept; with
 *   several it is kept and the conversation is undetermined. The restart options resume what the
 *   record ends up naming.
 * - A report naming another conversation (a `/clear` while running) is recorded, so a restart
 *   resumes it.
 * - A start that resumes a conversation another process holds waits for it, bounded, and fails
 *   saying so rather than mint over it.
 *
 * In-process, with the shellper and terminal managers as fakes, a scratch global.db schema, and a
 * scratch HOME holding the transcripts. The holders are short-lived node processes this test starts,
 * whose arguments name the conversation as a harness's would.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  rolePath: '',
  manager: null as unknown as Record<string, ReturnType<typeof import('vitest').vi.fn>>,
  /** How many reads of the process table fail next, as a timed-out census would. */
  censusFailures: 0,
  /** Lines the process table reads besides the real ones (fixtures: no process behind them is touched). */
  extraEntries: [] as { pid: number; cmdline: string; program: string }[],
  /** The options of each read of the process table. */
  censusReads: [] as unknown[],
  /** The shared reap meets a target that outlives SIGKILL (its signals stubbed: nothing is signalled). */
  reapSurvives: false,
  reapKills: [] as [number, string][],
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

vi.mock('../utils/roles.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/roles.js')>();
  return { ...actual, findMachineManagerRolePath: () => ({ path: holder.rolePath, source: 'bundled' as const }) };
});

vi.mock('../servers/architect-session-holder.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/architect-session-holder.js')>();
  return {
    ...actual,
    listProcessEntries: (...args: Parameters<typeof actual.listProcessEntries>) => {
      holder.censusReads.push(args[0]);
      if (holder.censusFailures > 0) {
        holder.censusFailures -= 1;
        return Promise.reject(new Error('the census timed out'));
      }
      return actual.listProcessEntries(...args).then((entries) => [...entries, ...holder.extraEntries]);
    },
    reconcileArchitectSessionHolder: (opts: Parameters<typeof actual.reconcileArchitectSessionHolder>[0]) => actual.reconcileArchitectSessionHolder(
      holder.reapSurvives
        ? {
          ...opts,
          reap: (pids: number[]) => actual.reapShellpers(pids, {
            kill: (pid, signal) => { holder.reapKills.push([pid, signal]); },
            isAlive: () => true,
            wait: async () => {},
          }),
        }
        : opts,
    ),
  };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return { ...actual, getTerminalManager: () => holder.manager };
});

const {
  initMachineManager, shutdownMachineManager, startMachineManager, machineManagerAction, adoptMachineManagerSessions,
  getMachineManagerStatus, describeHolder, conversationHeldWords, CONVERSATION_UNREADABLE_WORDS,
} = await import('../servers/machine-manager.js');
const { machineManagerAgentState } = await import('../servers/agent-state/machine-scope.js');
const { machineManagerPresence } = await import('../servers/machine-manager-presence.js');
const { getMachineManagerRecord, setMachineManagerRecord } = await import('../state.js');
const { encodeClaudeProjectDir } = await import('../utils/claude-session-discovery.js');
const { machineConversationAgent } = await import('../servers/conversation/tower.js');
const { currentSessionId, findSessionRecord } = await import('../servers/conversation/session-record.js');
const { createConversationCounters } = await import('../servers/conversation/counters.js');
const { posixProcess } = await import('../../terminal/__tests__/census-fixtures.js');

const STALE = '22520000-0000-4000-8000-00000000000b';
const LIVE = '22520000-0000-4000-8000-00000000000c';
const OTHER = '22520000-0000-4000-8000-00000000000d';
const OLD = '22520000-0000-4000-8000-00000000000a';

let root: string;
let mmHome: string;
let savedEnv: Record<string, string | undefined>;
let shellper: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
/** The start's wait for a held conversation, shortened or lengthened per test. */
let holderWait: { boundMs: number; pollMs: number };
let holders: ChildProcess[];
const log = vi.fn();

/** A transcript of `sessionId` in the Machine Manager's home's project folder, last written at `mtime`. */
function writeTranscript(sessionId: string, mtime?: Date): void {
  const dir = path.join(process.env.HOME!, '.claude', 'projects', encodeClaudeProjectDir(mmHome));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(file, `{"sessionId":"${sessionId}"}\n`);
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

/** The Machine Manager's terminal row, as the startup reconcile hands it over, its shellper started at `startTime`. */
function row(startTime: number): never {
  return {
    id: 'mm-reconnected', workspace_path: null, type: 'machine-manager', role_id: null, pid: 1, label: 'Machine Manager',
    shellper_socket: '/var/run/codev/mm-2252.sock', shellper_pid: 424_252, shellper_start_time: startTime,
    shellper_session_id: 's', shellper_secret: 'k', cwd: null, command: process.execPath,
    created_at: '2026-12-13T00:00:00.000Z',
  } as never;
}

/** Every write to the record refused from here on, as a full or read-only disk would refuse it. */
function refuseRecordWrites(): void {
  holder.db.exec(`
    CREATE TRIGGER refuse_mm_insert BEFORE INSERT ON machine_manager BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;
    CREATE TRIGGER refuse_mm_update BEFORE UPDATE ON machine_manager BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;
  `);
}

/** The restart options the `n`th reconnect (0-based) handed the shellper manager. */
function reconnectRestart(n = 0): { args: string[]; crashRelaunch: { next: () => { args: string[] } | null } } {
  return shellper.reconnectSession.mock.calls[n][4];
}

/** The arguments of the `n`th launch (1-based) the shellper manager was asked for. */
function launchArgs(n: number): string[] {
  return (shellper.createSession.mock.calls[n - 1][0] as { args: string[] }).args;
}

/** A report from the Machine Manager's harness, naming the conversation it is in now. */
function report(sessionId: string): void {
  expect(machineManagerAgentState().apply({ agent: { kind: 'machine-manager' }, sessionId, event: 'session-started', at: Date.now() })).toBe('changed');
}

/** A process holding `sessionId` as a harness would (its arguments name it), alive for `script`'s life. */
function startHolder(sessionId: string, script: string, extra: string[] = []): ChildProcess {
  const child = spawn(process.execPath, ['-e', script, '--', '--resume', sessionId, ...extra], { stdio: 'ignore' });
  holders.push(child);
  return child;
}

function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('exit', () => resolve()));
}

function logged(): string {
  return log.mock.calls.map((call) => call.join(' ')).join('\n');
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2252-')));
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
  holder.rolePath = path.join(root, 'machine-manager.md');
  fs.writeFileSync(holder.rolePath, 'ROLE');
  const agentFarmDir = path.join(root, 'agent-farm');
  mmHome = path.join(agentFarmDir, 'site-manager');
  const pty = {
    attachShellper: vi.fn(),
    on: vi.fn(),
    restartOnExit: false,
    command: process.execPath,
    launchArgs: [] as string[],
    cwd: mmHome,
  };
  holder.manager = {
    createSessionRaw: vi.fn((opts: { id?: string }) => ({ id: opts.id ?? 'mm-terminal' })),
    getSession: vi.fn(() => pty),
    killSession: vi.fn(() => true),
    listSessions: vi.fn(() => []),
  };
  let nextPid = 600_000;
  shellper = Object.assign(new EventEmitter(), {
    createSession: vi.fn(async () => ({ waitForReplay: async () => Buffer.alloc(0) })),
    getSessionInfo: vi.fn(() => ({ pid: ++nextPid, startTime: Date.now(), socketPath: `/var/run/codev/mm-${nextPid}.sock`, shellperSessionId: 's', secret: 'k' })),
    killSession: vi.fn(async () => {}),
    reconnectSession: vi.fn(async () => ({ waitForReplay: async () => Buffer.alloc(0) })),
  });
  holders = [];
  holder.censusFailures = 0;
  holder.extraEntries = [];
  holder.censusReads = [];
  holder.reapSurvives = false;
  holder.reapKills = [];
  holderWait = { boundMs: 20_000, pollMs: 100 };
  savedEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEV_TOWER_MACHINE_MANAGER: process.env.CODEV_TOWER_MACHINE_MANAGER,
    CODEV_TOWER_MACHINE_MANAGER_COMMAND: process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND,
    CODEV_SKIP_RESUME: process.env.CODEV_SKIP_RESUME,
  };
  delete process.env.CODEV_SKIP_RESUME;
  // The conversation store is found under os.homedir(): HOME on POSIX, USERPROFILE on Windows.
  process.env.HOME = path.join(root, 'home');
  process.env.USERPROFILE = process.env.HOME;
  delete process.env.CODEV_TOWER_MACHINE_MANAGER;
  // An absolute command that exists, so the PATH check passes; nothing is ever run. Claude's harness.
  process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = process.execPath;
  log.mockReset();
  initMachineManager({ log, shellperManager: shellper as never, agentFarmDir, conversationHolderWait: holderWait });
});

afterEach(async () => {
  shutdownMachineManager();
  for (const child of holders) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited(child);
    }
  }
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  holder.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Issue #2252 — a reconnect keeps or regains the conversation the Machine Manager is in', () => {
  // Its shellper started a minute ago; a transcript written before then is an earlier run's.
  const started = () => Date.now() - 60_000;

  it('the record names a conversation with no transcript, and one was written since it started: the record takes it, nothing is minted, and a restart resumes it', async () => {
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    writeTranscript(OLD, new Date(since - 3_600_000));
    writeTranscript(LIVE);

    await adoptMachineManagerSessions([row(since)]);

    expect(getMachineManagerStatus().state).toBe('running');
    expect(getMachineManagerRecord()).toEqual({ sessionId: LIVE, harness: 'claude' });
    const restart = reconnectRestart();
    expect(restart.args.slice(0, 2)).toEqual(['--resume', LIVE]);
    expect(restart.crashRelaunch.next()!.args.slice(0, 2)).toEqual(['--resume', LIVE]);
    expect(machineManagerPresence()!.conversationUndetermined!()).toBe(false);

    // The conversation view reads the session the record names, and finds its record.
    machineConversationAgent().forget();
    const agent = machineConversationAgent().agentOfTerminal('mm-reconnected')!;
    const store = machineManagerAgentState().store;
    expect(currentSessionId(agent, store)).toBe(LIVE);
    expect(findSessionRecord(agent, LIVE, store, path.join(process.env.HOME!, '.claude'), createConversationCounters())).not.toBeNull();

    // A person's Restart resumes it too.
    const result = await machineManagerAction('restart');
    expect(result.machineManager.state).not.toBe('failed');
    expect(launchArgs(1).slice(0, 2)).toEqual(['--resume', LIVE]);
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
  });

  it('several written since it started: the record is kept, nothing is minted, and the conversation is undetermined until a report names it', async () => {
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    writeTranscript(LIVE);
    writeTranscript(OTHER);

    await adoptMachineManagerSessions([row(since)]);

    expect(getMachineManagerRecord()).toEqual({ sessionId: STALE, harness: 'claude' });
    expect(reconnectRestart().args.slice(0, 2)).toEqual(['--session-id', STALE]);
    expect(machineManagerPresence()!.conversationUndetermined!()).toBe(true);

    report(LIVE);
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
    expect(machineManagerPresence()!.conversationUndetermined!()).toBe(false);
  });

  it('none written since it started: the record is kept, and nothing is minted', async () => {
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    writeTranscript(OLD, new Date(since - 3_600_000));

    await adoptMachineManagerSessions([row(since)]);

    expect(getMachineManagerRecord()).toEqual({ sessionId: STALE, harness: 'claude' });
    expect(reconnectRestart().args.slice(0, 2)).toEqual(['--session-id', STALE]);
    expect(machineManagerPresence()!.conversationUndetermined!()).toBe(false);
  });

  it('a project folder that cannot be listed is not "none written": the record is kept, and the conversation is undetermined, said in the log', async () => {
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    // A file where the Machine Manager's project folder should be: listing it fails (ENOTDIR).
    const dir = path.join(process.env.HOME!, '.claude', 'projects', encodeClaudeProjectDir(mmHome));
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, 'not a folder');

    await adoptMachineManagerSessions([row(since)]);

    expect(getMachineManagerStatus().state).toBe('running');
    expect(getMachineManagerRecord()).toEqual({ sessionId: STALE, harness: 'claude' });
    expect(reconnectRestart().args.slice(0, 2)).toEqual(['--session-id', STALE]);
    expect(machineManagerPresence()!.conversationUndetermined!()).toBe(true);
    expect(logged()).toMatch(/conversations could not be listed, so the one it is in is not known/);
  });

  it('the one written since cannot be recorded: the record is as it was, and the conversation is undetermined, said in the log', async () => {
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    writeTranscript(LIVE);
    refuseRecordWrites();

    await adoptMachineManagerSessions([row(since)]);

    expect(getMachineManagerStatus().state).toBe('running');
    expect(getMachineManagerRecord()).toEqual({ sessionId: STALE, harness: 'claude' });
    expect(machineManagerPresence()!.conversationUndetermined!()).toBe(true);
    expect(logged()).toMatch(/Failed to persist the Machine Manager's session id: the disk is full/);
    expect(logged()).not.toMatch(/it is in .*, recorded/);
  });

  it('a row whose shellper is gone, or that answers as another process, never rewrites the record', async () => {
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    writeTranscript(LIVE);

    shellper.reconnectSession.mockResolvedValueOnce(null);
    await adoptMachineManagerSessions([row(since)]);
    expect(getMachineManagerStatus().state).not.toBe('running');
    expect(getMachineManagerRecord()).toEqual({ sessionId: STALE, harness: 'claude' });

    shellper.reconnectSession.mockResolvedValueOnce({ identityRefused: true, reason: 'not the recorded shellper' });
    await adoptMachineManagerSessions([row(since)]);
    expect(getMachineManagerStatus().state).not.toBe('running');
    expect(getMachineManagerRecord()).toEqual({ sessionId: STALE, harness: 'claude' });
    expect(logged()).not.toMatch(/it is in .*, recorded/);
  });

  it('a record with no conversation: the fresh one its restart options start is recorded only once the shellper has answered', async () => {
    const since = started();
    expect(getMachineManagerRecord()?.sessionId ?? null).toBeNull();

    shellper.reconnectSession.mockResolvedValueOnce(null);
    await adoptMachineManagerSessions([row(since)]);
    shellper.reconnectSession.mockResolvedValueOnce({ identityRefused: true, reason: 'not the recorded shellper' });
    await adoptMachineManagerSessions([row(since)]);
    expect(getMachineManagerRecord()?.sessionId ?? null).toBeNull();

    await adoptMachineManagerSessions([row(since)]);
    expect(getMachineManagerStatus().state).toBe('running');
    const [flag, fresh] = reconnectRestart(2).args;
    expect(flag).toBe('--session-id');
    expect(getMachineManagerRecord()).toEqual({ sessionId: fresh, harness: 'claude' });
  });

  it('CODEV_SKIP_RESUME: a reconnect starts the next run in a new conversation, not the recorded one', async () => {
    process.env.CODEV_SKIP_RESUME = '1';
    const since = started();
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });

    await adoptMachineManagerSessions([row(since)]);

    const [flag, minted] = reconnectRestart().args;
    expect(flag).toBe('--session-id');
    expect([STALE, LIVE]).not.toContain(minted);
    expect(getMachineManagerRecord()).toEqual({ sessionId: minted, harness: 'claude' });
  });

  it('CODEV_SKIP_RESUME: a report from the harness still in the skipped conversation does not put it back, so a crash starts the new one', async () => {
    process.env.CODEV_SKIP_RESUME = '1';
    setMachineManagerRecord({ sessionId: LIVE, harness: 'claude' });
    writeTranscript(LIVE);

    await adoptMachineManagerSessions([row(started())]);
    const [, minted] = reconnectRestart().args;
    expect(minted).not.toBe(LIVE);
    expect(getMachineManagerRecord()).toEqual({ sessionId: minted, harness: 'claude' });

    // The running harness reports the conversation the hatch skipped.
    report(LIVE);
    expect(getMachineManagerRecord()).toEqual({ sessionId: minted, harness: 'claude' });
    // It crashes: the relaunch does not resume the skipped conversation (the new one has no
    // transcript yet, so the shellper runs the restart options' launch, which starts it).
    expect(reconnectRestart().crashRelaunch.next()).toBeNull();
  });

  it('a harness with no conversations to resume: the reconnect clears an id an earlier harness recorded, as it always has', async () => {
    fs.mkdirSync(path.join(process.env.HOME!, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(process.env.HOME!, '.codev', 'config.json'), JSON.stringify({ shell: { machineManagerHarness: 'codex' } }));
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });

    await adoptMachineManagerSessions([row(started())]);

    expect(getMachineManagerRecord()).toEqual({ sessionId: null, harness: 'codex' });
  });
});

describe('Issue #2252 — the record follows the conversation a report names', () => {
  it('a report whose conversation cannot be recorded: the record is as it was, and the log says so, not that it was recorded', async () => {
    await startMachineManager();
    const before = getMachineManagerRecord()!.sessionId;
    expect(before).not.toBe(LIVE);
    refuseRecordWrites();

    report(LIVE);

    expect(getMachineManagerRecord()!.sessionId).toBe(before);
    expect(logged()).toMatch(/Could not record the Machine Manager's conversation 22520000…: the disk is full/);
    expect(logged()).not.toMatch(/in conversation 22520000… now; recorded/);
  });

  it('a session change while running (a /clear): the record takes it, and a restart resumes it', async () => {
    await startMachineManager();
    const first = getMachineManagerRecord()!.sessionId!;
    expect(launchArgs(1).slice(0, 2)).toEqual(['--session-id', first]);

    writeTranscript(LIVE);
    report(LIVE);
    expect(getMachineManagerRecord()).toEqual({ sessionId: LIVE, harness: 'claude' });

    await machineManagerAction('restart');
    expect(launchArgs(2).slice(0, 2)).toEqual(['--resume', LIVE]);
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
  });
});

describe('Issue #2252 — a start never mints over a conversation another process holds', () => {
  beforeEach(() => {
    setMachineManagerRecord({ sessionId: LIVE, harness: 'claude' });
    writeTranscript(LIVE);
  });

  it('a Restart while what it stopped still holds the conversation: the start waits for it to let go, then resumes it', async () => {
    await startMachineManager();
    expect(launchArgs(1).slice(0, 2)).toEqual(['--resume', LIVE]);

    // It lets go once the start has said it is held, however long the process table took to read.
    const stopped = startHolder(LIVE, 'setInterval(() => {}, 1000)');
    log.mockImplementation((_level: string, line: string) => {
      if (line.includes(`is held by pid ${stopped.pid}`)) stopped.kill();
    });
    const result = await machineManagerAction('restart');

    expect(result.machineManager.state).not.toBe('failed');
    expect(launchArgs(2).slice(0, 2)).toEqual(['--resume', LIVE]);
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
    expect(logged()).toMatch(new RegExp(`is held by pid ${stopped.pid}(?: \\(node\\))?; waiting up to 20 s`));
    // Each read of the table is fresh: Windows' census would otherwise serve one from before the stop.
    expect(holder.censusReads.length).toBeGreaterThan(0);
    expect(holder.censusReads.every((read) => (read as { fresh?: boolean } | undefined)?.fresh === true)).toBe(true);
  }, 60_000); // three reads of the process table, each up to 10 s on Windows

  it('a process table that cannot be read at first: the start tries again within the bound, and resumes once it reads', async () => {
    holder.censusFailures = 2;

    await startMachineManager();

    expect(getMachineManagerStatus().state).not.toBe('failed');
    expect(launchArgs(1).slice(0, 2)).toEqual(['--resume', LIVE]);
    expect(logged()).toMatch(/could not be read \(the census timed out\); trying again for up to 20 s/);
  });

  it('a process table never read within the bound: the start fails, keeping the conversation; a new conversation still starts', async () => {
    holderWait.boundMs = 500;
    holder.censusFailures = Number.POSITIVE_INFINITY;

    await startMachineManager();

    const status = getMachineManagerStatus();
    expect(status.state).toBe('failed');
    expect(status.reason).toBe(CONVERSATION_UNREADABLE_WORDS);
    expect(shellper.createSession).not.toHaveBeenCalled();
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);

    // The way on: a new conversation resumes nothing, so it starts; its check for our own
    // superseded shellper still runs, and its unreadable table is said, not taken as a holder.
    log.mockClear();
    const result = await machineManagerAction('start', { newConversation: true });
    expect(result.machineManager.state).not.toBe('failed');
    const [flag, fresh] = launchArgs(1);
    expect(flag).toBe('--session-id');
    expect(fresh).not.toBe(LIVE);
    expect(logged()).toMatch(/session-holder check skipped: the census timed out/);
  });

  // POSIX `ps` lines: the shellper identity reads a fixture as POSIX only on a POSIX host.
  it.skipIf(process.platform === 'win32')('an earlier Machine Manager of ours that cannot be stopped fails a start that resumes nothing too: never two', async () => {
    // Our own superseded shellper holds the conversation, beside a foreign holder that keeps the
    // shared reconcile from reaping it. Fixtures only: pids no process of this run has.
    const config = { command: 'claude', args: ['--session-id', LIVE], cwd: mmHome, env: { CODEV_MACHINE_MANAGER: '1', PATH: '/usr/bin' }, socketPath: '/var/run/codev/s.sock' };
    holder.extraEntries = [
      { pid: 999_991, ...posixProcess(`/usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify(config)}`) },
      { pid: 999_992, ...posixProcess(`/usr/bin/claude --resume ${LIVE}`) },
    ];

    const result = await machineManagerAction('start', { newConversation: true });

    expect(result.machineManager.state).toBe('failed');
    expect(result.machineManager.reason).toBe(
      'an earlier Machine Manager is still running in pid 999991 (node) and could not be stopped, so another was not started.\nEnd that process, then start it again',
    );
    expect(shellper.createSession).not.toHaveBeenCalled();
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
  });

  // POSIX `ps` lines, as above.
  it.skipIf(process.platform === 'win32')('an earlier Machine Manager of ours still alive after SIGKILL is not taken as stopped: a start refuses, resuming or in a new conversation', async () => {
    // Only our own superseded shellper holds the conversation, and it outlives the shared reap.
    const config = { command: 'claude', args: ['--resume', LIVE], cwd: mmHome, env: { CODEV_MACHINE_MANAGER: '1', PATH: '/usr/bin' }, socketPath: '/var/run/codev/s.sock' };
    holder.extraEntries = [
      { pid: 999_991, ...posixProcess(`/usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify(config)}`) },
    ];
    holder.reapSurvives = true;
    const words =
      'an earlier Machine Manager is still running in pid 999991 (node) and could not be stopped, so another was not started.\nEnd that process, then start it again';

    await startMachineManager();
    expect(getMachineManagerStatus().state).toBe('failed');
    expect(getMachineManagerStatus().reason).toBe(words);
    expect(holder.reapKills).toContainEqual([999_991, 'SIGKILL']);

    const fresh = await machineManagerAction('start', { newConversation: true });
    expect(fresh.machineManager.state).toBe('failed');
    expect(fresh.machineManager.reason).toBe(words);
    expect(shellper.createSession).not.toHaveBeenCalled();
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
  });

  it('a holder still there at the bound: the start fails saying so, the record keeps the conversation, the holder is untouched', async () => {
    holderWait.boundMs = 1_000;
    const other = startHolder(LIVE, 'setInterval(() => {}, 1000)');

    await startMachineManager();

    const status = getMachineManagerStatus();
    expect(status.state).toBe('failed');
    // It names the holder (its pid, and its program where the kernel names it), says the conversation was kept, and the ways on.
    expect(status.reason).toMatch(new RegExp(`^its conversation is open in pid ${other.pid}(?: \\(node\\))?, so it was kept and not started\\.\\nEnd that process, or run \`afx manager start --new-conversation\`$`));
    expect(shellper.createSession).not.toHaveBeenCalled();
    expect(getMachineManagerRecord()!.sessionId).toBe(LIVE);
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();

    // Once it lets go, a start resumes the conversation.
    other.kill();
    await exited(other);
    await machineManagerAction('start');
    expect(launchArgs(1).slice(0, 2)).toEqual(['--resume', LIVE]);
  });

  it('the way on while it is still held: a start in a new conversation records the new one and leaves the holder alone', async () => {
    holderWait.boundMs = 500;
    const other = startHolder(LIVE, 'setInterval(() => {}, 1000)');
    await startMachineManager();
    expect(getMachineManagerStatus().state).toBe('failed');

    const result = await machineManagerAction('start', { newConversation: true });

    expect(result.changed).toBe(true);
    expect(result.machineManager.state).not.toBe('failed');
    const args = launchArgs(1);
    expect(args[0]).toBe('--session-id');
    expect(args[1]).not.toBe(LIVE);
    expect(getMachineManagerRecord()).toEqual({ sessionId: args[1], harness: 'claude' });
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();
    // The conversation before is left on disk.
    expect(fs.existsSync(path.join(process.env.HOME!, '.claude', 'projects', encodeClaudeProjectDir(mmHome), `${LIVE}.jsonl`))).toBe(true);
  });

  it('a restart in a new conversation on a live one: the new conversation, not a resume', async () => {
    await startMachineManager();
    expect(launchArgs(1).slice(0, 2)).toEqual(['--resume', LIVE]);

    await machineManagerAction('restart', { newConversation: true });

    expect(launchArgs(2)[0]).toBe('--session-id');
    expect(launchArgs(2)[1]).not.toBe(LIVE);
    expect(getMachineManagerRecord()!.sessionId).toBe(launchArgs(2)[1]);
  });

  it('a start that would not resume (the conversation has no transcript) does not wait for a holder', async () => {
    setMachineManagerRecord({ sessionId: STALE, harness: 'claude' });
    startHolder(STALE, 'setInterval(() => {}, 1000)');

    await startMachineManager();

    // A new conversation of its own: the id another process names is never launched again.
    expect(getMachineManagerStatus().state).not.toBe('failed');
    const [flag, minted] = launchArgs(1);
    expect(flag).toBe('--session-id');
    expect(minted).not.toBe(STALE);
    expect(getMachineManagerRecord()!.sessionId).toBe(minted);
    expect(logged()).not.toContain('waiting up to');
  });
});

describe('Issue #2252 — the words for a held conversation', () => {
  it('a holder is its pid and the program the kernel names, never its command line: a token or prompt text stays out', () => {
    const secret = 'sk-ant-api03-PRIVATE-0123456789';
    // argv[0] is whatever the process was given: here, the secret itself.
    const entry = { pid: 4242, program: 'claude', cmdline: `${secret} --resume ${LIVE} --api-key ${secret} --append-system-prompt "my private notes"` };
    expect(describeHolder(entry)).toBe('pid 4242 (claude)');
    expect(conversationHeldWords([entry])).not.toContain(secret);
    expect(conversationHeldWords([entry])).not.toContain('private notes');
    // The census did not read the program (Windows; Linux, for a process that is not a shellper): the pid alone.
    expect(describeHolder({ pid: 7, cmdline: `${secret} --resume ${LIVE}` } as never)).toBe('pid 7');
  });

  it('several holders are each named, and the way on is the same', () => {
    expect(conversationHeldWords([{ pid: 1, program: 'claude' }, { pid: 2, program: 'claude' }]))
      .toBe('its conversation is open in pid 1 (claude) and pid 2 (claude), so it was kept and not started.\nEnd those processes, or run `afx manager start --new-conversation`');
    expect(conversationHeldWords([{ pid: 1, program: 'claude' }, { pid: 2 }, { pid: 3, program: 'node' }]))
      .toMatch(/^its conversation is open in pid 1 \(claude\), pid 2 and pid 3 \(node\), so it was kept/);
  });
});
