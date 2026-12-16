/**
 * Tests for tower cloud CLI flows (Spec 0097 Phase 5)
 *
 * Tests the actual towerRegister and towerDeregister functions
 * with mocked readline, browser, and HTTP interactions.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';

// Redirect homedir to temp dir. The vitest harness also pins
// CODEV_AGENT_FARM_DIR into its per-run sandbox (#1597), and core's
// AGENT_FARM_DIR reads that env var BEFORE consulting homedir — so the
// homedir mock alone no longer redirects it. Re-pin the env to this suite's
// dir before the module graph evaluates; afterAll restores the harness value.
const { TEST_DIR, PREV_AGENT_FARM_DIR_ENV } = vi.hoisted(() => {
  const { resolve } = require('node:path');
  const { tmpdir } = require('node:os');
  const { randomBytes } = require('node:crypto');
  const testDir = resolve(tmpdir(), `tower-cli-test-${randomBytes(4).toString('hex')}`);
  const prevEnv = process.env.CODEV_AGENT_FARM_DIR;
  process.env.CODEV_AGENT_FARM_DIR = resolve(testDir, '.agent-farm');
  return { TEST_DIR: testDir, PREV_AGENT_FARM_DIR_ENV: prevEnv };
});

afterAll(() => {
  if (PREV_AGENT_FARM_DIR_ENV === undefined) {
    delete process.env.CODEV_AGENT_FARM_DIR;
  } else {
    process.env.CODEV_AGENT_FARM_DIR = PREV_AGENT_FARM_DIR_ENV;
  }
});

// Queue of answers for readline prompts (shifted one at a time)
const readlineAnswers = vi.hoisted(() => [] as string[]);

vi.mock('node:os', async () => {
  const actual = await vi.importActual('node:os');
  return { ...actual, homedir: () => TEST_DIR };
});

vi.mock('node:readline', () => ({
  createInterface: vi.fn(() => ({
    question: vi.fn((_q: string, cb: (answer: string) => void) => {
      cb(readlineAnswers.shift() || '');
    }),
    close: vi.fn(),
    on: vi.fn(),
  })),
}));

// Mock openBrowser to trigger the callback server with a token
vi.mock('../utils/shell.js', () => ({
  openBrowser: vi.fn(async (url: string) => {
    const urlObj = new URL(url);
    const callbackUrl = urlObj.searchParams.get('callback');
    if (callbackUrl) {
      // Delay so waitForToken is called before the callback arrives
      setTimeout(() => {
        const nodeHttp = require('node:http');
        nodeHttp.get(`${callbackUrl}?token=mock-browser-token`);
      }, 50);
    }
  }),
}));

// Mock logger to suppress output; fatal throws instead of process.exit
vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    header: vi.fn(),
    kv: vi.fn(),
    blank: vi.fn(),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(`FATAL: ${msg}`);
  }),
}));

import { towerRegister, towerDeregister, towerCloudStatus, renderTimeReporting, connectServerUrl } from '../commands/tower-cloud.js';
import type { ConsentClient } from '../commands/coordinator-consent.js';
import type { PeerCoordinatorAnswerResponse, PeerCoordinatorResponse } from '@cluesmith/codev-types';
import { logger } from '../utils/logger.js';

/**
 * #1515: both commands signal the running Tower daemon, and with no port they
 * signal the *default* one — the developer's live Tower. That is how this file
 * repeatedly deregistered a real Tower from Codev Cloud and dropped its tunnel.
 * Nothing listens here, so the signal fails harmlessly.
 */
const UNUSED_TOWER_PORT = 14099;
import {
  readCloudConfig,
  writeCloudConfig,
  deleteCloudConfig,
  type CloudConfig,
} from '../lib/cloud-config.js';
import { openBrowser } from '../utils/shell.js';

