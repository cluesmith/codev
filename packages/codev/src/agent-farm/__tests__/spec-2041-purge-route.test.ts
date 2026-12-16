/**
 * Spec 2041 (plan phase 8): Tower's purge route, `POST /api/workspaces/remove-records`.
 *
 * It checks for itself, whatever the caller did before: it refuses a workspace Tower does not
 * know, one whose directory still exists, and one with anything still running (a live terminal,
 * a terminal-session row, a shellper working in its tree, or a process table it cannot read).
 * Once the directory is gone and nothing runs, it removes every record kind in one transaction
 * and dismisses held mail, leaving every other workspace's records and the delivered history.
 *
 * Unsent mail (architect's ruling, 2 Dec 2026): what the workspace's agents sent that has not left
 * yet, messages waiting for another Tower and delayed sends not yet due, is counted by the check
 * and cancelled by the purge, dismissed and kept; a message whose relay call is in flight is left
 * to its answer and named.
 */

import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { recordRequest, recordRequestDone, recordRequestTracked } from '../db/attention-thread.js';
import { enqueue, markDelivered } from '../db/mailbox.js';
import { getOutbox, insertOutbox, putGrant, listGrants, resolveOutbox } from '../peer/store.js';
import { heldOutboxForWorkspace } from '../peer/surfaces.js';
import { getRegisteredWorkspaces, insertWorkspaceImport } from '../state.js';
import { findRegisteredWorkspace } from '../utils/workspace-address.js';
import {
  answerRemoveRecords,
  type PeerOutboxPort,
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
  // A request the owner sent, tracked (Spec 2299) and ended (Spec 2269): one thread entry, one press
  // of Track and one ended request. The entry and the ended request are kept under another key (Spec
  // 2303), so none is left under this one; the press goes with the workspace.
  const request = recordRequest(db, { workspacePath, to: 'main', text: 'Why?', requestId: 'press-1' }, () => {}, { now: T0 });
  if (!request.recorded) throw new Error('unreachable');
  recordRequestTracked(db, { workspacePath, id: request.id }, () => {}, T0);
  recordRequestDone(db, workspacePath, request.id, T0);
  // Spec 2296: what was last compared of its Attention list, an untold change, and a notification about an
  // item of it, with what one browser made of it.
  db.prepare("INSERT INTO attention_seen (workspace_path, kind, item_id, title, state) VALUES (?, 'workspace', '', '', '{}')").run(workspacePath);
  db.prepare("INSERT INTO attention_changes (at, workspace_path, kind, item_id, what, title) VALUES (?, ?, 'item', 'main-1', 'filed', 'Ship?')").run(T0, workspacePath);
  db.prepare("INSERT INTO notifications (id, at, sender, workspace_path, item_id, title, text) VALUES (?, ?, 'manager', ?, 'main-1', 'alpha', 'Ship?')").run(`n-${workspacePath}`, T0, workspacePath);
  db.prepare("INSERT INTO notification_shows (notification_id, browser, name, channel, state, at) VALUES (?, 'b-1', 'Chrome on Mac', 'browser-tab', 'shown', ?)").run(`n-${workspacePath}`, T0);
  // Spec 2104: an imported workspace's record goes with the others.
  insertWorkspaceImport(db, {
    workspacePath,
    source: { towerId: null, towerSlug: 'far', hostname: 'far.example.invalid' },
    exportedAt: '2026-12-01T00:00:00.000Z',
    importedAt: '2026-12-02T00:00:00.000Z',
    archiveSha256: 'a'.repeat(64),
    conversationFolders: [],
    trustOffer: null,
    trustAnsweredAt: null,
    cutoverAt: null,
  });
  putGrant(db, { peerTowerId: PEER, scope: 'architects', workspacePath, architect: null, mode: 'deliver' }, T0);
  const held = (toAgent: string) =>
    enqueue(db, { workspacePath, toAgent, body: 'b', formattedMessage: 'f', reason: 'busy' }, T0);
  held('architect');
  held('spir-1');
  const delivered = held('architect');
  markDelivered(db, delivered.id, T0);
}

/**
 * The outbox as Tower wires it, over the real rows: held messages found by the sending
 * workspace, dismissed as `Outbox.dismiss` does, except one whose relay call is "in flight".
 */
