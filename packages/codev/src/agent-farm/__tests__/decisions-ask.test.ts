/**
 * Spec 2209 — asking on an Attention item and answering, at the routes: POST …/ask and …/answer,
 * GET …/thread, and the questions in what GET …/decisions and POST …/rule answer with. Against a
 * real temporary workspace file and a real database; the inbox is the test's.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import Database from 'better-sqlite3';
import type { DecisionsDocument } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue, setLocalEnqueueObserver } from '../db/mailbox.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import {
  handleDecisionsAnswer,
  handleDecisionsAsk,
  handleDecisionsGet,
  handleDecisionsRule,
  handleDecisionsThread,
  handleDecisionsWorkspaceStopped,
  MAX_RULE_BODY_BYTES,
  type DecisionsRouteKind,
} from '../servers/decisions/routes.js';
import { MAX_THREAD_TEXT_LENGTH, type ThreadPorts } from '../servers/decisions/thread.js';

const FILE = [
  '# Decisions', '', '_Zone: PT_', '', '## Open', '',
  '### main-1 · 2026-12-10 9:00 am PT · Merge the change?', '',
  '- **Problem:** p', '- **You asked (2026-12-10 9:30 am PT):** pasted?', '',
  '**Your word:** `accept` / `hold`', '',
  '### ops-2 · Which one?', '', '**Your word:** `yes` / `no`', '',
  '### main-3 · Already ruled?', '', '**Your word:** `yes` / `no`', '', 'yes', '',
  '### main-4 · Twice?', '', '**Your word:** `yes` / `no`', '',
  '### main-4 · Twice again?', '', '**Your word:** `yes` / `no`', '',
  '## Ruled', '',
].join('\n');

let tmpDir: string;
let origHome: string | undefined;
let workspace: string;
let decisionsFile: string;
let db: Database.Database;
let architects: string[];
let log: ReturnType<typeof vi.fn>;
let deliverMessage: ReturnType<typeof vi.fn>;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-ask-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
  workspace = path.join(tmpDir, 'workspace');
  decisionsFile = path.join(workspace, DEFAULT_DECISIONS_FILE);
  fs.mkdirSync(path.dirname(decisionsFile), { recursive: true });
  fs.writeFileSync(decisionsFile, FILE);
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  architects = ['main', 'ops'];
  log = vi.fn();
  deliverMessage = vi.fn(async () => {});
});

afterEach(() => {
  setLocalEnqueueObserver(null);
  db.close();
  process.env.HOME = origHome;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function ports(): ThreadPorts {
  return {
    db,
    workspacePath: workspace,
    architects: () => architects,
    workspaceName: () => 'one',
    saveMessage: (to, message, id) => {
      enqueue(db, { id, workspacePath: workspace, toAgent: to, body: message, formattedMessage: message, fromAgent: 'decisions-tab', fromWorkspace: workspace });
    },
    deliverMessage,
    manager: {
      addressName: () => 'one',
      save: () => { throw new Error('a question is never sent to the Machine Manager'); },
      deliver: async () => {},
    },
  };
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

function makeReq(body: unknown): http.IncomingMessage {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return Object.assign(Readable.from([Buffer.from(raw)]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;
}

type Handler = typeof handleDecisionsAsk | typeof handleDecisionsAnswer;

async function post(handler: Handler, body: unknown) {
  const r = makeRes();
  await handler(makeReq(body), r.res, workspace, log, ports(), async () => []);
  return { status: r.status(), body: r.json() };
}

let press = 0;
const ask = (body: Record<string, unknown> = {}) =>
  post(handleDecisionsAsk, { id: 'main-1', question: 'Why now?', requestId: `press-${++press}`, ...body });
const answer = (body: Record<string, unknown> = {}) =>
  post(handleDecisionsAnswer, { id: 'main-1', number: 1, answer: 'Because.', from: 'main', ...body });

async function get() {
  const r = makeRes();
  await handleDecisionsGet(r.res, workspace, ports(), async () => []);
  return r.json().document as DecisionsDocument;
}

async function thread(id: string | null) {
  const r = makeRes();
  await handleDecisionsThread(r.res, workspace, id, ports());
  return { status: r.status(), body: r.json() };
}

const qaOf = (document: DecisionsDocument, id = 'main-1') => document.items.find((i) => i.id === id)!.qa;
const saved = () => db.prepare('SELECT to_agent, body FROM mailbox ORDER BY created_at, rowid').all() as Array<{ to_agent: string; body: string }>;
const entryCount = () => (db.prepare('SELECT COUNT(*) AS n FROM attention_thread').get() as { n: number }).n;

/** The file without an item: what closing it leaves. */
function close(id: string): void {
  const lines = FILE.split('\n');
  const from = lines.findIndex((l) => l.startsWith(`### ${id} `));
  const to = lines.findIndex((l, i) => i > from && l.startsWith('##'));
  fs.writeFileSync(decisionsFile, [...lines.slice(0, from), ...lines.slice(to)].join('\n'));
}

