/**
 * Issue #2193: `afx tower connect --retry`, through the real command tree. A registered Tower had
 * no command to try its cloud connection again at once: `afx tower connect` asked to re-register
 * and did nothing without a yes. `--retry` asks the running Tower to retry the registration it has
 * (the body-less `POST /api/tunnel/connect`), never registers or asks anything, and says plainly
 * when there is no registration to retry and how the try ended.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { retryTunnel, getTowerClient, readCloudConfig } = vi.hoisted(() => ({
  retryTunnel: vi.fn(),
  getTowerClient: vi.fn(),
  readCloudConfig: vi.fn(),
}));

vi.mock('../commands/tower-cloud.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/tower-cloud.js')>()),
  towerRegister: vi.fn(async () => 0),
}));

vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  getTowerClient,
}));

vi.mock('../lib/cloud-config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/cloud-config.js')>()),
  readCloudConfig,
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(),
    header: vi.fn(), kv: vi.fn(), blank: vi.fn(), debug: vi.fn(),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(msg);
  }),
}));

import { towerRegister } from '../commands/tower-cloud.js';
import { logger } from '../utils/logger.js';
import { runAgentFarm } from '../cli.js';

const REGISTRATION = { tower_id: 'tw-1', tower_name: 'scratch-2193', api_key: 'ctk_x', server_url: 'http://127.0.0.1:9' };

describe('Issue #2193: afx tower connect --retry', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('__exit__'); }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    getTowerClient.mockReturnValue({ retryTunnel });
    readCloudConfig.mockReturnValue(REGISTRATION);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Run `afx tower connect --retry …`; returns its exit status. */
  async function retry(...flags: string[]): Promise<number> {
    await expect(runAgentFarm(['tower', 'connect', '--retry', ...flags])).rejects.toThrow('__exit__');
    return exit.mock.calls[0][0] as number;
  }

  const printed = (fn: unknown) => vi.mocked(fn as (m: string) => void).mock.calls.map((c) => String(c[0]));

  it('asks the running Tower to try again, never registers, and says it connected', async () => {
    retryTunnel.mockResolvedValue({ ok: true, status: 200, data: { success: true, tried: true, state: 'connected' } });
    expect(await retry('-p', '4317')).toBe(0);
    expect(getTowerClient).toHaveBeenCalledWith(4317);
    expect(retryTunnel).toHaveBeenCalledTimes(1);
    expect(towerRegister).not.toHaveBeenCalled();
    expect(printed(logger.success)).toEqual(['Connected to Codev Cloud.']);
  });

  it('says so when the Tower was connected already', async () => {
    retryTunnel.mockResolvedValue({ ok: true, status: 200, data: { success: true, tried: false, state: 'connected' } });
    expect(await retry()).toBe(0);
    expect(printed(logger.success)).toEqual(['Already connected to Codev Cloud.']);
  });

  it('says why it is still not connected, the remedy and the next attempt, and exits 1', async () => {
    const nextAttemptAt = '2026-12-10T09:20:00.000Z';
    retryTunnel.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        success: true,
        tried: true,
        state: 'disconnected',
        lastFailure: 'auth rejected: rate_limited',
        notice: "The service is refusing this Tower's sign-ins for now (rate limited).",
        nextAttemptAt,
      },
    });
    expect(await retry()).toBe(1);
    expect(printed(logger.warn)).toEqual([
      'Not connected to Codev Cloud: auth rejected: rate_limited.',
      "The service is refusing this Tower's sign-ins for now (rate limited).",
    ]);
    expect(vi.mocked(logger.kv).mock.calls).toEqual([['Next attempt', new Date(nextAttemptAt).toLocaleTimeString()]]);
  });

  it('says plainly that the Tower is not registered, and asks the Tower nothing', async () => {
    readCloudConfig.mockReturnValue(null);
    expect(await retry()).toBe(1);
    expect(printed(logger.error)[0]).toMatch(/^This Tower is not registered with Codev Cloud, so there is no connection to try again\. Run 'afx tower connect'/);
    expect(retryTunnel).not.toHaveBeenCalled();
    expect(towerRegister).not.toHaveBeenCalled();
  });

  it('says the registration was deregistered, and asks the Tower nothing', async () => {
    readCloudConfig.mockReturnValue({ ...REGISTRATION, deregistered_at: '2026-12-10T08:00:00.000Z' });
    expect(await retry()).toBe(1);
    expect(printed(logger.error)[0]).toContain('Codev Cloud no longer knows this Tower (deregistered 2026-12-10T08:00:00.000Z)');
    expect(retryTunnel).not.toHaveBeenCalled();
  });

  it('says no Tower answered when none runs', async () => {
    retryTunnel.mockResolvedValue({ ok: false, status: 0, error: 'Tower not running', connectionRefused: true });
    expect(await retry()).toBe(1);
    expect(printed(logger.error)[0]).toBe("No Tower answered (Tower not running). A Tower connects with its registration when it starts: 'afx tower start'.");
  });

  it('says the Tower did not answer in time, apart from no Tower at all', async () => {
    retryTunnel.mockResolvedValue({ ok: false, status: 0, error: 'Request timeout' });
    expect(await retry()).toBe(1);
    expect(printed(logger.error)[0]).toBe("The Tower did not answer in time (Request timeout); 'afx tower status' shows how its connection stands.");
  });

  it("gives the Tower's own refusal", async () => {
    retryTunnel.mockResolvedValue({ ok: false, status: 400, error: "Not registered. Run 'afx tower connect' or use the Connect button in the Tower UI." });
    expect(await retry()).toBe(1);
    expect(printed(logger.error)[0]).toBe("Not registered. Run 'afx tower connect' or use the Connect button in the Tower UI.");
  });

  it('is refused with any flag of a registration or a sign-in, before anything runs', async () => {
    for (const flags of [['--reauth'], ['--headless'], ['--no-headless'], ['--allow-coordinator', '--a-human-explicitly-approved-this'], ['--deny-coordinator']]) {
      exit.mockClear();
      await expect(runAgentFarm(['tower', 'connect', '--retry', ...flags]), flags.join(' ')).rejects.toThrow('__exit__');
      expect(exit, flags.join(' ')).not.toHaveBeenCalledWith(0);
    }
    expect(retryTunnel).not.toHaveBeenCalled();
    expect(towerRegister).not.toHaveBeenCalled();
  });
});
