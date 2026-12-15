/**
 * Spec 2045 Phase 5 (R4, R8d, R13a), Spec 2093 (R10): the Machine view's reads, with fake timers and an
 * injected fetch: the agents read's nudge limit and backstop, the decisions read's cadences, by tab and
 * by whether something is stuck (Spec 2294), and none while the page is hidden, the usage read's Overview-only cadence, the generation guard, and the failure states.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MachineHarnessQuota, MachineUsageReport } from '@cluesmith/codev-types';
import {
  AGENTS_BACKSTOP_MS,
  DECISIONS_ELSEWHERE_MS,
  DECISIONS_ELSEWHERE_STUCK_MS,
  DECISIONS_POLL_MS,
  READ_TIMEOUT_MS,
  USAGE_POLL_MS,
  USAGE_REREAD_WHILE_READING_MS,
  usageNextReadMs,
  createMachineReads,
  readProblem,
  readProblemText,
} from '../../src/machine/machineReads.js';
import type { PageVisibility, MachineReads } from '../../src/machine/machineReads.js';
import { agentsReport, decisionsReport, decisionsWorkspace, item, MIN, stuckManager, stuckTerminal, workspace } from './fixtures.js';

const AGENTS = agentsReport([workspace('codev')]);
const DECISIONS = decisionsReport([decisionsWorkspace('codev', [item('main-1')])]);
const KEY = { 'codev-tower-key': 'k' };
const USAGE: MachineUsageReport = {
  generatedAt: '2026-12-02T12:00:00.000Z',
  load: {
    since: '2026-12-02T09:00:00.000Z',
    bucketMinutes: 5,
    cpus: 8,
    memoryTotal: 16 * 1024 ** 3,
    loadReason: null,
    buckets: [{ at: '2026-12-02T11:55:00.000Z', loadPeak: 1.5, memoryUsedPeak: 4 * 1024 ** 3 }],
    latest: { at: '2026-12-02T11:59:00.000Z', load: 1.2, memoryUsed: 4 * 1024 ** 3 },
  },
  usage: null,
  usageReason: 'not read by this build',
};
/** Each read's answer, by its path. */
const answerFor = (url: string) => (url.endsWith('agents') ? AGENTS : url.endsWith('usage') ? USAGE : DECISIONS);

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

interface Call {
  url: string;
  init: RequestInit;
  resolve: (response: Response) => void;
  reject: (err: unknown) => void;
}

/** A fetch whose answers the test gives, one call at a time; it counts how many are open at once. */
function controlledFetch() {
  const calls: Call[] = [];
  let open = 0;
  let mostOpen = 0;
  const fetch = vi.fn((url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    open++;
    mostOpen = Math.max(mostOpen, open);
    let settled = false;
    const settle = <T,>(fn: (value: T) => void) => (value: T) => {
      if (settled) return;
      settled = true;
      open--;
      fn(value);
    };
    calls.push({ url, init, resolve: settle(resolve), reject: settle(reject) });
    init.signal?.addEventListener('abort', settle(() => reject(new DOMException('The operation was aborted.', 'AbortError'))));
  }));
  return { fetch, calls, mostOpen: () => mostOpen, of: (path: string) => calls.filter((c) => c.url.endsWith(path)) };
}

/** A fetch that answers every read at once. */
function answeringFetch(answer: (url: string) => Response | Promise<Response> = (url) => json(answerFor(url))) {
  return vi.fn(async (url: string, _init: RequestInit) => answer(url));
}

function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set<() => void>();
  const visibility: PageVisibility = {
    visible: () => visible,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    visibility,
    set(next: boolean) {
      visible = next;
      for (const listener of listeners) listener();
    },
    listeners,
  };
}

const callsTo = (fetch: ReturnType<typeof vi.fn>, path: string) => fetch.mock.calls.filter(([url]) => String(url).endsWith(path)).length;

let reads: MachineReads | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));
});

