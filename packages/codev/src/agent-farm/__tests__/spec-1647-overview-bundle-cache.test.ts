/**
 * Spec 1647 — OverviewCache's bundle path: cache semantics and mode selection.
 *
 * The bundle is two cache entries: its open-lists half (`overview-bundle:open` below) on
 * the list TTL, invalidatable, and its searches half (`overview-bundle:recent`) on the
 * search TTL, never invalidated.
 *
 * `fetchForOverview` is faked; `overviewPlan` and `overviewBackend` are real, so each
 * workspace's mode and budget come from a real `.codev/config.json`. The four-call path's
 * #1645 behaviour is pinned by overview.test.ts and overview-rate-limit.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OverviewFetchResult } from '../../lib/github.js';
import type { OverviewBundleOpen, OverviewBundleRecent } from '../../lib/forge-contracts.js';
import { ForgeRateLimiter } from '../../lib/forge-rate-limit.js';
import { INVALIDATE_DEBOUNCE_MS, LIST_TTL_MS, OVERVIEW_CONSTITUENTS, SEARCH_TTL_MS } from '../../lib/overview-budget.js';

const { fake, dbState } = vi.hoisted(() => ({
  fake: {
    behaviour: {} as Record<string, (cwd: string) => Promise<OverviewFetchResult>>,
    calls: [] as Array<{ concept: string; cwd: string }>,
  },
  dbState: { globalDbPath: '' },
}));

vi.mock('../../lib/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/github.js')>();
  return {
    ...actual,
    // The bundle's halves are named `overview-bundle:open` and `overview-bundle:recent`.
    fetchForOverview: (concept: string, cwd: string, sections?: string) => {
      const name = sections === undefined ? concept : `${concept}:${sections}`;
      fake.calls.push({ concept: name, cwd });
      return fake.behaviour[name](cwd);
    },
  };
});
vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDbPath: () => dbState.globalDbPath };
});

import { OverviewCache } from '../servers/overview.js';
import { unshared } from '../../__tests__/helpers/overview-cache-unshared.js';

const RATE_LIMITED = 'gh: API rate limit already exceeded for user ID 12345';
const CONSTITUENTS: readonly string[] = OVERVIEW_CONSTITUENTS;

const PR = {
  number: 7, title: 'Add the widget', url: 'https://example.test/pull/7', reviewDecision: 'APPROVED',
  body: 'Part of the widget work', createdAt: '2026-11-20T00:00:00Z', author: { login: 'alice' },
  reviewRequests: ['carol'], isDraft: false,
};
const ISSUE = {
  number: 42, title: 'Widget is slow', url: 'https://example.test/issues/42', labels: [{ name: 'bug' }],
  createdAt: '2026-11-19T00:00:00Z', author: { login: 'bob' }, assignees: [{ login: 'dave' }],
};
const CLOSED = {
  number: 41, title: 'Widget crashes', url: 'https://example.test/issues/41', labels: [{ name: 'bug' }],
  createdAt: '2026-11-18T00:00:00Z', closedAt: '2026-11-26T10:00:00Z',
};
const MERGED = {
  number: 8, title: 'Fix the crash', url: 'https://example.test/pull/8', body: 'Fixes #41',
  createdAt: '2026-11-25T00:00:00Z', mergedAt: '2026-11-26T10:00:00Z', headRefName: 'fix-41',
};

const openHalf = (over: Partial<OverviewBundleOpen> = {}): OverviewBundleOpen => ({
  prs: [PR], issues: [ISSUE], ...over,
});
const recentHalf = (over: Partial<OverviewBundleRecent> = {}): OverviewBundleRecent => ({
  recentlyClosed: [CLOSED], recentlyMerged: [MERGED], ...over,
});
const OPEN = 'overview-bundle:open';
const RECENT = 'overview-bundle:recent';
/** Both halves behave alike: a failure, say. */
function bothHalves(behaviour: (cwd: string) => Promise<OverviewFetchResult>): void {
  fake.behaviour[OPEN] = behaviour;
  fake.behaviour[RECENT] = behaviour;
}
const ok = (data: unknown): OverviewFetchResult => ({ data, error: null });
const fail = (stderr: string, extra: Partial<OverviewFetchResult['error'] & object> = {}): OverviewFetchResult => ({
  data: null,
  error: { message: `Command failed: ${stderr}`, stderr, exitCode: 1, timedOut: false, ...extra },
});

