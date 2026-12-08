/**
 * Spec 2104 C7: `afx workspace remove` of a copy also deletes the conversation folders its import
 * created, as `workspace_imports` records them, listing them before deleting, and no other
 * conversation folder. After cutover those folders are the workspace's own history: they are
 * kept, and the report names them. The import record is purged either way.
 *
 * Drives the real command against Tower's real route answer (`answerRemoveRecords`) over a
 * scratch global.db, with a real workspace, a real bare remote and real conversation folders.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { insertWorkspaceImport } from '../state.js';
import { answerRemoveRecords, type WorkspaceRemovalDeps } from '../servers/workspace-removal.js';
import { workspaceRemove, type WorkspaceRemoveDeps } from '../commands/workspace-remove.js';
import type { RemoveRecordsRequest } from '../lib/workspace-removal-contract.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { SPAWNING_TEST_TIMEOUT_MS } from '../../__tests__/helpers/spawning-test-timeout.js';

// Each test builds a repository and inspects it through git.
vi.setConfig({ testTimeout: SPAWNING_TEST_TIMEOUT_MS });

const EMPTY_GIT_CONFIG = (() => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-remove-gitconfig-')), 'gitconfig');  // tmp-residue: removed in afterAll
  fs.writeFileSync(file, '');
  return file;
})();
afterAll(() => fs.rmSync(path.dirname(EMPTY_GIT_CONFIG), { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

let root: string;
let home: string;
let ws: string;
let db: Database.Database;
let conversations: string;
/** The folders the import created: the workspace's and a builder worktree's. */
let recorded: string[];
/** A conversation folder the import did not create (another workspace's). */
let sibling: string;
let printed: string[];

function writeFile(file: string, text = 'text\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-remove-')));  // tmp-residue: removed in afterEach
  home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.agent-farm', 'site-manager'), { recursive: true });

  const remote = path.join(root, 'remote.git');
  fs.mkdirSync(remote);
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  ws = path.join(root, 'ws', 'alpha');
  fs.mkdirSync(ws, { recursive: true });
  git(ws, 'init', '-q', '-b', 'main');
  writeFile(path.join(ws, 'README.md'));
  writeFile(path.join(ws, '.gitignore'), '.builders/\n');
  git(ws, 'add', 'README.md', '.gitignore');
  git(ws, 'commit', '-q', '-m', 'initial');
  git(ws, 'remote', 'add', 'origin', remote);
  git(ws, 'push', '-q', '-u', 'origin', 'main');

  conversations = path.join(home, '.claude', 'projects');
  recorded = [ws, path.join(ws, '.builders', 'spir-1')].map((p) => path.join(conversations, encodeClaudeProjectDir(p)));
  sibling = path.join(conversations, encodeClaudeProjectDir(path.join(root, 'ws', 'beta')));
  for (const folder of [...recorded, sibling]) writeFile(path.join(folder, '0000-session.jsonl'), '{}\n');

  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'alpha')").run(ws);
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => void printed.push(stripVTControlCharacters(args.join(' '))));
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function importRecord(cutoverAt: string | null, folders = recorded): void {
  insertWorkspaceImport(db, {
    workspacePath: ws,
    source: { towerId: 'tower-0001', towerSlug: 'studio-mac', hostname: 'studio.example.invalid' },
    exportedAt: '2026-12-01T10:00:00.000Z',
    importedAt: '2026-12-02T09:00:00.000Z',
    archiveSha256: 'f'.repeat(64),
    conversationFolders: folders,
    trustOffer: null,
    trustAnsweredAt: null,
    cutoverAt,
  });
}

/** Tower, answering through its real route over the scratch database. */
function tower(request: RemoveRecordsRequest) {
  const deps: WorkspaceRemovalDeps = {
    db: () => db,
    knownWorkspaces: () => (db.prepare('SELECT workspace_path FROM known_workspaces').all() as Array<{ workspace_path: string }>).map((r) => r.workspace_path),
    lookupName: () => ({ ok: false, reason: 'none' } as never),
    liveTerminals: () => [],
    towerShellpers: async () => [],
    exists: (p) => fs.existsSync(p),
    now: () => Date.UTC(2026, 11, 8),
    peerOutbox: { heldFrom: () => [], dismiss: () => 'not-held' },
  };
  return answerRemoveRecords(request as unknown as Record<string, unknown>, deps).then((answer) => answer.body);
}

function deps(extra: Partial<WorkspaceRemoveDeps> = {}): WorkspaceRemoveDeps {
  return { tower, homeDir: home, agentFarmDir: path.join(home, '.agent-farm'), machineManagerHome: path.join(home, '.agent-farm', 'site-manager'), cwd: root, ...extra };
}

