/**
 * `TowerClient.notifyPerson` and `getNotifications` wire contracts (Spec 2296): `POST` and `GET
 * /api/notifications`, for `afx notify`. A refusal keeps Tower's code and words, and a Tower without the
 * routes is told from one that refused.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { TowerClient } from '../tower-client.js';

interface Call { url: string; method: string | undefined; body: unknown }

function towerAnswering(status: number, text: string): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return { ok: status < 400, status, json: async () => JSON.parse(text), text: async () => text } as unknown as Response;
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TowerClient.notifyPerson (Spec 2296)', () => {
  it('posts the request and returns what became of it', async () => {
    const result = { ok: true, id: 'n1', state: 'waiting', shown: [], targets: 0 };
    const calls = towerAnswering(200, JSON.stringify(result));
    expect(await new TowerClient().notifyPerson({ from: 'manager', item: '3f9a2c1b', text: 'Look' })).toEqual({ ok: true, result });
    expect(calls).toEqual([{ url: 'http://localhost:4100/api/notifications', method: 'POST', body: { from: 'manager', item: '3f9a2c1b', text: 'Look' } }]);
  });

  it('waits longer than Tower does for a browser, and as long as its caller asks', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    towerAnswering(200, '{}');
    await new TowerClient({ requestTimeoutMs: 100 }).notifyPerson({ from: 'person', text: 'Look' });
    await new TowerClient({ requestTimeoutMs: 60_000 }).notifyPerson({ from: 'person', text: 'Look' });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([20_000, 60_000]);
  });

  it("a refusal keeps Tower's code, words and time", async () => {
    towerAnswering(429, JSON.stringify({ ok: false, code: 'rate-limited', message: 'At most 10.', retryAt: '2026-12-14T18:10:00.000Z' }));
    expect(await new TowerClient().notifyPerson({ from: 'manager', text: 'Look' })).toEqual({
      ok: false, error: 'At most 10.', code: 'rate-limited', retryAt: '2026-12-14T18:10:00.000Z',
    });
  });

  it('an older Tower, which has no such route, is told from one that refused', async () => {
    towerAnswering(404, 'Not found');
    expect(await new TowerClient().notifyPerson({ from: 'manager', text: 'Look' })).toEqual({ ok: false, error: 'Not found', unknownRoute: true });
  });
});

describe('TowerClient.getNotifications (Spec 2296)', () => {
  it('reads the route and returns its answer', async () => {
    const notifications = { targets: [], recent: [], remaining: { tenMinutes: 10, day: 100 } };
    const calls = towerAnswering(200, JSON.stringify(notifications));
    expect(await new TowerClient().getNotifications()).toEqual({ ok: true, notifications });
    expect(calls).toEqual([{ url: 'http://localhost:4100/api/notifications', method: undefined, body: undefined }]);
  });

  it('a failure is a failure, not an empty list', async () => {
    towerAnswering(500, JSON.stringify({ error: 'the tables could not be read' }));
    expect(await new TowerClient().getNotifications()).toEqual({ ok: false, error: 'the tables could not be read' });
  });
});
