/**
 * Issue #2193, end to end: a Tower that stops cleanly closes its cloud connection with a close
 * frame (1001, going away) and waits for it before it exits, so a restart a moment later signs in
 * after the service has seen the old connection close, never while the service still holds it.
 * Before the fix the stop terminated the socket: the service saw 1006 at best, with nothing to
 * order it before the next sign-in.
 *
 * Built Towers on the stand-in relay over loopback (the two-Tower harness; only Tower a is
 * restarted). Each restart is a stop and an immediate start on the same port, directories and
 * registration, through each way a Tower is stopped cleanly: `POST /api/shutdown` (what
 * `afx tower stop` sends on Windows, and works everywhere) and, off Windows, SIGTERM (what it
 * sends there; on Windows a signal ends a process without its handlers).
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/bugfix-2193-tunnel-close-on-restart.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTwoTowers, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import type { StandInTunnelEvent } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';

/** How many restarts each way: the order must hold in every one. */
const RUNS = 3;

describe('issue #2193: a clean stop closes the tunnel before the next sign-in', () => {
  let towers: TwoTowers;

  beforeAll(async () => {
    towers = await startTwoTowers();
  }, 120_000);

  afterAll(async () => {
    const report = await towers?.stop();
    expect(report?.processes).toEqual([]);
  }, 120_000);

  /** A Tower's tunnel sessions as the stand-in saw them, in order, from event `from` on. */
  function eventsOf(tower: HarnessTower, from = 0): string[] {
    return towers.relay.tunnelEvents
      .slice(from)
      .filter((event: StandInTunnelEvent) => event.towerId === tower.towerId)
      .map((event) => (event.kind === 'sign-in' ? `sign-in ${event.seq}` : `close ${event.seq} ${event.code} ${event.reason}`));
  }

  /** `POST /api/shutdown`, as `afx tower stop` sends on Windows; resolves once the process has exited. */
  async function stopByRequest(tower: HarnessTower): Promise<void> {
    const process = tower.handle!.process;
    const exited = new Promise<void>((resolve) => process.once('exit', () => resolve()));
    expect((await tower.fetch('/api/shutdown', { method: 'POST' })).status).toBe(202);
    await exited;
    await tower.stop();
  }

  /** Stop Tower a `RUNS` times, starting it at once each time; the old session must close with 1001 first, every time. */
  async function restartEachTime(stop: (tower: HarnessTower) => Promise<void>): Promise<void> {
    const { a, relay } = towers;
    for (let run = 0; run < RUNS; run++) {
      const old = relay.session(a.towerId);
      expect(old, `run ${run + 1}: Tower a has a session before its stop`).not.toBeNull();
      const from = relay.tunnelEvents.length;

      await stop(a);
      await a.start();
      await a.waitForTunnel();

      expect(eventsOf(a, from), `run ${run + 1}`).toEqual([`close ${old!.seq} 1001 going away`, expect.stringMatching(/^sign-in \d+$/)]);
    }
  }

  it(`POST /api/shutdown: the stand-in sees 1001 before the next sign-in, ${RUNS} runs in ${RUNS}`, async () => {
    await restartEachTime(stopByRequest);
  }, 180_000);

  it.skipIf(process.platform === 'win32')(`SIGTERM: the stand-in sees 1001 before the next sign-in, ${RUNS} runs in ${RUNS}`, async () => {
    await restartEachTime((tower) => tower.stop());
  }, 180_000);

  it('Tower b, never stopped, kept its one session throughout', async () => {
    expect(await waitFor(async () => towers.relay.session(towers.b.towerId) !== null, 5_000)).toBe(true);
    expect(eventsOf(towers.b)).toEqual([expect.stringMatching(/^sign-in \d+$/)]);
  });
});
