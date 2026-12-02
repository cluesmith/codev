/**
 * Issue #2036: TowerFleetCache refetches only the workspace an event names (when the fleet holds it
 * as active), keeps per-workspace and list ordering, bounds its debounce with a maximum wait, and
 * fires only when the fleet changed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OverviewData } from '@cluesmith/codev-types';
import type { TowerWorkspace } from '@cluesmith/codev-sdk/tower-client';

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void): { dispose: () => void } => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    };
    fire = (e: T) => { this.listeners.forEach((l) => l(e)); };
    dispose = () => { this.listeners = []; };
  }
  return { EventEmitter: FakeEventEmitter };
});

const { TowerFleetCache, REFRESH_DEBOUNCE_MS, REFRESH_MAX_WAIT_MS } = await import('../views/tower-cache.js');

function ws(path: string, active = true): TowerWorkspace {
  return { path, name: path.slice(1), active, proxyUrl: `http://localhost${path}`, terminals: active ? 1 : 0 };
}

function ov(heldCount = 0): OverviewData {
  return {
    builders: [], backlog: [], pendingPRs: [], recentlyClosed: [], architects: [],
    heldCount, mailboxEscalated: false, queuedFeedback: {}, feedbackMode: 'forward',
  } as unknown as OverviewData;
}

type Pending<T> = { resolve: (v: T) => void };

function harness(list: TowerWorkspace[], overviews: Record<string, OverviewData | null>) {
  const sse: Array<(e: { type: string; data: string }) => void> = [];
  let manual = false;
  const listPending: Array<Pending<TowerWorkspace[]>> = [];
  const overviewPending = new Map<string, Array<Pending<OverviewData | null>>>();
  const listWorkspaces = vi.fn(() => {
    if (!manual) { return Promise.resolve(list); }
    return new Promise<TowerWorkspace[]>((resolve) => { listPending.push({ resolve }); });
  });
  const getOverview = vi.fn((path: string) => {
    if (!manual) { return Promise.resolve(overviews[path] ?? null); }
    return new Promise<OverviewData | null>((resolve) => {
      const queue = overviewPending.get(path) ?? [];
      queue.push({ resolve });
      overviewPending.set(path, queue);
    });
  });
  const cm = {
    getState: () => 'connected',
    getClient: () => ({ listWorkspaces, getOverview }),
    getWorkspacePath: () => '/a',
    onSSEEvent: (l: (e: { type: string; data: string }) => void) => { sse.push(l); return { dispose() {} }; },
    onStateChange: () => ({ dispose() {} }),
  } as unknown as import('../connection-manager.js').ConnectionManager;
  const logged: string[] = [];
  const cache = new TowerFleetCache(cm, Date.now, (m) => logged.push(m));
  const fired = vi.fn();
  cache.onDidChange(fired);
  return {
    cache, fired, logged, listWorkspaces, getOverview, listPending, overviewPending,
    setList(next: TowerWorkspace[]) { list = next; },
    setOverview(path: string, data: OverviewData | null) { overviews[path] = data; },
    manual() { manual = true; },
    event(workspace?: string) {
      const data = JSON.stringify({ type: 'overview-changed', title: 't', body: 'b', ...(workspace ? { workspace } : {}) });
      sse.forEach(l => l({ type: '', data }));
    },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function loaded(h: ReturnType<typeof harness>) {
  await h.cache.refresh();
  h.listWorkspaces.mockClear();
  h.getOverview.mockClear();
  h.fired.mockClear();
}

describe('targeted refetch', () => {
  it('an event naming an active fleet workspace fetches only its overview', async () => {
    const h = harness([ws('/a'), ws('/b'), ws('/c')], { '/a': ov(), '/b': ov(), '/c': ov() });
    await loaded(h);
    h.setOverview('/b', ov(2));
    h.event('/b');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.listWorkspaces).not.toHaveBeenCalled();
    expect(h.getOverview.mock.calls).toEqual([['/b']]);
    expect(h.cache.getOverview('/b')?.heldCount).toBe(2);
    expect(h.cache.getFleet().find(e => e.workspace.path === '/b')?.attention.heldTotal).toBe(2);
    expect(h.fired).toHaveBeenCalledTimes(1);
  });

  it('an unknown workspace, an unscoped event, and the poll each do the full fan-out', async () => {
    for (const trigger of ['unknown', 'unscoped', 'poll'] as const) {
      const h = harness([ws('/a'), ws('/b')], { '/a': ov(), '/b': ov() });
      await loaded(h);
      if (trigger === 'unknown') { h.event('/new'); }
      if (trigger === 'unscoped') { h.event(); }
      if (trigger === 'poll') { await vi.advanceTimersByTimeAsync(20_000); }
      await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
      expect(h.listWorkspaces, trigger).toHaveBeenCalledTimes(1);
      expect(h.getOverview, trigger).toHaveBeenCalledTimes(2);
      h.cache.dispose();
    }
  });

  it('scoped and unscoped events in one window give one full fan-out', async () => {
    const h = harness([ws('/a'), ws('/b')], { '/a': ov(), '/b': ov() });
    await loaded(h);
    h.event('/a');
    h.event();
    h.event('/b');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.listWorkspaces).toHaveBeenCalledTimes(1);
    expect(h.getOverview).toHaveBeenCalledTimes(2);
  });

  it('start direction: an event for a dormant fleet workspace does the full fan-out and shows it active', async () => {
    const h = harness([ws('/a'), ws('/b', false)], { '/a': ov(), '/b': ov() });
    await loaded(h);
    h.setList([ws('/a'), ws('/b')]);
    h.event('/b');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.listWorkspaces).toHaveBeenCalledTimes(1);
    expect(h.cache.getFleet().find(e => e.workspace.path === '/b')?.workspace.active).toBe(true);
    expect(h.cache.getOverview('/b')).not.toBeNull();
  });

  it('stop direction: a failed targeted fetch keeps last-known-good, then one full fan-out shows it dormant', async () => {
    const h = harness([ws('/a'), ws('/b')], { '/a': ov(), '/b': ov(4) });
    await loaded(h);
    h.setOverview('/b', null);
    h.setList([ws('/a'), ws('/b', false)]);
    h.event('/b');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.getOverview.mock.calls).toEqual([['/b']]);
    expect(h.cache.getOverview('/b')?.heldCount).toBe(4); // kept while the fan-out is pending
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.listWorkspaces).toHaveBeenCalledTimes(1);
    expect(h.cache.getFleet().find(e => e.workspace.path === '/b')?.workspace.active).toBe(false);
    expect(h.cache.getOverview('/b')).toBeNull();
  });
});

describe('ordering', () => {
  it('mixed landing: a targeted result newer than the in-flight fan-out survives it; the list is the fan-out\'s', async () => {
    const h = harness([ws('/a'), ws('/b')], { '/a': ov(), '/b': ov() });
    await loaded(h);
    h.manual();
    const fanOut = h.cache.refresh();                 // slow full fan-out
    await vi.advanceTimersByTimeAsync(0);
    h.listPending[0].resolve([ws('/a'), ws('/b'), ws('/c')]);
    await vi.advanceTimersByTimeAsync(0);             // its per-workspace fetches are now in flight
    h.event('/b');                                     // fast targeted fetch of /b, started later
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    h.overviewPending.get('/b')![1].resolve(ov(9));   // targeted lands first
    await vi.advanceTimersByTimeAsync(0);
    h.overviewPending.get('/a')![0].resolve(ov(1));
    h.overviewPending.get('/b')![0].resolve(ov(5));   // the fan-out's older /b
    h.overviewPending.get('/c')![0].resolve(ov(3));
    await fanOut;
    expect(h.cache.getOverview('/b')?.heldCount).toBe(9);
    expect(h.cache.getFleet().find(e => e.workspace.path === '/b')?.attention.heldTotal).toBe(9);
    expect(h.cache.getFleet().map(e => e.workspace.path)).toEqual(['/a', '/b', '/c']);
    expect(h.cache.getOverview('/a')?.heldCount).toBe(1);
  });

  it('a targeted result older than a later fan-out\'s fetch is dropped', async () => {
    const h = harness([ws('/a')], { '/a': ov() });
    await loaded(h);
    h.manual();
    h.event('/a');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);  // targeted fetch in flight
    const fanOut = h.cache.refresh();
    await vi.advanceTimersByTimeAsync(0);
    h.listPending[0].resolve([ws('/a')]);
    await vi.advanceTimersByTimeAsync(0);
    h.overviewPending.get('/a')![1].resolve(ov(2));  // fan-out's (newer) lands
    await fanOut;
    h.overviewPending.get('/a')![0].resolve(ov(1));  // targeted (older) lands late
    await vi.advanceTimersByTimeAsync(0);
    expect(h.cache.getOverview('/a')?.heldCount).toBe(2);
  });

  it('concurrent full refreshes end on the newest list', async () => {
    const h = harness([ws('/a')], { '/a': ov() });
    await loaded(h);
    h.setList([ws('/a'), ws('/b')]);
    h.setOverview('/b', ov());
    await Promise.all([h.cache.refresh(), h.cache.refresh(), h.cache.refresh()]);
    expect(h.cache.getFleet().map(e => e.workspace.path)).toEqual(['/a', '/b']);
  });

  it('the empty-list guard is evaluated against the list held at commit time', async () => {
    const h = harness([ws('/a')], { '/a': ov() });
    await loaded(h);
    h.setList([]);
    await h.cache.refresh();
    expect(h.cache.getFleet().map(e => e.workspace.path)).toEqual(['/a']);
  });

  it('a failed targeted fetch keeps last-known-good', async () => {
    const h = harness([ws('/a')], { '/a': ov(6) });
    await loaded(h);
    h.setOverview('/a', null);
    h.event('/a');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.cache.getOverview('/a')?.heldCount).toBe(6);
  });
});

describe('debounce max-wait', () => {
  it('sustained events every 100 ms still refresh about once a second (before: never)', async () => {
    const h = harness([ws('/a')], { '/a': ov() });
    await loaded(h);
    const timer = setInterval(() => h.event('/a'), 100);
    // Each refresh runs at most REFRESH_MAX_WAIT_MS after the first event it collects.
    await vi.advanceTimersByTimeAsync(3 * (REFRESH_MAX_WAIT_MS + 100));
    clearInterval(timer);
    expect(h.getOverview.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});

describe('change-gated fire', () => {
  it('does not fire when a refresh returns an unchanged fleet', async () => {
    const h = harness([ws('/a')], { '/a': ov() });
    await loaded(h);
    await h.cache.refresh();
    h.event('/a');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.fired).not.toHaveBeenCalled();
  });
});

describe('fallback is observable', () => {
  it('logs once per workspace a full fan-out still does not list under the event\'s spelling', async () => {
    const h = harness([ws('/a')], { '/a': ov() });
    await loaded(h);
    h.event('/A');                                   // a spelling the list never holds
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    h.event('/A');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.logged).toHaveLength(1);
    expect(h.logged[0]).toContain('/A');
  });

  it('does not log a newly registered workspace that the fan-out then lists', async () => {
    const h = harness([ws('/a')], { '/a': ov(), '/new': ov() });
    await loaded(h);
    h.setList([ws('/a'), ws('/new')]);
    h.event('/new');
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(h.logged).toEqual([]);
  });
});
