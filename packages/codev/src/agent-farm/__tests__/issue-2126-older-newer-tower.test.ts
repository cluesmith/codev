/**
 * Issue #2126: a client and a Tower on either side of the rename (Codev 4.0.0's Site Manager, 4.0.1's
 * Machine Manager) never answer under both names; each refusal says which side is older and to update
 * it.
 *
 * - An older Tower has no `/api/machine` or `/api/machine-manager` (a 404 with no error code): `afx
 *   machine` and `afx manager` say this Tower is older, naming the route's 4.0.0 name.
 * - A newer Tower answers the 4.0.0 routes 410 `RENAMED` (tower-routes.test.ts holds each route). A
 *   4.0.0 client reads that answer with the same failure path this client has, so the message it
 *   prints is the one checked here: this Tower is newer, and the route's new name.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { TowerClient } from '@cluesmith/codev-sdk/tower-client';

afterEach(() => {
  vi.doUnmock('../lib/tower-client.js');
  vi.resetModules();
});

/** A transport that answers every request with `status` and `body`, recording the paths asked. */
function answering(status: number, body: unknown): { fetchFn: typeof fetch; paths: string[] } {
  const paths: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    paths.push(new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetchFn, paths };
}

/** Run `run` with the commands' Tower client replaced by `client`. */
async function withClient<T>(client: TowerClient, run: () => Promise<T>): Promise<T> {
  vi.resetModules();
  vi.doMock('../lib/tower-client.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
    getTowerClient: () => client,
  }));
  return run();
}

describe('Issue #2126: an older Tower', () => {
  it('afx machine asks /api/machine and says this Tower is older, and what 4.0.0 called the route', async () => {
    const tower = answering(404, 'Not found');
    const client = new TowerClient({ port: 1, fetchFn: tower.fetchFn });
    await withClient(client, async () => {
      const { machineStatus } = await import('../commands/machine.js');
      await expect(machineStatus()).rejects.toThrow(
        'this Tower is older: its Codev has no /api/machine (4.0.0 named it /api/site). Update it, then restart Tower',
      );
    });
    expect(tower.paths).toEqual(['/api/machine']);
  });

  it('afx manager asks /api/machine-manager and says this Tower is older', async () => {
    const tower = answering(404, 'Not found');
    const client = new TowerClient({ port: 1, fetchFn: tower.fetchFn });
    await withClient(client, async () => {
      const { managerStatus } = await import('../commands/manager.js');
      await expect(managerStatus()).rejects.toThrow(
        'this Tower is older: its Codev has no /api/machine-manager (4.0.0 named it /api/site-manager; earlier versions have no Machine Manager)',
      );
    });
    expect(tower.paths).toEqual(['/api/machine-manager']);
  });
});

describe('Issue #2126: a newer Tower', () => {
  const renamed = {
    error: 'RENAMED',
    message: 'this Tower is newer (Codev 4.0.1): the Site Manager is now the Machine Manager, and /api/site is /api/machine. Update the Codev that asked, and run it again',
  };

  it('its RENAMED refusal is read as a refusal with its message, not as an unknown route', async () => {
    const client = new TowerClient({ port: 1, fetchFn: answering(410, renamed).fetchFn });
    const result = await client.getMachineStatus();
    expect(result).toEqual({ ok: false, error: `${renamed.message} (RENAMED)` });
  });

  it('so the command prints that message (as 4.0.0, reading the same answer, does)', async () => {
    const client = new TowerClient({ port: 1, fetchFn: answering(410, renamed).fetchFn });
    await withClient(client, async () => {
      const { machineStatus } = await import('../commands/machine.js');
      await expect(machineStatus()).rejects.toThrow(`Tower refused: ${renamed.message} (RENAMED)`);
    });
  });
});
