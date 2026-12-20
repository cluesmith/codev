/**
 * Spec 2136, plan phase 7: the page's conversation streams (R3.2, R3.5–R3.8, SC1.22's page half) over a
 * fake Tower: one stream per pane, the 30 s linger, reconnecting by cursor with backoff, entries held
 * once, reset, a new session, the view handed back, "Show earlier", and a silent stream.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEntry, ConversationStreamEvent } from '@cluesmith/codev-types';
import type { EarlierPage } from '../../src/conversation/api.js';
import {
  BACKOFF_MAX_MS,
  ConversationStreams,
  LINGER_MS,
  SILENCE_MS,
  STALE_CARD_MS,
  STEADY_MS,
  UNREADABLE_AFTER,
  readFrame,
  type ConversationFeed,
  type StreamDeps,
} from '../../src/conversation/streams.js';
import { assistant, prompt, resetFixtures, text } from './fixtures.js';

const encoder = new TextEncoder();

/** One request the page made for a stream, and the stream Tower answers it with. */
interface Request {
  url: string;
  headers: Record<string, string>;
  aborted: boolean;
  push(...events: ConversationStreamEvent[]): void;
  /** Bytes as the road hands them to the page, whatever they hold. */
  pushRaw(text: string): void;
  end(): void;
}

let requests: Request[];
let failNext: Array<'reject' | 503>;
let hidden: boolean;
let visibilityListeners: Array<() => void>;
let earlier: ReturnType<typeof vi.fn<(terminalId: string, before: string, signal: AbortSignal) => Promise<EarlierPage>>>;
let deps: StreamDeps;
let streams: ConversationStreams;

function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const failure = failNext.shift();
  if (failure === 'reject') return Promise.reject(new TypeError('network'));
  if (failure === 503) return Promise.resolve({ ok: false, status: 503, body: null } as unknown as Response);
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: c => { controller = c; } });
  const request: Request = {
    url,
    headers: init.headers as Record<string, string>,
    aborted: false,
    push: (...events) => {
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    pushRaw: text => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
  init.signal?.addEventListener('abort', () => {
    request.aborted = true;
    try {
      controller.error(new DOMException('aborted', 'AbortError'));
    } catch {
      // already closed
    }
  });
  requests.push(request);
  return Promise.resolve({ ok: true, status: 200, body } as unknown as Response);
}

/** Let the streams read what was pushed. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

const hello = (): ConversationStreamEvent => ({ type: 'hello', protocol: 1, supported: true, agent: { kind: 'builder', id: 'b1' }, verified: true, version: '2.1.340' });
const session = (sessionId = 's1', recordFound = true): ConversationStreamEvent => ({ type: 'session', sessionId, recordFound });
const windowOf = (entries: ConversationEntry[], cursor: string, earliest = '0', hasEarlier = false, sessionId = 's1'): ConversationStreamEvent => ({
  type: 'entries', sessionId, entries, initial: true, cursor, earliest, hasEarlier,
});
const more = (entries: ConversationEntry[], cursor: string, sessionId = 's1'): ConversationStreamEvent => ({
  type: 'entries', sessionId, entries, initial: false, cursor, hasEarlier: false,
});

/** Show `terminalId` in `pane`, and answer its stream with `hello`, `session` and a window. */
async function opened(terminalId: string, pane: 'left' | 'right' | 'phone', entries: ConversationEntry[], cursor = 'c1'): Promise<{ feed: ConversationFeed; request: Request }> {
  const feed = streams.acquire(terminalId);
  streams.show(pane, feed);
  await settle();
  const request = requests[requests.length - 1];
  request.push(hello(), session(), windowOf(entries, cursor));
  await settle();
  return { feed, request };
}

/** Let `ms` pass while Tower pings every 15 s, as it does. */
async function pinged(request: Request, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 15_000) {
    await vi.advanceTimersByTimeAsync(Math.min(15_000, left));
    if (!request.aborted) request.push({ type: 'ping' });
  }
  await settle();
}

function uuids(feed: ConversationFeed): string[] {
  return feed.snapshot().entries.map(entry => entry.uuid);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-12-09T12:00:00Z'));
  resetFixtures();
  requests = [];
  failNext = [];
  hidden = false;
  visibilityListeners = [];
  earlier = vi.fn<(terminalId: string, before: string, signal: AbortSignal) => Promise<EarlierPage>>();
  (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'key-1';
  deps = {
    fetch: fakeFetch,
    fetchEarlier: earlier,
    hidden: () => hidden,
    onVisibilityChange: listener => {
      visibilityListeners.push(listener);
      return () => {
        visibilityListeners = visibilityListeners.filter(other => other !== listener);
      };
    },
    now: () => Date.now(),
  };
  streams = new ConversationStreams(deps);
});

afterEach(() => {
  streams.dispose();
  delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
  vi.useRealTimers();
});

function setHidden(value: boolean): void {
  hidden = value;
  for (const listener of [...visibilityListeners]) listener();
}

