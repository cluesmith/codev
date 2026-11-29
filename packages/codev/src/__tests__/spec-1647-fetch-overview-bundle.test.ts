/**
 * Spec 1647 — `fetchForOverview('overview-bundle')` with the forge dispatcher spied:
 * the bundle's explicit limits and input for each half, its per-half contract check, and
 * the 24 h post-filter.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ForgeCommandResult } from '../lib/forge.js';

const { dispatcher } = vi.hoisted(() => ({
  dispatcher: vi.fn<(concept: string, env?: Record<string, string>, options?: object) => Promise<ForgeCommandResult>>(),
}));
vi.mock('../lib/forge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/forge.js')>();
  return { ...actual, executeForgeCommandDetailed: dispatcher };
});

import { fetchForOverview, OVERVIEW_BUNDLE_MAX_BUFFER, OVERVIEW_BUNDLE_TIMEOUT_MS } from '../lib/github.js';

const NOW = Date.parse('2026-11-27T12:00:00.500Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const PR = {
  number: 7, title: 'Open PR', url: 'https://example.test/pull/7', reviewDecision: 'APPROVED', body: '',
  // Open lists are never post-filtered, however old.
  createdAt: iso(NOW - 400 * HOUR), author: { login: 'alice' }, reviewRequests: [], isDraft: false,
};
const ISSUE = {
  number: 42, title: 'Open issue', url: 'https://example.test/issues/42', labels: [],
  createdAt: iso(NOW - 400 * HOUR), author: { login: 'bob' }, assignees: [],
};
const closed = (n: number, hoursAgo: number) => ({
  number: n, title: `Closed ${n}`, url: `https://example.test/issues/${n}`, labels: [],
  createdAt: iso(NOW - 400 * HOUR), closedAt: iso(NOW - hoursAgo * HOUR),
});
const merged = (n: number, hoursAgo: number) => ({
  number: n, title: `Merged ${n}`, url: `https://example.test/pull/${n}`, body: '',
  createdAt: iso(NOW - 400 * HOUR), mergedAt: iso(NOW - hoursAgo * HOUR), headRefName: `b${n}`,
});

const ok = (data: unknown): ForgeCommandResult => ({ data, error: null });

describe('fetchForOverview(overview-bundle) (Spec 1647)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    dispatcher.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('open: hands the dispatcher the 60 s / 40 MiB limits and the sections, with no date', async () => {
    dispatcher.mockResolvedValue(ok({ prs: [], issues: [] }));
    await fetchForOverview('overview-bundle', '/ws', 'open');
    expect(OVERVIEW_BUNDLE_TIMEOUT_MS).toBe(60_000);
    expect(OVERVIEW_BUNDLE_MAX_BUFFER).toBe(40 * 1024 * 1024);
    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(dispatcher).toHaveBeenCalledWith(
      'overview-bundle',
      { CODEV_OVERVIEW_SECTIONS: 'open' },
      { cwd: '/ws', timeoutMs: 60_000, maxBuffer: 40 * 1024 * 1024 },
    );
  });

  it('recent: hands the dispatcher the same limits and a seconds-precision CODEV_SINCE_DATE 24 h back', async () => {
    dispatcher.mockResolvedValue(ok({ recentlyClosed: [], recentlyMerged: [] }));
    await fetchForOverview('overview-bundle', '/ws', 'recent');
    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(dispatcher).toHaveBeenCalledWith(
      'overview-bundle',
      { CODEV_OVERVIEW_SECTIONS: 'recent', CODEV_SINCE_DATE: '2026-11-26T12:00:00Z' },
      { cwd: '/ws', timeoutMs: 60_000, maxBuffer: 40 * 1024 * 1024 },
    );
  });

  it('refuses to run the bundle without its sections', async () => {
    await expect(fetchForOverview('overview-bundle', '/ws')).rejects.toThrow('overview-bundle needs its sections');
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it.each([
    ['open', 'non-JSON (the dispatcher parses it to null)', null, 'not JSON'],
    ['open', 'an array', [], 'not an object'],
    ['recent', 'a JSON scalar', 3, 'not an object'],
    ['open', 'a missing issues key', { prs: [] }, 'missing issues'],
    ['recent', 'a missing recentlyClosed key', { recentlyMerged: [] }, 'missing recentlyClosed'],
    ['open', 'prs: "x"', { prs: 'x', issues: [] }, 'prs is neither an array nor null'],
    ['recent', 'recentlyMerged: {}', { recentlyClosed: [], recentlyMerged: {} }, 'recentlyMerged is neither an array nor null'],
    ['open', 'all four sections', { prs: [], issues: [], recentlyClosed: [], recentlyMerged: [] }, 'recentlyClosed in the open sections'],
    ['recent', 'all four sections', { prs: [], issues: [], recentlyClosed: [], recentlyMerged: [] }, 'prs in the recent sections'],
    ['recent', 'the open half', { prs: [], issues: [] }, 'prs in the recent sections'],
    ['open', 'one section of the other half', { prs: [], issues: [], recentlyMerged: [] }, 'recentlyMerged in the open sections'],
  ] as const)('%s: malformed output, %s, is a whole failure naming what is wrong', async (sections, _label, output, reason) => {
    dispatcher.mockResolvedValue(ok(output));
    const result = await fetchForOverview('overview-bundle', '/ws', sections);
    expect(result.data).toBeNull();
    expect(result.malformed).toBe(reason);
    expect(result.error).toEqual({
      message: `overview-bundle output malformed: ${reason}`, stderr: '', exitCode: 0, timedOut: false,
    });
  });

  it('passes a command failure through unchanged, with no malformed reason', async () => {
    const failure: ForgeCommandResult = {
      data: null,
      error: { message: 'Command failed', stderr: 'gh: API rate limit exceeded', exitCode: 1, timedOut: false },
    };
    dispatcher.mockResolvedValue(failure);
    const result = await fetchForOverview('overview-bundle', '/ws', 'open');
    expect(result).toEqual(failure);
    expect(result).not.toHaveProperty('malformed');
  });

  it('keeps null sections, and the 24 h filter keeps a null search section', async () => {
    dispatcher.mockResolvedValue(ok({ prs: null, issues: [ISSUE] }));
    const open = await fetchForOverview('overview-bundle', '/ws', 'open');
    expect(open.error).toBeNull();
    expect(open.data).toEqual({ prs: null, issues: [ISSUE] });

    dispatcher.mockResolvedValue(ok({ recentlyClosed: null, recentlyMerged: null }));
    const recent = await fetchForOverview('overview-bundle', '/ws', 'recent');
    expect(recent.error).toBeNull();
    expect(recent.data).toEqual({ recentlyClosed: null, recentlyMerged: null });
  });

  it('drops out-of-window items from both search sections, and never filters the open lists', async () => {
    dispatcher.mockResolvedValue(ok({
      recentlyClosed: [closed(1, 1), closed(2, 25), closed(3, 23.9)],
      recentlyMerged: [merged(4, 30), merged(5, 2)],
    }));
    const recent = await fetchForOverview('overview-bundle', '/ws', 'recent');
    expect(recent.data).toEqual({
      recentlyClosed: [closed(1, 1), closed(3, 23.9)],
      recentlyMerged: [merged(5, 2)],
    });

    dispatcher.mockResolvedValue(ok({ prs: [PR], issues: [ISSUE] }));
    const open = await fetchForOverview('overview-bundle', '/ws', 'open');
    expect(open.data).toEqual({ prs: [PR], issues: [ISSUE] });
  });

  it('ignores other top-level keys', async () => {
    dispatcher.mockResolvedValue(ok({ prs: [], issues: [], viewer: 'x' }));
    const result = await fetchForOverview('overview-bundle', '/ws', 'open');
    expect(result.data).toEqual({ prs: [], issues: [] });
  });
});