describe('POST decisions/ask', () => {
  it("records the question, sends it to the item's architect, and answers with it on the item", async () => {
    const { status, body } = await ask({ question: 'Why now?\nWhat does it cost?' });
    expect(status).toBe(200);
    expect(qaOf(body.document)).toEqual([
      expect.objectContaining({ kind: 'asked', markdown: 'pasted?' }),
      expect.objectContaining({ kind: 'asked', number: 1, to: 'main', markdown: 'Why now?\nWhat does it cost?', answered: false, delivery: 'held' }),
    ]);
    expect(saved()).toEqual([{
      to_agent: 'main',
      body: 'QUESTION main-1 #1: Merge the change?\n> Why now?\n> What does it cost?\n\n'
        + 'Answer it on the item, in plain words: afx attention answer main-1 1 --file <file>',
    }]);
    expect(deliverMessage.mock.calls).toEqual([['main', expect.any(String)]]);
    // The next read gives the same, and the file is as it was.
    expect((await get()).items).toEqual(body.document.items);
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(FILE);
  });

  it("sends another architect's item to that architect, and to the hub once it is gone", async () => {
    expect((await ask({ id: 'ops-2' })).status).toBe(200);
    architects = ['main'];
    expect((await ask({ id: 'ops-2', question: 'Still there?' })).status).toBe(200);
    expect(saved().map((m) => m.to_agent)).toEqual(['ops', 'main']);
    expect(qaOf(await get(), 'ops-2').map((e) => [e.number, e.kind === 'asked' && e.to])).toEqual([[1, 'ops'], [2, 'main']]);
  });

  it('answers before the message is delivered, and stands when it cannot be', async () => {
    let answered = false;
    const r = makeRes();
    deliverMessage.mockImplementation(async () => {
      answered = r.status() === 200;
      throw new Error('terminal gone');
    });
    await handleDecisionsAsk(makeReq({ id: 'main-1', question: 'Why?', requestId: 'p' }), r.res, workspace, log, ports(), async () => []);
    expect(answered).toBe(true);
    expect(qaOf(r.json().document)).toHaveLength(2);
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('terminal gone'));
  });

  it('never logs what was asked', async () => {
    await ask({ question: 'secret words' });
    await ask({ question: 'secret words', id: 'main-3' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });

  it('sends the same press once, also when it comes twice at the same time', async () => {
    const request = { question: 'Why?', requestId: 'one-press' };
    const [first, second] = await Promise.all([ask(request), ask(request)]);
    const third = await ask(request);
    for (const { status, body } of [first, second, third]) {
      expect(status).toBe(200);
      expect(qaOf(body.document)).toHaveLength(2);
    }
    expect(entryCount()).toBe(1);
    expect(saved()).toHaveLength(1);
    expect(deliverMessage).toHaveBeenCalledTimes(1);
  });

  it('a press sent again after its item closed is answered, and sends nothing', async () => {
    await ask({ requestId: 'p' });
    close('main-1');
    const again = await ask({ requestId: 'p' });
    expect(again.status).toBe(200);
    expect(again.body.document.items.map((i: { id: string }) => i.id)).not.toContain('main-1');
    expect(saved()).toHaveLength(1);
  });

  it('a press sent again with a lone surrogate in its words is still the same press', async () => {
    const request = { question: 'half \ud83d an emoji', requestId: 'p' };
    expect((await ask(request)).status).toBe(200);
    expect((await ask(request)).status).toBe(200);
    expect(entryCount()).toBe(1);
  });

  it('refuses a request id used for another question', async () => {
    await ask({ requestId: 'p' });
    for (const other of [{ question: 'Another?' }, { id: 'ops-2' }]) {
      expect(await ask({ requestId: 'p', ...other })).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    }
    expect(entryCount()).toBe(1);
  });

  it('counts as the owner writing only when it is kept (Spec 2093)', async () => {
    const counted: Array<string | null> = [];
    setLocalEnqueueObserver((event) => counted.push(event.fromAgent));
    await ask({ requestId: 'p' });
    await ask({ requestId: 'p' });
    await ask({ id: 'main-3' });
    expect(counted).toEqual(['decisions-tab']);
  });

  const refusals: Array<[string, Record<string, unknown>, number, string]> = [
    ['no question', { question: undefined }, 400, 'invalid-request'],
    ['an empty question', { question: ' \n ' }, 400, 'empty-question'],
    ['a question of control characters', { question: '\u001b\u0007' }, 400, 'empty-question'],
    ['a question over the limit', { question: 'x'.repeat(MAX_THREAD_TEXT_LENGTH + 1) }, 400, 'text-too-long'],
    ['no request id', { requestId: undefined }, 400, 'invalid-request'],
    ['an empty request id', { requestId: '' }, 400, 'invalid-request'],
    ['a very long request id', { requestId: 'x'.repeat(1000) }, 400, 'invalid-request'],
    ['no item', { id: undefined }, 400, 'invalid-request'],
    ['an item that is closed', { id: 'main-99' }, 409, 'heading-missing'],
    ['an id two items share', { id: 'main-4' }, 409, 'heading-duplicate'],
    ['an item already ruled', { id: 'main-3' }, 409, 'already-ruled'],
  ];
  it.each(refusals)('refuses %s, recording and sending nothing', async (_what, body, status, code) => {
    const refused = await ask(body);
    expect(refused).toEqual({ status, body: { ok: false, code, message: expect.any(String) } });
    expect(entryCount()).toBe(0);
    expect(saved()).toEqual([]);
    expect(deliverMessage).not.toHaveBeenCalled();
  });

  it('refuses when no architect can be asked', async () => {
    architects = ['someone-else'];
    const refused = await ask();
    expect(refused).toMatchObject({ status: 409, body: { code: 'no-recipient' } });
    expect(refused.body.message).toMatch(/^main is not an architect in this workspace, so /);
    expect(entryCount()).toBe(0);
  });

  it('refuses with the file gone, or a body that is not an object', async () => {
    fs.rmSync(decisionsFile);
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'not-found' } });
    expect(await post(handleDecisionsAsk, '[]')).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    expect(await post(handleDecisionsAsk, 'not json')).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
  });

  it('takes a question at the limit, and refuses a body over the size of any', async () => {
    expect((await ask({ question: '漢'.repeat(MAX_THREAD_TEXT_LENGTH) })).status).toBe(200);
    const r = makeRes();
    const req = Object.assign(Readable.from([Buffer.alloc(MAX_RULE_BODY_BYTES + 1, 'x')]), { method: 'POST', headers: {}, complete: true });
    await handleDecisionsAsk(req as unknown as http.IncomingMessage, r.res, workspace, log, ports(), async () => []);
    expect(r.status()).toBe(400);
    expect(r.json().code).toBe('invalid-request');
    expect(entryCount()).toBe(1);
  });
});

