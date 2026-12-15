/**
 * Spec 2338: fetchDecisionsHistory and fetchDecisionsHistoryTopic never throw. They map every response the
 * History route (or anything in front of it) can give to the topics or a card, a refusal or an error, as
 * fetchDecisions does for the document. A Tower without the route answers its dispatcher's 404, which is
 * an error, not a refusal.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import type { DecisionHistoryCard, DecisionHistoryTopic } from '@cluesmith/codev-types';
import { fetchDecisionsHistory, fetchDecisionsHistoryTopic } from '../src/lib/api.js';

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

const TOPIC: DecisionHistoryTopic = {
  key: 'item:3', type: 'item', id: 'main-3', title: 'Ship it?', outcome: 'ruled', word: 'ship', at: '2026-12-14T22:32:00.000Z', line: null,
};

const CARD: DecisionHistoryCard = {
  type: 'request',
  key: 'request:request.0a1b2c3d',
  request: { id: 'request.0a1b2c3d', qa: [], waitingOn: 'owner' },
  doneAt: '2026-12-14T21:00:00.000Z',
};

function respond(status: number, body: string, contentType = 'application/json') {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: { 'Content-Type': contentType } })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  storageMap.clear();
  delete (window as Window & { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

const ENDPOINT = { base: './workspace/L1VzZXJzL21lL3Nob3A/', authHeaders: () => ({ [TOWER_KEY_HEADER]: 'pane-key' }) };

describe('their URLs', () => {
  it('ask for the latest with no q, a search with its text encoded, and a topic by its key encoded', async () => {
    respond(200, JSON.stringify({ ok: true, topics: [], more: false }));
    await fetchDecisionsHistory('');
    await fetchDecisionsHistory('backup & restore #2 ½');
    await fetchDecisionsHistoryTopic('request:request.0a1b2c3d');
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      './api/decisions/history',
      './api/decisions/history?q=backup%20%26%20restore%20%232%20%C2%BD',
      './api/decisions/history?topic=request%3Arequest.0a1b2c3d',
    ]);
  });

  it("go under a workspace's base, with its key", async () => {
    respond(200, JSON.stringify({ ok: true, topics: [], more: false }));
    await fetchDecisionsHistory('backup', ENDPOINT);
    await fetchDecisionsHistoryTopic('item:3', ENDPOINT);
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.map(([url]) => url)).toEqual([`${ENDPOINT.base}api/decisions/history?q=backup`, `${ENDPOINT.base}api/decisions/history?topic=item%3A3`]);
    for (const [, init] of calls) expect(init?.headers).toEqual({ [TOWER_KEY_HEADER]: 'pane-key' });
  });
});

describe('fetchDecisionsHistory', () => {
  it('returns the topics and whether there were more from a 200', async () => {
    respond(200, JSON.stringify({ ok: true, topics: [{ ...TOPIC, inTitle: true }], more: true }));
    expect(await fetchDecisionsHistory('ship')).toEqual({ kind: 'topics', topics: [{ ...TOPIC, inTitle: true }], more: true });
  });

  it.each([
    [409, 'workspace-stopped', 'shop is not running.'],
    [400, 'invalid-request', 'A search is at most 200 characters.'],
    [500, 'config-error', 'The decisions file setting is not a string.'],
    [400, 'a-code-from-a-newer-tower', 'Newer.'],
  ])('returns an HTTP %i refusal with its code (%s) and message', async (status, code, message) => {
    respond(status, JSON.stringify({ ok: false, code, message }));
    expect(await fetchDecisionsHistory('')).toEqual({ kind: 'refused', code, message });
  });

  it.each([
    ['without topics', { ok: true, more: false }],
    ['without more', { ok: true, topics: [] }],
    ['with topics that are no list', { ok: true, topics: {}, more: false }],
  ])('calls a 200 %s an error', async (_name, body) => {
    respond(200, JSON.stringify(body));
    expect(await fetchDecisionsHistory('')).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 200)' });
  });
});

describe('fetchDecisionsHistoryTopic', () => {
  it("returns the topic's card from a 200", async () => {
    respond(200, JSON.stringify({ ok: true, topic: CARD }));
    expect(await fetchDecisionsHistoryTopic(CARD.key)).toEqual({ kind: 'topic', topic: CARD });
  });

  it('returns a refusal with its code and message', async () => {
    respond(404, JSON.stringify({ ok: false, code: 'not-found', message: "This topic is not in this workspace's history." }));
    expect(await fetchDecisionsHistoryTopic('item:999')).toEqual({ kind: 'refused', code: 'not-found', message: "This topic is not in this workspace's history." });
  });

  it.each([
    ['without a topic', { ok: true }],
    ['with a topic of no known type', { ok: true, topic: { ...CARD, type: 'line' } }],
    ['with a topic with no key', { ok: true, topic: { ...CARD, key: undefined } }],
  ])('calls a 200 %s an error', async (_name, body) => {
    respond(200, JSON.stringify(body));
    expect(await fetchDecisionsHistoryTopic(CARD.key)).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 200)' });
  });
});

describe.each([
  ['fetchDecisionsHistory', () => fetchDecisionsHistory('')],
  ['fetchDecisionsHistoryTopic', () => fetchDecisionsHistoryTopic('item:3')],
])('%s', (_name, read) => {
  it("calls a Tower without the route (its dispatcher's 404) an error", async () => {
    respond(404, JSON.stringify({ error: 'Not found' }));
    expect(await read()).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 404)' });
  });

  it('calls a reply that is not JSON an error', async () => {
    respond(401, 'Unauthorized', 'text/plain');
    expect(await read()).toEqual({ kind: 'error', message: 'Unexpected response from Tower (HTTP 401)' });
  });

  it('calls an unreachable Tower an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await read()).toEqual({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' });
  });
});
