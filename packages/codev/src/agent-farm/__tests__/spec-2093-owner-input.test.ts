/**
 * Spec 2093 (R4, test scenarios 10 and 11): Tower's record of the owner's input.
 *
 * First through Tower's own wiring: the real terminal manager and terminal registry, the real
 * mailbox, the real request handler behind a real HTTP server, and the recorder Tower starts, over a
 * scratch database. A live client's chunk counts in its terminal's workspace; terminal replies, a
 * mailbox delivery and `POST /api/terminals/:id/write` do not; a message the owner sends through a UI
 * counts once when the mailbox persists it; the usage read serves the minutes, the block in progress
 * included. (The send routes that carry such a message are exercised in `tower-routes.test.ts`.)
 *
 * Then the recorder alone, with a fake clock and a database file: its block timer, persistence across
 * a restart, pruning, and an unwritable or unreadable database.
 */

import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { TOWER_KEY_HEADER, DECISIONS_TAB_SENDER, VSCODE_USER_SENDER, type MachineUsageReport } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { RouteContext } from '../servers/tower-routes.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';
import type { PtySession } from '../../terminal/pty-session.js';

const TEST_KEY = 'e'.repeat(64);

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

/** This file's own global.db: the harness's scratch directory is shared by the files of a worker. */
let towerDb: Database.Database | null = null;
vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  const ensure = () => {
    if (!towerDb) {
      towerDb = new Database(':memory:');
      towerDb.exec(GLOBAL_SCHEMA);
    }
    return towerDb;
  };
  return { ...actual, getDb: ensure, getGlobalDb: ensure };
});

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { getGlobalDb } = await import('../db/index.js');
const { enqueue } = await import('../db/mailbox.js');
const { getTerminalManager, getWorkspaceTerminalsEntry } = await import('../servers/tower-terminals.js');
const { USAGE_HOME_ENV } = await import('../servers/quota/usage-home.js');
const {
  OWNER_INPUT_RETENTION_MS,
  OWNER_TIME_NOT_RUNNING,
  OwnerInputRecorder,
  ownerTimeReport,
  sqliteOwnerInputStore,
  startOwnerInputRecorder,
  stopOwnerInputRecorder,
  terminalWorkspace,
} = await import('../servers/owner-time.js');
const { USAGE_BLOCK_MS, blockStartOf } = await import('../lib/usage-window.js');

const ctx = {
  log: vi.fn(),
  port: 4100,
  version: '9.8.7',
  startedAt: '2026-12-05T00:00:00.000Z',
  templatePath: null,
  reactDashboardPath: '/nonexistent/dashboard/dist',
  hasReactDashboard: false,
  getShellperManager: () => null,
  broadcastNotification: vi.fn(),
  addSseClient: vi.fn(() => true),
  removeSseClient: vi.fn(),
} as unknown as RouteContext;

const keyed = { [TOWER_KEY_HEADER]: TEST_KEY };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2093-owner-input-'));

/** A shellper client that takes every write, so a session made without a process is writable. */
function fakeShellper(writes: string[]): IShellperClient {
  const client = new EventEmitter() as unknown as IShellperClient;
  Object.defineProperty(client, 'lastDataAt', { get: () => Date.now() });
  Object.defineProperty(client, 'connected', { get: () => true });
  (client as { write: (d: string) => boolean }).write = (d: string) => { writes.push(d); return true; };
  (client as { resize: () => boolean }).resize = () => true;
  return client;
}

