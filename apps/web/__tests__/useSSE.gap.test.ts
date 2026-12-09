/**
 * Spec 2136, plan phase 7 (iteration 1's review): a frame of the dashboard's event stream says whether
 * its connection followed a time without the stream, and the conversation view's setting is read again
 * after one, wherever the gap came from: the page hidden before its first connection was answered, or
 * loaded hidden. A page whose stream opened at once reads the setting once.
 */
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const { read } = vi.hoisted(() => ({ read: vi.fn<() => Promise<'on' | 'off'>>() }));

vi.mock('../src/lib/api.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/lib/api.js')>()),
  getSSEEventsUrl: () => 'http://localhost:0/api/events',
  getWebKey: () => null,
}));
vi.mock('../src/conversation/api.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/conversation/api.js')>()),
  fetchConversationSetting: () => read(),
}));

/** One request for the event stream: Tower answers it when the test says, and it can be aborted. */
interface Connection {
  answer(): void;
  /** Tower answers without a stream (503 at capacity, say). */
  refuse(): void;
  send(text: string): void;
  aborted: boolean;
}
let connections: Connection[] = [];
const encoder = new TextEncoder();

const mockFetch = vi.fn((_url: string, opts?: { signal?: AbortSignal }) => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: c => { stream = c; } });
  let answer!: () => void;
  let refuse!: () => void;
  const connection: Connection = {
    answer: () => answer(),
    refuse: () => refuse(),
    send: text => stream.enqueue(encoder.encode(text)),
    aborted: false,
  };
  const answered = new Promise<Response>((resolve, reject) => {
    answer = () => resolve({ ok: true, body } as unknown as Response);
    refuse = () => resolve({ ok: false, status: 503, body: null } as unknown as Response);
    opts?.signal?.addEventListener('abort', () => {
      connection.aborted = true;
      const aborted = new DOMException('aborted', 'AbortError');
      reject(aborted);
      try {
        stream.error(aborted);
      } catch {
        // closed already
      }
    });
  });
  connections.push(connection);
  return answered;
});

let hidden = false;

function setHidden(value: boolean): void {
  hidden = value;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** Each test has its own page: a fresh `useSSE` (its connection state is the module's) and setting store. */
async function page() {
  const { useSSE } = await import('../src/hooks/useSSE.js');
  const { useConversationSetting } = await import('../src/conversation/useConversationSetting.js');
  return { useSSE, useConversationSetting };
}

/** The frames a listener hears, each with what it learns of its connection; not the refresh on showing. */
function listening() {
  const heard: Array<[unknown, unknown]> = [];
  return { heard, listener: (payload?: unknown, info?: unknown) => (payload === undefined ? undefined : heard.push([payload, info])) };
}

const CONNECTED = 'data: {"type":"connected"}\n\n';

/** Hooks mounted by a test, unmounted after it whether it passed or not, so none listens into the next. */
const mounted: Array<{ unmount(): void }> = [];
const mount: typeof renderHook = (render, options) => {
  const hook = renderHook(render, options);
  mounted.push(hook);
  return hook;
};

beforeEach(() => {
  vi.resetModules();
  connections = [];
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  (globalThis as Record<string, unknown>).fetch = mockFetch;
  read.mockReset();
});

afterEach(() => {
  for (const hook of mounted.splice(0)) hook.unmount();
  mockFetch.mockClear();
  hidden = false;
});

describe('a connection of the event stream says whether it followed a gap', () => {
  it('not when it opened at once with the page, StrictMode\'s close and reopen at mount included', async () => {
    const { useSSE } = await page();
    const { heard, listener } = listening();
    mount(() => useSSE(listener), { wrapper: StrictMode });
    await vi.waitFor(() => expect(connections.filter(c => !c.aborted)).toHaveLength(1));
    const live = connections.find(c => !c.aborted)!;
    live.answer();
    live.send(CONNECTED);
    await vi.waitFor(() => expect(heard).toEqual([[{ type: 'connected' }, { afterGap: false }]]));
  });

  it('when the page was hidden before Tower answered its first connection', async () => {
    const { useSSE } = await page();
    const { heard, listener } = listening();
    mount(() => useSSE(listener));
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    setHidden(true);
    expect(connections[0].aborted).toBe(true);
    setHidden(false);
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    connections[1].answer();
    connections[1].send(CONNECTED);
    await vi.waitFor(() => expect(heard).toEqual([[{ type: 'connected' }, { afterGap: true }]]));
  });

  it('when the page loaded hidden, and so first connected when shown', async () => {
    hidden = true;
    const { useSSE } = await page();
    const { heard, listener } = listening();
    mount(() => useSSE(listener));
    expect(connections).toHaveLength(0);
    setHidden(false);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0].answer();
    connections[0].send(CONNECTED);
    await vi.waitFor(() => expect(heard).toEqual([[{ type: 'connected' }, { afterGap: true }]]));
  });

  it('when Tower refused its connection, and the retry is answered', async () => {
    const { useSSE } = await page();
    const { heard, listener } = listening();
    mount(() => useSSE(listener));
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0].refuse();
    // The retry comes 2 to 5 s later.
    await vi.waitFor(() => expect(connections).toHaveLength(2), { timeout: 6000 });
    connections[1].answer();
    connections[1].send(CONNECTED);
    await vi.waitFor(() => expect(heard).toEqual([[{ type: 'connected' }, { afterGap: true }]]));
  }, 10_000);

  it('and the connection after that one, opened without a gap, does not', async () => {
    hidden = true;
    const { useSSE } = await page();
    const { heard, listener } = listening();
    mount(() => useSSE(listener));
    setHidden(false);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0].answer();
    connections[0].send(CONNECTED);
    connections[0].send('data: {"type":"overview-changed"}\n\n');
    await vi.waitFor(() => expect(heard).toEqual([
      [{ type: 'connected' }, { afterGap: true }],
      [{ type: 'overview-changed' }, { afterGap: true }],
    ]));
  });
});

describe('the setting is read again after a gap, so a change made in it is learned (R2.7, R13.5)', () => {
  it('the page hidden before Tower answered its first connection', async () => {
    read.mockResolvedValueOnce('off').mockResolvedValueOnce('on');
    const { useConversationSetting } = await page();
    const hook = mount(() => useConversationSetting());
    await vi.waitFor(() => expect(hook.result.current.value).toBe('off'));
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    // Hidden before Tower answers; the setting is turned on elsewhere meanwhile, its broadcast unheard.
    setHidden(true);
    setHidden(false);
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    connections[1].answer();
    connections[1].send(CONNECTED);
    await vi.waitFor(() => expect(hook.result.current.value).toBe('on'));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('the page loaded hidden', async () => {
    read.mockResolvedValueOnce('off').mockResolvedValueOnce('on');
    hidden = true;
    const { useConversationSetting } = await page();
    const hook = mount(() => useConversationSetting());
    await vi.waitFor(() => expect(hook.result.current.value).toBe('off'));
    setHidden(false);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0].answer();
    connections[0].send(CONNECTED);
    await vi.waitFor(() => expect(hook.result.current.value).toBe('on'));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('but a page whose stream opened at once reads it once', async () => {
    read.mockResolvedValue('off');
    const { useConversationSetting } = await page();
    const hook = mount(() => useConversationSetting());
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0].answer();
    connections[0].send(CONNECTED);
    connections[0].send('data: {"type":"conversation-view-setting","body":"{\\"conversationView\\":\\"on\\"}"}\n\n');
    await vi.waitFor(() => expect(hook.result.current.value).toBe('on'));
    expect(read).toHaveBeenCalledTimes(1);
  });
});
