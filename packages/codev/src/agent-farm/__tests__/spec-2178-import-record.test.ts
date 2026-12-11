/**
 * Spec 2178 (plan phase 2): `afx workspace export` and `import` carry an architect's launch record.
 *
 * - Export writes the three columns only for a profile or one-off record; a default or unrecorded
 *   architect exports exactly as before, so an older Tower can still import the archive.
 * - Export's and import's C8 decision reads the recorded harness first: an architect on a custom
 *   harness (agy) has no conversation, starts fresh and is kept, where detection from its `cmd`
 *   alone would take it for Claude and leave it out.
 * - Import accepts the columns as optional (an older archive has none), refuses a record Codev
 *   does not write, and writes the record onto the row.
 * - A workspace whose architect has a record that cannot be read is refused by export.
 * - A builder's record is a file in its worktree, so it travels with the folder. Import disowns a
 *   default's, so the builder is unrecorded here, as a default architect is, and keeps any other.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkspaceRowArchitect, WorkspaceRows } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION } from '../db/migrations.js';
import { dbArchitectToArchitectState, type DbArchitect } from '../db/types.js';
import { openDatabase } from '../../lib/sqlite.js';
import {
  classifyExportRows, EXPORT_COLUMNS, launchRecordRefusals, readRawExportRows, type RawExportRows,
} from '../lib/workspace-export/rows.js';
import { disownDefaultBuilderRecords } from '../lib/workspace-import/builder-records.js';
import { validateRows } from '../lib/workspace-import/validate.js';
import { answerImportRecords } from '../servers/workspace-import.js';
import { ExportRefusedError, workspaceExport } from '../commands/workspace-export.js';
import { BUILDER_LAUNCH_FILE, builderLaunchFields, readBuilderLaunchRecord, writeBuilderLaunchRecord } from '../utils/builder-launch-record.js';
import type { LaunchRecord } from '../utils/launch-profiles.js';

const onWindows = process.platform === 'win32';
const WS = '/work/profiles-repo';
const OPS_SESSION = '33333333-3333-4333-8333-333333333333';

const CODEX_PROFILE: LaunchRecord = { profile: 'codex-high', command: ['/opt/stand-ins/codex', '--title', 'two words'], harness: 'codex' };
const AGY_ONE_OFF: LaunchRecord = { profile: 'one-off', command: ['/opt/stand-ins/agy'], harness: 'agy' };
const DEFAULT_CLAUDE: LaunchRecord = { profile: 'default', command: 'claude --dangerously-skip-permissions', harness: 'claude' };

let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2178-import-')));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A source database at today's schema, stamped as a fresh install, holding `architects` for the workspace at `ws`. */
function seedSource(ws: string, architects: Array<{ id: string; cmd: string; session: string | null; launch?: LaunchRecord; raw?: [string, string | null, string] }>): string {
  const dbPath = join(scratch, 'source.db');
  const db = new Database(dbPath);
  db.exec(GLOBAL_SCHEMA);
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= GLOBAL_CURRENT_VERSION; v++) db.prepare('INSERT OR IGNORE INTO _migrations (version) VALUES (?)').run(v);
  db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'profiles-repo')").run(ws);
  const insert = db.prepare(`INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, terminal_id, session_id, profile, harness, command)
    VALUES (?, ?, 7, 4300, ?, '2026-12-10T00:00:00.000Z', 'term', ?, ?, ?, ?)`);
  for (const a of architects) {
    const [profile, harness, command] = a.raw
      ?? (a.launch ? [a.launch.profile, a.launch.harness, JSON.stringify(a.launch.command)] : [null, null, null]);
    insert.run(ws, a.id, a.cmd, a.session, profile, harness, command);
  }
  db.close();
  return dbPath;
}

function readRaw(dbPath: string, ws = WS): RawExportRows {
  const db = openDatabase(dbPath, { readonly: true });
  try {
    return readRawExportRows(db, ws);
  } finally {
    db.close();
  }
}

/** The four parts of an archive's rows, around `architect`. */
function archiveRows(architect: unknown[], ws = WS): WorkspaceRows {
  return {
    known_workspaces: { workspace_path: ws, name: 'profiles-repo', address_name: null },
    architect: architect as WorkspaceRowArchitect[],
    builders: [],
    cron_tasks: [],
  };
}

function archiveArchitect(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, session_id: null, cmd: 'claude', started_at: '2026-12-10T00:00:00.000Z', ...extra };
}

