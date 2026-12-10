/**
 * Issue #2193, the tunnel client's try now: `retryNow()` is what a person's try (`afx tower connect
 * --retry`, the page's Try now) reaches. It tries at once and keeps what the waits are made of, so
 * a try never shortens the next refusal's wait or restarts a back-off; and it does nothing while
 * connected or once disconnected on purpose.
 *
 * Against a stand-in service on 127.0.0.1 (MockTunnelServer), never the real one.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TunnelClient, calculateBackoff } from '../lib/tunnel-client.js';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';

async function waitFor(fn: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('issue #2193: retryNow tries at once and keeps the waits', () => {
  let server: MockTunnelServer;
  let client: TunnelClient;
  /** The delay each reconnect was scheduled with, taken where it was scheduled. */
  let delays: number[];

  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    server = new MockTunnelServer();
    const port = await server.start();
    client = new TunnelClient({ serverUrl: `http://127.0.0.1:${port}`, apiKey: 'ctk_stand_in', towerId: '', localPort: 1 });
    delays = [];
    client.onStateChange((state) => {
      if (state !== 'disconnected' && state !== 'displaced') return;
      const at = Date.now();
      queueMicrotask(() => {
        const next = client.getNextAttemptAt();
        if (next !== null) delays.push(next - at);
      });
    });
  });

  afterEach(async () => {
    await client.disconnect();
    await server.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does nothing while connected', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    expect(client.retryNow()).toBe(false);
    expect(server.authKeys).toHaveLength(1);
  });

  it('does nothing while signing in, so the socket in use is not replaced', async () => {
    // This stand-in takes each socket and never answers its sign-in.
    let sockets = 0;
    (server as unknown as { handleConnection: () => void }).handleConnection = () => { sockets++; };
    client.connect();
    await waitFor(() => sockets === 1);
    expect(client.getState()).toBe('connecting');
    const inUse = (client as unknown as { ws: unknown }).ws;

    expect(client.retryNow()).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets).toBe(1);
    expect((client as unknown as { ws: unknown }).ws).toBe(inUse);
  });

  it('does nothing once disconnected on purpose', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await client.disconnect();
    expect(client.retryNow()).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.authKeys).toHaveLength(1);
    expect(client.getState()).toBe('disconnected');
  });

  it('keeps a flapping link on its back-off: the try signs in at once, and the next wait climbs on', async () => {
    client.connect();
    for (let i = 0; i < 3; i++) {
      await waitFor(() => client.getState() === 'connected');
      await vi.advanceTimersByTimeAsync(200);
      server.closeAll(4000, 'closed by the stand-in');
      await waitFor(() => delays.length === i + 1);
      if (i < 2) await vi.advanceTimersByTimeAsync(delays[i]);
    }
    expect(client.getFlapping()?.closes).toBe(3);

    expect(client.retryNow()).toBe(true);
    await waitFor(() => client.getState() === 'connected');
    expect(server.authKeys).toHaveLength(4);

    server.closeAll(4000, 'closed by the stand-in');
    await waitFor(() => delays.length === 4);
    // Not back to the first step: the try counted as one more on the curve.
    expect(delays).toEqual([1, 2, 3, 4].map((n) => calculateBackoff(n, () => 0.5)));
    expect(client.getFlapping()?.closes).toBe(4);
  });
});
