/**
 * Spec 2041: a Site Manager spawn that fails after its shellper started is rolled back.
 *
 * Once `createSession()` has started a shellper, any later failure (the replay, the terminal,
 * the database) must end that shellper, drop its terminal and any row, and leave nothing live:
 * otherwise the shellper runs untracked and the next start makes a second Site Manager.
 * In-process, with the shellper and terminal managers as fakes and a real global.db schema.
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
  return { ...actual, findSiteManagerRolePath: () => ({ path: holder.rolePath, source: 'bundled' as const }) };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return {
    ...actual,
    getTerminalManager: () => holder.manager,
    saveSiteManagerSession: (row: Parameters<typeof actual.saveSiteManagerSession>[0]) => {
      if (holder.failSave) throw new Error('database is locked');
      actual.saveSiteManagerSession(row);
    },
  };
});

const { initSiteManager, shutdownSiteManager, startSiteManager, getSiteManagerStatus, getSiteManagerTerminalId, isSiteManagerTerminal } =
  await import('../servers/site-manager.js');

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
  holder.rolePath = path.join(root, 'site-manager.md');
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
  // The shellper manager is an EventEmitter: the Site Manager listens for harness relaunches.
  shellper = Object.assign(new EventEmitter(), {
    createSession: vi.fn(async () => client),
    getSessionInfo: vi.fn(() => SHELLPER_INFO),
    killSession: vi.fn(async () => {}),
    reconnectSession: vi.fn(async () => null),
  });
  savedEnv = {
    HOME: process.env.HOME,
    CODEV_TOWER_SITE_MANAGER: process.env.CODEV_TOWER_SITE_MANAGER,
    CODEV_TOWER_SITE_MANAGER_COMMAND: process.env.CODEV_TOWER_SITE_MANAGER_COMMAND,
  };
  process.env.HOME = path.join(root, 'home');
  delete process.env.CODEV_TOWER_SITE_MANAGER;
  // An absolute command that exists, so the PATH check passes; nothing is ever run.
  process.env.CODEV_TOWER_SITE_MANAGER_COMMAND = process.execPath;
  log.mockClear();
  initSiteManager({ log, shellperManager: shellper as never, agentFarmDir: path.join(root, 'agent-farm') });
});

afterEach(() => {
  shutdownSiteManager();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  holder.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Spec 2041 — a failed Site Manager spawn is rolled back', () => {
  it('a healthy spawn is live, with its row (the baseline the failures differ from)', async () => {
    await startSiteManager();

    expect(getSiteManagerStatus().state).toBe('running');
    expect(getSiteManagerTerminalId()).toBe('sm-terminal');
    expect(smRows()).toEqual([{ id: 'sm-terminal' }]);
    expect(shellper.killSession).not.toHaveBeenCalled();
  });

  it('the replay fails: the shellper session is ended, nothing is live, no row', async () => {
    client.waitForReplay.mockRejectedValueOnce(new Error('socket closed'));

    await startSiteManager();

    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(holder.manager.createSessionRaw).not.toHaveBeenCalled();
    expect(getSiteManagerTerminalId()).toBeNull();
    expect(getSiteManagerStatus()).toMatchObject({ state: 'failed', reason: 'socket closed' });
    expect(smRows()).toEqual([]);
  });

  it('saving the row fails: the terminal and the shellper session are both ended', async () => {
    holder.failSave = true;

    await startSiteManager();

    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    expect(holder.manager.killSession).toHaveBeenCalledWith('sm-terminal');
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(getSiteManagerTerminalId()).toBeNull();
    expect(getSiteManagerStatus()).toMatchObject({ state: 'failed', reason: 'database is locked' });
    expect(smRows()).toEqual([]);
  });

  it('its terminal stays out of the listings after it ends, while the terminal manager still holds it', async () => {
    await startSiteManager();
    expect(isSiteManagerTerminal('sm-terminal')).toBe(true);

    for (const handler of exitHandlers) handler(1, null);

    expect(getSiteManagerTerminalId()).toBeNull();
    expect(getSiteManagerStatus().state).toBe('failed');
    expect(isSiteManagerTerminal('sm-terminal')).toBe(true);
    expect(smRows()).toEqual([]);
    expect(isSiteManagerTerminal('some-workspace-terminal')).toBe(false);
  });

  it('after a rolled-back spawn, the next start makes the one Site Manager', async () => {
    client.waitForReplay.mockRejectedValueOnce(new Error('socket closed'));
    await startSiteManager();

    await startSiteManager();

    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
    expect(getSiteManagerStatus().state).toBe('running');
    expect(smRows()).toEqual([{ id: 'sm-terminal' }]);
  });
});
