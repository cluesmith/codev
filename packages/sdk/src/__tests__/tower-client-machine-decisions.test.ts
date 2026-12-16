/**
 * `TowerClient.getMachineDecisions` wire contract: `GET /api/machine/decisions`, every running workspace's
 * Attention, for `afx machine attention` (Spec 2296). A Tower without the route is told from one that refused.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { TowerClient } from '../tower-client.js';

function towerAnswering(status: number, payload: unknown): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(String(url));
      const text = JSON.stringify(payload);
      return { ok: status < 400, status, json: async () => JSON.parse(text), text: async () => text } as unknown as Response;
    }),
  );
  return urls;
}

describe('TowerClient.getMachineDecisions (Spec 2296)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the route and returns its report', async () => {
    const report = { generatedAt: 1, workspaces: [] };
    const urls = towerAnswering(200, report);
    expect(await new TowerClient().getMachineDecisions()).toEqual({ ok: true, report });
    expect(urls).toEqual(['http://localhost:4100/api/machine/decisions']);
  });

  it('a refusal is a failure with its words', async () => {
    towerAnswering(500, { error: 'its requests could not be read' });
    expect(await new TowerClient().getMachineDecisions()).toEqual({ ok: false, error: expect.stringContaining('its requests could not be read') });
  });
});
