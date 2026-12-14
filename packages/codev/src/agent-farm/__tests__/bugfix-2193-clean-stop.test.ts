/**
 * Issue #2193, the clean stop: a deliberate disconnect terminated the tunnel's socket, so the service
 * never saw a close frame (it saw 1006), and Tower exited without waiting, so a Tower restarted a
 * moment later could sign in while the service still held the old connection. The client now closes
 * with 1001 `going away` and waits, bounded, for the answer; `shutdownTunnel()` returns that wait for
 * Tower to await; and a stop during the tunnel's start signs nothing in.
 *
 * The real client and tunnel module against a stand-in service on 127.0.0.1 (MockTunnelServer),
 * never the real one; the module's registration lives in a throwaway CODEV_AGENT_FARM_DIR.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mkdirSync, rmSync } from 'node:fs';
import WebSocket from 'ws';

const { TEST_DIR, PREV_AGENT_FARM_DIR_ENV } = vi.hoisted(() => {
  const { resolve } = require('node:path');
  const { tmpdir } = require('node:os');
  const { randomBytes } = require('node:crypto');
  const testDir = resolve(tmpdir(), `bugfix-2193-stop-${randomBytes(4).toString('hex')}`);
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

import {
  TunnelClient,
  calculateBackoff,
  CLOSE_WAIT_MS,
  GOING_AWAY_CLOSE_CODE,
  GOING_AWAY_CLOSE_REASON,
} from '../lib/tunnel-client.js';
import { initTunnel, shutdownTunnel, handleTunnelEndpoint, type TunnelDeps } from '../servers/tower-tunnel.js';
import { writeCloudConfig, readCloudConfig, deleteCloudConfig } from '../lib/cloud-config.js';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';
import { closeGlobalDb } from '../db/index.js';

const API_KEY = 'ctk_Bugfix2193Key0002';

async function waitFor(fn: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A request to the module's tunnel route, as Tower's router hands it over. */
async function call(sub: 'connect' | 'status', method: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const req = Object.assign(new Readable({ read() { this.push(null); } }), {
    method,
    url: `/api/tunnel/${sub}`,
    headers: { host: 'localhost:4100' },
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as http.IncomingMessage;
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    end: (data?: string) => { if (data) body += data; },
  } as unknown as http.ServerResponse;
  await handleTunnelEndpoint(req, res, sub);
  return { status, body: JSON.parse(body) };
}

function socketOf(client: TunnelClient): WebSocket {
  return (client as unknown as { ws: WebSocket }).ws;
}

describe('issue #2193: a deliberate disconnect closes the tunnel with a close frame', () => {
  let server: MockTunnelServer;
  let client: TunnelClient;

  beforeEach(async () => {
    server = new MockTunnelServer();
    const port = await server.start();
    client = new TunnelClient({ serverUrl: `http://127.0.0.1:${port}`, apiKey: 'ctk_stand_in', towerId: '', localPort: 1 });
  });

  afterEach(async () => {
    await client.disconnect();
    await server.stop();
  });

  it(`sends ${GOING_AWAY_CLOSE_CODE} "${GOING_AWAY_CLOSE_REASON}" and settles once the close is complete`, async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    const ws = socketOf(client);

    const closed = client.disconnect();
    // The state is final at once; the socket closes behind it.
    expect(client.getState()).toBe('disconnected');
    await closed;

    expect(ws.readyState).toBe(WebSocket.CLOSED);
    await waitFor(() => server.closes.length === 1);
    expect(server.closes).toEqual([{ code: GOING_AWAY_CLOSE_CODE, reason: GOING_AWAY_CLOSE_REASON }]);
  });

  it(`closes a socket still waiting for its sign-in's answer with ${GOING_AWAY_CLOSE_CODE} as well`, async () => {
    // This stand-in takes the socket and never answers the auth.
    (server as unknown as { handleConnection: (ws: WebSocket) => void }).handleConnection = (ws: WebSocket) => {
      ws.on('close', (code: number, reason: Buffer) => server.closes.push({ code, reason: reason.toString() }));
    };
    client.connect();
    await waitFor(() => socketOf(client)?.readyState === WebSocket.OPEN);
    expect(client.getState()).toBe('connecting');

    await client.disconnect();
    await waitFor(() => server.closes.length === 1);
    expect(server.closes[0].code).toBe(GOING_AWAY_CLOSE_CODE);
  });

  it(`does not wait past CLOSE_WAIT_MS (${CLOSE_WAIT_MS} ms) for a service that never answers the close`, async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    const ws = socketOf(client);
    server.stopAnswering();

    const started = Date.now();
    await client.disconnect();
    const waited = Date.now() - started;

    expect(waited).toBeGreaterThanOrEqual(CLOSE_WAIT_MS - 50);
    expect(waited).toBeLessThan(CLOSE_WAIT_MS + 1_000);
    // Dropped, not left half-closed.
    await waitFor(() => ws.readyState === WebSocket.CLOSED);
    expect(client.getState()).toBe('disconnected');
    // The stand-in's own side, which reads nothing, is dropped too.
    server.disconnectAll();
  });

  it('makes a second disconnect wait for the close already under way, not return at once', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    server.stopAnswering();

    const started = Date.now();
    const first = client.disconnect();
    await client.disconnect();
    expect(Date.now() - started).toBeGreaterThanOrEqual(CLOSE_WAIT_MS - 50);
    await first;
    server.disconnectAll();
  });

  it('settles at once when there is no socket to close', async () => {
    const started = Date.now();
    await client.disconnect();
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('signs in no more after a deliberate disconnect', async () => {
    client.connect();
    await waitFor(() => client.getState() === 'connected');
    await client.disconnect();
    await new Promise((r) => setTimeout(r, calculateBackoff(1, () => 1) + 200));
    expect(server.authKeys).toHaveLength(1);
  });
});