describe('opening a stream', () => {
  it('reads the stream relative to the page, with the key in a header and no cursor the first time', async () => {
    const entries = [prompt('one'), prompt('two')];
    const { feed, request } = await opened('t-1', 'right', entries);
    expect(request.url).toBe('./api/conversation/t-1/stream');
    expect(request.headers).toMatchObject({ 'codev-tower-key': 'key-1', Accept: 'text/event-stream' });
    expect(uuids(feed)).toEqual(entries.map(entry => entry.uuid));
    expect(feed.snapshot()).toMatchObject({ status: 'live', sessionId: 's1', recordFound: true, verified: true, version: '2.1.340', newSession: null });
  });

  it('a terminal id is encoded in the path', async () => {
    streams.show('right', streams.acquire('a/b c'));
    await settle();
    expect(requests[0].url).toBe('./api/conversation/a%2Fb%20c/stream');
  });
});

describe('reconnecting (R3.7, SC1.22)', () => {
  it('reconnects after 1 s, then 2, 4, 8 and 15 s, with after= the last cursor; a steady stream resets the delay', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')], 'c-7');
    request.end();
    await settle();
    expect(feed.snapshot().status).toBe('reconnecting');
    expect(feed.snapshot().retryAt).toBe(Date.now() + 1000);

    const delays: number[] = [];
    failNext = ['reject', 503, 'reject', 'reject', 'reject'];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const before = requests.length + failNext.length;
      const retryAt = feed.snapshot().retryAt!;
      delays.push(retryAt - Date.now());
      await vi.advanceTimersByTimeAsync(retryAt - Date.now() - 1);
      expect(requests.length + failNext.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000, BACKOFF_MAX_MS]);
    // The sixth attempt reached Tower, resuming after the last cursor held.
    const resumed = requests[requests.length - 1];
    expect(resumed.url).toBe('./api/conversation/t-1/stream?after=c-7');

    // Open 15 s after its hello, it was steady: its drop starts the delay afresh.
    resumed.push(hello(), session(), more([], 'c-7'));
    await pinged(resumed, STEADY_MS);
    resumed.end();
    await settle();
    expect(feed.snapshot().retryAt! - Date.now()).toBe(1000);
  });

  it('a stream that drops soon after its hello keeps doubling the delay', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')], 'c-1');
    request.end();
    await settle();
    const delays: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const retryAt = feed.snapshot().retryAt!;
      delays.push(retryAt - Date.now());
      await vi.advanceTimersByTimeAsync(retryAt - Date.now());
      const next = requests[requests.length - 1];
      next.push(hello(), session(), more([], 'c-1'));
      // Open just short of steady.
      await pinged(next, STEADY_MS - 1);
      next.end();
      await settle();
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000]);
    expect(feed.snapshot().retryAt! - Date.now()).toBe(BACKOFF_MAX_MS);
  });

  it('holds each entry once: entries Tower sends again after a reconnect are not drawn twice', async () => {
    const first = prompt('one');
    const second = prompt('two');
    const { feed, request } = await opened('t-1', 'right', [first], 'c1');
    request.end();
    await vi.advanceTimersByTimeAsync(1000);
    const again = requests[1];
    expect(again.url).toContain('after=c1');
    again.push(hello(), session(), more([first, second], 'c2'));
    await settle();
    expect(uuids(feed)).toEqual([first.uuid, second.uuid]);
    // The next reconnect (2 s: that stream dropped soon after its hello) resumes after the newest cursor.
    again.end();
    await vi.advanceTimersByTimeAsync(2000);
    expect(requests[2].url).toContain('after=c2');
  });

  it('a stream that says nothing for 45 s is taken as dropped', async () => {
    const { feed } = await opened('t-1', 'right', [prompt('one')]);
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1);
    expect(feed.snapshot().status).toBe('live');
    await vi.advanceTimersByTimeAsync(1);
    expect(requests[0].aborted).toBe(true);
    expect(feed.snapshot().status).toBe('reconnecting');
  });

  it('a ping keeps a quiet stream open', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(15_000);
      request.push({ type: 'ping' });
      await settle();
    }
    expect(feed.snapshot().status).toBe('live');
    expect(requests).toHaveLength(1);
  });
});

