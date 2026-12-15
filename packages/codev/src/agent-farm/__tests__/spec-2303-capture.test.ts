/**
 * Spec 2303: the Attention log fed by the reads Tower already makes. The real parse cache, decisions
 * routes, files and recorder, on a temporary database with the real schema. Tower's own wiring of them
 * is `spec-2303-log.e2e.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import Database from 'better-sqlite3';
import { recordList } from '../db/attention-log.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { DecisionsParseCache, type DecisionsFileSeen } from '../servers/decisions/parse-cache.js';
import { AttentionRecorder } from '../servers/decisions/recorder.js';
import { handleDecisionsAnswer, handleDecisionsGet, handleDecisionsRule, handleDecisionsThread } from '../servers/decisions/routes.js';
import type { ThreadReader } from '../servers/decisions/thread.js';
import { readMachineDecisions, withMachineThreads } from '../servers/machine-decisions.js';

const ITEM = '### web-2 · Keep the page when a session expires?\n\nBODY-WORDS, at length.\n\n**Your word:** `retry` = keep it / `fix`';
const OTHER = '### ops-1 · Look at this\n\n**Kind:** information\n\n**Your word:** `seen`';
const CLOSED = '- **web-2** · 14:10 UTC · Keep the page → `retry`';
const file = (items: string[], ruled: string[] = []) => `# Decisions\n\n_Zone: UTC_\n\n## Open\n\n${items.map((i) => `${i}\n\n`).join('')}## Ruled\n\n${ruled.join('\n')}\n`;

let tmpDir: string;
let origHome: string | undefined;
let workspace: string;
let decisionsFile: string;
let db: Database.Database;
let statements: string[];
let now: number;
let towerLog: string[];
let recorder: AttentionRecorder;
let seen: DecisionsFileSeen;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2303-capture-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
  workspace = path.join(tmpDir, 'shop');
  decisionsFile = path.join(workspace, DEFAULT_DECISIONS_FILE);
  fs.mkdirSync(path.dirname(decisionsFile), { recursive: true });
  statements = [];
  db = new Database(':memory:', { verbose: (sql) => statements.push(String(sql)) });
  db.exec(GLOBAL_SCHEMA);
  now = 1_700_000_000_000;
  towerLog = [];
  recorder = new AttentionRecorder({
    store: (ws, list, options) => recordList(db, ws, list, options),
    now: () => now,
    warn: (message) => towerLog.push(message),
  });
  seen = (ws, version, text) => recorder.seen(ws, version, text);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env.HOME = origHome;
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const threads = (withLog = true): ThreadReader => ({
  db,
  workspacePath: workspace,
  architects: () => ['main'],
  workspaceName: () => 'shop',
  ...(withLog && {
    log: {
      seen: (version, text) => recorder.seen(workspace, version, text),
      ruled: (version, text, id) => recorder.ruled(workspace, version, text, id),
    },
  }),
});

function makeRes() {
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    write: (data: string) => { body += data; },
    end: (data?: string) => { body += data ?? ''; },
  } as unknown as http.ServerResponse;
  return { res, status: () => status, raw: () => body };
}

/** The workspace's stuck terminals (Spec 2294): none here; the log is about the file. */
const noStuck = async (): Promise<never[]> => [];

const makeReq = (body: unknown) =>
  Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;

async function page(withLog = true): Promise<string> {
  const r = makeRes();
  await handleDecisionsGet(r.res, workspace, threads(withLog), noStuck);
  return r.raw();
}

async function rule(id: string, word: string): Promise<number> {
  const fingerprint = parseDecisions(fs.readFileSync(decisionsFile, 'utf8')).items.find((i) => i.id === id)!.fingerprint;
  const r = makeRes();
  await handleDecisionsRule(makeReq({ id, fingerprint, word }), r.res, workspace, (_level, message) => towerLog.push(message), async () => {}, threads(), noStuck);
  return r.status();
}