const codexColumns = { profile: 'codex-high', harness: 'codex', command: JSON.stringify(CODEX_PROFILE.command) };

describe('Spec 2178 — export carries a profile or one-off record, and nothing for a default', () => {
  const architects = [
    { id: 'main', cmd: 'codex', session: null, launch: CODEX_PROFILE },
    { id: 'designer', cmd: 'agy', session: null, launch: AGY_ONE_OFF },
    { id: 'ops', cmd: 'claude --dangerously-skip-permissions', session: OPS_SESSION, launch: DEFAULT_CLAUDE },
    { id: 'older', cmd: 'codex', session: null },
  ];

  it('reads each record from the row, and none for an unrecorded one', () => {
    const raw = readRaw(seedSource(WS, architects));
    expect(raw.architects.map((a) => [a.id, a.launch])).toEqual([
      ['main', CODEX_PROFILE],
      ['designer', AGY_ONE_OFF],
      ['older', undefined],
      ['ops', DEFAULT_CLAUDE],
    ]);
  });

  it('writes the three columns for a profile and a one-off; a default or unrecorded row has exactly the columns it had', () => {
    const raw = readRaw(seedSource(WS, architects));
    const read = classifyExportRows(raw, { carriedSessions: new Map([[WS, new Map([[OPS_SESSION, 100]])]]) });

    const byId = new Map(read.rows.architect.map((a) => [a.id, a]));
    expect(byId.get('main')).toEqual({ ...archiveArchitect('main', { cmd: 'codex', started_at: '2026-12-10T00:00:00.000Z' }), ...codexColumns });
    expect(byId.get('designer')).toMatchObject({ profile: 'one-off', harness: 'agy', command: '["/opt/stand-ins/agy"]' });
    expect(Object.keys(byId.get('ops')!)).toEqual([...EXPORT_COLUMNS.architect]);
    expect(byId.get('ops')?.session_id).toBe(OPS_SESSION);
    expect(Object.keys(byId.get('older')!)).toEqual([...EXPORT_COLUMNS.architect]);
  });

  it("C8 follows the recorded harness: an agy sibling starts fresh and travels; detected from its cmd alone it would be left out", () => {
    const recorded = classifyExportRows(readRaw(seedSource(WS, architects)), { carriedSessions: new Map() });
    // ops is a Claude sibling whose conversation is not carried here, so it alone is left out.
    expect(recorded.leftOut.map((l) => l.id)).toEqual(['ops']);
    expect(recorded.agents.find((a) => a.id === 'designer')).toMatchObject({ harness: 'agy', carried: false, reason: 'agy conversations are not carried; it starts fresh' });
    expect(recorded.agents.find((a) => a.id === 'main')).toMatchObject({ harness: 'codex', carried: false });

    rmSync(join(scratch, 'source.db'));
    const unrecorded = classifyExportRows(
      readRaw(seedSource(WS, [{ id: 'main', cmd: 'claude', session: null }, { id: 'designer', cmd: 'agy', session: null }])),
      { carriedSessions: new Map() },
    );
    expect(unrecorded.leftOut.map((l) => l.id)).toEqual(['designer']);
  });

  it('reads a database from before the migration, whose architect has no launch columns, as unrecorded', () => {
    const dbPath = seedSource(WS, [{ id: 'main', cmd: 'claude', session: null }]);
    const db = new Database(dbPath);
    for (const column of ['command', 'harness', 'profile']) db.exec(`ALTER TABLE architect DROP COLUMN ${column}`);
    db.close();

    const raw = readRaw(dbPath);
    expect(raw.architects).toEqual([{ id: 'main', session_id: null, cmd: 'claude', started_at: '2026-12-10T00:00:00.000Z' }]);
  });

  it('names an architect whose record cannot be read, never its command words, and classification refuses it too', () => {
    const raw = readRaw(seedSource(WS, [
      { id: 'main', cmd: 'claude', session: null },
      { id: 'broken', cmd: 'agy', session: null, raw: ['agy-pro', null, '["agy","--secret-token=abc"]'] },
    ]));
    const refusals = launchRecordRefusals(raw);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain('The architect broken has a launch record that cannot be read');
    expect(refusals[0]).not.toContain('secret-token');
    expect(() => classifyExportRows(raw, { carriedSessions: new Map() })).toThrow(/architect broken/);
  });

  it.skipIf(onWindows)('afx workspace export refuses such a workspace before reading any file', async () => {
    const ws = join(scratch, 'work', 'profiles-repo');
    mkdirSync(ws, { recursive: true });
    const dbPath = seedSource(ws, [{ id: 'main', cmd: 'agy', session: null, raw: ['agy-pro', 'agy', 'not json'] }]);

    const err = await workspaceExport(
      { workspace: ws },
      { dbPath, cwd: scratch, homeDir: join(scratch, 'home'), stateDir: join(scratch, 'state'), print: () => {} },
    ).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(ExportRefusedError);
    expect((err as ExportRefusedError).refusals).toEqual([
      expect.stringContaining('The architect main has a launch record that cannot be read'),
    ]);
  });
});