describe('Spec 2093 — the owner\'s input, through Tower\'s wiring', () => {
  let server: http.Server;
  let port: number;
  const WS_LIVE = path.join(scratch, 'ws-live');
  const WS_DELIVERY = path.join(scratch, 'ws-delivery');
  const WS_MAIL = path.join(scratch, 'ws-mail');
  const WS_SERVED = path.join(scratch, 'ws-served');

  /** A terminal of Tower's own manager, filed under `workspace` as its architect (or under none). */
  function terminal(id: string, workspace: string | null): { session: PtySession; writes: string[] } {
    const manager = getTerminalManager();
    manager.createSessionRaw({ label: id, cwd: scratch, id });
    const session = manager.getSession(id)!;
    const writes: string[] = [];
    session.attachShellper(fakeShellper(writes), Buffer.alloc(0), 1234);
    if (workspace !== null) getWorkspaceTerminalsEntry(workspace).architects.set(`main-${id}`, id);
    return { session, writes };
  }

  /** The inputs saved for `workspace`, all blocks: Tower stops its record (saving it) and starts it again. */
  function savedInputs(workspace: string | null): number {
    stopOwnerInputRecorder();
    const row = getGlobalDb().prepare('SELECT COALESCE(SUM(inputs), 0) AS n FROM owner_input_blocks WHERE workspace_path IS ?').get(workspace) as { n: number };
    startOwnerInputRecorder();
    return row.n;
  }

  async function usageRead(): Promise<MachineUsageReport> {
    const response = await fetch(`http://127.0.0.1:${port}/api/machine/usage`, { headers: keyed });
    expect(response.status).toBe(200);
    return (await response.json()) as MachineUsageReport;
  }

  beforeAll(async () => {
    resetExpectedKeyCache();
    // An empty fixture home: the usage read answers (R11) and reads nothing real.
    process.env[USAGE_HOME_ENV] = fs.mkdtempSync(path.join(scratch, 'home-'));
    startOwnerInputRecorder();
    server = http.createServer((req, res) => void handleRequest(req, res, ctx));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    stopOwnerInputRecorder();
    delete process.env[USAGE_HOME_ENV];
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetExpectedKeyCache();
  });

  it('a live client\'s chunk counts in its terminal\'s workspace; a chunk of terminal replies alone does not', () => {
    const { session, writes } = terminal('term-live', WS_LIVE);
    session.handleUserInput('a');
    session.handleUserInput('\x1b[?1;2c'); // a DA reply: still written, not counted
    session.handleUserInput('\x1b[I'); // a focus report
    session.handleUserInput('b\x1b[12;40R'); // a key and a CPR reply: counted once
    expect(writes).toEqual(['a', '\x1b[?1;2c', '\x1b[I', 'b\x1b[12;40R']);
    expect(savedInputs(WS_LIVE)).toBe(2);
  });

  it('a mailbox delivery and POST /api/terminals/:id/write do not count', async () => {
    const { session, writes } = terminal('term-delivery', WS_DELIVERY);
    session.write('### [ARCHITECT INSTRUCTION] ###\nhello\n', 'delivery');
    const response = await fetch(`http://127.0.0.1:${port}/api/terminals/term-delivery/write`, {
      method: 'POST',
      headers: { ...keyed, 'content-type': 'application/json' },
      body: JSON.stringify({ data: 'typed by a script' }),
    });
    expect(response.status).toBe(200);
    expect(writes).toContain('typed by a script');
    expect(savedInputs(WS_DELIVERY)).toBe(0);
  });

  it('a terminal filed under no workspace counts toward no workspace', () => {
    const before = savedInputs(null);
    terminal('term-machine', null).session.handleUserInput('x');
    expect(savedInputs(null)).toBe(before + 1);
  });

  it('a message the owner sends through a UI counts once, in the recipient\'s workspace, when it is persisted', () => {
    const send = (fromAgent: string | null) =>
      enqueue(getGlobalDb(), { workspacePath: WS_MAIL, toAgent: 'main', body: 'b', formattedMessage: 'b', fromAgent });
    send(VSCODE_USER_SENDER);
    send(DECISIONS_TAB_SENDER);
    send('builder-spir-7');
    send('af-cron');
    send('architect:main');
    send(null);
    expect(savedInputs(WS_MAIL)).toBe(2);
  });

  it('the usage read serves the minutes, the block in progress included, before any save', async () => {
    const { session } = terminal('term-served', WS_SERVED);
    // Enough to win the block in progress over the other tests' inputs.
    for (let i = 0; i < 50; i++) session.handleUserInput('k');
    const report = await usageRead();
    expect(report.usage).not.toBeNull();
    const usage = report.usage!;
    expect(usage.rows).toContainEqual({ path: WS_SERVED, tokens: [], minutes: 6 });
    expect(usage.time.state).toBe('read');
    expect(usage.time.reason).toBeNull();
    // The record began this run: younger than the window.
    expect(usage.time.since).not.toBeNull();
    expect(Date.parse(usage.time.since!) % USAGE_BLOCK_MS).toBe(0);
    expect(Date.parse(usage.time.since!)).toBeGreaterThan(Date.parse(usage.windowStart));
  });

  it('with the record stopped, the time is not known and says why', () => {
    stopOwnerInputRecorder();
    try {
      expect(ownerTimeReport(Date.now())).toEqual({ time: { state: 'unreadable', since: null, reason: OWNER_TIME_NOT_RUNNING }, minutes: [] });
    } finally {
      startOwnerInputRecorder();
    }
  });
});

describe('Spec 2093 — terminalWorkspace', () => {
  it('finds a terminal among a workspace\'s architects, builders and shells; none for any other', () => {
    const entry = (architects: string[], builders: string[], shells: string[]) => ({
      architects: new Map(architects.map((id, i) => [`a${i}`, id])),
      builders: new Map(builders.map((id, i) => [`b${i}`, id])),
      shells: new Map(shells.map((id, i) => [`s${i}`, id])),
      fileTabs: new Map(),
    });
    const terminals = new Map([['/w/one', entry(['t1'], ['t2'], [])], ['/w/two', entry([], [], ['t3'])]]);
    expect(terminalWorkspace(terminals, 't1')).toBe('/w/one');
    expect(terminalWorkspace(terminals, 't2')).toBe('/w/one');
    expect(terminalWorkspace(terminals, 't3')).toBe('/w/two');
    expect(terminalWorkspace(terminals, 'machine-manager-terminal')).toBeNull();
    // Spec 2225: a machine shell is in no workspace's shells, so its owner's input counts for none.
    expect(terminalWorkspace(terminals, 'machine-shell-terminal')).toBeNull();
    // Keys are names; only a terminal id matches.
    expect(terminalWorkspace(terminals, 'a0')).toBeNull();
  });
});

