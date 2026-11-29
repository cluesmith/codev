/**
 * Spec 2017: OverviewCache's bundle path. On a GitHub workspace one `overview-bundle` call
 * carries the four forge sections, under the same #1645 spend controls the four-call path has:
 * negative cache with escalating backoff, per-budget suspension, single-flight and debounced
 * invalidation. Also covered: the adaptive oldest-issue slice, the contract-failure text, and
 * path selection from real config files.
 *
 * The forge layer is mocked (fetchForOverview, overviewBackend), as in
 * overview-rate-limit.test.ts. The path decision (overviewPath) and the contract validator
 * (parseOverviewBundle) are real.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ForgeCommandResult } from '../../lib/forge.js';
import type { OverviewBundleResult } from '../../lib/forge-contracts.js';

const CONSTITUENTS = ['pr-list', 'issue-list', 'recently-closed', 'recently-merged'] as const;
const RATE_LIMITED = 'gh: API rate limit already exceeded for user ID 12345';

const { fake, dbState } = vi.hoisted(() => ({
  fake: {
    backend: ((_concept: string, _cwd: string) => 'gh') as (concept: string, cwd: string) => string | null,
    behaviour: {} as Record<string, (cwd: string) => Promise<ForgeCommandResult>>,
    calls: [] as Array<{ concept: string; cwd: string; includeOldestIssues?: boolean }>,
  },
  dbState: { globalDbPath: '' },
}));

vi.mock('../../lib/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/github.js')>();
  return {
    ...actual,
    overviewBackend: (concept: string, cwd: string) => fake.backend(concept, cwd),
    fetchForOverview: (concept: string, cwd: string, options?: { includeOldestIssues?: boolean }) => {
      fake.calls.push({ concept, cwd, includeOldestIssues: options?.includeOldestIssues });
      return fake.behaviour[concept](cwd);
    },
  };
});
vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDbPath: () => dbState.globalDbPath };
});

import { OverviewCache } from '../servers/overview.js';
import { parseOverviewBundle } from '../../lib/github.js';

const HOUR = 3_600_000;
let clock: number;
const now = () => clock;
const ago = (ms: number) => new Date(clock - ms).toISOString();

/** A bundle as the GitHub script would print it. Times are relative to the test clock. */
function fixture(openIssueCount = 3): OverviewBundleResult {
  return {
    prs: [
      { number: 20, title: 'Fix the widget', url: 'https://gh.test/pull/20', reviewDecision: '', body: 'Fixes #3', createdAt: ago(2 * HOUR), reviewRequests: ['alice'], isDraft: false, author: { login: 'bob' } },
      { number: 19, title: 'Draft idea', url: 'https://gh.test/pull/19', reviewDecision: 'APPROVED', body: '', createdAt: ago(5 * HOUR), reviewRequests: [], isDraft: true },
    ],
    issues: [
      { number: 3, title: 'Widget broken', url: 'https://gh.test/issues/3', labels: [{ name: 'bug' }], createdAt: ago(3 * HOUR), author: { login: 'carol' } },
      { number: 2, title: 'Add a gadget', url: 'https://gh.test/issues/2', labels: [{ name: 'area/porch' }], createdAt: ago(30 * HOUR), assignees: [{ login: 'dan' }] },
      { number: 1, title: 'Old idea', url: 'https://gh.test/issues/1', labels: [], createdAt: ago(300 * HOUR) },
    ],
    openIssueCount,
    recentlyClosed: [
      { number: 8, title: 'Closed earlier', url: 'https://gh.test/issues/8', labels: [], closedAt: ago(10 * HOUR) },
      { number: 9, title: 'Closed recently', url: 'https://gh.test/issues/9', labels: [{ name: 'bug' }], closedAt: ago(1 * HOUR) },
    ],
    recentlyMerged: [
      { number: 18, title: 'Merged fix', url: 'https://gh.test/pull/18', body: 'Fixes #9', createdAt: ago(3 * HOUR), mergedAt: ago(1 * HOUR), headRefName: 'builder/bugfix-9' },
    ],
  };
}