describe.skipIf(onWindows)('Spec 2178 — import accepts the record, and only one Codev writes', () => {
  it('an archive from before the record (no launch columns) is valid, as today', () => {
    const result = validateRows(archiveRows([archiveArchitect('main')]), WS, null);
    expect(result.ok).toBe(true);
  });

  it('a profile and a one-off record pass and travel on the row', () => {
    const result = validateRows(archiveRows([
      archiveArchitect('main', codexColumns),
      archiveArchitect('designer', { cmd: 'agy', profile: 'one-off', harness: 'agy', command: '["agy"]' }),
    ]), WS, null);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.architect[0]).toMatchObject(codexColumns);
    expect(result.rows.architect[1]).toMatchObject({ profile: 'one-off', harness: 'agy' });
  });

  it.each([
    ['carries only some of the three', { profile: 'codex-high', harness: 'codex' }, 'launch-record', 'without the rest of the launch record'],
    ['carries a default record, which export never writes', { profile: 'default', harness: 'claude', command: '"claude"' }, 'launch-record', 'carries a default launch record'],
    ['names a profile no profile could have', { ...codexColumns, profile: 'Codex High' }, 'launch-record', 'neither one-off nor a profile name'],
    ['names a harness with a control character', { ...codexColumns, harness: 'codex\u0007' }, 'launch-record', 'control characters'],
    ['has a command that is not JSON', { ...codexColumns, command: '[codex' }, 'launch-record', '"command" is not JSON'],
    ['has a command that is not words', { ...codexColumns, command: '"codex"' }, 'launch-record', 'not a non-empty array of words'],
    ['has a profile that is not text', { ...codexColumns, profile: 7 }, 'type', '"profile" must be text'],
    ['has a harness that is null', { ...codexColumns, harness: null }, 'type', '"harness" must be text'],
    ['has a command over the size allowed', { ...codexColumns, command: JSON.stringify(['codex', 'x'.repeat(70_000)]) }, 'size', '"command" is'],
  ])('refuses a row that %s, naming the row and the rule', (_why, columns, rule, sentence) => {
    const result = validateRows(archiveRows([archiveArchitect('main', columns)]), WS, null);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusals).toEqual([
      expect.objectContaining({ table: 'architect', row: 'main', rule, message: expect.stringContaining(sentence) }),
    ]);
  });

  it("C8 on import follows the recorded harness: an agy sibling with no session is kept and starts fresh", () => {
    const recorded = validateRows(archiveRows([
      archiveArchitect('main'),
      archiveArchitect('designer', { cmd: 'agy', profile: 'one-off', harness: 'agy', command: '["agy"]' }),
    ]), WS, { workspaceSessions: new Set() });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) return;
    expect(recorded.adjustments).toEqual([]);
    expect(recorded.startsFresh).toEqual(['main', 'designer']);

    const unrecorded = validateRows(archiveRows([archiveArchitect('main'), archiveArchitect('designer', { cmd: 'agy' })]), WS, { workspaceSessions: new Set() });
    expect(unrecorded.ok && unrecorded.adjustments.map((a) => [a.row, a.change])).toEqual([['designer', 'left-out']]);
  });
});

