/**
 * Spec 2410, R5.5 (SC-REC-7): a Codex agent's last session and record, kept in `conversation_record`
 * across Tower restarts, bound to its terminal's process. Over a real database with Tower's schema, the
 * real agent-state store and agent directory, and the process table injected: the same process, a gone
 * one, and an id now held by a process started at another time.
 */

import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { AgentStateStore } from '../../agent-state/store.js';
import { ConversationAgentDirectory, type AgentDirectoryDeps } from '../agents.js';
import { createClaudeHarness, createCodexHarness, HarnessRegistry } from '../harnesses/index.js';
import { RememberedRecords, RememberedRecordWriter } from '../remembered-record.js';
import type { ConversationLog } from '../stream.js';

interface FakeSession { command: string; launchArgs: string[]; cwd: string }

const WS = '/work/project';
const KEY = `${WS}/`;
const WORKTREE = `${WS}/.builders/spir-9`;
const SESSION = '019b0000-0000-7000-8000-000000000001';
const NEXT = '019b0000-0000-7000-8000-000000000002';
const RECORD = `/home/owner/.codex/sessions/2026/12/16/rollout-2026-12-16T10-00-00-${SESSION}.jsonl`;
const EDITED = `/home/owner/.codex/sessions/2026/12/16/rollout-2026-12-16T10-00-00-${SESSION}_2.jsonl`;
const STARTED = 1_765_000_000_000;

let dir: string;
let db: Database.Database;
/** The process table: each running id's start time. */
let running: Map<number, number>;
let records: RememberedRecords;

/** The terminal's row as `saveTerminalSession` writes it: replaced whole under its id. */
function terminal(id: string, pid: number, shellperPid: number | null, startTime: number | null): void {
  db.prepare(`INSERT OR REPLACE INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_pid, shellper_start_time)
    VALUES (?, ?, 'builder', 'b', ?, ?, ?)`).run(id, KEY, pid, shellperPid, startTime);
}

