/**
 * Spec 2338: the History route, GET …/api/decisions/history, against a real temporary workspace, decisions
 * file and database (test scenarios 8, 9 and 12; the stopped workspace and the tunnel are tower-routes'):
 * its parameters, refused before the file is read; the file's refusals, as GET …/api/decisions answers
 * them; the rows and a card, read under the workspace's exact key; and a read that writes nothing and
 * tells the Attention log nothing.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import Database from 'better-sqlite3';
import { DECISIONS_HISTORY_QUERY_MAX } from '@cluesmith/codev-types';
import { recordList, type RecordListOptions } from '../db/attention-log.js';
import { recordRequest, recordRequestDone } from '../db/attention-thread.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { readHistory, readHistoryCard, type HistoryFile } from '../servers/decisions/history.js';
import { loggedList, type LoggedList } from '../servers/decisions/logged-list.js';
import { fileZoneOf, parseDecisions } from '../servers/decisions/parse.js';
import { AttentionRecorder, SETTLE_MS, type AttentionLogPort } from '../servers/decisions/recorder.js';
import { handleDecisionsGet, handleDecisionsHistory } from '../servers/decisions/routes.js';
import type { ThreadReader } from '../servers/decisions/thread.js';

const T0 = Date.UTC(2026, 11, 1);
const at = (minutes: number) => T0 + minutes * 60_000;
const NOT_HERE = "This topic is not in this workspace's history.";

let tmpDir: string;
let origHome: string | undefined;
let workspace: string;
let other: string;
let decisionsFile: string;
let db: Database.Database;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'history-route-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
  workspace = path.join(tmpDir, 'workspace');
  other = path.join(tmpDir, 'other');
  decisionsFile = path.join(workspace, DEFAULT_DECISIONS_FILE);
  fs.mkdirSync(path.dirname(decisionsFile), { recursive: true });
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});

afterEach(() => {
  process.env.HOME = origHome;
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const item = (id: string, under = '', title = `About ${id}`) => `### ${id} · ${title}\n\nBody.\n\n**Your word:** \`yes\` / \`no\`${under ? `\n${under}` : ''}\n`;

/** A decisions file's text, as `main` writes it. */
const fileText = (items: string[], ruled: string[] = [], header = '') =>
  `# Decisions\n${header ? `\n${header}\n` : ''}\n## Open\n\n${items.join('\n')}\n## Ruled\n\n${ruled.join('\n')}\n`;

/** Tower's page reads the file at `minutes`: the log records what it holds. */
function record(minutes: number, items: string[], ws = workspace): void {
  recordList(db, ws, loggedList(fileText(items)), { now: at(minutes) });
}

function request(id: string, minutes: number, text: string, ws = workspace): void {
  recordRequest(db, { workspacePath: ws, to: 'main', text, requestId: `press-${id}` }, () => {}, { now: at(minutes), newId: () => id });
}

/** The log's entry number of item `id` in `ws`. */
const entryOf = (id: string, ws = workspace) =>
  (db.prepare('SELECT id FROM attention_item WHERE item_id = ? AND workspace_path = ?').get(id, ws) as { id: number }).id;

const WEB_1_LINE = '- **web-1** · About web-1 → `yes`';
const OLD_LINE = '- **old-1** · An old one → `no`';
const ZONE = '_Zone: Europe/Berlin_';

/**
 * This workspace: web-1 ruled `yes`, web-2 left with no ruling (its heading stamped in the file's zone),
 * web-9 still open, a request ended and one still open; its file names web-9 open and two lines, web-1's
 * and an old one. The other workspace: an item and a request, both ended.
 */
function fill(): string {
  const web2 = item('web-2', '', '2026-12-01 10:00 · Ship it?');
  record(0, [item('web-1'), web2, item('web-9')]);
  record(1, [item('web-1', 'yes'), web2, item('web-9')]);
  record(2, [item('web-9')]);
  request('request.0000000a', 3, 'Look at the backup');
  recordRequestDone(db, workspace, 'request.0000000a', at(4));
  request('request.0000000b', 5, 'Still open');
  record(0, [item('app-1')], other);
  record(1, [], other);
  request('request.0000000c', 2, 'Elsewhere', other);
  recordRequestDone(db, other, 'request.0000000c', at(3));
  const text = fileText([item('web-9')], [WEB_1_LINE, OLD_LINE], ZONE);
  fs.writeFileSync(decisionsFile, text);
  return text;
}

