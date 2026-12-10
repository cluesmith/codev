/**
 * Spec 1229, plan phase 4: the overview judges each builder's gates by its PRs' states (contract 2),
 * and reads those states cheaply (contract 3).
 *
 * - The overlay (`applyGatePrOverlay`), pure: S1 (merged / closed ends the gate), S2 (a failed read
 *   keeps it waiting, with the note), S5 (a legacy post-merge `verify-approval` keeps waiting within
 *   the 5-minute margin), 4b (`pr.merged` and `pr.state` are the forge's word), an older porch's
 *   `--merged` record, and an empty lookup giving exactly the file-only first pass.
 * - `OverviewCache` (S3): the open-PR and recently-merged lists it fetched decide a PR for free;
 *   otherwise one `pr-view` per PR per Tower run (merged final, closed until open again, open held,
 *   a failure re-read only after a list period), single-flight, on the forge's rate-limit budget.
 *
 * `fetchForOverview` is faked and the PR read is injected (`setPrStateReaderForTests`), counting
 * calls; the clock is injected. No forge, no Tower.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OverviewBuilder } from '@cluesmith/codev-types';
import type { OverviewFetchResult } from '../../lib/github.js';
import type { MergedPrItem, OverviewBundleOpen, OverviewBundleRecent } from '../../lib/forge-contracts.js';
import { LIST_TTL_MS, OPEN_PR_STATE_TTL_MS, SEARCH_TTL_MS } from '../../lib/overview-budget.js';
import { SUSPENSION_FALLBACK_MS } from '../../lib/forge-rate-limit.js';
import { prStateFromView, type PrState } from '../../lib/pr-state.js';
import { setPrStateReaderForTests, type PrStateReadOptions } from '../../lib/pr-state-read.js';

const { fake, dbState } = vi.hoisted(() => ({
  fake: {
    behaviour: {} as Record<string, (cwd: string) => Promise<OverviewFetchResult>>,
    calls: [] as string[],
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
      fake.calls.push(name);
      return fake.behaviour[name](cwd);
    },
  };
});
vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDbPath: () => dbState.globalDbPath };
});

import {
  OverviewCache,
  applyGatePrOverlay,
  discoverBuilders,
  discoverBuildersWithStatus,
  parseStatusYaml,
} from '../servers/overview.js';
import { unshared } from '../../__tests__/helpers/overview-cache-unshared.js';

const RATE_LIMITED = 'gh: API rate limit already exceeded for user ID 12345';
const MERGED_AT = '2026-11-26T10:00:00Z';
const OPEN: PrState = { state: 'open' };
const MERGED: PrState = { state: 'merged', mergedAt: MERGED_AT };
const CLOSED: PrState = { state: 'closed' };
const UNAVAILABLE: PrState = { state: 'not checked', reason: 'unavailable: gh: could not resolve host' };

const iso = (ms: number) => new Date(ms).toISOString();
const MINUTE = 60_000;

// ---------------------------------------------------------------------------------------------
// status.yaml fixtures
// ---------------------------------------------------------------------------------------------

interface GateFixture { status: 'pending' | 'approved'; requested_at?: string; pr?: number }

function statusYaml(id: string, gates: Record<string, GateFixture>, prHistory: Array<{ pr_number: number; merged?: boolean }> = []): string {
  const lines = [`id: '${id}'`, `title: slug-${id}`, 'protocol: spir', 'phase: review', 'gates:'];
  for (const [name, gate] of Object.entries(gates)) {
    lines.push(`  ${name}:`, `    status: ${gate.status}`);
    if (gate.requested_at) lines.push(`    requested_at: '${gate.requested_at}'`);
    if (gate.pr !== undefined) lines.push(`    pr: ${gate.pr}`);
  }
  if (prHistory.length > 0) {
    lines.push('pr_history:');
    for (const entry of prHistory) {
      lines.push('  - phase: review', `    pr_number: ${entry.pr_number}`, `    branch: builder/spir-${id}`);
      if (entry.merged) lines.push('    merged: true', `    merged_at: '${MERGED_AT}'`);
    }
  }
  return `${lines.join('\n')}\n`;
}

const REQUESTED = '2026-11-26T09:00:00Z';
/** A `pr` gate requested and tied to PR `n`, with `n` the last `pr_history` entry. */
const atPrGate = (id: string, n: number, extra: { merged?: boolean; gatePr?: number | null } = {}) => statusYaml(
  id,
  { pr: { status: 'pending', requested_at: REQUESTED, ...(extra.gatePr === null ? {} : { pr: extra.gatePr ?? n }) } },
  [{ pr_number: n, merged: extra.merged }],
);

