/**
 * The Status view after #2036: the Codev CLI row and the Tower connection row only. The tunnel
 * and cron rows were removed by owner decision (`afx tower status`, `afx cron list`), so the view
 * makes no Tower request and does not subscribe to Tower's SSE stream.
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void) => { this.listeners.push(listener); return { dispose() {} }; };
    fire = vi.fn((e: T) => { this.listeners.forEach((l) => l(e)); });
  }
  class TreeItem {
    iconPath?: { id: string };
    contextValue?: string;
    tooltip?: string;
    constructor(public label: string) {}
  }
  return {
    EventEmitter: FakeEventEmitter,
    TreeItem,
    ThemeIcon: class { constructor(public id: string, public color?: unknown) {} },
    ThemeColor: class { constructor(public id: string) {} },
  };
});

vi.mock('../preflight/preflight.js', () => ({
  getPreflightState: () => ({ status: 'ok', cliVersion: '3.3.8', towerStatus: 'current', runningVersion: '3.3.8' }),
  onPreflightChange: () => ({ dispose() {} }),
}));

const { StatusProvider } = await import('../views/status.js');

function connection(state: string) {
  const getClient = vi.fn(() => ({ getTunnelStatus: vi.fn(), request: vi.fn() }));
  const onSSEEvent = vi.fn(() => ({ dispose() {} }));
  const cm = {
    getState: () => state,
    getClient,
    onStateChange: () => ({ dispose() {} }),
    onSSEEvent,
  } as unknown as import('../connection-manager.js').ConnectionManager;
  return { cm, getClient, onSSEEvent };
}

describe('StatusProvider', () => {
  for (const state of ['connected', 'disconnected']) {
    it(`renders only the CLI and Tower rows, ${state}, with no Tower request`, () => {
      const { cm, getClient, onSSEEvent } = connection(state);
      const provider = new StatusProvider(cm);
      const rows = provider.getChildren();
      expect(rows.map(r => r.label)).toEqual(['Codev CLI: 3.3.8', `Tower: ${state}`]);
      expect(rows.some(r => /Tunnel|Cron/.test(String(r.label)))).toBe(false);
      expect(getClient).not.toHaveBeenCalled();
      expect(onSSEEvent).not.toHaveBeenCalled();
    });
  }
});
