/**
 * The decisions routes (Spec 1819, #1938) through the client (Spec 1963). The VS Code extension
 * serves its Decisions panel through these, so the contract under test is that nothing the
 * dashboard shows is lost on the way: a refusal keeps its `code` and `message` whatever its HTTP
 * status, an image keeps its bytes and type, and "Tower answered with something else" stays
 * distinct from "Tower was not reached". None of them ever rejects. The last three carry the
 * questions on an item and their answers (Spec 2209), and the owner's requests (Specs 2269, 2299).
 */

import { describe, it, expect, vi } from 'vitest';
import { TowerClient } from '../tower-client.js';
import { encodeWorkspacePath } from '../workspace.js';

interface Scripted {
  status: number;
  /** A JSON body; or `text` for a raw one; or `bytes` for a binary one. */
  body?: unknown;
  text?: string;
  bytes?: Uint8Array;
  contentType?: string;
}

/** A client whose transport answers with `response`, capturing what it sent. */
function clientWith(response: Scripted | Error, key: string | null = 'secret-key') {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (response instanceof Error) throw response;
    const text = response.text ?? (response.body === undefined ? '' : JSON.stringify(response.body));
    const bytes = response.bytes ?? new TextEncoder().encode(text);
    const headers = new Headers();
    if (response.contentType) headers.set('Content-Type', response.contentType);
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      headers,
      text: async () => text,
      json: async () => JSON.parse(text),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as unknown as Response;
  });
  const client = new TowerClient({ port: 4100, getAuthKey: () => key, fetchFn: fetchFn as unknown as typeof fetch });
  return { client, calls };
}

const WS = '/Users/me/project';
const BASE = `http://localhost:4100/workspace/${encodeWorkspacePath(WS)}/api/decisions`;

const DOCUMENT = { path: 'codev/decisions.md', version: 'v1', items: [], ruledMarkdown: '', problems: [] };

function refusedConnection(): Error {
  return Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
}

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

describe('getDecisions', () => {
  it("reads the workspace's decisions route with the key and returns the document", async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, document: DOCUMENT } });

    const result = await client.getDecisions(WS);

    expect(result).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, document: DOCUMENT } });
    expect(calls[0].url).toBe(BASE);
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
  });

  it('keeps the not-found refusal (no decisions file) with its code and message', async () => {
    const refusal = { ok: false, code: 'not-found', message: 'There is no decisions file at codev/decisions.md.' };
    const { client } = clientWith({ status: 404, body: refusal });

    expect(await client.getDecisions(WS)).toEqual({ kind: 'verdict', status: 404, verdict: refusal });
  });

  it("is unreadable when the body is not a decisions body (a 401's plain text)", async () => {
    const { client } = clientWith({ status: 401, text: 'Unauthorized' });

    expect(await client.getDecisions(WS)).toEqual({ kind: 'unreadable', status: 401 });
  });

  it('is unreadable when a success body lacks the document fields the view needs', async () => {
    const { client } = clientWith({ status: 200, body: { ok: true, document: { path: 'x' } } });

    expect(await client.getDecisions(WS)).toEqual({ kind: 'unreadable', status: 200 });
  });

  it('is unreachable, not a verdict, when the connection is refused', async () => {
    const { client } = clientWith(refusedConnection());

    expect(await client.getDecisions(WS)).toEqual({ kind: 'unreachable', error: 'Tower not running' });
  });

  it('is unreachable with the transport message for any other failure', async () => {
    const { client } = clientWith(new Error('socket hang up'));

    expect(await client.getDecisions(WS)).toEqual({ kind: 'unreachable', error: 'socket hang up' });
  });
});

describe('ruleDecision', () => {
  const REQUEST = { id: 'D-1', fingerprint: 'abc', word: 'ship', comment: 'Looks right.' };

  it('posts the ruling as JSON to the rule route and returns the re-parsed document', async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, document: DOCUMENT } });

    const result = await client.ruleDecision(WS, REQUEST);

    expect(result).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, document: DOCUMENT } });
    expect(calls[0].url).toBe(`${BASE}/rule`);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(REQUEST);
    expect(headersOf(calls[0].init)['Content-Type']).toBe('application/json');
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
  });

  it.each([
    [409, 'item-changed', 'D-1 changed since you opened it; nothing was written.'],
    [400, 'comment-heading', 'A comment cannot contain a heading.'],
    [500, 'write-failed', 'codev/decisions.md could not be written; the file is unchanged.'],
  ])('keeps a %i refusal (%s) with its code and message', async (status, code, message) => {
    const { client } = clientWith({ status, body: { ok: false, code, message } });

    expect(await client.ruleDecision(WS, REQUEST)).toEqual({ kind: 'verdict', status, verdict: { ok: false, code, message } });
  });

  it('is unreachable when Tower is down', async () => {
    const { client } = clientWith(refusedConnection());

    expect(await client.ruleDecision(WS, REQUEST)).toEqual({ kind: 'unreachable', error: 'Tower not running' });
  });
});