/** The overlay applied to the file-only row of `yaml`, with `states` as what the reader knows. */
function judged(yaml: string, states: Record<number, PrState> = {}): OverviewBuilder {
  const parsed = parseStatusYaml(yaml);
  const row = { pr: parsed.prNumber === null ? null : { number: parsed.prNumber, merged: parsed.merged } } as OverviewBuilder;
  applyGatePrOverlay(row, parsed, (n) => states[n]);
  return row;
}

// ---------------------------------------------------------------------------------------------
// The overlay, pure
// ---------------------------------------------------------------------------------------------

describe('parseStatusYaml reads each gate\'s PR (contract 1)', () => {
  it('a gate\'s `pr:` is read into gatePr; a legacy gate has none', () => {
    const parsed = parseStatusYaml(statusYaml('7', {
      pr: { status: 'pending', requested_at: REQUESTED, pr: 70 },
      'verify-approval': { status: 'pending' },
    }, [{ pr_number: 70 }]));
    expect(parsed.gatePr).toEqual({ pr: 70 });
    expect(parsed.prNumber).toBe(70);
  });

  it('a quoted number is read; `pr_number` in pr_history is not mistaken for a gate\'s pr', () => {
    const parsed = parseStatusYaml([
      "id: '7'", 'gates:', '  pr:', '    status: pending', "    pr: '71'", 'pr_history:', '  - pr_number: 72', '',
    ].join('\n'));
    expect(parsed.gatePr).toEqual({ pr: 71 });
    expect(parsed.prNumber).toBe(72);
  });
});

