/**
 * Spec 2093 (R9, R10, test scenario 12): the usage read's route, `GET /api/site/usage`.
 *
 * It is behind the key, like every other `/api/site/*` read. It answers the same with and without
 * the tunnel client's marker (`x-codev-tunnel-proxy`), so the owner sees the page's figures through
 * Codev Cloud as locally. And `GET /api/site`, which `afx site` and the Site Manager read, gains
 * none of its fields.
 *
 * Real Tower request handler behind a real HTTP server and the real key check, with the local key
 * mocked; Tower's load sampler runs as Tower runs it.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { TOWER_KEY_HEADER, type SiteStatus, type SiteUsageReport } from '@cluesmith/codev-types';
import type { RouteContext } from '../servers/tower-routes.js';

const TEST_KEY = 'c'.repeat(64);

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { TUNNEL_PROXY_HEADER } = await import('../lib/tunnel-client.js');
const { startLoadHistory, stopLoadHistory } = await import('../servers/load-history.js');
const { USAGE_NOT_READ_BY_THIS_BUILD } = await import('../servers/site-usage.js');

const ctx = {
  log: vi.fn(),
  port: 4100,
  version: '9.8.7',
  startedAt: '2026-12-05T00:00:00.000Z',
  templatePath: null,
  reactDashboardPath: '/nonexistent/dashboard/dist',
  hasReactDashboard: false,
  getShellperManager: () => null,
  broadcastNotification: vi.fn(),
  addSseClient: vi.fn(() => true),
  removeSseClient: vi.fn(),
} as unknown as RouteContext;

/** The fields `GET /api/site` has always carried (Spec 2041, Spec 2045): no more. */
const SITE_STATUS_FIELDS: Array<keyof SiteStatus> = [
  'codevVersion', 'cpus', 'harnesses', 'load', 'loadReason', 'memory', 'siteManager', 'volumes', 'workspaces',
];

let server: http.Server;
let port: number;

async function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
  return { status: response.status, body: await response.text() };
}

const keyed = { [TOWER_KEY_HEADER]: TEST_KEY };

beforeAll(async () => {
  resetExpectedKeyCache();
  startLoadHistory();
  server = http.createServer((req, res) => void handleRequest(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  stopLoadHistory();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  resetExpectedKeyCache();
});

describe('Spec 2093 — GET /api/site/usage', () => {
  it('is behind the key', async () => {
    expect((await get('/api/site/usage')).status).toBe(401);
    expect((await get('/api/site/usage', { [TOWER_KEY_HEADER]: 'd'.repeat(64) })).status).toBe(401);
    expect((await get('/api/site/usage', keyed)).status).toBe(200);
  });

  it("serves the load history Tower samples, and this build's reason for no usage", async () => {
    // The sampler's first sample is taken as it starts; wait for it to be kept.
    let report: SiteUsageReport | null = null;
    await expect.poll(async () => {
      report = JSON.parse((await get('/api/site/usage', keyed)).body) as SiteUsageReport;
      return report.load.since;
    }).not.toBeNull();
    const { load, usage, usageReason, generatedAt } = report!;
    expect(Number.isNaN(Date.parse(generatedAt))).toBe(false);
    expect(usage).toBeNull();
    expect(usageReason).toBe(USAGE_NOT_READ_BY_THIS_BUILD);
    expect(load.bucketMinutes).toBe(5);
    expect(load.cpus).toBeGreaterThan(0);
    expect(load.memoryTotal).toBeGreaterThan(0);
    expect(load.buckets).toHaveLength(1);
    expect(load.latest).not.toBeNull();
    expect(load.buckets[0].at <= load.latest!.at).toBe(true);
  });

  it('answers the same through the tunnel client as locally', async () => {
    const local = JSON.parse((await get('/api/site/usage', keyed)).body) as SiteUsageReport;
    const tunnelled = await get('/api/site/usage', { ...keyed, [TUNNEL_PROXY_HEADER]: '1' });
    expect(tunnelled.status).toBe(200);
    const viaTunnel = JSON.parse(tunnelled.body) as SiteUsageReport;
    expect({ ...viaTunnel, generatedAt: null }).toEqual({ ...local, generatedAt: null });
  });

  it('GET /api/site gains none of its fields', async () => {
    const answer = await get('/api/site', keyed);
    expect(answer.status).toBe(200);
    const status = JSON.parse(answer.body) as Record<string, unknown>;
    expect(Object.keys(status).sort()).toEqual([...SITE_STATUS_FIELDS].sort());
    for (const field of ['usage', 'usageReason', 'buckets', 'loadPeak', 'memoryUsedPeak', 'tokens', 'quota', 'minutes']) {
      expect(answer.body).not.toContain(`"${field}"`);
    }
  });
});
