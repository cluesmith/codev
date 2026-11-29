/**
 * Spec 2017: `parseOverviewBundle` validates `overview-bundle` output against its contract
 * (`OverviewBundleResult`) item by item and fails the whole bundle on any violation. Its error
 * message is structural (a JSON path and the problem) and never echoes payload text, so a title
 * such as "API rate limit exceeded" cannot reach the overview's rate-limit detector.
 */

import { describe, it, expect } from 'vitest';
import { parseOverviewBundle } from '../lib/github.js';
import type { OverviewBundleResult } from '../lib/forge-contracts.js';

const HOUR = 60 * 60 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

function validBundle(): OverviewBundleResult {
  return {
    prs: [{
      number: 7,
      title: 'Add the thing',
      url: 'https://example.test/pull/7',
      reviewDecision: '',
      body: 'Closes #3',
      createdAt: iso(2 * HOUR),
      reviewRequests: ['alice'],
      isDraft: false,
      author: { login: 'bob' },
    }],
    issues: [
      { number: 5, title: 'Newest', url: 'https://example.test/issues/5', labels: [{ name: 'bug' }], createdAt: iso(HOUR), author: { login: 'carol' }, assignees: [{ login: 'dan' }] },
      { number: 1, title: 'Oldest', url: 'https://example.test/issues/1', labels: [] },
    ],
    openIssueCount: 2,
    recentlyClosed: [
      { number: 4, title: 'Fixed today', url: 'https://example.test/issues/4', labels: [], closedAt: iso(3 * HOUR) },
      { number: 2, title: 'Fixed last week', url: 'https://example.test/issues/2', labels: [], closedAt: iso(7 * 24 * HOUR) },
    ],
    recentlyMerged: [
      { number: 6, title: 'Merged today', url: 'https://example.test/pull/6', body: 'Fixes #4', createdAt: iso(5 * HOUR), mergedAt: iso(4 * HOUR), headRefName: 'builder/bugfix-4' },
      { number: 3, title: 'Merged long ago', body: '', createdAt: iso(9 * 24 * HOUR), mergedAt: iso(8 * 24 * HOUR), headRefName: 'old' },
    ],
  };
}

function expectViolation(data: unknown, path: string) {
  const r = parseOverviewBundle(data);
  expect(r.data).toBeNull();
  expect(r.error?.kind).toBe('contract');
  expect(r.error?.stderr).toBe('');
  expect(r.error?.message).toContain('overview-bundle output does not match its contract');
  expect(r.error?.message).toContain(path);
  return r.error!.message;
}

describe('parseOverviewBundle (Spec 2017)', () => {
  it('accepts a valid bundle and keeps only the last 24 h of closed and merged items', () => {
    const r = parseOverviewBundle(validBundle());
    expect(r.error).toBeNull();
    const data = r.data as OverviewBundleResult;
    expect(data.prs.map((p) => p.number)).toEqual([7]);
    expect(data.issues.map((i) => i.number)).toEqual([5, 1]);
    expect(data.openIssueCount).toBe(2);
    expect(data.recentlyClosed.map((i) => i.number)).toEqual([4]);
    expect(data.recentlyMerged.map((p) => p.number)).toEqual([6]);
  });

  it('accepts empty sections and string issue ids', () => {
    const b = validBundle();
    b.prs = [];
    b.recentlyMerged = [];
    b.issues = [{ number: 'PROJ-12', title: 'Jira-style id', url: 'https://example.test/browse/PROJ-12', labels: [] }];
    expect(parseOverviewBundle(b).error).toBeNull();
  });

  it.each([
    ['null', null, 'output is not an object'],
    ['an array', [], 'output is not an object'],
    ['a string', 'ok', 'output is not an object'],
  ])('rejects output that is %s', (_label, data, path) => {
    expectViolation(data, path);
  });

  it.each(['prs', 'issues', 'recentlyClosed', 'recentlyMerged', 'openIssueCount'] as const)(
    'rejects a bundle missing %s',
    (key) => {
      const b = validBundle() as unknown as Record<string, unknown>;
      delete b[key];
      expectViolation(b, `${key} is missing`);
    },
  );

  it('rejects a section that is not an array', () => {
    expectViolation({ ...validBundle(), issues: { nodes: [] } }, 'issues is not an array');
  });

  it('rejects a null item', () => {
    expectViolation({ ...validBundle(), issues: [null] }, 'issues[0] is not an object');
  });

  it('rejects a PR missing reviewRequests', () => {
    const b = validBundle();
    delete (b.prs[0] as Partial<typeof b.prs[0]>).reviewRequests;
    expectViolation(b, 'prs[0].reviewRequests is missing');
  });

  it('rejects a PR whose isDraft is a string', () => {
    const b = validBundle();
    (b.prs[0] as unknown as Record<string, unknown>).isDraft = 'false';
    expectViolation(b, 'prs[0].isDraft is not a boolean');
  });

  it('rejects a reviewer that is an object, not a login', () => {
    const b = validBundle();
    (b.prs[0] as unknown as Record<string, unknown>).reviewRequests = [{ login: 'alice' }];
    expectViolation(b, 'prs[0].reviewRequests[0] is not a string');
  });

  it('rejects a null reviewDecision (the contract wants a string)', () => {
    const b = validBundle();
    (b.prs[0] as unknown as Record<string, unknown>).reviewDecision = null;
    expectViolation(b, 'prs[0].reviewDecision is not a string');
  });

  it('rejects a malformed optional field when present', () => {
    const b = validBundle();
    (b.issues[0] as unknown as Record<string, unknown>).author = null;
    expectViolation(b, 'issues[0].author is not an object');
  });

  it('rejects a label without a name', () => {
    const b = validBundle();
    (b.issues[1] as unknown as Record<string, unknown>).labels = [{}];
    expectViolation(b, 'issues[1].labels[0].name is missing');
  });

  it('rejects a closed item without closedAt', () => {
    const b = validBundle();
    delete b.recentlyClosed[1].closedAt;
    expectViolation(b, 'recentlyClosed[1].closedAt is missing');
  });

  it('rejects a merged item without headRefName', () => {
    const b = validBundle();
    delete (b.recentlyMerged[0] as Partial<typeof b.recentlyMerged[0]>).headRefName;
    expectViolation(b, 'recentlyMerged[0].headRefName is missing');
  });

  it.each([
    ['negative', -1],
    ['fractional', 2.5],
    ['a string', '2'],
    ['null', null],
  ])('rejects an openIssueCount that is %s', (_label, value) => {
    expectViolation({ ...validBundle(), openIssueCount: value }, 'openIssueCount is not a non-negative integer');
  });

  it('never echoes payload text in its message', () => {
    const b = validBundle();
    b.issues[0].title = 'API rate limit exceeded for user ID 1 (secondary rate limit)';
    (b.issues[0] as unknown as Record<string, unknown>).number = { toString: 'x' };
    const message = expectViolation(b, 'issues[0].number is not a number or string');
    expect(message).not.toMatch(/rate limit|secondary/i);
  });
});