describe('POST decisions/answer', () => {
  beforeEach(async () => {
    await ask();
  });

  it('records the answer under its question', async () => {
    const { status, body } = await answer({ answer: 'Because.\nAnd so.' });
    expect(status).toBe(200);
    expect(qaOf(body.document).slice(1)).toEqual([
      expect.objectContaining({ kind: 'asked', number: 1, answered: true }),
      expect.objectContaining({ kind: 'answer', number: 1, name: 'main', markdown: 'Because.\nAnd so.' }),
    ]);
    expect((await get()).items).toEqual(body.document.items);
  });

  it('takes an answer from any architect of the workspace, and the same answer once', async () => {
    await answer({ from: 'ops' });
    await answer();
    await answer();
    expect(qaOf(await get()).slice(2).map((e) => e.kind === 'answer' && e.name)).toEqual(['ops', 'main']);
  });

  it('takes an answer once the owner has written a word under the item, while it is still open', async () => {
    fs.writeFileSync(decisionsFile, FILE.replace('`accept` / `hold`\n', '`accept` / `hold`\n\naccept\n'));
    expect((await answer()).status).toBe(200);
  });

  const refusals: Array<[string, Record<string, unknown>, number, string]> = [
    ['a builder', { from: 'builder-spir-1' }, 403, 'not-an-architect'],
    ['nobody', { from: '' }, 400, 'invalid-request'],
    ['a question the item does not have', { number: 2 }, 404, 'question-unknown'],
    ['a question of another item', { id: 'ops-2' }, 404, 'question-unknown'],
    ['a number that is not one', { number: '1' }, 400, 'invalid-request'],
    ['a number that is not whole', { number: 1.5 }, 400, 'invalid-request'],
    ['an empty answer', { answer: '  ' }, 400, 'empty-answer'],
    ['no answer', { answer: undefined }, 400, 'invalid-request'],
    ['an answer over the limit', { answer: 'x'.repeat(MAX_THREAD_TEXT_LENGTH + 1) }, 400, 'text-too-long'],
    ['an id two items share', { id: 'main-4' }, 409, 'heading-duplicate'],
  ];
  it.each(refusals)('refuses %s, recording nothing', async (_what, body, status, code) => {
    const refused = await answer(body);
    expect(refused).toEqual({ status, body: { ok: false, code, message: expect.any(String) } });
    expect(entryCount()).toBe(1);
  });

  it('refuses an item that has closed, saying so', async () => {
    close('main-1');
    const refused = await answer();
    expect(refused).toMatchObject({ status: 409, body: { code: 'heading-missing' } });
    expect(refused.body.message).toBe('Item main-1 is closed (it is not under ## Open), so the answer was not recorded.');
    expect(entryCount()).toBe(1);
  });
});

