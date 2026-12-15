/**
 * Specs 2269, 2299: postDecisionRequest, postDecisionRequestDone and postDecisionRequestTrack never throw. They map every response the
 * requests routes (or anything in front of them) can give to the workspace's open requests, a refusal
 * or an error, as fetchDecisions does for the document.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { DecisionRequests } from '@cluesmith/codev-types';
import { postDecisionRequest, postDecisionRequestDone, postDecisionRequestTrack } from '../src/lib/api.js';

// localStorage mock for jsdom (same pattern as the other web tests); the key lookup reads it.
const storageMap = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => storageMap.set(key, value),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear(),
    get length() { return storageMap.size; },
    key: (index: number) => [...storageMap.keys()][index] ?? null,
  },
  writable: true,
});

const REQUESTS: DecisionRequests = {
  to: 'main',
  workspaceName: 'codev',
  open: [{ id: 'request.0a1b2c3d', qa: [], waitingOn: 'architect' }],
};

function respond(status: number, body: string, contentType = 'application/json') {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: { 'Content-Type': contentType } })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const BODY = { text: 'Tidy the backlog.', requestId: 'r1' };

describe.each([
  ['postDecisionRequest', () => postDecisionRequest(BODY), './api/decisions/requests', BODY],
  ['postDecisionRequest, a reply', () => postDecisionRequest({ id: 'request.0a1b2c3d', ...BODY }), './api/decisions/requests', { id: 'request.0a1b2c3d', ...BODY }],
  ['postDecisionRequestDone', () => postDecisionRequestDone('request.0a1b2c3d'), './api/decisions/requests/done', { id: 'request.0a1b2c3d' }],
  ['postDecisionRequestTrack', () => postDecisionRequestTrack({ id: 'request.0a1b2c3d', answers: 2 }), './api/decisions/requests/track', { id: 'request.0a1b2c3d', answers: 2 }],
])('%s', (_name, send, route, sentBody) => {
  it('posts its body as JSON to its route relative to the workspace', async () => {
    respond(200, JSON.stringify({ ok: true, id: 'request.0a1b2c3d', requests: REQUESTS }));
    await send();
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe(route);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual(sentBody);
  });

  it('returns the request\'s id and the open requests from a 200', async () => {
    respond(200, JSON.stringify({ ok: true, id: 'request.0a1b2c3d', requests: REQUESTS }));
    expect(await send()).toEqual({ kind: 'requests', id: 'request.0a1b2c3d', requests: REQUESTS });
  });

  it('takes the tracked requests a newer Tower sends beside them (Spec 2299)', async () => {
    const requests: DecisionRequests = { ...REQUESTS, tracked: [{ id: 'request.4e5f6a7b', qa: [], waitingOn: 'owner', trackedAt: '2026-12-14T14:02:31.000Z' }] };
    respond(200, JSON.stringify({ ok: true, id: 'request.4e5f6a7b', requests }));
    expect(await send()).toEqual({ kind: 'requests', id: 'request.4e5f6a7b', requests });
  });

  it.each([
    [409, 'workspace-stopped', 'codev is not running, and this request was not sent. Start it, then send it again.'],
    [409, 'no-recipient', 'main is not an architect in this workspace, so there is nobody to ask.'],
    [409, 'request-done', 'The owner ended request.0a1b2c3d.'],
    [404, 'request-unknown', 'There is no request request.0a1b2c3d.'],
    [400, 'a-code-from-a-newer-tower', 'Newer.'],
  ])('returns an HTTP %i refusal with its code (%s) and message', async (status, code, message) => {
    respond(status, JSON.stringify({ ok: false, code, message }));
    expect(await send()).toEqual({ kind: 'refused', code, message });
  });

  it.each([
    ['without an id', { ok: true, requests: REQUESTS }],
    ['without requests', { ok: true, id: 'request.0a1b2c3d' }],
    ['with requests of another shape', { ok: true, id: 'request.0a1b2c3d', requests: { open: [] } }],
    ['with tracked requests that are not a list', { ok: true, id: 'request.0a1b2c3d', requests: { ...REQUESTS, tracked: {} } }],
    ['with the document instead', { ok: true, document: { version: 'v', items: [] } }],
  ])('treats an `ok: true` body %s as an error', async (_what, body) => {
    respond(200, JSON.stringify(body));
    expect(await send()).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 200)' });
  });

  it('treats a non-JSON body (the 401 "Unauthorized" text) as an error', async () => {
    respond(401, 'Unauthorized', 'text/plain');
    expect(await send()).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 401)' });
  });

  it('treats a JSON body without `ok` (a dispatcher { error }) as an error', async () => {
    respond(500, JSON.stringify({ error: 'boom' }));
    expect(await send()).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 500)' });
  });

  it('returns a network failure as an error instead of throwing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await send()).toEqual({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' });
  });
});
