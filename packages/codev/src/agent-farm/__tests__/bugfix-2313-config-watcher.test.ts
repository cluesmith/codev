/**
 * Issue #2313: on a report that the cloud config file changed, the config watcher built the tunnel
 * a new client whenever its client was not connected, also when the file named the credentials
 * that client was made from. The system reports a write when it likes, seconds late on a busy
 * machine, so a report of an earlier write could land after the connection dropped and replace a
 * client that had everything it needed. The new client forgot what the old one knew: that its key
 * once worked (a key refused after that means deregistered, issue #1871, not auth_failed), and a
 * displaced Tower's place on the slow curve (issue #2180).
 *
 * The real tunnel module and client, against a stand-in service on 127.0.0.1 (MockTunnelServer).
 * The registration lives in a throwaway CODEV_AGENT_FARM_DIR, never the real one.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import http from 'node:http';
import { Readable } from 'node:stream';
import fs, { mkdirSync, rmSync } from 'node:fs';

const { TEST_DIR, PREV_AGENT_FARM_DIR_ENV } = vi.hoisted(() => {
  const { resolve } = require('node:path');
  const { tmpdir } = require('node:os');
  const { randomBytes } = require('node:crypto');
  const testDir = resolve(tmpdir(), `bugfix-2313-${randomBytes(4).toString('hex')}`);
  const prevEnv = process.env.CODEV_AGENT_FARM_DIR;
  process.env.CODEV_AGENT_FARM_DIR = resolve(testDir, '.agent-farm');
  return { TEST_DIR: testDir, PREV_AGENT_FARM_DIR_ENV: prevEnv };
});

afterAll(() => {
  // Windows will not unlink an open database file (EBUSY).
  closeGlobalDb();
  if (PREV_AGENT_FARM_DIR_ENV === undefined) delete process.env.CODEV_AGENT_FARM_DIR;
  else process.env.CODEV_AGENT_FARM_DIR = PREV_AGENT_FARM_DIR_ENV;
  rmSync(TEST_DIR, { recursive: true, force: true });
});

import { initTunnel, shutdownTunnel, handleTunnelEndpoint, type TunnelDeps } from '../servers/tower-tunnel.js';
import { readCloudConfig, writeCloudConfig, deleteCloudConfig, type CloudConfig } from '../lib/cloud-config.js';
import { DISPLACED_CLOSE_CODE, DISPLACED_CLOSE_REASON, calculateBackoff } from '../lib/tunnel-client.js';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';
import { closeGlobalDb } from '../db/index.js';

const API_KEY = 'ctk_Bugfix2313Key0001';
const NEW_KEY = 'ctk_Bugfix2313Key0002';

/**
 * Each test's own time limit. A wait may take all of it but the last seconds, which are left to
 * name what was awaited: a slow report, or a slow machine, only makes a test slower.
 */
const TEST_LIMIT_MS = 60_000;

