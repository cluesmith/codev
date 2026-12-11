/**
 * Spec 2178 (plan phase 6, R7): what each agent was started on, as Tower serves it.
 *
 * - Builders (`listWorkspaceBuilders`, which the overview and the machine's agents read share): each
 *   listed builder's `profile` / `harness` from its worktree's `.builder-launch.json`, per the plan's
 *   Decision 1 table (recorded, `default` naming a harness and naming none, unrecorded), and an
 *   unreadable file said to be one, never unrecorded. One record read per listed builder.
 * - Architects (`liveArchitects`, which `/api/state`, the overview and the machine read share, and
 *   the workspace's architect terminals): each live architect's fields from its `architect` row, one
 *   read of the workspace's rows per call; rows that cannot be read make every architect unreadable.
 * - Nothing served carries the command or its arguments (R9).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { LaunchRecord } from '../utils/launch-profiles.js';

let dir: string;
let testDb: Database.Database | null = null;

// getDb() is the shared global.db; here it is a scratch file built from GLOBAL_SCHEMA.
vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!testDb) {
      testDb = new Database(join(dir, 'global.db'));
      testDb.pragma('journal_mode = WAL');
      testDb.exec(GLOBAL_SCHEMA);
    }
    return testDb;
  };
  const close = () => {
    testDb?.close();
    testDb = null;
  };
  return { getDb: ensure, getGlobalDb: ensure, closeDb: close, closeGlobalDb: close };
});

// Counts the reads of the workspace's architect rows.
vi.mock('../state.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state.js')>();
  return { ...actual, getArchitects: vi.fn(actual.getArchitects) };
});

// Counts the reads of builders' record files (`builder-launch-record.ts` reads through this import).
const recordReads: string[] = [];
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (String(args[0]).endsWith('.builder-launch.json')) recordReads.push(String(args[0]));
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  return { ...actual, readFileSync };
});

const state = await import('../state.js');
const { listWorkspaceBuilders } = await import('../servers/overview.js');
const { liveArchitects } = await import('../servers/live-agents.js');
const { architectLaunchFields } = await import('../servers/architect-launch.js');
const { writeBuilderLaunchRecord } = await import('../utils/builder-launch-record.js');

const CODEX: LaunchRecord = {
  profile: 'codex-high',
  command: ['/opt/stand-ins/codex', '-c', 'model_reasoning_effort=high'],
  harness: 'codex',
};
const DEFAULT_CLAUDE: LaunchRecord = { profile: 'default', command: 'claude --secret-flag', harness: 'claude' };
const DEFAULT_NAMING_NONE: LaunchRecord = { profile: 'default', command: './bin/wrapper --fast', harness: null };
const AGY_ONE_OFF: LaunchRecord = { profile: 'one-off', command: ['/opt/stand-ins/agy', '--mode', 'plan'], harness: 'agy' };

/** No command word but the program's ever appears in what is served (R9). */
const ARGUMENT_WORDS = ['model_reasoning_effort=high', '--secret-flag', '--fast', '--mode'];

let workspace: string;

function addBuilder(name: string, record?: LaunchRecord | string): string {
  const worktree = join(workspace, '.builders', name);
  mkdirSync(worktree, { recursive: true });
  if (typeof record === 'string') writeFileSync(join(worktree, '.builder-launch.json'), record);
  else if (record) writeBuilderLaunchRecord(worktree, record);
  return worktree;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2178-overview-launch-'));
  workspace = resolve(join(dir, 'workspace'));
  mkdirSync(workspace, { recursive: true });
  recordReads.length = 0;
  vi.mocked(state.getArchitects).mockClear();
});

