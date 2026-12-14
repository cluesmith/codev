/**
 * Issue #2314: an architect restarted with a stop of its terminal and `add-architect` must come back
 * where its conversation went on, not in the stale record its row names.
 *
 * Built from the real shape. The stored record: a conversation that ends two days back, the
 * `continued-in` line Claude Code wrote when its background daemon took the conversation on, and then
 * the lines Claude Code adds when the terminal is stopped (`last-prompt`, `api-request-route`,
 * `cost-state`: no timestamp, nothing said), which make it the newer file. One record derived from it,
 * spoken in until just before the stop, its session held by a daemon process. A row with no launch
 * record. global.db and the records are real files; only the process table and the terminal manager
 * are stand-ins, and no agent program is run.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { ProcessEntry } from '../servers/architect-session-holder.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database, processes: [] as unknown[] }));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});
vi.mock('../servers/architect-session-holder.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/architect-session-holder.js')>();
  const list = async () => holder.processes as ProcessEntry[];
  return {
    ...actual,
    listProcessEntries: list,
    reconcileArchitectSessionHolder: (opts: Parameters<typeof actual.reconcileArchitectSessionHolder>[0]) => actual.reconcileArchitectSessionHolder({ ...opts, list }),
  };
});

const { initInstances, shutdownInstances, launchInstance, addArchitect } = await import('../servers/tower-instances.js');
const { getArchitectByName, setArchitectByName } = await import('../state.js');
const { workspaceKey } = await import('../utils/workspace-path.js');
const { encodeClaudeProjectDir } = await import('../utils/claude-session-discovery.js');

const STORED = 'aaaaaaaa-2314-4000-8000-000000000001';
const DERIVED = 'bbbbbbbb-2314-4000-8000-000000000002';
const SECOND = 'cccccccc-2314-4000-8000-000000000003';

const MINUTE = 60_000;
const STOP = Date.UTC(2026, 11, 14, 12, 0);
const MOVED = STOP - 2 * 24 * 60 * MINUTE;

let root: string;
let workspace: string;
let projectDir: string;
const savedEnv: Record<string, string | undefined> = {};
const log = vi.fn();

const recordPath = (id: string): string => path.join(projectDir, `${id}.jsonl`);

/** Add `lines` to record `id`, last written at `at`. */
function append(id: string, at: number, ...lines: unknown[]): void {
  fs.appendFileSync(recordPath(id), lines.map(line => `${JSON.stringify({ ...(line as object), sessionId: id })}\n`).join(''));
  fs.utimesSync(recordPath(id), new Date(at), new Date(at));
}

const iso = (at: number): string => new Date(at).toISOString();
const said = (at: number): object => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'a line' } });
const answered = (at: number): object => ({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', model: 'a-model', content: [{ type: 'text', text: 'an answer' }] } });
const HEAD = [{ type: 'mode', mode: 'default' }, { type: 'permission-mode', permissionMode: 'default' }];

/** What Claude Code writes to its record when its terminal is stopped. */
function stopTerminal(id: string, at: number): void {
  append(id, at,
    { type: 'last-prompt', lastPrompt: 'a line', leafUuid: 'u' },
    { type: 'api-request-route', provider: 'p', credential: 'c' },
    { type: 'cost-state', totalDuration: STOP - MOVED, startTime: MOVED },
  );
}

/** What Claude Code writes to a record it resumes, before anyone speaks. */
function resumed(id: string, at: number): void {
  append(id, at,
    { type: 'tools-used', tools: [] },
    { type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id, via: 'compact' }] },
    { type: 'assistant', timestamp: iso(at), message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } },
  );
}

/** A record Claude Code's daemon went on in from STORED: its copied history, then talk until `until`. */
function derivedRecord(id: string, until: number): void {
  append(id, until, ...HEAD,
    { type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id: STORED, via: 'compact' }, { type: 'claude_code_session', id: STORED, via: 'fork' }] },
    said(MOVED - MINUTE), answered(MOVED), said(until - MINUTE), answered(until),
    { type: 'system', subtype: 'turn_duration', timestamp: iso(until) },
  );
}

/** Claude Code's daemon, holding `id`, as its processes read. */
function daemonHolds(id: string): void {
  const args = `--session-id ${id} --fork-session --resume ${recordPath(STORED)}`;
  holder.processes = [
    { pid: 900_001, ppid: 1, cmdline: `claude --bg-pty-host /tmp/pty.sock 80 24 -- claude ${args}`, creationTime: 1 },
    { pid: 900_002, ppid: 900_001, cmdline: `claude ${args}`, creationTime: 2 },
  ];
}

