/**
 * Spec 2041 (plan phase 4): `afx status` shows the Machine Manager under the Tower, with its
 * reason; for *not ready* the reason carries the remedy, `afx manager attach`. `--json` carries
 * its state as `machineManager`, null when Tower is down or predates it.
 *
 * In-process, because `afx status` always asks the Tower on 4100: an e2e test would read the
 * live one. Mocking harness mirrors bugfix-1901-status-json.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MachineManagerState } from '@cluesmith/codev-types';

const mockProbe = vi.fn();
const mockGetMachineManager = vi.fn();
const kv = vi.fn();
const info = vi.fn();

vi.mock('../utils/config.js', () => ({
  getConfig: vi.fn(() => ({ workspaceRoot: '/fake/workspace' })),
}));
vi.mock('../state.js', () => ({
  loadState: () => ({ architect: null, architects: [], builders: [], utils: [], annotations: [] }),
}));
vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    probeHealth: (...a: unknown[]) => mockProbe(...a),
    getHealth: async () => ({ status: 'healthy', uptime: 1, activeWorkspaces: 0, memoryUsage: 0 }),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: async () => null,
    getOverview: async () => null,
    getMachineManager: (...a: unknown[]) => mockGetMachineManager(...a),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));
vi.mock('../../lib/config.js', () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), blank: vi.fn(), row: vi.fn(),
    kv: (...a: unknown[]) => kv(...a),
    info: (...a: unknown[]) => info(...a),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(msg);
  }),
}));

import { status } from '../commands/status.js';

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (value: unknown) => String(value).replace(ANSI, '');

function machineManager(overrides: Partial<MachineManagerState>): MachineManagerState {
  return {
    state: 'running',
    harness: 'claude',
    reason: null,
    readinessKnown: true,
    address: 'manager',
    since: '2026-12-02T00:00:00.000Z',
    terminalId: 'mm-terminal',
    ...overrides,
  };
}

/** The Machine Manager line and the line after it, as `afx status` printed them. */
async function machineManagerLines(): Promise<{ line: string | null; reason: string | null }> {
  await status({});
  const call = kv.mock.calls.find(([key]) => key === '  Machine Manager');
  const reasonCall = info.mock.calls.find(([text]) => String(text).startsWith('    '));
  return { line: call ? plain(call[1]) : null, reason: reasonCall ? String(reasonCall[0]).trim() : null };
}

describe('Spec 2041 — `afx status` shows the Machine Manager under the Tower', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockProbe.mockReset().mockResolvedValue({ state: 'running' });
    mockGetMachineManager.mockReset();
    kv.mockReset();
    info.mockReset();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('running: its harness, and no reason line', async () => {
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager({}) });
    expect(await machineManagerLines()).toEqual({ line: 'running (claude)', reason: null });
  });

  it('not ready: the reason, which carries the remedy', async () => {
    const reason = 'it has not reached its ready prompt within 45 s of starting; its terminal is often showing the harness\'s folder-trust or sign-in prompt. Run `afx manager attach` to answer it';
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager({ state: 'not-ready', reason }) });
    const lines = await machineManagerLines();
    expect(lines.line).toBe('not ready (claude)');
    expect(lines.reason).toBe(reason);
    expect(lines.reason).toContain('afx manager attach');
  });

  it('readiness unknown: running, readiness not known, and why', async () => {
    const reason = "readiness cannot be read for this harness: the render gate's classifier finds its composer but not where the composer ends (no-region-end)";
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager({ harness: 'codex', readinessKnown: false, reason }) });
    expect(await machineManagerLines()).toEqual({ line: 'running (codex; readiness not known)', reason });
  });

  it('off: the reason says how it was turned off', async () => {
    const reason = 'turned off in ~/.codev/config.json (machineManager.enabled: false)';
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager({ state: 'off', harness: null, terminalId: null, reason }) });
    expect(await machineManagerLines()).toEqual({ line: 'off', reason });
  });

  it('a Tower from before the Machine Manager: no line', async () => {
    mockGetMachineManager.mockResolvedValue({ ok: false, error: 'Tower answered 404', unknownRoute: true });
    expect(await machineManagerLines()).toEqual({ line: null, reason: null });
  });

  it('--json carries the state as machineManager; null when Tower is down', async () => {
    const mm = machineManager({ state: 'not-ready', reason: 'why' });
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: mm });
    await status({ json: true });
    expect(JSON.parse(String(logSpy.mock.calls[0][0])).machineManager).toEqual(mm);

    logSpy.mockClear();
    mockProbe.mockResolvedValue({ state: 'not-running' });
    await status({ json: true });
    expect(JSON.parse(String(logSpy.mock.calls[0][0])).machineManager).toBeNull();
    expect(mockGetMachineManager).toHaveBeenCalledTimes(1);
  });
});