describe('an item that changes', () => {
  it('keeps its questions: they belong to its id', async () => {
    await ask();
    await answer();
    const before = qaOf(await get()).filter((e) => e.number !== undefined);
    fs.writeFileSync(decisionsFile, FILE.replace('- **Problem:** p\n- **You asked (2026-12-10 9:30 am PT):** pasted?', '- **Problem:** rewritten').replace('Merge the change?', 'Merge it after all?'));
    const item = (await get()).items[0];
    expect(item).toMatchObject({ id: 'main-1', question: 'Merge it after all?' });
    expect(item.qa).toEqual(before);
    await ask({ question: 'And now?' });
    expect(qaOf(await get()).map((e) => e.number)).toEqual([1, 1, 2]);
  });

  it('takes a question on it as it now stands after its architect rewrote it, while a ruling on the old text is refused (#2244)', async () => {
    const read = (await get()).items[0];
    const rewritten = FILE
      .replace('- **Problem:** p\n', '- **Problem:** p\n- **Being revised:** a new round is under way.\n- **Recommendation (main):** `hold`, until it lands.\n')
      .replace('**Your word:** `accept` / `hold`', '**Your word:** `hold` = wait for the round / `accept` = merge as it is');
    fs.writeFileSync(decisionsFile, rewritten);
    expect((await get()).items[0]).toMatchObject({ id: 'main-1', currentRuling: '', writable: true });
    expect((await get()).items[0].fingerprint).not.toBe(read.fingerprint);

    const asked = await ask({ question: 'What about the fleet?' });
    expect(asked.status).toBe(200);
    expect(saved()).toEqual([expect.objectContaining({ to_agent: 'main', body: expect.stringContaining('> What about the fleet?') })]);

    const r = makeRes();
    await handleDecisionsRule(makeReq({ id: 'main-1', word: 'accept', fingerprint: read.fingerprint }), r.res, workspace, log, async () => {}, ports(), async () => []);
    expect(r.status()).toBe(409);
    expect(r.json()).toMatchObject({ ok: false, code: 'item-changed' });
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(rewritten);
  });
});

