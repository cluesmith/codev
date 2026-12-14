/**
 * Spec 2269 — the owner's requests to a workspace's `main` architect, at the routes: GET and POST
 * …/requests, POST …/requests/done, a request's answer and thread through …/answer and …/thread, and
 * the open requests on the document GET …/api/decisions answers with.
 * Against a real temporary workspace and a real database; the inbox is the test's.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import Database from 'better-sqlite3';
import type { DecisionRequests, DecisionsDocument } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue } from '../db/mailbox.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import {
  handleDecisionsAnswer,
  handleDecisionsAsk,
  handleDecisionsGet,
  handleDecisionsThread,
  handleRequestsDone,
  handleRequestsGet,
  handleRequestsPost,
  MAX_RULE_BODY_BYTES,
} from '../servers/decisions/routes.js';
import { MAX_THREAD_TEXT_LENGTH, requestDoneNotice, requestMessage, type ThreadPorts } from '../servers/decisions/thread.js';

const FILE = [
  '# Decisions', '', '## Open', '',
  '### main-1 · Merge the change?', '', '**Your word:** `accept` / `hold`', '',
  '## Ruled', '',
].join('\n');

let tmpDir: string;
let origHome: string | undefined;
let workspace: string;
let decisionsFile: string;
let db: Database.Database;
let architects: string[];
let log: ReturnType<typeof vi.fn>;
/** What happened, in order: each response sent, and each message saved or offered. */
let events: string[];
let deliverMessage: ReturnType<typeof vi.fn>;
let saveFails: boolean;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-requests-')));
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
  events = [];
  saveFails = false;
  deliverMessage = vi.fn(async (to: string) => { events.push(`offer ${to}`); });
});

