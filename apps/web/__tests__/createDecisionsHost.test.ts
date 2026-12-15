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

  it('posts a question to the workspace\'s ask route, with the given headers (Spec 2209)', async () => {
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: 'pane-key' }));
    const request = { id: 'main-1', question: 'Why?', requestId: 'r1' };
    expect(await host.ask!(request)).toEqual({ kind: 'document', document: DOC });
    expect(call().url).toBe(`${BASE}api/decisions/ask`);
    expect(call().init.method).toBe('POST');
    expect(call().init.headers).toEqual({ 'Content-Type': 'application/json', [TOWER_KEY_HEADER]: 'pane-key' });
    expect(JSON.parse(String(call().init.body))).toEqual(request);
  });

  it('posts a request, a reply, a Done and a Track to the workspace\'s requests routes, with the given headers (Specs 2269, 2299)', async () => {
    const requests = { to: 'main', workspaceName: 'shop', open: [] };
    fetchMock.mockImplementation(async () => json(200, { ok: true, id: 'request.0a1b2c3d', requests }));
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: 'pane-key' }));
    const fresh = { text: 'Tidy the backlog.', requestId: 'r1' };
    const reply = { id: 'request.0a1b2c3d', text: 'Yes.', requestId: 'r2' };
    expect(await host.sendRequest!(fresh)).toEqual({ kind: 'requests', id: 'request.0a1b2c3d', requests });
    expect(await host.sendRequest!(reply)).toEqual({ kind: 'requests', id: 'request.0a1b2c3d', requests });
    expect(await host.endRequest!('request.0a1b2c3d')).toEqual({ kind: 'requests', id: 'request.0a1b2c3d', requests });
    expect(await host.trackRequest!({ id: 'request.0a1b2c3d', answers: 2 })).toEqual({ kind: 'requests', id: 'request.0a1b2c3d', requests });
    expect([0, 1, 2, 3].map(index => call(index).url)).toEqual([
      `${BASE}api/decisions/requests`,
      `${BASE}api/decisions/requests`,
      `${BASE}api/decisions/requests/done`,
      `${BASE}api/decisions/requests/track`,
    ]);
    expect([0, 1, 2, 3].map(index => JSON.parse(String(call(index).init.body)))).toEqual([fresh, reply, { id: 'request.0a1b2c3d' }, { id: 'request.0a1b2c3d', answers: 2 }]);
    for (const index of [0, 1, 2, 3]) {
      expect(call(index).init.method).toBe('POST');
      expect(call(index).init.headers).toEqual({ 'Content-Type': 'application/json', [TOWER_KEY_HEADER]: 'pane-key' });
    }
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

  it("reads the workspace's History and a topic's card under the base, with the given headers (Spec 2338)", async () => {
    const card = { type: 'request', key: 'request:request.0a1b2c3d', request: { id: 'request.0a1b2c3d', qa: [], waitingOn: 'owner' }, doneAt: '2026-12-14T21:00:00.000Z' };
    fetchMock.mockResolvedValueOnce(json(200, { ok: true, topics: [], more: false }));
    fetchMock.mockResolvedValueOnce(json(200, { ok: true, topic: card }));
    const host = createDecisionsHost(BASE, () => ({ [TOWER_KEY_HEADER]: 'pane-key' }));
    expect(await host.history!('back up')).toEqual({ kind: 'topics', topics: [], more: false });
    expect(await host.historyTopic!('request:request.0a1b2c3d')).toEqual({ kind: 'topic', topic: card });
    expect([0, 1].map(index => call(index).url)).toEqual([
      `${BASE}api/decisions/history?q=back%20up`,
      `${BASE}api/decisions/history?topic=request%3Arequest.0a1b2c3d`,
    ]);
    for (const index of [0, 1]) expect(call(index).init.headers).toEqual({ [TOWER_KEY_HEADER]: 'pane-key' });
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

// #2084: a workspace image is never opened as a page itself. An object URL is the dashboard's
// origin, where an SVG would run its scripts as the dashboard; an SVG's data: URL is one no page
// can open. Either is shown on a page holding only an `<img>` of it.
describe('the full-size image page (#2084)', () => {
  const SVG_DATA_URL = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')}`;
  let opened: string[];
  let pages: Blob[];

  beforeEach(() => {
    opened = [];
    pages = [];
    vi.spyOn(window, 'open').mockImplementation((url) => { opened.push(String(url)); return null; });
    // jsdom has no object URLs.
    Object.assign(URL, {
      createObjectURL: vi.fn((blob: Blob) => { pages.push(blob); return `blob:http://dashboard.test/${pages.length}`; }),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The `<img>` sources on the one page opened. */
  async function imagesOnOpenedPage(): Promise<string[]> {
    expect(opened).toEqual(['blob:http://dashboard.test/1']);
    expect(pages[0].type).toBe('text/html');
    // jsdom's Blob has no text().
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(pages[0]);
    });
    const page = new DOMParser().parseFromString(text, 'text/html');
    expect(page.querySelectorAll('script')).toHaveLength(0);
    return [...page.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '');
  }

  it('shows an SVG from its data: URL on a page holding only an <img> of it', async () => {
    dashboardDecisionsHost.showImage!({ src: SVG_DATA_URL, alt: 'Stacked' });
    expect(await imagesOnOpenedPage()).toEqual([SVG_DATA_URL]);
  });

  it('shows another workspace image from its object URL the same way', async () => {
    dashboardDecisionsHost.showImage!({ src: 'blob:http://dashboard.test/shot', alt: 'Shot' });
    expect(await imagesOnOpenedPage()).toEqual(['blob:http://dashboard.test/shot']);
  });

  it('opens nothing for a data: URL of any other kind', () => {
    dashboardDecisionsHost.showImage!({ src: 'data:text/html;base64,PHNjcmlwdD4=', alt: 'page' });
    expect(opened).toEqual([]);
  });
});
