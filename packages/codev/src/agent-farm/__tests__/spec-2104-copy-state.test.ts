/**
 * Spec 2104 (plan phase 1): the copy state in global.db.
 *
 * - Session-id writes keep an imported row's `imported_from` (`setArchitect` and
 *   `setArchitectByName` used to be `INSERT OR REPLACE`, which deletes and re-inserts the row).
 * - `workspaceCopyOf` is the one answer to "is this workspace a copy, and of what?", and works
 *   through a read-only handle, as export opens global.db.
 * - The import record's writers, and `formatCopyLabel`, the one wording of the copy label.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formatCopyLabel, type ImportedFrom } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { importedFromJson } from '../db/types.js';
import { openDatabase } from '../../lib/sqlite.js';
import type { WorkspaceImportRecord } from '../types.js';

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

const state = await import('../state.js');
const { getDb } = await import('../db/index.js');

// Already in the form state.ts keys rows by on every platform (on Windows, a drive-letter path).
const WS = resolve('/work/copied');
const FROM: ImportedFrom = {
  towerId: 'tower-0001',
  towerSlug: 'studio-mac',
  hostname: 'studio.example.invalid',
  exportedAt: '2026-12-01T10:00:00.000Z',
};

function record(overrides: Partial<WorkspaceImportRecord> = {}): WorkspaceImportRecord {
  return {
    workspacePath: WS,
    source: { towerId: FROM.towerId, towerSlug: FROM.towerSlug, hostname: FROM.hostname },
    exportedAt: FROM.exportedAt,
    importedAt: '2026-12-02T09:00:00.000Z',
    archiveSha256: 'f'.repeat(64),
    conversationFolders: ['/home/scratch/.claude/projects/-work-copied'],
    trustOffer: ['/work/copied'],
    trustAnsweredAt: null,
    cutoverAt: null,
    ...overrides,
  };
}

/** An architect row as the import route writes one: `imported_from` set. */
function importedArchitect(name: string): void {
  getDb().prepare(
    `INSERT INTO architect (workspace_path, id, pid, port, cmd, session_id, imported_from)
     VALUES (?, ?, 0, 0, 'claude', '11111111-1111-4111-8111-111111111111', ?)`,
  ).run(WS, name, importedFromJson(FROM));
}

function importedFromColumn(table: 'architect' | 'builders', id: string): string | null {
  return (getDb().prepare(`SELECT imported_from FROM ${table} WHERE workspace_path = ? AND id = ?`)
    .get(WS, id) as { imported_from: string | null }).imported_from;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2104-copy-state-'));
});