afterEach(() => {
  db.close();
  process.env.HOME = origHome;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function ports(): ThreadPorts {
  return {
    db,
    workspacePath: workspace,
    architects: () => architects,
    workspaceName: () => 'alpha',
    saveMessage: (to, message, id) => {
      if (saveFails) throw new Error('disk full');
      enqueue(db, { id, workspacePath: workspace, toAgent: to, body: message, formattedMessage: message, fromAgent: 'decisions-tab', fromWorkspace: workspace });
      events.push(`save ${to}`);
    },
    deliverMessage,
  };
}

function makeRes() {
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    write: (data: string) => { body += data; },
    end: (data?: string) => { body += data ?? ''; events.push(`respond ${status}`); },
  } as unknown as http.ServerResponse;
  return { res, status: () => status, json: () => JSON.parse(body) };
}

function makeReq(body: unknown): http.IncomingMessage {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return Object.assign(Readable.from([Buffer.from(raw)]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;
}

async function call(handler: typeof handleRequestsPost | typeof handleRequestsDone, body: unknown) {
  const r = makeRes();
  await handler(makeReq(body), r.res, log, ports());
  return { status: r.status(), body: r.json() };
}

let press = 0;
const send = (body: Record<string, unknown> = {}) =>
  call(handleRequestsPost, { text: 'Can you look at the flaky test?', requestId: `press-${++press}`, ...body });
const done = (id: string) => call(handleRequestsDone, { id });

async function sent(body: Record<string, unknown> = {}): Promise<string> {
  const r = await send(body);
  expect(r.status).toBe(200);
  return r.body.id as string;
}

async function answer(body: Record<string, unknown>) {
  const r = makeRes();
  await handleDecisionsAnswer(makeReq({ number: 1, answer: 'Looking now.', from: 'main', ...body }), r.res, workspace, log, ports(), async () => []);
  return { status: r.status(), body: r.json() };
}

async function thread(id: string) {
  const r = makeRes();
  await handleDecisionsThread(r.res, workspace, id, ports());
  return { status: r.status(), body: r.json() };
}

function requests(): DecisionRequests {
  const r = makeRes();
  handleRequestsGet(r.res, ports());
  expect(r.status()).toBe(200);
  return r.json().requests;
}

const saved = () => db.prepare('SELECT id, to_agent, body FROM mailbox ORDER BY created_at, rowid').all() as Array<{ id: string; to_agent: string; body: string }>;
const entryCount = () => (db.prepare('SELECT COUNT(*) AS n FROM attention_thread').get() as { n: number }).n;
const doneCount = () => (db.prepare('SELECT COUNT(*) AS n FROM attention_request_done').get() as { n: number }).n;

describe('GET decisions/requests', () => {
  it('answers whom a new request goes to, the workspace name, and no requests yet', () => {
    expect(requests()).toEqual({ to: 'main', workspaceName: 'alpha', open: [] });
  });

  it('says nobody takes one when main is not registered', () => {
    architects = ['ops'];
    expect(requests().to).toBeNull();
  });

  it('reads no decisions file: a workspace without one, or with a broken config, still answers', async () => {
    const id = await sent();
    fs.rmSync(decisionsFile);
    expect(requests().open.map((r) => r.id)).toEqual([id]);
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), '{ not json');
    expect(requests().open.map((r) => r.id)).toEqual([id]);
  });
});

describe('POST decisions/requests: a new request', () => {
  it('makes a request, saves one message to main with the spec text, and offers it after responding', async () => {
    const r = await send({ text: 'Can you look at\nthe flaky test?' });
    expect(r.status).toBe(200);
    const id = r.body.id as string;
    expect(id).toMatch(/^request\.[0-9a-f]{8}$/);
    expect(r.body.requests).toMatchObject({ to: 'main', workspaceName: 'alpha' });
    expect(r.body.requests.open).toEqual([{
      id,
      waitingOn: 'architect',
      qa: [expect.objectContaining({ kind: 'asked', number: 1, to: 'main', markdown: 'Can you look at\nthe flaky test?', answered: false, delivery: 'held' })],
    }]);
    expect(saved()).toEqual([{ id: expect.any(String), to_agent: 'main', body: requestMessage({ id, number: 1, text: 'Can you look at\nthe flaky test?' }) }]);
    expect(saved()[0].body).toBe([
      `REQUEST ${id} #1 from the owner`,
      '> Can you look at',
      '> the flaky test?',
      '',
      "Your answer shows in the owner's thread on the Attention page; to ask the owner something, ask it in your answer.",
      `Answer it in plain words: afx attention answer ${id} 1 --file <file>`,
    ].join('\n'));
    expect(deliverMessage.mock.calls).toEqual([['main', saved()[0].id]]);
    expect(events).toEqual(['save main', 'respond 200', 'offer main']);
  });

  it('answers a repeated press with the same id, saving and offering nothing more', async () => {
    const first = await send({ requestId: 'one' });
    const again = await send({ requestId: 'one' });
    expect(first.status).toBe(200);
    expect(again).toEqual(first);
    expect(saved()).toHaveLength(1);
    expect(deliverMessage).toHaveBeenCalledTimes(1);
  });

  it('answers a repeated press first: after main has gone, and after Done', async () => {
    const id = await sent({ requestId: 'one' });
    architects = ['ops'];
    expect(await send({ requestId: 'one' })).toMatchObject({ status: 200, body: { id } });
    architects = ['main'];
    await done(id);
    expect(await send({ requestId: 'one' })).toMatchObject({ status: 200, body: { id, requests: { open: [] } } });
    expect(entryCount()).toBe(1);
  });

  it('refuses a press id used for other words', async () => {
    await sent({ requestId: 'one' });
    const r = await send({ requestId: 'one', text: 'Other words' });
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    expect(r.body.message).toMatch(/already used for other words, so the request was not sent/);
    expect(entryCount()).toBe(1);
  });

  it('refuses, recording nothing, when main is not registered', async () => {
    architects = ['ops'];
    const r = await send();
    expect(r).toMatchObject({ status: 409, body: { code: 'no-recipient', message: 'main is not an architect in this workspace, so the request was not sent.' } });
    expect(entryCount()).toBe(0);
    expect(saved()).toEqual([]);
  });

  it('keeps nothing when the message cannot be saved', async () => {
    saveFails = true;
    await expect(send()).rejects.toThrow('disk full');
    expect(entryCount()).toBe(0);
  });

  it('is sent with no decisions file', async () => {
    fs.rmSync(decisionsFile);
    expect((await send()).status).toBe(200);
  });

  it.each([
    ['empty words', { text: '  \n ' }, 400, 'empty-question'],
    ['words over the limit', { text: 'x'.repeat(MAX_THREAD_TEXT_LENGTH + 1) }, 400, 'text-too-long'],
    ['words that are not a string', { text: 7 }, 400, 'invalid-request'],
    ['no press id', { requestId: undefined }, 400, 'invalid-request'],
    ['a press id too long', { requestId: 'p'.repeat(129) }, 400, 'invalid-request'],
    ['an empty request id', { id: '' }, 400, 'invalid-request'],
  ])('refuses %s', async (_what, body, status, code) => {
    expect(await send(body)).toMatchObject({ status, body: { ok: false, code } });
    expect(entryCount()).toBe(0);
  });

  it('takes words at the limit, and refuses a body that is not an object or over the size of any', async () => {
    expect((await send({ text: '漢'.repeat(MAX_THREAD_TEXT_LENGTH) })).status).toBe(200);
    expect(await call(handleRequestsPost, '[]')).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    expect(await call(handleRequestsPost, 'not json')).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    const r = makeRes();
    const req = Object.assign(Readable.from([Buffer.alloc(MAX_RULE_BODY_BYTES + 1, 'x')]), { method: 'POST', headers: {}, complete: true });
    await handleRequestsPost(req as unknown as http.IncomingMessage, r.res, log, ports());
    expect(r.status()).toBe(400);
    expect(entryCount()).toBe(1);
  });
});

describe("POST decisions/requests: the owner's reply", () => {
  it('takes the next number while main still owes an answer, with the reply heading and no hint', async () => {
    const id = await sent();
    const r = await send({ id, text: 'Also the nightly one.' });
    expect(r).toMatchObject({ status: 200, body: { id } });
    expect(r.body.requests.open[0].qa.map((e: { number: number }) => e.number)).toEqual([1, 2]);
    expect(saved()[1].body).toBe([
      `REQUEST ${id} #2, the owner's reply (afx attention show ${id} prints the thread)`,
      '> Also the nightly one.',
      '',
      `Answer it in plain words: afx attention answer ${id} 2 --file <file>`,
    ].join('\n'));
    expect(deliverMessage).toHaveBeenCalledTimes(2);
  });

  it('refuses an id that is not a request, and a request the workspace does not have', async () => {
    const item = await send({ id: 'main-1' });
    expect(item).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    expect(item.body.message).toMatch(/^main-1 is not a request, so the reply was not sent/);
    expect(await send({ id: 'request.00000009' })).toMatchObject({
      status: 404,
      body: { code: 'request-unknown', message: 'There is no request request.00000009 in this workspace, so the reply was not sent.' },
    });
    expect(entryCount()).toBe(0);
  });

  it('refuses a reply on an ended request, sending nothing, but answers its repeated press', async () => {
    const id = await sent();
    expect((await send({ id, text: 'More.', requestId: 'reply-1' })).status).toBe(200);
    await done(id);
    expect(await send({ id, text: 'More.', requestId: 'reply-1' })).toMatchObject({ status: 200, body: { id } });
    expect(await send({ id, text: 'Even more.' })).toMatchObject({
      status: 409,
      body: { code: 'request-done', message: `You ended request ${id}, so the reply was not sent.` },
    });
    // The first words, the reply, and the notice that the request ended while main owed an answer.
    expect(saved().map((m) => m.body.split('\n')[0])).toEqual([
      `REQUEST ${id} #1 from the owner`,
      `REQUEST ${id} #2, the owner's reply (afx attention show ${id} prints the thread)`,
      requestDoneNotice(id),
    ]);
  });

  it('refuses an ended or unknown request as such when main has also gone, recording and sending nothing', async () => {
    const id = await sent();
    await done(id);
    const savedBefore = saved().length;
    architects = ['ops'];
    expect(await send({ id, text: 'After Done.' })).toMatchObject({
      status: 409,
      body: { code: 'request-done', message: `You ended request ${id}, so the reply was not sent.` },
    });
    expect(await send({ id: 'request.00000009', text: 'Unknown.' })).toMatchObject({
      status: 404,
      body: { code: 'request-unknown', message: 'There is no request request.00000009 in this workspace, so the reply was not sent.' },
    });
    expect(saved()).toHaveLength(savedBefore);
    expect(entryCount()).toBe(1);
    // An open request in that workspace is the case main's absence refuses.
    architects = ['main', 'ops'];
    const open = await sent();
    architects = ['ops'];
    expect(await send({ id: open, text: 'Still there?' })).toMatchObject({ status: 409, body: { code: 'no-recipient' } });
  });

  it('refuses a reply press id used on another request', async () => {
    const one = await sent();
    const two = await sent();
    expect((await send({ id: one, text: 'Same?', requestId: 'r' })).status).toBe(200);
    expect(await send({ id: two, text: 'Same?', requestId: 'r' })).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
  });
});

describe('POST decisions/requests/done', () => {
  it('ends a request, which leaves the open requests, and adds nothing on a second press', async () => {
    const id = await sent();
    const r = await done(id);
    expect(r).toEqual({ status: 200, body: { ok: true, id, requests: { to: 'main', workspaceName: 'alpha', open: [] } } });
    expect(await done(id)).toEqual(r);
    expect(doneCount()).toBe(1);
  });

  it("tells main, after responding, when the request still waited for main's answer", async () => {
    const id = await sent();
    events = [];
    await done(id);
    expect(saved().at(-1)).toMatchObject({ to_agent: 'main', body: requestDoneNotice(id) });
    expect(requestDoneNotice(id)).toBe(`DONE ${id}: the owner ended this request; no answer is needed.`);
    expect(events).toEqual(['respond 200', 'save main', 'offer main']);
    await done(id);
    expect(saved()).toHaveLength(2);
  });

  it("does not tell main when main's answer was the last entry", async () => {
    const id = await sent();
    expect((await answer({ id })).status).toBe(200);
    await done(id);
    expect(saved()).toHaveLength(1);
  });

  it('tells main when the latest reply is unanswered, though an earlier question was answered', async () => {
    const id = await sent();
    await answer({ id });
    await send({ id, text: 'And the other one?' });
    await done(id);
    expect(saved().at(-1)!.body).toBe(requestDoneNotice(id));
  });

  it('keeps the Done when the notice cannot be saved or offered, and logs it', async () => {
    const one = await sent();
    saveFails = true;
    expect((await done(one)).status).toBe(200);
    saveFails = false;
    const two = await sent();
    deliverMessage.mockRejectedValueOnce(new Error('terminal gone'));
    expect((await done(two)).status).toBe(200);
    expect(doneCount()).toBe(2);
    expect(log).toHaveBeenCalledWith('WARN', `Attention request ${one} was ended, but main could not be told: disk full`);
    expect(log).toHaveBeenCalledWith('WARN', `Attention request ${two} was ended, but main could not be told: terminal gone`);
  });

  it('does not tell main when main is no longer registered, and logs it', async () => {
    const id = await sent();
    architects = ['ops'];
    expect((await done(id)).status).toBe(200);
    expect(saved()).toHaveLength(1);
    expect(log).toHaveBeenCalledWith('WARN', `Attention request ${id} was ended while waiting for main, who is not registered, so main was not told.`);
  });

  it('refuses an id that is not a request, an unknown request, and a body without an id', async () => {
    expect(await done('main-1')).toMatchObject({ status: 400, body: { code: 'invalid-request', message: 'main-1 is not a request, so nothing was ended.' } });
    expect(await done('request.00000009')).toMatchObject({
      status: 404,
      body: { code: 'request-unknown', message: 'There is no request request.00000009 in this workspace, so nothing was ended.' },
    });
    expect(await call(handleRequestsDone, {})).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    expect(doneCount()).toBe(0);
  });
});

describe("a request's answer and thread", () => {
  it('records an answer and answers with the thread, with no decisions file or a broken config', async () => {
    const id = await sent();
    fs.rmSync(decisionsFile);
    const r = await answer({ id });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, thread: { id, open: true, qa: [expect.objectContaining({ kind: 'asked', answered: true }), expect.objectContaining({ kind: 'answer', name: 'main', markdown: 'Looking now.' })] } });
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), '{ not json');
    expect((await answer({ id, from: 'ops', answer: 'Me too.' })).status).toBe(200);
    expect(requests().open[0].waitingOn).toBe('owner');
  });

  it('refuses an answer on an ended request, an unknown request, an unknown question, and from no architect', async () => {
    const id = await sent();
    expect(await answer({ id, number: 2 })).toMatchObject({ status: 404, body: { code: 'question-unknown', message: `Request ${id} has no question #2, so the answer was not recorded.` } });
    expect(await answer({ id: 'request.00000009' })).toMatchObject({ status: 404, body: { code: 'request-unknown' } });
    expect(await answer({ id, from: 'nobody' })).toMatchObject({ status: 403, body: { code: 'not-an-architect' } });
    await done(id);
    expect(await answer({ id })).toMatchObject({
      status: 409,
      body: { code: 'request-done', message: `The owner ended request ${id}, so the answer was not recorded; no answer is needed.` },
    });
    expect(entryCount()).toBe(1);
  });

  it('shows the thread open, then ended, with no decisions file; an unknown request is refused', async () => {
    const id = await sent();
    fs.rmSync(decisionsFile);
    expect(await thread(id)).toMatchObject({ status: 200, body: { ok: true, thread: { id, open: true } } });
    await done(id);
    expect(await thread(id)).toMatchObject({ status: 200, body: { ok: true, thread: { id, open: false, qa: [expect.objectContaining({ kind: 'asked' })] } } });
    expect(await thread('request.00000009')).toMatchObject({ status: 404, body: { code: 'request-unknown' } });
  });

  it("is never asked about as an item: ask refuses a request's id", async () => {
    const id = await sent();
    const r = makeRes();
    await handleDecisionsAsk(makeReq({ id, question: 'Why?', requestId: 'q' }), r.res, workspace, log, ports(), async () => []);
    expect(r.status()).toBe(400);
    expect(r.json()).toMatchObject({ code: 'invalid-request', message: `${id} is a request, not an item: a reply on it is sent from its own card, so the question was not sent.` });
    expect(entryCount()).toBe(1);
  });
});