function outboxOver(db: Database.Database, inFlight: ReadonlySet<string> = new Set()): PeerOutboxPort {
  return {
    heldFrom: (workspacePath) => heldOutboxForWorkspace(db, workspacePath).map((row) => row.messageId),
    dismiss: (messageId) => {
      if (inFlight.has(messageId)) return 'in-flight';
      const done = resolveOutbox(db, messageId, { state: 'dismissed', outcome: null, reason: null, attempted: false }, T0 + 1000);
      return done ? 'dismissed' : 'not-held';
    },
  };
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
    lookupName: (written) => findRegisteredWorkspace(written, getRegisteredWorkspaces(db)),
    liveTerminals: () => [],
    towerShellpers: async () => [],
    exists: () => false,
    now: () => T0 + 1000,
    peerOutbox: outboxOver(db),
    ...overrides,
  };
  return { db, deps };
}

/** The fixture's one request, kept as Attention history (Spec 2303). */
const KEPT = { name: 'alpha', items: 0, requests: 1 };

const NO_UNSENT = { peerMessages: 0, delayedSends: 0 };

/** A message from `workspacePath`'s architect waiting here for the peer. */
function waitingForPeer(db: Database.Database, messageId: string, workspacePath: string): void {
  insertOutbox(db, {
    messageId,
    peerTowerId: PEER,
    toAddress: 'afx://far/ws:architect',
    fromAddress: null,
    payload: new Uint8Array([1]),
    sentAt: T0,
    fromWorkspacePath: workspacePath,
    fromAgent: 'architect',
  }, T0);
}

/** A delayed send from `from`'s architect to `to`'s, due at `notBefore`. */
function delayedSend(db: Database.Database, from: string, to: string, notBefore: number): string {
  return enqueue(db, {
    workspacePath: to, toAgent: 'architect', body: 'b', formattedMessage: 'f', reason: null,
    fromAgent: 'architect', fromWorkspace: from, notBefore,
  }, T0).id;
}

function statusOf(db: Database.Database, id: string): string {
  return (db.prepare('SELECT status FROM mailbox WHERE id = ?').get(id) as { status: string }).status;
}