describe('askDecision and answerDecision (Spec 2209)', () => {
  const ASK = { id: 'D-1', question: 'Why?', requestId: 'press-1' };
  const ANSWER = { id: 'D-1', number: 1, answer: 'Because.', from: 'main' };

  it.each([
    ['ask', ASK, (client: TowerClient) => client.askDecision(WS, ASK)],
    ['answer', ANSWER, (client: TowerClient) => client.answerDecision(WS, ANSWER)],
  ] as const)('%s: posts it as JSON with the key and returns the document', async (route, sent, call) => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, document: DOCUMENT } });

    expect(await call(client)).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, document: DOCUMENT } });
    expect(calls[0].url).toBe(`${BASE}/${route}`);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(sent);
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
  });

  it('keeps a refusal with its code and message', async () => {
    const refusal = { ok: false, code: 'no-recipient', message: 'No architect is registered in this workspace.' };
    expect(await clientWith({ status: 409, body: refusal }).client.askDecision(WS, ASK)).toEqual({ kind: 'verdict', status: 409, verdict: refusal });
  });

  it("is unreadable from a Tower without the routes, and unreachable when it is down", async () => {
    const older = clientWith({ status: 404, body: { error: 'Not found' } }).client;
    expect(await older.askDecision(WS, ASK)).toEqual({ kind: 'unreadable', status: 404 });
    expect(await older.answerDecision(WS, ANSWER)).toEqual({ kind: 'unreadable', status: 404 });
    expect(await clientWith(refusedConnection()).client.askDecision(WS, ASK)).toEqual({ kind: 'unreachable', error: 'Tower not running' });
  });
});

describe("answerDecision on a request, and getDecisionRequests (Spec 2269)", () => {
  const ANSWER = { id: 'request.3f9a2c1b', number: 1, answer: 'Done: it was a flaky test.', from: 'main' };
  const THREAD = { id: 'request.3f9a2c1b', open: true, qa: [] };
  const REQUESTS = { to: 'main', workspaceName: 'project', open: [{ id: 'request.3f9a2c1b', qa: [], waitingOn: 'owner' }] };

  it("reads an answer on a request as the request's thread, and an item's as the document", async () => {
    expect(await clientWith({ status: 200, body: { ok: true, thread: THREAD } }).client.answerDecision(WS, ANSWER))
      .toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, thread: THREAD } });
    expect(await clientWith({ status: 200, body: { ok: true, document: DOCUMENT } }).client.answerDecision(WS, ANSWER))
      .toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, document: DOCUMENT } });
  });

  it.each([
    ['neither a document nor a thread', { ok: true }],
    ['a thread without its entries', { ok: true, thread: { id: 'request.3f9a2c1b', open: true } }],
  ])('is unreadable when an answer is %s', async (_what, body) => {
    expect(await clientWith({ status: 200, body }).client.answerDecision(WS, ANSWER)).toEqual({ kind: 'unreadable', status: 200 });
  });

  it("keeps an answer's refusal with its code and message", async () => {
    const refusal = { ok: false, code: 'request-done', message: 'The owner ended request request.3f9a2c1b, so the answer was not recorded; no answer is needed.' };
    expect(await clientWith({ status: 409, body: refusal }).client.answerDecision(WS, ANSWER)).toEqual({ kind: 'verdict', status: 409, verdict: refusal });
  });

  it("reads the workspace's open requests with the key", async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, requests: REQUESTS } });
    expect(await client.getDecisionRequests(WS)).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, requests: REQUESTS } });
    expect(calls[0].url).toBe(`${BASE}/requests`);
    expect(calls[0].init.method).toBeUndefined();
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
  });

  it.each([
    ['no requests', { ok: true }],
    ['requests without their list', { ok: true, requests: { to: 'main', workspaceName: 'project' } }],
    ['requests without the workspace name', { ok: true, requests: { to: 'main', open: [] } }],
    ['requests whose recipient is neither a name nor null', { ok: true, requests: { workspaceName: 'project', open: [] } }],
  ])('is unreadable when a requests body is %s', async (_what, body) => {
    expect(await clientWith({ status: 200, body }).client.getDecisionRequests(WS)).toEqual({ kind: 'unreadable', status: 200 });
  });

  it('keeps a refusal, is unreadable from a Tower without the route, and unreachable when it is down', async () => {
    const refusal = { ok: false, code: 'workspace-stopped', message: 'project is not running, so its Attention items are not read. Start it to see them.' };
    expect(await clientWith({ status: 409, body: refusal }).client.getDecisionRequests(WS)).toEqual({ kind: 'verdict', status: 409, verdict: refusal });
    expect(await clientWith({ status: 404, body: { error: 'Not found' } }).client.getDecisionRequests(WS)).toEqual({ kind: 'unreadable', status: 404 });
    expect(await clientWith(refusedConnection()).client.getDecisionRequests(WS)).toEqual({ kind: 'unreachable', error: 'Tower not running' });
  });
});