describe('tower cloud CLI flows (Phase 5)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    readlineAnswers.length = 0;
    vi.mocked(openBrowser).mockClear();
    for (const fn of Object.values(logger)) vi.mocked(fn).mockClear();
    // A desktop, wherever the suite runs: over SSH or on a display-less Linux
    // runner, `afx tower connect` would pick device sign-in (Issue #2108).
    vi.stubEnv('DISPLAY', ':0');
    vi.stubEnv('SSH_CONNECTION', '');
    vi.stubEnv('SSH_TTY', '');

    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : String(input);

      if (url.includes('/api/towers/register/redeem')) {
        return new Response(
          JSON.stringify({ towerId: 'tower-mock-id', apiKey: 'ctk_MockApiKey123' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Default: return 200 (signal tower, deregister DELETE, etc.)
      return new Response(null, { status: 200 });
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  describe('towerRegister', () => {
    it('registers a new tower via browser callback flow', async () => {
      readlineAnswers.push('my-test-tower'); // tower name prompt

      await towerRegister({ port: UNUSED_TOWER_PORT });

      const config = readCloudConfig();
      expect(config).not.toBeNull();
      expect(config!.tower_id).toBe('tower-mock-id');
      expect(config!.api_key).toBe('ctk_MockApiKey123');
      expect(config!.tower_name).toBe('my-test-tower');
      expect(config!.server_url).toBe('https://cloud.codevos.ai');

      expect(openBrowser).toHaveBeenCalledWith(
        expect.stringContaining('/towers/register?callback='),
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/towers/register/redeem'),
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('prompts for re-registration when already registered', async () => {
      writeCloudConfig({
        tower_id: 'old-id',
        tower_name: 'old-tower',
        api_key: 'ctk_OldKey',
        server_url: 'https://codevos.ai',
      });

      readlineAnswers.push('y', 'new-tower'); // confirm + tower name

      await towerRegister({ port: UNUSED_TOWER_PORT });

      const config = readCloudConfig();
      expect(config!.tower_id).toBe('tower-mock-id');
      expect(config!.tower_name).toBe('new-tower');
      expect(config!.api_key).toBe('ctk_MockApiKey123');
    });

    it('cancels when user declines re-registration', async () => {
      writeCloudConfig({
        tower_id: 'old-id',
        tower_name: 'old-tower',
        api_key: 'ctk_OldKey',
        server_url: 'https://codevos.ai',
      });

      readlineAnswers.push('n'); // decline

      await towerRegister({ port: UNUSED_TOWER_PORT });

      const config = readCloudConfig();
      expect(config!.tower_id).toBe('old-id'); // unchanged
      expect(openBrowser).not.toHaveBeenCalled();
    });

    it('uses --service URL for registration and browser flow', async () => {
      readlineAnswers.push('staging-tower'); // tower name prompt

      await towerRegister({ serviceUrl: 'https://staging.codevos.ai', port: UNUSED_TOWER_PORT });

      const config = readCloudConfig();
      expect(config).not.toBeNull();
      expect(config!.server_url).toBe('https://staging.codevos.ai');
      expect(config!.tower_name).toBe('staging-tower');

      // Browser should open on the custom service URL
      expect(openBrowser).toHaveBeenCalledWith(
        expect.stringContaining('https://staging.codevos.ai/towers/register?callback='),
      );

      // Token redemption should go to the custom service URL
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('https://staging.codevos.ai/api/towers/register/redeem'),
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('preserves tower name on --reauth', async () => {
      writeCloudConfig({
        tower_id: 'existing-id',
        tower_name: 'keep-this-name',
        api_key: 'ctk_OldKey',
        server_url: 'https://codevos.ai',
      });

      // No readline answers — reauth skips confirmation and name prompt

      await towerRegister({ reauth: true, port: UNUSED_TOWER_PORT });

      const config = readCloudConfig();
      expect(config!.tower_name).toBe('keep-this-name');
      expect(config!.api_key).toBe('ctk_MockApiKey123');
      expect(config!.tower_id).toBe('tower-mock-id');

      expect(openBrowser).toHaveBeenCalledWith(
        expect.stringContaining('reauth=true'),
      );
    });
  });

  describe("the account's coordinator at connect (Spec 2125, Spec 2402)", () => {

    it('connectServerUrl: a trailing slash dropped, plain http kept only on loopback', () => {
      expect(connectServerUrl('https://cloud.example/')).toBe('https://cloud.example');
      expect(connectServerUrl('http://cloud.example//')).toBe('https://cloud.example');
      for (const loopback of ['http://localhost:8080', 'http://127.0.0.1:4500', 'http://127.9.0.1', 'http://[::1]:4500']) {
        expect(connectServerUrl(`${loopback}/`), loopback).toBe(loopback);
      }
      // A host that only begins with "localhost" is not this machine.
      expect(connectServerUrl('http://localhost.example')).toBe('https://localhost.example');
    });

    const REGISTERED = { serverUrl: 'https://cloud.example', towerId: 'tower-mock-id' };
    /** The running Tower's coordinator state under the registration just written. */
    function towerState(overrides: Partial<PeerCoordinatorResponse> = {}): PeerCoordinatorResponse {
      return {
        coordinator: { state: 'named', towerId: 'T-MBP', name: 'mbp' },
        listedAt: 1,
        registration: REGISTERED,
        towerName: 'my-test-tower',
        remoteMessaging: 'on',
        access: { why: 'connecting', since: null },
        may: { message: 'every architect here', read: true, readDecisions: false },
        maySentence: 'may message every architect here and read this Tower',
        sentence: null,
        ...overrides,
      } as PeerCoordinatorResponse;
    }
    /** A running Tower that records each answer call, and fails it when `answer` is a failure. */
    function runningTower(answer: 'ok' | 'fail' = 'ok') {
      const requests: unknown[] = [];
      const client: ConsentClient = {
        getPeerCoordinator: async () => ({ ok: true, result: towerState() }),
        answerPeerCoordinator: async (request) => {
          requests.push(request);
          if (answer === 'fail') return { ok: false, status: 500, error: 'stop here' };
          const result: PeerCoordinatorAnswerResponse = {
            answer: 'deny',
            changes: [],
            removed: [],
            releasedWaiting: 0,
            coordinator: towerState({
              access: { why: 'denied', since: 1 },
              may: { message: null, read: false, readDecisions: false },
              maySentence: 'may not message or read this Tower',
            }),
          };
          return { ok: true, status: 200, result };
        },
      };
      return { client, requests };
    }
    const quickClock = { now: () => 0, sleep: async () => {} };

    it('Spec 2402: --deny-coordinator with Tower not running here is refused before signing in', async () => {
      const notRunning: ConsentClient = {
        getPeerCoordinator: async () => ({ ok: false, status: 0, error: 'connect ECONNREFUSED', notRunning: true }),
        answerPeerCoordinator: async () => {
          throw new Error('nothing should be answered');
        },
      };
      await expect(towerRegister({ port: UNUSED_TOWER_PORT, denyCoordinator: true }, { client: notRunning })).rejects.toThrow(
        'FATAL: Tower is not running here, so the no could not be recorded. Start Tower, then connect again with --deny-coordinator.',
      );
      expect(openBrowser).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(readCloudConfig()).toBeNull();
    });

    it('Spec 2402: after the key is written, one line about the coordinator, nothing asked, exit 0', async () => {
      readlineAnswers.push('my-test-tower');
      let readAfterWrite: unknown = null;
      const tower = runningTower();
      const exit = await towerRegister(
        { port: UNUSED_TOWER_PORT, serviceUrl: 'https://cloud.example/' },
        {
          readListing: async () => {
            readAfterWrite = readCloudConfig()?.api_key ?? null;
            return { kind: 'named', towerId: 'T-MBP', name: 'mbp' };
          },
          client: tower.client,
          clock: quickClock,
        },
      );
      expect(readAfterWrite).toBe('ctk_MockApiKey123');
      expect(exit).toBe(0);
      expect(tower.requests).toEqual([]);
      // The tower-name prompt is the only question readline was asked.
      expect(readlineAnswers).toEqual([]);
      expect(logger.info).toHaveBeenCalledWith(
        "The account's coordinator (mbp) may message every architect here and read this Tower. To turn it off for this machine: afx peer coordinator deny",
      );
    });

    it('Spec 2402: --deny-coordinator with Tower running records the no under the registration just written', async () => {
      readlineAnswers.push('my-test-tower');
      const tower = runningTower();
      const exit = await towerRegister(
        { port: UNUSED_TOWER_PORT, serviceUrl: 'https://cloud.example/', denyCoordinator: true },
        { readListing: async () => ({ kind: 'named', towerId: 'T-MBP', name: 'mbp' }), client: tower.client, clock: quickClock },
      );
      expect(exit).toBe(0);
      expect(tower.requests).toEqual([{ answer: 'deny', registration: REGISTERED }]);
      expect(logger.success).toHaveBeenCalledWith(
        "The account's coordinator (mbp) may not message or read this Tower: turned off at this machine on " +
          `${new Date(1).toISOString()}. A person at this machine turns it back on with: afx peer coordinator allow`,
      );
    });

    it('Spec 2402: a --deny-coordinator whose call fails says it was not turned off and exits 1; the connection stands', async () => {
      readlineAnswers.push('my-test-tower');
      const tower = runningTower('fail');
      const exit = await towerRegister(
        { port: UNUSED_TOWER_PORT, serviceUrl: 'https://cloud.example/', denyCoordinator: true },
        { readListing: async () => ({ kind: 'none' }), client: tower.client, clock: quickClock },
      );
      expect(exit).toBe(1);
      expect(readCloudConfig()?.tower_id).toBe('tower-mock-id');
      expect(logger.error).toHaveBeenCalledWith(
        "The account's coordinator was not turned off here: stop here. Turn it off with: afx peer coordinator deny",
      );
    });

    it('a cancelled re-registration asks nothing and exits 0', async () => {
      writeCloudConfig({ tower_id: 'old-id', tower_name: 'old-tower', api_key: 'ctk_OldKey', server_url: 'https://codevos.ai' });
      readlineAnswers.push('n');
      let listed = false;
      expect(await towerRegister({ port: UNUSED_TOWER_PORT }, { readListing: async () => ((listed = true), { kind: 'none' }) })).toBe(0);
      expect(listed).toBe(false);
    });
  });

  describe('cloud identity (Issue #1871)', () => {
    /** Redeem answers with the cloud's slug; returns the parsed redeem request bodies. */
    function redeemAnswers(response: Record<string, unknown>): Array<Record<string, unknown>> {
      const bodies: Array<Record<string, unknown>> = [];
      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : String(input);
        if (url.includes('/api/towers/register/redeem')) {
          bodies.push(JSON.parse(String((init as RequestInit).body)));
          return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(null, { status: 200 });
      });
      return bodies;
    }

    it('persists the slug the cloud assigned and says the requested name was taken', async () => {
      const bodies = redeemAnswers({ towerId: 'tw-1', slug: 'mac-2', name: 'mac', apiKey: 'ctk_MockApiKey123' });
      readlineAnswers.push('mac');

      await towerRegister({ port: UNUSED_TOWER_PORT });

      expect(readCloudConfig()).toMatchObject({ tower_name: 'mac-2', display_name: 'mac' });
      expect(bodies[0]).not.toHaveProperty('claimSlug');
      expect(logger.success).toHaveBeenCalledWith("Tower 'mac-2' registered successfully.");
      expect(vi.mocked(logger.info).mock.calls.flat().join('\n')).toContain("'mac' was taken");
      expect(logger.kv).toHaveBeenCalledWith('Access URL', 'https://cloud.codevos.ai/t/mac-2/');
    });

    it('--claim sends claimSlug: true on redeem', async () => {
      const bodies = redeemAnswers({ towerId: 'tw-1', slug: 'mac', name: 'mac', apiKey: 'ctk_MockApiKey123' });
      readlineAnswers.push('mac');

      await towerRegister({ claim: true, port: UNUSED_TOWER_PORT });

      expect(bodies[0]).toMatchObject({ name: 'mac', claimSlug: true });
      expect(readCloudConfig()!.tower_name).toBe('mac');
    });

    it('re-registers a deregistered tower without asking to replace it', async () => {
      writeCloudConfig({
        tower_id: 'old-id',
        tower_name: 'mac',
        api_key: 'ctk_OldKey',
        server_url: 'https://codevos.ai',
        deregistered_at: '2026-11-25T00:00:00.000Z',
      });
      readlineAnswers.push('mac'); // tower name only: no confirmation prompt

      await towerRegister({ port: UNUSED_TOWER_PORT });

      const config = readCloudConfig()!;
      expect(config.api_key).toBe('ctk_MockApiKey123');
      expect(config.tower_name).toBe('mac');
      expect(config.deregistered_at).toBeUndefined();
    });

    it('status prints the slug, the display name and the access URL built from the slug', async () => {
      writeCloudConfig({
        tower_id: 'tw-1',
        tower_name: 'mac-2',
        display_name: 'mac',
        api_key: 'ctk_MockApiKey123',
        server_url: 'https://codevos.ai',
      });

      await towerCloudStatus(UNUSED_TOWER_PORT);

      expect(logger.kv).toHaveBeenCalledWith('Registration', 'registered');
      expect(logger.kv).toHaveBeenCalledWith('Tower Slug', 'mac-2');
      expect(logger.kv).toHaveBeenCalledWith('Display Name', 'mac');
      expect(logger.kv).toHaveBeenCalledWith('Access URL', 'https://codevos.ai/t/mac-2/');
    });

    it('status says deregistered and points at afx tower connect, with no access URL', async () => {
      writeCloudConfig({
        tower_id: 'tw-1',
        tower_name: 'mac-2',
        api_key: 'ctk_MockApiKey123',
        server_url: 'https://codevos.ai',
        deregistered_at: '2026-11-25T00:00:00.000Z',
      });

      await towerCloudStatus(UNUSED_TOWER_PORT);

      expect(logger.kv).toHaveBeenCalledWith('Registration', 'deregistered (2026-11-25T00:00:00.000Z)');
      expect(vi.mocked(logger.info).mock.calls.flat().join('\n')).toContain("afx tower connect");
      expect(vi.mocked(logger.kv).mock.calls.map((c) => c[0])).not.toContain('Access URL');
    });
  });

  describe('status: why the cloud connection is down (Spec 1967)', () => {
    /** The running Tower, as this file's fetch spy: `GET /api/tunnel/status` answers `body`. */
    function towerAnswering(body: Record<string, unknown>): void {
      fetchSpy.mockImplementation(async (input: unknown) => {
        const url = typeof input === 'string' ? input : String(input);
        if (url.endsWith('/api/tunnel/status')) {
          return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(null, { status: 404 });
      });
    }
    const base = {
      registered: true,
      uptime: null,
      towerId: 'tw-1',
      towerName: 'mac',
      serverUrl: 'https://codevos.ai',
      accessUrl: 'https://codevos.ai/t/mac/',
    };

    beforeEach(() => {
      writeCloudConfig({ tower_id: 'tw-1', tower_name: 'mac', api_key: 'ctk_MockApiKey123', server_url: 'https://codevos.ai' });
    });

    it('prints the last failure while the connection is down', async () => {
      const failure = 'connection error: remote-messaging switch unreadable: global.db could not be read (SqliteError SQLITE_CORRUPT)';
      towerAnswering({ ...base, state: 'disconnected', lastFailure: failure });
      await towerCloudStatus(UNUSED_TOWER_PORT);
      expect(logger.kv).toHaveBeenCalledWith('Connection', 'disconnected');
      expect(logger.kv).toHaveBeenCalledWith('Last failure', failure);
    });

    it('prints no failure line when connected, or for a Tower that predates the field', async () => {
      for (const body of [
        { ...base, state: 'connected', uptime: 5_000, lastFailure: null },
        { ...base, state: 'disconnected' },
      ]) {
        vi.mocked(logger.kv).mockClear();
        towerAnswering(body);
        await towerCloudStatus(UNUSED_TOWER_PORT);
        expect(logger.kv).toHaveBeenCalledWith('Connection', body.state);
        expect(vi.mocked(logger.kv).mock.calls.map((c) => c[0])).not.toContain('Last failure');
      }
    });
  });

  describe('towerDeregister', () => {
    it('deregisters without confirmation', async () => {
      writeCloudConfig({
        tower_id: 'dereg-id',
        tower_name: 'dereg-tower',
        api_key: 'ctk_DeregKey',
        server_url: 'https://codevos.ai',
      });

      await towerDeregister({ port: UNUSED_TOWER_PORT });

      expect(readCloudConfig()).toBeNull();
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/towers/dereg-id'),
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('throws fatal when not registered', async () => {
      await expect(towerDeregister()).rejects.toThrow('FATAL:');
    });
  });

  describe('CLI aliases (Phase 4)', () => {
    it('towerRegister is exported and callable via both connect and register', () => {
      // Verify the function is importable (the CLI wires it to both 'connect' and hidden 'register')
      expect(typeof towerRegister).toBe('function');
    });

    it('towerDeregister is exported and callable via both disconnect and deregister', () => {
      // Verify the function is importable (the CLI wires it to both 'disconnect' and hidden 'deregister')
      expect(typeof towerDeregister).toBe('function');
    });

    it('CLI has connect/disconnect as primary commands with hidden register/deregister aliases', async () => {
      const { Command } = await import('commander');

      // Build the tower subcommand tree the same way cli.ts does
      const towerCmd = new Command('tower');

      const connectOpts = (cmd: InstanceType<typeof Command>) => cmd
        .option('--reauth', 'Update API key without changing tower name')
        .option('--service <url>', 'CodevOS service URL')
        .option('-p, --port <port>', 'Tower port');
      const disconnectOpts = (cmd: InstanceType<typeof Command>) => cmd
        .option('-p, --port <port>', 'Tower port');

      const noop = () => {};

      connectOpts(towerCmd.command('connect').description('Connect')).action(noop);
      disconnectOpts(towerCmd.command('disconnect').description('Disconnect')).action(noop);
      towerCmd.addCommand(connectOpts(new Command('register')).action(noop), { hidden: true });
      towerCmd.addCommand(disconnectOpts(new Command('deregister')).action(noop), { hidden: true });

      // Help output should show connect/disconnect but NOT register/deregister
      const helpText = towerCmd.helpInformation();
      expect(helpText).toContain('connect');
      expect(helpText).toContain('disconnect');
      expect(helpText).not.toContain('register');
      expect(helpText).not.toContain('deregister');

      // But the hidden commands should still be findable by Commander
      const allCommands = towerCmd.commands.map((c: InstanceType<typeof Command>) => c.name());
      expect(allCommands).toContain('connect');
      expect(allCommands).toContain('disconnect');
      expect(allCommands).toContain('register');
      expect(allCommands).toContain('deregister');
    });

    it('user-facing messages reference "afx tower connect" not "afx tower register"', async () => {
      const { readFileSync } = await import('node:fs');
      const { resolve } = await import('node:path');

      // Check messages in tower-cloud.ts reference new names
      const cloudSource = readFileSync(
        resolve(import.meta.dirname, '../commands/tower-cloud.ts'),
        'utf-8',
      );
      expect(cloudSource).toContain('afx tower connect');
      expect(cloudSource).not.toContain('afx tower register');

      // Check messages in cloud-config.ts reference new names
      const configSource = readFileSync(
        resolve(import.meta.dirname, '../lib/cloud-config.ts'),
        'utf-8',
      );
      expect(configSource).toContain('afx tower connect');
      expect(configSource).not.toContain('afx tower register');

      // Check messages in tunnel-client.ts reference new names
      const tunnelSource = readFileSync(
        resolve(import.meta.dirname, '../lib/tunnel-client.ts'),
        'utf-8',
      );
      expect(tunnelSource).toContain('afx tower connect');
      expect(tunnelSource).not.toContain('afx tower register');

      // Check messages in tower-tunnel.ts reference new names
      const tunnelServerSource = readFileSync(
        resolve(import.meta.dirname, '../servers/tower-tunnel.ts'),
        'utf-8',
      );
      expect(tunnelServerSource).toContain('afx tower connect');
      expect(tunnelServerSource).not.toContain('afx tower register');
    });
  });
});

// Issue #2113 (R6): while reporting is on, `afx tower status` says so.
describe('afx tower status — time reporting', () => {
  beforeEach(() => {
    vi.mocked(logger.kv).mockClear();
    vi.mocked(logger.header).mockClear();
  });

  it('says nothing while reporting is off, or from a Tower that predates it', () => {
    renderTimeReporting(null);
    renderTimeReporting(undefined);
    expect(logger.header).not.toHaveBeenCalled();
    expect(logger.kv).not.toHaveBeenCalled();
  });

  it('while it is on: that it is, when it last sent, how many blocks are owed, and why it is not sending', () => {
    renderTimeReporting({ lastSentAt: null, owedBlocks: 1, problem: 'Codev Cloud does not take time reports yet', nextTryAt: '2026-12-05T11:00:00.000Z' });
    expect(logger.header).toHaveBeenCalledWith('Time Reporting');
    const kv = vi.mocked(logger.kv).mock.calls;
    expect(kv.map((c) => c[0])).toEqual(['Reporting', 'Last sent', 'Still owed', 'Note', 'Next try']);
    expect(kv[1][1]).toBe('nothing sent yet');
    expect(kv[2][1]).toBe('1 block');
    expect(kv[3][1]).toBe('Codev Cloud does not take time reports yet');
    expect(kv[4][1]).toBe(new Date('2026-12-05T11:00:00.000Z').toLocaleString());
  });

  it('an owed count that could not be read is "not known", never zero', () => {
    renderTimeReporting({ lastSentAt: '2026-12-05T10:06:00.000Z', owedBlocks: null, problem: null, nextTryAt: null });
    const kv = vi.mocked(logger.kv).mock.calls;
    expect(kv.map((c) => c[0])).toEqual(['Reporting', 'Last sent', 'Still owed']);
    expect(kv[2][1]).toBe('not known');
  });
});
