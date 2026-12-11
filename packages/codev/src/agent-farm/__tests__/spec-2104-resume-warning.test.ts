/**
 * Spec 2104 C4: `afx spawn <id> --resume` of a builder that came by import, while its workspace
 * is still a copy, first prints that the original may still be running on the source Tower and
 * that two builders on one branch will conflict, then resumes. Not after cutover, and not for a
 * builder that did not come by import.
 *
 * Drives the real spawn() against a temp git workspace with a real worktree (as Bugfix #2101's
 * test does) and a scratch global.db holding the import record and the builder's row. Faked: the
 * Tower client (no terminal is started) and which conversation the harness reports.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { GLOBAL_SCHEMA } from '../db/schema.js';

const holder = vi.hoisted(() => ({ db: null as Database.Database | null, terminals: 0 }));

vi.mock('../db/index.js', () => {
  const db = () => {
    if (!holder.db) throw new Error('the test has not opened its global.db');
    return holder.db;
  };
  return { getDb: db, getGlobalDb: db, closeDb: () => {}, closeGlobalDb: () => {} };
});

// A conversation to resume, so the resume does not need the forge (#2101). A resume's harness is
// resolved from the worktree's launch record (Spec 2178) through `resolveHarness`, so the fake sits there.
vi.mock('../utils/harness.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/harness.js')>();
  return {
    ...actual,
    resolveHarness: (...args: Parameters<typeof actual.resolveHarness>) => ({
      ...actual.resolveHarness(...args),
      buildResume: () => ({ sessionId: '21040000-0000-4000-8000-000000000009', args: [], scriptFragment: '--resume 2104' }),
    }),
  };
});

vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  return {
    ...actual,
    getTowerClient: () => ({
      createTerminal: async () => { holder.terminals++; return { id: 'term-2104' }; },
      getTerminalWsUrl: (id: string) => `ws://tower.test/${id}`,
    }),
  };
});

const { spawn } = await import('../commands/spawn.js');
const { insertWorkspaceImport } = await import('../state.js');

const repoRoot = resolve(__dirname, '..', '..', '..', '..', '..');
const SOURCE = { towerId: 'tower-0001', towerSlug: 'studio-mac', hostname: 'studio.example.invalid' };
const EXPORTED_AT = '2026-12-01T10:00:00.000Z';
const BUILDER = 'builder-bugfix-9';
const WARNING = `[warn] ${BUILDER} came by import from studio-mac (exported ${EXPORTED_AT}), and this workspace is still a copy: `
  + 'its original may still be running on studio-mac. Two builders on one branch will conflict.';

let root: string;
let ws: string;
let printed: string[];
let originalCwd: string;
let originalHome: string | undefined;

function git(args: string[]): void {
  execFileSync('git', args, { cwd: ws, stdio: 'pipe' });
}

function importRecord(cutoverAt: string | null): void {
  insertWorkspaceImport(holder.db!, {
    workspacePath: ws, source: SOURCE, exportedAt: EXPORTED_AT, importedAt: '2026-12-02T09:00:00.000Z',
    archiveSha256: 'f'.repeat(64), conversationFolders: [], trustOffer: null, trustAnsweredAt: null, cutoverAt,
  });
}

/** The builder's row as import (or a local spawn) left it. */
function builderRow(imported: boolean): void {
  holder.db!.prepare(
    `INSERT INTO builders (workspace_path, id, name, worktree, branch, type, status, issue_number, imported_from)
     VALUES (?, ?, 'Bugfix #9', ?, 'builder/bugfix-9', 'bugfix', 'implementing', '9', ?)`,
  ).run(ws, BUILDER, join(ws, '.builders', 'bugfix-9'), imported ? JSON.stringify({ ...SOURCE, exportedAt: EXPORTED_AT }) : null);
}

async function resume(): Promise<void> {
  await spawn({ issueNumber: 9, protocol: 'bugfix', resume: true, noRole: true });
}

beforeEach(() => {
  originalCwd = process.cwd();
  originalHome = process.env.HOME;
  // The OS's own spelling (on Windows the long name, not RUNNER~1), the form Tower keys rows by.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2104-resume-')));  // tmp-residue: removed in afterEach
  ws = join(root, 'ws');
  mkdirSync(join(ws, '.codev'), { recursive: true });
  for (const dir of ['roles', 'protocols/bugfix']) {
    cpSync(join(repoRoot, 'codev-skeleton', dir), join(ws, 'codev', dir), { recursive: true });
  }
  git(['init', '-q']);
  git(['config', 'user.email', 'test@test.local']);
  git(['config', 'user.name', 'Test']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(ws, '.gitignore'), '.builders/\n.codev/\n');
  git(['add', '.gitignore', 'codev']);
  git(['commit', '-q', '-m', 'init']);
  git(['worktree', 'add', '-q', join('.builders', 'bugfix-9'), '-b', 'builder/bugfix-9']);
  writeFileSync(join(ws, '.builders', 'bugfix-9', '.builder-prompt.txt'), 'You are a Builder.\n\n## Mode: STRICT\n');
  // Isolate HOME so a developer's ~/.codev/config.json cannot change the spawn.
  process.env.HOME = root;
  process.chdir(ws);
  holder.db = new Database(join(root, 'global.db'));
  holder.db.exec(GLOBAL_SCHEMA);
  holder.terminals = 0;
  printed = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation((...args) => void printed.push(stripVTControlCharacters(args.join(' '))));
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  holder.db?.close();
  holder.db = null;
  rmSync(root, { recursive: true, force: true });
});

describe('Spec 2104 C4: resuming an imported builder of a copy', () => {
  it('prints the warning, then resumes', async () => {
    importRecord(null);
    builderRow(true);
    await resume();
    expect(printed.filter((line) => line.startsWith('[warn]'))).toEqual([WARNING]);
    // First the warning, then the resume picks up the conversation.
    const resuming = printed.findIndex((line) => line.includes('(resuming conversation)'));
    expect(resuming).toBeGreaterThan(printed.indexOf(WARNING));
    expect(holder.terminals).toBe(1);
  });

  it('prints no warning after cutover', async () => {
    importRecord('2026-12-05T08:00:00.000Z');
    builderRow(true);
    await resume();
    expect(printed.some((line) => line.includes('came by import'))).toBe(false);
    expect(holder.terminals).toBe(1);
  });

  it('prints no warning for a builder that did not come by import, in a copy too', async () => {
    importRecord(null);
    builderRow(false);
    await resume();
    expect(printed.some((line) => line.includes('came by import'))).toBe(false);
    expect(holder.terminals).toBe(1);
  });
});