describe('trackDecisionRequest and getMachineDecisions (Spec 2299)', () => {
  const BODY = { id: 'request.3f9a2c1b', answers: 1 };
  const REQUESTS = { to: 'main', workspaceName: 'project', open: [], tracked: [{ id: BODY.id, qa: [], waitingOn: 'owner', trackedAt: '2026-12-14T14:02:31.000Z' }] };

  it("posts the press with the key, and reads the workspace's requests back", async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, id: BODY.id, requests: REQUESTS } });
    expect(await client.trackDecisionRequest(WS, BODY)).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, id: BODY.id, requests: REQUESTS } });
    expect(calls[0].url).toBe(`${BASE}/requests/track`);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init.body))).toEqual(BODY);
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
  });

  it('keeps a refusal, is unreadable from a Tower without the route, and unreachable when it is down', async () => {
    const refusal = { ok: false, code: 'request-done', message: 'You ended request request.3f9a2c1b, so nothing was tracked.' };
    expect(await clientWith({ status: 409, body: refusal }).client.trackDecisionRequest(WS, BODY)).toEqual({ kind: 'verdict', status: 409, verdict: refusal });
    expect(await clientWith({ status: 404, body: { error: 'Not found' } }).client.trackDecisionRequest(WS, BODY)).toEqual({ kind: 'unreadable', status: 404 });
    expect(await clientWith(refusedConnection()).client.trackDecisionRequest(WS, BODY)).toEqual({ kind: 'unreachable', error: 'Tower not running' });
  });

  it("reads every running workspace's Attention in one answer, and tells a Tower that is down from one that answers", async () => {
    const report = { generatedAt: '2026-12-14T14:02:31.000Z', workspaces: [{ path: WS, name: 'project', requests: REQUESTS }] };
    const { client, calls } = clientWith({ status: 200, body: report });
    expect(await client.getMachineDecisions()).toEqual({ ok: true, report });
    expect(calls[0].url).toBe('http://localhost:4100/api/machine/decisions');
    expect(await clientWith(refusedConnection()).client.getMachineDecisions()).toMatchObject({ ok: false, unanswered: true, notRunning: true });
  });
});

describe('getDecisionThread (Spec 2209)', () => {
  const THREAD = { id: 'main-1', open: false, qa: [] };

  it('asks for the item by its id and returns the thread', async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, thread: THREAD } });
    expect(await client.getDecisionThread(WS, 'main 1&x')).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, thread: THREAD } });
    expect(calls[0].url).toBe(`${BASE}/thread?id=main%201%26x`);
  });

  it.each([
    ['no thread', { ok: true }],
    ['a document', { ok: true, document: DOCUMENT }],
    ['a thread without its entries', { ok: true, thread: { id: 'main-1', open: true } }],
    ['a thread that does not say whether the item is open', { ok: true, thread: { id: 'main-1', qa: [] } }],
  ])('is unreadable when a success body is %s', async (_what, body) => {
    expect(await clientWith({ status: 200, body }).client.getDecisionThread(WS, 'main-1')).toEqual({ kind: 'unreadable', status: 200 });
  });

  it('keeps a refusal with its code and message', async () => {
    const refusal = { ok: false, code: 'heading-missing', message: 'There is no open item main-99.' };
    expect(await clientWith({ status: 409, body: refusal }).client.getDecisionThread(WS, 'main-99')).toEqual({ kind: 'verdict', status: 409, verdict: refusal });
  });
});