const ok = (data: unknown): ForgeCommandResult => ({ data, error: null });
const fail = (stderr: string): ForgeCommandResult => ({
  data: null,
  error: { message: `Command failed: ${stderr}`, stderr, exitCode: 1, timedOut: false },
});

/** Every concept succeeds: the bundle through the real validator, the four from the same fixture. */
function succeedAll(bundle: () => OverviewBundleResult = () => fixture()): void {
  fake.behaviour['overview-bundle'] = async () => parseOverviewBundle(bundle());
  fake.behaviour['pr-list'] = async () => ok(bundle().prs);
  fake.behaviour['issue-list'] = async () => ok(bundle().issues);
  fake.behaviour['recently-closed'] = async () => ok(bundle().recentlyClosed);
  fake.behaviour['recently-merged'] = async () => ok(bundle().recentlyMerged);
  fake.behaviour['user-identity'] = async () => ok('octocat');
}

const count = (concept: string, cwd?: string) =>
  fake.calls.filter((c) => c.concept === concept && (cwd === undefined || c.cwd === cwd)).length;
const constituentCalls = (cwd?: string) => CONSTITUENTS.reduce((n, c) => n + count(c, cwd), 0);

let tmpDir: string;

/** A workspace directory with an optional forge config. */
function workspace(name: string, forge?: Record<string, unknown>): string {
  const dir = path.join(tmpDir, name);
  fs.mkdirSync(path.join(dir, '.codev'), { recursive: true });
  if (forge) fs.writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({ forge }));
  return dir;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2017-path-'));
  dbState.globalDbPath = path.join(tmpDir, 'global.db');
  // Real time, not a fixed epoch: parseOverviewBundle filters the closed/merged windows against
  // the real clock, and the fixtures date their items relative to this one.
  clock = Date.now();
  fake.calls.length = 0;
  fake.backend = () => 'gh';
  succeedAll();
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('OverviewCache bundle path (Spec 2017)', () => {
  it('one bundle per refresh, and no constituent calls', async () => {
    const ws = workspace('ws');
    const cache = new OverviewCache({ now });
    const data = await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(1);
    expect(constituentCalls()).toBe(0);
    expect(count('user-identity')).toBe(1);
    expect(data.forgeStatus).toBe('ok');
    expect(data.errors).toBeUndefined();
    expect(data.currentUser).toBe('octocat');
  });

  it('builds the same sections from a bundle as from the four calls', async () => {
    const bundleWs = workspace('bundle');
    const fourWs = workspace('four', { 'overview-bundle': null });
    const fromBundle = await new OverviewCache({ now }).getOverview(bundleWs);
    const fromFour = await new OverviewCache({ now }).getOverview(fourWs);
    expect(count('overview-bundle', bundleWs)).toBe(1);
    expect(constituentCalls(fourWs)).toBe(4);

    expect(fromBundle.pendingPRs).toEqual(fromFour.pendingPRs);
    expect(fromBundle.backlog).toEqual(fromFour.backlog);
    expect(fromBundle.recentlyClosed).toEqual(fromFour.recentlyClosed);

    // And those sections are the processed ones, not empty: PR mapping, a linked issue held
    // out of the backlog, prUrl enrichment, and newest-closed first.
    expect(fromBundle.pendingPRs.map((p) => [p.id, p.linkedIssue, p.reviewStatus, p.isDraft])).toEqual([
      ['20', '3', 'REVIEW_REQUIRED', false],
      ['19', null, 'APPROVED', true],
    ]);
    expect(fromBundle.backlog.map((b) => b.id)).toEqual(['2', '1']);
    expect(fromBundle.backlog[0].assignees).toEqual(['dan']);
    expect(fromBundle.recentlyClosed.map((c) => [c.id, c.prUrl])).toEqual([
      ['9', 'https://gh.test/pull/18'],
      ['8', undefined],
    ]);
  });

  it('40 polls at 2.5 s against a rate-limited gh: one bundle, then zero until reset', async () => {
    const ws = workspace('ws');
    fake.behaviour['overview-bundle'] = async () => fail(RATE_LIMITED);
    const cache = new OverviewCache({ now });
    let data = await cache.getOverview(ws);
    for (let i = 1; i < 40; i++) {
      clock += 2_500;
      data = await cache.getOverview(ws);
    }
    expect(count('overview-bundle')).toBe(1);
    expect(count('user-identity')).toBe(1);
    expect(constituentCalls()).toBe(0);
    expect(data.forgeStatus).toBe('rate-limited');
    expect(data.forgeResetAt).toBeDefined();
    expect(data.errors?.prs).toMatch(/^gh rate limited until .* — PRs unavailable$/);
    expect(data.errors?.issues).toMatch(/^gh rate limited until .* — issues unavailable$/);

    clock += 15 * 60_000;
    await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(2);
  });

  it('one simulated hour of 2.5 s polling makes 20 bundles', async () => {
    const ws = workspace('ws');
    const cache = new OverviewCache({ now });
    const start = clock;
    while (clock < start + HOUR) {
      await cache.getOverview(ws);
      clock += 2_500;
    }
    expect(count('overview-bundle')).toBe(20);
    expect(count('user-identity')).toBe(1);
    expect(constituentCalls()).toBe(0);
  });

  it('sustained invalidation (1/s for 5 min, two workspaces) stays under the debounced ceiling per workspace', async () => {
    const wsA = workspace('a');
    const wsB = workspace('b');
    const cache = new OverviewCache({ now });
    await cache.getOverview(wsA);
    await cache.getOverview(wsB);
    for (let s = 1; s <= 300; s++) {
      clock += 1_000;
      cache.invalidate();
      await cache.getOverview(wsA);
      if (s === 100 || s === 300) await cache.getOverview(wsB);
    }
    // The initial bundle plus at most one refetch per 60 s.
    expect(count('overview-bundle', wsA)).toBe(6);
    // B was invalidated and polled at 100 s and 300 s: A's refetch clock must not suppress it.
    expect(count('overview-bundle', wsB)).toBe(3);
    for (const ws of [wsA, wsB]) expect(count('user-identity', ws)).toBe(1);
  });

  it('two pollers plus an invalidation mid-flight produce one bundle', async () => {
    const ws = workspace('ws');
    const release: Array<() => void> = [];
    fake.behaviour['overview-bundle'] = () => new Promise((resolve) => release.push(() => resolve(parseOverviewBundle(fixture()))));
    const cache = new OverviewCache({ now });
    const a = cache.getOverview(ws);
    const b = cache.getOverview(ws);
    await Promise.resolve();
    clock += 1;
    cache.invalidate();
    const c = cache.getOverview(ws);
    release.forEach((r) => r());
    await Promise.all([a, b, c]);
    succeedAll();
    clock += 2_500;
    await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(1);
  });

  it('an identity (REST) success inside a bundle suspension leaves it suspended', async () => {
    const ws = workspace('ws');
    fake.behaviour['overview-bundle'] = async () => fail(RATE_LIMITED);
    const probe = async () => ({ remaining: 0, resetAt: clock + 2 * HOUR });
    const cache = new OverviewCache({ now, probe });
    await cache.getOverview(ws);
    await Promise.resolve();
    clock += HOUR + 1_000;
    const data = await cache.getOverview(ws);
    expect(count('user-identity')).toBe(2);
    expect(count('overview-bundle')).toBe(1);
    expect(data.forgeStatus).toBe('rate-limited');
  });

  it('an identity rate limit does not suspend the bundle', async () => {
    const ws = workspace('ws');
    fake.behaviour['user-identity'] = async () => fail(RATE_LIMITED);
    const cache = new OverviewCache({ now });
    expect((await cache.getOverview(ws)).forgeStatus).toBe('ok');
    clock += 181_000;
    await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(2);
  });

  it('invalidate() does not clear a suspension', async () => {
    const ws = workspace('ws');
    fake.behaviour['overview-bundle'] = async () => fail(RATE_LIMITED);
    const cache = new OverviewCache({ now });
    const suspended = await cache.getOverview(ws);
    // Past the 60 s failure window, inside the 15 min suspension.
    clock += 119_000;
    cache.invalidate();
    clock += 1_000;
    const after = await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(1);
    expect(after.forgeStatus).toBe('rate-limited');
    expect(after.forgeResetAt).toBe(suspended.forgeResetAt);
  });

  it('invalidate() does not clear a cached failure', async () => {
    const ws = workspace('ws');
    fake.behaviour['overview-bundle'] = async () => fail('no git remotes found');
    const cache = new OverviewCache({ now });
    await cache.getOverview(ws);              // t0: fails; window 60 s
    clock += 61_000;
    await cache.getOverview(ws);              // t0+61: fails again; window 120 s, to t0+181
    // t0+122: past the 60 s invalidation debounce, still inside the failure window, so only
    // the "never invalidate a failure" rule keeps the bundle from refetching here.
    clock += 61_000;
    cache.invalidate();
    const after = await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(2);
    expect(after.forgeStatus).toBe('unavailable');
  });

  it('output outside the contract: unavailable, its own text on every poll, escalating retries, no fallback', async () => {
    const ws = workspace('ws');
    fake.behaviour['overview-bundle'] = async () => parseOverviewBundle({ ...fixture(), issues: [null] });
    const cache = new OverviewCache({ now });

    const first = await cache.getOverview(ws);
    expect(first.forgeStatus).toBe('unavailable');
    expect(first.errors).toEqual({
      prs: 'overview-bundle output does not match its contract: issues[0] is not an object — PRs unavailable',
      issues: 'overview-bundle output does not match its contract: issues[0] is not an object — issues unavailable',
    });
    expect(first.pendingPRs).toEqual([]);
    expect(first.recentlyClosed).toEqual([]);

    // The cached failure keeps its text.
    clock += 30_000;
    const cached = await cache.getOverview(ws);
    expect(cached.errors).toEqual(first.errors);
    expect(count('overview-bundle')).toBe(1);

    // Escalating window: 60 s, then 120 s. Never the four calls.
    clock += 31_000;
    await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(2);
    clock += 61_000;
    await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(2);
    clock += 60_000;
    await cache.getOverview(ws);
    expect(count('overview-bundle')).toBe(3);
    expect(constituentCalls()).toBe(0);
  });

  it('a failed command still reads as the CLI being unavailable', async () => {
    const ws = workspace('ws');
    fake.behaviour['overview-bundle'] = async () => fail('no git remotes found');
    const data = await new OverviewCache({ now }).getOverview(ws);
    expect(data.forgeStatus).toBe('unavailable');
    expect(data.errors?.prs).toBe('gh CLI unavailable — could not fetch PRs');
  });
});

