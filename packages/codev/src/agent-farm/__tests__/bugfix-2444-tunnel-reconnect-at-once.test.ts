/**
 * Issue #2444: a Tower whose working tunnel was closed from outside (a service release, a proxy
 * restart, a connection gone with 1006) waited the back-off curve's first step, 2 to 3 s, before
 * its first try, and the Cloud answered 502 meanwhile. The loss of a connection that had lasted is
 * no failed attempt: the first try now goes at once, within IMMEDIATE_RETRY_SPREAD_MS, once per
 * connection that lasted. Every rule that stops a loop still decides first.
 *
 * The log also says who ended each connection and how: one line per close (describeTunnelClose).
 *
 * Every test runs against a stand-in service on 127.0.0.1 (MockTunnelServer), never the real one,
 * and no Tower runs. Fake timers stand in for the minute a connection must last; the sockets are real.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  TunnelClient,
  calculateBackoff,
  describeTunnelClose,
  displacedRetryDelay,
  IMMEDIATE_RETRY_SPREAD_MS,
  STABLE_CONNECTION_MS,
  PING_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  DISPLACED_CLOSE_CODE,
  DISPLACED_CLOSE_REASON,
  TRY_AGAIN_LATER_CLOSE_CODE,
  type TunnelClose,
} from '../lib/tunnel-client.js';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';

async function waitFor(fn: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Math.random is fixed at 0.5 here: the immediate try's spread, and each curve step, at its middle. */
const AT_ONCE = Math.floor(0.5 * IMMEDIATE_RETRY_SPREAD_MS);
const curve = (n: number): number => calculateBackoff(n, () => 0.5);