describe('issue #2193: a Tower stopping closes its tunnel before it exits', () => {
  let cloud: MockTunnelServer;
  let deps: TunnelDeps;
  let logs: string[];

  beforeEach(async () => {
    mkdirSync(process.env.CODEV_AGENT_FARM_DIR!, { recursive: true });
    cloud = new MockTunnelServer({ towerId: 'tw-1' });
    writeCloudConfig({
      tower_id: 'tw-1',
      tower_name: 'scratch-2193',
      api_key: API_KEY,
      server_url: `http://127.0.0.1:${await cloud.start()}`,
    });
    logs = [];
    deps = {
      port: 1,
      log: (level, message) => { logs.push(`${level} ${message}`); },
      workspaceTerminals: new Map() as unknown as TunnelDeps['workspaceTerminals'],
      terminalManager: null,
      peerReads: NO_READS,
    };
  });

  afterEach(async () => {
    await shutdownTunnel();
    closeGlobalDb();
    vi.restoreAllMocks();
    await cloud.stop();
    deleteCloudConfig();
  });

  it(`settles shutdownTunnel() once the service has seen the connection close with ${GOING_AWAY_CLOSE_CODE}`, async () => {
    await initTunnel(deps, { getInstances: async () => [] });
    // Signed in: the socket is open (the close frame goes out while it is, connected or not).
    await waitFor(() => cloud.authKeys.length === 1);

    await shutdownTunnel();
    await waitFor(() => cloud.closes.length === 1);
    expect(cloud.closes[0].code).toBe(GOING_AWAY_CLOSE_CODE);
  });

  it('waits, when it stops, for the close of a connection a reconnect let go a moment before', async () => {
    await initTunnel(deps, { getInstances: async () => [] });
    await waitFor(() => cloud.authKeys.length === 1);
    // The service is slow to answer the old connection's close.
    cloud.stopAnswering();

    // New credentials on disk, then the body-less connect: the Tower lets the old client go and
    // signs in with a new one (what a re-registration or the config watcher does).
    writeCloudConfig({ ...readCloudConfig()!, api_key: 'ctk_Bugfix2193Key0003' });
    // The old connection's wait begins here, not at the stop: the new sign-in, however long, is part of it.
    const letGo = Date.now();
    expect((await call('connect', 'POST')).status).toBe(200);
    await waitFor(() => cloud.authKeys.length === 2);

    const stopping = Date.now();
    await shutdownTunnel();
    // Not only the new client's close: the old one's, answered or dropped at the bound.
    expect(Date.now() - letGo).toBeGreaterThanOrEqual(CLOSE_WAIT_MS - 50);
    expect(Date.now() - stopping).toBeLessThan(CLOSE_WAIT_MS + 1_000);
    cloud.disconnectAll();
  });

  it('signs nothing in, and reports no failure, when the Tower stops while its tunnel is still being started', async () => {
    let release!: () => void;
    const instancesAsked = new Promise<void>((resolve) => { release = resolve; });
    // Tower start: the tunnel gathers its metadata (the instances) before it signs in.
    const started = initTunnel(deps, { getInstances: async () => { await instancesAsked; return []; } });
    await shutdownTunnel();
    release();
    await started;

    await new Promise((r) => setTimeout(r, 300));
    expect(cloud.authKeys).toHaveLength(0);
    // A stop is not a failure to read the registration.
    expect(logs.filter((l) => l.startsWith('WARN'))).toEqual([]);
  });
});