describe('adaptive oldest-issue slice (Spec 2017)', () => {
  const sliceRequests = () => fake.calls.filter((c) => c.concept === 'overview-bundle').map((c) => c.includeOldestIssues);

  it('asks for the oldest slice until a bundle reports 100 or fewer open issues, and again above', async () => {
    const ws = workspace('ws');
    let openIssues = 80;
    succeedAll(() => fixture(openIssues));
    const cache = new OverviewCache({ now });

    await cache.getOverview(ws);            // first fetch: count unknown
    clock += 181_000;
    await cache.getOverview(ws);            // the last bundle saw 80
    openIssues = 150;
    clock += 181_000;
    await cache.getOverview(ws);            // still 80 remembered; this bundle sees 150
    clock += 181_000;
    await cache.getOverview(ws);            // the last bundle saw 150
    openIssues = 100;
    clock += 181_000;
    await cache.getOverview(ws);
    clock += 181_000;
    await cache.getOverview(ws);            // the last bundle saw exactly 100

    expect(sliceRequests()).toEqual([true, false, false, true, true, false]);
  });

  it('a failed bundle leaves the remembered count alone', async () => {
    // 150 remembered: were a failure to record anything (0, say), the third fetch would drop
    // the oldest slice.
    const ws = workspace('ws');
    succeedAll(() => fixture(150));
    const cache = new OverviewCache({ now });
    await cache.getOverview(ws);
    fake.behaviour['overview-bundle'] = async () => fail('no git remotes found');
    clock += 181_000;
    await cache.getOverview(ws);
    succeedAll(() => fixture(150));
    clock += 61_000;
    await cache.getOverview(ws);
    expect(sliceRequests()).toEqual([true, true, true]);
  });

  it('a failed bundle does not forget a small count either', async () => {
    const ws = workspace('ws');
    succeedAll(() => fixture(80));
    const cache = new OverviewCache({ now });
    await cache.getOverview(ws);
    fake.behaviour['overview-bundle'] = async () => fail('no git remotes found');
    clock += 181_000;
    await cache.getOverview(ws);
    succeedAll(() => fixture(80));
    clock += 61_000;
    await cache.getOverview(ws);
    expect(sliceRequests()).toEqual([true, false, false]);
  });

  it('remembers each workspace separately', async () => {
    const small = workspace('small');
    const large = workspace('large');
    succeedAll(() => fixture(80));
    fake.behaviour['overview-bundle'] = async (cwd) => parseOverviewBundle(fixture(cwd === large ? 400 : 80));
    const cache = new OverviewCache({ now });
    await cache.getOverview(small);
    await cache.getOverview(large);
    clock += 181_000;
    await cache.getOverview(small);
    await cache.getOverview(large);
    const byWs = (ws: string) => fake.calls.filter((c) => c.concept === 'overview-bundle' && c.cwd === ws).map((c) => c.includeOldestIssues);
    expect(byWs(small)).toEqual([true, false]);
    expect(byWs(large)).toEqual([true, true]);
  });
});