/** Tower over a stand-in terminal manager, `running` already up: nothing is launched, and each launch's args are kept. */
function startTower(running: string[] = ['main']) {
  const entry = { architects: new Map(running.map(name => [name, `term-${name}`])), builders: new Map(), shells: new Map() };
  let next = 0;
  const createSession = vi.fn(async (_opts: { args: string[] }) => ({ id: `term-${++next}`, pid: 1000 + next }));
  initInstances({
    log,
    workspaceTerminals: new Map([[workspace, entry]]) as never,
    getTerminalManager: () => ({ getSession: vi.fn(), killSession: vi.fn(), createSession, createSessionRaw: vi.fn(), listSessions: () => [] }) as never,
    shellperManager: null,
    getWorkspaceTerminalsEntry: () => entry as never,
    saveTerminalSession: vi.fn(),
    deleteTerminalSession: vi.fn(),
    deleteWorkspaceTerminalSessions: vi.fn(),
    deleteFileTabsForWorkspace: vi.fn(),
    getTerminalsForWorkspace: vi.fn(async () => ({ terminals: [] })),
  });
  return { entry, args: () => createSession.mock.calls.at(-1)![0].args };
}

/** The architect's row as an install from before launch records left it. */
function row(name: string, sessionId: string): void {
  setArchitectByName(workspace, name, { name, cmd: 'claude', startedAt: iso(MOVED), sessionId });
}

const warnings = (): string[] => log.mock.calls.filter(([level]) => level === 'WARN').map(([, message]) => message as string);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2314-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(root, 'ws', 'codev'), { recursive: true });
  workspace = workspaceKey(fs.realpathSync(path.join(root, 'ws')));
  projectDir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(workspace));
  fs.mkdirSync(projectDir, { recursive: true });
  for (const key of ['HOME', 'USERPROFILE', 'TOWER_ARCHITECT_CMD', 'CODEV_SKIP_RESUME']) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.HOME = home;
  process.env.USERPROFILE = home; // os.homedir()'s on Windows
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(GLOBAL_SCHEMA);
  holder.processes = [];
  log.mockClear();

  append(STORED, MOVED, ...HEAD, said(MOVED - MINUTE), answered(MOVED),
    { type: 'continued-in', timestamp: iso(MOVED), continuedInSessionId: DERIVED });
  derivedRecord(DERIVED, STOP - MINUTE);
  daemonHolds(DERIVED);
  row('second', STORED);
});