afterEach(() => {
  testDb?.close();
  testDb = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('builders: each listed builder carries its record (Decision 1)', () => {
  it('serves recorded, default and unrecorded builders as the table says, and an unreadable one as unreadable', () => {
    addBuilder('spir-1', CODEX);
    addBuilder('spir-2', DEFAULT_CLAUDE);
    addBuilder('spir-3', DEFAULT_NAMING_NONE);
    addBuilder('spir-4');
    const broken = addBuilder('spir-5', '{ not json');

    const byId = new Map(listWorkspaceBuilders(workspace).map((b) => [b.worktreePath.split(/[\\/]/).pop(), b]));
    const fields = (id: string) => {
      const b = byId.get(id)!;
      return { profile: b.profile, harness: b.harness, launchUnreadable: b.launchUnreadable };
    };
    expect(fields('spir-1')).toEqual({ profile: 'codex-high', harness: 'codex', launchUnreadable: null });
    expect(fields('spir-2')).toEqual({ profile: 'default', harness: 'claude', launchUnreadable: null });
    expect(fields('spir-3')).toEqual({ profile: 'default', harness: null, launchUnreadable: null });
    expect(fields('spir-4')).toEqual({ profile: null, harness: null, launchUnreadable: null });
    expect(fields('spir-5')).toEqual({
      profile: null,
      harness: null,
      launchUnreadable: `${join(broken, '.builder-launch.json')}: not JSON`,
    });
  });

  it('reads each listed builder\'s record once, and no unlisted builder\'s', () => {
    for (const n of [1, 2, 3, 4]) addBuilder(`spir-${n}`, CODEX);
    listWorkspaceBuilders(workspace);
    expect(recordReads).toHaveLength(4);

    recordReads.length = 0;
    const listed = listWorkspaceBuilders(workspace, new Set(['builder-spir-2', 'builder-spir-3']));
    expect(listed).toHaveLength(2);
    expect(recordReads.map((file) => file.split(/[\\/]/).slice(-2, -1)[0]).sort()).toEqual(['spir-2', 'spir-3']);
  });

  it('serves no command argument', () => {
    addBuilder('spir-1', CODEX);
    addBuilder('spir-2', DEFAULT_CLAUDE);
    addBuilder('spir-3', DEFAULT_NAMING_NONE);
    const served = JSON.stringify(listWorkspaceBuilders(workspace));
    for (const word of ARGUMENT_WORDS) expect(served).not.toContain(word);
  });
});

/** A live session as `liveArchitects` reads it. */
function session(pid: number) {
  return { pid, lastDataAt: Date.parse('2026-12-10T10:00:00.000Z'), shellperBacked: true };
}

function entry(names: string[]) {
  return {
    architects: new Map(names.map((name) => [name, `term-${name}`])),
    builders: new Map(),
    shells: new Map(),
    fileTabs: new Map(),
  } as never;
}

const manager = { getSession: (id: string) => session(id.length) } as never;

function addArchitect(name: string, launch?: LaunchRecord): void {
  state.setArchitectByName(workspace, name, {
    name,
    cmd: 'claude',
    startedAt: '2026-12-10T10:00:00.000Z',
    terminalId: `term-${name}`,
    ...(launch ? { launch } : {}),
  });
}

describe('architects: each live architect carries its row\'s record', () => {
  it('serves recorded, default and unrecorded architects, with one read of the rows per call', () => {
    addArchitect('main', DEFAULT_CLAUDE);
    addArchitect('review', AGY_ONE_OFF);
    addArchitect('wrapper', DEFAULT_NAMING_NONE);
    addArchitect('old');

    const architects = liveArchitects(entry(['review', 'main', 'wrapper', 'old', 'no-row']), manager, workspace);
    expect(state.getArchitects).toHaveBeenCalledTimes(1);
    expect(architects.map((a) => [a.name, a.profile, a.harness, a.launchUnreadable])).toEqual([
      ['main', 'default', 'claude', null],
      ['review', 'one-off', 'agy', null],
      ['wrapper', 'default', null, null],
      ['old', null, null, null],
      ['no-row', null, null, null],
    ]);
    const served = JSON.stringify(architects);
    for (const word of ARGUMENT_WORDS) expect(served).not.toContain(word);
  });

  it('says a recorded row that cannot be read is unreadable, never unrecorded', () => {
    addArchitect('main', DEFAULT_CLAUDE);
    testDb!.prepare("UPDATE architect SET command = 'not json' WHERE id = 'main'").run();
    const [main] = liveArchitects(entry(['main']), manager, workspace);
    expect(main.profile).toBeNull();
    expect(main.launchUnreadable).toMatch(/"command" is not JSON/);
  });

  it('makes every architect unreadable when the rows cannot be read', () => {
    vi.mocked(state.getArchitects).mockImplementationOnce(() => { throw new Error('database is locked'); });
    const architects = liveArchitects(entry(['main', 'review']), manager, workspace);
    expect(architects.map((a) => [a.profile, a.harness, a.launchUnreadable])).toEqual([
      [null, null, 'the architect rows could not be read: database is locked'],
      [null, null, 'the architect rows could not be read: database is locked'],
    ]);
  });

  it('reads no rows for a workspace with no live architect', () => {
    expect(liveArchitects(entry([]), manager, workspace)).toEqual([]);
    expect(state.getArchitects).not.toHaveBeenCalled();
  });

  it('answers the workspace terminals\' reader the same way (one function)', () => {
    addArchitect('main', DEFAULT_CLAUDE);
    addArchitect('review', AGY_ONE_OFF);
    const launchOf = architectLaunchFields(workspace);
    const live = liveArchitects(entry(['main', 'review']), manager, workspace);
    for (const a of live) {
      expect(launchOf(a.name)).toEqual({ profile: a.profile, harness: a.harness, launchUnreadable: a.launchUnreadable });
    }
  });
});
