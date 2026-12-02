/**
 * Spec 2041 (plan phase 8): Tower's purge route, `POST /api/workspaces/remove-records`.
 *
 * It checks for itself, whatever the caller did before: it refuses a workspace Tower does not
 * know, one whose directory still exists, and one with anything still running (a live terminal,
 * a terminal-session row, a shellper working in its tree, or a process table it cannot read).
 * Once the directory is gone and nothing runs, it removes every record kind in one transaction
 * and dismisses held mail, leaving every other workspace's records and the delivered history.
 */

import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue, markDelivered } from '../db/mailbox.js';
import { putGrant, listGrants } from '../peer/store.js';
import {
  answerRemoveRecords,
  type LiveTerminal,
  type TowerShellper,
  type WorkspaceRemovalDeps,
} from '../servers/workspace-removal.js';

const WS = '/work/alpha';
const OTHER = '/work/beta';
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0, 0);
const PEER = '01JDEVVM0000000000000000AA';

function seedWorkspace(db: Database.Database, workspacePath: string): void {
  db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, ?)").run(workspacePath, workspacePath.split('/').pop());
  db.prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd) VALUES (?, 'main', 0, 0, 'claude')").run(workspacePath);
  db.prepare(
    "INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, 'spir-1', 'spir-1', ?, 'builder/spir-1')",
  ).run(workspacePath, `${workspacePath}/.builders/spir-1`);
  db.prepare("INSERT INTO file_tabs (id, workspace_path, file_path, created_at) VALUES (?, ?, ?, ?)").run(
    `tab-${workspacePath}`, workspacePath, `${workspacePath}/README.md`, T0,
  );
  db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES (?, ?, 'nightly')").run(`cron-${workspacePath}`, workspacePath);
  putGrant(db, { peerTowerId: PEER, scope: 'architects', workspacePath, architect: null, mode: 'deliver' }, T0);
  const held = (toAgent: string) =>
    enqueue(db, { workspacePath, toAgent, body: 'b', formattedMessage: 'f', reason: 'busy' }, T0);
  held('architect');
  held('spir-1');
  const delivered = held('architect');
  markDelivered(db, delivered.id, T0);
}

function setup(overrides: Partial<WorkspaceRemovalDeps> = {}) {
  const db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  seedWorkspace(db, WS);
  seedWorkspace(db, OTHER);
  // A grant for every workspace on the Tower is not this workspace's to take away.
  putGrant(db, { peerTowerId: PEER, scope: 'all', workspacePath: null, architect: null, mode: 'deliver' }, T0);
  const deps: WorkspaceRemovalDeps = {
    db: () => db,
    knownWorkspaces: () => [WS, OTHER],
    liveTerminals: () => [],
    towerShellpers: async () => [],
    exists: () => false,
    now: () => T0 + 1000,
    ...overrides,
  };
  return { db, deps };
}