/** Two reads far enough apart for a list to be stored. */
async function twice(read: () => Promise<unknown>): Promise<void> {
  await read();
  now += 2000;
  await read();
}

const entries = () => db.prepare('SELECT item_id, first_seen_at, left_at, closing_line FROM attention_item ORDER BY id').all() as Array<{
  item_id: string; first_seen_at: number; left_at: number | null; closing_line: string | null;
}>;
const texts = () => (db.prepare('SELECT text FROM attention_item_text ORDER BY id').all() as Array<{ text: string }>).map((r) => r.text);
const rulings = () => db.prepare('SELECT at, route, word FROM attention_item_ruling ORDER BY id').all();

describe('Spec 2303 — what feeds the log', () => {
  it('the shared read alone: the one the landing page, afx machine and any comparison of the running workspaces make', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM, OTHER]));
    const cache = new DecisionsParseCache(undefined, seen);
    await twice(() => cache.readMany([workspace], [workspace]));
    expect(entries().map((e) => [e.item_id, e.left_at])).toEqual([['web-2', null], ['ops-1', null]]);
    expect(texts()).toEqual([ITEM, OTHER]);
  });

  it('the Attention tab\'s read alone', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    await twice(page);
    expect(texts()).toEqual([ITEM]);
  });

  it('the thread and answer routes\' reads', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    await handleDecisionsThread(makeRes().res, workspace, 'web-2', threads());
    now += 2000;
    await handleDecisionsAnswer(makeReq({ id: 'web-2', number: 1, answer: 'x', from: 'main' }), makeRes().res, workspace, () => {}, threads(), noStuck);
    expect(texts()).toEqual([ITEM]);
  });

  it('the whole path: filed, ruled on the page before anything read it, then reduced to one line', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    const ruledAt = now;
    expect(await rule('web-2', 'retry')).toBe(200);
    expect(texts()).toEqual([ITEM]);
    expect(rulings()).toEqual([{ at: ruledAt, route: 'tab', word: 'retry' }]);

    fs.writeFileSync(decisionsFile, file([], [CLOSED]));
    await twice(page);
    expect(entries()).toEqual([{ item_id: 'web-2', first_seen_at: ruledAt, left_at: now, closing_line: CLOSED }]);
    expect(texts()).toEqual([ITEM]);
    expect(rulings()).toHaveLength(1);
  });

  it('a word typed into the file is route file', async () => {
    fs.writeFileSync(decisionsFile, file([`${ITEM}\nfix`]));
    await twice(page);
    expect(rulings()).toEqual([{ at: now, route: 'file', word: 'fix' }]);
    expect(texts()).toEqual([ITEM]);
  });

  it('both readers at once store each thing once', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    const cache = new DecisionsParseCache(undefined, seen);
    await twice(() => Promise.all([page(), cache.readOne(workspace), page(), cache.readOne(workspace)]));
    expect(texts()).toEqual([ITEM]);
  });
});