/** What History reads of a file's text, as the route must read it. */
const historyFile = (text: string): HistoryFile => ({ ruledMarkdown: parseDecisions(text).ruledMarkdown, zone: fileZoneOf(text) });

function writeConfig(config: unknown): void {
  fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
}

function makeRes() {
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    write: (data: string) => { body += data; },
    end: (data?: string) => { body += data ?? ''; },
  } as unknown as http.ServerResponse;
  return { res, status: () => status, json: () => JSON.parse(body) };
}

const reader = (log?: AttentionLogPort): ThreadReader => ({ db, workspacePath: workspace, architects: () => ['main'], workspaceName: () => 'one', log });

async function history(query = '', log?: AttentionLogPort) {
  const r = makeRes();
  await handleDecisionsHistory(r.res, workspace, new URLSearchParams(query), reader(log));
  return { status: r.status(), body: r.json() };
}

describe('Spec 2338 — the History route: its parameters', () => {
  it.each([
    ['q and topic together', 'q=web&topic=item:1'],
    ['q twice', 'q=web&q=ship'],
    ['topic twice', 'topic=item:1&topic=item:2'],
    ['an empty topic', 'topic='],
    ['a parameter it does not take', 'id=web-1'],
    ['a parameter it does not take, beside q', 'q=web&limit=5'],
    [`q of ${DECISIONS_HISTORY_QUERY_MAX + 1} characters`, `q=${'a'.repeat(DECISIONS_HISTORY_QUERY_MAX + 1)}`],
  ])('refuses %s as invalid-request, before the config or the file is read', async (_what, query) => {
    fill();
    // A config that does not load: had the file been located, the answer would be config-error.
    writeConfig('{ not json');
    const { status, body } = await history(query);
    expect(status).toBe(400);
    expect(body).toEqual({ ok: false, code: 'invalid-request', message: expect.any(String) });
  });

  it('refuses them the same with no decisions file at all, where the file would be not-found', async () => {
    expect((await history('topic=')).body.code).toBe('invalid-request');
    expect((await history('q=a&topic=item:1')).body.code).toBe('invalid-request');
    expect((await history('')).body.code).toBe('not-found');
  });

  it(`takes a q of ${DECISIONS_HISTORY_QUERY_MAX} characters`, async () => {
    fill();
    const { status, body } = await history(`q=${'a'.repeat(DECISIONS_HISTORY_QUERY_MAX)}`);
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, topics: [], more: false });
  });

  it('answers an empty q, and one of spaces alone, as no q: the latest topics', async () => {
    fill();
    const latest = (await history('')).body;
    expect(latest.topics.length).toBeGreaterThan(0);
    expect((await history('q=')).body).toEqual(latest);
    expect((await history('q=%20%20')).body).toEqual(latest);
  });
});