afterEach(() => {
  state.closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2104 — session-id writes keep an imported row’s imported_from', () => {
  it('setArchitectSessionId keeps it', () => {
    importedArchitect('main');
    state.setArchitectSessionId(WS, 'main', '22222222-2222-4222-8222-222222222222');
    expect(importedFromColumn('architect', 'main')).toBe(importedFromJson(FROM));
    expect(state.getArchitectByName(WS, 'main')?.sessionId).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('setArchitect keeps it, while overwriting every column it owns', () => {
    importedArchitect('main');
    getDb().prepare("UPDATE architect SET pid = 99, port = 98 WHERE id = 'main'").run();

    state.setArchitect(WS, {
      name: 'main', cmd: 'claude --resume', startedAt: '2026-12-03T00:00:00.000Z',
      terminalId: 'term-1', sessionId: '33333333-3333-4333-8333-333333333333',
    });

    expect(getDb().prepare("SELECT pid, port, cmd, started_at, terminal_id, session_id, imported_from FROM architect WHERE id = 'main'").get())
      .toEqual({
        pid: 0, port: 0, cmd: 'claude --resume', started_at: '2026-12-03T00:00:00.000Z',
        terminal_id: 'term-1', session_id: '33333333-3333-4333-8333-333333333333',
        imported_from: importedFromJson(FROM),
      });
  });

  it('setArchitectByName keeps it for a sibling', () => {
    importedArchitect('ops');
    state.setArchitectByName(WS, 'ops', { name: 'ops', cmd: 'claude', startedAt: '2026-12-03T00:00:00.000Z', sessionId: undefined });
    expect(importedFromColumn('architect', 'ops')).toBe(importedFromJson(FROM));
    expect(state.getArchitectByName(WS, 'ops')?.sessionId).toBeUndefined();
  });

  it('setArchitect still creates a local row, with no imported_from, and deletes with null', () => {
    state.setArchitect(WS, { name: 'main', cmd: 'claude', startedAt: '2026-12-03T00:00:00.000Z' });
    expect(importedFromColumn('architect', 'main')).toBeNull();
    expect(state.getArchitect(WS)).not.toHaveProperty('importedFrom');
    state.setArchitect(WS, null);
    expect(state.getArchitect(WS)).toBeNull();
  });

  it('upsertBuilder keeps a builder’s', () => {
    const worktree = `${WS}/.builders/spir-7`;
    getDb().prepare(
      `INSERT INTO builders (workspace_path, id, name, worktree, branch, imported_from) VALUES (?, 'spir-7', 'spir-7', ?, 'builder/spir-7', ?)`,
    ).run(WS, worktree, importedFromJson(FROM));

    state.upsertBuilder({
      id: 'spir-7', name: 'spir-7', status: 'implementing', phase: 'p1', worktree, branch: 'builder/spir-7',
      type: 'spec', terminalId: 'term-7',
    });

    expect(importedFromColumn('builders', 'spir-7')).toBe(importedFromJson(FROM));
    expect(state.getBuilder('spir-7', WS)).toMatchObject({ status: 'implementing', terminalId: 'term-7', importedFrom: FROM });
  });
});

describe('Spec 2104 — reads map imported_from into importedFrom', () => {
  it('on architects and builders, and leaves it absent on a local row', () => {
    importedArchitect('main');
    state.setArchitectByName(WS, 'local', { name: 'local', cmd: 'claude', startedAt: '2026-12-03T00:00:00.000Z' });
    getDb().prepare(
      `INSERT INTO builders (workspace_path, id, name, worktree, branch, imported_from) VALUES (?, 'spir-7', 'spir-7', ?, 'b', ?)`,
    ).run(WS, `${WS}/.builders/spir-7`, importedFromJson(FROM));

    const loaded = state.loadState(WS);
    expect(loaded.architects.map((a) => [a.name, a.importedFrom])).toEqual([['main', FROM], ['local', undefined]]);
    expect(loaded.architects[1]).not.toHaveProperty('importedFrom');
    expect(loaded.builders[0].importedFrom).toEqual(FROM);
    expect(state.getArchitect(WS)?.importedFrom).toEqual(FROM);
  });

  it('an imported_from Codev did not write fails the read, naming the column and the row', () => {
    getDb().prepare(
      `INSERT INTO architect (workspace_path, id, pid, port, cmd, imported_from) VALUES (?, 'main', 0, 0, 'claude', ?)`,
    ).run(WS, JSON.stringify({ towerId: null, towerSlug: null, hostname: 'h' }));
    expect(() => state.getArchitect(WS)).toThrow(/architect\.imported_from of main in \/work\/copied has the keys/);

    getDb().prepare('UPDATE architect SET imported_from = ?').run('not json');
    expect(() => state.getArchitect(WS)).toThrow(/is not valid JSON/);

    getDb().prepare('UPDATE architect SET imported_from = ?').run(JSON.stringify({ ...FROM, hostname: 7 }));
    expect(() => state.getArchitect(WS)).toThrow(/hostname is not a non-empty string/);
  });
});

describe('Spec 2104 — workspaceCopyOf', () => {
  it('is null with no import record', () => {
    expect(state.workspaceCopyOf(WS)).toBeNull();
    expect(state.getWorkspaceImport(WS)).toBeNull();
  });

  it('is the source Tower and export time while the record is not cut over', () => {
    state.insertWorkspaceImport(getDb(), record());
    expect(state.workspaceCopyOf(WS)).toEqual(FROM);
    expect(state.workspaceCopyOf('/work/other')).toBeNull();
  });

  it('is null for a cut-over record, which stays as the record of the import', () => {
    state.insertWorkspaceImport(getDb(), record({ cutoverAt: '2026-12-04T00:00:00.000Z' }));
    expect(state.workspaceCopyOf(WS)).toBeNull();
    expect(state.getWorkspaceImport(WS)?.cutoverAt).toBe('2026-12-04T00:00:00.000Z');
  });

  it('works through a read-only handle, which refuses a write', () => {
    state.insertWorkspaceImport(getDb(), record());
    const readOnly = openDatabase(join(dir, 'global.db'), { readonly: true });
    try {
      expect(state.workspaceCopyOf(WS, readOnly)).toEqual(FROM);
      expect(state.getWorkspaceImport(WS, readOnly)).toEqual(record());
      expect(() => state.setCutover(readOnly, WS, '2026-12-04T00:00:00.000Z')).toThrow(/readonly/i);
    } finally {
      readOnly.close();
    }
  });
});

describe('Spec 2104 — the import record’s writers', () => {
  it('insertWorkspaceImport round-trips every field through getWorkspaceImport', () => {
    state.insertWorkspaceImport(getDb(), record());
    expect(state.getWorkspaceImport(WS)).toEqual(record());

    state.insertWorkspaceImport(getDb(), record({ workspacePath: '/work/b', trustOffer: null, conversationFolders: [] }));
    expect(state.getWorkspaceImport('/work/b')).toMatchObject({ trustOffer: null, conversationFolders: [] });
  });

  it('insertWorkspaceImport never overwrites an existing record', () => {
    state.insertWorkspaceImport(getDb(), record());
    expect(() => state.insertWorkspaceImport(getDb(), record({ archiveSha256: '0'.repeat(64) }))).toThrow(/UNIQUE/);
    expect(state.getWorkspaceImport(WS)?.archiveSha256).toBe('f'.repeat(64));
  });

  it('setCutover changes a copy once, and reports no change after, or for a workspace with no record', () => {
    state.insertWorkspaceImport(getDb(), record());
    expect(state.setCutover(getDb(), WS, '2026-12-04T00:00:00.000Z')).toBe(true);
    expect(state.setCutover(getDb(), WS, '2026-12-05T00:00:00.000Z')).toBe(false);
    expect(state.getWorkspaceImport(WS)?.cutoverAt).toBe('2026-12-04T00:00:00.000Z');
    expect(state.setCutover(getDb(), '/work/other', '2026-12-04T00:00:00.000Z')).toBe(false);
  });

  it('setTrustAnswered records the first answer only, and reports no change for a workspace with no record', () => {
    state.insertWorkspaceImport(getDb(), record());
    expect(state.setTrustAnswered(getDb(), WS, '2026-12-02T09:01:00.000Z')).toBe(true);
    expect(state.setTrustAnswered(getDb(), WS, '2026-12-03T00:00:00.000Z')).toBe(false);
    expect(state.getWorkspaceImport(WS)?.trustAnsweredAt).toBe('2026-12-02T09:01:00.000Z');
    expect(state.setTrustAnswered(getDb(), '/work/other', '2026-12-03T00:00:00.000Z')).toBe(false);
  });

  it('a record whose JSON Codev did not write fails the read, naming the column', () => {
    state.insertWorkspaceImport(getDb(), record());
    getDb().prepare('UPDATE workspace_imports SET conversation_folders = ?').run('[1]');
    expect(() => state.getWorkspaceImport(WS)).toThrow(/workspace_imports\.conversation_folders of \/work\/copied is not a JSON array of strings/);

    getDb().prepare('UPDATE workspace_imports SET conversation_folders = ?, source = ?').run('[]', '{"towerId":null}');
    expect(() => state.workspaceCopyOf(WS)).toThrow(/workspace_imports\.source of \/work\/copied has the keys/);
  });
});

describe('Spec 2104 — formatCopyLabel', () => {
  it('names the source Tower by its slug', () => {
    expect(formatCopyLabel(FROM)).toBe('copy of studio-mac · not cut over');
  });

  it('names the hostname, not connected to Codev Cloud, when the source has no slug', () => {
    expect(formatCopyLabel({ ...FROM, towerId: null, towerSlug: null })).toBe(
      'copy of studio.example.invalid (not connected to Codev Cloud) · not cut over',
    );
  });
});