describe('applyGatePrOverlay (contract 2)', () => {
  it('S1: a `pr` gate whose PR merged is not blocking, and says so', () => {
    expect(judged(atPrGate('7', 70), { 70: MERGED })).toMatchObject({
      blocked: null, blockedGate: null, blockedSince: null, prReady: false,
      gatePrNote: 'PR #70 merged', prGatePr: 70,
      pr: { number: 70, merged: true, state: 'merged' },
    });
  });

  it('S1: a closed PR ends the gate too', () => {
    expect(judged(atPrGate('7', 70), { 70: CLOSED })).toMatchObject({
      blocked: null, blockedGate: null, prReady: false, gatePrNote: 'PR #70 closed',
      pr: { number: 70, merged: false, state: 'closed' },
    });
  });

  it('an open PR keeps the gate waiting and the PR ready for review', () => {
    expect(judged(atPrGate('7', 70), { 70: OPEN })).toMatchObject({
      blocked: 'PR review', blockedGate: 'pr', blockedSince: REQUESTED, prReady: true, gatePrNote: null,
      pr: { number: 70, merged: false, state: 'open' },
    });
  });

  it.each([
    ['unavailable', UNAVAILABLE, 'PR state not checked: unavailable: gh: could not resolve host'],
    ['rate-limited until T', { state: 'not checked', reason: 'rate-limited until 2026-11-26T12:15:00.000Z' } as PrState,
      'PR state not checked: rate-limited until 2026-11-26T12:15:00.000Z'],
    ['no usable state', prStateFromView({}), 'PR state not checked: pr-view returned no state'],
  ])('S2: a failed read (%s) keeps the gate waiting, with the read\'s own reason', (_label, state, note) => {
    const row = judged(atPrGate('7', 70), { 70: state });
    expect(row).toMatchObject({ blocked: 'PR review', blockedGate: 'pr', prReady: true, gatePrNote: note });
    // 4b: the latest PR's state says why it is not known.
    expect(row.pr).toEqual({ number: 70, merged: false, state: 'not checked', reason: (state as { reason: string }).reason });
  });

  it('4b: `pr.merged` is the forge\'s word, with no `merged` flag in pr_history', () => {
    const row = judged(statusYaml('7', { 'plan-approval': { status: 'approved' } }, [{ pr_number: 70 }]), { 70: MERGED });
    expect(row.pr).toEqual({ number: 70, merged: true, state: 'merged' });
  });

  it('adopter shape 2: the base\'s stale file (gate tied to merged #1) on a new branch is not blocked', () => {
    // The file came with the branch; PR #2 (open) is not on record in it.
    expect(judged(atPrGate('7', 1), { 1: MERGED, 2: OPEN })).toMatchObject({
      blocked: null, blockedGate: null, prReady: false, gatePrNote: 'PR #1 merged',
    });
  });

  describe('S5: a non-`pr` gate ends with the merge only when requested 5 minutes before it', () => {
    const verify = (requestedAt: string) => statusYaml('7', {
      pr: { status: 'approved', pr: 70 },
      'verify-approval': { status: 'pending', requested_at: requestedAt, pr: 70 },
    }, [{ pr_number: 70 }]);
    const merged = Date.parse(MERGED_AT);

    it.each([
      ['after the merge', iso(merged + 10 * MINUTE), 'verify-approval'],
      ['4 minutes before (a slow clock)', iso(merged - 4 * MINUTE), 'verify-approval'],
      ['10 minutes before', iso(merged - 10 * MINUTE), null],
    ])('requested %s → blockedGate %s', (_label, requestedAt, gate) => {
      expect(judged(verify(requestedAt), { 70: MERGED }).blockedGate).toBe(gate);
    });

    it('a `pr` gate ends at any timing', () => {
      const yaml = statusYaml('7', { pr: { status: 'pending', requested_at: iso(merged + 60 * MINUTE), pr: 70 } }, [{ pr_number: 70 }]);
      expect(judged(yaml, { 70: MERGED }).blockedGate).toBeNull();
    });

    it('a legacy `verify-approval` with no `pr` is tied to no PR, and waits', () => {
      const yaml = statusYaml('7', { 'verify-approval': { status: 'pending', requested_at: iso(merged - 60 * MINUTE) } }, [{ pr_number: 70 }]);
      expect(judged(yaml, { 70: MERGED })).toMatchObject({ blockedGate: 'verify-approval', gatePrNote: null });
    });
  });

  it('the first gate still waiting is the blocking one, after one the PR ended', () => {
    const yaml = statusYaml('7', {
      pr: { status: 'pending', requested_at: REQUESTED, pr: 70 },
      'verify-approval': { status: 'pending', requested_at: '2026-11-26T11:00:00Z', pr: 70 },
    }, [{ pr_number: 70 }]);
    expect(judged(yaml, { 70: MERGED })).toMatchObject({
      blocked: 'verify review', blockedGate: 'verify-approval', blockedSince: '2026-11-26T11:00:00Z',
      prReady: false, gatePrNote: null,
    });
  });

  describe('an older porch\'s `--merged` record (contract 12)', () => {
    it('ends the `pr` gate when the forge was not read, or its read failed', () => {
      for (const states of [{}, { 70: UNAVAILABLE }]) {
        expect(judged(atPrGate('7', 70, { merged: true }), states)).toMatchObject({
          blocked: null, blockedGate: null, prReady: false, gatePrNote: 'PR #70 merged',
          pr: { number: 70, merged: true },
        });
      }
    });

    it('gives way to the forge\'s answer when there is one', () => {
      expect(judged(atPrGate('7', 70, { merged: true }), { 70: OPEN })).toMatchObject({
        blockedGate: 'pr', prReady: true, pr: { number: 70, merged: false, state: 'open' },
      });
    });

    it('does not end a non-`pr` gate: no forge merge time is known to judge it by', () => {
      const yaml = statusYaml('7', { 'verify-approval': { status: 'pending', requested_at: REQUESTED, pr: 70 } }, [{ pr_number: 70, merged: true }]);
      expect(judged(yaml).blockedGate).toBe('verify-approval');
    });
  });

  it('prGatePr: the `pr` gate\'s recorded PR, else the last pr_history entry, else null', () => {
    expect(judged(atPrGate('7', 70, { gatePr: 69 })).prGatePr).toBe(69);
    expect(judged(atPrGate('7', 70, { gatePr: null })).prGatePr).toBe(70);
    expect(judged(statusYaml('7', { 'spec-approval': { status: 'pending', requested_at: REQUESTED } })).prGatePr).toBeNull();
  });

  it('a legacy `pr` gate with no `pr` is tied to the last pr_history entry', () => {
    expect(judged(atPrGate('7', 70, { gatePr: null }), { 70: MERGED }).blockedGate).toBeNull();
  });

  it('with nothing known, the rows are exactly the file-only first pass', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-overlay-'));
    try {
      const fixtures = [
        atPrGate('101', 70),
        atPrGate('102', 71, { merged: false }),
        statusYaml('103', { 'spec-approval': { status: 'pending', requested_at: REQUESTED } }),
        statusYaml('104', { pr: { status: 'pending' } }, [{ pr_number: 72 }]),
      ];
      fixtures.forEach((yaml, i) => writeBuilder(ws, String(101 + i), yaml));
      const firstPass = discoverBuilders(ws);
      const judgedRows = discoverBuildersWithStatus(ws).map(({ builder, parsed }) => {
        applyGatePrOverlay(builder, parsed!, () => undefined);
        return builder;
      });
      const shown = (b: OverviewBuilder) => [b.id, b.blocked, b.blockedGate, b.blockedSince, b.prReady, b.pr];
      expect(judgedRows.map(shown)).toEqual(firstPass.map(shown));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// OverviewCache: where each state comes from, and what it costs (S3)
// ---------------------------------------------------------------------------------------------

function writeBuilder(ws: string, id: string, yaml: string): void {
  const projectDir = path.join(ws, '.builders', `spir-${id}`, 'codev', 'projects', `${id}-x`);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'status.yaml'), yaml);
}

const openPr = (n: number) => ({
  number: n, title: `PR ${n}`, url: `https://example.test/pull/${n}`, reviewDecision: 'REVIEW_REQUIRED',
  body: '', createdAt: '2026-11-25T00:00:00Z', author: { login: 'alice' }, reviewRequests: [], isDraft: false,
});
const mergedPr = (n: number): MergedPrItem => ({
  number: n, title: `PR ${n}`, url: `https://example.test/pull/${n}`, body: '',
  createdAt: '2026-11-25T00:00:00Z', mergedAt: MERGED_AT, headRefName: `builder/spir-${n}`,
});
const ok = (data: unknown): OverviewFetchResult => ({ data, error: null });
const fail = (stderr: string): OverviewFetchResult => ({
  data: null,
  error: { message: `Command failed: ${stderr}`, stderr, exitCode: 1, timedOut: false },
});

/** What the forge's lists hold; the bundle's halves are built from it on every fetch. */
const lists = { open: [] as number[], merged: [] as number[] };

function serveLists(): void {
  fake.behaviour = {
    'overview-bundle:open': async () => ok({ prs: lists.open.map(openPr), issues: [] } satisfies OverviewBundleOpen),
    'overview-bundle:recent': async () => ok({ recentlyClosed: [], recentlyMerged: lists.merged.map(mergedPr) } satisfies OverviewBundleRecent),
    'user-identity': async () => ok('octocat'),
  };
}

let tmpDir: string;
let ws: string;
let clock: number;
const now = () => clock;
/** The injected reader's calls, by PR number, and its answers. */
let reads: number[];
let answers: Record<number, PrState>;
let readHook: ((n: number, options: PrStateReadOptions) => Promise<void>) | null;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-overview-'));
  dbState.globalDbPath = path.join(tmpDir, 'global.db');
  ws = path.join(tmpDir, 'ws');
  fs.mkdirSync(ws);
  clock = Date.parse('2026-11-26T12:00:00Z');
  fake.calls.length = 0;
  lists.open = [];
  lists.merged = [];
  serveLists();
  reads = [];
  answers = {};
  readHook = null;
  setPrStateReaderForTests(async (n, options) => {
    reads.push(n);
    if (readHook) await readHook(n, options);
    return answers[n] ?? UNAVAILABLE;
  });
});