describe.skipIf(onWindows)('Spec 2178 — an exported then imported architect keeps its record', () => {
  it('the target row holds the profile and one-off records, and a default architect is unrecorded there', async () => {
    const ws = WS;
    const raw = readRaw(seedSource(ws, [
      { id: 'main', cmd: 'claude --dangerously-skip-permissions', session: null, launch: DEFAULT_CLAUDE },
      { id: 'reviewer', cmd: 'codex', session: null, launch: CODEX_PROFILE },
      { id: 'designer', cmd: 'agy', session: null, launch: AGY_ONE_OFF },
    ]));
    const exported = classifyExportRows(raw, { carriedSessions: new Map() });
    expect(exported.leftOut).toEqual([]);

    const target = new Database(':memory:');
    target.exec(GLOBAL_SCHEMA);
    const home = join(scratch, 'target-home');
    mkdirSync(home, { recursive: true });
    try {
      const answer = await answerImportRecords(JSON.parse(JSON.stringify({
        workspacePath: ws,
        rows: exported.rows,
        source: { towerId: null, towerSlug: null, hostname: 'source.example.invalid' },
        exportedAt: '2026-12-10T01:00:00.000Z',
        archiveSha256: 'a'.repeat(64),
        conversationFolders: [],
        trustOffer: null,
      })), {
        db: () => target,
        homeDir: () => home,
        stateDir: () => join(scratch, 'target-state'),
        activeWorkspaces: async () => [],
        now: () => Date.UTC(2026, 11, 10, 2, 0, 0),
      });
      expect(answer.body).toMatchObject({ ok: true });

      const rows = (target.prepare('SELECT * FROM architect WHERE workspace_path = ? ORDER BY id').all(ws) as DbArchitect[])
        .map((r) => [r.id, dbArchitectToArchitectState(r).launch]);
      expect(rows).toEqual([
        ['designer', AGY_ONE_OFF],
        ['main', undefined],
        ['reviewer', CODEX_PROFILE],
      ]);
    } finally {
      target.close();
    }
  });
});

describe.skipIf(onWindows)("import and a builder's launch record, a file in its worktree", () => {
  const worktree = (name: string, record?: LaunchRecord) => {
    const dir = join(scratch, '.builders', name);
    mkdirSync(dir, { recursive: true });
    if (record) writeBuilderLaunchRecord(dir, record);
    return dir;
  };
  const entry = (relPath: string, type: 'file' | 'symlink' = 'file') => ({ part: 'workspace' as const, type, relPath });
  const recordOf = (name: string) => `.builders/${name}/${BUILDER_LAUNCH_FILE}`;

  it("disowns a default's, so the builder is unrecorded until a start here records it; keeps a profile's and a one-off's", () => {
    const [onDefault, onProfile, onOneOff] = [worktree('spir-1', DEFAULT_CLAUDE), worktree('spir-2', CODEX_PROFILE), worktree('spir-3', AGY_ONE_OFF)];
    disownDefaultBuilderRecords(scratch, ['spir-1', 'spir-2', 'spir-3'].map((name) => entry(recordOf(name))));
    expect(readBuilderLaunchRecord(onDefault)).toEqual({ missing: true });
    expect(builderLaunchFields(onDefault)).toMatchObject({ profile: null, launchUnreadable: null });
    expect(readBuilderLaunchRecord(onProfile)).toEqual({ record: CODEX_PROFILE });
    expect(readBuilderLaunchRecord(onOneOff)).toEqual({ record: AGY_ONE_OFF });

    writeBuilderLaunchRecord(onDefault, DEFAULT_CLAUDE);
    expect(readBuilderLaunchRecord(onDefault)).toEqual({ record: DEFAULT_CLAUDE });
  });

  it('leaves one it cannot read as it is, so the resume refuses here too', () => {
    const dir = worktree('spir-1');
    writeFileSync(join(dir, BUILDER_LAUNCH_FILE), '{ not json');
    disownDefaultBuilderRecords(scratch, [entry(recordOf('spir-1'))]);
    expect(readFileSync(join(dir, BUILDER_LAUNCH_FILE), 'utf8')).toBe('{ not json');
  });

  it('never follows a record that came as a link, nor touches one that is not in a worktree', () => {
    const outside = worktree('../elsewhere', DEFAULT_CLAUDE);
    const linked = worktree('spir-1');
    symlinkSync(join(outside, BUILDER_LAUNCH_FILE), join(linked, BUILDER_LAUNCH_FILE));
    writeBuilderLaunchRecord(scratch, DEFAULT_CLAUDE);
    disownDefaultBuilderRecords(scratch, [entry(recordOf('spir-1'), 'symlink'), entry(BUILDER_LAUNCH_FILE)]);
    expect(lstatSync(join(linked, BUILDER_LAUNCH_FILE)).isSymbolicLink()).toBe(true);
    expect(readBuilderLaunchRecord(outside)).toEqual({ record: DEFAULT_CLAUDE });
    expect(readBuilderLaunchRecord(scratch)).toEqual({ record: DEFAULT_CLAUDE });
  });
});