describe('Spec 2338 — the History route: the file', () => {
  it('refuses with no decisions file as GET decisions does, not-found, and tells the log nothing', async () => {
    fill();
    fs.rmSync(decisionsFile);
    const log = { seen: vi.fn(), ruled: vi.fn() };
    for (const query of ['', 'q=web', `topic=item:${entryOf('web-1')}`]) {
      const { status, body } = await history(query, log);
      expect(status).toBe(404);
      expect(body).toEqual({ ok: false, code: 'not-found', message: expect.stringContaining(DEFAULT_DECISIONS_FILE) });
    }
    expect(log.seen).not.toHaveBeenCalled();
    expect(log.ruled).not.toHaveBeenCalled();
  });

  it('refuses a configured path outside the workspace, outside-workspace', async () => {
    fill();
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), fileText([], [OLD_LINE]));
    writeConfig({ dashboard: { decisionsFile: '../outside.md' } });
    for (const query of ['', `topic=item:${entryOf('web-1')}`]) {
      const { status, body } = await history(query);
      expect(status).toBe(400);
      expect(body).toEqual({ ok: false, code: 'outside-workspace', message: expect.stringContaining('outside the workspace') });
    }
  });

  it('refuses a symlinked file whose target is outside the workspace, outside-workspace', async () => {
    fill();
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), fileText([], [OLD_LINE]));
    fs.rmSync(decisionsFile);
    fs.symlinkSync(path.join(tmpDir, 'outside.md'), decisionsFile);
    const { status, body } = await history('');
    expect(status).toBe(400);
    expect(body.code).toBe('outside-workspace');
  });

  it('refuses a config that does not load, config-error', async () => {
    fill();
    writeConfig('{ not json');
    for (const query of ['', `topic=item:${entryOf('web-1')}`]) {
      const { status, body } = await history(query);
      expect(status).toBe(500);
      expect(body).toEqual({ ok: false, code: 'config-error', message: expect.stringContaining('config') });
    }
  });

  it('reads the configured file, not the default one', async () => {
    fill();
    fs.mkdirSync(path.join(workspace, 'notes'));
    fs.writeFileSync(path.join(workspace, 'notes', 'decisions.md'), fileText([], ['- **elsewhere-1** · Configured']));
    writeConfig({ dashboard: { decisionsFile: 'notes/decisions.md' } });
    const lines = (await history('')).body.topics.filter((t: { type: string }) => t.type === 'line');
    // The default file's old-1 is not among them.
    expect(lines.map((t: { id: string }) => t.id)).toEqual(['elsewhere-1']);
  });
});

describe('Spec 2338 — the History route: rows', () => {
  it('answers the workspace\'s topics, newest first, then the lines no topic holds, read from the file as it is', async () => {
    const text = fill();
    const { status, body } = await history('');
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, ...readHistory(db, workspace, historyFile(text)) });
    expect(body.topics.map((t: { key: string; id: string; outcome: string | null }) => [t.key.split(':')[0], t.id, t.outcome])).toEqual([
      ['request', 'request.0000000a', 'ended'],
      ['item', 'web-2', 'closed'],
      ['item', 'web-1', 'ruled'],
      ['line', 'old-1', null],
    ]);
    expect(body.more).toBe(false);
  });

  it('answers a search with the matching topics, each saying whether its title holds the words', async () => {
    const text = fill();
    const { status, body } = await history('q=ship');
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, ...readHistory(db, workspace, historyFile(text), 'ship') });
    expect(body.topics.map((t: { id: string; inTitle: boolean }) => [t.id, t.inTitle])).toEqual([['web-2', true]]);
  });

  it('says there are more when more than fifty topics ended', async () => {
    const items = Array.from({ length: 51 }, (_, i) => item(`many-${i + 1}`));
    record(0, items);
    record(1, []);
    fs.writeFileSync(decisionsFile, fileText([]));
    const { body } = await history('');
    expect(body.topics).toHaveLength(50);
    expect(body.more).toBe(true);
  });

  it('answers only this workspace\'s topics, under its exact key', async () => {
    fill();
    const ids = (await history('')).body.topics.map((t: { id: string }) => t.id);
    expect(ids).not.toContain('app-1');
    expect(ids).not.toContain('request.0000000c');
    expect((await history('q=elsewhere')).body.topics).toEqual([]);
  });
});