describe('overview path selection from real config files (Spec 2017)', () => {
  let seq = 0;
  const pathTaken = async (forge?: Record<string, unknown>) => {
    const ws = workspace(`ws-${++seq}`, forge);
    await new OverviewCache({ now }).getOverview(ws);
    const bundle = count('overview-bundle', ws);
    const four = constituentCalls(ws);
    if (bundle === 1 && four === 0) return 'bundle';
    if (bundle === 0 && four === 4) return 'four-calls';
    return `bundle=${bundle} four=${four}`;
  };

  it.each([
    ['no forge config', undefined, 'bundle'],
    ['provider github', { provider: 'github' }, 'bundle'],
    ['provider gitlab', { provider: 'gitlab' }, 'four-calls'],
    ['provider gitea', { provider: 'gitea' }, 'four-calls'],
    ['provider linear', { provider: 'linear' }, 'four-calls'],
    ['provider jira', { provider: 'jira' }, 'four-calls'],
    ['overview-bundle: null', { 'overview-bundle': null }, 'four-calls'],
    ['an issue-list override', { 'issue-list': 'my-issues' }, 'four-calls'],
    ['an explicit bundle and a constituent override', { 'overview-bundle': './b.sh', 'issue-list': 'my-issues' }, 'bundle'],
    ['gitlab with an explicit bundle', { provider: 'gitlab', 'overview-bundle': './b.sh' }, 'bundle'],
  ])('%s → %s', async (_label, forge, expected) => {
    expect(await pathTaken(forge as Record<string, unknown> | undefined)).toBe(expected);
  });
});
