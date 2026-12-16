/**
 * Spec 2225: the machine shells' list as the Machine Manager's pane reads it, and the pane's two actions. The
 * reading rules (at start, every 5 s while visible, at once on becoming visible, after an action, on
 * request: the terminal's "gone"), one read at a time, `STARTING_UP`, failures that keep the last list,
 * and a late answer that must not undo a change made here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MachineShell } from '@cluesmith/codev-types';
import {
  createMachineShellsStore,
  READ_TIMEOUT_MS,
  SHELLS_POLL_MS,
  STARTING_UP_RETRY_MS,
  type MachineShellsStore,
} from '../src/pane/machineShellsStore.js';

function shell(n: number, overrides: Partial<MachineShell> = {}): MachineShell {
  return { id: `id-${n}`, name: `Shell ${n}`, state: 'running', ...overrides };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function list(...shells: MachineShell[]): Response {
  return json(200, { shells });
}

interface Deferred {
  resolve(response: Response): void;
  reject(error: Error): void;
}

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
let visible: boolean;
let visibilityListener: (() => void) | null;
let store: MachineShellsStore;

/** Answers each request in turn with the next of `answers`; a request past the end waits (a deferred). */
function answerWith(...answers: Array<Response | Error>): Deferred[] {
  const waiting: Deferred[] = [];
  const queue = [...answers];
  fetchMock.mockImplementation(() => {
    const next = queue.shift();
    if (next instanceof Error) return Promise.reject(next);
    if (next !== undefined) return Promise.resolve(next);
    return new Promise<Response>((resolve, reject) => { waiting.push({ resolve, reject }); });
  });
  return waiting;
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  visible = true;
  visibilityListener = null;
  store = createMachineShellsStore({
    fetch: fetchMock,
    authHeaders: () => ({ 'codev-tower-key': 'k' }),
    baseUrl: './',
    isVisible: () => visible,
    onVisibilityChange: (listener) => {
      visibilityListener = listener;
      return () => { visibilityListener = null; };
    },
  });
});

afterEach(() => {
  store.stop();
  vi.useRealTimers();
});