/** Every concept succeeds with the fixture data, in either mode. */
function succeedAll(): void {
  fake.behaviour = {
    [OPEN]: async () => ok(openHalf()),
    [RECENT]: async () => ok(recentHalf()),
    'pr-list': async () => ok([PR]),
    'issue-list': async () => ok([ISSUE]),
    'recently-closed': async () => ok([CLOSED]),
    'recently-merged': async () => ok([MERGED]),
    'user-identity': async () => ok('octocat'),
  };
}

/** Calls of `concept`; `overview-bundle` counts both halves. */
const count = (concept: string, cwd?: string) =>
  fake.calls.filter(c => (c.concept === concept || c.concept.startsWith(`${concept}:`))
    && (cwd === undefined || c.cwd === cwd)).length;
const constituentCalls = () => fake.calls.filter(c => CONSTITUENTS.includes(c.concept)).length;

let tmpDir: string;
let clock: number;
const now = () => clock;

/** A workspace with an optional `forge` section in its `.codev/config.json`. */
function workspace(name: string, forge?: Record<string, string | null>): string {
  const dir = path.join(tmpDir, name);
  fs.mkdirSync(path.join(dir, '.codev'), { recursive: true });
  if (forge) fs.writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({ forge }));
  return dir;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1647-cache-'));
  dbState.globalDbPath = path.join(tmpDir, 'global.db');
  clock = Date.parse('2026-11-26T12:00:00Z');
  fake.calls.length = 0;
  succeedAll();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------


