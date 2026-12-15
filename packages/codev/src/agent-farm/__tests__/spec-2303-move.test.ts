/**
 * Spec 2303: a workspace's Attention history moves with it. What export reads of one temporary database
 * goes, as JSON, through Tower's own import answer into another; the two logs then read the same. And
 * every way the archive's part can be wrong is refused, with nothing written.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttentionHistoryEntry, WorkspaceRows, WorkspaceRowsAttention } from '@cluesmith/codev-types';
import { rowsSizeRefusal } from '../commands/workspace-export.js';
import { recordList } from '../db/attention-log.js';
import { recordAnswer, recordQuestion, recordRequest, recordRequestDone } from '../db/attention-thread.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { archivedJson } from '../lib/workspace-archive/writer.js';
import { classifyExportRows, readRawExportRows, type ExportRowsRead } from '../lib/workspace-export/rows.js';
import { validateRows } from '../lib/workspace-import/validate.js';
import { readAttentionHistory } from '../servers/attention-history.js';
import { loggedList } from '../servers/decisions/logged-list.js';
import { answerImportRecords } from '../servers/workspace-import.js';

const onWindows = process.platform === 'win32';
const T0 = Date.UTC(2026, 11, 1);
/** Over the 64 KiB another column's value may reach. */
const LONG = 'A long item, kept whole. '.repeat(8192);

let root: string;
let ws: string;
let source: Database.Database;
let target: Database.Database;
let now: number;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2303-move-')));
  ws = join(root, 'shop');
  mkdirSync(ws);
  source = new Database(join(root, 'source.db'));
  target = new Database(':memory:');
  for (const db of [source, target]) db.exec(GLOBAL_SCHEMA);
  source.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'shop')").run(ws);
  now = T0;
});

afterEach(() => {
  source.close();
  target.close();
  rmSync(root, { recursive: true, force: true });
});

const tick = () => (now += 1000);
const item = (id: string, body = 'Body.', word = '') => `### ${id} · About ${id}\n\n${body}\n\n**Your word:** \`yes\`${word && `\n${word}`}\n`;
const record = (db: Database.Database, items: string[], ruled = '') =>
  recordList(db, ws, loggedList(`## Open\n\n${items.join('\n')}\n## Ruled\n\n${ruled}`), { now: tick() });

/** An item ruled and closed, one edited twice and left long, one open with a question answered twice; an open and an ended request. */
function fill(): void {
  record(source, [item('web-1'), item('web-2'), item('web-3')]);
  record(source, [item('web-1', 'Body.', 'yes, on Monday'), item('web-2', 'Edited.'), item('web-3')]);
  record(source, [item('web-2', LONG, 'why?'), item('web-3')], '- **web-1** (14 Dec) yes\n');
  record(source, [item('web-3')], '- **web-1** (14 Dec) yes → DONE\n');
  const question = { workspacePath: ws, itemId: 'web-3', to: 'main', text: 'Which day?', requestId: 'press-1' };
  recordQuestion(source, question, () => {}, tick());
  for (const text of ['Monday', 'Tuesday']) recordAnswer(source, { workspacePath: ws, itemId: 'web-3', number: 1, from: 'main', text }, tick());
  for (const id of ['request.0000000a', 'request.0000000b']) {
    recordRequest(source, { workspacePath: ws, to: 'main', text: `Words of ${id}`, requestId: `press-${id}` }, () => {}, { now: tick(), newId: () => id });
  }
  recordRequestDone(source, ws, 'request.0000000b', tick());
}

/** What export reads, through a read-only handle as the command opens one. */
function exported(): ExportRowsRead {
  const db = new Database(join(root, 'source.db'), { readonly: true });
  try {
    return classifyExportRows(readRawExportRows(db, ws), { carriedSessions: new Map() });
  } finally {
    db.close();
  }
}

/** The rows as they come out of an archive. */
const carried = (): WorkspaceRows => JSON.parse(archivedJson(exported().rows).toString('utf8')) as WorkspaceRows;

const post = (rows: unknown, dryRun = false) =>
  answerImportRecords(
    {
      workspacePath: ws, rows, source: { towerId: null, towerSlug: null, hostname: 'source-host' }, exportedAt: new Date(T0).toISOString(),
      archiveSha256: 'ab'.repeat(32), conversationFolders: [], trustOffer: null, ...(dryRun && { dryRun }),
    },
    { db: () => target, homeDir: () => root, stateDir: () => root, activeWorkspaces: async () => [], now: () => T0 },
  );

function history(db: Database.Database): AttentionHistoryEntry[] {
  const answer = readAttentionHistory(db, { open: true });
  if (!answer.ok) throw new Error(answer.message);
  return answer.entries;
}