function count(db: Database.Database, table: string, workspacePath: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_path = ?`).get(workspacePath) as { n: number }).n;
}

const RECORD_TABLES = [
  'known_workspaces', 'architect', 'builders', 'file_tabs', 'cron_tasks', 'workspace_imports', 'attention_thread', 'attention_request_done', 'attention_request_tracked',
  'attention_seen', 'attention_changes', 'notifications',
];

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
      // The fixture's workspace came by import (Spec 2104), so the check carries its record (C7).
      body: {
        ok: true,
        dryRun: true,
        check: { workspacePath: WS, remains: [], otherWorkspaces: [OTHER], unsent: NO_UNSENT, importRecord: { copy: true, conversationFolders: [] }, attentionKept: KEPT },
      },
    });
    expectUntouched(db, WS);
  });

  it("with a name, also answers which registered workspace it names, as afx send looks one up (architect's ruling, 2 Dec 2026)", async () => {
    const { db, deps } = setup({ exists: () => true });
    const named = (name: unknown) => answerRemoveRecords({ workspacePath: '/elsewhere/alpha', dryRun: true, name }, deps);

    expect((await named('alpha')).body).toMatchObject({ ok: true, dryRun: true, check: { named: { ok: true, workspacePath: WS } } });
    expect((await named('ALPHA')).body).toMatchObject({ check: { named: { ok: true, workspacePath: WS } } });
    expect((await named('gamma')).body).toMatchObject({ check: { named: { ok: false, code: 'NOT_FOUND' } } });
    expect((await named(7)).status).toBe(400);
    // Asked without a name, the check carries none.
    const plain = await answerRemoveRecords({ workspacePath: WS, dryRun: true }, deps);
    expect(plain.body).not.toHaveProperty('check.named');
    expectUntouched(db, WS);
  });

  it('removes every record kind but the Attention history, dismisses held mail, and leaves every other workspace alone', async () => {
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
          importRecords: 1,
          trackRecords: 1,
          attentionSeen: 1,
          attentionChanges: 1,
          notifications: 1,
          attentionKept: KEPT,
          peerGrants: 1,
          heldMailDismissed: 2,
          cancelled: { peerMessages: 0, delayedSends: 0, peerMessagesInFlight: [] },
        },
      },
    });
    for (const table of RECORD_TABLES) expect(count(db, table, WS), table).toBe(0);
    expect(db.prepare('SELECT notification_id FROM notification_shows').all()).toEqual([{ notification_id: `n-${OTHER}` }]);
    expect(listGrants(db).map((g) => g.workspacePath)).toEqual([null, OTHER]);

    // Held mail is dismissed, never delivered; it and the delivered history stay as history.
    const mail = db.prepare('SELECT status, resolved_at FROM mailbox WHERE workspace_path = ? ORDER BY status').all(WS) as Array<{ status: string; resolved_at: number }>;
    expect(mail.map((m) => m.status)).toEqual(['delivered', 'dismissed', 'dismissed']);
    expect(mail.filter((m) => m.status === 'dismissed').every((m) => m.resolved_at === T0 + 1000)).toBe(true);

    expectUntouched(db, OTHER);
  });
});

describe("Spec 2041 — unsent mail is cancelled (architect's ruling, 2 Dec 2026)", () => {
  const DUE_LATER = T0 + 60 * 60 * 1000;

  function seedUnsent(db: Database.Database) {
    waitingForPeer(db, 'msg-ws-1', WS);
    waitingForPeer(db, 'msg-ws-2', WS);
    waitingForPeer(db, 'msg-other', OTHER);
    return {
      undue: delayedSend(db, WS, OTHER, DUE_LATER),
      // Already due: it waits in the recipient's mailbox, sent; its delivery is the recipient's.
      due: delayedSend(db, WS, OTHER, T0),
      fromOther: delayedSend(db, OTHER, OTHER, DUE_LATER),
    };
  }

  it('the check counts what the workspace sent that has not left, and changes nothing', async () => {
    const { db, deps } = setup({ exists: () => true });
    const ids = seedUnsent(db);
    const answer = await answerRemoveRecords({ workspacePath: WS, dryRun: true }, deps);
    expect(answer.body).toMatchObject({ ok: true, dryRun: true, check: { unsent: { peerMessages: 2, delayedSends: 1 } } });
    expect(getOutbox(db, 'msg-ws-1')!.state).toBe('held');
    expect(statusOf(db, ids.undue)).toBe('held');
  });

  it('a workspace Tower does not know has none counted: nothing of it would be purged', async () => {
    const { db, deps } = setup();
    seedUnsent(db);
    const answer = await answerRemoveRecords({ workspacePath: '/work/unknown', dryRun: true }, deps);
    expect(answer.body).toEqual({ ok: true, dryRun: true, check: { workspacePath: null, remains: [], otherWorkspaces: [WS, OTHER] } });
  });

  it("the purge dismisses its messages for other Towers and its delayed sends not yet due, leaving everyone else's", async () => {
    const { db, deps } = setup();
    const ids = seedUnsent(db);
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer.body).toMatchObject({
      ok: true,
      purged: { cancelled: { peerMessages: 2, delayedSends: 1, peerMessagesInFlight: [] } },
    });
    expect(getOutbox(db, 'msg-ws-1')!.state).toBe('dismissed');
    expect(getOutbox(db, 'msg-ws-2')!.state).toBe('dismissed');
    expect(getOutbox(db, 'msg-other')!.state).toBe('held');
    expect(statusOf(db, ids.undue)).toBe('dismissed');
    expect(statusOf(db, ids.due)).toBe('held');
    expect(statusOf(db, ids.fromOther)).toBe('held');
  });

  it('a message whose relay call is in flight is left to its answer, and named', async () => {
    const { db, deps } = setup();
    seedUnsent(db);
    deps.peerOutbox = outboxOver(db, new Set(['msg-ws-2']));
    const answer = await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(answer.body).toMatchObject({ purged: { cancelled: { peerMessages: 1, peerMessagesInFlight: ['msg-ws-2'] } } });
    expect(getOutbox(db, 'msg-ws-2')!.state).toBe('held');
  });

  it('tells Tower once the records are purged, and not on a refusal or a dry run', async () => {
    const told: string[] = [];
    const { deps } = setup({ onPurged: () => told.push('purged') });
    await answerRemoveRecords({ workspacePath: WS, dryRun: true }, deps);
    await answerRemoveRecords({ workspacePath: WS }, { ...deps, exists: () => true });
    expect(told).toEqual([]);
    await answerRemoveRecords({ workspacePath: WS }, deps);
    expect(told).toEqual(['purged']);
  });

  it('an outbox that fails stops the purge before any record is removed', async () => {
    const { db, deps } = setup();
    seedUnsent(db);
    deps.peerOutbox = { ...outboxOver(db), dismiss: () => { throw new Error('outbox down'); } };
    await expect(answerRemoveRecords({ workspacePath: WS }, deps)).rejects.toThrow('outbox down');
    expectUntouched(db, WS);
  });
});
