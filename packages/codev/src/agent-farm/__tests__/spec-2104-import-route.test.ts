/**
 * Spec 2104 (plan phase 5): Tower's import route, `POST /api/workspaces/import-records`, over a
 * scratch database, a scratch home holding the conversation folders and a scratch workspace.
 *
 * - It validates for itself everything it is given (I2a, I3, the source), never trusting the CLI.
 * - I4 (rows): an existing row for the path in each of the five tables, and an explicit address
 *   name taken, are each refused naming the item; a shared basename is accepted; `dryRun` lists
 *   every refusal and writes nothing.
 * - Against the files in place: an architect session with no transcript, a conversation folder
 *   an import may not record, and a trust-offer path that is not a known path are refused.
 * - I5: one transaction writes every row with `imported_from` and runtime columns reset, the
 *   import record and one held first message per architect (C3); a failure before commit leaves
 *   no row.
 * - The trust offer's answer (F2) is recorded once.
 *
 * The HTTP wiring through a real Tower is `spec-2104-import-route.e2e.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ImportRecordsResponse, WorkspaceRows } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue } from '../db/mailbox.js';
import { getWorkspaceImport, insertWorkspaceImport } from '../state.js';
import { getTaskId } from '../servers/tower-cron.js';
import { TUNNEL_PROXY_HEADER } from '../lib/tunnel-client.js';
import { answerImportRecords, handleImportRecords, type WorkspaceImportDeps } from '../servers/workspace-import.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

const onWindows = process.platform === 'win32';
const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
const OPS_SESSION = '22222222-2222-4222-8222-222222222222';
const BUILDER_SESSION = '44444444-4444-4444-8444-444444444444';
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0, 0);
const SOURCE = { towerId: 'tw-1', towerSlug: 'far', hostname: 'far.example.invalid' };
const EXPORTED_AT = '2026-12-08T01:15:00.000Z';
const SHA = 'ab'.repeat(32);

let scratch: string;
let home: string;
let projects: string;
let ws: string;
let db: Database.Database;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-route-')));
  home = join(scratch, 'home');
  projects = join(home, '.claude', 'projects');
  ws = join(scratch, 'work', 'repo');
  mkdirSync(join(ws, '.builders', 'spir-7'), { recursive: true });
  writeFileSync(join(ws, '.builders', 'spir-7', '.git'), 'gitdir: ../../.git/worktrees/spir-7\n');
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});

afterEach(() => {
  db.close();
  rmSync(scratch, { recursive: true, force: true });
});

function rows(): WorkspaceRows {
  return {
    known_workspaces: { workspace_path: ws, name: 'repo', address_name: 'myrepo' },
    architect: [
      { id: 'main', session_id: MAIN_SESSION, cmd: 'claude --dangerously-skip-permissions', started_at: '2026-12-01T00:00:00.000Z' },
      { id: 'ops', session_id: OPS_SESSION, cmd: 'claude', started_at: '2026-12-01T00:01:00.000Z' },
      { id: 'cx', session_id: null, cmd: '/opt/homebrew/bin/codex --full-auto', started_at: '2026-12-01T00:02:00.000Z' },
    ],
    builders: [{
      workspace_path: ws, id: 'spir-7', name: 'Spec 7', status: 'implementing', phase: 'implement',
      worktree: join(ws, '.builders', 'spir-7'), branch: 'builder/spir-7', type: 'spec', task_text: 'Build it',
      protocol_name: 'spir', issue_number: '7', spawned_by_architect: 'ops',
      started_at: '2026-12-01T01:00:00.000Z', updated_at: '2026-12-01T02:00:00.000Z',
    }],
    cron_tasks: [{ task_name: 'nightly', enabled: 1 }, { task_name: 'backup', enabled: 0 }],
  };
}

/** The conversation folders an import created, with the transcripts it put there. */
function placeConversations(sessions: string[] = [MAIN_SESSION, OPS_SESSION]): string[] {
  const own = join(projects, encodeClaudeProjectDir(ws));
  const builder = join(projects, encodeClaudeProjectDir(join(ws, '.builders', 'spir-7')));
  mkdirSync(own, { recursive: true });
  mkdirSync(builder, { recursive: true });
  for (const id of sessions) writeFileSync(join(own, `${id}.jsonl`), '{}\n');
  mkdirSync(join(own, 'memory'));
  writeFileSync(join(builder, `${BUILDER_SESSION}.jsonl`), '{}\n');
  return [own, builder];
}

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspacePath: ws,
    rows: rows(),
    source: SOURCE,
    exportedAt: EXPORTED_AT,
    archiveSha256: SHA,
    conversationFolders: [],
    trustOffer: null,
    ...overrides,
  };
}

