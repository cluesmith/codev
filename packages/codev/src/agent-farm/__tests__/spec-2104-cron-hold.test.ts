/**
 * Spec 2104 (C2): a copy's cron tasks do not fire, `@startup` ones included, until cutover.
 *
 * The scheduler runs against a scratch global.db through the production wiring of `isCopy`
 * (`workspaceCopyOf`), with the clock fixed at a minute every task here is due. Each pass lists
 * the copy before the other workspace, so once the other workspace's task has run, the pass has
 * already gone past the copy's: its absence is not a matter of waiting longer.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COPY_CRON_HOLD } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';

let dir: string;
let testDb: Database.Database | null = null;

vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!testDb) {
      testDb = new Database(join(dir, 'global.db'));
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

const mockExec = vi.fn();
vi.mock('node:child_process', () => ({
  exec: (...args: unknown[]) => mockExec(...args),
}));

const { insertWorkspaceImport, setCutover, workspaceCopyOf } = await import('../state.js');
const { getDb } = await import('../db/index.js');
const { cronHold, initCron, shutdownCron, tick } = await import('../servers/tower-cron.js');
type CronDeps = import('../servers/tower-cron.js').CronDeps;

/** 2026-12-08 09:30 UTC: every `30 9 * * *` task is due. */
const DUE = new Date('2026-12-08T09:30:00.000Z');

let copy: string;
let local: string;

function workspace(name: string, tasks: Array<{ file: string; name: string; schedule: string; command: string }>): string {
  const ws = join(dir, name);
  mkdirSync(join(ws, '.af-cron'), { recursive: true });
  for (const t of tasks) {
    writeFileSync(join(ws, '.af-cron', t.file), `name: ${t.name}\nschedule: "${t.schedule}"\ncommand: ${t.command}\nmessage: "ran"\n`);
  }
  return ws;
}

function importRecord(ws: string): void {
  insertWorkspaceImport(getDb(), {
    workspacePath: ws,
    source: { towerId: null, towerSlug: 'studio-mac', hostname: 'studio.example.invalid' },
    exportedAt: '2026-12-01T10:00:00.000Z',
    importedAt: '2026-12-02T09:00:00.000Z',
    archiveSha256: 'f'.repeat(64),
    conversationFolders: [],
    trustOffer: null,
    trustAnsweredAt: null,
    cutoverAt: null,
  });
}

function deps(workspaces: string[], overrides: Partial<CronDeps> = {}): CronDeps {
  return {
    log: vi.fn(),
    getKnownWorkspacePaths: () => workspaces,
    deliver: vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'mbx-test' }),
    isCopy: (ws) => workspaceCopyOf(ws) !== null,
    ...overrides,
  };
}

/** The commands the scheduler started, in order. */
function ran(): string[] {
  return mockExec.mock.calls.map((call) => call[0] as string);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2104-cron-hold-'));  // tmp-residue: removed in afterEach
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DUE);
  mockExec.mockReset();
  mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: (err: null, out: string, errOut: string) => void) => cb(null, 'ok', ''));
  copy = workspace('a-copy', [
    { file: 'daily.yaml', name: 'copy-daily', schedule: '30 9 * * *', command: 'echo copy-daily' },
    { file: 'boot.yaml', name: 'copy-boot', schedule: '@startup', command: 'echo copy-boot' },
  ]);
  local = workspace('b-local', [
    { file: 'daily.yaml', name: 'local-daily', schedule: '30 9 * * *', command: 'echo local-daily' },
    { file: 'boot.yaml', name: 'local-boot', schedule: '@startup', command: 'echo local-boot' },
  ]);
  importRecord(copy);
});

afterEach(() => {
  shutdownCron();
  vi.useRealTimers();
  (getDb() as Database.Database).close();
  testDb = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2104 C2: the cron hold of a copy', () => {
  it("does not run a copy's @startup task, and runs another workspace's", async () => {
    initCron(deps([copy, local]));
    await vi.waitFor(() => expect(ran()).toContain('echo local-boot'));
    expect(ran()).not.toContain('echo copy-boot');
  });

  it("does not run a copy's due task at a tick, and runs another workspace's", async () => {
    initCron(deps([copy, local]));
    await vi.waitFor(() => expect(ran()).toContain('echo local-boot'));
    mockExec.mockClear();

    await tick();
    await vi.waitFor(() => expect(ran()).toContain('echo local-daily'));
    expect(ran()).not.toContain('echo copy-daily');
  });

  it("runs a cut-over workspace's due task at its next matching minute", async () => {
    initCron(deps([copy, local]));
    await vi.waitFor(() => expect(ran()).toContain('echo local-boot'));
    expect(setCutover(getDb(), copy, '2026-12-08T09:29:00.000Z')).toBe(true);
    mockExec.mockClear();

    await tick();
    await vi.waitFor(() => expect(ran()).toEqual(expect.arrayContaining(['echo copy-daily', 'echo local-daily'])));
  });

  it('names the hold for each task of a copy, and none after cutover', () => {
    initCron(deps([copy, local]));
    expect(cronHold(copy)).toBe(COPY_CRON_HOLD);
    expect(COPY_CRON_HOLD).toBe('copy until cutover');
    expect(cronHold(local)).toBeNull();
    setCutover(getDb(), copy, '2026-12-08T09:29:00.000Z');
    expect(cronHold(copy)).toBeNull();
  });

  it('holds, and says why, a workspace whose copy state cannot be read', async () => {
    const log = vi.fn();
    initCron(deps([copy, local], {
      log,
      isCopy: (ws) => {
        if (ws === local) throw new Error('database is locked');
        return workspaceCopyOf(ws) !== null;
      },
    }));
    expect(cronHold(local)).toBe('copy state could not be read (database is locked)');

    // Nothing in either workspace runs: the copy is held, and the other could not be checked.
    await tick();
    expect(ran()).toEqual([]);
    expect(log).toHaveBeenCalledWith('WARN', `Cron tick: tasks of ${local} held: copy state could not be read (database is locked)`);
  });
});