afterEach(() => {
  reads?.stop();
  reads = null;
  vi.useRealTimers();
});

function make(fetch: (url: string, init: RequestInit) => Promise<Response>, visibility = fakeVisibility().visibility) {
  reads = createMachineReads({ fetch, authHeaders: () => KEY, visibility });
  return reads;
}

describe('the agents read', () => {
  it('reads at start, relative to the page, with the pane key', async () => {
    const fetch = answeringFetch();
    const r = make(fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    // The decisions are read at once too, for the Attention label (Spec 2294).
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['./api/machine/agents', './api/machine/decisions']);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('./api/machine/agents');
    expect(init.headers).toEqual(KEY);
    expect(r.getState().agents).toEqual({ data: AGENTS, readAt: Date.now(), failure: null });
  });

  it('makes at most two reads for fifty nudges within one second', async () => {
    const fetch = answeringFetch();
    const r = make(fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(callsTo(fetch, 'agents')).toBe(1);
    for (let i = 0; i < 50; i++) {
      r.nudge();
      await vi.advanceTimersByTimeAsync(19);
    }
    expect(callsTo(fetch, 'agents') - 1).toBeLessThanOrEqual(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(callsTo(fetch, 'agents') - 1).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(callsTo(fetch, 'agents') - 1).toBe(2);
  });

  it('reads once more after a read in flight, never two at once', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(control.of('agents')).toHaveLength(1);
    r.nudge();
    r.nudge();
    r.nudge();
    await vi.advanceTimersByTimeAsync(3000);
    expect(control.of('agents')).toHaveLength(1);
    control.of('agents')[0].resolve(json(AGENTS));
    await vi.advanceTimersByTimeAsync(0);
    expect(control.of('agents')).toHaveLength(2);
    // Beside the decisions read, which is never answered here.
    expect(control.of('decisions')).toHaveLength(1);
    expect(control.mostOpen()).toBe(2);
  });

  it('reads every 15 s with no nudge (the backstop)', async () => {
    const fetch = answeringFetch();
    const r = make(fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(AGENTS_BACKSTOP_MS - 1);
    expect(callsTo(fetch, 'agents')).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(callsTo(fetch, 'agents')).toBe(2);
    await vi.advanceTimersByTimeAsync(AGENTS_BACKSTOP_MS);
    expect(callsTo(fetch, 'agents')).toBe(3);
  });

  it('aborts the reads on their way when stopped', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    r.setMachineShown(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(control.calls).toHaveLength(2);
    r.stop();
    expect(control.calls.map((c) => c.init.signal?.aborted)).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.getState()).toMatchObject({ agents: { data: null, failure: null }, decisions: { data: null, failure: null }, unreachable: null });
  });

  it('drops an answer that arrives after stop, and reads afresh on a new start', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    control.of('agents')[0].resolve(json(AGENTS));
    await vi.advanceTimersByTimeAsync(AGENTS_BACKSTOP_MS * 2);
    expect(r.getState().agents.data).toBeNull();
    expect(control.of('agents')).toHaveLength(1);

    r.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(control.of('agents')).toHaveLength(2);
  });
});

describe('readAgentsAgain (Issue #2061)', () => {
  it('answers with the first read begun after the call, not the one already on its way', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    const answered = vi.fn();
    void r.readAgentsAgain().then(answered);
    const before = agentsReport([workspace('codev'), workspace('shop')]);
    control.of('agents')[0].resolve(json(before));
    await vi.advanceTimersByTimeAsync(0);
    // The read on its way when asked may predate what the caller did: it does not answer.
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(control.of('agents')).toHaveLength(2);
    const after = agentsReport([workspace('codev'), workspace('shop', { running: false })]);
    control.of('agents')[1].resolve(json(after));
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toHaveBeenCalledWith({ data: after, readAt: Date.now(), failure: null });
  });

  it('answers with a failed read too, keeping the last good data beside the failure', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    control.of('agents')[0].resolve(json(AGENTS));
    await vi.advanceTimersByTimeAsync(0);
    const answer = r.readAgentsAgain();
    await vi.advanceTimersByTimeAsync(1000);
    control.of('agents')[1].resolve(json({}, 500));
    await expect(answer).resolves.toMatchObject({ data: AGENTS, failure: { kind: 'refused', reason: 'Tower answered 500' } });
  });

  it('rejects when the reads stop first, and when they are not running', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    await expect(r.readAgentsAgain()).rejects.toThrow("The Machine view is not reading the machine's agents");
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    const answer = r.readAgentsAgain();
    r.stop();
    await expect(answer).rejects.toThrow("The Machine view stopped reading the machine's agents");
  });
});