function deps(overrides: Partial<WorkspaceImportDeps> = {}): WorkspaceImportDeps {
  return {
    db: () => db,
    homeDir: () => home,
    stateDir: () => join(scratch, 'tower-state'),
    activeWorkspaces: async () => [],
    now: () => T0,
    ...overrides,
  };
}

function count(table: string, workspacePath = ws): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_path = ?`).get(workspacePath) as { n: number }).n;
}

const IMPORT_TABLES = ['known_workspaces', 'architect', 'builders', 'cron_tasks', 'workspace_imports', 'mailbox'];

function expectNothingWritten(): void {
  for (const table of IMPORT_TABLES) expect(count(table), table).toBe(0);
}

function refusalsOf(body: ImportRecordsResponse): Array<[string, string]> {
  if (body.ok) throw new Error(`expected refusals, got ${JSON.stringify(body)}`);
  return body.refusals.map((r) => [r.code, r.item]);
}

/** Another workspace's rows in every table, to show an import touches none of them. */
function seedOther(path: string, addressName: string | null = null): void {
  db.prepare('INSERT INTO known_workspaces (workspace_path, name, address_name) VALUES (?, ?, ?)').run(path, path.split('/').pop(), addressName);
  db.prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd) VALUES (?, 'main', 7, 7, 'claude')").run(path);
}

// ============================================================================
// I5: the write
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 import route: the write (I5)', () => {
  it('writes every row in one go: imported_from set, runtime columns reset, the import record and one held first message per architect', async () => {
    const folders = placeConversations();
    seedOther('/elsewhere/other');
    const answer = await answerImportRecords(request({
      conversationFolders: folders,
      trustOffer: [ws, join(ws, '.builders', 'spir-7')],
    }), deps());
    expect(answer).toEqual({
      status: 200,
      body: { ok: true, dryRun: false, workspacePath: ws, written: { architects: 3, builders: 1, cronTasks: 2, firstMessages: 3 } },
    });

    const importedFrom = JSON.stringify({ ...SOURCE, exportedAt: EXPORTED_AT });
    expect(db.prepare('SELECT workspace_path, name, address_name, last_launched_at IS NOT NULL AS launched FROM known_workspaces WHERE workspace_path = ?').get(ws))
      .toEqual({ workspace_path: ws, name: 'repo', address_name: 'myrepo', launched: 1 });
    expect(db.prepare('SELECT id, pid, port, cmd, started_at, terminal_id, session_id, imported_from FROM architect WHERE workspace_path = ? ORDER BY started_at').all(ws)).toEqual([
      { id: 'main', pid: 0, port: 0, cmd: 'claude --dangerously-skip-permissions', started_at: '2026-12-01T00:00:00.000Z', terminal_id: null, session_id: MAIN_SESSION, imported_from: importedFrom },
      { id: 'ops', pid: 0, port: 0, cmd: 'claude', started_at: '2026-12-01T00:01:00.000Z', terminal_id: null, session_id: OPS_SESSION, imported_from: importedFrom },
      { id: 'cx', pid: 0, port: 0, cmd: '/opt/homebrew/bin/codex --full-auto', started_at: '2026-12-01T00:02:00.000Z', terminal_id: null, session_id: null, imported_from: importedFrom },
    ]);
    expect(db.prepare('SELECT * FROM builders WHERE workspace_path = ?').all(ws)).toEqual([{
      workspace_path: ws, id: 'spir-7', name: 'Spec 7', port: 0, pid: 0, status: 'implementing', phase: 'implement',
      worktree: join(ws, '.builders', 'spir-7'), branch: 'builder/spir-7', type: 'spec', task_text: 'Build it',
      protocol_name: 'spir', issue_number: '7', terminal_id: null, spawned_by_architect: 'ops',
      started_at: '2026-12-01T01:00:00.000Z', updated_at: '2026-12-01T02:00:00.000Z', imported_from: importedFrom,
    }]);
    expect(db.prepare('SELECT * FROM cron_tasks WHERE workspace_path = ? ORDER BY task_name').all(ws)).toEqual([
      { id: getTaskId(ws, 'backup'), workspace_path: ws, task_name: 'backup', last_run: null, last_result: null, last_output: null, enabled: 0 },
      { id: getTaskId(ws, 'nightly'), workspace_path: ws, task_name: 'nightly', last_run: null, last_result: null, last_output: null, enabled: 1 },
    ]);
    expect(getWorkspaceImport(ws, db)).toEqual({
      workspacePath: ws,
      source: SOURCE,
      exportedAt: EXPORTED_AT,
      importedAt: new Date(T0).toISOString(),
      archiveSha256: SHA,
      conversationFolders: folders,
      trustOffer: [ws, join(ws, '.builders', 'spir-7')],
      trustAnsweredAt: null,
      cutoverAt: null,
    });
    const mail = db.prepare('SELECT to_agent, from_agent, from_workspace, status, reason FROM mailbox WHERE workspace_path = ? ORDER BY to_agent').all(ws);
    expect(mail).toEqual(['cx', 'main', 'ops'].map((agent) => ({
      to_agent: agent, from_agent: 'af-import', from_workspace: ws, status: 'held', reason: 'no-live-pty',
    })));
    // The other workspace is untouched.
    expect(count('known_workspaces', '/elsewhere/other')).toBe(1);
    expect(count('architect', '/elsewhere/other')).toBe(1);
  });

  it('records no trust offer when there is none', async () => {
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations(), trustOffer: [] }), deps());
    expect(answer.status).toBe(200);
    expect(getWorkspaceImport(ws, db)?.trustOffer).toBeNull();
  });

  it('C3: the queued message carries the copy notice and the source, with the scheduled-task paragraph only when the conversation was carried', async () => {
    await answerImportRecords(request({ conversationFolders: placeConversations() }), deps());
    const bodies = new Map((db.prepare('SELECT to_agent, body, formatted_message FROM mailbox WHERE workspace_path = ?').all(ws) as Array<{ to_agent: string; body: string; formatted_message: string }>)
      .map((row) => [row.to_agent, row]));
    const main = bodies.get('main')!;
    expect(main.body).toContain('You are a copy of architect main of this workspace, resumed from an export of far taken 2026-12-08T01:15:00.000Z');
    expect(main.body).toContain('The original may still be live on far');
    expect(main.body).toContain('CronList');
    expect(main.formatted_message).toContain('af-import');
    expect(main.formatted_message).toContain(main.body);

    const cx = bodies.get('cx')!;
    expect(cx.body).toContain('You are a copy of architect cx of this workspace, started fresh from an export of far taken 2026-12-08T01:15:00.000Z');
    expect(cx.body).not.toContain('CronList');
  });

  it('leaves no row when a failure is injected before commit', async () => {
    let calls = 0;
    const failing: WorkspaceImportDeps['enqueue'] = (database, input, now) => {
      calls += 1;
      if (calls === 2) throw new Error('injected failure before commit');
      return enqueue(database, input, now);
    };
    await expect(answerImportRecords(request({ conversationFolders: placeConversations() }), deps({ enqueue: failing })))
      .rejects.toThrow('injected failure before commit');
    expect(calls).toBe(2);
    expectNothingWritten();
  });

  it('maps a key conflict met inside the transaction to a refusal, writing nothing', async () => {
    // Reached only if a row appears between the in-transaction checks and the inserts; the
    // enqueue seam stands in for that writer.
    const conflicting: WorkspaceImportDeps['enqueue'] = (database) => {
      database.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES (?, ?, 'nightly')").run(getTaskId(ws, 'nightly'), ws);
      throw new Error('not reached');
    };
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations() }), deps({ enqueue: conflicting }));
    expect(answer.status).toBe(409);
    expect(refusalsOf(answer.body)).toEqual([['ROW_EXISTS', ws]]);
    expectNothingWritten();
  });

  it('maps an address-name index conflict met inside the transaction to NAME_TAKEN, writing nothing', async () => {
    const taking: WorkspaceImportDeps['enqueue'] = (database) => {
      database.prepare("INSERT INTO known_workspaces (workspace_path, name, address_name) VALUES ('/elsewhere/alpha', 'alpha', 'myrepo')").run();
      throw new Error('not reached');
    };
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations() }), deps({ enqueue: taking }));
    expect(answer.status).toBe(409);
    expect(refusalsOf(answer.body)).toEqual([['NAME_TAKEN', ws]]);
    expectNothingWritten();
    expect(count('known_workspaces', '/elsewhere/alpha')).toBe(0);
  });

  it('tells Tower\'s windows once the rows are written, and only then', async () => {
    let told = 0;
    await answerImportRecords(request({ dryRun: true }), deps({ onImported: () => { told += 1; } }));
    expect(told).toBe(0);
    await answerImportRecords(request({ conversationFolders: placeConversations() }), deps({ onImported: () => { told += 1; } }));
    expect(told).toBe(1);
  });
});

// ============================================================================
// I4: never overwrites
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 import route: never overwrites (I4)', () => {
  const seedOne: Record<string, (path: string) => void> = {
    known_workspaces: (path) => db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'repo')").run(path),
    workspace_imports: (path) => insertWorkspaceImport(db, {
      workspacePath: path, source: SOURCE, exportedAt: EXPORTED_AT, importedAt: EXPORTED_AT, archiveSha256: SHA,
      conversationFolders: [], trustOffer: null, trustAnsweredAt: null, cutoverAt: null,
    }),
    architect: (path) => db.prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd) VALUES (?, 'old-one', 0, 0, 'claude')").run(path),
    builders: (path) => db.prepare("INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, 'bugfix-3', 'x', ?, 'b')").run(path, `${path}/.builders/bugfix-3`),
    cron_tasks: (path) => db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES ('c-old', ?, 'stale')").run(path),
  };

  for (const table of Object.keys(seedOne)) {
    it(`refuses an existing ${table} row for the path, naming it, and writes nothing`, async () => {
      seedOne[table](ws);
      const before = Object.fromEntries(IMPORT_TABLES.map((t) => [t, count(t)]));
      const answer = await answerImportRecords(request({ conversationFolders: placeConversations() }), deps());
      expect(answer.status).toBe(409);
      expect(refusalsOf(answer.body)).toEqual([['ROW_EXISTS', table]]);
      if (!answer.body.ok) expect(answer.body.refusals[0].message).toContain(ws);
      if (table === 'architect' && !answer.body.ok) expect(answer.body.refusals[0].message).toContain('old-one');
      expect(Object.fromEntries(IMPORT_TABLES.map((t) => [t, count(t)]))).toEqual(before);
    });
  }

  it('refuses an explicit address name another workspace already has as its name', async () => {
    seedOther('/elsewhere/alpha', 'myrepo');
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations() }), deps());
    expect(answer.status).toBe(409);
    expect(refusalsOf(answer.body)).toEqual([['NAME_TAKEN', 'myrepo']]);
    expectNothingWritten();
  });

  it('refuses an explicit address name that is an unnamed workspace\'s directory name', async () => {
    seedOther('/elsewhere/myrepo');
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations() }), deps());
    expect(refusalsOf(answer.body)).toEqual([['NAME_TAKEN', 'myrepo']]);
  });

  it('refuses an explicit address name held by a running workspace Tower has no row for', async () => {
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations() }), deps({
      activeWorkspaces: async () => ['/running/myrepo'],
    }));
    expect(refusalsOf(answer.body)).toEqual([['NAME_TAKEN', 'myrepo']]);
  });

  it('accepts a basename shared with another workspace when the archive has no explicit name', async () => {
    seedOther('/elsewhere/repo');
    const plain = rows();
    plain.known_workspaces.address_name = null;
    const answer = await answerImportRecords(request({ rows: plain, conversationFolders: placeConversations() }), deps({
      activeWorkspaces: async () => ['/elsewhere/repo'],
    }));
    expect(answer.status).toBe(200);
    expect(count('known_workspaces')).toBe(1);
  });

  it('dryRun lists every refusal at once and writes nothing', async () => {
    for (const table of Object.keys(seedOne)) seedOne[table](ws);
    seedOther('/elsewhere/alpha', 'myrepo');
    const bad = rows();
    bad.builders[0].status = 'running';
    const before = Object.fromEntries(IMPORT_TABLES.map((t) => [t, count(t)]));
    const answer = await answerImportRecords(request({ rows: bad, dryRun: true }), deps());
    expect(answer.status).toBe(400);
    expect(refusalsOf(answer.body)).toEqual([
      ['INVALID_ROW', 'builders row spir-7'],
      ['ROW_EXISTS', 'known_workspaces'],
      ['ROW_EXISTS', 'workspace_imports'],
      ['ROW_EXISTS', 'architect'],
      ['ROW_EXISTS', 'builders'],
      ['ROW_EXISTS', 'cron_tasks'],
    ]);
    expect(Object.fromEntries(IMPORT_TABLES.map((t) => [t, count(t)]))).toEqual(before);
  });

  it('dryRun names a taken address name beside the existing rows', async () => {
    seedOne.known_workspaces(ws);
    seedOther('/elsewhere/alpha', 'myrepo');
    const answer = await answerImportRecords(request({ dryRun: true }), deps());
    expect(answer.status).toBe(409);
    expect(refusalsOf(answer.body)).toEqual([['ROW_EXISTS', 'known_workspaces'], ['NAME_TAKEN', 'myrepo']]);
    // A refused dry run still names this Tower, so import can say which Tower refused.
    expect(answer.body).toMatchObject({ ok: false, tower: { stateDir: join(scratch, 'tower-state') } });
  });

  it("dryRun reports the import record it holds, with its archive hash, so a lost answer is settled by this import's own record", async () => {
    // Rows of the path that no import wrote: no record.
    seedOne.known_workspaces(ws);
    const unrelated = await answerImportRecords(request({ dryRun: true }), deps());
    expect(unrelated.body).toMatchObject({ ok: false, imported: null });
    db.prepare('DELETE FROM known_workspaces').run();
    // After a real import: its record, with the hash the import sent.
    expect((await answerImportRecords(request({ conversationFolders: placeConversations() }), deps())).status).toBe(200);
    const after = await answerImportRecords(request({ dryRun: true }), deps());
    expect(after.body).toMatchObject({ ok: false, imported: { archiveSha256: SHA } });
  });

  it('a request refused before it is read as a dry run names no Tower', async () => {
    const answer = await answerImportRecords(request({ dryRun: true, archiveSha256: 'not-hex' }), deps());
    expect(answer.status).toBe(400);
    expect(answer.body).not.toHaveProperty('tower');
  });

  it('dryRun passes, writing nothing, when nothing is in the way; no conversation file is needed yet', async () => {
    const answer = await answerImportRecords(request({ dryRun: true }), deps());
    expect(answer).toEqual({ status: 200, body: { ok: true, dryRun: true, tower: { stateDir: join(scratch, 'tower-state') }, imported: null } });
    expectNothingWritten();
  });

  it('re-checks inside the transaction: a row another writer added after the checks is still refused', async () => {
    const folders = placeConversations();
    // The address-name lookup runs just before the transaction; another writer gets in then.
    const answer = await answerImportRecords(request({ conversationFolders: folders }), deps({
      activeWorkspaces: async () => {
        seedOne.cron_tasks(ws);
        return [];
      },
    }));
    expect(refusalsOf(answer.body)).toEqual([['ROW_EXISTS', 'cron_tasks']]);
    expect(count('known_workspaces')).toBe(0);
    expect(count('mailbox')).toBe(0);
  });
});

// ============================================================================
// It never trusts the CLI
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 import route: validates what it is given', () => {
  it('refuses rows that fail row validation, naming each', async () => {
    const bad = rows();
    bad.architect[0].session_id = 'not-a-uuid';
    bad.cron_tasks.push({ task_name: 'nightly', enabled: 1 });
    const answer = await answerImportRecords(request({ rows: bad, conversationFolders: placeConversations() }), deps());
    expect(answer.status).toBe(400);
    expect(refusalsOf(answer.body)).toEqual([['INVALID_ROW', 'architect row main'], ['INVALID_ROW', 'cron_tasks row nightly']]);
    expectNothingWritten();
  });

  it('refuses a Windows workspace path (I3)', async () => {
    const answer = await answerImportRecords(request({ workspacePath: 'C:\\work\\repo' }), deps());
    expect(answer.status).toBe(400);
    expect(refusalsOf(answer.body)).toEqual([['WORKSPACE_PATH', 'workspacePath']]);
    if (!answer.body.ok) expect(answer.body.refusals[0].message).toContain('Windows path');
  });

  it('refuses on Windows, a trust answer included, writing nothing (E2)', async () => {
    forceHostPlatform('win32');
    const message = 'Importing a workspace is not supported on Windows: a workspace moves by absolute path, and Windows paths, links and conversation folders are not handled yet.';
    for (const body of [request({ conversationFolders: placeConversations() }), request({ dryRun: true }), { workspacePath: ws, answerTrust: { at: '2026-12-10T08:00:00.000Z' } }]) {
      const answer = await answerImportRecords(body, deps());
      expect(answer.status).toBe(400);
      expect(answer.body).toEqual({ ok: false, refusals: [{ code: 'BAD_REQUEST', item: 'request', message }] });
    }
    expectNothingWritten();
  });

  it('refuses a request of the wrong shape', async () => {
    const cases: Array<[unknown, string]> = [
      [null, 'JSON object'],
      [[], 'JSON object'],
      [request({ extra: 1 }), 'unknown field: extra'],
      [request({ archiveSha256: 'xyz' }), 'archiveSha256'],
      [request({ source: { towerId: null, towerSlug: null } }), 'source'],
      [request({ source: { ...SOURCE, hostname: 'far\u001b[201~' } }), 'source.hostname'],
      [request({ exportedAt: 'last week' }), 'exportedAt'],
      [request({ conversationFolders: 'all' }), 'conversationFolders'],
      [request({ trustOffer: [1] }), 'trustOffer'],
      [request({ dryRun: 'yes' }), 'dryRun'],
    ];
    for (const [body, needle] of cases) {
      const answer = await answerImportRecords(body, deps());
      expect(answer.status, needle).toBe(400);
      expect(refusalsOf(answer.body)[0][0], needle).toBe('BAD_REQUEST');
      if (!answer.body.ok) expect(answer.body.refusals[0].message, needle).toContain(needle);
    }
    expectNothingWritten();
  });

  it('refuses an architect session whose transcript is not in place', async () => {
    const answer = await answerImportRecords(request({ conversationFolders: placeConversations([OPS_SESSION]) }), deps());
    expect(answer.status).toBe(400);
    expect(refusalsOf(answer.body)).toEqual([['SESSION_NOT_CARRIED', 'architect row main']]);
    expectNothingWritten();
  });

  it('refuses transcripts in a folder this import did not create', async () => {
    const [own, builder] = placeConversations();
    const answer = await answerImportRecords(request({ conversationFolders: [builder] }), deps());
    // ops would be left out (C8), which would also hand its builder to main.
    expect(refusalsOf(answer.body)).toEqual([
      ['SESSION_NOT_CARRIED', 'architect row main'],
      ['SESSION_NOT_CARRIED', 'architect row ops'],
      ['SESSION_NOT_CARRIED', 'builders row spir-7'],
    ]);
    expect(own).toBeTruthy();
  });

  it('refuses, naming it, a listed workspace conversation folder that is not in place', async () => {
    const own = join(projects, encodeClaudeProjectDir(ws));
    const answer = await answerImportRecords(request({ conversationFolders: [own] }), deps());
    expect(answer.status).toBe(400);
    expect(refusalsOf(answer.body)).toEqual([
      ['SESSION_NOT_CARRIED', 'architect row main'],
      ['SESSION_NOT_CARRIED', 'architect row ops'],
      ['SESSION_NOT_CARRIED', 'builders row spir-7'],
      ['CONVERSATION_FOLDER', own],
    ]);
  });

  it('refuses a session-capable sibling with no session, which C8 leaves out', async () => {
    const sent = rows();
    sent.architect[1].session_id = null;
    const answer = await answerImportRecords(request({ rows: sent, conversationFolders: placeConversations() }), deps());
    expect(refusalsOf(answer.body)).toEqual([
      ['SESSION_NOT_CARRIED', 'architect row ops'],
      ['SESSION_NOT_CARRIED', 'builders row spir-7'],
    ]);
  });

  it('refuses a conversation folder an import may not record: outside the projects folder, not this workspace\'s, missing, a link, or listed twice', async () => {
    const [own, builder] = placeConversations();
    const strangers = join(projects, '-somewhere-else');
    mkdirSync(strangers);
    const linked = join(projects, `${encodeClaudeProjectDir(ws)}-linked`);
    symlinkSync(own, linked);
    const cases: Array<[string, string]> = [
      [join(home, 'notes'), 'is not a folder directly under'],
      [join(projects, encodeClaudeProjectDir(ws), 'memory'), 'is not a folder directly under'],
      [strangers, 'is not named for'],
      [join(projects, `${encodeClaudeProjectDir(ws)}-gone`), 'does not exist'],
      [linked, 'is not a folder'],
      [own, 'is listed more than once'],
    ];
    for (const [folder, needle] of cases) {
      const answer = await answerImportRecords(request({ conversationFolders: [own, builder, folder] }), deps());
      expect(answer.status, folder).toBe(400);
      expect(refusalsOf(answer.body), folder).toEqual([['CONVERSATION_FOLDER', folder]]);
      if (!answer.body.ok) expect(answer.body.refusals[0].message).toContain(needle);
    }
    expectNothingWritten();
  });

  it('refuses a trust-offer path that is not a known path of the workspace in place, or one listed twice', async () => {
    const folders = placeConversations();
    mkdirSync(join(ws, '.builders', 'not-a-worktree'));
    for (const [offer, item] of [
      [[ws, '/home/someone'], '/home/someone'],
      [[join(ws, '.builders', 'not-a-worktree')], join(ws, '.builders', 'not-a-worktree')],
      [[ws, ws], ws],
    ] as Array<[string[], string]>) {
      const answer = await answerImportRecords(request({ conversationFolders: folders, trustOffer: offer }), deps());
      expect(refusalsOf(answer.body)).toEqual([['TRUST_OFFER', item]]);
    }
    expectNothingWritten();
  });
});

// ============================================================================
// The trust offer's answer (F2)
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 import route: recording the trust offer\'s answer', () => {
  const AT = '2026-12-09T08:00:00.000Z';

  it('records the answer once, and says when it was already answered', async () => {
    await answerImportRecords(request({ conversationFolders: placeConversations(), trustOffer: [ws] }), deps());
    expect(await answerImportRecords({ workspacePath: ws, answerTrust: { at: AT } }, deps())).toEqual({ status: 200, body: { ok: true, trustAnswered: true } });
    expect(getWorkspaceImport(ws, db)?.trustAnsweredAt).toBe(AT);
    expect(await answerImportRecords({ workspacePath: ws, answerTrust: { at: '2026-12-10T08:00:00.000Z' } }, deps()))
      .toEqual({ status: 200, body: { ok: true, trustAnswered: false } });
    expect(getWorkspaceImport(ws, db)?.trustAnsweredAt).toBe(AT);
  });

  it('refuses an answer for a workspace with no import record, and an answer of the wrong shape', async () => {
    const none = await answerImportRecords({ workspacePath: ws, answerTrust: { at: AT } }, deps());
    expect(none.status).toBe(404);
    expect(refusalsOf(none.body)).toEqual([['NOT_IMPORTED', ws]]);
    for (const body of [
      { workspacePath: ws, answerTrust: { at: 'now' } },
      { workspacePath: ws, answerTrust: { at: AT, yes: true } },
      { workspacePath: ws, answerTrust: { at: AT }, dryRun: true },
    ]) {
      expect((await answerImportRecords(body, deps())).status).toBe(400);
    }
  });
});

// ============================================================================
// The HTTP handler
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 import route: the handler', () => {
  /** A request whose body arrives in chunks of `chunkBytes` bytes. */
  function incoming(body: string, chunkBytes: number, headers: http.IncomingHttpHeaders = {}): http.IncomingMessage {
    const bytes = Buffer.from(body, 'utf8');
    let at = 0;
    return Object.assign(new Readable({
      read() {
        if (at >= bytes.length) {
          this.push(null);
          return;
        }
        this.push(bytes.subarray(at, at + chunkBytes));
        at += chunkBytes;
      },
    }), { headers }) as unknown as http.IncomingMessage;
  }

  function response(): { res: http.ServerResponse; done: Promise<{ status: number; body: ImportRecordsResponse }> } {
    let status = 0;
    let resolve!: (value: { status: number; body: ImportRecordsResponse }) => void;
    const done = new Promise<{ status: number; body: ImportRecordsResponse }>((r) => { resolve = r; });
    const res = {
      writeHead(code: number) { status = code; return this; },
      end(text: string) { resolve({ status, body: JSON.parse(text) as ImportRecordsResponse }); },
    } as unknown as http.ServerResponse;
    return { res, done };
  }

  it('reads a request over Tower\'s usual 1 MiB limit, multi-byte text split across chunks included', async () => {
    const big = rows();
    big.builders[0].task_text = `${'é'.repeat(300_000)}${'x'.repeat(300_000)}`;
    big.builders.push({
      ...big.builders[0], id: 'spir-8', worktree: join(ws, '.builders', 'spir-8'), branch: 'builder/spir-8',
      task_text: `${'x'.repeat(1)}${'漢'.repeat(200_000)}`,
    });
    const folders = placeConversations();
    const { res, done } = response();
    await handleImportRecords(incoming(JSON.stringify(request({ rows: big, conversationFolders: folders })), 4095), res, deps());
    const answer = await done;
    expect(answer.status).toBe(200);
    const body = JSON.stringify(request({ rows: big, conversationFolders: folders }));
    expect(Buffer.byteLength(body)).toBeGreaterThan(1024 * 1024);
    const stored = db.prepare('SELECT task_text FROM builders WHERE workspace_path = ? ORDER BY id').all(ws) as Array<{ task_text: string }>;
    expect(stored.map((row) => row.task_text)).toEqual(big.builders.map((row) => row.task_text));
  });

  it('answers 500 naming the failure, with nothing written, when the write fails', async () => {
    const { res, done } = response();
    const failing: WorkspaceImportDeps['enqueue'] = () => { throw new Error('disk full'); };
    await handleImportRecords(incoming(JSON.stringify(request({ conversationFolders: placeConversations() })), 65536), res, deps({ enqueue: failing }));
    const answer = await done;
    expect(answer.status).toBe(500);
    expect(refusalsOf(answer.body)).toEqual([['WRITE_FAILED', 'request']]);
    if (!answer.body.ok) expect(answer.body.refusals[0].message).toContain('disk full');
    expectNothingWritten();
  });

  it("refuses a request that came through Codev Cloud's tunnel, writing nothing; the same request locally is written", async () => {
    const folders = placeConversations();
    const tunnel = { [TUNNEL_PROXY_HEADER]: '1' };
    const refusal = { ok: false, refusals: [{ code: 'NOT_OVER_TUNNEL', item: 'request', message: "Importing a workspace is done on this Tower's own machine, not through Codev Cloud." }] };
    for (const body of [request({ conversationFolders: folders }), request({ dryRun: true }), { workspacePath: ws, answerTrust: { at: EXPORTED_AT } }]) {
      const { res, done } = response();
      await handleImportRecords(incoming(JSON.stringify(body), 65536, tunnel), res, deps());
      expect(await done).toEqual({ status: 403, body: refusal });
    }
    expectNothingWritten();
    const { res, done } = response();
    await handleImportRecords(incoming(JSON.stringify(request({ conversationFolders: folders })), 65536), res, deps());
    expect((await done).status).toBe(200);
  });

  it('answers 400 for a body that is not JSON', async () => {
    const { res, done } = response();
    await handleImportRecords(incoming('{not json', 64), res, deps());
    expect(await done).toEqual({ status: 400, body: { ok: false, refusals: [{ code: 'BAD_REQUEST', item: 'request', message: 'Invalid JSON' }] } });
  });
});
