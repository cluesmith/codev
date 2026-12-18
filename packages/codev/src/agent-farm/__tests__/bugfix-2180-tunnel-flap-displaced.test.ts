/**
 * Issue #2180: a Tower whose tunnel the service closes right after each good sign-in reconnected
 * every 2 to 3 s for ever, and treated no close as "another Tower took your place".
 *
 * Every test runs against a stand-in service on 127.0.0.1 (MockTunnelServer), never the real one.
 * Fake timers stand in for the minutes the back-off waits; the sockets are real.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type WebSocket from 'ws';
import {
  TunnelClient,
  calculateBackoff,
  STABLE_CONNECTION_MS,
  PING_INTERVAL_MS,
  DISPLACED_CLOSE_CODE,
  DISPLACED_CLOSE_REASON,
  RATE_LIMITED_FAILURE,
  DISPLACED_CURVE_HOLD_MS,
  IMMEDIATE_RETRY_SPREAD_MS,
} from '../lib/tunnel-client.js';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';

/** Issue #2444: the try after a connection that lasted, with the spread at its middle (Math.random is 0.5 here). */
const AT_ONCE = Math.floor(0.5 * IMMEDIATE_RETRY_SPREAD_MS);

async function waitFor(fn: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('issue #2180: a tunnel closed right after each sign-in', () => {
  let server: MockTunnelServer;
  let client: TunnelClient;
  /** The delay each reconnect was scheduled with, taken where it was scheduled. */
  let delays: number[];

  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Jitter fixed at its middle, so each delay is exact.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    server = new MockTunnelServer();
    port = await server.start();
    client = newClient();
  });

  let port: number;

  /** A client of the stand-in whose every scheduled reconnect delay lands in `delays`. */
  function newClient(stableAfterMs?: number): TunnelClient {
    const made = new TunnelClient({ serverUrl: `http://127.0.0.1:${port}`, apiKey: 'ctk_stand_in', towerId: '', localPort: 1, stableAfterMs });
    delays = [];
    made.onStateChange((state) => {
      if (state !== 'disconnected' && state !== 'displaced') return;
      const at = Date.now();
      // The client schedules its next attempt synchronously right after this transition.
      queueMicrotask(() => {
        const next = made.getNextAttemptAt();
        if (next !== null) delays.push(next - at);
      });
    });
    return made;
  }

  afterEach(async () => {
    client.disconnect();
    await server.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Sign in, live 200 ms, be closed by the stand-in; then wait out the scheduled delay. */
  async function signInAndBeClosed(): Promise<void> {
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(200);
    server.closeAll(4000, 'closed by the stand-in');
    await waitFor(() => client.getNextAttemptAt() !== null);
  }

  async function waitOutDelay(): Promise<void> {
    await vi.advanceTimersByTimeAsync(delays[delays.length - 1]);
  }

  it('climbs the back-off curve to its cap instead of retrying every 2 to 3 s', async () => {
    client.connect();
    const cycles = 12;
    for (let i = 0; i < cycles; i++) {
      await signInAndBeClosed();
      if (i < cycles - 1) await waitOutDelay();
    }

    const expected = Array.from({ length: cycles }, (_, i) => calculateBackoff(i + 1, () => 0.5));
    expect(delays).toEqual(expected);
    // The curve reaches its 60 s cap and then the 5-minute floor.
    expect(delays.slice(5, 9)).toEqual([60_000, 60_000, 60_000, 60_000]);
    expect(delays.slice(9)).toEqual([300_000, 300_000, 300_000]);
    expect(server.authKeys).toHaveLength(cycles);

    const flapping = client.getFlapping();
    expect(flapping?.closes).toBe(cycles);
  });

  it('resets the curve once a connection has lasted STABLE_CONNECTION_MS', async () => {
    client.connect();
    for (let i = 0; i < 3; i++) {
      await signInAndBeClosed();
      await waitOutDelay();
    }
    expect(client.getFlapping()?.closes).toBe(3);

    // This connection lasts: one heartbeat round, answered, then the rest of the minute.
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    await waitFor(() => (client as unknown as { pongReceived: boolean }).pongReceived);
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS - PING_INTERVAL_MS);
    expect(client.getState()).toBe('connected');
    expect(client.getFlapping()).toBeNull();

    // Issue #2444: the loss of the connection that lasted is tried again at once; closed again
    // within the minute, that try's connection waits step 2 of the curve, not step 5.
    await signInAndBeClosed();
    await waitOutDelay();
    await signInAndBeClosed();
    expect(delays).toEqual([...[1, 2, 3].map((n) => calculateBackoff(n, () => 0.5)), AT_ONCE, calculateBackoff(2, () => 0.5)]);
    expect(client.getFlapping()).toBeNull();
  });

  it('takes a stable window from its options: a test Tower\'s, shorter than each connection, never climbs', async () => {
    client.disconnect();
    client = newClient(100);
    client.connect();
    for (let i = 0; i < 4; i++) {
      await signInAndBeClosed();
      if (i < 3) await waitOutDelay();
    }
    // Each connection lasted, so each loss is tried again at once (issue #2444).
    expect(delays).toEqual(Array(4).fill(AT_ONCE));
    expect(client.getFlapping()).toBeNull();
  });

  it('does not count a deliberate disconnect as a flap, nor show listeners the old record', async () => {
    client.connect();
    for (let i = 0; i < 2; i++) {
      await signInAndBeClosed();
      await waitOutDelay();
    }
    await waitFor(() => client.getState() === 'connected');
    expect(client.getFlapping()?.closes).toBe(2);

    const seen: Array<unknown> = [];
    client.onStateChange((state) => { if (state === 'disconnected') seen.push(client.getFlapping()); });
    client.disconnect();
    expect(seen).toEqual([null]);
    expect(client.getFlapping()).toBeNull();
  });

  it('clears the flap record when an attempt fails before signing in; the back-off keeps climbing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client.connect();
    for (let i = 0; i < 2; i++) {
      await signInAndBeClosed();
      if (i === 0) await waitOutDelay();
    }
    expect(client.getFlapping()?.closes).toBe(2);

    // The service now refuses the sign-in: another fault, not a flap.
    server.configure({ forceError: 'internal_error' });
    await waitOutDelay();
    await waitFor(() => delays.length === 3);
    expect(client.getFlapping()).toBeNull();
    expect(delays).toEqual([1, 2, 3].map((n) => calculateBackoff(n, () => 0.5)));
  });

  /** The slow curve's delays with the jitter at its middle (Math.random is 0.5 here): 15, 30, then 60 min. */
  const SLOW = [15, 30, 60, 60].map((min) => min * 60_000 + 30_000);

  /** Be displaced by the stand-in, and wait until the slow retry is scheduled. */
  async function beDisplaced(): Promise<void> {
    const before = delays.length;
    server.closeAll(DISPLACED_CLOSE_CODE, DISPLACED_CLOSE_REASON);
    await waitFor(() => client.getState() === 'displaced' && delays.length === before + 1);
  }

  it(`retries a Tower displaced with ${DISPLACED_CLOSE_CODE} "${DISPLACED_CLOSE_REASON}" on the slow curve only, each retry displaced again`, async () => {
    const reasons: string[] = [];
    client.onStateChange((state, _prev, reason) => reasons.push(`${state}: ${reason}`));
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    const since = Date.now();

    for (let i = 0; i < SLOW.length; i++) {
      // The first close displaces the Tower; each later one displaces its retry again.
      await beDisplaced();
      expect(client.getLastFailure()).toContain('another Tower signed in with this registration');
      const signIns = server.authKeys.length;
      // Not a moment early: nothing before the delay is up.
      await vi.advanceTimersByTimeAsync(delays[i] - 1_000);
      expect(server.authKeys).toHaveLength(signIns);
      await vi.advanceTimersByTimeAsync(1_000);
      await waitFor(() => client.getState() === 'connected');
      expect(server.authKeys).toHaveLength(signIns + 1);
    }

    // 15 min, then 30, then every 60; never the 1 to 60 s curve, and never starting over.
    expect(delays).toEqual(SLOW);
    expect(client.getDisplaced()).toEqual({ since: expect.any(Number), tries: SLOW.length });
    expect(client.getDisplaced()!.since).toBeLessThanOrEqual(since + 1_000);
    // Each retry is a transition with its own reason, for the log.
    expect(reasons.filter((r) => r.startsWith('connecting: retry'))).toEqual(
      [1, 2, 3, 4].map((n) => `connecting: retry ${n} after another Tower took this registration`),
    );
  });

  it('keeps a displaced Tower on the slow curve when its retry is refused as rate limited', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await beDisplaced();

    server.configure({ forceError: 'rate_limited' });
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(delays[i]);
      await waitFor(() => delays.length === i + 2);
      // Still displaced, and the words say why this try failed.
      expect(client.getState()).toBe('displaced');
      expect(client.getLastFailure()).toBe(RATE_LIMITED_FAILURE);
    }
    // Not the rate-limit timer's 60 s, and not back to 15 min: the curve goes on.
    expect(delays).toEqual(SLOW.slice(0, 3));
    expect(client.getDisplaced()?.tries).toBe(2);
  });

  it('leaves the slow curve once a connection lasts STABLE_CONNECTION_MS', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await beDisplaced();
    await vi.advanceTimersByTimeAsync(delays[0]);
    await waitFor(() => client.getState() === 'connected');

    // The retry's connection lasts: one heartbeat round, answered, then the rest of the minute.
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    await waitFor(() => (client as unknown as { pongReceived: boolean }).pongReceived);
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS - PING_INTERVAL_MS);
    expect(client.getDisplaced()).toBeNull();

    // An ordinary close now is off the slow curve: the connection lasted, so its loss is tried
    // again at once (issue #2444).
    server.closeAll(4000, 'closed by the stand-in');
    await waitFor(() => delays.length === 2);
    expect(client.getState()).toBe('disconnected');
    expect(delays[1]).toBe(AT_ONCE);
  });

  /** Long holds in fake time: no heartbeat, or its pong timeout would end them before real sockets answer. */
  function withoutHeartbeat(): void {
    vi.spyOn(TunnelClient.prototype as unknown as { startHeartbeat: () => void }, 'startHeartbeat').mockImplementation(() => {});
  }

  it('keeps its place on the slow curve after the displaced state ends, until a connection holds DISPLACED_CURVE_HOLD_MS', async () => {
    withoutHeartbeat();
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await beDisplaced();
    await vi.advanceTimersByTimeAsync(delays[0]);
    await waitFor(() => client.getState() === 'connected');

    // Normal again after the stable minute...
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS);
    expect(client.getDisplaced()).toBeNull();
    // ...but displaced again within two hours, it goes on from its place: 30 min, not 15.
    await beDisplaced();
    expect(delays[1]).toBe(SLOW[1]);
    expect(client.getDisplaced()).toEqual({ since: expect.any(Number), tries: 1 });

    // A connection that holds two hours forgets the place: the next displacement starts at 15.
    await vi.advanceTimersByTimeAsync(delays[1]);
    await waitFor(() => client.getState() === 'connected');
    await vi.advanceTimersByTimeAsync(DISPLACED_CURVE_HOLD_MS);
    await beDisplaced();
    expect(delays[2]).toBe(SLOW[0]);
  });

  it('two live Towers on one registration take turns, settling at one swap an hour', async () => {
    withoutHeartbeat();
    // The stand-in displaces the older connection whenever another signs in, as the service does.
    server.configure({ displaceOnSignIn: true });
    const other = newClient();
    // newClient() reset `delays`; record both Towers' slow waits into one list, in order.
    const waits: string[] = [];
    for (const [name, tower] of [['A', client], ['B', other]] as const) {
      tower.onStateChange((state) => {
        if (state !== 'displaced') return;
        const at = Date.now();
        queueMicrotask(() => {
          const next = tower.getNextAttemptAt();
          if (next !== null) waits.push(`${name} ${(next - at) / 60_000} min`);
        });
      });
    }
    try {
      client.connect();
      await waitFor(() => client.getState() === 'connected');
      other.connect();
      await waitFor(() => other.getState() === 'connected' && client.getState() === 'displaced');

      for (let swap = 0; swap < 7; swap++) {
        const [waiting, holding] = client.getState() === 'displaced' ? [client, other] : [other, client];
        await vi.advanceTimersByTimeAsync(waiting.getNextAttemptAt()! - Date.now());
        await waitFor(() => waiting.getState() === 'connected' && holding.getState() === 'displaced');
      }

      // Each holds past the stable minute, yet neither starts over at 15: 15, 30, then hourly.
      expect(waits).toEqual(['A 15.5 min', 'B 15.5 min', 'A 30.5 min', 'B 30.5 min', 'A 60.5 min', 'B 60.5 min', 'A 60.5 min', 'B 60.5 min']);
    } finally {
      other.disconnect();
    }
  });

  it('drops the slow retry on a deliberate disconnect', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await beDisplaced();

    client.disconnect();
    expect(client.getState()).toBe('disconnected');
    expect(client.getDisplaced()).toBeNull();
    expect(client.getNextAttemptAt()).toBeNull();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(server.authKeys).toHaveLength(1);
  });

  it(`treats ${DISPLACED_CLOSE_CODE} with any other reason as an ordinary close`, async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');

    server.closeAll(DISPLACED_CLOSE_CODE, 'replaced');
    await waitFor(() => client.getNextAttemptAt() !== null);
    expect(client.getState()).toBe('disconnected');
    await waitOutDelay();
    await waitFor(() => client.getState() === 'connected');
    expect(server.authKeys).toHaveLength(2);
  });

  it(`ignores a ${DISPLACED_CLOSE_CODE} on a socket the client has already given up (its own reconnect displaced it)`, async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    const oldWs = (client as unknown as { ws: WebSocket }).ws;

    // A blip: the connection drops and the client reconnects by itself.
    server.disconnectAll();
    await waitFor(() => client.getNextAttemptAt() !== null);
    await waitOutDelay();
    await waitFor(() => client.getState() === 'connected');
    const currentWs = (client as unknown as { ws: WebSocket }).ws;
    expect(currentWs).not.toBe(oldWs);

    // The service displaced the older session: its close lands on the old socket.
    const changes: string[] = [];
    client.onStateChange((state) => changes.push(state));
    oldWs.emit('close', DISPLACED_CLOSE_CODE, Buffer.from(DISPLACED_CLOSE_REASON));

    expect(client.getState()).toBe('connected');
    expect((client as unknown as { ws: WebSocket }).ws).toBe(currentWs);
    expect(changes).toEqual([]);
  });
});
