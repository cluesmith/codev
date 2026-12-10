/**
 * Unit tests for activity feed logic — relativeDate and buildActivityFeed.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { relativeDate, relativeAge, buildActivityFeed } from '../src/components/TeamView.js';
import type { TeamApiMember } from '../src/lib/api.js';

type GitHubData = NonNullable<TeamApiMember['github_data']>;
type RecentActivity = GitHubData['recentActivity'];

/**
 * A member with the given GitHub data. Its counts are the lists' own lengths (Issue #2151: the
 * type carries the true totals beside the capped lists, and the fixtures used to leave them out).
 */
function makeMember(
  github: string,
  data: (Omit<GitHubData, 'assignedIssuesCount' | 'openPRsCount' | 'recentActivity'> & {
    recentActivity: Pick<RecentActivity, 'mergedPRs' | 'closedIssues'>;
  }) | null = null,
): TeamApiMember {
  const githubData: GitHubData | null = data && {
    ...data,
    assignedIssuesCount: data.assignedIssues.length,
    openPRsCount: data.openPRs.length,
    recentActivity: {
      ...data.recentActivity,
      mergedPRsCount: data.recentActivity.mergedPRs.length,
      closedIssuesCount: data.recentActivity.closedIssues.length,
    },
  };
  return { name: github, github, role: 'developer', filePath: '', github_data: githubData };
}

describe('relativeDate', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('returns "just now" for timestamps less than 1 hour ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    expect(relativeDate('2026-04-01T11:30:00Z')).toBe('just now');
    expect(relativeDate('2026-04-01T11:59:59Z')).toBe('just now');
  });

  it('returns "Xh ago" for timestamps 1-23 hours ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    expect(relativeDate('2026-04-01T11:00:00Z')).toBe('1h ago');
    expect(relativeDate('2026-04-01T06:00:00Z')).toBe('6h ago');
    expect(relativeDate('2026-03-31T13:00:00Z')).toBe('23h ago');
  });

  it('returns "Xd ago" for timestamps 24+ hours ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    expect(relativeDate('2026-03-31T12:00:00Z')).toBe('1d ago');
    expect(relativeDate('2026-03-25T12:00:00Z')).toBe('7d ago');
  });
});

describe('relativeAge', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('returns "<1h waiting" for PRs under 1 hour old', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    expect(relativeAge('2026-04-01T11:30:00Z')).toBe('<1h waiting');
    expect(relativeAge('2026-04-01T11:59:00Z')).toBe('<1h waiting');
  });

  it('returns "Xh waiting" for 1-23 hour range', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    expect(relativeAge('2026-04-01T11:00:00Z')).toBe('1h waiting');
    expect(relativeAge('2026-03-31T14:00:00Z')).toBe('22h waiting');
  });

  it('returns "Xd waiting" for 24+ hours', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-04T12:00:00Z'));
    expect(relativeAge('2026-04-01T12:00:00Z')).toBe('3d waiting');
  });

  it('returns empty string for empty, invalid, or future timestamps', () => {
    expect(relativeAge('')).toBe('');
    expect(relativeAge('not-a-date')).toBe('');
    // Future timestamps (negative diff) are guarded and return empty.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    expect(relativeAge('2030-01-01T00:00:00Z')).toBe('');
  });
});

describe('buildActivityFeed', () => {
  it('returns empty array when no members have activity', () => {
    const members = [makeMember('alice', {
      assignedIssues: [], openPRs: [],
      recentActivity: { mergedPRs: [], closedIssues: [] },
      reviewBlocking: [],
    })];
    expect(buildActivityFeed(members)).toEqual([]);
  });

  it('returns empty array when github_data is null', () => {
    expect(buildActivityFeed([makeMember('alice')])).toEqual([]);
  });

  it('aggregates merged PRs and closed issues from multiple members', () => {
    const members = [
      makeMember('alice', {
        assignedIssues: [], openPRs: [], reviewBlocking: [],
        recentActivity: {
          mergedPRs: [{ number: 10, title: 'PR A', url: 'https://github.com/org/repo/pull/10', mergedAt: '2026-04-01T10:00:00Z' }],
          closedIssues: [],
        },
      }),
      makeMember('bob', {
        assignedIssues: [], openPRs: [], reviewBlocking: [],
        recentActivity: {
          mergedPRs: [],
          closedIssues: [{ number: 5, title: 'Issue B', url: 'https://github.com/org/repo/issues/5', closedAt: '2026-04-01T08:00:00Z' }],
        },
      }),
    ];
    const entries = buildActivityFeed(members);
    expect(entries).toHaveLength(2);
    expect(entries[0].author).toBe('alice');
    expect(entries[0].type).toBe('merged');
    expect(entries[1].author).toBe('bob');
    expect(entries[1].type).toBe('closed');
  });

  it('sorts entries reverse chronologically', () => {
    const members = [
      makeMember('alice', {
        assignedIssues: [], openPRs: [], reviewBlocking: [],
        recentActivity: {
          mergedPRs: [
            { number: 1, title: 'Old', url: 'u1', mergedAt: '2026-03-30T10:00:00Z' },
            { number: 2, title: 'New', url: 'u2', mergedAt: '2026-04-01T10:00:00Z' },
          ],
          closedIssues: [
            { number: 3, title: 'Mid', url: 'u3', closedAt: '2026-03-31T10:00:00Z' },
          ],
        },
      }),
    ];
    const entries = buildActivityFeed(members);
    expect(entries.map(e => e.number)).toEqual([2, 3, 1]);
  });

  it('correctly attributes entries to their member', () => {
    const members = [
      makeMember('alice', {
        assignedIssues: [], openPRs: [], reviewBlocking: [],
        recentActivity: {
          mergedPRs: [{ number: 1, title: 'X', url: 'u', mergedAt: '2026-04-01T10:00:00Z' }],
          closedIssues: [],
        },
      }),
    ];
    const entries = buildActivityFeed(members);
    expect(entries[0]).toMatchObject({
      type: 'merged', number: 1, title: 'X', url: 'u', author: 'alice',
    });
  });
});
