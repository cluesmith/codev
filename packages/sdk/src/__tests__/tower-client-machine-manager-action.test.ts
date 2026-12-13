/**
 * `TowerClient.machineManagerAction` wire contract, with the choice of a new conversation
 * (Issue #2252): `afx manager start --new-conversation` travels CLI → TowerClient → HTTP → Tower
 * as `?conversation=new` on the start or restart route, and never on a stop.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { TowerClient } from '../tower-client.js';

function towerAnswering(payload: unknown): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(String(url));
      const text = JSON.stringify(payload);
      return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text } as unknown as Response;
    }),
  );
  return urls;
}

const ANSWER = { action: 'start', changed: true, machineManager: { state: 'starting' } };

describe('TowerClient.machineManagerAction (Issue #2252)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a start or restart in a new conversation asks with ?conversation=new', async () => {
    const urls = towerAnswering(ANSWER);
    await new TowerClient().machineManagerAction('start', { newConversation: true });
    await new TowerClient().machineManagerAction('restart', { newConversation: true });
    expect(urls).toEqual([
      'http://localhost:4100/api/machine-manager/start?conversation=new',
      'http://localhost:4100/api/machine-manager/restart?conversation=new',
    ]);
  });

  it('without the choice, and on a stop, the route is as before', async () => {
    const urls = towerAnswering(ANSWER);
    await new TowerClient().machineManagerAction('start');
    await new TowerClient().machineManagerAction('stop', { newConversation: true });
    expect(urls).toEqual([
      'http://localhost:4100/api/machine-manager/start',
      'http://localhost:4100/api/machine-manager/stop',
    ]);
  });
});
