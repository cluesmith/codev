/**
 * Issue #2193, the Tower's try now: `POST /api/tunnel/connect` with no body is what `afx tower
 * connect --retry` and the page's Try now call. It replaced the Tower's tunnel client with a new
 * one, which forgot the slow curve's place (issue #2180) and the rate limit's count: a try made
 * while displaced or refused started both over. It now has the Tower's own client try at once and
 * answers with how the try ended.
 *
 * The real tunnel module and client, against a stand-in service on 127.0.0.1 (MockTunnelServer);
 * the registration lives in a throwaway CODEV_AGENT_FARM_DIR.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mkdirSync, rmSync } from 'node:fs';

const { TEST_DIR, PREV_AGENT_FARM_DIR_ENV } = vi.hoisted(() => {
  const { resolve } = require('node:path');
  const { tmpdir } = require('node:os');
  const { randomBytes } = require('node:crypto');
  const testDir = resolve(tmpdir(), `bugfix-2193-try-${randomBytes(4).toString('hex')}`);
  const prevEnv = process.env.CODEV_AGENT_FARM_DIR;
  process.env.CODEV_AGENT_FARM_DIR = resolve(testDir, '.agent-farm');
  return { TEST_DIR: testDir, PREV_AGENT_FARM_DIR_ENV: prevEnv };
});

afterAll(() => {
  closeGlobalDb();
  if (PREV_AGENT_FARM_DIR_ENV === undefined) delete process.env.CODEV_AGENT_FARM_DIR;
  else process.env.CODEV_AGENT_FARM_DIR = PREV_AGENT_FARM_DIR_ENV;
  rmSync(TEST_DIR, { recursive: true, force: true });
});

import { initTunnel, shutdownTunnel, handleTunnelEndpoint, type TunnelDeps } from '../servers/tower-tunnel.js';
import { writeCloudConfig, deleteCloudConfig, type CloudConfig } from '../lib/cloud-config.js';
import {
  DISPLACED_CLOSE_CODE,
  DISPLACED_CLOSE_REASON,
  RATE_LIMITED_FAILURE,
} from '../lib/tunnel-client.js';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';
import { closeGlobalDb } from '../db/index.js';

const API_KEY = 'ctk_Bugfix2193Key0001';

function makeReq(url: string, method: string): http.IncomingMessage {
  const readable = new Readable({ read() { this.push(null); } });
  return Object.assign(readable, {
    method,
    url,
    headers: { host: 'localhost:4100' },
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as http.IncomingMessage;
}

async function call(sub: 'connect' | 'status', method: string): Promise<{ status: number; body: Record<string, unknown> }> {
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    end: (data?: string) => { if (data) body += data; },
  } as unknown as http.ServerResponse;
  await handleTunnelEndpoint(makeReq(`/api/tunnel/${sub}`, method), res, sub);
  return { status, body: JSON.parse(body) };
}

/** The body-less connect: what `afx tower connect --retry` and Try now send. */
const tryNow = () => call('connect', 'POST');
const status = async () => (await call('status', 'GET')).body;

