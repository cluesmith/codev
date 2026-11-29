/**
 * Spec 2017: the GitHub `overview-bundle` script, run through the real forge executor
 * against a fake `gh` on PATH. The fake records its argv and prints a canned GraphQL
 * response, so these tests pin the request the script makes and the mapping it applies,
 * and check that the mapped output satisfies the contract validator Tower uses.
 *
 * The script maps with the system `jq`, as production does, so the suite is gated on it
 * (as bugfix-1137-gitea-tea-api.test.ts is).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeForgeCommandDetailed } from '../lib/forge.js';
import { parseOverviewBundle } from '../lib/github.js';
import type { OverviewBundleResult } from '../lib/forge-contracts.js';

function hasJq(): boolean {
  try {
    execFileSync('jq', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const jqAvailable = process.platform !== 'win32' && hasJq();

/**
 * A fake `gh`. Each call appends its arguments to `gh-calls`, each argument followed by an
 * ASCII record separator (\x1e) and each call by a group separator (\x1d): the GraphQL query
 * argument spans lines. It then prints `response.json`, writes `stderr.txt` to stderr if
 * present, and exits with the code in `exit-code` (default 0).
 */
const GH_STUB = `#!/bin/sh
dir="$(dirname "$0")"
for a in "$@"; do printf '%s\\036' "$a" >> "$dir/gh-calls"; done
printf '\\035' >> "$dir/gh-calls"
cat "$dir/response.json"
[ -f "$dir/stderr.txt" ] && cat "$dir/stderr.txt" >&2
exit "$(cat "$dir/exit-code" 2>/dev/null || echo 0)"
`;

const SINCE = '2026-11-28T17:00:00Z';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2017-script-'));
  const gh = path.join(tmp, 'gh');
  fs.writeFileSync(gh, GH_STUB);
  fs.chmodSync(gh, 0o755);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function respond(body: unknown, opts: { exitCode?: number; stderr?: string } = {}): void {
  fs.writeFileSync(path.join(tmp, 'response.json'), JSON.stringify(body));
  if (opts.exitCode !== undefined) fs.writeFileSync(path.join(tmp, 'exit-code'), String(opts.exitCode));
  if (opts.stderr !== undefined) fs.writeFileSync(path.join(tmp, 'stderr.txt'), opts.stderr);
}

/** The recorded calls, each as its argument list. */
function ghCalls(): string[][] {
  const file = path.join(tmp, 'gh-calls');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').split('\x1d').filter(Boolean).map((call) => call.split('\x1e').slice(0, -1));
}

/** The value following `flag` whose `name=` prefix matches, e.g. field(args, '-F', 'tail'). */
function field(args: string[], flag: string, name: string): string | undefined {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === flag && args[i + 1].startsWith(`${name}=`)) return args[i + 1].slice(name.length + 1);
  }
  return undefined;
}

function run(env: Record<string, string>) {
  return executeForgeCommandDetailed(
    'overview-bundle',
    { ...env, PATH: `${tmp}${path.delimiter}${process.env.PATH ?? ''}` },
    { forgeConfig: { provider: 'github' }, cwd: tmp },
  );
}

// Hour n after a base 200 hours ago, so iso(190), the fixtures' closedAt/mergedAt, sits inside
// the 24 h window that parseOverviewBundle applies.
const BASE = Date.now() - 200 * 3_600_000;
const iso = (n: number) => new Date(BASE + n * 3_600_000).toISOString();

/** A GraphQL issue node for issue `n`; newer numbers are newer issues. */
function issueNode(n: number, extra: Record<string, unknown> = {}) {
  return {
    number: n,
    title: `Issue ${n}`,
    url: `https://github.test/o/r/issues/${n}`,
    createdAt: iso(n),
    author: { login: `author${n}` },
    labels: { nodes: [{ name: 'bug' }] },
    assignees: { nodes: [] },
    ...extra,
  };
}

