/**
 * Spec 2269 — the owner's requests to a workspace's `main` architect, at the routes: GET and POST
 * …/requests, POST …/requests/done and …/requests/track (Spec 2299), a request's answer and thread
 * through …/answer and …/thread, and the requests on the document GET …/api/decisions answers with.
 * Against a real temporary workspace and a real database; the inbox is the test's.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import Database from 'better-sqlite3';
import { FOLLOWUP_TITLE_MAX, type DecisionRequests, type DecisionsDocument } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue } from '../db/mailbox.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import {
  handleDecisionsAnswer,
  handleDecisionsAsk,
  handleDecisionsGet,
  handleDecisionsThread,
  handleFollowupDone,
  handleFollowupOpen,
  handleRequestsDone,
  handleRequestsGet,
  handleRequestsPost,
  handleRequestsTrack,
  MAX_RULE_BODY_BYTES,
} from '../servers/decisions/routes.js';
import { lintDecisions } from '../servers/decisions/lint.js';
import { openRequestCounts } from '../db/attention-thread.js';
import { followupReplyMessage, MAX_THREAD_TEXT_LENGTH, requestDoneNotice, requestMessage, trackedDoneNotice, trackNotice, type ThreadPorts } from '../servers/decisions/thread.js';
import { messageLimitError } from '../utils/message-format.js';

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
let deliverToManager: ReturnType<typeof vi.fn>;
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
  deliverToManager = vi.fn(async () => { events.push('offer manager'); });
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
    manager: {
      addressName: () => 'alpha',
      save: (message, id) => {
        if (saveFails) throw new Error('disk full');
        enqueue(db, { id, workspacePath: null, toAgent: 'manager', body: message, formattedMessage: message, fromAgent: 'decisions-tab', fromWorkspace: workspace });
        events.push('save manager');
      },
      deliver: deliverToManager,
    },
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

async function call(handler: typeof handleRequestsPost | typeof handleRequestsDone | typeof handleFollowupOpen | typeof handleFollowupDone, body: unknown) {
  const r = makeRes();
  await handler(makeReq(body), r.res, log, ports());
  return { status: r.status(), body: r.json() };
}

let press = 0;
const send = (body: Record<string, unknown> = {}) =>
  call(handleRequestsPost, { text: 'Can you look at the flaky test?', requestId: `press-${++press}`, ...body });
const done = (id: string) => call(handleRequestsDone, { id });
const track = (id: string, answers?: unknown) => call(handleRequestsTrack, { id, ...(answers === undefined ? {} : { answers }) });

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
/** The lines the Machine Manager's inbox holds, in order. */
const managerLines = () => saved().filter((m) => m.to_agent === 'manager').map((m) => m.body);
const trackCount = () => (db.prepare('SELECT COUNT(*) AS n FROM attention_request_tracked').get() as { n: number }).n;
const doneCount = () => (db.prepare('SELECT COUNT(*) AS n FROM attention_request_done').get() as { n: number }).n;