describe('issue #2444: the first try after a working connection is lost goes at once', () => {
  let server: MockTunnelServer;
  let client: TunnelClient;
  /** The delay each reconnect was scheduled with, taken where it was scheduled. */
  let delays: number[];
  /** Every close the client reported, as Tower logs it. */
  let lines: string[];
  let closes: TunnelClose[];

  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    server = new MockTunnelServer();
    const port = await server.start();
    delays = [];
    lines = [];
    closes = [];
    client = new TunnelClient({
      serverUrl: `http://127.0.0.1:${port}`,
      apiKey: 'ctk_stand_in',
      towerId: '',
      localPort: 1,
      onClose: (close) => {
        closes.push(close);
        lines.push(describeTunnelClose(close));
      },
    });
    client.onStateChange((state) => {
      if (state !== 'disconnected' && state !== 'displaced') return;
      const at = Date.now();
      // The client schedules its next attempt synchronously right after this transition.
      queueMicrotask(() => {
        const next = client.getNextAttemptAt();
        if (next !== null) delays.push(next - at);
      });
    });
  });

  afterEach(async () => {
    await client.disconnect();
    // A socket stopAnswering() paused never reads a close: drop every socket, or stop() waits it out.
    server.disconnectAll();
    await server.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Connect, and live through the stable minute with one heartbeat round answered. */
  async function connectAndLast(): Promise<void> {
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    await waitFor(() => (client as unknown as { pongReceived: boolean }).pongReceived);
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS - PING_INTERVAL_MS);
    expect(client.getState()).toBe('connected');
  }

  /**
   * Last the stable minute, but stop answering just before the ping that falls on it: that ping's
   * pong never comes, and its timeout ends the connection before the next try is due.
   */
  async function lastThenMissAPong(): Promise<void> {
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    await waitFor(() => (client as unknown as { pongReceived: boolean }).pongReceived);
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS - PING_INTERVAL_MS - 1_000);
    server.stopAnswering();
    await vi.advanceTimersByTimeAsync(1_000 + PONG_TIMEOUT_MS);
  }

  async function nextScheduled(count: number): Promise<void> {
    await waitFor(() => delays.length === count);
  }

  it('reconnects a stable connection the far side closed with no back-off wait', async () => {
    client.connect();
    await connectAndLast();

    server.closeAll(1012, 'service restart');
    await nextScheduled(1);
    // Today's code waited curve(1), 2.5 s here; now the try is within the spread.
    expect(delays).toEqual([AT_ONCE]);
    expect(AT_ONCE).toBeLessThan(calculateBackoff(0, () => 0));

    await vi.advanceTimersByTimeAsync(AT_ONCE);
    await waitFor(() => client.getState() === 'connected');
    expect(server.authKeys).toHaveLength(2);
  });

  it('reconnects at once after a stable connection vanished with no close frame (1006)', async () => {
    client.connect();
    await connectAndLast();

    server.disconnectAll();
    await nextScheduled(1);
    expect(delays).toEqual([AT_ONCE]);
  });

  it('still waits the curve for a connection closed inside the stable window (the flapping rule)', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(200);

    server.closeAll(4000, 'closed by the stand-in');
    await nextScheduled(1);
    expect(delays).toEqual([curve(1)]);
  });

  it('goes on along the curve when the immediate try fails, and does not repeat it', async () => {
    client.connect();
    await connectAndLast();

    // The immediate try's sign-in is refused, then the next one's too.
    server.configure({ forceError: 'internal_error' });
    server.closeAll(1012, 'service restart');
    await nextScheduled(1);
    await vi.advanceTimersByTimeAsync(delays[0]);
    await nextScheduled(2);
    await vi.advanceTimersByTimeAsync(delays[1]);
    await nextScheduled(3);

    // Where the curve would have been after a first failure: step 2, then 3; never at once again.
    expect(delays).toEqual([AT_ONCE, curve(2), curve(3)]);
  });

  it('does not repeat the immediate try for a reconnect the far side closes again inside the stable window', async () => {
    client.connect();
    await connectAndLast();

    server.closeAll(1012, 'service restart');
    await nextScheduled(1);
    await vi.advanceTimersByTimeAsync(delays[0]);
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(200);
    server.closeAll(1012, 'service restart');
    await nextScheduled(2);

    expect(delays).toEqual([AT_ONCE, curve(2)]);
    expect(client.getFlapping()).toBeNull();
  });

  it('keeps a stable connection the far side asks to try later (1013) on the curve', async () => {
    client.connect();
    await connectAndLast();

    server.closeAll(TRY_AGAIN_LATER_CLOSE_CODE, 'try again later');
    await nextScheduled(1);
    expect(delays).toEqual([curve(1)]);
  });

  it('keeps a stable connection that is displaced on the slow curve', async () => {
    client.connect();
    await connectAndLast();

    server.closeAll(DISPLACED_CLOSE_CODE, DISPLACED_CLOSE_REASON);
    await nextScheduled(1);
    expect(client.getState()).toBe('displaced');
    expect(delays).toEqual([displacedRetryDelay(0, () => 0.5)]);
  });

  it('keeps the rate limit\'s own wait when the immediate try is refused as rate limited', async () => {
    client.connect();
    await connectAndLast();

    server.configure({ forceError: 'rate_limited' });
    server.closeAll(1012, 'service restart');
    await nextScheduled(1);
    await vi.advanceTimersByTimeAsync(delays[0]);
    await nextScheduled(2);

    expect(delays).toEqual([AT_ONCE, 60_000]);
  });

  it('parks on an authentication failure after the immediate try', async () => {
    client.connect();
    await connectAndLast();

    server.configure({ acceptKey: 'another' });
    server.closeAll(1012, 'service restart');
    await nextScheduled(1);
    await vi.advanceTimersByTimeAsync(delays[0]);
    await waitFor(() => client.getState() === 'deregistered');
    expect(client.getNextAttemptAt()).toBeNull();
  });

  it('keeps a stable connection that missed its pong on the curve', async () => {
    client.connect();
    await lastThenMissAPong();
    await nextScheduled(1);
    expect(delays).toEqual([curve(1)]);
  });

  describe('the close line', () => {
    it('a far-side close with a code: the code, its reason, the frame, the life, the last pong, the immediate try', async () => {
      client.connect();
      await connectAndLast();

      server.closeAll(1012, 'service restart');
      await nextScheduled(1);

      expect(closes).toEqual([
        expect.objectContaining({ by: 'far side', code: 1012, reason: 'service restart', immediate: true, nextTryInMs: AT_ONCE }),
      ]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^Tunnel closed by the far side: code 1012 "service restart", close frame arrived; lived 1 min \d+ s, last pong \d+\.\d s ago; next try at once \(in 150 ms\)$/,
      );
    });

    it('a far-side close with no frame: 1006, and no close frame arrived', async () => {
      client.connect();
      await connectAndLast();

      server.disconnectAll();
      await nextScheduled(1);

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^Tunnel closed by the far side: code 1006, no close frame arrived; lived 1 min \d+ s, last pong \d+\.\d s ago; next try at once \(in 150 ms\)$/,
      );
    });

    it('a displaced close: the far side sent it, and the next try is on the slow curve', async () => {
      client.connect();
      await connectAndLast();

      server.closeAll(DISPLACED_CLOSE_CODE, DISPLACED_CLOSE_REASON);
      await nextScheduled(1);

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^Tunnel closed by the far side: code 4409 "displaced", close frame arrived; lived 1 min \d+ s, last pong \d+\.\d s ago; next try in 15 min 30 s$/,
      );
      expect(closes[0]).toEqual(expect.objectContaining({ by: 'far side', immediate: false }));
    });

    it('a missed pong: this side ended it, and the next try waits the curve', async () => {
      client.connect();
      await lastThenMissAPong();
      await nextScheduled(1);

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        new RegExp(`^Tunnel closed by this side: no pong within ${PONG_TIMEOUT_MS} ms; lived 1 min \\d+ s, last pong \\d+\\.\\d s ago; next try in 2\\.5 s$`),
      );
      expect(closes[0]).toEqual(expect.objectContaining({ by: 'this side', immediate: false }));
    });

    it('a socket error on a working connection: neither side closed it, and the next try waits the curve', async () => {
      client.connect();
      await connectAndLast();

      // A frame with RSV1 set and no extension that allows it: the client's socket fails on it.
      const [socket] = (server as unknown as { wsConnections: Array<{ _socket: { write(b: Buffer): void } }> }).wsConnections;
      socket._socket.write(Buffer.from([0xc1, 0x00]));
      await nextScheduled(1);

      expect(delays).toEqual([curve(1)]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^Tunnel ended by a socket error: Invalid WebSocket frame: RSV1 must be clear; lived 1 min \d+ s, last pong \d+\.\d s ago; next try in 2\.5 s$/,
      );
    });

    it('a stop: this side ended it, no next try', async () => {
      client.connect();
      await waitFor(() => client.getState() === 'connected');

      await client.disconnect();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Tunnel closed by this side: disconnected on purpose; lived \d+\.\d s, no pong on it; no next try scheduled$/);
    });

    it('a refused sign-in: this side ended it, with the refusal', async () => {
      server.configure({ forceError: 'internal_error' });
      client.connect();
      await nextScheduled(1);

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Tunnel closed by this side: sign-in refused \(internal_error\); lived \d+\.\d s, no pong on it; next try in 2\.5 s$/);
    });

    it('none for an attempt whose socket never opened', async () => {
      // Nothing listens on this port: the attempt fails before any socket opens.
      const closed = new MockTunnelServer();
      const port = await closed.start();
      await closed.stop();
      client = new TunnelClient({ serverUrl: `http://127.0.0.1:${port}`, apiKey: 'ctk_stand_in', towerId: '', localPort: 1, onClose: (close) => lines.push(describeTunnelClose(close)) });
      client.onStateChange((state) => { if (state === 'disconnected') delays.push(0); });
      client.connect();
      await nextScheduled(1);
      expect(lines).toEqual([]);
    });

    it('reads in words, whatever the span', () => {
      const facts = { livedMs: 3 * 3_600_000 + 12 * 60_000 + 5_000, lastPongAgoMs: 14_200, nextTryInMs: 300_000, immediate: false };
      expect(describeTunnelClose({ by: 'far side', code: 1001, reason: '', ...facts })).toBe(
        'Tunnel closed by the far side: code 1001, close frame arrived; lived 3 h 12 min, last pong 14.2 s ago; next try in 5 min 0 s',
      );
    });
  });
});