async function status(): Promise<Record<string, unknown>> {
  const readable = new Readable({ read() { this.push(null); } });
  const req = Object.assign(readable, {
    method: 'GET',
    url: '/api/tunnel/status',
    headers: { host: 'localhost:4100' },
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as http.IncomingMessage;
  let body = '';
  const res = {
    writeHead: () => {},
    end: (data?: string) => { if (data) body += data; },
  } as unknown as http.ServerResponse;
  await handleTunnelEndpoint(req, res, 'status');
  return JSON.parse(body);
}

describe('issue #2313: a report of the cloud config replaces the tunnel client only for new credentials', () => {
  let cloud: MockTunnelServer;
  let cloudUrl: string;
  let logs: string[];
  /** Called with each line the Tower logs, as it logs it. */
  let onLog: (message: string) => void;
  let deps: TunnelDeps;
  /** When the running test's waits give up (epoch ms). */
  let deadline: number;

  function registration(overrides: Partial<CloudConfig> = {}): CloudConfig {
    return { tower_id: 'tw-1', tower_name: 'scratch-2313', api_key: API_KEY, server_url: cloudUrl, ...overrides };
  }

  /** Resolves once `fn` holds; throws, naming `what`, once the test's deadline has passed. */
  async function until(fn: () => boolean | Promise<boolean>, what: string): Promise<void> {
    while (!(await fn())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** The watcher's answer to each report it acted on: keep the client, or reconnect. */
  const decisions = () => logs.filter((line) => line.startsWith('INFO Cloud config changed'));

  const start = () => initTunnel(deps, { getInstances: async () => [] });

  async function connected(): Promise<void> {
    await until(async () => (await status()).state === 'connected', 'the tunnel to connect');
  }

  /** The stand-in displaces the Tower; resolves once its slow retry is scheduled. */
  async function displaced(): Promise<Record<string, unknown>> {
    cloud.closeAll(DISPLACED_CLOSE_CODE, DISPLACED_CLOSE_REASON);
    await until(async () => {
      const now = await status();
      return now.state === 'displaced' && now.nextAttemptAt !== null;
    }, 'the Tower to be displaced');
    return status();
  }

  beforeEach(async () => {
    mkdirSync(process.env.CODEV_AGENT_FARM_DIR!, { recursive: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    cloud = new MockTunnelServer({ towerId: 'tw-1' });
    cloudUrl = `http://127.0.0.1:${await cloud.start()}`;
    writeCloudConfig(registration());
    logs = [];
    onLog = () => {};
    deps = {
      port: 1,
      log: (level, message) => {
        logs.push(`${level} ${message}`);
        onLog(message);
      },
      workspaceTerminals: new Map() as unknown as TunnelDeps['workspaceTerminals'],
      terminalManager: null,
      peerReads: NO_READS,
    };
    deadline = Date.now() + TEST_LIMIT_MS - 5_000;
  });

  afterEach(async () => {
    await shutdownTunnel();
    // Every `auth` reads the remote-messaging switch from the global db under TEST_DIR.
    closeGlobalDb();
    vi.restoreAllMocks();
    await cloud.stop();
    deleteCloudConfig();
  });

  describe('a report fired by hand, when the test says', () => {
    /** Tell the Tower its config directory changed, as its watcher would. */
    let configChanged: () => void;

    beforeEach(() => {
      configChanged = () => { throw new Error('the Tower is not watching its config directory'); };
      vi.spyOn(fs, 'watch').mockImplementation(((dir: string, listener: fs.WatchListener<string>) => {
        if (dir === process.env.CODEV_AGENT_FARM_DIR) configChanged = () => listener('change', 'cloud-config.json');
        return { close: () => {} } as fs.FSWatcher;
      }) as typeof fs.watch);
    });

    it('between attempts: the client that connected is the one the refused key reaches, so the Tower is deregistered', async () => {
      // What the order below rests on: the first retry waits longer than the watcher's 500 ms debounce.
      expect(calculateBackoff(1, () => 0)).toBeGreaterThan(500);
      await start();
      await connected();

      // Deleted in the cloud: the session drops and the key is refused from now on. The report of
      // the config's first write comes just after the drop, as in the issue's trace; its debounce
      // ends before the client's own retry.
      onLog = (message) => { if (message.startsWith('Tunnel: connected → disconnected')) configChanged(); };
      cloud.configure({ acceptKey: 'ctk_none' });
      cloud.disconnectAll();

      await until(async () => ['deregistered', 'auth_failed'].includes(String((await status()).state)), 'the refused key to stop the tunnel');
      expect(await status()).toMatchObject({ state: 'deregistered', registered: false });
      expect(readCloudConfig()?.deregistered_at).toBeTruthy();
      expect(cloud.authKeys).toEqual([API_KEY, API_KEY]);
      expect(decisions()).toHaveLength(1);
      expect(decisions()[0]).toContain('keeping it (disconnected)');
    }, TEST_LIMIT_MS);

    it('displaced: nothing signs in, and the place on the slow curve is kept', async () => {
      await start();
      await connected();
      const before = await displaced();
      const signIns = cloud.authKeys.length;

      configChanged();
      await until(() => decisions().length > 0, "the watcher's answer to the report");

      expect(decisions()[0]).toContain('keeping it (displaced)');
      expect(cloud.authKeys).toHaveLength(signIns);
      expect(await status()).toMatchObject({ state: 'displaced', displaced: before.displaced, nextAttemptAt: before.nextAttemptAt });
    }, TEST_LIMIT_MS);

    it('refused from its first sign-in: the breaker holds, and nothing signs in again', async () => {
      // `afx tower connect --retry` and Try now are a person's way to try at once (issue #2193).
      cloud.configure({ forceError: 'invalid_api_key' });
      await start();
      await until(async () => (await status()).state === 'auth_failed', 'the key to be refused');

      configChanged();
      await until(() => decisions().length > 0, "the watcher's answer to the report");

      expect(decisions()[0]).toContain('keeping it (auth_failed)');
      expect(cloud.authKeys).toEqual([API_KEY]);
      expect((await status()).state).toBe('auth_failed');
    }, TEST_LIMIT_MS);

    it('new credentials still replace a client that is waiting to try again', async () => {
      await start();
      await connected();
      await displaced();

      cloud.configure({ acceptKey: NEW_KEY });
      writeCloudConfig(registration({ api_key: NEW_KEY }));
      configChanged();

      await until(async () => cloud.authKeys.at(-1) === NEW_KEY && (await status()).state === 'connected', 'a sign-in with the new key');
      expect(decisions()).toHaveLength(1);
      expect(decisions()[0]).toContain('reconnecting tunnel');
    }, TEST_LIMIT_MS);
  });

  describe("the system's own file watcher", () => {
    it('takes new credentials from a write, and keeps the client when the same are written again', async () => {
      await start();
      await connected();

      // New credentials, as a registration made elsewhere writes them. However late the system
      // reports the write, the Tower signs in with the new key once it does.
      const replaced = registration({ api_key: NEW_KEY });
      cloud.configure({ acceptKey: NEW_KEY });
      writeCloudConfig(replaced);
      await until(
        async () => cloud.authKeys.at(-1) === NEW_KEY && (await status()).state === 'connected',
        'a sign-in with the new key, once the system reports the write',
      );

      // Displaced, the client waits a quarter of an hour to try again; the same credentials,
      // written again, must leave it waiting.
      const before = await displaced();
      const signIns = cloud.authKeys.length;
      const answered = decisions().length;
      writeCloudConfig(replaced);
      // The answer awaited is to this write's report, or to a late one of the write before: both
      // report a config whose credentials the client was made from.
      await until(() => decisions().length > answered, "the watcher's answer to the system's report");

      expect(decisions().at(-1)).toContain('keeping it (displaced)');
      expect(cloud.authKeys).toHaveLength(signIns);
      expect(await status()).toMatchObject({ state: 'displaced', displaced: before.displaced, nextAttemptAt: before.nextAttemptAt });
    }, TEST_LIMIT_MS);
  });
});