describe('a reset and a new session (R3.2, R3.5)', () => {
  it('the window after a reset replaces every entry held', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('old one'), prompt('old two')]);
    const fresh = [prompt('new one')];
    request.push({ type: 'reset', sessionId: 's1', reason: 'replaced' }, windowOf(fresh, 'c9'));
    await settle();
    expect(uuids(feed)).toEqual([fresh[0].uuid]);
    request.end();
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests[1].url).toContain('after=c9');
  });

  it('a new session drops the previous session\'s entries and is drawn under a divider', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('first session')]);
    const next = [prompt('second session')];
    request.push({ type: 'session', sessionId: 's2', recordFound: true, verified: false, version: '2.1.341' }, windowOf(next, 'd1', '0', false, 's2'));
    await settle();
    expect(uuids(feed)).toEqual([next[0].uuid]);
    expect(feed.snapshot()).toMatchObject({ sessionId: 's2', newSession: 's2', verified: false, version: '2.1.341' });
  });

  it('a session that ends and another that starts: the divider still names the new one', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('first session')]);
    request.push({ type: 'session', sessionId: null, recordFound: false });
    await settle();
    expect(feed.snapshot()).toMatchObject({ entries: [], newSession: null, recordFound: false });
    request.push(session('s3'), windowOf([prompt('third')], 'e1', '0', false, 's3'));
    await settle();
    expect(feed.snapshot().newSession).toBe('s3');
  });

  it('Issue #2252: a session Tower cannot determine is marked, and the mark goes when a session with its record arrives', async () => {
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    const request = requests[requests.length - 1];
    request.push(hello(), { type: 'session', sessionId: 's1', recordFound: false, undetermined: true });
    await settle();
    expect(feed.snapshot()).toMatchObject({ sessionId: 's1', recordFound: false, sessionUndetermined: true, entries: [] });
    request.push(session('s2'), windowOf([prompt('found')], 'f1', '0', false, 's2'));
    await settle();
    expect(feed.snapshot()).toMatchObject({ sessionId: 's2', recordFound: true, sessionUndetermined: false });
  });

  it('a session without a record that Tower can determine is not marked', async () => {
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    requests[requests.length - 1].push(hello(), { type: 'session', sessionId: 's1', recordFound: false });
    await settle();
    expect(feed.snapshot()).toMatchObject({ recordFound: false, sessionUndetermined: false });
  });

  it('the same session announced again on a reconnect keeps everything', async () => {
    const entries = [prompt('one')];
    const { feed, request } = await opened('t-1', 'right', entries);
    request.end();
    await vi.advanceTimersByTimeAsync(1000);
    requests[1].push(hello(), session(), more([], 'c1'));
    await settle();
    expect(uuids(feed)).toEqual([entries[0].uuid]);
    expect(feed.snapshot().newSession).toBeNull();
  });
});

describe('one stream per pane (R3.8, Amendment B)', () => {
  it('another feed taking the pane closes the previous stream at once', async () => {
    const { request: first } = await opened('t-1', 'right', [prompt('one')]);
    const second = streams.acquire('t-2');
    streams.show('right', second);
    await settle();
    expect(first.aborted).toBe(true);
    expect(requests[1].url).toContain('t-2');
    expect(streams.openStreams).toBe(1);
  });

  it('ten tabs shown in turn in the right pane and one in the left hold at most two streams', async () => {
    await opened('architect', 'left', [prompt('arch')]);
    let most = 0;
    for (let tab = 0; tab < 10; tab += 1) {
      const feed = streams.acquire(`builder-${tab}`);
      streams.show('right', feed);
      await settle();
      most = Math.max(most, streams.openStreams, requests.filter(request => !request.aborted).length);
      // The person moves on: the tab leaves view (to another tab, which takes the pane next).
      streams.hide('right', feed);
    }
    expect(most).toBe(2);
    expect(requests.filter(request => !request.aborted)).toHaveLength(2);
  });

  it('a feed moving to another pane takes its stream along: never two for one feed', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    streams.hide('right', feed);
    streams.show('phone', feed);
    await settle();
    expect(request.aborted).toBe(false);
    expect(requests).toHaveLength(1);
    // The right pane no longer holds it: a feed shown there does not close it.
    streams.show('right', streams.acquire('t-2'));
    await settle();
    expect(request.aborted).toBe(false);
  });
});

describe('the 30 s linger (R3.8)', () => {
  it('a feed out of view keeps its stream 30 s, then closes it; shown again before, it keeps it', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    streams.hide('right', feed);
    await vi.advanceTimersByTimeAsync(LINGER_MS - 1);
    expect(request.aborted).toBe(false);
    streams.show('right', feed);
    await pinged(request, LINGER_MS * 2);
    expect(request.aborted).toBe(false);

    streams.hide('right', feed);
    await vi.advanceTimersByTimeAsync(LINGER_MS);
    expect(request.aborted).toBe(true);
    expect(feed.snapshot().status).toBe('idle');
    expect(streams.openStreams).toBe(0);

    // Shown again: resumes after the cursor it held.
    streams.show('right', feed);
    await settle();
    expect(requests[1].url).toContain('after=c1');
  });

  it('a hidden page closes every stream after 30 s; visible again, the feeds in view resume', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    setHidden(true);
    await vi.advanceTimersByTimeAsync(LINGER_MS);
    expect(request.aborted).toBe(true);
    expect(streams.openStreams).toBe(0);
    setHidden(false);
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toContain('after=c1');
    expect(feed.snapshot().status).toBe('connecting');
  });

  it('a page hidden for less than 30 s keeps its stream', async () => {
    const { request } = await opened('t-1', 'right', [prompt('one')]);
    setHidden(true);
    await vi.advanceTimersByTimeAsync(LINGER_MS - 1);
    setHidden(false);
    await pinged(request, LINGER_MS * 2);
    expect(request.aborted).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it('a feed nobody holds any more closes its stream at once and is forgotten, in either order of letting go', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    streams.hide('right', feed);
    streams.release(feed);
    await settle();
    expect(request.aborted).toBe(true);
    expect(streams.openStreams).toBe(0);
    expect(streams.acquire('t-1')).not.toBe(feed);

    const second = await opened('t-2', 'left', [prompt('two')]);
    streams.release(second.feed);
    expect(second.request.aborted).toBe(false);
    streams.hide('left', second.feed);
    await settle();
    expect(second.request.aborted).toBe(true);
    expect(streams.openStreams).toBe(0);
  });

  it('a feed still held by another view keeps lingering when one lets go', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    expect(streams.acquire('t-1')).toBe(feed);
    streams.hide('right', feed);
    streams.release(feed);
    await vi.advanceTimersByTimeAsync(LINGER_MS - 1);
    expect(request.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(request.aborted).toBe(true);
  });
});