const rows = () => db.prepare('SELECT * FROM conversation_record ORDER BY terminal_id').all();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2410-remembered-'));
  db = new Database(join(dir, 'global.db'));
  db.exec(GLOBAL_SCHEMA);
  running = new Map();
  records = new RememberedRecords({ db, startTime: async pid => running.get(pid) ?? null });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('RememberedRecords (Spec 2410, R5.5)', () => {
  it('binds to the terminal\'s shellper when it has one, else to its own process, and to nothing without a start time', () => {
    terminal('t1', 100, 200, STARTED);
    terminal('t2', 300, null, STARTED + 5);
    terminal('t3', 400, null, null);
    expect(records.processOf('t1')).toEqual({ pid: 200, startTime: STARTED });
    expect(records.processOf('t2')).toEqual({ pid: 300, startTime: STARTED + 5 });
    expect(records.processOf('t3')).toBeNull();
    expect(records.processOf('t-none')).toBeNull();
  });

  it('stores only the session id, the record path and the process', () => {
    const columns = (db.prepare('PRAGMA table_info(conversation_record)').all() as Array<{ name: string }>).map(c => c.name);
    expect(columns).toEqual(['terminal_id', 'session_id', 'record_path', 'process_pid', 'process_start_time']);
    terminal('t1', 100, 200, STARTED);
    records.remember('t1', { sessionId: SESSION, record: RECORD }, records.processOf('t1')!);
    expect(rows()).toEqual([{ terminal_id: 't1', session_id: SESSION, record_path: RECORD, process_pid: 200, process_start_time: STARTED }]);
  });

  it('after a restart, recalls the session while the terminal\'s process is the same one', async () => {
    terminal('t1', 100, 200, STARTED);
    records.remember('t1', { sessionId: SESSION, record: RECORD }, records.processOf('t1')!);
    // Tower's reconcile deletes and re-inserts the terminal's row under its id: the remembered row stays.
    db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run('t1');
    terminal('t1', 100, 200, STARTED);
    running.set(200, STARTED + 300);
    await expect(records.recall('t1')).resolves.toEqual({ sessionId: SESSION, record: RECORD });
    expect(rows()).toHaveLength(1);
  });

  it('a process that is gone: nothing recalled, and the row deleted', async () => {
    terminal('t1', 100, 200, STARTED);
    records.remember('t1', { sessionId: SESSION, record: RECORD }, records.processOf('t1')!);
    await expect(records.recall('t1')).resolves.toBeNull();
    expect(rows()).toEqual([]);
  });

  it('an id now held by a process started at another time: nothing recalled, and the row deleted', async () => {
    terminal('t1', 100, 200, STARTED);
    records.remember('t1', { sessionId: SESSION, record: RECORD }, records.processOf('t1')!);
    running.set(200, STARTED + 60_000);
    await expect(records.recall('t1')).resolves.toBeNull();
    expect(rows()).toEqual([]);
  });

  it('a terminal that now records another process: nothing recalled, and the row deleted', async () => {
    terminal('t1', 100, 200, STARTED);
    records.remember('t1', { sessionId: SESSION, record: RECORD }, records.processOf('t1')!);
    running.set(200, STARTED);
    terminal('t1', 101, 201, STARTED + 90_000);
    running.set(201, STARTED + 90_000);
    await expect(records.recall('t1')).resolves.toBeNull();
    expect(rows()).toEqual([]);
  });

  it('a row a report replaced while the process was checked is kept', async () => {
    terminal('t1', 100, 200, STARTED);
    records.remember('t1', { sessionId: SESSION, record: RECORD }, records.processOf('t1')!);
    const replacing = new RememberedRecords({
      db,
      startTime: async () => {
        records.remember('t1', { sessionId: NEXT, record: EDITED }, { pid: 200, startTime: STARTED });
        return null;
      },
    });
    await expect(replacing.recall('t1')).resolves.toBeNull();
    expect(rows()).toEqual([{ terminal_id: 't1', session_id: NEXT, record_path: EDITED, process_pid: 200, process_start_time: STARTED }]);
  });

  it('the sweep after the reconcile deletes rows whose terminal is gone or records another process, and keeps the rest', () => {
    terminal('t-kept', 100, 200, STARTED);
    terminal('t-moved', 110, 210, STARTED);
    terminal('t-gone', 120, 220, STARTED);
    for (const id of ['t-kept', 't-moved', 't-gone']) records.remember(id, { sessionId: SESSION, record: RECORD }, records.processOf(id)!);
    db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run('t-gone');
    terminal('t-moved', 111, 211, STARTED + 90_000);
    expect(records.sweep()).toBe(2);
    expect((rows() as Array<{ terminal_id: string }>).map(row => row.terminal_id)).toEqual(['t-kept']);
    expect(records.sweep()).toBe(0);
  });
});