describe('GET decisions: the document carries the open requests', () => {
  async function document(): Promise<DecisionsDocument> {
    const r = makeRes();
    await handleDecisionsGet(r.res, workspace, ports(), async () => []);
    expect(r.status()).toBe(200);
    return r.json().document;
  }

  it('carries what the requests route answers, and its version moves with a request, an answer, a reply and a Done', async () => {
    let last = (await document()).version;
    const moved = async (): Promise<void> => {
      const version = (await document()).version;
      expect(version).not.toBe(last);
      last = version;
    };
    expect((await document()).requests).toEqual({ to: 'main', workspaceName: 'alpha', open: [] });
    const id = await sent();
    await moved();
    expect((await document()).requests).toEqual(requests());
    expect((await answer({ id })).status).toBe(200);
    await moved();
    expect((await document()).requests!.open).toEqual([expect.objectContaining({ id, waitingOn: 'owner' })]);
    expect((await send({ id, text: 'And the other one?' })).status).toBe(200);
    await moved();
    expect((await done(id)).status).toBe(200);
    await moved();
    expect((await document()).requests).toEqual({ to: 'main', workspaceName: 'alpha', open: [] });
  });

  it("gives an item the file names with a request's id no recipient and no thread; the request keeps its own", async () => {
    const id = await sent();
    fs.writeFileSync(decisionsFile, FILE.replace('## Ruled', `### ${id} · Kept for requests\n\n**Your word:** \`yes\` / \`no\`\n\n## Ruled`));
    const read = await document();
    expect(read.items.map((i) => [i.id, i.questionTo, i.qa])).toEqual([['main-1', 'main', []], [id, null, []]]);
    expect(read.requests!.open).toEqual([expect.objectContaining({ id, qa: [expect.objectContaining({ kind: 'asked', number: 1 })] })]);
  });
});