describe('Spec 2225 — reading the list', () => {
  it('reads at once on starting, from the relative route with the key', async () => {
    answerWith(list(shell(1), shell(2)));
    store.start();
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('./api/machine-shells');
    expect(init.headers).toEqual({ 'codev-tower-key': 'k' });
    expect(init.method).toBeUndefined();
    expect(store.get()).toEqual({ shells: [shell(1), shell(2)], error: null });
  });

  it('before the first answer there is no list, and no error', () => {
    answerWith();
    store.start();
    expect(store.get()).toEqual({ shells: null, error: null });
  });

  it('reads every 5 seconds while the page is visible, and not while it is hidden', async () => {
    answerWith(list(), list(), list(), list());
    store.start();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(SHELLS_POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    visible = false;
    await vi.advanceTimersByTimeAsync(SHELLS_POLL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads at once when the page becomes visible again', async () => {
    answerWith(list(), list());
    store.start();
    await flush();
    visible = false;
    visibilityListener?.();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    visible = true;
    visibilityListener?.();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a read on request (the terminal saying its session is gone) reads at once', async () => {
    answerWith(list(shell(1)), list());
    store.start();
    await flush();
    store.read();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.get().shells).toEqual([]);
  });

  it('one read at a time: reads asked for while one runs become one more read after it', async () => {
    const waiting = answerWith();
    store.start();
    store.read();
    store.read();
    store.read();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    waiting[0].resolve(list(shell(1)));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    waiting[1].resolve(list(shell(1), shell(2)));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.get().shells).toEqual([shell(1), shell(2)]);
  });

  it("the cadence's own read waits for none: a slow read is not followed by another", async () => {
    const waiting = answerWith();
    store.start();
    await vi.advanceTimersByTimeAsync(SHELLS_POLL_MS * 2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    waiting[0].resolve(list());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a list that has not changed tells no one', async () => {
    answerWith(list(shell(1)), list(shell(1)));
    const listener = vi.fn();
    store.subscribe(listener);
    store.start();
    await flush();
    expect(listener).toHaveBeenCalledTimes(1);
    store.read();
    await flush();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stopped, it reads no more, and an answer on its way is dropped', async () => {
    const waiting = answerWith();
    store.start();
    store.stop();
    waiting[0].resolve(list(shell(1)));
    await vi.advanceTimersByTimeAsync(SHELLS_POLL_MS * 2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.get().shells).toBeNull();
  });
});

describe('Spec 2225 — a read that fails', () => {
  it('the first read failing leaves no list and says why', async () => {
    answerWith(new TypeError('Failed to fetch'));
    store.start();
    await flush();
    expect(store.get()).toEqual({ shells: null, error: 'Failed to fetch' });
  });

  it('a later failure keeps the last list, and the next good read clears it', async () => {
    answerWith(list(shell(1)), new TypeError('Failed to fetch'), list(shell(1), shell(2)));
    store.start();
    await flush();
    store.read();
    await flush();
    expect(store.get()).toEqual({ shells: [shell(1)], error: 'Failed to fetch' });
    store.read();
    await flush();
    expect(store.get()).toEqual({ shells: [shell(1), shell(2)], error: null });
  });

  it("a refusal says its message, or its status when it has none", async () => {
    answerWith(json(500, { error: 'SHELL_FAILED', message: 'the database is locked' }), new Response('', { status: 502 }));
    store.start();
    await flush();
    expect(store.get().error).toBe('the database is locked');
    store.read();
    await flush();
    expect(store.get().error).toBe('HTTP 502');
  });

  it('an answer that is not a list of shells is a failure, not an empty list', async () => {
    answerWith(json(200, { shells: [{ id: 'x' }] }), json(200, {}));
    store.start();
    await flush();
    expect(store.get()).toEqual({ shells: null, error: "Tower's answer was not a list of shells" });
    store.read();
    await flush();
    expect(store.get().shells).toBeNull();
  });

  it('no answer in 10 s is a failure, and the next read can start', async () => {
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    fetchMock.mockResolvedValueOnce(list(shell(1)));
    // Hidden, so the cadence's read at the same moment does not follow it.
    visible = false;
    store.start();
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    expect(store.get()).toEqual({ shells: null, error: 'no answer in 10 s' });
    store.read();
    await flush();
    expect(store.get()).toEqual({ shells: [shell(1)], error: null });
  });

  it('STARTING_UP keeps the last list, says nothing, and reads again after a second', async () => {
    const startingUp = () => json(503, { error: 'STARTING_UP', message: 'Tower is still starting up. Try again shortly.' });
    answerWith(list(shell(1)), startingUp(), startingUp(), list(shell(1)));
    store.start();
    await flush();
    store.read();
    await flush();
    expect(store.get()).toEqual({ shells: [shell(1)], error: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(STARTING_UP_RETRY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(store.get()).toEqual({ shells: [shell(1)], error: null });
    await vi.advanceTimersByTimeAsync(STARTING_UP_RETRY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(store.get()).toEqual({ shells: [shell(1)], error: null });
  });

  it('STARTING_UP before the first list leaves no list, and is never taken for none', async () => {
    answerWith(json(503, { error: 'STARTING_UP', message: 'Tower is still starting up. Try again shortly.' }));
    store.start();
    await flush();
    expect(store.get()).toEqual({ shells: null, error: null });
  });
});

describe('Spec 2225 — opening', () => {
  it('posts to the relative route with the key; the shell is listed at once, then the list read', async () => {
    answerWith(list(), json(201, { shell: shell(1) }), list(shell(1)));
    store.start();
    await flush();

    const result = await store.open();

    expect(result).toEqual({ ok: true, value: shell(1) });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('./api/machine-shells');
    expect(init).toEqual({ method: 'POST', headers: { 'codev-tower-key': 'k' } });
    expect(store.get().shells).toEqual([shell(1)]);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('at the limit it says the limit, in Tower’s words, and lists nothing', async () => {
    const message = 'Tower has 100 terminals open, its limit. Close one and try again.';
    answerWith(list(), json(503, { error: 'MAX_SESSIONS', message }), list());
    store.start();
    await flush();
    expect(await store.open()).toEqual({ ok: false, message });
    expect(store.get().shells).toEqual([]);
  });

  it.each([
    ['a refusal with no message', () => new Response('', { status: 502 }), 'Could not open a shell: HTTP 502'],
    ['a request that fails', () => new TypeError('Failed to fetch'), 'Could not open a shell: Failed to fetch'],
    ['an answer that names no shell', () => json(201, {}), "Could not read Tower's answer to opening a shell: it named no shell"],
  ] as const)('%s says so', async (_case, answer, message) => {
    answerWith(list(), answer(), list());
    store.start();
    await flush();
    expect(await store.open()).toEqual({ ok: false, message });
    expect(store.get().shells).toEqual([]);
  });

  it('a late answer, from a read started before the shell was opened, is dropped and the list read again', async () => {
    const waiting = answerWith();
    store.start();
    // The first read is on its way; the open is answered at once.
    fetchMock.mockImplementationOnce(() => Promise.resolve(json(201, { shell: shell(1) })));
    await store.open();
    expect(store.get().shells).toEqual([shell(1)]);

    waiting[0].resolve(list());
    await flush();
    expect(store.get().shells).toEqual([shell(1)]);
    waiting[1].resolve(list(shell(1)));
    await flush();
    expect(store.get().shells).toEqual([shell(1)]);
  });
});

describe('Spec 2225 — closing', () => {
  it('deletes by id under the relative route with the key; it leaves the list, after the pane is told', async () => {
    answerWith(list(shell(1), shell(2)), new Response(null, { status: 204 }), list(shell(1)));
    store.start();
    await flush();
    const seenAtClosed: Array<MachineShell[] | null> = [];

    const result = await store.close('id-2', 'Shell 2', () => { seenAtClosed.push(store.get().shells); });

    expect(result).toEqual({ ok: true, value: null });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('./api/machine-shells/id-2');
    expect(init).toEqual({ method: 'DELETE', headers: { 'codev-tower-key': 'k' } });
    expect(seenAtClosed).toEqual([[shell(1), shell(2)]]);
    expect(store.get().shells).toEqual([shell(1)]);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('encodes the id as one path segment', async () => {
    answerWith(list(), new Response(null, { status: 204 }), list());
    store.start();
    await flush();
    await store.close('a/b c', 'Shell 1');
    expect(fetchMock.mock.calls[1][0]).toBe('./api/machine-shells/a%2Fb%20c');
  });

  it('already closed on another device (NOT_FOUND): it leaves the list, with no error', async () => {
    answerWith(list(shell(1)), json(404, { error: 'NOT_FOUND', message: 'No machine shell has that id.' }), list());
    store.start();
    await flush();
    const onClosed = vi.fn();
    expect(await store.close('id-1', 'Shell 1', onClosed)).toEqual({ ok: true, value: null });
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(store.get().shells).toEqual([]);
  });

  it.each([
    ['unreachable', () => json(409, { error: 'UNREACHABLE', message: 'Shell 1 cannot be reached: its session process 123 is alive.' }), 'Shell 1 cannot be reached: its session process 123 is alive.'],
    ['its process would not end', () => json(500, { error: 'SHELL_FAILED', message: 'Could not close Shell 1: EPERM' }), 'Could not close Shell 1: EPERM'],
    ['a refusal with no message', () => new Response('', { status: 502 }), 'Could not close Shell 1: HTTP 502'],
    ['a 404 that is not NOT_FOUND', () => new Response('', { status: 404 }), 'Could not close Shell 1: HTTP 404'],
    ['a request that fails', () => new TypeError('Failed to fetch'), 'Could not close Shell 1: Failed to fetch'],
  ] as const)('refused (%s): it says why, and the shell stays listed', async (_case, answer, message) => {
    answerWith(list(shell(1)), answer(), list(shell(1)));
    store.start();
    await flush();
    const onClosed = vi.fn();
    expect(await store.close('id-1', 'Shell 1', onClosed)).toEqual({ ok: false, message });
    expect(onClosed).not.toHaveBeenCalled();
    expect(store.get().shells).toEqual([shell(1)]);
  });

  it('a late answer still listing a shell closed here is dropped', async () => {
    answerWith(list(shell(1)));
    store.start();
    await flush();
    const waiting = answerWith();
    store.read();
    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response(null, { status: 204 })));
    await store.close('id-1', 'Shell 1');
    expect(store.get().shells).toEqual([]);

    waiting[0].resolve(list(shell(1)));
    await flush();
    expect(store.get().shells).toEqual([]);
    waiting[1].resolve(list());
    await flush();
    expect(store.get().shells).toEqual([]);
  });
});
