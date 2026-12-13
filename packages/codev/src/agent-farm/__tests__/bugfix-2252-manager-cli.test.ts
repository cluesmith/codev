/**
 * Issue #2252: `afx manager start|restart --new-conversation`, the way on when the Machine Manager's
 * conversation is held by another process. The command asks Tower for a start in a new conversation
 * and says so; a refused start prints Tower's reason, which names the command. Tower is a stub.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const tower = vi.hoisted(() => ({ machineManagerAction: vi.fn() }));
const said = vi.hoisted(() => [] as string[]);

vi.mock('../lib/tower-client.js', () => ({ getTowerClient: () => tower }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    info: (message: string) => said.push(`info ${message}`),
    success: (message: string) => said.push(`success ${message}`),
    warn: (message: string) => said.push(`warn ${message}`),
    kv: (key: string, value: string) => said.push(`kv ${key} ${value}`),
  },
}));

const { managerControl } = await import('../commands/manager.js');

const state = (name: string, reason: string | null = null) => ({
  state: name, harness: 'claude', reason, firstRunScreen: null, signInNotChecked: null, readinessKnown: true,
  address: 'manager', since: '2026-12-13T00:00:00.000Z', terminalId: name === 'failed' ? null : 'mm-terminal',
});

beforeEach(() => {
  tower.machineManagerAction.mockReset();
  said.length = 0;
});

describe('afx manager --new-conversation (Issue #2252)', () => {
  it('start asks Tower for a new conversation and says it started in one', async () => {
    tower.machineManagerAction.mockResolvedValue({ ok: true, result: { action: 'start', changed: true, machineManager: state('starting') } });

    await managerControl('start', { newConversation: true });

    expect(tower.machineManagerAction).toHaveBeenCalledWith('start', { newConversation: true });
    expect(said[0]).toBe('success Machine Manager started in a new conversation: starting (claude)');
  });

  it('restart asks for one too; without the flag, neither asks', async () => {
    tower.machineManagerAction.mockResolvedValue({ ok: true, result: { action: 'restart', changed: true, machineManager: state('running') } });

    await managerControl('restart', { newConversation: true });
    await managerControl('restart');

    expect(tower.machineManagerAction.mock.calls).toEqual([['restart', { newConversation: true }], ['restart', {}]]);
  });

  it('a start on a live one changes nothing, and says only a restart starts a new conversation', async () => {
    tower.machineManagerAction.mockResolvedValue({ ok: true, result: { action: 'start', changed: false, machineManager: state('running') } });

    await managerControl('start', { newConversation: true });

    expect(said).toEqual([
      'info Machine Manager is already live: running (claude)',
      'info   It keeps its conversation; `afx manager restart --new-conversation` starts it in a new one',
    ]);
  });

  it('a start refused for a held conversation fails with the reason, which names the way on', async () => {
    const reason = 'its conversation is open in pid 4242 (claude --resume 1a2b3c4d…), so it was kept and not started. End that process, or run `afx manager start --new-conversation`';
    tower.machineManagerAction.mockResolvedValue({ ok: true, result: { action: 'start', changed: false, machineManager: state('failed', reason) } });

    await expect(managerControl('start')).rejects.toThrow(`Machine Manager did not start: failed (claude): ${reason}`);
  });
});