const importRows = () => (db.prepare('SELECT COUNT(*) AS n FROM workspace_imports').get() as { n: number }).n;

describe('Spec 2104 C7: removing a copy', () => {
  it('lists the folders its import created, then deletes exactly those and leaves a sibling conversation folder', async () => {
    importRecord(null);

    const dryRun = await workspaceRemove({ workspace: ws }, deps());
    expect(dryRun.outcome).toBe('dry-run');
    const at = printed.indexOf('Then the conversation folders its import created (it is a copy, not cut over), deleted as the tree is:');
    expect(at).toBeGreaterThan(-1);
    expect(printed.slice(at + 1, at + 3)).toEqual(recorded.map((folder) => `    ${folder}`));
    for (const folder of recorded) expect(fs.existsSync(folder)).toBe(true);

    const removed = await workspaceRemove({ workspace: ws, yes: true }, deps());
    expect(removed.outcome).toBe('removed');
    if (removed.outcome !== 'removed') return;
    expect(removed.conversationFoldersRemoved).toEqual(recorded);
    expect(fs.existsSync(ws)).toBe(false);
    for (const folder of recorded) expect(fs.existsSync(folder)).toBe(false);
    expect(fs.existsSync(path.join(sibling, '0000-session.jsonl'))).toBe(true);
    expect(removed.purged.importRecords).toBe(1);
    expect(importRows()).toBe(0);
  });

  it('a folder already gone is listed as such and not deleted again; the others are', async () => {
    importRecord(null);
    fs.rmSync(recorded[1], { recursive: true });
    const removed = await workspaceRemove({ workspace: ws, yes: true }, deps());
    expect(printed).toContain(`    ${recorded[1]} (already gone)`);
    expect(removed.outcome === 'removed' && removed.conversationFoldersRemoved).toEqual([recorded[0]]);
    expect(fs.existsSync(recorded[0])).toBe(false);
  });

  it('refuses, deleting nothing, when the record lists a folder that is not directly under the conversation root', async () => {
    const stray = path.join(root, 'elsewhere');
    writeFile(path.join(stray, 'keep.txt'));
    importRecord(null, [recorded[0], stray]);
    await expect(workspaceRemove({ workspace: ws, yes: true }, deps())).rejects.toThrow('Nothing was deleted');
    expect(printed).toContain(`  - the import record lists ${stray}, which is not a folder directly under ${conversations}: removal deletes conversation folders only there`);
    expect(fs.existsSync(ws)).toBe(true);
    expect(fs.existsSync(stray)).toBe(true);
    expect(fs.existsSync(recorded[0])).toBe(true);
    expect(importRows()).toBe(1);
  });

  it('a folder that fails to delete keeps the records, and a second run deletes it and purges', async () => {
    importRecord(null);
    const removeTree = async (p: string) => {
      if (p === recorded[1]) throw new Error('EBUSY: resource busy');
      fs.rmSync(p, { recursive: true, force: true });
    };
    await expect(workspaceRemove({ workspace: ws, yes: true }, deps({ removeTree }))).rejects.toThrow(
      `${ws} was deleted, but deleting the conversation folder ${recorded[1]} failed part-way: EBUSY: resource busy.`,
    );
    expect(fs.existsSync(ws)).toBe(false);
    expect(fs.existsSync(recorded[1])).toBe(true);
    expect(importRows()).toBe(1);

    const second = await workspaceRemove({ workspace: ws, yes: true }, deps());
    expect(second.outcome === 'removed' && second.conversationFoldersRemoved).toEqual([recorded[1]]);
    expect(fs.existsSync(recorded[1])).toBe(false);
    expect(importRows()).toBe(0);
  });
});

describe('Spec 2104 C7: removing a workspace after cutover', () => {
  it("keeps the import's conversation folders and names them, and purges the import record", async () => {
    importRecord('2026-12-05T08:00:00.000Z');
    const removed = await workspaceRemove({ workspace: ws, yes: true }, deps());
    expect(removed.outcome).toBe('removed');
    if (removed.outcome !== 'removed') return;
    const at = printed.indexOf("Kept: the conversation folders its import created, which since its cutover are the workspace's own history:");
    expect(at).toBeGreaterThan(-1);
    expect(printed.slice(at + 1, at + 3)).toEqual(recorded.map((folder) => `    ${folder}`));
    expect(removed.conversationFoldersRemoved).toEqual([]);
    expect(fs.existsSync(ws)).toBe(false);
    for (const folder of recorded) expect(fs.existsSync(path.join(folder, '0000-session.jsonl'))).toBe(true);
    expect(removed.purged.importRecords).toBe(1);
    expect(importRows()).toBe(0);
  });
});