describe('handed back to the terminal (R11.2, R13.1)', () => {
  it('hello { supported: false } stops the stream, with no reconnect, until the feed is shown again', async () => {
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    requests[0].push({ type: 'hello', protocol: 1, supported: false, reason: 'setting-off', verified: false });
    await settle();
    expect(feed.snapshot()).toMatchObject({ status: 'unsupported', unsupported: 'setting-off' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(1);
    expect(streams.openStreams).toBe(0);

    // Offered again (the setting came back): shown again, it streams.
    streams.hide('right', feed);
    streams.show('right', feed);
    await settle();
    expect(requests).toHaveLength(2);
    expect(feed.snapshot().status).toBe('connecting');
  });

  it('a misfit stops the stream; trying again reads the window afresh', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')]);
    request.push({ type: 'misfit', reason: 'block-without-type', version: '2.1.341' });
    await settle();
    expect(feed.snapshot()).toMatchObject({ status: 'misfit', misfit: { reason: 'block-without-type', version: '2.1.341' } });
    expect(request.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(1);
    streams.hide('right', feed);
    streams.show('right', feed);
    await settle();
    expect(requests[1].url).toBe('./api/conversation/t-1/stream');
  });
});

describe("a conversation of another workspace than the page's (Spec 2294)", () => {
  it('its stream, its reconnect and its earlier entries are all under that workspace\'s base', async () => {
    const base = './workspace/L1dz/';
    const feed = streams.acquire('t-1', base);
    streams.show('right', feed);
    await settle();
    expect(requests[0].url).toBe(`${base}api/conversation/t-1/stream`);
    expect(requests[0].headers['codev-tower-key']).toBe('key-1');
    requests[0].push(hello(), session(), windowOf([prompt('5')], 'c5', 'p4', true));
    await settle();

    earlier.mockResolvedValueOnce({ kind: 'page', page: { entries: [prompt('4')], cursor: 'p3', hasEarlier: false } });
    await feed.loadEarlier();
    expect(earlier).toHaveBeenLastCalledWith('t-1', 'p4', expect.any(AbortSignal), base);

    requests[0].end();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests[1].url).toBe(`${base}api/conversation/t-1/stream?after=c5`);
  });

  it('one terminal asked for from a second address while held: refused, never handed the first address', () => {
    const held = streams.acquire('t-1', './workspace/L1dz/');
    expect(() => streams.acquire('t-1')).toThrow(/held from \.\/workspace\/L1dz\/, asked for from the page's own address/);
    expect(() => streams.acquire('t-1', './workspace/Other/')).toThrow(/asked for from \.\/workspace\/Other\//);
    expect(streams.acquire('t-1', './workspace/L1dz/')).toBe(held);
    streams.release(held);
    streams.release(held);
    expect(streams.acquire('t-1').base).toBeUndefined();
  });

  it("beside one of the page's own: each reads its own address, and both stay open", async () => {
    const manager = streams.acquire('mm-1');
    streams.show('left', manager);
    const agent = streams.acquire('t-1', './workspace/L1dz/');
    streams.show('right', agent);
    await settle();
    expect(requests.map((request) => request.url)).toEqual(['./api/conversation/mm-1/stream', './workspace/L1dz/api/conversation/t-1/stream']);
    expect(requests.map((request) => request.aborted)).toEqual([false, false]);
  });
});

describe('"Show earlier" (R5.11, R3.6)', () => {
  it('pages back from the window\'s first position, then from each page\'s, until there is nothing earlier', async () => {
    const latest = [prompt('5'), prompt('6')];
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    requests[0].push(hello(), session(), windowOf(latest, 'c6', 'p4', true));
    await settle();
    expect(feed.snapshot().hasEarlier).toBe(true);

    const middle = [prompt('3'), prompt('4')];
    const first = [prompt('1'), prompt('2')];
    earlier.mockResolvedValueOnce({ kind: 'page', page: { entries: middle, cursor: 'p2', hasEarlier: true } });
    await feed.loadEarlier();
    expect(earlier).toHaveBeenLastCalledWith('t-1', 'p4', expect.any(AbortSignal));
    earlier.mockResolvedValueOnce({ kind: 'page', page: { entries: first, cursor: 'p0', hasEarlier: false } });
    await feed.loadEarlier();
    expect(earlier).toHaveBeenLastCalledWith('t-1', 'p2', expect.any(AbortSignal));
    expect(uuids(feed)).toEqual([...first, ...middle, ...latest].map(entry => entry.uuid));
    expect(feed.snapshot().hasEarlier).toBe(false);
    await feed.loadEarlier();
    expect(earlier).toHaveBeenCalledTimes(2);
  });

  it('a stale cursor reads the window again; a failure is said, never drawn as the start', async () => {
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    requests[0].push(hello(), session(), windowOf([prompt('5')], 'c5', 'p4', true));
    await settle();

    earlier.mockRejectedValueOnce(new Error('Reading earlier entries: Tower answered 500'));
    await feed.loadEarlier();
    expect(feed.snapshot()).toMatchObject({ earlier: 'failed', earlierError: 'Reading earlier entries: Tower answered 500', hasEarlier: true });

    earlier.mockResolvedValueOnce({ kind: 'stale' });
    await feed.loadEarlier();
    await settle();
    expect(requests[0].aborted).toBe(true);
    expect(requests[1].url).toBe('./api/conversation/t-1/stream');
    expect(feed.snapshot().earlier).toBe('idle');
  });

  it('a page asked for before the session changed is not added to the new session', async () => {
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    requests[0].push(hello(), session(), windowOf([prompt('5')], 'c5', 'p4', true));
    await settle();
    let answer!: (page: EarlierPage) => void;
    earlier.mockReturnValueOnce(new Promise<EarlierPage>(resolve => { answer = resolve; }));
    const loading = feed.loadEarlier();
    const next = [prompt('new session')];
    requests[0].push(session('s2'), windowOf(next, 'n1', '0', false, 's2'));
    await settle();
    answer({ kind: 'page', page: { entries: [prompt('old')], cursor: 'p0', hasEarlier: false } });
    await loading;
    expect(uuids(feed)).toEqual([next[0].uuid]);
  });

  it('a page that held an entry Tower could not fit hands the tab back, and stops the stream', async () => {
    const feed = streams.acquire('t-1');
    streams.show('right', feed);
    await settle();
    requests[0].push(hello(), session(), windowOf([prompt('5')], 'c5', 'p4', true));
    await settle();
    earlier.mockResolvedValueOnce({ kind: 'page', page: { entries: [], cursor: 'p3', hasEarlier: true, misfit: { reason: 'unknown-queue-operation', version: '2.1.341' } } });
    await feed.loadEarlier();
    expect(feed.snapshot()).toMatchObject({ status: 'misfit', misfit: { reason: 'unknown-queue-operation' } });
    expect(requests[0].aborted).toBe(true);
  });
});

describe('frames', () => {
  it('reads one JSON data line or several; a comment is no event; data that is not one event is damaged', () => {
    expect(readFrame('data: {"type":"ping"}')).toEqual({ event: { type: 'ping' } });
    expect(readFrame('id: 4\ndata: {"type":\ndata: "ping"}')).toEqual({ event: { type: 'ping' } });
    expect(readFrame(': comment')).toBeNull();
    expect(readFrame('data: not json')).toEqual({ damaged: { chars: 14, type: null } });
    expect(readFrame('data: {"no":"type"}')).toEqual({ damaged: { chars: 19, type: null } });
    // Cut short: the type is named when the data starts with it, and nothing else of it is kept.
    expect(readFrame('data: {"type":"entries","entries":[{"uuid":"secret-text')).toEqual({ damaged: { chars: 55, type: 'entries' } });
  });
});

describe('a frame the page cannot read (issue #2508)', () => {
  /** A window frame cut short by the road, and the next frame run into it: one frame, not one event. */
  function cutShort(event: ConversationStreamEvent): string {
    const whole = `data: ${JSON.stringify(event)}`;
    return whole.slice(0, Math.floor(whole.length / 2));
  }

  let warnings: string[];
  beforeEach(() => {
    warnings = [];
    vi.spyOn(console, 'warn').mockImplementation((message: string) => { warnings.push(message); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a window frame cut short ends the connection; the page rejoins by its cursor and takes the window then', async () => {
    const old = prompt('held before');
    const { feed, request } = await opened('t-1', 'right', [old], 'c1');
    request.end();
    await vi.advanceTimersByTimeAsync(1000);
    const rejoin = requests[1];
    expect(rejoin.url).toContain('after=c1');
    const latest = [prompt('newest one'), prompt('newest two')];
    // The rejoin's answer: its window cut short, the next frame run into it.
    rejoin.pushRaw(`data: ${JSON.stringify(hello())}\n\ndata: ${JSON.stringify(session())}\n\n`);
    rejoin.pushRaw(`${cutShort({ type: 'reset', sessionId: 's1', reason: 'cursor-stale' })}${cutShort(windowOf(latest, 'c9'))}\n\n`);
    await settle();
    expect(rejoin.aborted).toBe(true);
    expect(uuids(feed)).toEqual([old.uuid]);
    expect(feed.snapshot().status).toBe('reconnecting');
    // Said with sizes and the type only, never the text.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/t-1: a stream frame of \d+ characters could not be read \(event reset\); rejoining by cursor/);
    expect(warnings[0]).not.toMatch(/newest|held before/);
    // The next try (backoff doubled: that one dropped soon after its hello) still resumes after c1.
    await vi.advanceTimersByTimeAsync(2000);
    const again = requests[2];
    expect(again.url).toContain('after=c1');
    again.push(hello(), session(), { type: 'reset', sessionId: 's1', reason: 'cursor-stale' }, windowOf(latest, 'c9'));
    await settle();
    expect(uuids(feed)).toEqual(latest.map(entry => entry.uuid));
    expect(feed.snapshot().unreadable).toBe(false);
  });

  it('nothing after a damaged frame goes in: a state past a lost entries frame is not applied before the rejoin', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')], 'c1');
    request.push({ type: 'state', activity: 'idle', needsInput: null, since: 1, turnStart: null } as ConversationStreamEvent);
    await settle();
    const lost = more([prompt('two')], 'c2');
    // In one chunk, as a proxy that enqueues at once hands it: the damaged entries frame, then good small frames.
    request.pushRaw(`${cutShort(lost)}\n\ndata: ${JSON.stringify({ type: 'state', activity: 'working', needsInput: null, since: 2, turnStart: 2 })}\n\ndata: ${JSON.stringify(more([prompt('three')], 'c3'))}\n\n`);
    await settle();
    expect(request.aborted).toBe(true);
    expect(feed.snapshot().agentState?.activity).toBe('idle');
    expect(feed.snapshot().entries).toHaveLength(1);
    expect(feed.snapshot().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(2000);
    expect(requests[1].url).toContain('after=c1');
  });

  it(`the same damage on every rejoin: backoff, not a tight loop, and after ${UNREADABLE_AFTER} tries the feed is unreadable until entries are read`, async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')], 'c1');
    const damaged = () => cutShort(more([prompt('lost')], 'c2'));
    request.pushRaw(`${damaged()}\n\n`);
    await settle();
    const delays: number[] = [];
    for (let attempt = 1; attempt < UNREADABLE_AFTER + 2; attempt += 1) {
      expect(feed.snapshot().unreadable).toBe(attempt >= UNREADABLE_AFTER);
      delays.push(feed.snapshot().retryAt! - Date.now());
      await vi.advanceTimersByTimeAsync(feed.snapshot().retryAt! - Date.now());
      const next = requests[requests.length - 1];
      expect(next.url).toContain('after=c1');
      next.push(hello(), session());
      next.pushRaw(`${damaged()}\n\n`);
      await settle();
    }
    expect(feed.snapshot().unreadable).toBe(true);
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
    expect(warnings).toHaveLength(UNREADABLE_AFTER + 2);
    // Entries read again take it back.
    await vi.advanceTimersByTimeAsync(feed.snapshot().retryAt! - Date.now());
    requests[requests.length - 1].push(hello(), session(), more([prompt('two')], 'c2'));
    await settle();
    expect(feed.snapshot().unreadable).toBe(false);
    expect(feed.snapshot().entries).toHaveLength(2);
  });

  it('the healthy path is unchanged: comments and events the page does not know are no damage', async () => {
    const { feed, request } = await opened('t-1', 'right', [prompt('one')], 'c1');
    request.pushRaw(':\n\n');
    request.push({ type: 'some-later-event' } as unknown as ConversationStreamEvent, more([prompt('two')], 'c2'));
    await settle();
    expect(request.aborted).toBe(false);
    expect(feed.snapshot().status).toBe('live');
    expect(feed.snapshot().entries).toHaveLength(2);
    expect(feed.snapshot().unreadable).toBe(false);
    expect(warnings).toEqual([]);
  });
});

describe('the live cards (plan phase 8, R6)', () => {
  const live = (id: string, extra: Partial<Extract<ConversationStreamEvent, { type: 'live' }>> = {}): ConversationStreamEvent => ({
    type: 'live', id, mode: 'text', activity: 'writing', elapsedMs: 1_000, text: `reply ${id}`, ...extra,
  });
  const state = (): ConversationStreamEvent => ({ type: 'state', activity: 'working', since: Date.now(), turnStart: Date.now(), needsInput: null });
  const ids = (feed: ConversationFeed): string[] => feed.snapshot().live.map(card => card.id);

  it('holds each card whole, in the order they began, replaced by its next event, with the time it arrived', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    // A frozen card stays, and the open one after it (one card open at a time: issue #2340).
    request.push(live('a'), { type: 'live-end', id: 'a', reason: 'not-recorded', after: null }, live('b'));
    await settle();
    expect(ids(feed)).toEqual(['a', 'b']);
    vi.advanceTimersByTime(700);
    request.push(live('b', { text: 'reply b, longer', more: true }));
    await settle();
    expect(ids(feed)).toEqual(['a', 'b']);
    const [, b] = feed.snapshot().live;
    expect(b.event).toMatchObject({ text: 'reply b, longer', more: true });
    expect(b.receivedAt).toBe(Date.now());
    expect(b.frozen).toBe(false);
  });

  it('`recorded` removes the card and counts a swap naming it; an end for a card not held changes nothing', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    request.push(live('a'));
    await settle();
    const before = feed.snapshot().swapped.revision;
    request.push(more([prompt('the reply')], 'c2'), { type: 'live-end', id: 'a', reason: 'recorded' });
    await settle();
    expect(ids(feed)).toEqual([]);
    expect(feed.snapshot().swapped).toEqual({ ids: ['a'], revision: before + 1 });

    const snapshot = feed.snapshot();
    request.push({ type: 'live-end', id: 'never-held', reason: 'recorded' }, { type: 'live-end', id: 'never-held', reason: 'not-recorded', after: null });
    await settle();
    expect(feed.snapshot()).toBe(snapshot);
  });

  it('`not-recorded` freezes the card after the entry Tower names, and a new session drops it', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one'), prompt('two')]);
    request.push(live('a'));
    await settle();
    const named = feed.snapshot().entries[0].uuid;
    request.push({ type: 'live-end', id: 'a', reason: 'not-recorded', after: named });
    await settle();
    expect(feed.snapshot().live).toMatchObject([{ id: 'a', frozen: true, after: named }]);
    expect(feed.snapshot().swapped.revision).toBe(0);

    request.push(session('s2'), windowOf([prompt('three')], 'd1', '0', false, 's2'));
    await settle();
    expect(ids(feed)).toEqual([]);
  });

  it('`not-recorded` drops a card that only ever showed the fallback: it held no reply; no swap is counted', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    request.push(live('kept'), { type: 'live-end', id: 'kept', reason: 'not-recorded', after: null }, live('tools-only', { mode: 'fallback', text: undefined }));
    await settle();
    request.push({ type: 'live-end', id: 'tools-only', reason: 'not-recorded', after: null });
    await settle();
    expect(feed.snapshot().live).toMatchObject([{ id: 'kept', frozen: true }]);
    expect(feed.snapshot().swapped.revision).toBe(0);
  });

  it('after a reconnect, a card Tower does not send again is dropped at the first state; a frozen one stays', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    request.push(live('frozen'), { type: 'live-end', id: 'frozen', reason: 'not-recorded', after: null }, live('ended-away'));
    await settle();
    request.end();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const again = requests[requests.length - 1];
    expect(again).not.toBe(request);
    // Until the reconnect's first state, the page keeps what it held.
    again.push(hello(), session(), more([prompt('the reply that ended a card')], 'c2'));
    await settle();
    expect(ids(feed)).toEqual(['frozen', 'ended-away']);
    const before = feed.snapshot().swapped.revision;
    again.push(state());
    await settle();
    expect(ids(feed)).toEqual(['frozen']);
    // The card that ended while away went as a swap: anchored and announced like one (R6.8, R14.1).
    expect(feed.snapshot().swapped.revision).toBe(before + 1);
    expect(feed.snapshot().swapped.ids.at(-1)).toBe('ended-away');

    // Later states drop nothing: a card that begins after the reconnect is kept.
    const settled = feed.snapshot().swapped;
    again.push(live('new'), state());
    await settle();
    expect(ids(feed)).toEqual(['frozen', 'new']);
    expect(feed.snapshot().swapped).toBe(settled);
  });

  it('a reconnect that brings no entry drops a card Tower did not send again without a swap (Tower restarted)', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    request.push(live('before-restart'));
    await settle();
    request.end();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const again = requests[requests.length - 1];
    // A Tower that restarted knows no card: it sends a new one, under its own id, and the state.
    again.push(hello(), session(), live('after-restart'), state());
    await settle();
    expect(ids(feed)).toEqual(['after-restart']);
    expect(feed.snapshot().swapped.revision).toBe(0);
  });

  it('a reconnect that finds every card sent again keeps each, whole as sent, and counts no swap', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    request.push(live('a'));
    await settle();
    request.end();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const again = requests[requests.length - 1];
    again.push(hello(), session(), live('a', { text: 'reply a, whole' }), state());
    await settle();
    expect(ids(feed)).toEqual(['a']);
    expect(feed.snapshot().live[0].event.text).toBe('reply a, whole');
    expect(feed.snapshot().swapped.revision).toBe(0);
  });

  it('a card that froze while the page was away freezes when Tower sends it again; a frozen card sent again stays as it was; neither is a swap', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    const first = feed.snapshot().entries[0].uuid;
    request.push(live('held-frozen'), { type: 'live-end', id: 'held-frozen', reason: 'not-recorded', after: first }, live('froze-away'));
    await settle();
    const heldFrozen = feed.snapshot().live[0];
    request.end();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const again = requests[requests.length - 1];
    // As Tower at a reconnect: the entries since, then each frozen card (`live`, then its end), then the state.
    again.push(
      hello(),
      session(),
      more([prompt('two')], 'c2'),
      live('held-frozen', { text: 'reply held-frozen' }),
      { type: 'live-end', id: 'held-frozen', reason: 'not-recorded', after: first },
      live('froze-away', { text: 'reply froze-away, as it froze' }),
      { type: 'live-end', id: 'froze-away', reason: 'not-recorded', after: first },
      state(),
    );
    await settle();
    expect(ids(feed)).toEqual(['held-frozen', 'froze-away']);
    expect(feed.snapshot().live[0]).toBe(heldFrozen);
    expect(feed.snapshot().live[1]).toMatchObject({ frozen: true, after: first, event: { text: 'reply froze-away, as it froze' } });
    expect(feed.snapshot().swapped.revision).toBe(0);
  });

  describe('one card open at a time, none past its turn (issue #2340)', () => {
    const fallback = (id: string, elapsedMs: number): ConversationStreamEvent => live(id, { mode: 'fallback', text: undefined, elapsedMs });
    const idle = (): ConversationStreamEvent => ({ type: 'state', activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
      warn.mockRestore();
    });

    it('two open cards sent: the older goes when the newer begins, and the page says Tower never ended it', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(fallback('older', 108_000), fallback('newer', 43_000));
      await settle();
      expect(ids(feed)).toEqual(['newer']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('live card older dropped: Tower had not ended it when card newer began');
    });

    it('five text cards of one turn sent, each still open (the picture in issue #2340): one drawn, four said', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(state());
      for (const id of ['c1', 'c2', 'c3', 'c4', 'c5']) request.push(live(id, { text: 'Eight words of a line that is no reply', more: true, elapsedMs: 83_000, tokens: 5_500 }));
      await settle();
      expect(ids(feed)).toEqual(['c5']);
      expect(warn).toHaveBeenCalledTimes(4);
      for (const id of ['c1', 'c2', 'c3', 'c4']) expect(warn).toHaveBeenCalledWith(expect.stringContaining(`live card ${id} dropped: its reply was not recorded when card `));
    });

    it('two reply blocks of one turn, the first not recorded yet when the second\'s card begins: its text goes, and is back as its entry when the record comes', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(state(), live('first', { text: 'The first block.' }));
      await settle();
      expect(ids(feed)).toEqual(['first']);
      // The second block's card begins before the first block's record has come.
      request.push(live('second', { text: 'The second' }));
      await settle();
      expect(ids(feed)).toEqual(['second']);
      expect(feed.snapshot().entries.some(entry => entry.type === 'assistant')).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      // The record comes, then Tower's end for the first card: the block is there as its entry, once, and
      // the swap is counted, so "Reply complete" is said then, as for any reply.
      const swaps = feed.snapshot().swapped.revision;
      request.push(more([assistant('m1', [text('The first block.')])], 'c2'), { type: 'live-end', id: 'first', reason: 'recorded' });
      await settle();
      expect(feed.snapshot().entries.filter(entry => entry.type === 'assistant')).toHaveLength(1);
      expect(ids(feed)).toEqual(['second']);
      expect(feed.snapshot().swapped).toMatchObject({ revision: swaps + 1 });
      expect(feed.snapshot().swapped.ids.at(-1)).toBe('first');
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('a card new at a reconnect leaves a card the reconnect has yet to confirm to its first state, unsaid', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(fallback('ended-away', 4_000));
      await settle();
      request.end();
      await settle();
      await vi.advanceTimersByTimeAsync(1_000);
      const again = requests[requests.length - 1];
      again.push(hello(), session(), more([prompt('the next prompt')], 'c2'), fallback('began-away', 1_000));
      await settle();
      expect(ids(feed)).toEqual(['ended-away', 'began-away']);
      again.push(state());
      await settle();
      expect(ids(feed)).toEqual(['began-away']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('the agent idle: open cards stop counting, and one Tower has not ended 15 s later goes, said', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(state(), fallback('a', 3_000));
      await settle();
      request.push(idle());
      await settle();
      expect(feed.snapshot().live).toMatchObject([{ id: 'a', stoppedAt: Date.now() }]);
      await vi.advanceTimersByTimeAsync(STALE_CARD_MS - 1);
      expect(ids(feed)).toEqual(['a']);
      await vi.advanceTimersByTimeAsync(1);
      expect(ids(feed)).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('live card a dropped: Tower had not ended it 15 s after the agent went idle');
    });

    it('with its stream dropped, a card is left to the reconnect, unsaid', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(state(), fallback('a', 3_000), idle());
      await settle();
      failNext = ['reject', 'reject', 'reject', 'reject', 'reject', 'reject'];
      request.end();
      await vi.advanceTimersByTimeAsync(STALE_CARD_MS);
      expect(feed.snapshot().status).not.toBe('live');
      expect(ids(feed)).toEqual(['a']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('the page going away takes the pending check with it: nothing is dropped or said later', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(state(), fallback('a', 3_000), idle());
      await settle();
      streams.dispose();
      await vi.advanceTimersByTimeAsync(STALE_CARD_MS);
      expect(ids(feed)).toEqual(['a']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('a card Tower ends after the turn, or one whose agent works again, is never dropped', async () => {
      const { feed, request } = await opened('t1', 'right', [prompt('one')]);
      request.push(state(), live('recorded-later'), idle());
      await settle();
      request.push(more([prompt('the reply')], 'c2'), { type: 'live-end', id: 'recorded-later', reason: 'recorded' }, state(), fallback('working-again', 3_000));
      await settle();
      await vi.advanceTimersByTimeAsync(STALE_CARD_MS);
      expect(ids(feed)).toEqual(['working-again']);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('cards ended before the page draws again are all named in the swap, however many; a new session clears them, not a swap', async () => {
    const { feed, request } = await opened('t1', 'right', [prompt('one')]);
    // Cards that begin and end in one read, as a window's entries replace them.
    request.push(
      more([prompt('reply a'), prompt('reply b')], 'c2'),
      live('a'), { type: 'live-end', id: 'a', reason: 'recorded' },
      live('b'), { type: 'live-end', id: 'b', reason: 'recorded' },
    );
    await settle();
    expect(ids(feed)).toEqual([]);
    expect(feed.snapshot().swapped.ids).toEqual(['a', 'b']);
    expect(feed.snapshot().swapped.revision).toBe(2);
    // None is dropped, however many end at once.
    const many = Array.from({ length: 40 }, (_, index) => `m${index}`);
    request.push(...many.flatMap(id => [live(id), { type: 'live-end', id, reason: 'recorded' } as ConversationStreamEvent]));
    await settle();
    expect(feed.snapshot().swapped.ids).toEqual(['a', 'b', ...many]);
    expect(feed.snapshot().swapped.revision).toBe(2 + many.length);
    // A new session's items replace the old: its swaps go, and no swap is counted.
    request.push(session('s2'), windowOf([prompt('three')], 'd1', '0', false, 's2'));
    await settle();
    expect(feed.snapshot().swapped).toEqual({ ids: [], revision: 2 + many.length });
  });
});