describe('Spec 2303 — a file that goes, and comes back', () => {
  it.each(['cache', 'route'])('closes its items when it is deleted, and opens the same entries when it is restored (%s)', async (reader) => {
    const cache = new DecisionsParseCache(undefined, seen);
    const read = reader === 'cache' ? () => cache.readOne(workspace) : page;
    fs.writeFileSync(decisionsFile, file([ITEM]));
    await twice(read);
    fs.rmSync(decisionsFile);
    now += 2000;
    await twice(read);
    expect(entries().map((e) => e.left_at)).toEqual([now]);
    fs.writeFileSync(decisionsFile, file([ITEM]));
    now += 2000;
    await twice(read);
    expect(entries().map((e) => e.left_at)).toEqual([null]);
    expect(texts()).toEqual([ITEM]);
  });

  it('the same for a file that loses its ## Open heading', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    await twice(page);
    fs.writeFileSync(decisionsFile, file([ITEM]).replace('## Open', 'Open'));
    now += 2000;
    await twice(page);
    expect(entries()[0].left_at).toBe(now);
    fs.writeFileSync(decisionsFile, file([ITEM]));
    now += 2000;
    await twice(page);
    expect(entries()).toHaveLength(1);
    expect(entries()[0].left_at).toBeNull();
  });

  it('a file that cannot be read, or is outside the workspace, says nothing', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    const failing = { unreadable: false };
    const cache = new DecisionsParseCache({
      stat: (p) => fsp.stat(p, { bigint: true }),
      readFile: (p) => (failing.unreadable ? Promise.reject(new Error('EACCES: permission denied')) : fsp.readFile(p)),
      parse: (text, displayPath) => toDecisionsDocument(parseDecisions(text), displayPath),
    }, seen);
    await twice(() => cache.readOne(workspace));
    const before = entries();
    failing.unreadable = true;
    fs.writeFileSync(decisionsFile, file([OTHER]));
    now += 2000;
    await twice(() => cache.readOne(workspace));
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ dashboard: { decisionsFile: '../elsewhere.md' } }));
    fs.writeFileSync(path.join(tmpDir, 'elsewhere.md'), file([]));
    now += 2000;
    await twice(page);
    expect(entries()).toEqual(before);
  });
});

describe('Spec 2303 — the log changes nothing else', () => {
  it('costs an unchanged list no query, and no read of the file through the cache', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM, OTHER]));
    const readFile = vi.fn((p: string) => fsp.readFile(p));
    const parse = vi.fn((text: string, displayPath: string) => toDecisionsDocument(parseDecisions(text), displayPath));
    const cache = new DecisionsParseCache({ stat: (p) => fsp.stat(p, { bigint: true }), readFile, parse }, seen);
    await twice(() => cache.readOne(workspace));
    expect(statements.length).toBeGreaterThan(0);
    statements = [];
    for (let i = 0; i < 5; i++) {
      now += 2000;
      await cache.readOne(workspace);
    }
    expect(statements).toEqual([]);
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('answers the same bytes with and without it', async () => {
    fs.writeFileSync(decisionsFile, file([`${ITEM}\nfix`, OTHER], [CLOSED]));
    expect(await page(true)).toBe(await page(false));

    const machine = async (cache: DecisionsParseCache) => JSON.stringify(withMachineThreads(await readMachineDecisions({
      workspaces: async () => [{ workspacePath: workspace, workspaceName: 'shop', running: true }],
      decisions: (paths, known) => cache.readMany(paths, known),
      now: () => new Date(0),
    }), () => threads()));
    const fed = new DecisionsParseCache(undefined, seen);
    expect(await machine(fed)).toBe(await machine(new DecisionsParseCache()));
    expect(await machine(fed)).not.toContain('"text"');
  });

  it('a database that refuses leaves the page its list and the ruling written, with one line that names no item', async () => {
    fs.writeFileSync(decisionsFile, file([ITEM]));
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON attention_item BEGIN SELECT RAISE(ABORT, 'attempt to write a readonly database'); END`);
    expect(await rule('web-2', 'retry')).toBe(200);
    await twice(page);
    expect(JSON.parse(await page()).document.items[0].currentRuling).toBe('retry');
    expect(fs.readFileSync(decisionsFile, 'utf8')).toContain('`fix`\nretry\n');
    const failures = towerLog.filter((line) => line.includes('Attention log'));
    expect(failures).toEqual([`The Attention log of ${workspace} could not be updated (attempt to write a readonly database); it is tried again at each read`]);

    db.exec('DROP TRIGGER refuse');
    now += 2000;
    await page();
    expect(texts()).toEqual([ITEM]);
    expect(rulings()).toEqual([{ at: now, route: 'file', word: 'retry' }]);
    expect(towerLog.join('\n')).not.toMatch(/BODY-WORDS|Keep the page/);
  });
});