describe('GET decisions/requests', () => {
  it('answers whom a new request goes to, the workspace name, and no requests yet', () => {
    expect(requests()).toEqual({ to: 'main', workspaceName: 'alpha', open: [], tracked: [] });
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
    expect(r).toEqual({ status: 200, body: { ok: true, id, requests: { to: 'main', workspaceName: 'alpha', open: [], tracked: [] } } });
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

describe('POST decisions/requests/track (Spec 2299)', () => {
  const at = expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);

  it('moves the request from open to tracked, saving the mark and one line together, and offers it after responding', async () => {
    const id = await sent();
    await answer({ id });
    events = [];

    const r = await track(id, 1);

    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, id, requests: { to: 'main', workspaceName: 'alpha', open: [] } });
    expect(r.body.requests.tracked).toEqual([{
      id, waitingOn: 'owner', trackedAt: at, qa: [expect.objectContaining({ kind: 'asked' }), expect.objectContaining({ kind: 'answer' })],
    }]);
    expect(events).toEqual(['save manager', 'respond 200', 'offer manager']);
    expect(requests()).toEqual(r.body.requests);
    expect(managerLines()).toEqual([trackNotice(ports(), id, 'Can you look at the flaky test?')]);
    expect(deliverToManager.mock.calls).toEqual([[saved().at(-1)!.id]]);
  });

  it('covers every recorded answer when the press does not say how many', async () => {
    const id = await sent();
    await answer({ id });
    expect((await track(id)).body.requests).toMatchObject({ open: [], tracked: [{ id }] });
  });

  it('keeps the request open, marked, when an answer came after the ones the page showed; the Machine Manager is still told', async () => {
    const id = await sent();
    await answer({ id });
    const r = await track(id, 0);
    expect(r.body.requests).toMatchObject({ open: [{ id, waitingOn: 'owner', trackedAt: at }], tracked: [] });
    expect(managerLines()).toHaveLength(1);
  });

  it('stays tracked through a reply, and comes back to open on a new answer; Track again sends another line', async () => {
    const id = await sent();
    await answer({ id });
    await track(id, 1);
    expect((await send({ id, text: 'And the other one?' })).body.requests).toMatchObject({ open: [], tracked: [{ id, waitingOn: 'architect' }] });
    await answer({ id, number: 2 });
    expect(requests()).toMatchObject({ open: [{ id, waitingOn: 'owner', trackedAt: at }], tracked: [] });
    expect((await track(id, 2)).body.requests).toMatchObject({ open: [], tracked: [{ id }] });
    expect(managerLines()).toHaveLength(2);
  });

  it('answers a repeated and a stale press as the first, saving and offering nothing more', async () => {
    const id = await sent();
    await answer({ id });
    const first = await track(id, 1);
    expect(await track(id, 1)).toEqual(first);
    expect(await track(id, 0)).toEqual(first);
    expect(trackCount()).toBe(1);
    expect(managerLines()).toHaveLength(1);
    expect(deliverToManager).toHaveBeenCalledTimes(1);
  });

  it('works with main gone, and with no decisions file', async () => {
    const id = await sent();
    architects = [];
    fs.rmSync(decisionsFile);
    expect(await track(id, 0)).toMatchObject({ status: 200, body: { requests: { to: null, tracked: [{ id }] } } });
  });

  it.each([
    ['negative', -1], ['fractional', 1.5], ['a string', '1'], ['null', null], ['a boolean', true], ['not exact as a number', 2 ** 53],
  ])('refuses answers that are %s, recording nothing', async (_what, answers) => {
    const id = await sent();
    const r = await track(id, answers);
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid-request', message: '"answers" must be a whole number from 0 when present, so nothing was tracked.' } });
    expect(trackCount()).toBe(0);
    expect(managerLines()).toEqual([]);
  });

  it('refuses more answers than are recorded, an item, an unknown and an ended request, and a body without an id', async () => {
    const id = await sent();
    expect(await track(id, 1)).toMatchObject({ status: 400, body: { code: 'invalid-request', message: `Request ${id} has fewer than 1 answers, so nothing was tracked.` } });
    expect(await track('main-1')).toMatchObject({ status: 400, body: { code: 'invalid-request', message: 'main-1 is not a request, so nothing was tracked.' } });
    expect(await track('request.00000009')).toMatchObject({
      status: 404,
      body: { code: 'request-unknown', message: 'There is no request request.00000009 in this workspace, so nothing was tracked.' },
    });
    await done(id);
    expect(await track(id, 0)).toMatchObject({ status: 409, body: { code: 'request-done', message: `You ended request ${id}, so nothing was tracked.` } });
    expect(await call(handleRequestsTrack, {})).toMatchObject({ status: 400, body: { code: 'invalid-request' } });
    expect(trackCount()).toBe(0);
    expect(managerLines()).toEqual([]);
    expect(deliverToManager).not.toHaveBeenCalled();
  });

  it('fails whole when the line cannot be saved: no mark, no success answered, nothing offered', async () => {
    const id = await sent();
    events = [];
    saveFails = true;
    await expect(track(id, 0)).rejects.toThrow('disk full');
    expect(events).toEqual([]);
    expect(trackCount()).toBe(0);
    expect(requests()).toMatchObject({ open: [{ id }], tracked: [] });
    expect(deliverToManager).not.toHaveBeenCalled();
  });

  it('keeps the mark and the saved line when the line cannot be offered, and logs it', async () => {
    const id = await sent();
    deliverToManager.mockRejectedValueOnce(new Error('terminal gone'));
    expect((await track(id, 0)).status).toBe(200);
    expect(trackCount()).toBe(1);
    expect(managerLines()).toHaveLength(1);
    expect(log).toHaveBeenCalledWith('WARN', `The line about Attention request ${id} was saved, but could not be offered to the Machine Manager: terminal gone`);
  });
});

describe('POST decisions/requests/done on a tracked request (Spec 2299)', () => {
  const ended = (id: string) => trackedDoneNotice(ports(), id, 'Can you look at the flaky test?');

  it('tells the Machine Manager once, set aside or back in the open list; its line is saved with the Done', async () => {
    const aside = await sent();
    const back = await sent();
    for (const id of [aside, back]) {
      await answer({ id });
      await track(id, 1);
    }
    await answer({ id: back, answer: 'Finished.' });
    events = [];

    expect((await done(aside)).body.requests).toMatchObject({ open: [{ id: back }], tracked: [] });
    expect(events).toEqual(['save manager', 'respond 200', 'offer manager']);
    expect((await done(back)).body.requests).toMatchObject({ open: [], tracked: [] });
    await done(aside);

    expect(managerLines().slice(2)).toEqual([ended(aside), ended(back)]);
  });

  it('tells main too while it owes an answer, each apart from the other', async () => {
    const id = await sent();
    await track(id, 0);
    events = [];
    deliverMessage.mockRejectedValueOnce(new Error('terminal gone'));
    expect((await done(id)).status).toBe(200);
    expect(events).toEqual(['save manager', 'respond 200', 'save main', 'offer manager']);
    expect(saved().slice(-2).map((m) => [m.to_agent, m.body])).toEqual([['manager', ended(id)], ['main', requestDoneNotice(id)]]);
  });

  it('tells it nothing of a request never tracked', async () => {
    await done(await sent());
    expect(managerLines()).toEqual([]);
    expect(deliverToManager).not.toHaveBeenCalled();
  });

  it('fails whole when the line cannot be saved: the request stays open to the owner, tracked, and nobody is told', async () => {
    const id = await sent();
    await track(id, 0);
    events = [];
    saveFails = true;
    await expect(done(id)).rejects.toThrow('disk full');
    expect(events).toEqual([]);
    expect(doneCount()).toBe(0);
    expect(requests()).toMatchObject({ open: [], tracked: [{ id }] });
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
    expect((await document()).requests).toEqual({ to: 'main', workspaceName: 'alpha', open: [], tracked: [] });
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
    expect((await document()).requests).toEqual({ to: 'main', workspaceName: 'alpha', open: [], tracked: [] });
  });

  it('its version moves with a Track, and with the answer that brings the request back (Spec 2299)', async () => {
    const id = await sent();
    const before = (await document()).version;
    await track(id, 0);
    const tracked = await document();
    expect(tracked.requests).toEqual(requests());
    expect(tracked.requests).toMatchObject({ open: [], tracked: [{ id }] });
    await answer({ id });
    const back = await document();
    expect(back.requests).toMatchObject({ open: [{ id }], tracked: [] });
    expect(new Set([before, tracked.version, back.version]).size).toBe(3);
  });

  it("gives an item the file names with a request's id no recipient and no thread; the request keeps its own", async () => {
    const id = await sent();
    fs.writeFileSync(decisionsFile, FILE.replace('## Ruled', `### ${id} · Kept for requests\n\n**Your word:** \`yes\` / \`no\`\n\n## Ruled`));
    const read = await document();
    expect(read.items.map((i) => [i.id, i.questionTo, i.qa])).toEqual([['main-1', 'main', []], [id, null, []]]);
    expect(read.requests!.open).toEqual([expect.objectContaining({ id, qa: [expect.objectContaining({ kind: 'asked', number: 1 })] })]);
  });
});

describe('Spec 2462 follow-up routes', () => {
  const opening = { title: 'Check the migration', owes: 'Report the result to the owner', from: 'ops', due: '2026-12-18T18:00:00+01:00' };

  async function follow(from = 'ops', extra: Record<string, unknown> = {}): Promise<string> {
    const result = await call(handleFollowupOpen, { ...opening, from, ...extra });
    expect(result).toMatchObject({ status: 200, body: { id: expect.stringMatching(/^followup\.[a-f0-9]{8}$/) } });
    return result.body.id;
  }

  async function news(id: string, text: string, from = 'ops', rest: Record<string, unknown> = {}) {
    const r = makeRes();
    await handleDecisionsAnswer(makeReq({ id, answer: text, from, ...rest }), r.res, workspace, log, ports(), async () => []);
    return { status: r.status(), body: r.json() };
  }

  it('adds two news entries to an architect’s own follow-up without a Decisions file or a waiting turn', async () => {
    fs.unlinkSync(decisionsFile);
    const previous = openRequestCounts(db, workspace);
    const id = await follow('ops', { text: 'First news' });
    expect((await news(id, 'Second news')).status).toBe(200);
    expect((await news(id, 'Third news')).status).toBe(200);
    expect((await news(id, 'Not yours', 'main')).status).toBe(403);
    expect((await news(id, 'No numbered answer', 'ops', { number: 1 })).status).toBe(400);
    expect(requests()).toMatchObject({
      open: [], tracked: [], followups: [{ id, architect: 'ops', dueAt: '2026-12-18T17:00:00.000Z', posts: [
        { markdown: 'First news' }, { markdown: 'Second news' }, { markdown: 'Third news' },
      ] }],
    });
    expect(openRequestCounts(db, workspace)).toEqual(previous);
    expect(saved()).toEqual([]);
  });

  it('validates registration, due, title and owes before writing anything', async () => {
    for (const from of ['builder-spir-1', 'manager', 'absent']) {
      expect((await call(handleFollowupOpen, { ...opening, from })).status).toBe(403);
    }
    for (const bad of [{ due: '2026-02-30T17:00Z' }, { due: '2026-12-18T17:00' }, { owes: ' ' }, { title: 'two\nlines' }, { title: 'e'.repeat(201) }, { text: '' }]) {
      expect((await call(handleFollowupOpen, { ...opening, ...bad })).status).toBe(400);
    }
    expect(requests().followups).toBeUndefined();
  });

  it('replies and notifies on owner Done once, to the opener rather than main or the Manager', async () => {
    const id = await follow();
    const reply = { id, text: 'Good. Any risks?', requestId: 'owner-press' };
    expect((await call(handleRequestsPost, reply)).status).toBe(200);
    expect((await call(handleRequestsPost, reply)).status).toBe(200);
    expect((await done(id)).status).toBe(200);
    expect((await done(id)).status).toBe(200);
    expect(saved().map(({ to_agent, body }) => ({ to_agent, body }))).toEqual([
      { to_agent: 'ops', body: expect.stringContaining(`REPLY ${id}: Check the migration\n> Good. Any risks?`) },
      { to_agent: 'ops', body: `DONE ${id}: the owner ended this follow-up.` },
    ]);
    expect((await thread(id)).body).toMatchObject({ thread: { open: false, qa: [], followup: { posts: [{ kind: 'reply', markdown: reply.text }] } } });
    expect(requests().followups).toBeUndefined();
    expect((await news(id, 'Too late')).status).toBe(409);
    expect((await track(id)).status).toBe(400);
    expect(deliverToManager).not.toHaveBeenCalled();
  });

  it('logs refused owner replies and Done without writing extra posts or notices', async () => {
    const id = await follow();
    const missing = id === 'followup.00000000' ? 'followup.00000001' : 'followup.00000000';
    const reply = { id, text: 'A reply', requestId: 'owner-press' };
    expect(await call(handleRequestsPost, { ...reply, text: 'x'.repeat(MAX_THREAD_TEXT_LENGTH + 1) }))
      .toMatchObject({ status: 400, body: { code: 'text-too-long' } });
    expect(saved()).toEqual([]);
    expect((await call(handleRequestsPost, reply)).status).toBe(200);
    expect((await call(handleRequestsPost, { ...reply, text: 'Different words' })).body)
      .toMatchObject({ code: 'invalid-request' });
    expect((await done(id)).status).toBe(200);
    expect((await call(handleRequestsPost, { ...reply, requestId: 'new-press' })).body)
      .toMatchObject({ code: 'followup-ended' });
    expect((await done(missing)).body).toMatchObject({ code: 'followup-unknown' });
    for (const [action, target, code] of [
      ['request', id, 'text-too-long'], ['request', id, 'invalid-request'],
      ['request', id, 'followup-ended'], ['Done', missing, 'followup-unknown'],
    ]) {
      expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining(`Attention ${action} refused for ${target} (${code})`));
    }
    expect(saved()).toHaveLength(2);
  });

  it('refuses a new reply without the opener but still records owner Done, or lets only the opener end it by command', async () => {
    const a = await follow();
    const b = await follow();
    expect((await call(handleFollowupDone, { id: b, from: 'main' })).status).toBe(403);
    expect((await call(handleFollowupDone, { id: b, from: 'ops' })).status).toBe(200);
    expect(saved()).toEqual([]);
    architects = ['main'];
    expect((await send({ id: a })).body).toMatchObject({ code: 'no-recipient' });
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining(`Attention request refused for ${a} (no-recipient)`));
    expect((await done(a)).status).toBe(200);
    expect(saved()).toEqual([{ id: expect.any(String), to_agent: 'ops', body: `DONE ${a}: the owner ended this follow-up.` }]);
  });

  it('lints any heading under the reserved prefix and refuses an item question on that id', async () => {
    const id = await follow();
    const filed = FILE.replace('### main-1', `### ${id}`);
    fs.writeFileSync(decisionsFile, filed);
    expect(lintDecisions(filed, { target: 'decisions-file', words: null, linkTarget: () => 'exists' })).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('Tower keeps for architect follow-ups') }),
    );
    const r = makeRes();
    await handleDecisionsAsk(makeReq({ id, question: 'Can I use an item question here?', requestId: 'ask-1' }), r.res, workspace, log, ports(), async () => []);
    expect(r.status()).toBe(400);
    expect(saved()).toEqual([]);
    expect((await thread(id)).body).toMatchObject({ thread: { open: true, qa: [], followup: { id, posts: [] } } });
  });

  it('keeps maximal multi-byte and densely quoted owner replies within the inbox body limit', () => {
    const title = '📌'.repeat(FOLLOWUP_TITLE_MAX);
    for (const text of ['ࠀ'.repeat(MAX_THREAD_TEXT_LENGTH), `x${'\n'.repeat(MAX_THREAD_TEXT_LENGTH - 2)}x`]) {
      expect(messageLimitError(followupReplyMessage('followup.1a2b3c4d', title, text))).toBeNull();
    }
  });
});