describe('POST decisions/rule', () => {
  it('answers with the questions, and takes the fingerprint of an item that has some', async () => {
    const { fingerprint } = (await ask()).body.document.items[0];
    const r = makeRes();
    await handleDecisionsRule(makeReq({ id: 'main-1', word: 'accept', fingerprint }), r.res, workspace, log, async () => {}, ports(), async () => []);
    expect(r.status()).toBe(200);
    expect(qaOf(r.json().document).map((e) => e.number)).toEqual([undefined, 1]);
    expect(r.json().document.items[0].currentRuling).toBe('accept');
  });
});

describe('GET decisions/thread', () => {
  it("gives an open item's questions and answers: the file's, then Tower's", async () => {
    await ask();
    const { status, body } = await thread('main-1');
    expect(status).toBe(200);
    expect(body.thread).toMatchObject({ id: 'main-1', open: true });
    expect(body.thread.qa.map((e: { markdown: string }) => e.markdown)).toEqual(['pasted?', 'Why now?']);
  });

  it('gives what Tower recorded once the item has closed, and once the file is gone', async () => {
    await ask();
    await answer();
    close('main-1');
    const closed = await thread('main-1');
    expect(closed.body.thread).toMatchObject({ id: 'main-1', open: false, qa: [{ markdown: 'Why now?' }, { markdown: 'Because.' }] });
    fs.rmSync(decisionsFile);
    expect(await thread('main-1')).toEqual(closed);
  });

  it('an open item with no questions has an empty one', async () => {
    expect((await thread('ops-2')).body.thread).toEqual({ id: 'ops-2', open: true, qa: [] });
  });

  it('refuses an id that names nothing, and none', async () => {
    expect(await thread('main-99')).toMatchObject({ status: 409, body: { code: 'heading-missing' } });
    for (const id of [null, '']) expect(await thread(id)).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
  });
});

describe('a workspace that is not running', () => {
  it.each<[DecisionsRouteKind, string]>([
    ['read', 'alpha is not running, so its Attention items are not read. Start it to see them.'],
    ['rule', 'alpha is not running, so its Attention items are not read and this ruling was not written. Start it, then send the ruling again.'],
    ['ask', 'alpha is not running, so its Attention items are not read and this question was not sent. Start it, then ask again.'],
    ['answer', 'alpha is not running, so its Attention items are not read and this answer was not recorded. Start it, then answer again.'],
    ['request', 'alpha is not running, so its Attention items are not read and this request was not sent. Start it, then send it again.'],
    ['done', 'alpha is not running, so its Attention items are not read and this request was not ended. Start it, then press Done again.'],
    ['track', 'alpha is not running, so its Attention items are not read and this request was not tracked. Start it, then press Track again.'],
  ])('%s says what was not done', (route, message) => {
    const r = makeRes();
    handleDecisionsWorkspaceStopped(r.res, 'alpha', route);
    expect(r.status()).toBe(409);
    expect(r.json()).toEqual({ ok: false, code: 'workspace-stopped', message });
  });
});
