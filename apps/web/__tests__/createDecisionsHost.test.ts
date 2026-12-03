/**
 * Spec 2045 Phase 4: `createDecisionsHost(baseUrl, authHeaders)`, the dashboard's Decisions host for
 * any workspace's routes. The Tower page makes one per running workspace (`./workspace/<enc>/`);
 * the dashboard's own is the same host at `./`, unchanged.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import type { DecisionsDocument } from '@cluesmith/codev-types';
import { createDecisionsHost, dashboardDecisionsHost } from '../src/lib/decisionsHost.js';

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

const DOC: DecisionsDocument = {
  path: 'codev/state/pending-decisions.md',
  version: 'v1',
  items: [],
  ruledMarkdown: '',
  problems: [],
};

const BASE = './workspace/L1VzZXJzL21lL3Nob3A/';

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function call(index = 0): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[index];
  return { url: String(url), init: init ?? {} };
}

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>(async () => json(200, { ok: true, document: DOC }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  storageMap.clear();
  delete (window as Window & { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

describe('createDecisionsHost with a base', () => {
  it('reads the workspace\'s decisions under the base, with the given headers', async () => {
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: 'pane-key' }));
    expect(await host.read()).toEqual({ kind: 'document', document: DOC });
    expect(call().url).toBe(`${BASE}api/decisions`);
    expect(call().init.headers).toEqual({ [TOWER_KEY_HEADER]: 'pane-key' });
  });

  it('posts a ruling to the workspace\'s rule route, with the given headers', async () => {
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: 'pane-key' }));
    const request = { id: 'main-1', fingerprint: 'fp', word: 'approve' };
    expect(await host.rule(request)).toEqual({ kind: 'document', document: DOC });
    expect(call().url).toBe(`${BASE}api/decisions/rule`);
    expect(call().init.method).toBe('POST');
    expect(call().init.headers).toEqual({ 'Content-Type': 'application/json', [TOWER_KEY_HEADER]: 'pane-key' });
    expect(JSON.parse(String(call().init.body))).toEqual(request);
  });

  it('fetches an image from the workspace, with the given headers and the view\'s signal', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { 'Content-Type': 'image/png' } }));
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: 'pane-key' }));
    const controller = new AbortController();
    const result = await host.image('../shots/a b.png', controller.signal);
    expect(result.kind).toBe('image');
    expect(call().url).toBe(`${BASE}api/decisions/image?path=..%2Fshots%2Fa%20b.png`);
    expect(call().init.headers).toEqual({ [TOWER_KEY_HEADER]: 'pane-key' });
    expect(call().init.signal).toBe(controller.signal);
  });

  it('reads the headers on every request, so a key stored later is sent', async () => {
    let key = 'first';
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: key }));
    await host.read();
    key = 'second';
    await host.read();
    expect(call(0).init.headers).toEqual({ [TOWER_KEY_HEADER]: 'first' });
    expect(call(1).init.headers).toEqual({ [TOWER_KEY_HEADER]: 'second' });
  });

  it('maps responses exactly as the dashboard\'s host does', async () => {
    fetchMock.mockResolvedValueOnce(json(404, { ok: false, code: 'not-found', message: 'There is no decisions file at x.md.' }));
    fetchMock.mockResolvedValueOnce(json(409, { ok: false, code: 'item-changed', message: 'The item changed.' }));
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const host = createDecisionsHost(BASE, () => ({}));
    expect(await host.read()).toEqual({ kind: 'not-found', message: 'There is no decisions file at x.md.' });
    expect(await host.rule({ id: 'main-1', fingerprint: 'fp' })).toEqual({ kind: 'refused', code: 'item-changed', message: 'The item changed.' });
    expect(await host.read()).toEqual({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' });
  });

  it('opens links and full-size images as the dashboard does', () => {
    const host = createDecisionsHost(BASE, () => ({}));
    expect(host.openExternal).toBe(dashboardDecisionsHost.openExternal);
    expect(host.showImage).toBe(dashboardDecisionsHost.showImage);
  });

  it('refuses a base that does not end in "/"', () => {
    expect(() => createDecisionsHost('./workspace/abc', () => ({}))).toThrow(/must end in "\/"/);
  });
});

describe('the dashboard\'s own host', () => {
  it('is the same host at the page\'s base, with the page\'s key', async () => {
    (window as Window & { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'page-key';
    await dashboardDecisionsHost.read();
    await dashboardDecisionsHost.rule({ id: 'main-1', fingerprint: 'fp', comment: 'ok' });
    expect(call(0).url).toBe('./api/decisions');
    expect(call(0).init.headers).toEqual({ [TOWER_KEY_HEADER]: 'page-key' });
    expect(call(1).url).toBe('./api/decisions/rule');
    expect(call(1).init.headers).toEqual({ 'Content-Type': 'application/json', [TOWER_KEY_HEADER]: 'page-key' });
  });
});
