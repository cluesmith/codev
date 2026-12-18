/**
 * Spec 2093 (R9, R10, R11, test scenarios 12–14): the usage read's route, `GET /api/machine/usage`.
 *
 * It is behind the key, like every other `/api/machine/*` read. It answers the same with and without
 * the tunnel client's marker (`x-codev-tunnel-proxy`), so the owner sees the page's figures through
 * Codev Cloud as locally. And `GET /api/machine`, which `afx machine` and the Machine Manager read, gains
 * none of its fields.
 *
 * Test isolation (R11): under a test without `CODEV_TOWER_USAGE_HOME` the read says "not read: under
 * a test" and nothing is read, called or run; with it, every path comes from the fixture home, the
 * Keychain is never read, and the endpoint is called only on a loopback host.
 *
 * Real Tower request handler behind a real HTTP server and the real key check, with the local key
 * mocked; Tower's load sampler runs as Tower runs it. A stub usage endpoint and a stub agy stand in
 * for Claude's and Gemini's.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { TOWER_KEY_HEADER, type MachineHarnessQuota, type MachineStatus, type MachineUsageReport } from '@cluesmith/codev-types';
import type { RouteContext } from '../servers/tower-routes.js';
import { createStubAgy, type StubAgy } from './helpers/stub-agy.js';

const TEST_KEY = 'c'.repeat(64);

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

const { handleRequest, towerPeerReadSources } = await import('../servers/tower-routes.js');
const { buildRead } = await import('../peer/reads.js');
const { quotaAccountKey } = await import('../servers/quota/account-key.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { TUNNEL_PROXY_HEADER } = await import('../lib/tunnel-client.js');
const { startLoadHistory, stopLoadHistory } = await import('../servers/load-history.js');
const { OWNER_TIME_NOT_RUNNING } = await import('../servers/owner-time.js');
const { CLAUDE_USAGE_URL, CLAUDE_USAGE_URL_ENV, NOT_READ_EMPTY_USAGE_HOME, NOT_READ_UNDER_TEST, USAGE_HOME_ENV, resolveUsageHome } = await import('../servers/quota/usage-home.js');
const { createQuotaReaders, towerQuotaReaders } = await import('../servers/quota/index.js');
const { SESSION_TOKENS_NOT_RUNNING, startSessionTokens, stopSessionTokens } = await import('../servers/session-tokens/reader.js');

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

/** The fields `GET /api/machine` carries (Spec 2041, Spec 2045, #2322): no more. */
const MACHINE_STATUS_FIELDS: Array<keyof MachineStatus> = [
  'codevCommit', 'codevVersion', 'cpus', 'harnesses', 'load', 'loadReason', 'machineManager', 'memory', 'volumes', 'workspaces',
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

describe('Spec 2093 — GET /api/machine/usage', () => {
  it('is behind the key', async () => {
    expect((await get('/api/machine/usage')).status).toBe(401);
    expect((await get('/api/machine/usage', { [TOWER_KEY_HEADER]: 'd'.repeat(64) })).status).toBe(401);
    expect((await get('/api/machine/usage', keyed)).status).toBe(200);
  });

  it('serves the load history Tower samples, and no usage under a test without a fixture home', async () => {
    // The sampler's first sample is taken as it starts; wait for it to be kept.
    let report: MachineUsageReport | null = null;
    await expect.poll(async () => {
      report = JSON.parse((await get('/api/machine/usage', keyed)).body) as MachineUsageReport;
      return report.load.since;
    }).not.toBeNull();
    const { load, usage, usageReason, generatedAt } = report!;
    expect(Number.isNaN(Date.parse(generatedAt))).toBe(false);
    expect(usage).toBeNull();
    expect(usageReason).toBe(NOT_READ_UNDER_TEST);
    expect(load.bucketMinutes).toBe(5);
    expect(load.cpus).toBeGreaterThan(0);
    expect(load.memoryTotal).toBeGreaterThan(0);
    expect(load.buckets).toHaveLength(1);
    expect(load.latest).not.toBeNull();
    expect(load.buckets[0].at <= load.latest!.at).toBe(true);
  });

  it('answers the same through the tunnel client as locally', async () => {
    const local = JSON.parse((await get('/api/machine/usage', keyed)).body) as MachineUsageReport;
    const tunnelled = await get('/api/machine/usage', { ...keyed, [TUNNEL_PROXY_HEADER]: '1' });
    expect(tunnelled.status).toBe(200);
    const viaTunnel = JSON.parse(tunnelled.body) as MachineUsageReport;
    expect({ ...viaTunnel, generatedAt: null }).toEqual({ ...local, generatedAt: null });
  });

  it('GET /api/machine gains none of its fields', async () => {
    const answer = await get('/api/machine', keyed);
    expect(answer.status).toBe(200);
    const status = JSON.parse(answer.body) as Record<string, unknown>;
    expect(Object.keys(status).sort()).toEqual([...MACHINE_STATUS_FIELDS].sort());
    for (const field of ['usage', 'usageReason', 'buckets', 'loadPeak', 'memoryUsedPeak', 'tokens', 'quota', 'minutes']) {
      expect(answer.body).not.toContain(`"${field}"`);
    }
  });
});

// ---------------------------------------------------------------------------
// R11: what the read may touch
// ---------------------------------------------------------------------------

/** Claude's recorded answer shape, made-up figures. */
const STUB_USAGE = { five_hour: { utilization: 31, resets_at: '2026-12-05T16:10:00.000Z' }, seven_day: { utilization: 58, resets_at: null } };

describe.skipIf(process.platform === 'win32')('Spec 2093 — what the usage read may touch (R11)', () => {
  const SAVED = [USAGE_HOME_ENV, CLAUDE_USAGE_URL_ENV, 'CODEV_AGY_BIN', 'HOME'] as const;
  let savedEnv: Record<string, string | undefined>;
  let dir: string;
  let stub: StubAgy;
  let endpoint: http.Server;
  let endpointUrl: string;
  let requests: Array<{ method: string; url: string; bearer: boolean }>;
  /** Set by a case that holds the stub agy: teardown checks its run ended and was recorded first. */
  let heldStubRun: boolean;

  beforeEach(async () => {
    savedEnv = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
    heldStubRun = false;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-route-')));
    stub = createStubAgy(path.join(dir, 'agy'));
    requests = [];
    endpoint = http.createServer((req, res) => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', bearer: /^Bearer /.test(req.headers.authorization ?? '') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(STUB_USAGE));
    });
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
    endpointUrl = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/api/oauth/usage`;
    process.env.CODEV_AGY_BIN = stub.bin;
    process.env[CLAUDE_USAGE_URL_ENV] = endpointUrl;
    // The machine config Tower reads for tower.quotaCalls: a scratch home's, with none set.
    process.env.HOME = path.join(dir, 'os-home');
  });

  afterEach(async () => {
    await startedRunEnded();
    // Read before the folder goes, checked once the cleanup is done.
    const heldRuns = heldStubRun ? stub.invocations().length : null;
    for (const k of SAVED) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
    if (heldRuns !== null) expect(heldRuns, 'the held stub agy ran and wrote before its folder went').toBe(1);
  });

  /**
   * Wait for the Gemini reader's run of the stub agy, if a usage read with a fixture home started
   * one: the stub writes into `dir`, so `dir` cannot go before it ends (#2394). These are the
   * readers the route used: the same paths, and the per-test reset comes before the next case.
   */
  async function startedRunEnded(): Promise<void> {
    const usageHome = resolveUsageHome();
    if (usageHome.kind !== 'off') await towerQuotaReaders(usageHome.paths).agy.settled();
  }

  /** A fixture home: a made-up Claude credential and account, a Codex rollout and a signed-in agy verdict. */
  function fixtureHome(): string {
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({
      claudeAiOauth: { accessToken: 'made-up-token', expiresAt: Date.now() + 3_600_000, subscriptionType: 'max', accountUuid: 'acct-1' },
    }));
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'acct-1', emailAddress: 'owner@example.com' } }));
    const day = path.join(home, '.codex', 'sessions', '2026', '12', '05');
    fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { creator_account_id: 'acct-codex-0001' } }),
      JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: null }, plan_type: 'pro' } } }),
      '',
    ].join('\n'));
    const cache = path.join(home, '.cache', 'codev');
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(path.join(cache, 'agy-auth.json'), JSON.stringify({ state: 'auth', checkedAt: Date.now(), agyBinPath: stub.bin, agyAuthMtime: null }));
    return home;
  }

  async function usageRead(): Promise<MachineUsageReport> {
    return JSON.parse((await get('/api/machine/usage', keyed)).body) as MachineUsageReport;
  }

  const quotaOf = (report: MachineUsageReport, harness: string): MachineHarnessQuota => report.usage!.quota.find((q) => q.harness === harness)!;

  it('under a test without a fixture home: "not read: under a test", and the stubs see nothing', async () => {
    delete process.env[USAGE_HOME_ENV];
    for (let i = 0; i < 3; i++) {
      const report = await usageRead();
      expect(report.usage).toBeNull();
      expect(report.usageReason).toBe(NOT_READ_UNDER_TEST);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(requests).toEqual([]);
    expect(stub.invocations()).toEqual([]);
  });

  it('with a fixture home: the quota is read from it, through the stubs, and a second read within 10 minutes calls nothing', async () => {
    process.env[USAGE_HOME_ENV] = fixtureHome();
    const first = await usageRead();
    expect(first.usage).not.toBeNull();
    expect(first.usage!.quota.map((q) => q.harness)).toEqual(['claude', 'codex', 'gemini', 'opencode']);
    // This test starts neither Tower's session-token reader nor its record of the owner's input,
    // nor its reporting of that time (Issue #2113).
    expect(first.usage!.tokens.state).toBe('unreadable');
    expect(first.usage!.tokens.sources[0]).toEqual({ harness: 'claude', state: 'unreadable', reason: SESSION_TOKENS_NOT_RUNNING });
    expect(first.usage!.time).toEqual({ state: 'unreadable', since: null, reason: OWNER_TIME_NOT_RUNNING, reporting: null });
    expect(first.usage!.rows).toEqual([]);

    let report = first;
    await vi.waitFor(async () => {
      report = await usageRead();
      expect(['claude', 'codex', 'gemini'].map((h) => quotaOf(report, h).state)).toEqual(['read', 'read', 'read']);
    }, { timeout: 10_000, interval: 100 });
    expect(quotaOf(report, 'claude').accounts[0]).toMatchObject({ label: 'owner@example.com', current: true, plan: 'max' });
    expect(quotaOf(report, 'claude').accounts[0].groups[0].windows.map((w) => [w.label, w.usedPercent])).toEqual([['5-hour', 31], ['weekly', 58]]);
    expect(quotaOf(report, 'gemini').accounts[0].groups.map((g) => g.name)).toEqual(['Gemini Models', 'Claude and GPT models']);
    expect(quotaOf(report, 'codex').accounts[0]).toMatchObject({ current: false, plan: 'pro' });

    await usageRead();
    await usageRead();
    expect(requests).toEqual([{ method: 'GET', url: '/api/oauth/usage', bearer: true }]);
    expect(stub.invocations()).toHaveLength(1);
  });

  it('Issue #2452: the quota read asks these same readers, carries what they hold less label, plan and reason, and calls nothing more', async () => {
    process.env[USAGE_HOME_ENV] = fixtureHome();
    const reads = towerPeerReadSources(() => null);
    type Quota = Extract<Awaited<ReturnType<typeof buildRead>>, { read: 'quota' }>;
    let read: Quota | null = null;
    await vi.waitFor(async () => {
      read = (await buildRead(reads, 'quota', null)) as Quota;
      expect(read.quota.harnesses.map((h) => [h.harness, h.state])).toEqual([['claude', 'read'], ['codex', 'read'], ['gemini', 'read'], ['opencode', 'unavailable']]);
    }, { timeout: 10_000, interval: 100 });
    const quota = read!.quota;
    // The usage read behind the Overview holds the same readings: one set of readers, asked by both.
    const usage = await usageRead();
    for (const local of usage.usage!.quota) {
      const carried = quota.harnesses.find((h) => h.harness === local.harness)!;
      expect(carried.state, local.harness).toBe(local.state);
      expect(carried.accounts.map((a) => [a.accountKey, a.current, a.asOf, a.groups]), local.harness).toEqual(
        local.accounts.map((a) => [a.accountKey ?? null, a.current, a.asOf, a.groups]),
      );
    }
    expect(quota.harnesses[0].accounts[0].accountKey).toBe(quotaAccountKey('claude', 'acct-1'));
    expect(quota.harnesses[1].accounts[0].accountKey).toBe(quotaAccountKey('codex', 'acct-codex-0001'));
    expect(quota.harnesses[2].accounts[0].accountKey).toBeNull();
    const text = JSON.stringify(read);
    for (const left of ['owner@example.com', '"plan"', '"reason"', '"label":"owner', 'acct-']) expect(text).not.toContain(left);
    // Both reads, several times over: still one call to the stub endpoint and one run of the stub agy.
    await buildRead(reads, 'quota', null);
    expect(requests).toEqual([{ method: 'GET', url: '/api/oauth/usage', bearer: true }]);
    expect(stub.invocations()).toHaveLength(1);
  });

  it("readers first made without a log (the harness check, at Tower's start) write to Tower's log once the read gives it", async () => {
    const home = fixtureHome();
    // The read also starts the stub agy. Held, as a loaded machine holds it, it writes after this
    // case ends: teardown must wait for it (#2394).
    stub.answer({ holdMs: 300 });
    heldStubRun = true;
    // A lapsed credential: the Claude reader makes no call and logs that it skipped one.
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({
      claudeAiOauth: { accessToken: 'made-up-token', expiresAt: Date.now() - 60_000, subscriptionType: 'max', accountUuid: 'acct-1' },
    }));
    process.env[USAGE_HOME_ENV] = home;
    const usageHome = resolveUsageHome();
    if (usageHome.kind === 'off') throw new Error('expected a fixture usage home');
    towerQuotaReaders(usageHome.paths);
    vi.mocked(ctx.log).mockClear();
    await usageRead();
    await vi.waitFor(() => {
      expect(vi.mocked(ctx.log).mock.calls.some(([level, message]) => level === 'INFO' && String(message).startsWith('Claude usage read skipped'))).toBe(true);
    }, { timeout: 5_000, interval: 50 });
    expect(requests).toEqual([]);
  });

  it("with a fixture home, Tower's session-token reader reads its records, and the read serves them", async () => {
    const home = fixtureHome();
    process.env[USAGE_HOME_ENV] = home;
    const transcript = path.join(home, '.claude', 'projects', 'folder-made-up', 'session-made-up.jsonl');
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, `${JSON.stringify({
      cwd: path.join(dir, 'elsewhere'),
      type: 'assistant',
      message: { id: 'msg-made-up', usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 500, output_tokens: 30 } },
      timestamp: new Date(Date.now() - 60_000).toISOString(),
    })}\n`);
    startSessionTokens();
    try {
      let report: MachineUsageReport | null = null;
      await vi.waitFor(async () => {
        report = await usageRead();
        expect(report.usage!.tokens.state).toBe('read');
      }, { timeout: 10_000, interval: 50 });
      const usage = report!.usage!;
      expect(usage.tokens.asOf).not.toBeNull();
      expect(usage.tokens.sources.map((s) => [s.harness, s.state])).toEqual([['claude', 'read'], ['codex', 'read'], ['gemini', 'not-recorded']]);
      // Its directory is no workspace Tower lists.
      expect(usage.rows).toEqual([{ path: null, tokens: [{ harness: 'claude', input: 120, cachedInput: 500, output: 30 }], minutes: 0 }]);
    } finally {
      stopSessionTokens();
    }
  });

  it('under a test without a fixture home, the session-token reader does not start', async () => {
    delete process.env[USAGE_HOME_ENV];
    startSessionTokens();
    try {
      const { sessionTokensReport } = await import('../servers/session-tokens/reader.js');
      expect(sessionTokensReport([], Date.now())).toBeNull();
    } finally {
      stopSessionTokens();
    }
  });

  it('with a fixture home, the Keychain is never read', async () => {
    const keychain = vi.fn(() => async () => null as string | null);
    const home = resolveUsageHome({ [USAGE_HOME_ENV]: fixtureHome(), [CLAUDE_USAGE_URL_ENV]: endpointUrl }, 'darwin');
    expect(home.kind).toBe('fixture');
    if (home.kind === 'off') throw new Error('unreachable');
    expect(home.paths.claudeKeychain).toBeNull();
    const runAgyUsage = async () => ({ exitCode: 1, timedOut: false, stdout: '', stderr: '', spawnError: null });
    const quota = createQuotaReaders(home.paths, { keychain, quotaCalls: () => true, runAgyUsage });
    quota.readers.ask();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(keychain).not.toHaveBeenCalled();

    // A real macOS Tower's paths do name the Keychain item, and the reader is built from it.
    const realPaths = { ...home.paths, claudeKeychain: { service: 'Claude Code-credentials', account: 'example' } };
    createQuotaReaders(realPaths, { keychain, quotaCalls: () => true, runAgyUsage }).readers.ask();
    expect(keychain).toHaveBeenCalledWith({ service: 'Claude Code-credentials', account: 'example' });
  });

  it('set but empty, the fixture home fails closed: off with its reason, under a test or not, and the stubs see nothing', async () => {
    // A Tower that is not under test (as a browser suite's is): without the rule it would take the real home.
    const markers = ['VITEST', 'CODEV_TEST_ISOLATION', 'NODE_ENV'] as const;
    const saved = Object.fromEntries(markers.map((k) => [k, process.env[k]]));
    try {
      for (const k of markers) delete process.env[k];
      expect(resolveUsageHome({ [USAGE_HOME_ENV]: 'x' }).kind).toBe('fixture');
      for (const empty of ['', '  ']) {
        expect(resolveUsageHome({ [USAGE_HOME_ENV]: empty }, 'darwin')).toEqual({ kind: 'off', reason: NOT_READ_EMPTY_USAGE_HOME });
      }
    } finally {
      for (const k of markers) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }

    process.env[USAGE_HOME_ENV] = '';
    for (let i = 0; i < 2; i++) {
      const report = await usageRead();
      expect(report.usage).toBeNull();
      expect(report.usageReason).toBe(NOT_READ_EMPTY_USAGE_HOME);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(requests).toEqual([]);
    expect(stub.invocations()).toEqual([]);
  });

  it('a non-loopback usage URL is refused: no call is made', async () => {
    for (const url of ['https://api.anthropic.com/api/oauth/usage', 'http://example.com/usage', 'http://10.0.0.5/usage', 'not a url']) {
      const home = resolveUsageHome({ [USAGE_HOME_ENV]: '/fixture-home', [CLAUDE_USAGE_URL_ENV]: url });
      if (home.kind === 'off') throw new Error('unreachable');
      expect(home.paths.claudeUsageUrl).toEqual({ refused: expect.stringMatching(/^not called: /) });
    }
    for (const url of ['http://127.0.0.1:9/usage', 'http://[::1]:9/usage', 'http://localhost:9/usage']) {
      const home = resolveUsageHome({ [USAGE_HOME_ENV]: '/fixture-home', [CLAUDE_USAGE_URL_ENV]: url });
      if (home.kind === 'off') throw new Error('unreachable');
      expect(home.paths.claudeUsageUrl).toEqual({ url: new URL(url).href });
    }

    process.env[USAGE_HOME_ENV] = fixtureHome();
    process.env[CLAUDE_USAGE_URL_ENV] = CLAUDE_USAGE_URL;
    await usageRead();
    let claude: MachineHarnessQuota | undefined;
    await vi.waitFor(async () => {
      claude = quotaOf(await usageRead(), 'claude');
      expect(claude.state).toBe('unreadable');
    });
    expect(claude!.reason).toMatch(/loopback/);
    expect(requests).toEqual([]);
  });
});