describe('RememberedRecordWriter (Spec 2410, R5.5)', () => {
  let at: number;
  let store: AgentStateStore;
  let log: ReturnType<typeof vi.fn<ConversationLog>>;

  /** An architect `main` on Codex (terminal t-main) and a builder on Claude Code (terminal t-builder). */
  function directory(): ConversationAgentDirectory<FakeSession> {
    const entry: WorkspaceTerminals = {
      architects: new Map([['main', 't-main']]),
      builders: new Map([['SPIR-9', 't-builder']]),
      shells: new Map(),
      fileTabs: new Map(),
    };
    const sessions: Record<string, FakeSession> = {
      't-main': { command: 'codex', launchArgs: [], cwd: WS },
      't-builder': { command: 'claude', launchArgs: [], cwd: WORKTREE },
    };
    const deps: AgentDirectoryDeps<FakeSession> = {
      entryOf: workspacePath => (workspacePath === WS ? entry : undefined),
      workspaces: () => [WS],
      sessionOf: terminalId => sessions[terminalId],
      harnessOf: (_session, agent) => (agent.kind === 'architect' ? 'codex' : 'claude'),
      architectSessionId: () => null,
      readFile: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
      normalizeWorkspace: path => `${path}/`,
    };
    return new ConversationAgentDirectory(deps);
  }

  function writer(target: RememberedRecords = records): RememberedRecordWriter {
    const harnesses = new HarnessRegistry([createClaudeHarness({ home: join(dir, 'claude') }), createCodexHarness({ home: join(dir, 'codex') })]);
    const result = new RememberedRecordWriter({ store, agents: directory(), definitionOf: agent => harnesses.forAgent(agent), records: target, log });
    result.start();
    return result;
  }

  function report(agentId: 'main' | 'spir-9', sessionId: string, record?: string, event: AgentLifecycleEvent['event'] = 'turn-started'): void {
    at += 1;
    const agent: AgentLifecycleEvent['agent'] = agentId === 'main'
      ? { kind: 'architect', workspacePath: WS, name: 'main' }
      : { kind: 'builder', worktreePath: WORKTREE };
    store.apply(KEY, agentId, { agent, sessionId, event, at, ...(record === undefined ? {} : { record }) });
  }

  beforeEach(() => {
    at = 10_000;
    store = new AgentStateStore(() => at);
    log = vi.fn<ConversationLog>();
    terminal('t-main', 100, 200, STARTED);
    terminal('t-builder', 110, 210, STARTED);
  });

  it('a Codex agent\'s report naming a record writes its session and record, bound to its terminal\'s process', () => {
    writer();
    report('main', SESSION, RECORD);
    expect(rows()).toEqual([{ terminal_id: 't-main', session_id: SESSION, record_path: RECORD, process_pid: 200, process_start_time: STARTED }]);
  });

  it('a Claude Code agent\'s report writes nothing', () => {
    writer();
    report('spir-9', SESSION, RECORD);
    expect(rows()).toEqual([]);
  });

  it('writes only when what it holds changes: one write for a turn\'s many reports', () => {
    const remember = vi.spyOn(records, 'remember');
    writer();
    report('main', SESSION, RECORD, 'session-started');
    report('main', SESSION, undefined, 'turn-started');
    report('main', SESSION, undefined, 'tool-activity');
    report('main', SESSION, RECORD, 'turn-ended');
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it('the next report replaces the row: another record, then another session', () => {
    writer();
    report('main', SESSION, RECORD);
    report('main', SESSION, EDITED);
    expect(rows()).toMatchObject([{ session_id: SESSION, record_path: EDITED }]);
    const next = RECORD.replace(SESSION, NEXT);
    report('main', NEXT, next);
    expect(rows()).toMatchObject([{ session_id: NEXT, record_path: next }]);
  });

  it('a report of a new session with no record yet deletes the row: a restart shows no conversation, as the view did', () => {
    writer();
    report('main', SESSION, RECORD);
    report('main', NEXT, undefined, 'session-started');
    expect(rows()).toEqual([]);
  });

  it('a terminal whose process has no recorded start time gets no row', () => {
    terminal('t-main', 100, null, null);
    writer();
    report('main', SESSION, RECORD);
    expect(rows()).toEqual([]);
  });

  it('a write that fails is logged and the report still applies', () => {
    const failing = new RememberedRecords({ db, startTime: async () => null });
    vi.spyOn(failing, 'remember').mockImplementation(() => { throw new Error('disk I/O error'); });
    writer(failing);
    report('main', SESSION, RECORD);
    expect(store.get(KEY, 'main')?.record).toBe(RECORD);
    expect(log).toHaveBeenCalledWith('WARN', "conversation: could not remember agent main's record for a restart: disk I/O error");
  });

  it('stops listening when stopped', () => {
    writer().stop();
    report('main', SESSION, RECORD);
    expect(rows()).toEqual([]);
  });
});
