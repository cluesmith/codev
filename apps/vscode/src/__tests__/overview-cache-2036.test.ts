/**
 * Issue #2036: OverviewCache refetches only for its own workspace's events, throttles a burst to
 * one leading plus one trailing fetch, and fires `onDidChange` only when what the views render
 * changed. The #916 guarantee (a burst ends on the final server state) is re-asserted through the
 * throttle, and the Pull Requests view still redraws when its data changes.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OverviewData } from '@cluesmith/codev-types';

const prune = vi.hoisted(() => vi.fn(async () => [] as string[]));

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void): { dispose: () => void } => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    };
    fire = vi.fn((e: T) => { this.listeners.forEach((l) => l(e)); });
  }
  class TreeItem {
    id?: string;
    constructor(public label: string, public collapsibleState?: number) {}
  }
  return {
    EventEmitter: FakeEventEmitter,
    TreeItem,
    ThemeIcon: class { constructor(public id: string) {} },
    ThemeColor: class { constructor(public id: string) {} },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { from: (parts: object) => ({ ...parts }), parse: (value: string) => ({ value }) },
    workspace: { getConfiguration: () => ({ get: (_k: string, def: unknown) => def }) },
  };
});

vi.mock('../pr-refs.js', () => ({ prunePullRequestRefs: prune }));
// The window's identity and the envelope's: resolved by string here, so a test can name another
// workspace without touching the filesystem (the real resolver is tested in the sdk).
vi.mock('@cluesmith/codev-sdk/node/workspace-path', () => ({
  resolveWorkspaceIdentity: (p: string) => (p.startsWith('/missing') ? null : p.replace(/\/+$/, '')),
}));

const { OverviewCache, SSE_REFRESH_WINDOW_MS, MAX_SILENT_COMMIT_MS } = await import('../views/overview-data.js');
const { PullRequestsProvider } = await import('../views/pull-requests.js');
const { IDLE_WAITING_THRESHOLD_MS } = await import('@cluesmith/codev-sdk/builder-helpers');

const NOW = Date.parse('2026-12-01T12:00:00Z');
const OWN = '/repos/own';

function overview(over: Partial<OverviewData> = {}): OverviewData {
  return {
    builders: [], backlog: [], pendingPRs: [], recentlyClosed: [], architects: [],
    heldCount: 0, mailboxEscalated: false, queuedFeedback: {}, feedbackMode: 'forward',
    ...over,
  } as unknown as OverviewData;
}

function builder(lastDataAt: string | null, over: Record<string, unknown> = {}) {
  return {
    id: 'b1', roleId: 'builder-spir-1', issueId: '1', issueTitle: null, phase: 'implement',
    blocked: null, blockedGate: null, blockedSince: null, prReady: false,
    idleMs: 1, lastDataAt, agentState: null, ...over,
  };
}

function ago(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

type Deferred = { resolve: (d: OverviewData | null) => void };

function harness() {
  const sse: Array<(e: { type: string; data: string }) => void> = [];
  const pending: Deferred[] = [];
  let mode: 'auto' | 'manual' = 'auto';
  let next: OverviewData | null = overview();
  const getOverview = vi.fn(() => {
    if (mode === 'auto') { return Promise.resolve(next); }
    return new Promise<OverviewData | null>((resolve) => { pending.push({ resolve }); });
  });
  let now = NOW;
  const cm = {
    getState: () => 'connected',
    getClient: () => ({ getOverview }),
    getWorkspacePath: () => OWN,
    onSSEEvent: (l: (e: { type: string; data: string }) => void) => { sse.push(l); return { dispose() {} }; },
    onStateChange: () => ({ dispose() {} }),
  } as unknown as import('../connection-manager.js').ConnectionManager;
  const cache = new OverviewCache(cm, () => now);
  const fired = vi.fn();
  cache.onDidChange(fired);
  return {
    cache, fired, getOverview, pending,
    serve(data: OverviewData | null) { next = data; },
    manual() { mode = 'manual'; },
    advanceClock(ms: number) { now += ms; },
    event(workspace?: string) {
      const data = JSON.stringify({ type: 'overview-changed', title: 't', body: 'b', ...(workspace ? { workspace } : {}) });
      sse.forEach(l => l({ type: '', data }));
    },
    rawEvent(data: string) { sse.forEach(l => l({ type: '', data })); },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('workspace scoping', () => {
  it('does not fetch for an event naming another workspace', async () => {
    const h = harness();
    h.event('/repos/other');
    await vi.runAllTimersAsync();
    expect(h.getOverview).not.toHaveBeenCalled();
  });

  it('fetches for its own workspace, any spelling the resolver equates, and an unscoped event', async () => {
    for (const named of [OWN, `${OWN}/`, undefined]) {
      const h = harness();
      h.event(named);
      await vi.runAllTimersAsync();
      expect(h.getOverview, String(named)).toHaveBeenCalledTimes(1);
    }
  });

  it('fails open: an unparseable or empty event, or an unresolvable path, still fetches', async () => {
    for (const send of [
      (h: ReturnType<typeof harness>) => h.rawEvent('not json'),
      (h: ReturnType<typeof harness>) => h.rawEvent(''),
      (h: ReturnType<typeof harness>) => h.event('/missing/elsewhere'),
    ]) {
      const h = harness();
      send(h);
      await vi.runAllTimersAsync();
      expect(h.getOverview).toHaveBeenCalledTimes(1);
    }
  });
});

describe('throttle', () => {
  it('a burst fetches once at once and once trailing', async () => {
    const h = harness();
    h.event(OWN);
    expect(h.getOverview).toHaveBeenCalledTimes(1);
    h.event(OWN);
    h.event(OWN);
    h.event(OWN);
    expect(h.getOverview).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_WINDOW_MS);
    expect(h.getOverview).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_WINDOW_MS * 5);
    expect(h.getOverview).toHaveBeenCalledTimes(2);
  });

  it('a single event costs one fetch, no trailing one', async () => {
    const h = harness();
    h.event(OWN);
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_WINDOW_MS * 5);
    expect(h.getOverview).toHaveBeenCalledTimes(1);
  });
});

describe('#916 through the throttle: a burst ends on the final server state', () => {
  it('three events with a slow first fetch commit and fire the last server state', async () => {
    const h = harness();
    h.manual();
    h.event(OWN);                                    // leading fetch #1 (slow)
    h.event(OWN);                                    // in flight: schedules a trailing fetch
    h.event(OWN);
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_WINDOW_MS);
    expect(h.getOverview).toHaveBeenCalledTimes(2); // trailing fetch #2 started after the events
    h.pending[1].resolve(overview({ heldCount: 3 })); // the final state lands first
    await vi.advanceTimersByTimeAsync(0);
    h.pending[0].resolve(overview({ heldCount: 1 })); // the slow, older one lands late
    await vi.advanceTimersByTimeAsync(0);
    expect(h.cache.getData()?.heldCount).toBe(3);
    expect(h.fired).toHaveBeenCalledTimes(1);
  });

  it('an event late in the window, or after the leading fetch is in flight, gets a fetch that starts after it', async () => {
    const h = harness();
    h.manual();
    h.event(OWN);
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_WINDOW_MS - 1);
    h.event(OWN);                                    // late in the window
    const before = h.getOverview.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1);
    expect(h.getOverview.mock.calls.length).toBe(before + 1);
    // The trailing fetch reopened the window: an event now still gets its own trailing fetch.
    h.event(OWN);
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_WINDOW_MS);
    expect(h.getOverview.mock.calls.length).toBe(before + 2);
  });
});

describe('change-gated fire', () => {
  it('does not fire when only idleMs, lastDataAt or activityAt moved', async () => {
    const h = harness();
    const served = { state: 'working', since: ago(60_000), source: 'harness', alive: true, activity: 'working', backgroundWork: false };
    h.serve(overview({ builders: [builder(ago(10_000), { idleMs: 1, agentState: { ...served, activityAt: ago(10_000) } })] as never }));
    await h.cache.refresh();
    h.serve(overview({ builders: [builder(ago(2_000), { idleMs: 99, agentState: { ...served, activityAt: ago(2_000) } })] as never }));
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(1);
    expect(h.cache.getData()?.builders[0].lastDataAt).toBe(ago(2_000)); // still committed
  });

  it('fires when an agent state changes', async () => {
    const h = harness();
    const served = (state: string) => ({ state, since: ago(1_000), source: 'harness', alive: true, activity: state, activityAt: ago(1_000), backgroundWork: false });
    h.serve(overview({ builders: [builder(ago(1_000), { agentState: served('working') })] as never }));
    await h.cache.refresh();
    h.serve(overview({ builders: [builder(ago(1_000), { agentState: served('needs-input') })] as never }));
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(2);
  });

  it('fires when only lastDataAt moves across the 5 min threshold (an agent with no lifecycle reporter)', async () => {
    const h = harness();
    h.serve(overview({ builders: [builder(ago(IDLE_WAITING_THRESHOLD_MS - 60_000))] as never }));
    await h.cache.refresh();
    // Same row, still silent: lastDataAt is unchanged, but the clock passed the threshold.
    h.advanceClock(2 * 60_000);
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(2);
  });

  it('fires again after MAX_SILENT_COMMIT_MS even when nothing rendered changed (day-granular text)', async () => {
    const h = harness();
    h.serve(overview({ heldCount: 1 }));
    await h.cache.refresh();
    h.advanceClock(MAX_SILENT_COMMIT_MS - 1);
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(1);
    h.advanceClock(1);
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(2);
  });

  it('fires when a row\'s displayed elapsed badge changes, and not for seconds that do not show', async () => {
    const h = harness();
    // A builder blocked at a gate for 10 min 10 s: its row reads `... [10m]`.
    h.serve(overview({ builders: [builder(ago(10_000), { blocked: 'plan review', blockedGate: 'plan-approval', blockedSince: ago(10 * 60_000 + 10_000) })] as never }));
    await h.cache.refresh();
    h.advanceClock(30_000);                         // 10m 40s: still `[10m]`
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(1);
    h.advanceClock(30_000);                         // 11m 10s: `[11m]`
    await h.cache.refresh();
    expect(h.fired).toHaveBeenCalledTimes(2);
  });
});

describe('Pull Requests view still redraws on its own data (constraint 2)', () => {
  const pr = (id: string) => ({
    id, title: `PR ${id}`, url: `https://forge.example/pr/${id}`, reviewStatus: 'REVIEW_REQUIRED',
    linkedIssue: null, createdAt: '2026-01-01T00:00:00Z', author: 'a', reviewRequests: [], isDraft: false,
  });

  it('fires on a pendingPRs change and on an errors.prs change, not on a volatile-only refetch', async () => {
    const h = harness();
    const provider = new PullRequestsProvider(h.cache);
    const redraws = vi.fn();
    provider.onDidChangeTreeData(redraws);

    h.serve(overview({ pendingPRs: [pr('1')] as never, builders: [builder(ago(1_000))] as never }));
    await h.cache.refresh();
    expect(redraws).toHaveBeenCalledTimes(1);

    h.serve(overview({ pendingPRs: [pr('1')] as never, builders: [builder(ago(500), { idleMs: 7 })] as never }));
    await h.cache.refresh();
    expect(redraws).toHaveBeenCalledTimes(1);

    h.serve(overview({ pendingPRs: [pr('1'), pr('2')] as never, builders: [builder(ago(500))] as never }));
    await h.cache.refresh();
    expect(redraws).toHaveBeenCalledTimes(2);

    h.serve(overview({ pendingPRs: [pr('1'), pr('2')] as never, errors: { prs: 'forge down' }, builders: [builder(ago(500))] as never }));
    await h.cache.refresh();
    expect(redraws).toHaveBeenCalledTimes(3);
  });
});