function count(db: Database.Database, table: string, workspacePath: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_path = ?`).get(workspacePath) as { n: number }).n;
}

const RECORD_TABLES = ['known_workspaces', 'architect', 'builders', 'file_tabs', 'cron_tasks'];

function expectUntouched(db: Database.Database, workspacePath: string): void {
  for (const table of RECORD_TABLES) expect(count(db, table, workspacePath), table).toBe(1);
  expect(listGrants(db).filter((g) => g.workspacePath === workspacePath)).toHaveLength(1);
  const held = db.prepare("SELECT COUNT(*) AS n FROM mailbox WHERE workspace_path = ? AND status = 'held'").get(workspacePath) as { n: number };
  expect(held.n).toBe(2);
}

describe('Spec 2041 — the purge route refuses', () => {
  it('a workspace whose directory still exists, and changes nothing', async () => {
    const { db, deps } = setup({ exists: (p) => p === WS });
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ ok: false, code: 'DIRECTORY_EXISTS' });
    expectUntouched(db, WS);
  });

  it('a workspace that still runs: a live terminal in its builder worktree', async () => {
    const live: LiveTerminal = { workspacePath: `${WS}/.builders/spir-1`, kind: 'architect', name: 'main', terminalId: 't-1', pid: 4242 };
    const { db, deps } = setup({ liveTerminals: () => [live] });
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ ok: false, code: 'RUNNING' });
    if (answer.body.ok) throw new Error('unreachable');
    expect(answer.body.check?.remains).toEqual(['live architect terminal main (terminal t-1, pid 4242)']);
    expectUntouched(db, WS);
  });

  it('a workspace whose stop left a terminal-session row behind, naming it', async () => {
    const { db, deps } = setup();
    db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, role_id) VALUES ('t-9', ?, 'builder', 'spir-1')").run(WS);
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer.body).toMatchObject({ ok: false, code: 'RUNNING' });
    expect(answer.body.ok ? '' : answer.body.error).toContain('terminal-session record for builder spir-1 (terminal t-9');
    expectUntouched(db, WS);
  });

  it('a workspace with a shellper of this Tower still working in its tree', async () => {
    const shellpers: TowerShellper[] = [
      { pid: 777, cwd: `${WS}/.builders/spir-1` },
      { pid: 778, cwd: OTHER },
      { pid: 779, cwd: `${WS}-sibling` },
    ];
    const { db, deps } = setup({ towerShellpers: async () => shellpers });
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    if (answer.body.ok) throw new Error('expected a refusal');
    expect(answer.body.code).toBe('RUNNING');
    expect(answer.body.check?.remains).toEqual([`shellper process 777 running in ${WS}/.builders/spir-1`]);
    expectUntouched(db, WS);
  });

  it('when the process table cannot be read: a process that cannot be ruled out counts as running', async () => {
    const { db, deps } = setup({ towerShellpers: async () => { throw new Error('ps failed'); } });
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer.body).toMatchObject({ ok: false, code: 'RUNNING' });
    expect(answer.body.ok ? '' : answer.body.error).toContain('could not read the process table');
    expectUntouched(db, WS);
  });

  it('a workspace Tower does not know, and a relative or missing path', async () => {
    const { deps } = setup();
    expect((await answerRemoveRecords({ workspacePath: '/work/gamma' }, deps)).body).toMatchObject({ ok: false, code: 'NOT_KNOWN' });
    expect((await answerRemoveRecords({ workspacePath: `${WS}/.builders/spir-1` }, deps)).body).toMatchObject({ ok: false, code: 'NOT_KNOWN' });
    const relative = await answerRemoveRecords({ workspacePath: 'work/alpha' }, deps);
    expect(relative.status).toBe(400);
    expect(relative.body).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect((await answerRemoveRecords({}, deps)).status).toBe(400);
  });
});

describe('Spec 2041 — the purge route, once the directory is gone and nothing runs', () => {
  it('reports the check on a dry run and changes nothing', async () => {
    const { db, deps } = setup({ exists: () => true });
    const answer = await answerRemoveRecords({ workspacePath: WS, dryRun: true }, deps);
    expect(answer).toEqual({
      status: 200,
      body: { ok: true, dryRun: true, check: { workspacePath: WS, remains: [], otherWorkspaces: [OTHER] } },
    });
    expectUntouched(db, WS);
  });

  it('removes every record kind, dismisses held mail, and leaves every other workspace alone', async () => {
    const { db, deps } = setup();
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer).toEqual({
      status: 200,
      body: {
        ok: true,
        dryRun: false,
        workspacePath: WS,
        purged: {
          registry: 1,
          architects: 1,
          builders: 1,
          terminalSessions: 0,
          fileTabs: 1,
          cronTasks: 1,
          peerGrants: 1,
          heldMailDismissed: 2,
        },
      },
    });
    for (const table of RECORD_TABLES) expect(count(db, table, WS), table).toBe(0);
    expect(listGrants(db).map((g) => g.workspacePath)).toEqual([null, OTHER]);

    // Held mail is dismissed, never delivered; it and the delivered history stay as history.
    const mail = db.prepare('SELECT status, resolved_at FROM mailbox WHERE workspace_path = ? ORDER BY status').all(WS) as Array<{ status: string; resolved_at: number }>;
    expect(mail.map((m) => m.status)).toEqual(['delivered', 'dismissed', 'dismissed']);
    expect(mail.filter((m) => m.status === 'dismissed').every((m) => m.resolved_at === T0 + 1000)).toBe(true);

    expectUntouched(db, OTHER);
  });
});