/** Issues `from` down to `to`, newest first, as GraphQL nodes. */
const issueNodes = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_v, i) => issueNode(from - i));

function graphqlResponse(opts: { tail: boolean }) {
  const repository: Record<string, unknown> = {
    pullRequests: {
      nodes: [
        {
          number: 42,
          title: 'A PR',
          url: 'https://github.test/o/r/pull/42',
          reviewDecision: null,
          body: 'Fixes #150',
          createdAt: iso(200),
          isDraft: true,
          author: null,
          reviewRequests: {
            nodes: [
              { requestedReviewer: { __typename: 'User', login: 'alice' } },
              { requestedReviewer: { __typename: 'Team' } },
              { requestedReviewer: { __typename: 'Bot', login: 'review-bot' } },
              { requestedReviewer: null },
            ],
          },
        },
        {
          number: 41,
          title: 'Approved PR',
          url: 'https://github.test/o/r/pull/41',
          reviewDecision: 'APPROVED',
          body: '',
          createdAt: iso(199),
          isDraft: false,
          author: { login: 'bob' },
          reviewRequests: { nodes: [] },
        },
      ],
    },
    // 150 open issues: the newest 100 are 150..51, the oldest 100 are 100..1.
    newest: { totalCount: 150, nodes: issueNodes(150, 51) },
  };
  if (opts.tail) repository.oldest = { nodes: issueNodes(100, 1) };
  return {
    data: {
      repository,
      closed: {
        nodes: [
          { number: 7, title: 'Closed', url: 'https://github.test/o/r/issues/7', createdAt: iso(7), closedAt: iso(190), labels: { nodes: [{ name: 'area/porch' }] } },
          {},
        ],
      },
      merged: {
        nodes: [
          { number: 40, title: 'Merged', url: 'https://github.test/o/r/pull/40', body: 'Fixes #7', createdAt: iso(180), mergedAt: iso(190), headRefName: 'builder/bugfix-7' },
          {},
        ],
      },
    },
  };
}