async function until(fn: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > timeoutMs) throw new Error('until: timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Milliseconds from now to an ISO time the status reports. */
const inMs = (iso: unknown) => new Date(String(iso)).getTime() - Date.now();

/** The slow curve's steps with the jitter at its middle (Math.random is 0.5 here). */
const SLOW_MIN = [15.5, 30.5, 60.5];

describe('issue #2193: the body-less connect tries again with the Tower\'s own client', () => {
  let cloud: MockTunnelServer;
  let deps: TunnelDeps;

  beforeEach(async () => {
    mkdirSync(process.env.CODEV_AGENT_FARM_DIR!, { recursive: true });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    cloud = new MockTunnelServer({ towerId: 'tw-1' });
    const registration: CloudConfig = {
      tower_id: 'tw-1',
      tower_name: 'scratch-2193',
      api_key: API_KEY,
      server_url: `http://127.0.0.1:${await cloud.start()}`,
    };
    writeCloudConfig(registration);
    deps = {
      port: 1,
      log: () => {},
      workspaceTerminals: new Map() as unknown as TunnelDeps['workspaceTerminals'],
      terminalManager: null,
      peerReads: NO_READS,
    };
  });

  afterEach(async () => {
    await shutdownTunnel();
    closeGlobalDb();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await cloud.stop();
    deleteCloudConfig();
  });

  /** The stand-in displaces the Tower; resolves once its slow retry is scheduled. */
  async function beDisplaced(): Promise<Record<string, unknown>> {
    cloud.closeAll(DISPLACED_CLOSE_CODE, DISPLACED_CLOSE_REASON);
    await until(async () => (await status()).state === 'displaced' && (await status()).nextAttemptAt !== null);
    return status();
  }

  it('keeps a displaced Tower\'s place on the slow curve: the try signs in at once, and the next displacement waits where the curve was', async () => {
    await initTunnel(deps, { getInstances: async () => [] });
    await until(async () => (await status()).state === 'connected');

    // Displaced, and two slow retries in: the next would wait an hour.
    for (let i = 0; i < 2; i++) {
      const displaced = await beDisplaced();
      expect(inMs(displaced.nextAttemptAt) / 60_000).toBeCloseTo(SLOW_MIN[i], 1);
      await vi.advanceTimersByTimeAsync(inMs(displaced.nextAttemptAt));
      await until(async () => (await status()).state === 'connected');
    }
    const before = await beDisplaced();
    expect(before.displaced).toMatchObject({ tries: 2 });
    expect(inMs(before.nextAttemptAt) / 60_000).toBeCloseTo(SLOW_MIN[2], 1);
    expect(before.notice).toContain("'afx tower connect --retry'");
    const signIns = cloud.authKeys.length;

    // The other Tower stopped: try now.
    const answer = await tryNow();
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ success: true, tried: true, state: 'connected', lastFailure: null });
    expect(cloud.authKeys).toHaveLength(signIns + 1);

    // Displaced again: the curve goes on from its place (an hour), never back to 15 minutes, and
    // a person's try is not counted as one of its slow retries.
    const after = await beDisplaced();
    expect(inMs(after.nextAttemptAt) / 60_000).toBeCloseTo(SLOW_MIN[2], 1);
    expect(after.displaced).toMatchObject({ tries: 2 });
  });

  it('never shortens the rate limit\'s wait: a try refused again waits the longer step', async () => {
    cloud.configure({ forceError: 'rate_limited' });
    await initTunnel(deps, { getInstances: async () => [] });
    await until(async () => (await status()).lastFailure === RATE_LIMITED_FAILURE);
    const first = await status();
    expect(inMs(first.nextAttemptAt)).toBeGreaterThan(55_000);
    expect(inMs(first.nextAttemptAt)).toBeLessThanOrEqual(60_000);
    expect(first.notice).toContain("'afx tower connect --retry'");

    const answer = await tryNow();
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ success: true, tried: true, state: 'disconnected', lastFailure: RATE_LIMITED_FAILURE });
    // Refused again: five minutes from now, not the first refusal's minute.
    expect(inMs(answer.body.nextAttemptAt)).toBeGreaterThan(295_000);
    expect(inMs(answer.body.nextAttemptAt)).toBeLessThanOrEqual(300_000);
    expect(cloud.authKeys).toHaveLength(2);

    // Once the service takes it, the try connects.
    cloud.configure({ forceError: undefined });
    expect((await tryNow()).body).toMatchObject({ tried: true, state: 'connected' });
  });

  it("lets a person's try out of the auth breaker, once, on the Tower's own client", async () => {
    // A key refused from the first sign-in parks the client (a key refused after a connection
    // means deregistered instead, issue #1871); it half-opens on its own only every 15 minutes.
    cloud.configure({ forceError: 'invalid_api_key' });
    await initTunnel(deps, { getInstances: async () => [] });
    await until(async () => (await status()).state === 'auth_failed');
    expect(cloud.authKeys).toHaveLength(1);

    // Still refused: one attempt, answered with its outcome, and the breaker holds again.
    const refused = await tryNow();
    expect(refused.body).toMatchObject({ success: true, tried: true, state: 'auth_failed', lastFailure: 'auth rejected: invalid_api_key' });
    expect(cloud.authKeys).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(cloud.authKeys).toHaveLength(2);

    // The key is taken now (the refusal was transient): the try connects.
    cloud.configure({ forceError: undefined });
    expect((await tryNow()).body).toMatchObject({ success: true, tried: true, state: 'connected' });
    expect(cloud.authKeys).toHaveLength(3);
  });

  it('tries nothing while connected, and says so', async () => {
    await initTunnel(deps, { getInstances: async () => [] });
    await until(async () => (await status()).state === 'connected');

    const answer = await tryNow();
    expect(answer.body).toMatchObject({ success: true, tried: false, state: 'connected' });
    expect(cloud.authKeys).toHaveLength(1);
  });

  it('refuses plainly when the Tower is not registered', async () => {
    deleteCloudConfig();
    await initTunnel(deps, { getInstances: async () => [] });

    const answer = await tryNow();
    expect(answer.status).toBe(400);
    expect(answer.body.error).toMatch(/not registered/i);
    expect(cloud.authKeys).toHaveLength(0);
  });
});