afterEach(() => {
  shutdownInstances();
  holder.db.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** The launch resumed the derived session as a copy, since the daemon holds it, and the row took the copy. */
function expectCopyOf(sessionId: string, args: string[], name: string): void {
  const copy = args[args.indexOf('--session-id') + 1];
  expect(args).toEqual(expect.arrayContaining(['--resume', sessionId, '--fork-session', '--session-id', copy]));
  expect(args).not.toContain(STORED);
  expect(getArchitectByName(workspace, name)?.sessionId).toBe(copy);
}

describe('an architect stopped and added again, its conversation in a record the daemon holds', () => {
  it('comes back where its conversation went on, though the stop made the stored record the newer file', async () => {
    stopTerminal(STORED, STOP);
    expect(fs.statSync(recordPath(STORED)).mtimeMs).toBeGreaterThan(fs.statSync(recordPath(DERIVED)).mtimeMs);

    const tower = startTower();
    const result = await addArchitect(workspace, 'second');
    expect(result.success).toBe(true);
    expectCopyOf(DERIVED, tower.args(), 'second');
    expect(result.launchNotice).toContain('its conversation had moved on to session bbbbbbbb…');
    expect(result.launchNotice).not.toContain('WARNING');
    expect(warnings()).toEqual([expect.stringContaining('non-persistent')]);
  });

  it('main does too, at a workspace start (a reboot stops every terminal the same way)', async () => {
    row('main', STORED);
    setArchitectByName(workspace, 'second', null);
    stopTerminal(STORED, STOP);
    const tower = startTower([]);
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expectCopyOf(DERIVED, tower.args(), 'main');
    expect(result.launchNotices?.join('\n')).not.toContain('WARNING');
  });

  it('already resumed into the stale record but not spoken to there: the next restart brings it back', async () => {
    stopTerminal(STORED, STOP);
    resumed(STORED, STOP + MINUTE);
    stopTerminal(STORED, STOP + 2 * MINUTE);
    const tower = startTower();
    await addArchitect(workspace, 'second');
    expectCopyOf(DERIVED, tower.args(), 'second');
  });

  it('already resumed and spoken to there: it stays there, until the other record is spoken in again', async () => {
    stopTerminal(STORED, STOP);
    resumed(STORED, STOP + MINUTE);
    append(STORED, STOP + 10 * MINUTE, said(STOP + 9 * MINUTE), answered(STOP + 10 * MINUTE));
    stopTerminal(STORED, STOP + 11 * MINUTE);
    const tower = startTower();
    expect((await addArchitect(workspace, 'second')).launchNotice).not.toContain('WARNING');
    expect(tower.args()).toEqual(expect.arrayContaining(['--resume', STORED]));

    // The person says a line in the other record (`claude attach`), then stops and adds the architect again.
    append(DERIVED, STOP + 20 * MINUTE, said(STOP + 19 * MINUTE), answered(STOP + 20 * MINUTE));
    stopTerminal(STORED, STOP + 21 * MINUTE);
    tower.entry.architects.delete('second');
    await addArchitect(workspace, 'second');
    expectCopyOf(DERIVED, tower.args(), 'second');
  });
});

describe('a restart that still resumes an older record says so, in the log and the launch notice', () => {
  const older = (name: string) => new RegExp(
    `^WARNING: architect '${name}' resumes an older record of its conversation\\. Session aaaaaaaa… was last spoken in at ${iso(MOVED)}; session [bc]+-2314-\\S+, derived from it, was last spoken in at ${iso(STOP - MINUTE)}`,
  );

  it('two records go on from it: neither is chosen', async () => {
    derivedRecord(SECOND, STOP - 30 * MINUTE);
    stopTerminal(STORED, STOP);
    const tower = startTower();
    const result = await addArchitect(workspace, 'second');
    expect(tower.args()).toEqual(expect.arrayContaining(['--resume', STORED]));
    expect(result.launchNotice).toMatch(older('second'));
    // The warning has a line of its own; the launch record's notice follows it.
    expect(result.launchNotice?.split('\n')[0]).toContain(`claude --resume ${DERIVED} --fork-session`);
    expect(result.launchNotice).toContain('only where exactly one later record goes on from it');
    expect(result.launchNotice?.split('\n')[1]).toContain('had no launch record');
    expect(warnings()).toEqual(expect.arrayContaining([expect.stringMatching(older('second'))]));
  });

  it('another agent\'s process holds the later one', async () => {
    holder.processes = [
      { pid: 900_010, ppid: 1, cmdline: 'node shellper-main.js {}', creationTime: 1 },
      { pid: 900_011, ppid: 900_010, cmdline: `claude --resume ${DERIVED}`, creationTime: 2 },
    ];
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_pid) VALUES ('t', ?, 'architect', 'other', 900010, 900010)").run(workspace);
    const tower = startTower();
    const result = await addArchitect(workspace, 'second');
    expect(tower.args()).toEqual(expect.arrayContaining(['--resume', STORED]));
    expect(result.launchNotice).toMatch(older('second'));
  });

  it('a sibling\'s row names the later one; main says it at a workspace start', async () => {
    row('main', STORED);
    row('second', DERIVED);
    startTower([]);
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(result.launchNotices).toEqual(expect.arrayContaining([expect.stringMatching(older('main'))]));
    // It says who has it, so a fork a sibling goes on in on purpose reads as that.
    expect(result.launchNotices?.join('\n')).toContain("Architect 'second' has that record, so it is not followed.");
    expect(warnings()).toEqual(expect.arrayContaining([expect.stringMatching(older('main'))]));
  });

  const posixNonRoot = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;
  posixNonRoot('the derived record cannot be read: it says it could not tell', async () => {
    fs.chmodSync(recordPath(DERIVED), 0o000);
    const tower = startTower();
    const result = await addArchitect(workspace, 'second');
    expect(tower.args()).toEqual(expect.arrayContaining(['--resume', STORED]));
    expect(result.launchNotice).toMatch(/^WARNING: architect 'second' resumes session aaaaaaaa…, and Codev could not read whether its conversation went on in another record/);
    expect(warnings()).toEqual(expect.arrayContaining([expect.stringContaining('could not read whether its conversation went on')]));
  });
});