describe('getDecisionImage', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

  it('returns the bytes and type unchanged, asking for the path as written, with the key', async () => {
    const { client, calls } = clientWith({ status: 200, bytes: PNG, contentType: 'image/png' });

    const result = await client.getDecisionImage(WS, '../shots/my shot.png');

    expect(result).toEqual({ kind: 'image', bytes: PNG, contentType: 'image/png' });
    expect(calls[0].url).toBe(`${BASE}/image?path=${encodeURIComponent('../shots/my shot.png')}`);
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
    // A GET of bytes: no JSON content type is forced on it.
    expect(headersOf(calls[0].init)['Content-Type']).toBeUndefined();
  });

  it('sends no key header when there is no key', async () => {
    const { client, calls } = clientWith({ status: 200, bytes: PNG, contentType: 'image/png' }, null);

    await client.getDecisionImage(WS, 'a.png');

    expect(headersOf(calls[0].init)['codev-tower-key']).toBeUndefined();
  });

  it('is unreadable when a 2xx answer is not an image', async () => {
    const { client } = clientWith({ status: 200, text: '<html></html>', contentType: 'text/html' });

    expect(await client.getDecisionImage(WS, 'a.png')).toEqual({ kind: 'unreadable', status: 200 });
  });

  it.each([
    [404, 'not-found', 'There is no image at a.png.'],
    [400, 'outside-workspace', 'The image ../../etc/x.png is outside the workspace, so it was not read.'],
    [413, 'image-too-large', 'The image a.png is 20000000 bytes, over the 10485760-byte limit, so it was not read.'],
    [415, 'not-an-image', 'a.txt is not a png, jpg, jpeg, gif, webp, svg image, so it was not read.'],
  ])('keeps a %i refusal (%s) with its code and message', async (status, code, message) => {
    const { client } = clientWith({ status, body: { ok: false, code, message }, contentType: 'application/json' });

    expect(await client.getDecisionImage(WS, 'a.png')).toEqual({ kind: 'verdict', status, verdict: { ok: false, code, message } });
  });

  it('is unreadable when a refusal body is not a decisions refusal', async () => {
    const { client } = clientWith({ status: 401, text: 'Unauthorized' });

    expect(await client.getDecisionImage(WS, 'a.png')).toEqual({ kind: 'unreadable', status: 401 });
  });

  it('is unreachable when the connection is refused, and when the request times out', async () => {
    expect(await clientWith(refusedConnection()).client.getDecisionImage(WS, 'a.png'))
      .toEqual({ kind: 'unreachable', error: 'Tower not running' });
    expect(await clientWith(new Error('The operation was aborted due to timeout')).client.getDecisionImage(WS, 'a.png'))
      .toEqual({ kind: 'unreachable', error: 'Request timeout' });
  });
});

describe('architect follow-up writes', () => {
  it('uses the local workspace follow-up routes with the architect name', async () => {
    const id = 'followup.1a2b3c4d';
    const verdict = { ok: true, id };
    const { client, calls } = clientWith({ status: 200, body: verdict });
    const open = { title: 'Migration check', owes: 'An update for the owner', from: 'review' };
    expect(await client.openDecisionFollowup(WS, open)).toMatchObject({ kind: 'verdict', verdict });
    expect(await client.endDecisionFollowup(WS, { id, from: 'review' })).toMatchObject({ kind: 'verdict', verdict });
    expect(calls.map(({ url, init }) => [url, init.method, JSON.parse(init.body as string)])).toEqual([
      [`${BASE}/followups`, 'POST', open],
      [`${BASE}/followups/done`, 'POST', { id, from: 'review' }],
    ]);
  });
});

describe('iceDecisionItems and uniceDecisionItems (Spec 2496)', () => {
  it('posts the ids and the date to the ice route and returns the re-parsed document', async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, document: DOCUMENT } });
    const body = { ids: ['D-1', 'D-2'], until: '2027-01-05T09:00:00.000Z' };

    const result = await client.iceDecisionItems(WS, body);

    expect(result).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, document: DOCUMENT } });
    expect(calls[0].url).toBe(`${BASE}/ice`);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(body);
    expect(headersOf(calls[0].init)['Content-Type']).toBe('application/json');
    expect(headersOf(calls[0].init)['codev-tower-key']).toBe('secret-key');
  });

  it('posts the ids to the unice route', async () => {
    const { client, calls } = clientWith({ status: 200, body: { ok: true, document: DOCUMENT } });

    const result = await client.uniceDecisionItems(WS, { ids: ['D-1'] });

    expect(result).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, document: DOCUMENT } });
    expect(calls[0].url).toBe(`${BASE}/unice`);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ ids: ['D-1'] });
  });

  it('keeps a refusal with its code and message', async () => {
    const refused = { ok: false, code: 'already-ruled', message: 'Item D-1 already has your word under it, so nothing was put on ice.' };
    const { client } = clientWith({ status: 409, body: refused });

    expect(await client.iceDecisionItems(WS, { ids: ['D-1'] })).toEqual({ kind: 'verdict', status: 409, verdict: refused });
  });

  it('is unreachable when Tower is down', async () => {
    const { client } = clientWith(refusedConnection());

    expect(await client.uniceDecisionItems(WS, { ids: ['D-1'] })).toEqual({ kind: 'unreachable', error: 'Tower not running' });
  });
});
