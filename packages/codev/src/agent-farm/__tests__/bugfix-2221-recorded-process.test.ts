/**
 * Issue #2221: Tower's reconcile signals a recorded process id only when the process running
 * under it matches what the row recorded: a shellper's program, socket and start time, or a
 * terminal's own process's start time.
 *
 * Real processes, all started here, against real rows: a recorded shellper is a `node` running a
 * script named as a shellper's is, and an unrelated process is a plain `node`. Every signal the
 * reconcile sends is recorded; the suite's guard (`vitest-signal-guard.ts`) stops one that would
 * reach anything else.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbTerminalSession } from '../servers/tower-types.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database, unreadableTable: false }));

vi.mock('../db/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/index.js')>()),
  getGlobalDb: () => holder.db,
}));

vi.mock('../../lib/platform/processes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/platform/processes.js')>();
  return {
    ...actual,
    processes: () => (holder.unreadableTable
      ? { ...actual.processes(), strictCensus: () => Promise.reject(new Error('ps timed out')) }
      : actual.processes()),
  };
});

const { initTerminals, shutdownTerminals, getTerminalManager, getWorkspaceTerminals, getWorkspaceTerminalsEntry, reconcileTerminalSessions, saveTerminalSession } = await import('../servers/tower-terminals.js');
const { signalRecordedProcess } = await import('../servers/recorded-process.js');
const { processes } = await import('../../lib/platform/processes.js');

const TIMEOUT_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const STAY = 'setTimeout(() => {}, 120_000);';
/** No process has this id. */
const DEAD_PID = 2_147_483_000;

/** A workspace that exists outside every temporary directory: the reconcile tries its shellpers. */
const LIVE_WORKSPACE = process.cwd();
const GONE_WORKSPACE = path.join(LIVE_WORKSPACE, 'no-such-workspace-2221');
const TEMP_WORKSPACE = os.tmpdir();

let dir: string;
let log: ReturnType<typeof vi.fn>;
let signals: Array<[number, string | number | undefined]>;
const children: ChildProcess[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2221-'));
  fs.writeFileSync(path.join(dir, 'shellper-main.js'), STAY);
  holder.db = new Database(':memory:');
  holder.db.exec(GLOBAL_SCHEMA);
  holder.unreadableTable = false;
  log = vi.fn();
  initTerminals({
    log,
    // Every reconnect fails, so every row is left to the sweep.
    shellperManager: { reconnectSession: vi.fn(async () => null) } as never,
    registerKnownWorkspace: vi.fn(),
    getKnownWorkspacePaths: () => [],
  });
  signals = [];
  const send = process.kill.bind(process);
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
    if (signal !== 0) signals.push([pid, signal]);
    return send(pid, signal);
  }) as typeof process.kill);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await shutdownTerminals();
  getWorkspaceTerminals().clear();
  holder.db.close();
  for (const child of children.splice(0)) {
    child.kill('SIGKILL');
    await ended(child);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function start(args: string[]): number {
  const child = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true });
  children.push(child);
  return child.pid!;
}

const socketOf = (id: string): string => path.join(dir, `shellper-${id}.sock`);
/** A process that is not a shellper. */
const startUnrelated = (): number => start(['-e', STAY]);
/** A process that runs as the shellper of session `id` does. */
const startShellper = (id: string): number => start([path.join(dir, 'shellper-main.js'), JSON.stringify({ cwd: dir, socketPath: socketOf(id) })]);

async function ended(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
}

/** Waits for the child with `pid` to end. None ends by itself, and Windows does not say a signal ended one. */
async function endOf(pid: number): Promise<void> {
  await ended(children.find((c) => c.pid === pid)!);
}

/** When the process started, as the process table says: a spawn can return seconds after that on a loaded machine. */
async function startOf(pid: number): Promise<number> {
  const started = await processes().startTimeLookup(await processes().strictCensus(TIMEOUT_MS))(pid);
  if (started === null) throw new Error(`no start time for pid ${pid}`);
  return started;
}

const isRunning = (pid: number): boolean => children.some((c) => c.pid === pid && c.exitCode === null && c.signalCode === null);

