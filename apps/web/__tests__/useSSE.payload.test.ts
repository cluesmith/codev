/**
 * Spec 2136, plan phase 7: `useSSE` hands each listener the frame's parsed payload and whether its
 * connection is a reconnect (the conversation view's setting hook reads both); a listener that takes
 * neither is called as before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

interface Connection {
  controller: ReadableStreamDefaultController<Uint8Array>;
  aborted: boolean;
}
let connections: Connection[] = [];
const encoder = new TextEncoder();

const mockFetch = vi.fn((_url: string, opts?: { signal?: AbortSignal }) => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: c => { controller = c; } });
  const connection: Connection = { controller, aborted: false };
  connections.push(connection);
  opts?.signal?.addEventListener('abort', () => {
    connection.aborted = true;
    try {
      controller.error(new DOMException('aborted', 'AbortError'));
    } catch {
      // closed already
    }
  });
  return Promise.resolve({ ok: true, body } as unknown as Response);
});
(globalThis as Record<string, unknown>).fetch = mockFetch;

vi.mock('../src/lib/api.js', () => ({
  getSSEEventsUrl: () => 'http://localhost:0/api/events',
  getWebKey: () => null,
}));

const { useSSE } = await import('../src/hooks/useSSE.js');

function send(text: string): void {
  for (const connection of connections) if (!connection.aborted) connection.controller.enqueue(encoder.encode(text));
}

afterEach(() => {
  connections = [];
  mockFetch.mockClear();
});

describe('useSSE passes each frame\'s payload', () => {
  it('parsed, with whether its connection is a reconnect; a listener that takes nothing still hears it', async () => {
    const heard: Array<[unknown, unknown]> = [];
    const withPayload = (payload?: unknown, info?: unknown) => heard.push([payload, info]);
    const bare = vi.fn(() => {});
    const first = renderHook(() => useSSE(withPayload));
    const second = renderHook(() => useSSE(bare));
    await vi.waitFor(() => expect(connections).toHaveLength(1));

    send('data: {"type":"connected","id":"c1"}\n\n');
    send('id: 7\ndata: {"type":"conversation-view-setting","body":"{\\"conversationView\\":\\"on\\"}"}\n\n');
    send('data: {"type":\ndata: "two-lines"}\n\ndata: not json\n\n');
    await vi.waitFor(() => expect(heard).toHaveLength(4));
    expect(heard).toEqual([
      [{ type: 'connected', id: 'c1' }, { reconnected: false }],
      [{ type: 'conversation-view-setting', body: '{"conversationView":"on"}' }, { reconnected: false }],
      [{ type: 'two-lines' }, { reconnected: false }],
      [undefined, { reconnected: false }],
    ]);
    expect(bare).toHaveBeenCalledTimes(4);

    // The stream ends; the next connection's frames are a reconnect's.
    connections[0].controller.close();
    await vi.waitFor(() => expect(connections).toHaveLength(2), { timeout: 6000 });
    send('data: {"type":"connected","id":"c2"}\n\n');
    await vi.waitFor(() => expect(heard).toHaveLength(5));
    expect(heard[4]).toEqual([{ type: 'connected', id: 'c2' }, { reconnected: true }]);

    first.unmount();
    second.unmount();
  }, 10_000);
});