afterEach(() => {
  setPrStateReaderForTests(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A cache whose every `getOverview` builds afresh, and the one builder row it lists. */
function cacheFor(): OverviewCache {
  return unshared(new OverviewCache({ now }));
}
async function row(cache: OverviewCache, id = '7'): Promise<OverviewBuilder> {
  const overview = await cache.getOverview(ws);
  return overview.builders.find((b) => b.id === id)!;
}

describe('OverviewCache judges gates by PR state (S1, S2, S3)', () => {
  it('S3: a PR in the open list costs no read, and the gate waits', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    lists.open = [70];
    expect(await row(cacheFor())).toMatchObject({ blockedGate: 'pr', prReady: true, pr: { number: 70, state: 'open', merged: false } });
    expect(reads).toEqual([]);
  });

  it('S1/S3: a PR in the recently-merged list costs no read, ends the gate, and stays merged after it leaves the list', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    lists.merged = [70];
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({
      blocked: null, blockedGate: null, blockedSince: null, prReady: false, gatePrNote: 'PR #70 merged',
      pr: { number: 70, merged: true, state: 'merged' },
    });
    lists.merged = [];
    clock += SEARCH_TTL_MS * 10;
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged' });
    expect(reads).toEqual([]);
  });

  it('S3: a PR in neither list costs one pr-view, and none on the next builds; merged is never re-read', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    answers[70] = MERGED;
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged', pr: { merged: true, state: 'merged' } });
    expect(reads).toEqual([70]);
    clock += LIST_TTL_MS * 100;
    await row(cache);
    expect(reads).toEqual([70]);
  });

  it('S3: an open answer is not re-read, and becomes merged once the merged list holds the PR, at no cost', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    answers[70] = OPEN;
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({ blockedGate: 'pr', prReady: true });
    clock += LIST_TTL_MS * 10;
    expect(await row(cache)).toMatchObject({ blockedGate: 'pr' });
    lists.merged = [70];
    clock += SEARCH_TTL_MS;
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged' });
    expect(reads).toEqual([70]);
  });

  it('an open answer is read again after its hold: a merge the merged list never showed still ends the gate', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    answers[70] = OPEN;
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({ blockedGate: 'pr', prReady: true });
    // The PR merges while Tower builds nothing for a day: the merge is out of the list's window.
    answers[70] = MERGED;
    clock += OPEN_PR_STATE_TTL_MS - 1;
    expect(await row(cache)).toMatchObject({ blockedGate: 'pr' });
    expect(reads).toEqual([70]);
    clock += 1;
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged', pr: { merged: true, state: 'merged' } });
    expect(reads).toEqual([70, 70]);
    clock += OPEN_PR_STATE_TTL_MS * 10;
    await row(cache);
    expect(reads).toEqual([70, 70]);
  });

  it('a PR in both lists (the open list fetched before the merge) is merged, at no cost', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    lists.open = [70];
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({ blockedGate: 'pr', prReady: true });
    // The open list is still held (its period has not passed) when the merged list is refetched.
    lists.merged = [70];
    clock += SEARCH_TTL_MS;
    lists.open = [70];
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged', pr: { merged: true, state: 'merged' } });
    expect(reads).toEqual([]);
  });

  it('S2/S3: a failed read keeps the gate waiting with its reason, and is re-read only after a list period', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({
      blocked: 'PR review', blockedGate: 'pr', prReady: true,
      gatePrNote: 'PR state not checked: unavailable: gh: could not resolve host',
      pr: { number: 70, merged: false, state: 'not checked', reason: 'unavailable: gh: could not resolve host' },
    });
    clock += LIST_TTL_MS - 1;
    await row(cache);
    expect(reads).toEqual([70]);
    clock += 1;
    answers[70] = MERGED;
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged' });
    expect(reads).toEqual([70, 70]);
  });

  it('S3: closed holds until the PR shows up open again; once it leaves the open list it is read again', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    answers[70] = CLOSED;
    const cache = cacheFor();
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 closed' });
    clock += LIST_TTL_MS * 10;
    await row(cache);
    expect(reads).toEqual([70]);
    lists.open = [70]; // reopened
    clock += LIST_TTL_MS;
    expect(await row(cache)).toMatchObject({ blockedGate: 'pr', prReady: true });
    expect(reads).toEqual([70]);
    lists.open = [];
    answers[70] = MERGED;
    clock += LIST_TTL_MS;
    expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged' });
    expect(reads).toEqual([70, 70]);
  });

  it('one read per distinct PR: two builders on one PR, and concurrent builds, share it', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    writeBuilder(ws, '8', atPrGate('8', 70));
    answers[70] = MERGED;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    readHook = () => gate;
    const cache = new OverviewCache({ now });
    const builds = [
      cache.getOverview(ws, new Set(['builder-spir-7'])),
      cache.getOverview(ws, new Set(['builder-spir-8'])),
      cache.getOverview(ws),
    ];
    // Let every build reach its read before the read answers.
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const done = await Promise.all(builds);
    expect(reads).toEqual([70]);
    expect(done[2].builders.map((b) => b.blockedGate)).toEqual([null, null]);
  });

  it('S1: the stale file on a new branch, with its new PR open: not blocked, and the new PR listed', async () => {
    writeBuilder(ws, '7', atPrGate('7', 1));
    lists.merged = [1];
    lists.open = [2];
    const overview = await cacheFor().getOverview(ws);
    expect(overview.builders[0]).toMatchObject({ blockedGate: null, prReady: false, gatePrNote: 'PR #1 merged', prGatePr: 1 });
    expect(overview.pendingPRs.map((pr) => pr.id)).toEqual(['2']);
    expect(reads).toEqual([]);
  });

  it('S5 in the overview: a legacy post-merge verify-approval stays blocked', async () => {
    writeBuilder(ws, '7', statusYaml('7', {
      pr: { status: 'approved', pr: 70 },
      'verify-approval': { status: 'pending', requested_at: iso(Date.parse(MERGED_AT) - 4 * MINUTE), pr: 70 },
    }, [{ pr_number: 70 }]));
    lists.merged = [70];
    expect(await row(cacheFor())).toMatchObject({ blockedGate: 'verify-approval', pr: { merged: true, state: 'merged' } });
  });

  it('the latest PR is read for `pr.state` even with no gate waiting (4b)', async () => {
    writeBuilder(ws, '7', statusYaml('7', { 'plan-approval': { status: 'approved' } }, [{ pr_number: 70 }]));
    answers[70] = MERGED;
    expect((await row(cacheFor())).pr).toEqual({ number: 70, merged: true, state: 'merged' });
    expect(reads).toEqual([70]);
  });

  it('a builder with no PR on record costs nothing', async () => {
    writeBuilder(ws, '7', statusYaml('7', { 'spec-approval': { status: 'pending', requested_at: REQUESTED } }));
    expect(await row(cacheFor())).toMatchObject({ blockedGate: 'spec-approval', gatePrNote: null, prGatePr: null, pr: null });
    expect(reads).toEqual([]);
  });

  it('pr-view disabled: not checked, with no read', async () => {
    fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ forge: { 'pr-view': null } }));
    writeBuilder(ws, '7', atPrGate('7', 70));
    expect(await row(cacheFor())).toMatchObject({ blockedGate: 'pr', gatePrNote: 'PR state not checked: pr-view disabled' });
    expect(reads).toEqual([]);
  });

  describe('the rate-limit budget', () => {
    it('S2: while the budget is suspended (by a list), no read is made: rate-limited until T', async () => {
      writeBuilder(ws, '7', atPrGate('7', 70));
      fake.behaviour['overview-bundle:open'] = async () => fail(RATE_LIMITED);
      const until = iso(clock + SUSPENSION_FALLBACK_MS);
      expect(await row(cacheFor())).toMatchObject({
        blockedGate: 'pr', gatePrNote: `PR state not checked: rate-limited until ${until}`,
      });
      expect(reads).toEqual([]);
    });

    it('a rate-limited pr-view suspends the budget: shown until T, and nothing is read before then', async () => {
      writeBuilder(ws, '7', atPrGate('7', 70));
      readHook = async (_n, options) => { options.onForgeError?.(RATE_LIMITED); };
      answers[70] = { state: 'not checked', reason: 'rate-limited' };
      const cache = cacheFor();
      const until = iso(clock + SUSPENSION_FALLBACK_MS);
      expect(await row(cache)).toMatchObject({ gatePrNote: `PR state not checked: rate-limited until ${until}` });
      clock += LIST_TTL_MS; // the failure's hold has passed; the suspension has not
      expect(await row(cache)).toMatchObject({ gatePrNote: `PR state not checked: rate-limited until ${until}` });
      expect(reads).toEqual([70]);
      clock += SUSPENSION_FALLBACK_MS;
      readHook = null;
      answers[70] = MERGED;
      expect(await row(cache)).toMatchObject({ blockedGate: null, gatePrNote: 'PR #70 merged' });
      expect(reads).toEqual([70, 70]);
    });
  });

  it('peekForgeFacts holds the read answers beside the lists, and dispatches nothing', async () => {
    writeBuilder(ws, '7', atPrGate('7', 70));
    writeBuilder(ws, '8', atPrGate('8', 80));
    lists.open = [90];
    answers[70] = MERGED;
    const cache = cacheFor();
    await cache.getOverview(ws);
    const calls = fake.calls.length;
    const facts = cache.peekForgeFacts(ws);
    expect(facts.prStates).toEqual(new Map<number, PrState>([[70, MERGED], [80, UNAVAILABLE], [90, OPEN]]));
    // A failure is held for a list period only.
    clock += LIST_TTL_MS;
    expect(cache.peekForgeFacts(ws).prStates.has(80)).toBe(false);
    expect(fake.calls).toHaveLength(calls);
    expect(reads).toEqual([70, 80]);
  });
});