/** A row as Tower writes it. `startTime` is the shellper's, or the terminal's own process's where it has none. */
function insertRow(id: string, row: { workspace: string; pid: number | null; shellperPid?: number; startTime?: number }): DbTerminalSession {
  holder.db.prepare(
    `INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time)
     VALUES (?, ?, 'builder', ?, ?, ?, ?, ?)`,
  ).run(id, row.workspace, `builder-${id}`, row.pid, row.shellperPid === undefined ? null : socketOf(id), row.shellperPid ?? null, row.startTime ?? null);
  return holder.db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get(id) as DbTerminalSession;
}

const rowIds = (): string[] => (holder.db.prepare('SELECT id FROM terminal_sessions').all() as Array<{ id: string }>).map((r) => r.id);
const logged = (level: string): string[] => log.mock.calls.filter(([l]) => l === level).map(([, message]) => String(message));

describe('reconcile signals only the process a stale row recorded (#2221)', { timeout: TIMEOUT_MS }, () => {
  const SKIPS: Array<[string, string]> = [
    ['the workspace is gone', GONE_WORKSPACE],
    ['the workspace is temporary', TEMP_WORKSPACE],
  ];

  describe.each(SKIPS)('a shellper row skipped because %s', (_why, workspace) => {
    it('its id now belongs to an unrelated process: nothing is signalled, the row stays, the log says why', async () => {
      const pid = startUnrelated();
      insertRow('a', { workspace, pid, shellperPid: pid, startTime: await startOf(pid) });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual(['a']);
      expect(logged('WARN')).toEqual([
        expect.stringContaining(`pid ${pid} is alive but not identified as the process recorded (it is not running this session's shellper) — not signaled, leaving row untouched`),
      ]);
    });

    it('its id now belongs to another session\'s shellper: nothing is signalled', async () => {
      const pid = startShellper('someone-elses');
      insertRow('a', { workspace, pid, shellperPid: pid, startTime: await startOf(pid) });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual(['a']);
      expect(logged('WARN').join()).toContain('not identified as the process recorded');
    });

    it('its id now belongs to a process started at another time: nothing is signalled, the row is deleted', async () => {
      const pid = startUnrelated();
      insertRow('a', { workspace, pid, shellperPid: pid, startTime: (await startOf(pid)) - DAY_MS });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual([]);
      expect(logged('INFO').join('\n')).toContain(`pid ${pid} was reused by another process (it started at another time) — deleting stale row, pid not signaled`);
    });

    it('it runs this session\'s shellper, but started at another time: nothing is signalled, the row stays', async () => {
      const pid = startShellper('a');
      insertRow('a', { workspace, pid, shellperPid: pid, startTime: (await startOf(pid)) - DAY_MS });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual(['a']);
      expect(logged('WARN').join()).toContain('its start time is not confirmed to be the recorded one');
    });

    it('the recorded shellper is still running: it is ended and the row deleted', async () => {
      const pid = startShellper('a');
      insertRow('a', { workspace, pid, shellperPid: pid, startTime: await startOf(pid) });

      await reconcileTerminalSessions();

      expect(signals).toEqual([[pid, 'SIGTERM']]);
      await endOf(pid);
      expect(rowIds()).toEqual([]);
      // Dealt with once: the sweep does not judge the row again.
      expect(logged('INFO').join('\n')).toContain('1 killed, 1 stale rows cleaned, 0 unconfirmed');
    });

    it('a row with no recorded start time is judged by what the process runs', async () => {
      const ours = startShellper('a');
      const other = startUnrelated();
      insertRow('a', { workspace, pid: ours, shellperPid: ours, startTime: null });
      insertRow('b', { workspace, pid: other, shellperPid: other, startTime: null });

      await reconcileTerminalSessions();

      expect(signals).toEqual([[ours, 'SIGTERM']]);
      expect(isRunning(other)).toBe(true);
      expect(rowIds()).toEqual(['b']);
    });

    it('a dead shellper: the row is deleted', async () => {
      insertRow('a', { workspace, pid: DEAD_PID, shellperPid: DEAD_PID, startTime: Date.now() });
      await reconcileTerminalSessions();
      expect(signals).toEqual([]);
      expect(rowIds()).toEqual([]);
    });
  });

  describe('a stale row of a terminal with no shellper', () => {
    it('its id now belongs to a process started at another time: nothing is signalled, the log says why', async () => {
      const pid = startUnrelated();
      insertRow('a', { workspace: LIVE_WORKSPACE, pid, startTime: (await startOf(pid)) - DAY_MS });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual([]);
      expect(logged('INFO').join('\n')).toContain(`pid ${pid} was reused by another process (it started at another time) — deleting stale row, pid not signaled`);
    });

    it('it does not say when its process started: nothing is signalled, the row stays, the log says why', async () => {
      const pid = startUnrelated();
      insertRow('a', { workspace: LIVE_WORKSPACE, pid });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual(['a']);
      expect(logged('WARN')).toEqual([expect.stringContaining('(the row does not say when it started) — not signaled, leaving row untouched')]);
    });

    it('it records a dead shellper\'s start, not the live process\'s: nothing is signalled, the row stays', async () => {
      const pid = startUnrelated();
      insertRow('a', { workspace: LIVE_WORKSPACE, pid, shellperPid: DEAD_PID, startTime: await startOf(pid) });

      await reconcileTerminalSessions();

      expect(signals).toEqual([]);
      expect(isRunning(pid)).toBe(true);
      expect(rowIds()).toEqual(['a']);
    });
  });

  // The row as Tower itself writes it, for a terminal it starts itself: nothing here says when
  // the process started, so this fails if what Tower records does not match the process table.
  it('a terminal Tower started with no shellper, still running after it: it is ended and the row deleted', async () => {
    const manager = getTerminalManager();
    getWorkspaceTerminalsEntry(LIVE_WORKSPACE);
    const { id, pid } = await manager.createSession({
      command: process.execPath,
      args: ['-e', STAY],
      cwd: dir,
      env: { PATH: process.env.PATH ?? '' },
    });
    const exited = once(manager.getSession(id)!, 'exit');
    saveTerminalSession(id, LIVE_WORKSPACE, 'shell', 'shell-1', pid, null, null, null, null, dir, process.execPath);
    // Not what is matched: the write can wait seconds for the database.
    holder.db.prepare("UPDATE terminal_sessions SET created_at = datetime('now', '+1 day')").run();
    // A Tower started since has no session for the row.
    vi.spyOn(manager, 'getSession').mockReturnValue(undefined);

    await reconcileTerminalSessions();

    expect(signals).toEqual([[pid, 'SIGTERM']]);
    await exited;
    expect(rowIds()).toEqual([]);
    expect(logged('INFO').join('\n')).toContain(`Killing orphaned process: PID ${pid} (shell for ${path.basename(LIVE_WORKSPACE)})`);
  });
});