describe('the decisions read', () => {
  it('reads every 2 s while a tab showing the decisions is shown and the page visible, and at once when either becomes true', async () => {
    const page = fakeVisibility(true);
    const fetch = answeringFetch();
    const r = make(fetch, page.visibility);
    r.setMachineShown(true);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'decisions')).toBe(1);
    expect(fetch.mock.calls.find(([url]) => url.endsWith('decisions'))![0]).toBe('./api/machine/decisions');
    await vi.advanceTimersByTimeAsync(DECISIONS_POLL_MS * 3);
    expect(callsTo(fetch, 'decisions')).toBe(4);

    page.set(false);
    await vi.advanceTimersByTimeAsync(DECISIONS_POLL_MS * 5);
    expect(callsTo(fetch, 'decisions')).toBe(4);

    page.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'decisions')).toBe(5);

    // Another tab: nothing is read at once, and the read that was waiting waits by that tab's cadence.
    r.setMachineShown(false);
    await vi.advanceTimersByTimeAsync(DECISIONS_ELSEWHERE_MS - 1);
    expect(callsTo(fetch, 'decisions')).toBe(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(callsTo(fetch, 'decisions')).toBe(6);

    r.setMachineShown(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'decisions')).toBe(7);
  });

  describe('on the page\'s other tabs (Spec 2294)', () => {
    const inWorkspace = decisionsReport([decisionsWorkspace('codev', [], { stuck: [stuckTerminal('main', MIN)] })]);
    const inMachineManager = decisionsReport([decisionsWorkspace('codev', [])], { machineManagerStuck: stuckManager(MIN) });

    /** The decisions requests of one minute, after the first read has answered. */
    async function perMinute(answer: () => unknown, shown: boolean, visible = true) {
      const page = fakeVisibility(visible);
      const fetch = answeringFetch((url) => json(url.endsWith('decisions') ? answer() : answerFor(url)));
      const r = make(fetch, page.visibility);
      r.setMachineShown(shown);
      r.start();
      await vi.advanceTimersByTimeAsync(0);
      const before = callsTo(fetch, 'decisions');
      await vi.advanceTimersByTimeAsync(60_000);
      return callsTo(fetch, 'decisions') - before;
    }

    it.each([
      ['4 elsewhere with nothing stuck', () => DECISIONS, false, true, 60_000 / DECISIONS_ELSEWHERE_MS],
      ['12 elsewhere while a workspace\'s terminal is stuck', () => inWorkspace, false, true, 60_000 / DECISIONS_ELSEWHERE_STUCK_MS],
      ['12 elsewhere while the Machine Manager\'s is', () => inMachineManager, false, true, 60_000 / DECISIONS_ELSEWHERE_STUCK_MS],
      ['30 on Overview and Attention, stuck or not', () => inWorkspace, true, true, 60_000 / DECISIONS_POLL_MS],
      ['none while the page is hidden', () => inWorkspace, false, false, 0],
    ])('reads a minute: %s', async (_what, answer, shown, visible, expected) => {
      expect(await perMinute(answer, shown, visible)).toBe(expected);
    });

    it('a number that takes Tower two reads to clear is gone within 20 s of its cause', async () => {
      // The cause clears right after a read; the next one still lists it, and the one after does not.
      let stillListed = Infinity;
      const fetch = answeringFetch((url) => json(url.endsWith('decisions') ? (stillListed-- > 0 ? inWorkspace : DECISIONS) : answerFor(url)));
      const r = make(fetch);
      r.start();
      await vi.advanceTimersByTimeAsync(0);
      const listed = () => r.getState().decisions.data!.workspaces.some((ws) => (ws.stuck?.length ?? 0) > 0);
      expect(listed()).toBe(true);
      stillListed = 1;
      await vi.advanceTimersByTimeAsync(DECISIONS_ELSEWHERE_STUCK_MS);
      expect(listed()).toBe(true);
      await vi.advanceTimersByTimeAsync(DECISIONS_ELSEWHERE_STUCK_MS);
      expect(listed()).toBe(false);
    });

    it('a failed read keeps the cadence of the last good answer', async () => {
      let fail = false;
      const fetch = answeringFetch((url) => (url.endsWith('decisions') ? (fail ? json({}, 503) : json(inWorkspace)) : json(answerFor(url))));
      const r = make(fetch);
      r.start();
      await vi.advanceTimersByTimeAsync(0);
      fail = true;
      await vi.advanceTimersByTimeAsync(DECISIONS_ELSEWHERE_STUCK_MS * 3);
      expect(callsTo(fetch, 'decisions')).toBe(4);
      expect(r.getState().decisions).toMatchObject({ data: inWorkspace, failure: { reason: expect.stringContaining('503') } });
    });
  });

  it('reads at once after a ruling, aborting the read that started before it', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    r.setMachineShown(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(control.of('decisions')).toHaveLength(1);

    // The read before the ruling hangs: the read after it starts at once all the same, not when the
    // old one would time out, and the two are never open together.
    r.decisionsChanged();
    expect(control.of('decisions')[0].init.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(control.of('decisions')).toHaveLength(2);
    expect(r.getState().decisions).toMatchObject({ data: null, failure: null });
    expect(r.getState().unreachable).toBeNull();

    // An answer the old read still delivers is dropped.
    const before = decisionsReport([decisionsWorkspace('codev', [item('main-1')])]);
    control.of('decisions')[0].resolve(json(before));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.getState().decisions.data).toBeNull();

    const after = decisionsReport([decisionsWorkspace('codev', [item('main-1', { currentRuling: 'approve' })])]);
    control.of('decisions')[1].resolve(json(after));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.getState().decisions.data).toEqual(after);
    expect(control.of('decisions')).toHaveLength(2);
    // One agents read and one decisions read at most, at any moment.
    expect(control.mostOpen()).toBeLessThanOrEqual(2);
  });

  it('after a ruling, polls on from the new read and not from the aborted one', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    r.setMachineShown(true);
    await vi.advanceTimersByTimeAsync(0);
    r.decisionsChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(control.of('decisions')).toHaveLength(2);

    control.of('decisions')[1].resolve(json(DECISIONS));
    await vi.advanceTimersByTimeAsync(DECISIONS_POLL_MS - 1);
    expect(control.of('decisions')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(control.of('decisions')).toHaveLength(3);
  });

  it('reads at once after a ruling between polls', async () => {
    const fetch = answeringFetch();
    const r = make(fetch);
    r.setMachineShown(true);
    r.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(callsTo(fetch, 'decisions')).toBe(1);
    r.decisionsChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'decisions')).toBe(2);
  });

  it('stops polling when the reads stop', async () => {
    const page = fakeVisibility(true);
    const fetch = answeringFetch();
    const r = make(fetch, page.visibility);
    r.setMachineShown(true);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    expect(page.listeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(DECISIONS_POLL_MS * 5);
    expect(callsTo(fetch, 'decisions')).toBe(1);
  });
});