describe('OverviewCache bundle path: cache semantics (Spec 1647)', () => {
  it('the open lists once per list TTL, the searches once per search TTL, plus identity, and no constituent', async () => {
    const ws = workspace('a');
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    const data = await cache.getOverview(ws);
    for (let i = 1; i < 20; i++) {
      clock += 2_500;
      await cache.getOverview(ws);
    }
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    expect(count('user-identity')).toBe(1);
    expect(constituentCalls()).toBe(0);
    expect(data.forgeStatus).toBe('ok');
    expect(data.errors).toBeUndefined();
    expect(data.pendingPRs.map(p => p.id)).toEqual(['7']);
    expect(data.backlog.map(b => b.id)).toEqual(['42']);
    expect(data.recentlyClosed).toEqual([expect.objectContaining({ id: '41', prUrl: MERGED.url })]);

    clock = start + LIST_TTL_MS;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);
    expect(count(RECENT)).toBe(1);

    clock = start + SEARCH_TTL_MS - 1;
    await cache.getOverview(ws);
    expect(count(RECENT)).toBe(1);
    clock = start + SEARCH_TTL_MS;
    await cache.getOverview(ws);
    expect(count(RECENT)).toBe(2);
  });

  it('invalidation refetches the open lists at most once per debounce window, and never the searches', async () => {
    const ws = workspace('a');
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    await cache.getOverview(ws);
    for (let t = 1_000; t < INVALIDATE_DEBOUNCE_MS; t += 5_000) {
      clock = start + t;
      cache.invalidate();
      await cache.getOverview(ws);
    }
    expect(count(OPEN)).toBe(1);
    clock = start + INVALIDATE_DEBOUNCE_MS;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);

    // Invalidated again at once: the new entry waits out its own debounce window.
    clock += 1;
    cache.invalidate();
    clock = start + 2 * INVALIDATE_DEBOUNCE_MS - 1;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);
    clock = start + 2 * INVALIDATE_DEBOUNCE_MS;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(3);
    expect(count(RECENT)).toBe(1);
  });

  it('two pollers plus an invalidation mid-flight share one invocation of each half', async () => {
    const ws = workspace('a');
    const release: Array<() => void> = [];
    fake.behaviour[OPEN] = () => new Promise(resolve => { release.push(() => resolve(ok(openHalf()))); });
    fake.behaviour[RECENT] = () => new Promise(resolve => { release.push(() => resolve(ok(recentHalf()))); });
    const cache = unshared(new OverviewCache({ now }));
    const first = cache.getOverview(ws);
    const second = cache.getOverview(ws);
    clock += 1_000;
    cache.invalidate();
    const third = cache.getOverview(ws);
    await Promise.resolve();
    for (const r of release) r();
    const results = await Promise.all([first, second, third]);
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    for (const data of results) {
      expect(data.pendingPRs.map(p => p.id)).toEqual(['7']);
      expect(data.recentlyClosed.map(r => r.id)).toEqual(['41']);
    }
  });

  it('the two halves never share a flight: each dispatches while the other is in flight', async () => {
    const ws = workspace('a');
    let releaseOpen!: () => void;
    fake.behaviour[OPEN] = () => new Promise(resolve => { releaseOpen = () => resolve(ok(openHalf())); });
    const cache = unshared(new OverviewCache({ now }));
    const pending = cache.getOverview(ws);
    await Promise.resolve();
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    releaseOpen();
    const data = await pending;
    expect(data.pendingPRs.map(p => p.id)).toEqual(['7']);
    expect(data.recentlyClosed).toEqual([expect.objectContaining({ id: '41', prUrl: MERGED.url })]);
    expect(data.forgeStatus).toBe('ok');
  });

  it('a half with a null section is a success, positively cached for its full TTL', async () => {
    const ws = workspace('a');
    fake.behaviour[OPEN] = async () => ok(openHalf({ prs: null }));
    fake.behaviour[RECENT] = async () => ok(recentHalf({ recentlyClosed: null }));
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    const data = await cache.getOverview(ws);
    expect(data.forgeStatus).toBe('unavailable');
    expect(data.errors).toEqual({ prs: 'overview-bundle returned no PRs' });
    expect(data.recentlyClosed).toEqual([]);
    expect(data.backlog.map(b => b.id)).toEqual(['42']);

    clock = start + LIST_TTL_MS - 1;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(1);
    clock = start + LIST_TTL_MS;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);
    clock = start + SEARCH_TTL_MS - 1;
    await cache.getOverview(ws);
    expect(count(RECENT)).toBe(1);
    clock = start + SEARCH_TTL_MS;
    await cache.getOverview(ws);
    expect(count(RECENT)).toBe(2);
  });

  it('a successful half with a null section resets the failure window', async () => {
    const ws = workspace('a');
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    bothHalves(async () => fail('no git remotes found'));
    await cache.getOverview(ws); // window 1: 60 s
    clock = start + 60_000;
    // The open half settles first: its success clears the window, so the searches' failure
    // that follows opens a fresh 60 s window. Counted as a failure, it would escalate to 120 s.
    fake.behaviour[OPEN] = async () => ok(openHalf({ issues: null }));
    await cache.getOverview(ws);
    expect(count(RECENT)).toBe(2);
    clock = start + 120_000;
    await cache.getOverview(ws);
    expect(count(RECENT)).toBe(3);
  });

  it('a null list from an override reads "overview-bundle returned no …", never "CLI unavailable"', async () => {
    const ws = workspace('a', { 'overview-bundle': 'my-bundle' });
    fake.behaviour[OPEN] = async () => ok(openHalf({ prs: null, issues: null }));
    const data = await unshared(new OverviewCache({ now })).getOverview(ws);
    expect(data.errors).toEqual({
      prs: 'overview-bundle returned no PRs',
      issues: 'overview-bundle returned no issues',
    });
    expect(data.forgeStatus).toBe('unavailable');
    expect(data.recentlyClosed.map(r => r.id)).toEqual(['41']);
  });

  it('malformed output: a failure of that half whose reason is named on every poll of an escalating window', async () => {
    const ws = workspace('a');
    fake.behaviour[OPEN] = async () => ({
      data: null,
      error: { message: 'overview-bundle output malformed: missing issues', stderr: '', exitCode: 0, timedOut: false },
      malformed: 'missing issues',
    });
    fake.behaviour[RECENT] = async () => fail('no git remotes found');
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    const expected = {
      prs: 'overview-bundle output malformed (missing issues) — could not fetch PRs',
      issues: 'overview-bundle output malformed (missing issues) — could not fetch issues',
    };

    const first = await cache.getOverview(ws);
    expect(first.errors).toEqual(expected);
    expect(first.forgeStatus).toBe('unavailable');
    expect(first.pendingPRs).toEqual([]);
    expect(first.backlog).toEqual([]);
    expect(first.recentlyClosed).toEqual([]);

    clock = start + 30_000; // inside window 1 (60 s): served from the negative entry
    expect((await cache.getOverview(ws)).errors).toEqual(expected);
    expect(count(OPEN)).toBe(1);

    clock = start + 60_000; // window 1 elapsed: one retry, still malformed → window 2 (120 s)
    expect((await cache.getOverview(ws)).errors).toEqual(expected);
    expect(count(OPEN)).toBe(2);
    clock = start + 60_000 + 119_999;
    expect((await cache.getOverview(ws)).errors).toEqual(expected);
    expect(count(OPEN)).toBe(2);
    clock = start + 60_000 + 120_000;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(3);
    expect(constituentCalls()).toBe(0);
  });

  it('issues disabled (empty issues and recentlyClosed, PRs present): empty backlog, no error, ok', async () => {
    const ws = workspace('a');
    fake.behaviour[OPEN] = async () => ok(openHalf({ issues: [] }));
    fake.behaviour[RECENT] = async () => ok(recentHalf({ recentlyClosed: [] }));
    const data = await unshared(new OverviewCache({ now })).getOverview(ws);
    expect(data.backlog).toEqual([]);
    expect(data.recentlyClosed).toEqual([]);
    expect(data.pendingPRs.map(p => p.id)).toEqual(['7']);
    expect(data.errors).toBeUndefined();
    expect(data.forgeStatus).toBe('ok');
  });

  it('workspace A rate-limited: negative entries, blank sections, suspended budget, no constituent', async () => {
    const a = workspace('a');
    bothHalves(async () => fail(RATE_LIMITED));
    const cache = unshared(new OverviewCache({ now }));
    const data = await cache.getOverview(a);
    expect(data.forgeStatus).toBe('rate-limited');
    expect(data.forgeResetAt).toBeDefined();
    expect(data.errors?.prs).toMatch(/^gh rate limited until \S+ — PRs unavailable$/);
    expect(data.errors?.issues).toMatch(/^gh rate limited until \S+ — issues unavailable$/);
    expect(data.pendingPRs).toEqual([]);
    expect(data.backlog).toEqual([]);
    expect(data.recentlyClosed).toEqual([]);

    // Suspended: polls make no call at all, bundle or constituent.
    for (let i = 0; i < 10; i++) {
      clock += 2_500;
      await cache.getOverview(a);
    }
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    expect(constituentCalls()).toBe(0);
  });

  it("during A's suspension, B's halves inside their TTL (plain or invalidated) are served without a fetch", async () => {
    const a = workspace('a');
    const b = workspace('b');
    fake.behaviour[OPEN] = async (cwd) => (cwd === a ? fail(RATE_LIMITED) : ok(openHalf()));
    fake.behaviour[RECENT] = async (cwd) => (cwd === a ? fail(RATE_LIMITED) : ok(recentHalf()));
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    await cache.getOverview(b);
    clock += 1_000;
    await cache.getOverview(a);

    clock = start + 10_000;
    const plain = await cache.getOverview(b);
    expect(plain.forgeStatus).toBe('rate-limited');
    expect(plain.pendingPRs.map(p => p.id)).toEqual(['7']);
    expect(plain.backlog.map(i => i.id)).toEqual(['42']);
    expect(plain.recentlyClosed.map(r => r.id)).toEqual(['41']);

    cache.invalidate();
    clock = start + INVALIDATE_DEBOUNCE_MS + 1_000; // invalidated and past the debounce, still inside the TTL
    const invalidated = await cache.getOverview(b);
    expect(invalidated.forgeStatus).toBe('rate-limited');
    expect(invalidated.pendingPRs.map(p => p.id)).toEqual(['7']);
    expect(count('overview-bundle', b)).toBe(2);
  });

  it("during A's suspension, B's expired open lists read empty, without a fetch; its searches are still served", async () => {
    const a = workspace('a');
    const b = workspace('b');
    fake.behaviour[OPEN] = async (cwd) => (cwd === a ? fail(RATE_LIMITED) : ok(openHalf()));
    fake.behaviour[RECENT] = async (cwd) => (cwd === a ? fail(RATE_LIMITED) : ok(recentHalf()));
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    await cache.getOverview(b);
    clock += 1_000;
    await cache.getOverview(a);

    clock = start + LIST_TTL_MS;
    const data = await cache.getOverview(b);
    expect(data.forgeStatus).toBe('rate-limited');
    expect(data.pendingPRs).toEqual([]);
    expect(data.backlog).toEqual([]);
    expect(data.recentlyClosed.map(r => r.id)).toEqual(['41']);
    expect(data.errors?.prs).toMatch(/^gh rate limited until/);
    expect(count('overview-bundle', b)).toBe(2);
    expect(constituentCalls()).toBe(0);
  });

  it('a non-rate-limit failure (exit 1): negative entries, escalating window, text naming gh', async () => {
    const ws = workspace('a');
    bothHalves(async () => fail('no git remotes found'));
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    const data = await cache.getOverview(ws);
    expect(data.forgeStatus).toBe('unavailable');
    expect(data.errors).toEqual({
      prs: 'gh CLI unavailable — could not fetch PRs',
      issues: 'gh CLI unavailable — could not fetch issues',
    });
    clock = start + 59_999;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(1);
    clock = start + 60_000; // window 1 over → retry, fails → window 2 (120 s)
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);
    clock = start + 60_000 + 119_999;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);
    clock = start + 180_000;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(3);
    expect(count(RECENT)).toBe(3);
  });

  it('a timed-out half is a failure, negatively cached, with no constituent spawned', async () => {
    const ws = workspace('a');
    bothHalves(async () => fail('', { exitCode: null, timedOut: true, message: 'Command timed out' }));
    const cache = unshared(new OverviewCache({ now }));
    const data = await cache.getOverview(ws);
    expect(data.forgeStatus).toBe('unavailable');
    expect(data.pendingPRs).toEqual([]);
    expect(data.backlog).toEqual([]);
    expect(data.errors?.prs).toBe('gh CLI unavailable — could not fetch PRs');
    clock += 30_000;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    expect(constituentCalls()).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('OverviewCache mode selection from .codev/config.json (Spec 1647)', () => {
  const pollTwice = async (ws: string) => {
    const cache = unshared(new OverviewCache({ now }));
    const data = await cache.getOverview(ws);
    clock += 2_500;
    await cache.getOverview(ws);
    return data;
  };

  it.each(['gitlab', 'gitea', 'linear', 'jira'])('the %s preset makes the four calls; the bundle never runs', async (provider) => {
    const ws = workspace(provider, { provider });
    await pollTwice(ws);
    expect(count('overview-bundle')).toBe(0);
    for (const concept of CONSTITUENTS) expect(count(concept), concept).toBe(1);
  });

  it('an overridden issue-list keeps the four calls, the override among them', async () => {
    const ws = workspace('a', { 'issue-list': 'my-issues' });
    const data = await pollTwice(ws);
    expect(count('overview-bundle')).toBe(0);
    for (const concept of CONSTITUENTS) expect(count(concept), concept).toBe(1);
    expect(data.backlog.map(b => b.id)).toEqual(['42']);
  });

  it('recently-merged: null keeps the four calls, minus the disabled one: no issue-to-PR links, unavailable', async () => {
    const ws = workspace('a', { 'recently-merged': null });
    const data = await pollTwice(ws);
    expect(count('overview-bundle')).toBe(0);
    expect(count('recently-merged')).toBe(0);
    for (const concept of ['pr-list', 'issue-list', 'recently-closed']) expect(count(concept), concept).toBe(1);
    expect(data.recentlyClosed).toEqual([expect.objectContaining({ id: '41' })]);
    expect(data.recentlyClosed[0]).not.toHaveProperty('prUrl');
    expect(data.forgeStatus).toBe('unavailable');
    expect(data.errors).toBeUndefined(); // OverviewData has no errors key for the searches
  });

  it('issue-list: null reads "forge concept disabled"', async () => {
    const ws = workspace('a', { 'issue-list': null });
    const data = await pollTwice(ws);
    expect(count('overview-bundle')).toBe(0);
    expect(count('issue-list')).toBe(0);
    expect(data.errors).toEqual({ issues: 'forge concept disabled — issues unavailable' });
  });

  it('overview-bundle: null makes the four calls', async () => {
    const ws = workspace('a', { 'overview-bundle': null });
    await pollTwice(ws);
    expect(count('overview-bundle')).toBe(0);
    for (const concept of CONSTITUENTS) expect(count(concept), concept).toBe(1);
  });

  it('an overview-bundle override on gitlab runs each half once per window and feeds all four sections', async () => {
    const ws = workspace('a', { provider: 'gitlab', 'overview-bundle': 'my-bundle' });
    const cache = unshared(new OverviewCache({ now }));
    const start = clock;
    const data = await cache.getOverview(ws);
    clock += 2_500;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    expect(constituentCalls()).toBe(0);
    expect(data.pendingPRs.map(p => p.id)).toEqual(['7']);
    expect(data.backlog.map(b => b.id)).toEqual(['42']);
    expect(data.recentlyClosed).toEqual([expect.objectContaining({ id: '41', prUrl: MERGED.url })]);
    expect(data.forgeStatus).toBe('ok');
    clock = start + LIST_TTL_MS;
    await cache.getOverview(ws);
    expect(count(OPEN)).toBe(2);
    expect(count(RECENT)).toBe(1);
  });

  it('a merged PR without a url (optional on its contract) links nothing, in either mode', async () => {
    const { url: _url, ...mergedWithoutUrl } = MERGED;
    fake.behaviour[RECENT] = async () => ok(recentHalf({ recentlyMerged: [mergedWithoutUrl] }));
    fake.behaviour['recently-merged'] = async () => ok([mergedWithoutUrl]);
    for (const ws of [workspace('bundled'), workspace('four-call', { 'overview-bundle': null })]) {
      const data = await unshared(new OverviewCache({ now })).getOverview(ws);
      expect(data.recentlyClosed.map(r => r.id)).toEqual(['41']);
      expect(data.recentlyClosed[0]).not.toHaveProperty('prUrl');
    }
  });

  it('the payload is the same in both modes for the same data, key set included', async () => {
    const bundled = await unshared(new OverviewCache({ now })).getOverview(workspace('bundled'));
    const fourCall = await unshared(new OverviewCache({ now })).getOverview(workspace('four-call', { 'overview-bundle': null }));
    expect(count(OPEN)).toBe(1);
    expect(count(RECENT)).toBe(1);
    expect(Object.keys(fourCall).sort()).toEqual(Object.keys(bundled).sort());
    expect(fourCall).toEqual(bundled);
  });
});

// Spec 2045: the machine's agents read takes issue titles and PR draft flags from what the cache
// already holds, in either mode, and never makes the cache fetch.
describe('OverviewCache.peekForgeFacts (Spec 2045)', () => {
  const DRAFT = { ...PR, number: 9, isDraft: true };
  const OPEN_STATE = { state: 'open' };
  const MERGED_STATE = { state: 'merged', mergedAt: MERGED.mergedAt };
  const UNTITLED = { ...ISSUE, number: 43, title: '' };

  it('cold: nothing is known, and peeking dispatches no fetch', () => {
    const ws = workspace('a');
    const cache = new OverviewCache({ now });
    expect(cache.peekForgeFacts(ws)).toEqual({ issueTitles: null, prDrafts: null, prStates: new Map() });
    expect(fake.calls).toEqual([]);
  });

  it('bundled: the open half the cache holds; an empty title is no title', async () => {
    const ws = workspace('a');
    fake.behaviour[OPEN] = async () => ok(openHalf({ prs: [PR, DRAFT], issues: [ISSUE, UNTITLED] }));
    const cache = new OverviewCache({ now });
    await cache.getOverview(ws);
    const calls = fake.calls.length;
    clock += LIST_TTL_MS * 10; // long expired: still what the cache holds
    expect(cache.peekForgeFacts(ws)).toEqual({
      issueTitles: new Map([['42', 'Widget is slow']]),
      prDrafts: new Map([[7, false], [9, true]]),
      // Spec 1229: the open list's PRs, and the merged list's.
      prStates: new Map([[7, OPEN_STATE], [9, OPEN_STATE], [8, MERGED_STATE]]),
    });
    expect(fake.calls).toHaveLength(calls);
  });

  it('four calls: the PR and issue lists the cache holds', async () => {
    const ws = workspace('a', { 'overview-bundle': null });
    fake.behaviour['pr-list'] = async () => ok([DRAFT]);
    const cache = new OverviewCache({ now });
    await cache.getOverview(ws);
    expect(cache.peekForgeFacts(ws)).toEqual({
      issueTitles: new Map([['42', 'Widget is slow']]),
      prDrafts: new Map([[9, true]]),
      prStates: new Map([[9, OPEN_STATE], [8, MERGED_STATE]]),
    });
  });

  it('a failed list, or a null section of the bundle, is not known', async () => {
    const failed = workspace('failed');
    const nullSection = workspace('null-section');
    fake.behaviour[OPEN] = async (cwd) => (cwd === failed ? fail('boom') : ok(openHalf({ prs: null })));
    const cache = new OverviewCache({ now });
    await cache.getOverview(failed);
    await cache.getOverview(nullSection);
    // The recent half still holds the merged list: its PR states are known (Spec 1229).
    expect(cache.peekForgeFacts(failed)).toEqual({ issueTitles: null, prDrafts: null, prStates: new Map([[8, MERGED_STATE]]) });
    expect(cache.peekForgeFacts(nullSection)).toEqual({
      issueTitles: new Map([['42', 'Widget is slow']]), prDrafts: null, prStates: new Map([[8, MERGED_STATE]]),
    });
  });

  it('when both modes hold a list (the configuration changed between them), the newer one is read', async () => {
    const ws = workspace('a', { 'overview-bundle': null });
    fake.behaviour['issue-list'] = async () => ok([{ ...ISSUE, title: 'From the four calls' }]);
    const cache = unshared(new OverviewCache({ now }));
    await cache.getOverview(ws); // four calls, at the start
    clock += 1_000;
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ forge: {} }));
    fake.behaviour[OPEN] = async () => ok(openHalf({ issues: [{ ...ISSUE, title: 'From the bundle' }] }));
    await cache.getOverview(ws); // bundled, a second later
    expect(cache.peekForgeFacts(ws).issueTitles).toEqual(new Map([['42', 'From the bundle']]));
  });
});