const TABLES = ['attention_item', 'attention_item_text', 'attention_item_ruling', 'attention_thread', 'attention_request_done', 'known_workspaces'];
const written = () => TABLES.map((table) => (target.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

describe.skipIf(onWindows)('Spec 2303: the Attention history moves with its workspace', () => {
  it('reads the same on the other Tower, entry for entry, a 200 KiB text included', async () => {
    fill();
    const answer = await post(carried());
    expect(answer).toMatchObject({ status: 200, body: { ok: true, written: { attention: { items: 3, requests: 2 } } } });
    const moved = history(target);
    expect(moved).toEqual(history(source));
    expect(moved.map((entry) => [entry.id, entry.outcome])).toEqual([
      ['request.0000000b', 'ended'], ['request.0000000a', 'open'], ['web-2', 'ruled'], ['web-1', 'ruled'], ['web-3', 'open'],
    ]);
    expect(Buffer.byteLength(LONG)).toBeGreaterThan(200_000);
    expect(JSON.stringify(moved)).toContain(LONG);
  });

  it('goes on from there: the open item keeps its entry, and a request already ended stays ended', async () => {
    fill();
    await post(carried());
    const before = written();
    record(target, [item('web-3')], '- **web-1** (14 Dec) yes → DONE\n');
    expect(written()).toEqual(before);
    expect(recordRequestDone(target, ws, 'request.0000000b').outcome).toBe('already');
    expect(recordRequestDone(target, ws, 'request.0000000a').outcome).toBe('recorded');
  });

  it('gives a question new press and message ids, and carries no digest', async () => {
    fill();
    const text = archivedJson(exported().rows).toString('utf8');
    const ids = (db: Database.Database) => db.prepare("SELECT request_id, message_id FROM attention_thread WHERE kind = 'question' ORDER BY id").all() as Array<{ request_id: string; message_id: string }>;
    for (const { request_id, message_id } of ids(source)) for (const id of [request_id, message_id]) expect(text).not.toContain(`"${id}"`);
    expect(text).not.toContain('digest');
    await post(carried());
    expect(ids(target)).toHaveLength(ids(source).length);
    const digests = (db: Database.Database) => db.prepare('SELECT digest FROM attention_item_text ORDER BY item, id').all();
    expect(digests(target)).toEqual(digests(source));
  });

  it('a dry run checks it and writes nothing', async () => {
    fill();
    expect(await post(carried(), true)).toMatchObject({ status: 200, body: { ok: true, dryRun: true } });
    expect(written()).toEqual(TABLES.map(() => 0));
  });

  it('has no part when nothing is logged, and such an archive is taken as before', async () => {
    expect(Object.keys(exported().rows)).toEqual(['known_workspaces', 'architect', 'builders', 'cron_tasks']);
    const answer = await post(carried());
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).not.toContain('attention');
  });

  it('takes what an older source has: threads alone before v33, no ended requests before v32, nothing before v30', () => {
    fill();
    const drop = (...tables: string[]) => source.exec(tables.map((table) => `DROP TABLE ${table};`).join(''));
    const { thread, requestsDone } = exported().rows.attention!;
    drop('attention_item_text', 'attention_item_ruling', 'attention_item', 'attention_removed_workspace');
    expect(exported()).toMatchObject({ keepsItems: false, rows: { attention: { items: [], thread, requestsDone } } });
    drop('attention_request_done');
    expect(exported().rows.attention).toEqual({ items: [], thread, requestsDone: [] });
    drop('attention_thread');
    expect(exported().rows).not.toHaveProperty('attention');
  });

  it('is refused where Tower already has rows for the path, which stay as they are', async () => {
    fill();
    const rows = carried();
    record(target, [item('web-9')]);
    recordQuestion(target, { workspacePath: ws, itemId: 'web-9', to: 'main', text: 'Why?', requestId: 'p' }, () => {}, tick());
    const before = history(target);
    const answer = await post(rows);
    expect(answer.status).toBe(409);
    expect((answer.body as { refusals: Array<{ code: string; item: string }> }).refusals.map((r) => [r.code, r.item])).toEqual([
      ['ROW_EXISTS', 'attention_item'], ['ROW_EXISTS', 'attention_thread'],
    ]);
    expect(history(target)).toEqual(before);
  });
});

describe.skipIf(onWindows)('Spec 2303: a malformed Attention history is refused', () => {
  type Part = WorkspaceRowsAttention & Record<string, unknown>;
  const cases: Array<[string, (part: Part) => void, string]> = [
    ['an unknown list', (p) => { p.marks = []; }, 'attention: has the column "marks", which import does not carry'],
    ['a list that is none', (p) => { (p as Record<string, unknown>).items = {}; }, 'attention: "items" must be a list'],
    ['a missing column', (p) => { delete (p.items[0] as Partial<Part['items'][0]>).closing_line; }, 'attention row items #1: has no "closing_line" column'],
    ['an item that is no object', (p) => { (p.items as unknown[])[0] = 'web-1'; }, 'attention row items #1: is not an object'],
    ['an empty id', (p) => { p.items[0].item_id = ''; }, 'attention row items #1: "item_id" must be text, and not empty'],
    ['a time no date can hold', (p) => { p.items[0].first_seen_at = 9e15; }, 'attention row items #1: "first_seen_at" must be a time in whole milliseconds since 1970'],
    ['a time before 1970', (p) => { p.items[0].texts[0].at = -1; }, 'attention row items #1 text #1: "at" must be a time in whole milliseconds since 1970'],
    ['a closing line on an open item', (p) => { p.items[2].closing_line = 'x'; }, 'attention row items #3: has a closing line, though it never left the list'],
    ['an item with no text', (p) => { p.items[0].texts = []; }, 'attention row items #1: has no text'],
    ['an unknown kind', (p) => { (p.items[0].texts[0] as { kind: string }).kind = 'gossip'; }, 'attention row items #1 text #1: "kind" must be one of decision, task, information, operational, unknown'],
    ['an unknown route', (p) => { (p.items[0].rulings[0] as { route: string }).route = 'chat'; }, 'attention row items #1 ruling #1: "route" must be one of tab, file'],
    ['a word that is no text', (p) => { (p.items[0].rulings[0] as { word: unknown }).word = 7; }, 'attention row items #1 ruling #1: "word" must be text, and not empty, or null'],
    ['a question numbered 0', (p) => { p.thread[3].number = 0; }, "attention row thread #4: \"number\" must be a question's number, from 1"],
    ['one number asked twice', (p) => { p.thread.push({ ...p.thread[0], text: 'Other' }); }, 'attention row thread #6: is another question 1 on web-3'],
    ['one answer twice', (p) => { p.thread.push(p.thread[1]); }, 'attention row thread #6: is the same answer as thread #2'],
    ['an answer to nothing', (p) => { p.thread[1].number = 2; }, 'attention row thread #2: answers a question that is not in the archive'],
    ['the end of an item', (p) => { p.requestsDone[0].item_id = 'web-3'; }, 'attention row requestsDone #1: ends web-3, which is no request in the archive'],
    ['the end of no request', (p) => { p.requestsDone[0].item_id = 'request.ffffffff'; }, 'attention row requestsDone #1: ends request.ffffffff, which is no request in the archive'],
    ['one request ended twice', (p) => { p.requestsDone.push(p.requestsDone[0]); }, 'attention row requestsDone #2: ends request.0000000b again'],
  ];

  it.each(cases)('%s', async (_name, spoil, message) => {
    fill();
    const rows = carried();
    spoil(rows.attention as Part);
    const answer = await post(rows);
    expect(answer.status).toBe(400);
    expect((answer.body as { refusals: Array<{ code: string; message: string }> }).refusals).toEqual([
      expect.objectContaining({ code: 'INVALID_ROW', message: `rows.json ${message}` }),
    ]);
    expect(written()).toEqual(TABLES.map(() => 0));
  });

  it('refuses null for the part, says everything wrong at once, and prints no control character', () => {
    fill();
    const rows = carried();
    const refused = (attention: unknown) => {
      const checked = validateRows({ ...rows, attention }, ws, null);
      return checked.ok ? [] : checked.refusals.map((r) => r.message);
    };
    expect(refused(null)).toEqual(['rows.json attention: is not an object']);
    const part = rows.attention as Part;
    part.items[0].item_id = '';
    part.requestsDone.push({ item_id: 'request.\u001b[2J', at: T0 });
    const said = refused(part);
    expect(said).toHaveLength(2);
    expect(said.join('')).not.toContain('\u001b');
  });
});

describe.skipIf(onWindows)('Spec 2303: a history too large for an archive', () => {
  it('is refused by the bytes the archive would hold, naming the way to leave it out; without it, any size passes', () => {
    fill();
    const { rows } = exported();
    const bytes = archivedJson(rows).length;
    expect(rowsSizeRefusal(rows, bytes)).toBeNull();
    expect(rowsSizeRefusal(rows, bytes - 1)).toMatch(/with its Attention history.*--no-attention-history.*afx attention history --json/s);
    const { attention: _left, ...without } = rows;
    expect(rowsSizeRefusal(without, 1)).toBeNull();
  });
});