describe('the usage read (Spec 2093 R10)', () => {
  it('reads at once when the Overview is shown, then every 60 s while it is shown and the page visible, and never otherwise', async () => {
    const page = fakeVisibility(true);
    const fetch = answeringFetch();
    const r = make(fetch, page.visibility);
    r.start();
    // Shown nothing yet, then the Decisions tab: no usage read.
    r.setMachineShown(true);
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS * 3);
    expect(callsTo(fetch, 'usage')).toBe(0);

    r.setOverviewShown(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'usage')).toBe(1);
    expect(fetch.mock.calls.find(([url]) => url.endsWith('usage'))!).toEqual(['./api/machine/usage', expect.objectContaining({ headers: KEY })]);
    expect(r.getState().usage).toEqual({ data: USAGE, readAt: Date.now(), failure: null });
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS - 1);
    expect(callsTo(fetch, 'usage')).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(callsTo(fetch, 'usage')).toBe(2);
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS * 2);
    expect(callsTo(fetch, 'usage')).toBe(4);

    // The browser tab hidden: none; visible again: at once.
    page.set(false);
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS * 5);
    expect(callsTo(fetch, 'usage')).toBe(4);
    page.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'usage')).toBe(5);

    // Another tab: none, while the decisions read goes on.
    r.setOverviewShown(false);
    const decisionsBefore = callsTo(fetch, 'decisions');
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS * 5);
    expect(callsTo(fetch, 'usage')).toBe(5);
    expect(callsTo(fetch, 'decisions')).toBeGreaterThan(decisionsBefore);
    // Back to the Overview: at once.
    r.setOverviewShown(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, 'usage')).toBe(6);
  });

  it('is one read at a time, and stops when the reads stop', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    r.setOverviewShown(true);
    // Shown again while the first read is on its way: no second read beside it.
    r.setOverviewShown(false);
    r.setOverviewShown(true);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
    expect(control.of('usage')).toHaveLength(1);
    control.of('usage')[0].resolve(json(USAGE));
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS);
    expect(control.of('usage')).toHaveLength(2);
    r.stop();
    expect(control.of('usage')[1].init.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS * 5);
    expect(control.of('usage')).toHaveLength(2);
  });

  it("a 404 is absent: not available on this Tower's version, and Tower is there", async () => {
    const r = make(answeringFetch((url) => (url.endsWith('usage') ? json({ error: 'Not found' }, 404) : json(answerFor(url)))));
    r.start();
    r.setOverviewShown(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.getState().usage.failure).toMatchObject({ kind: 'absent', reason: "not available on this Tower's version" });
    expect(r.getState().unreachable).toBeNull();
    // The agents and decisions reads are not touched by it.
    expect(r.getState().agents.data).toEqual(AGENTS);
  });

  it('keeps the last answer with its time when a later read fails, and refuses an answer not in the contract', async () => {
    let answer: Response = json(USAGE);
    const r = make(answeringFetch((url) => (url.endsWith('usage') ? answer : json(answerFor(url)))));
    r.start();
    r.setOverviewShown(true);
    await vi.advanceTimersByTimeAsync(0);
    const readAt = r.getState().usage.readAt!;
    answer = json(null, 503);
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS);
    expect(r.getState().usage).toMatchObject({ data: USAGE, readAt, failure: { kind: 'refused', reason: 'Tower answered 503' } });
    answer = json({ ...USAGE, load: { ...USAGE.load, buckets: [{ at: 'yesterday', loadPeak: 1, memoryUsedPeak: null }] } });
    await vi.advanceTimersByTimeAsync(USAGE_POLL_MS);
    expect(r.getState().usage).toMatchObject({ data: USAGE, readAt, failure: { kind: 'malformed' } });
  });

  // #2098: the quota readers answer at once with their last result and start an attempt beside it,
  // so the first answer after Tower starts says "reading…"; the attempt ends in about a second.
  describe('while a quota is still being read (#2098)', () => {
    const withQuota = (...states: MachineHarnessQuota['state'][]): MachineUsageReport => ({
      ...USAGE,
      usage: {
        windowStart: '2026-12-01T12:00:00.000Z',
        windowEnd: '2026-12-02T12:00:00.000Z',
        rows: [],
        tokens: { state: 'read', asOf: '2026-12-02T12:00:00.000Z', sources: [] },
        time: { state: 'read', since: null, reason: null },
        quota: states.map((state, i) => ({ harness: i === 0 ? 'claude' : 'gemini', state, reason: null, nextTryAt: null, accounts: [] })),
      },
      usageReason: null,
    });

    it('reads again after 5 s, not 60 s, until no quota says reading', async () => {
      const answers = [withQuota('read', 'reading'), withQuota('reading', 'read'), withQuota('read', 'off')];
      const fetch = answeringFetch((url) => (url.endsWith('usage') ? json(answers.shift() ?? withQuota('read', 'off')) : json(answerFor(url))));
      const r = make(fetch);
      r.start();
      r.setOverviewShown(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(callsTo(fetch, 'usage')).toBe(1);
      expect(r.getState().usage.data?.usage?.quota.map((q) => q.state)).toEqual(['read', 'reading']);
      await vi.advanceTimersByTimeAsync(USAGE_REREAD_WHILE_READING_MS - 1);
      expect(callsTo(fetch, 'usage')).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(callsTo(fetch, 'usage')).toBe(2);
      await vi.advanceTimersByTimeAsync(USAGE_REREAD_WHILE_READING_MS);
      expect(callsTo(fetch, 'usage')).toBe(3);
      expect(r.getState().usage.data?.usage?.quota.map((q) => q.state)).toEqual(['read', 'off']);
      // Nothing reading: back to once a minute.
      await vi.advanceTimersByTimeAsync(USAGE_POLL_MS - 1);
      expect(callsTo(fetch, 'usage')).toBe(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(callsTo(fetch, 'usage')).toBe(4);
    });

    it('a hidden page still reads nothing, and a usage with no quota (not read) keeps the minute', async () => {
      const page = fakeVisibility(true);
      const fetch = answeringFetch((url) => (url.endsWith('usage') ? json(withQuota('reading')) : json(answerFor(url))));
      const r = make(fetch, page.visibility);
      r.start();
      r.setOverviewShown(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(callsTo(fetch, 'usage')).toBe(1);
      page.set(false);
      await vi.advanceTimersByTimeAsync(USAGE_POLL_MS * 2);
      expect(callsTo(fetch, 'usage')).toBe(1);
      expect(usageNextReadMs(USAGE)).toBe(USAGE_POLL_MS);
      expect(usageNextReadMs(withQuota('read', 'refused'))).toBe(USAGE_POLL_MS);
      expect(usageNextReadMs(withQuota('read', 'reading'))).toBe(USAGE_REREAD_WHILE_READING_MS);
    });
  });
});

describe('failures (R13a)', () => {
  it('says why when the first read fails, and retries on its next turn', async () => {
    let fail = true;
    const fetch = answeringFetch((url) => (fail ? json({ error: 'boom' }, 500) : json(url.endsWith('agents') ? AGENTS : DECISIONS)));
    const r = make(fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    const { agents } = r.getState();
    expect(agents.data).toBeNull();
    expect(agents.failure).toMatchObject({ kind: 'refused', reason: 'Tower answered 500' });
    expect(readProblem(agents)).toEqual({ kind: 'first-failed', reason: 'Tower answered 500' });

    fail = false;
    await vi.advanceTimersByTimeAsync(AGENTS_BACKSTOP_MS);
    expect(r.getState().agents.data).toEqual(AGENTS);
    expect(readProblem(r.getState().agents)).toBeNull();
  });

  it('keeps the last good data, with its time and why the latest read failed; the next good read clears it', async () => {
    let fail = false;
    const fetch = answeringFetch((url) => (fail ? json(null, 502) : json(url.endsWith('agents') ? AGENTS : DECISIONS)));
    const r = make(fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    const readAt = r.getState().agents.readAt!;

    fail = true;
    r.nudge();
    await vi.advanceTimersByTimeAsync(1000);
    const agents = r.getState().agents;
    expect(agents.data).toEqual(AGENTS);
    expect(agents.readAt).toBe(readAt);
    expect(readProblem(agents)).toEqual({ kind: 'stale', readAt, reason: 'Tower answered 502' });

    fail = false;
    r.nudge();
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.getState().agents.failure).toBeNull();
  });

  it('reports an unreachable Tower once, for both reads, until any read is answered', async () => {
    let reachable = false;
    const fetch = answeringFetch((url) => {
      if (!reachable) throw new TypeError('Failed to fetch');
      return json(url.endsWith('agents') ? AGENTS : DECISIONS);
    });
    const r = make(fetch);
    r.start();
    r.setMachineShown(true);
    await vi.advanceTimersByTimeAsync(0);
    const state = r.getState();
    expect(state.unreachable).toMatchObject({ kind: 'unreachable', reason: 'Tower could not be reached: Failed to fetch' });
    expect(state.agents.failure?.kind).toBe('unreachable');
    expect(state.decisions.failure?.kind).toBe('unreachable');

    reachable = true;
    await vi.advanceTimersByTimeAsync(DECISIONS_POLL_MS);
    expect(r.getState().unreachable).toBeNull();
  });

  it('counts an error answer as Tower being there', async () => {
    const fetch = answeringFetch(() => json(null, 500));
    const r = make(fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.getState().unreachable).toBeNull();
  });

  it('fails a read with no answer within the timeout, and keeps reading', async () => {
    const control = controlledFetch();
    const r = make(control.fetch);
    r.start();
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    expect(r.getState().agents.failure).toMatchObject({ kind: 'unreachable', reason: 'Tower did not answer within 10 s' });
    await vi.advanceTimersByTimeAsync(AGENTS_BACKSTOP_MS);
    expect(control.of('agents')).toHaveLength(2);
  });

  it('refuses an answer that is not JSON or not the contract', async () => {
    const notJson = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } } as unknown as Response;
    const r = make(answeringFetch(() => notJson));
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.getState().agents.failure).toMatchObject({ kind: 'malformed', reason: "Tower's answer was not JSON: Unexpected token <" });

    r.stop();
    const r2 = make(answeringFetch(() => json({ workspaces: 'none' })));
    r2.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(r2.getState().agents.failure).toMatchObject({ kind: 'malformed', reason: "Tower's answer was not in the expected form" });
  });

  it('refuses an answer with a bad entry inside it, keeping the last good data', async () => {
    let bad = false;
    const broken = agentsReport([workspace('codev', { architects: [null as never] })]);
    const r = make(answeringFetch((url) => json(url.endsWith('agents') ? (bad ? broken : AGENTS) : DECISIONS)));
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    bad = true;
    r.nudge();
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.getState().agents).toMatchObject({ data: AGENTS, failure: { kind: 'malformed' } });
  });
});

describe('the problem line', () => {
  it('says what could not be read, or the last reading and why the latest failed', () => {
    const at = (ms: number) => `T${ms}`;
    expect(readProblemText("the machine's agents", { kind: 'first-failed', reason: 'Tower answered 500' }, at))
      .toBe("Could not read the machine's agents: Tower answered 500");
    expect(readProblemText('the open decisions', { kind: 'stale', readAt: 7, reason: 'Tower answered 502' }, at))
      .toBe('As read at T7; the latest read failed: Tower answered 502');
  });
});

describe('construction', () => {
  it('refuses a base URL that does not end in "/"', () => {
    expect(() => createMachineReads({ fetch: answeringFetch(), authHeaders: () => ({}), baseUrl: '.' })).toThrow(/must end in "\/"/);
  });
});
