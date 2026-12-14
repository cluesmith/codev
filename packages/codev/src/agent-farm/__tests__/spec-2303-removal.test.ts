/**
 * Spec 2303: removing a workspace keeps its Attention history, and nothing of it reaches a workspace
 * made again at the same path. The real purge, store and reader on a temporary database.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { AttentionHistoryEntry } from '@cluesmith/codev-types';
import { countLogged, recordList } from '../db/attention-log.js';
import { readRequests, readThreads, recordQuestion, recordRequest, recordRequestDone } from '../db/attention-thread.js';
import { canonicalizeWorkspacePathRows } from '../db/canonicalize-workspace-paths.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { readAttentionHistory } from '../servers/attention-history.js';
import { loggedList } from '../servers/decisions/logged-list.js';
import { answerRemoveRecords, purgeWorkspaceRecords, type WorkspaceRemovalDeps } from '../servers/workspace-removal.js';

const WS = path.resolve('/w/shop');
const OTHER = path.resolve('/w/app');
const TABLES = ['known_workspaces', 'attention_item', 'attention_item_text', 'attention_item_ruling', 'attention_thread', 'attention_request_done', 'attention_removed_workspace'];

let db: Database.Database;
let now: number;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  now = Date.UTC(2026, 11, 1);
  register(WS);
  register(OTHER);
});

afterEach(() => db.close());

function register(workspacePath: string, addressName: string | null = null): void {
  db.prepare('INSERT INTO known_workspaces (workspace_path, name, address_name) VALUES (?, ?, ?)').run(workspacePath, path.basename(workspacePath), addressName);
}

const item = (id: string, word = '') => `### ${id} · About ${id}\n\nBody.\n\n**Your word:** \`yes\`${word && `\n${word}`}\n`;
const record = (ws: string, ...items: string[]) => recordList(db, ws, loggedList(`## Open\n\n${items.join('\n')}`), { now: (now += 1000) });
const request = (ws: string, id: string) =>
  recordRequest(db, { workspacePath: ws, to: 'main', text: `Words of ${id}`, requestId: `press-${id}` }, () => {}, { now: (now += 1000), newId: () => id });
const purge = (ws = WS) => purgeWorkspaceRecords(db, ws, (now += 1000));
const everything = () => TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

function history(workspace: string): AttentionHistoryEntry[] {
  const answer = readAttentionHistory(db, { workspace, open: true });
  if (!answer.ok) throw new Error(answer.message);
  return answer.entries;
}

/** Windows' step at startup, with a speller that would take a removed workspace's key for its path. */
function respellPaths(): void {
  const canonicalize = (p: string) => (p.startsWith('removed:') ? WS : p);
  canonicalizeWorkspacePathRows(db, { canonicalize, cronTaskId: (ws, name) => `${ws}:${name}`, isAlive: () => false });
}

/** Two items, one of them ruled, an open request and an ended one, with a question on an item. */
function fill(ws = WS): void {
  record(ws, item('web-1'), item('web-2', 'yes'));
  recordQuestion(db, { workspacePath: ws, itemId: 'web-1', to: 'main', text: 'Why?', requestId: 'ask-1' }, () => {}, (now += 1000));
  request(ws, 'request.0000000a');
  request(ws, 'request.0000000b');
  recordRequestDone(db, ws, 'request.0000000b', (now += 1000));
}