describe.skipIf(!jqAvailable)('Spec 2017: the github overview-bundle script', () => {
  it('makes one gh api graphql call with the placeholders, the since date and the slice toggle', async () => {
    respond(graphqlResponse({ tail: true }));
    const r = await run({ CODEV_SINCE_DATE: SINCE });
    expect(r.error).toBeNull();

    const calls = ghCalls();
    expect(calls).toHaveLength(1);
    const args = calls[0];
    expect(args.slice(0, 2)).toEqual(['api', 'graphql']);
    expect(field(args, '-F', 'owner')).toBe('{owner}');
    expect(field(args, '-F', 'name')).toBe('{repo}');
    expect(field(args, '-F', 'tail')).toBe('true');
    expect(field(args, '-F', 'closedQuery')).toBe(`repo:{owner}/{repo} is:issue is:closed closed:>${SINCE} sort:updated-desc`);
    expect(field(args, '-F', 'mergedQuery')).toBe(`repo:{owner}/{repo} is:pr is:merged merged:>${SINCE} sort:updated-desc`);
    const query = field(args, '-f', 'query');
    expect(query).toContain('oldest: issues(states: OPEN, last: 100');
    expect(query).toContain('@include(if: $tail)');
  });

  it('sends tail=false when told the oldest slice is not needed', async () => {
    respond(graphqlResponse({ tail: false }));
    await run({ CODEV_SINCE_DATE: SINCE, CODEV_INCLUDE_OLDEST_ISSUES: 'false' });
    expect(field(ghCalls()[0], '-F', 'tail')).toBe('false');
  });

  it('maps the response into the contract', async () => {
    respond(graphqlResponse({ tail: true }));
    const r = await run({ CODEV_SINCE_DATE: SINCE });
    const out = r.data as OverviewBundleResult;

    // Reviewers flattened to logins; the team and the null reviewer dropped.
    expect(out.prs[0].reviewRequests).toEqual(['alice', 'review-bot']);
    // A null reviewDecision becomes "", as gh pr list renders it; a null author is omitted.
    expect(out.prs[0].reviewDecision).toBe('');
    expect('author' in out.prs[0]).toBe(false);
    expect(out.prs[0].isDraft).toBe(true);
    expect(out.prs[1]).toMatchObject({ reviewDecision: 'APPROVED', author: { login: 'bob' } });

    // Overlapping slices: 150 unique issues, newest first.
    expect(out.issues).toHaveLength(150);
    expect(out.issues.map((i) => i.number)).toEqual(Array.from({ length: 150 }, (_v, i) => 150 - i));
    expect(out.issues[0]).toEqual({
      number: 150,
      title: 'Issue 150',
      url: 'https://github.test/o/r/issues/150',
      createdAt: iso(150),
      labels: [{ name: 'bug' }],
      assignees: [],
      author: { login: 'author150' },
    });
    expect(out.openIssueCount).toBe(150);

    // Search nodes of the other union member ({}) are dropped.
    expect(out.recentlyClosed).toEqual([
      { number: 7, title: 'Closed', url: 'https://github.test/o/r/issues/7', createdAt: iso(7), closedAt: iso(190), labels: [{ name: 'area/porch' }] },
    ]);
    expect(out.recentlyMerged).toEqual([
      { number: 40, title: 'Merged', url: 'https://github.test/o/r/pull/40', body: 'Fixes #7', createdAt: iso(180), mergedAt: iso(190), headRefName: 'builder/bugfix-7' },
    ]);

    const parsed = parseOverviewBundle(out);
    expect(parsed.error).toBeNull();
    const kept = parsed.data as OverviewBundleResult;
    expect(kept.recentlyClosed.map((i) => i.number)).toEqual([7]);
    expect(kept.recentlyMerged.map((p) => p.number)).toEqual([40]);
  });

  it('maps a tail=false response, which has no oldest key, into a valid bundle', async () => {
    respond(graphqlResponse({ tail: false }));
    const r = await run({ CODEV_SINCE_DATE: SINCE, CODEV_INCLUDE_OLDEST_ISSUES: 'false' });
    expect(r.error).toBeNull();
    const out = r.data as OverviewBundleResult;
    expect(out.issues.map((i) => i.number)).toEqual(Array.from({ length: 100 }, (_v, i) => 150 - i));
    expect(out.openIssueCount).toBe(150);
    expect(parseOverviewBundle(out).error).toBeNull();
  });

  it('exits non-zero without CODEV_SINCE_DATE and never calls gh', async () => {
    respond(graphqlResponse({ tail: true }));
    // Explicitly empty: the executor inherits process.env, which might carry a value.
    const r = await run({ CODEV_SINCE_DATE: '' });
    expect(r.data).toBeNull();
    expect(r.error?.exitCode).toBe(2);
    expect(r.error?.stderr).toContain('CODEV_SINCE_DATE is required');
    expect(ghCalls()).toHaveLength(0);
  });

  it('maps an empty repository into a valid, empty bundle', async () => {
    respond({
      data: {
        repository: { pullRequests: { nodes: [] }, newest: { totalCount: 0, nodes: [] }, oldest: { nodes: [] } },
        closed: { nodes: [] },
        merged: { nodes: [] },
      },
    });
    const r = await run({ CODEV_SINCE_DATE: SINCE });
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ prs: [], issues: [], openIssueCount: 0, recentlyClosed: [], recentlyMerged: [] });
    expect(parseOverviewBundle(r.data).error).toBeNull();
  });

  it('fails when gh exits non-zero, even with partial data on stdout', async () => {
    respond(graphqlResponse({ tail: true }), { exitCode: 1, stderr: 'GraphQL: API rate limit exceeded for user ID 1. (rateLimit)' });
    const r = await run({ CODEV_SINCE_DATE: SINCE });
    expect(r.data).toBeNull();
    expect(r.error?.exitCode).toBe(1);
    expect(r.error?.stderr).toContain('API rate limit exceeded');
  });
});