describe('Spec 2093 — OwnerInputRecorder', () => {
  const B = USAGE_BLOCK_MS;
  /** A block boundary, two minutes in. */
  const T0 = blockStartOf(Date.UTC(2026, 11, 5, 10, 0)) + 2 * 60_000;
  let dir: string;
  let file: string;
  let clock: number;
  let timers: Array<{ fn: () => void; ms: number; unref: ReturnType<typeof vi.fn> }>;
  let logs: string[];
  const open: Database.Database[] = [];

  function database(options?: Database.Options): Database.Database {
    const db = new Database(file, options);
    open.push(db);
    return db;
  }

  function recorder(db: () => Database.Database, workspaceOfTerminal: (id: string) => string | null = () => '/w/one') {
    return new OwnerInputRecorder({
      store: sqliteOwnerInputStore(db),
      workspaceOfTerminal,
      now: () => clock,
      log: (level, message) => logs.push(`${level} ${message}`),
      setTimer: (fn, ms) => {
        const timer = { fn, ms, unref: vi.fn() };
        timers.push(timer);
        return timer;
      },
      clearTimer: () => {},
    });
  }

  const rows = (db: Database.Database) =>
    db.prepare('SELECT block_start AS blockStart, workspace_path AS workspacePath, inputs FROM owner_input_blocks ORDER BY block_start, workspace_path').all();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2093-recorder-'));
    file = path.join(dir, 'global.db');
    database().exec(GLOBAL_SCHEMA);
    clock = T0;
    timers = [];
    logs = [];
  });

  afterEach(() => {
    for (const db of open.splice(0)) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('saves the record\'s start at once, and arms an unref()ed timer for just after the next boundary', () => {
    const db = database();
    const r = recorder(() => db);
    r.start();
    expect(rows(db)).toEqual([{ blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 }]);
    expect(timers).toHaveLength(1);
    expect(timers[0].unref).toHaveBeenCalledOnce();
    const boundary = blockStartOf(T0) + B;
    expect(T0 + timers[0].ms).toBeGreaterThan(boundary);
    expect(T0 + timers[0].ms).toBeLessThan(boundary + 1000);
  });

  it('a real timer is unref()ed', () => {
    const db = database();
    let real: ReturnType<typeof setTimeout> | null = null;
    const r = new OwnerInputRecorder({
      store: sqliteOwnerInputStore(() => db),
      workspaceOfTerminal: () => null,
      setTimer: (fn, ms) => (real = setTimeout(fn, ms)),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
    r.start();
    try {
      expect(real).not.toBeNull();
      expect(real!.hasRef()).toBe(false);
    } finally {
      r.stop();
    }
  });

  it('at the block boundary the block ended is saved, with its coverage row, and the timer re-arms', () => {
    const db = database();
    const r = recorder(() => db);
    r.start();
    r.countTerminalInput('t');
    r.countTerminalInput('t');
    clock = blockStartOf(T0) + B + 60;
    timers[0].fn();
    expect(rows(db)).toEqual([
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 },
      { blockStart: blockStartOf(T0), workspacePath: '/w/one', inputs: 2 },
      { blockStart: blockStartOf(T0) + B, workspacePath: null, inputs: 0 },
    ]);
    expect(timers).toHaveLength(2);
  });

  it('a late input past the boundary saves the block ended before counting into the new one', () => {
    const db = database();
    const r = recorder(() => db);
    r.start();
    r.countTerminalInput('t');
    clock = blockStartOf(T0) + 2 * B + 5;
    r.countTerminalInput('t');
    expect(rows(db)).toContainEqual({ blockStart: blockStartOf(T0), workspacePath: '/w/one', inputs: 1 });
    expect(r.report(clock).minutes).toEqual([{ path: '/w/one', minutes: 6 + 6 + 6 }]); // the one-block gap is filled
  });

  it('serves the counts still in memory over what is saved', () => {
    const db = database();
    const r = recorder(() => db);
    r.start();
    r.countTerminalInput('t');
    expect(rows(db)).toEqual([{ blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 }]);
    const report = r.report(clock);
    expect(report.minutes).toEqual([{ path: '/w/one', minutes: 6 }]);
    expect(report.time).toEqual({ state: 'read', since: new Date(blockStartOf(T0)).toISOString(), reason: null });
  });

  it('the counts and the record\'s start survive a restart, with no input at all', () => {
    const first = recorder(() => database());
    first.start();
    first.stop();
    clock = T0 + 10 * B;
    const db = database();
    const second = recorder(() => db);
    second.start();
    expect(second.report(clock).time.since).toBe(new Date(blockStartOf(T0)).toISOString());
    expect(second.report(clock).minutes).toEqual([]);
  });

  it('a restart inside a block adds to that block\'s counts', () => {
    const first = recorder(() => database());
    first.start();
    for (let i = 0; i < 3; i++) first.countTerminalInput('t');
    first.stop();
    clock = T0 + 60_000;
    const db = database();
    const second = recorder(() => db);
    second.start();
    second.countTerminalInput('t');
    second.stop();
    expect(rows(db)).toEqual([
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 },
      { blockStart: blockStartOf(T0), workspacePath: '/w/one', inputs: 4 },
    ]);
  });

  it('a crash loses at most the block in progress', () => {
    const first = recorder(() => database());
    first.start();
    first.countTerminalInput('t');
    clock = blockStartOf(T0) + B + 1000;
    timers[0].fn(); // the block ended is saved
    first.countTerminalInput('t'); // counted in the block in progress, then the process dies
    const db = database();
    const second = recorder(() => db);
    second.start();
    expect(rows(db)).toEqual([
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 },
      { blockStart: blockStartOf(T0), workspacePath: '/w/one', inputs: 1 },
      { blockStart: blockStartOf(T0) + B, workspacePath: null, inputs: 0 },
    ]);
  });

  it('rows older than 25 h are deleted; younger ones are kept', () => {
    const db = database();
    const insert = db.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs) VALUES (?, ?, ?)');
    const old = blockStartOf(T0 - OWNER_INPUT_RETENTION_MS) - B;
    const kept = blockStartOf(T0 - OWNER_INPUT_RETENTION_MS) + B;
    insert.run(old, '/w/one', 5);
    insert.run(kept, '/w/one', 5);
    recorder(() => db).start();
    expect(rows(db)).toEqual([
      { blockStart: kept, workspacePath: '/w/one', inputs: 5 },
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 },
    ]);
  });

  it('a database it cannot write: the counts are served from memory, "unsaved" with the reason, and saved once it can', () => {
    database().close();
    let db = database({ readonly: true });
    const r = recorder(() => db);
    r.start();
    r.countTerminalInput('t');
    clock = blockStartOf(T0) + B + 1;
    timers[0].fn();
    r.countTerminalInput('t');
    const report = r.report(clock);
    expect(report.time.state).toBe('unsaved');
    expect(report.time.reason).toMatch(/^the record of your input could not be saved: .*readonly/);
    expect(report.minutes).toEqual([{ path: '/w/one', minutes: 12 }]);
    expect(logs.filter((line) => line.startsWith('WARN'))).toHaveLength(1);

    db = database();
    clock = blockStartOf(T0) + 2 * B + 1;
    timers[1].fn();
    expect(r.report(clock).time).toMatchObject({ state: 'read', reason: null });
    expect(rows(db)).toContainEqual({ blockStart: blockStartOf(T0), workspacePath: '/w/one', inputs: 1 });
    expect(rows(db)).toContainEqual({ blockStart: blockStartOf(T0) + B, workspacePath: '/w/one', inputs: 1 });
    expect(logs).toContain('INFO Owner input record: saved again');
  });

  it('a record it cannot read: the time is "not known" with the reason, never zero', () => {
    const db = database();
    let broken = false;
    const r = recorder(() => {
      if (broken) throw new Error('database is locked');
      return db;
    });
    r.start();
    r.countTerminalInput('t');
    broken = true;
    expect(r.report(clock)).toEqual({
      time: { state: 'unreadable', since: null, reason: 'the record of your input could not be read: database is locked' },
      minutes: [],
    });
  });

  it('a clock set back keeps counting into the block in progress', () => {
    const db = database();
    const r = recorder(() => db);
    r.start();
    clock = T0 - 3 * B;
    r.countTerminalInput('t');
    r.stop();
    expect(rows(db)).toEqual([
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 },
      { blockStart: blockStartOf(T0), workspacePath: '/w/one', inputs: 1 },
    ]);
  });

  it('counts nothing before it starts or after it stops, and its timer does nothing after stop', () => {
    const db = database();
    const r = recorder(() => db);
    r.countTerminalInput('t');
    r.start();
    r.stop();
    r.countTerminalInput('t');
    timers[0].fn();
    expect(rows(db)).toEqual([{ blockStart: blockStartOf(T0), workspacePath: null, inputs: 0 }]);
    expect(timers).toHaveLength(1);
  });
});