describe('signalRecordedProcess', { timeout: TIMEOUT_MS }, () => {
  it('signals nothing when the process table cannot be read', async () => {
    const shellper = startShellper('a');
    const plain = startUnrelated();
    const a = insertRow('a', { workspace: LIVE_WORKSPACE, pid: shellper, shellperPid: shellper, startTime: Date.now() });
    const b = insertRow('b', { workspace: LIVE_WORKSPACE, pid: plain, startTime: Date.now() });
    holder.unreadableTable = true;

    const unread = { outcome: 'unconfirmed', reason: 'the process table could not be read: ps timed out' };
    expect(await signalRecordedProcess(a, shellper)).toEqual(unread);
    expect(await signalRecordedProcess(b, plain)).toEqual(unread);
    expect(signals).toEqual([]);
  });

  it('never signals a process group, every process, the system\'s own or this Tower', async () => {
    const row = insertRow('a', { workspace: LIVE_WORKSPACE, pid: null });
    for (const pid of [null, 0, 1, -1, -process.pid, 1.5]) {
      expect(await signalRecordedProcess({ ...row, pid }, pid)).toEqual({ outcome: 'gone' });
    }
    expect(await signalRecordedProcess({ ...row, pid: process.pid }, process.pid)).toEqual({ outcome: 'unconfirmed', reason: 'it is this Tower' });
    expect(signals).toEqual([]);
  });
});