describe('Spec 2303 — removing a workspace keeps its Attention history', () => {
  it('whole, listed by the name and the path it had, and says how much', () => {
    fill();
    fill(OTHER);
    const others = () => TABLES.slice(1).map((t) => (db.prepare(`SELECT * FROM ${t}`).all() as Array<{ workspace_path?: string }>).filter((r) => r.workspace_path === OTHER));
    const before = history('shop');
    const beforeOthers = others();

    expect(purge()).toMatchObject({ registry: 1, attentionKept: { name: 'shop', items: 2, requests: 2 } });

    const kept = history('shop');
    expect(history(WS)).toEqual(kept);
    const removedAt = new Date(now).toISOString();
    expect(kept.map((e) => [e.id, e.outcome, e.workspace])).toEqual([
      ['web-1', 'workspace-removed', { path: WS, name: 'shop', removedAt }],
      ['request.0000000a', 'workspace-removed', { path: WS, name: 'shop', removedAt }],
      ['request.0000000b', 'ended', { path: WS, name: 'shop', removedAt }],
      ['web-2', 'ruled', { path: WS, name: 'shop', removedAt }],
    ]);
    for (const entry of kept) {
      const was = before.find((e) => e.id === entry.id)!;
      expect([entry.title, entry.texts, entry.rulings, entry.qa, entry.startedAt]).toEqual([was.title, was.texts, was.rulings, was.qa, was.startedAt]);
    }
    expect(others()).toEqual(beforeOthers);
  });

  it('under the name it was given, when it had one', () => {
    db.prepare("UPDATE known_workspaces SET address_name = 'storefront' WHERE workspace_path = ?").run(WS);
    fill();
    expect(purge().attentionKept?.name).toBe('storefront');
    expect(history('storefront')).toHaveLength(4);
  });

  it('a workspace made again at its path has none of it, also once Tower respells its paths', () => {
    fill();
    purge();
    register(WS);
    expect(readRequests(db, WS, { includeDone: true })).toEqual([]);
    expect(readThreads(db, WS, ['web-1']).size).toBe(0);
    expect(countLogged(db, WS)).toBeNull();

    record(WS, item('web-1'));
    expect(history('shop').filter((e) => e.workspace.removedAt === null).map((e) => [e.id, e.outcome, e.qa])).toEqual([['web-1', 'open', []]]);

    const before = everything();
    respellPaths();
    expect(everything()).toEqual(before);
  });

  it('the same path removed twice leaves two logs, both found by its name, also once Tower respells its paths', () => {
    fill();
    purge();
    register(WS);
    record(WS, item('web-9'));
    expect(purge().attentionKept).toEqual({ name: 'shop', items: 1, requests: 0 });
    expect(new Set(history('shop').map((e) => e.workspace.removedAt)).size).toBe(2);
    const kept = history('shop');
    expect(kept).toHaveLength(5);
    respellPaths();
    expect(history('shop')).toEqual(kept);
  });

  it('requests alone, or questions on an item that closed before the log, are kept too', () => {
    request(WS, 'request.0000000c');
    expect(purge().attentionKept).toEqual({ name: 'shop', items: 0, requests: 1 });
    recordQuestion(db, { workspacePath: OTHER, itemId: 'ops-1', to: 'main', text: 'Why?', requestId: 'ask-2' }, () => {}, now);
    expect(purge(OTHER).attentionKept).toEqual({ name: 'app', items: 0, requests: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM attention_thread WHERE workspace_path LIKE 'removed:%'").get()).toEqual({ n: 2 });
  });

  it('with nothing logged it says nothing and writes no row', () => {
    expect(purge()).not.toHaveProperty('attentionKept');
    expect(db.prepare('SELECT * FROM attention_removed_workspace').all()).toEqual([]);
  });

  it('a purge that fails part-way leaves every record as it was', () => {
    fill();
    const before = everything();
    db.exec(`CREATE TRIGGER refuse BEFORE DELETE ON known_workspaces BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    expect(() => purge()).toThrow('disk full');
    expect(everything()).toEqual(before);
  });
});

describe('Spec 2303 — the removal route', () => {
  const purged: string[] = [];
  const deps = (): WorkspaceRemovalDeps => ({
    db: () => db,
    knownWorkspaces: () => [WS, OTHER],
    lookupName: () => { throw new Error('not asked'); },
    liveTerminals: () => [],
    towerShellpers: async () => [],
    exists: () => false,
    now: () => now,
    peerOutbox: { heldFrom: () => [], dismiss: () => 'not-held' },
    onPurged: (ws) => purged.push(ws),
  });

  it('its check says what would be kept and changes nothing; its purge says what was, and which workspace', async () => {
    fill();
    const before = everything();
    const kept = { name: 'shop', items: 2, requests: 2 };
    expect((await answerRemoveRecords({ workspacePath: WS, dryRun: true }, deps())).body).toMatchObject({ check: { attentionKept: kept } });
    expect(everything()).toEqual(before);
    const empty = await answerRemoveRecords({ workspacePath: OTHER, dryRun: true }, deps());
    expect(empty.body).not.toHaveProperty('check.attentionKept');
    expect((await answerRemoveRecords({ workspacePath: WS }, deps())).body).toMatchObject({ purged: { attentionKept: kept } });
    expect(purged).toEqual([WS]);
  });
});