describe('Spec 2338 — the History route: a topic opened', () => {
  it('answers an item\'s card, its stamp read in the file\'s zone, its line from the file', async () => {
    const text = fill();
    const key = `item:${entryOf('web-2')}`;
    const { status, body } = await history(`topic=${key}`);
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, topic: readHistoryCard(db, workspace, historyFile(text), key) });
    expect(body.topic).toMatchObject({ type: 'item', key, outcome: 'closed', ruling: null });
    expect(body.topic.item).toMatchObject({ id: 'web-2', question: 'Ship it?', writable: false, questionTo: null });
    expect(body.topic.item.stamp).toEqual({ raw: '2026-12-01 10:00', instant: '2026-12-01T09:00:00.000Z' });

    const ruled = (await history(`topic=item:${entryOf('web-1')}`)).body.topic;
    expect(ruled).toMatchObject({ type: 'item', outcome: 'ruled', ruling: { word: 'yes' }, closingLine: WEB_1_LINE });
  });

  it('answers a request the owner ended, with its thread', async () => {
    const text = fill();
    const { status, body } = await history('topic=request:request.0000000a');
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, topic: readHistoryCard(db, workspace, historyFile(text), 'request:request.0000000a') });
    expect(body.topic).toMatchObject({ type: 'request', request: { id: 'request.0000000a' }, doneAt: new Date(at(4)).toISOString() });
  });

  it.each([
    ['another workspace\'s item', () => `item:${entryOf('app-1', other)}`],
    ['another workspace\'s ended request', () => 'request:request.0000000c'],
    ['an item still open', () => `item:${entryOf('web-9')}`],
    ['a request still open', () => 'request:request.0000000b'],
    ['an entry that does not exist', () => 'item:999999'],
    ['a request that does not exist', () => 'request:request.000000ff'],
    ['a line, which has nothing to open', () => 'line:1'],
    ['a malformed key', () => 'web-1'],
    ['an entry number with a leading zero', () => `item:0${entryOf('web-1')}`],
  ])('refuses %s, not-found', async (_what, key) => {
    fill();
    const { status, body } = await history(`topic=${encodeURIComponent(key())}`);
    expect(status).toBe(404);
    expect(body).toEqual({ ok: false, code: 'not-found', message: NOT_HERE });
  });
});

describe('Spec 2338 — a History read writes nothing and tells the log nothing', () => {
  const TABLES = ['attention_item', 'attention_item_text', 'attention_item_ruling', 'attention_thread', 'attention_request_done', 'attention_request_tracked', 'attention_removed_workspace'];
  const state = () => ({
    rows: TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
    changes: (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n,
  });

  /** Tower's recorder over this database, as `towerThreadReader` hands it, every call watched. */
  function recorder() {
    let now = at(100);
    const store = vi.fn((ws: string, list: LoggedList, options: RecordListOptions) => recordList(db, ws, list, options));
    const recording = new AttentionRecorder({ store, now: () => now, warn: () => {} });
    const port = {
      seen: vi.fn((version: string, text: string | null) => recording.seen(workspace, version, text)),
      ruled: vi.fn((version: string, text: string, id: string) => recording.ruled(workspace, version, text, id)),
    };
    return { port, store, later: () => { now += SETTLE_MS; } };
  }

  it('two reads a second apart, of a file the log has not recorded: the recorder is not told, nothing is stored, the file is as it was', async () => {
    const text = fill();
    // web-3 is in the file and never in the log: a page's two reads a second apart would record it.
    const unrecorded = text.replace('## Open\n\n', `## Open\n\n${item('web-3')}\n`);
    fs.writeFileSync(decisionsFile, unrecorded);
    const { port, store, later } = recorder();
    const before = state();

    for (const query of ['', 'q=web', `topic=item:${entryOf('web-1')}`, 'topic=request:request.0000000a', 'topic=item:999999']) {
      await history(query, port);
      later();
      await history(query, port);
    }

    expect(port.seen).not.toHaveBeenCalled();
    expect(port.ruled).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(state()).toEqual(before);
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(unrecorded);
  });

  it('the page\'s own read, the same way, is told and stores: the recorder above would have seen a History read', async () => {
    const text = fill();
    fs.writeFileSync(decisionsFile, text.replace('## Open\n\n', `## Open\n\n${item('web-3')}\n`));
    const { port, store, later } = recorder();
    const read = async () => {
      const r = makeRes();
      await handleDecisionsGet(r.res, workspace, reader(port), async () => []);
      expect(r.status()).toBe(200);
    };
    await read();
    later();
    await read();
    expect(port.seen).toHaveBeenCalledTimes(2);
    expect(store).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM attention_item WHERE item_id = 'web-3'").get()).toEqual({ n: 1 });
  });
});
