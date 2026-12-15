import { describe, it, expect } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NO_INPUT_BOX_WORDS } from '@cluesmith/codev-sdk/builder-helpers';
import { buildItems, NeedsAttentionList } from '../components/NeedsAttentionList.js';
import type { OverviewPR, OverviewBuilder, ArchitectState } from '@cluesmith/codev-types';
import type { ServedAgentState } from '@cluesmith/codev-types';

function makePR(overrides: Partial<OverviewPR> = {}): OverviewPR {
  return {
    id: '100',
    title: 'PR title',
    url: 'https://github.com/org/repo/pull/100',
    reviewStatus: 'REVIEW_REQUIRED',
    linkedIssue: '42',
    createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
    reviewRequests: [],
    isDraft: false,
    ...overrides,
  };
}

function makeBuilder(overrides: Partial<OverviewBuilder> = {}): OverviewBuilder {
  return {
    id: 'bugfix-42',
    issueId: '42',
    issueTitle: 'Issue 42',
    phase: 'review',
    protocolPhase: 'review',
    mode: 'strict',
    gates: {},
    worktreePath: '/path',
    roleId: 'builder-bugfix-42',
    protocol: 'bugfix',
    planPhases: [],
    progress: 0.5,
    blocked: null,
    blockedGate: null,
    blockedSince: null,
    startedAt: null,
    idleMs: 0,
    lastDataAt: null,
    spawnedByArchitect: 'main',
    prReady: false,
    area: '',
    ...overrides,
  };
}

describe('NeedsAttentionList buildItems — PR gating (issue #844)', () => {
  it('excludes a PR whose builder is still in CMAP review (not yet at pr gate)', () => {
    const prs = [makePR({ id: '100', linkedIssue: '42' })];
    const builders = [makeBuilder({ issueId: '42', blocked: null })];

    const items = buildItems(prs, builders);

    expect(items.find(i => i.key === 'pr-100')).toBeUndefined();
  });

  it('includes a PR once the builder signals prReady', () => {
    const prs = [makePR({ id: '100', linkedIssue: '42' })];
    const builders = [
      makeBuilder({
        issueId: '42',
        blocked: 'PR review',
        blockedGate: 'pr',
        blockedSince: new Date('2026-01-02T00:00:00Z').toISOString(),
        prReady: true,
      }),
    ];

    const items = buildItems(prs, builders);

    expect(items.find(i => i.key === 'pr-100')).toBeDefined();
  });

  it('emits the PR exactly once when builder signals prReady (no dedupe double-count)', () => {
    const prs = [makePR({ id: '100', linkedIssue: '42' })];
    const builders = [
      makeBuilder({
        issueId: '42',
        blocked: 'PR review',
        blockedGate: 'pr',
        blockedSince: new Date('2026-01-02T00:00:00Z').toISOString(),
        prReady: true,
      }),
    ];

    const items = buildItems(prs, builders);

    expect(items.filter(i => i.issueOrPR === '#100')).toHaveLength(1);
  });

  it('surfaces a BUGFIX PR via the pr gate (post-#887, gate-authoritative shape)', () => {
    // #887 gave BUGFIX a `pr` gate, so a prReady BUGFIX builder carries
    // blocked='PR review' + blockedSince (gate-authoritative). The PR surfaces
    // as a PR row, and its wait time is the gate-requested time — not createdAt.
    const createdAt = new Date('2026-01-01T00:00:00Z').toISOString();
    const blockedSince = new Date('2026-01-02T00:00:00Z').toISOString();
    const prs = [makePR({ id: '111', linkedIssue: '42', createdAt })];
    const builders = [
      makeBuilder({
        issueId: '42',
        protocol: 'bugfix',
        phase: 'review',
        blocked: 'PR review',
        blockedGate: 'pr',
        blockedSince,
        prReady: true,
      }),
    ];

    const items = buildItems(prs, builders);
    const row = items.find(i => i.key === 'pr-111');

    expect(row).toBeDefined();
    expect(row!.waitingSince).toBe(blockedSince);
  });

  it('surfaces a human-authored PR (no matching builder) only when reviewStatus is REVIEW_REQUIRED, using pr.createdAt', () => {
    const createdAt = new Date('2026-01-03T00:00:00Z').toISOString();
    const required = makePR({ id: '200', linkedIssue: null, reviewStatus: 'REVIEW_REQUIRED', createdAt });
    const approved = makePR({ id: '201', linkedIssue: null, reviewStatus: 'APPROVED' });

    const items = buildItems([required, approved], []);
    const row = items.find(i => i.key === 'pr-200');

    expect(row).toBeDefined();
    // Unaffiliated PR has no gate signal — wait time falls back to createdAt.
    expect(row!.waitingSince).toBe(createdAt);
    expect(items.find(i => i.key === 'pr-201')).toBeUndefined();
  });

  it('still surfaces other gate-pending builders (spec/plan/dev review)', () => {
    const prs: OverviewPR[] = [];
    const builders = [
      makeBuilder({
        id: 'spir-99',
        issueId: '99',
        blocked: 'spec review',
        blockedGate: 'spec-approval',
        blockedSince: new Date('2026-01-02T00:00:00Z').toISOString(),
      }),
    ];

    const items = buildItems(prs, builders);

    expect(items.find(i => i.key === 'gate-spir-99')).toBeDefined();
  });

  it('treats a PR whose linkedIssue does not match any builder as unaffiliated', () => {
    // PR claims to link issue 42, but no builder is tracking issue 42 — treat
    // it the same as a human-authored PR (surface only if reviewStatus needs it).
    const prs = [makePR({ id: '300', linkedIssue: '42', reviewStatus: 'APPROVED' })];
    const builders: OverviewBuilder[] = [];

    const items = buildItems(prs, builders);

    expect(items.find(i => i.key === 'pr-300')).toBeUndefined();
  });

  it('uses the builder blockedSince (not pr.createdAt) as waitingSince for affiliated PRs', () => {
    const createdAt = new Date('2026-01-01T00:00:00Z').toISOString();
    const blockedSince = new Date('2026-01-05T12:00:00Z').toISOString();
    const prs = [makePR({ id: '400', linkedIssue: '42', createdAt })];
    const builders = [
      makeBuilder({ issueId: '42', blocked: 'PR review', blockedGate: 'pr', blockedSince, prReady: true }),
    ];

    const items = buildItems(prs, builders);
    const pr = items.find(i => i.key === 'pr-400');

    expect(pr).toBeDefined();
    expect(pr!.waitingSince).toBe(blockedSince);
  });

  it('lists a prReady builder as its own gate row when the read list lacks its PR (#2361; #927 gave it none)', () => {
    // #927: a builder never stands in for a PR that has a row. Its PR absent
    // from a read list (pagination, cache, not listed yet) has no row, so the
    // builder is listed as its own gate row: it still waits on a person.
    const blockedSince = new Date('2026-01-05T12:00:00Z').toISOString();
    const prs = [makePR({ id: '7', linkedIssue: '99', reviewStatus: 'APPROVED' })];
    const builders = [
      makeBuilder({
        id: 'bugfix-42',
        issueId: '42',
        protocol: 'bugfix',
        blocked: 'PR review',
        blockedGate: 'pr',
        blockedSince,
        prReady: true,
        prGatePr: 100,
      }),
    ];

    expect(buildItems(prs, builders)).toEqual([{
      key: 'gate-bugfix-42', issueOrPR: '#42', title: 'Issue 42', kind: 'PR review', kindClass: 'attention-kind--pr', waitingSince: blockedSince,
    }]);
  });

  it('lists a prReady gated builder (AIR/SPIR shape) as its own gate row when the list is empty (#2361)', () => {
    const prs: OverviewPR[] = [];
    const builders = [
      makeBuilder({
        id: 'air-42',
        issueId: '42',
        protocol: 'air',
        blocked: 'PR review',
        blockedGate: 'pr',
        blockedSince: new Date('2026-01-05T12:00:00Z').toISOString(),
        prReady: true,
      }),
    ];

    expect(buildItems(prs, builders).map(i => i.key)).toEqual(['gate-air-42']);
  });

  it('does NOT list a merged PR or its builder: the PR is off the open list, Tower clears prReady', () => {
    // The open list never holds a merged PR, and Tower's gate overlay (Spec
    // 1229) ends the `pr` gate its PR's merge decided: prReady false, nothing
    // blocked, the note says so. Neither a PR row nor a gate row.
    const prs: OverviewPR[] = [];
    const builders = [
      makeBuilder({
        id: 'spir-1842',
        issueId: '1842',
        protocol: 'spir',
        blocked: null,
        blockedGate: null,
        blockedSince: null,
        prReady: false,
        prGatePr: 1900,
        gatePrNote: 'PR #1900 merged',
        pr: { number: 1900, merged: true, state: 'merged' },
      }),
    ];

    expect(buildItems(prs, builders)).toEqual([]);
  });

  it('surfaces a verify-approval-pending builder as a gate row labeled "verify review" (#927)', () => {
    // Post-merge human gate. prReady=false (pr gate not pending); `blocked` is
    // set by the server's GATE_LABELS. Surfaces as a gate row, not a PR row,
    // with the verify styling class.
    const prs: OverviewPR[] = [];
    const blockedSince = new Date('2026-01-06T08:00:00Z').toISOString();
    const builders = [
      makeBuilder({
        id: 'spir-77',
        issueId: '77',
        protocol: 'spir',
        phase: 'verify',
        blocked: 'verify review',
        blockedGate: 'verify-approval',
        blockedSince,
        prReady: false,
      }),
    ];

    const items = buildItems(prs, builders);
    const row = items.find(i => i.key === 'gate-spir-77');

    expect(row).toBeDefined();
    expect(row!.kind).toBe('verify review');
    expect(row!.kindClass).toBe('attention-kind--verify');
    expect(row!.waitingSince).toBe(blockedSince);
  });

  it('surfaces a dev-approval-pending builder as a gate row with --dev styling (#931, PIR)', () => {
    // PIR's pre-PR human gate. The overview server's GATE_LABELS maps
    // dev-approval → "dev review"; gateKindClass must map that label to
    // attention-kind--dev so the row renders with its own color. Before #931
    // there was no `case 'dev review'`, so it fell through to the default
    // attention-kind--plan (the plan gate's color) — this guards against that.
    const prs: OverviewPR[] = [];
    const blockedSince = new Date('2026-01-06T08:00:00Z').toISOString();
    const builders = [
      makeBuilder({
        id: 'pir-88',
        issueId: '88',
        protocol: 'pir',
        phase: 'implement',
        blocked: 'dev review',
        blockedGate: 'dev-approval',
        blockedSince,
        prReady: false,
      }),
    ];

    const items = buildItems(prs, builders);
    const row = items.find(i => i.key === 'gate-pir-88');

    expect(row).toBeDefined();
    expect(row!.kind).toBe('dev review');
    expect(row!.kindClass).toBe('attention-kind--dev');
    // The user-visible symptom of #931 was dev rows being indistinguishable
    // from plan rows. Guard that dev maps to its OWN class, never the plan
    // class (the old default fallthrough). The class carries a distinct color
    // (--status-implementing vs plan's --status-error) defined in index.css.
    expect(row!.kindClass).not.toBe('attention-kind--plan');
    expect(row!.waitingSince).toBe(blockedSince);
  });

  it('does NOT double-emit when both the PR and the builder are present', () => {
    // Regression guard for the dedupe invariant after the missing-PR fallback
    // was added: when the PR IS emitted, the builder loop must skip.
    const prs = [makePR({ id: '500', linkedIssue: '42' })];
    const builders = [
      makeBuilder({
        id: 'bugfix-42',
        issueId: '42',
        blocked: 'PR review',
        blockedGate: 'pr',
        blockedSince: new Date('2026-01-02T00:00:00Z').toISOString(),
        prReady: true,
      }),
    ];

    const items = buildItems(prs, builders);

    expect(items).toHaveLength(1);
    expect(items[0].key).toBe('pr-500');
  });
});

describe('NeedsAttentionList buildItems — the PR list could not be read (#2315)', () => {
  const blockedSince = new Date('2026-01-02T00:00:00Z').toISOString();
  const atPrGate = makeBuilder({ id: 'b-1', blocked: 'PR review', blockedGate: 'pr', blockedSince, prReady: true });

  it('lists a builder at the pr gate as its own row, unlinked, while the PR list is unread', () => {
    expect(buildItems(null, [atPrGate])).toEqual([{
      key: 'gate-b-1', issueOrPR: '#42', title: 'Issue 42', kind: 'PR review', kindClass: 'attention-kind--pr', waitingSince: blockedSince,
    }]);
  });

  it('keeps such a builder to its PR row when the list holds its PR (#927), and its own row when not (#2361)', () => {
    expect(buildItems([makePR({ id: '111', linkedIssue: '42' })], [atPrGate]).map(i => i.key)).toEqual(['pr-111']);
    expect(buildItems([], [atPrGate]).map(i => i.key)).toEqual(['gate-b-1']);
  });
});

describe('NeedsAttentionList buildItems — the PR list was read but lacks the builder\'s PR (#2361)', () => {
  const GATE_SINCE = new Date('2026-01-02T00:00:00Z').toISOString();
  const atPrGate = (overrides: Partial<OverviewBuilder> = {}) =>
    makeBuilder({ id: 'b-1', blocked: 'PR review', blockedGate: 'pr', blockedSince: GATE_SINCE, prReady: true, prGatePr: 100, ...overrides });
  const unrelated = makePR({ id: '7', linkedIssue: '99', reviewStatus: 'APPROVED' });
  const keys = (prs: OverviewPR[] | null, builders: OverviewBuilder[]) => buildItems(prs, builders).map(i => i.key);

  it('gives the same one gate row whether the list was unread or read without the PR', () => {
    const unread = buildItems(null, [atPrGate()]);
    expect(unread).toHaveLength(1);
    expect(buildItems([unrelated], [atPrGate()])).toEqual(unread);
    expect(buildItems([], [atPrGate()])).toEqual(unread);
  });

  it('turns into the PR row alone on the next read that holds the PR', () => {
    expect(keys([unrelated], [atPrGate()])).toEqual(['gate-b-1']);
    expect(keys([unrelated, makePR({ id: '100', linkedIssue: '42' })], [atPrGate()])).toEqual(['pr-100']);
  });

  it('knows its PR by the gate\'s number, whatever issue the PR links: one row, aged from the gate', () => {
    for (const linkedIssue of [null, '7']) {
      const own = makePR({ id: '100', linkedIssue, reviewStatus: 'REVIEW_REQUIRED', createdAt: new Date('2026-01-01T00:00:00Z').toISOString() });
      const items = buildItems([own], [atPrGate()]);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ key: 'pr-100', waitingSince: GATE_SINCE });
    }
  });

  it('with no recorded PR number, takes a listed PR linked to its issue as its own, else lists its gate row', () => {
    for (const prGatePr of [null, undefined]) {
      expect(keys([makePR({ id: '5', linkedIssue: '42' })], [atPrGate({ prGatePr })])).toEqual(['pr-5']);
      expect(keys([unrelated], [atPrGate({ prGatePr })])).toEqual(['gate-b-1']);
    }
  });

  it('lists its gate row beside a follow-on PR on its issue, which keeps its own terms', () => {
    const followOn = makePR({ id: '101', linkedIssue: '42', reviewStatus: 'REVIEW_REQUIRED', createdAt: new Date('2026-01-03T00:00:00Z').toISOString() });
    expect(keys([followOn], [atPrGate()])).toEqual(['gate-b-1', 'pr-101']);
  });

  it('lists a builder with no issue by its id, and by its PR\'s row once the list holds it', () => {
    const noIssue = atPrGate({ issueId: null, issueTitle: null });
    expect(buildItems([unrelated], [noIssue])).toMatchObject([{ key: 'gate-b-1', issueOrPR: 'b-1', title: 'b-1' }]);
    expect(keys([makePR({ id: '100', linkedIssue: null })], [noIssue])).toEqual(['pr-100']);
  });
});

describe('NeedsAttentionList buildItems — non-core gates (#1779)', () => {
  it.each([
    ['experiment review', 'experiment-complete'],
    ['maintenance review', 'maintain-complete'],
    ['scope review', 'scope-approval'],
    ['research review', 'research-complete'],
  ])('styles a %s row with the neutral --other class, not the plan colour', (blocked, blockedGate) => {
    const blockedSince = new Date('2026-01-06T08:00:00Z').toISOString();
    const builders = [makeBuilder({ id: 'b-1', blocked, blockedGate, blockedSince })];

    const row = buildItems([], builders).find(i => i.key === 'gate-b-1');

    expect(row).toBeDefined();
    expect(row!.kind).toBe(blocked);
    expect(row!.kindClass).toBe('attention-kind--other');
  });

  it('styles an unknown gate label neutrally, never as the plan gate', () => {
    const blockedSince = new Date('2026-01-06T08:00:00Z').toISOString();
    const builders = [makeBuilder({ id: 'b-9', blocked: 'security review', blockedGate: 'security-approval', blockedSince })];

    const row = buildItems([], builders).find(i => i.key === 'gate-b-9');

    expect(row).toBeDefined();
    expect(row!.kind).toBe('security review');
    expect(row!.kindClass).toBe('attention-kind--other');
  });
});

describe('NeedsAttentionList buildItems — agent rows (Spec 1595)', () => {
  const NOW = new Date('2026-01-10T12:00:00Z').getTime();
  const since = new Date(NOW - 3 * 60_000).toISOString();
  const fresh = new Date(NOW - 30_000).toISOString();
  function served(state: ServedAgentState['state']): ServedAgentState {
    return { state, since, source: 'harness', alive: state !== 'dead', activity: null, activityAt: since, backgroundWork: false };
  }
  function architect(name: string, state: ServedAgentState['state']): ArchitectState {
    return { name, port: 0, pid: 0, terminalId: `t-${name}`, lastDataAt: fresh, agentState: served(state) } as unknown as ArchitectState;
  }

  it('lists needs-input and dead builders, not idle or working ones', () => {
    const builders = [
      makeBuilder({ id: 'b-1', issueId: '1', issueTitle: 'one', lastDataAt: fresh, agentState: served('needs-input') }),
      makeBuilder({ id: 'b-2', issueId: '2', issueTitle: 'two', lastDataAt: fresh, agentState: served('dead') }),
      makeBuilder({ id: 'b-3', issueId: '3', issueTitle: 'three', lastDataAt: fresh, agentState: served('idle') }),
      makeBuilder({ id: 'b-4', issueId: '4', issueTitle: 'four', lastDataAt: fresh, agentState: served('working') }),
    ];
    const items = buildItems([], builders, [], NOW);
    // Issue #2336: nor one that only has a background task running.
    const background = makeBuilder({ id: 'b-5', lastDataAt: fresh, agentState: { ...served('idle'), backgroundWork: true } });
    expect(buildItems([], [background], [], NOW)).toEqual([]);
    expect(items.map(i => [i.key, i.kind, i.kindClass, i.waitingSince])).toEqual([
      ['agent-b-1', 'Needs input', 'attention-kind--needs-input', since],
      ['agent-b-2', 'Agent exited', 'attention-kind--dead', since],
    ]);
  });

  it('lists an architect at a prompt or dead under its name, never an idle one (SC13)', () => {
    const architects = [architect('main', 'needs-input'), architect('ob', 'dead'), architect('casa', 'idle')];
    const items = buildItems([], [], architects, NOW);
    expect(items.map(i => [i.issueOrPR, i.title, i.kind])).toEqual([
      ['architect', 'main', 'Needs input'],
      ['architect', 'ob', 'Agent exited'],
    ]);
  });

  it('leaves a builder at a porch gate to its gate row', () => {
    const blockedSince = new Date(NOW - 60 * 60_000).toISOString();
    const builders = [makeBuilder({ id: 'b-1', blocked: 'plan review', blockedGate: 'plan-approval', blockedSince, agentState: served('needs-input') })];
    expect(buildItems([], builders, [], NOW).map(i => i.key)).toEqual(['gate-b-1']);
  });

  // Issue #2146: Tower's own needs-input for an agent at a dialog only a person answers.
  const DIALOG = 'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal';
  function atDialog(): ServedAgentState {
    return { ...served('needs-input'), source: 'tower', needsInput: { kind: 'dialog', summary: DIALOG } };
  }

  it('names a builder or architect at a dialog as such, with the dialog in words on hover', () => {
    const builders = [makeBuilder({ id: 'b-1', issueId: '1', issueTitle: 'one', lastDataAt: fresh, agentState: atDialog() })];
    const architects = [{ ...architect('main', 'needs-input'), agentState: atDialog() }];
    const items = buildItems([], builders, architects, NOW);
    expect(items.map(i => [i.key, i.kind, i.kindClass, i.kindDetail])).toEqual([
      ['agent-b-1', 'At a dialog', 'attention-kind--needs-input', DIALOG],
      ['architect-main', 'At a dialog', 'attention-kind--needs-input', DIALOG],
    ]);
  });

  it('lists a builder at a dialog even beside its porch gate: it cannot act on the gate until a person chooses', () => {
    const blockedSince = new Date(NOW - 60 * 60_000).toISOString();
    const builders = [makeBuilder({ id: 'b-1', blocked: 'plan review', blockedGate: 'plan-approval', blockedSince, agentState: atDialog() })];
    expect(buildItems([], builders, [], NOW).map(i => [i.key, i.kind])).toEqual([['gate-b-1', 'plan review'], ['agent-b-1', 'At a dialog']]);
  });

  // Issue #2214: served as a dialog is, but it may be a changed look, or an app that exited to a shell.
  it('claims no dialog for an agent in whose terminal no input box is found: its own label, what to do on hover, and its place beside a gate', () => {
    const agentState: ServedAgentState = { ...served('needs-input'), source: 'tower', needsInput: { kind: 'dialog', screen: 'no-input-box', summary: 'no input box found' } };
    const blockedSince = new Date(NOW - 60 * 60_000).toISOString();
    const builders = [
      makeBuilder({ id: 'b-1', issueId: '1', issueTitle: 'one', lastDataAt: fresh, agentState }),
      makeBuilder({ id: 'b-2', issueId: '2', issueTitle: 'two', blocked: 'plan review', blockedGate: 'plan-approval', blockedSince, agentState }),
    ];
    const architects = [{ ...architect('main', 'needs-input'), agentState }];
    const items = buildItems([], builders, architects, NOW);
    expect(items.map(i => [i.key, i.kind, i.kindDetail])).toEqual([
      ['gate-b-2', 'plan review', undefined],
      ['agent-b-1', 'No input box found', NO_INPUT_BOX_WORDS],
      ['agent-b-2', 'No input box found', NO_INPUT_BOX_WORDS],
      ['architect-main', 'No input box found', NO_INPUT_BOX_WORDS],
    ]);

    render(<NeedsAttentionList prs={[]} builders={builders} architects={architects} />);
    expect(screen.getAllByText('No input box found').map(el => el.getAttribute('title'))).toEqual([NO_INPUT_BOX_WORDS, NO_INPUT_BOX_WORDS, NO_INPUT_BOX_WORDS]);
    expect(screen.queryByText('At a dialog')).toBeNull();
    cleanup();
  });
});

describe('NeedsAttentionList buildItems — follow-on PRs (Spec 1229, contract 11)', () => {
  const GATE_REQUESTED = new Date('2026-01-02T00:00:00Z').toISOString();
  const FOLLOW_ON_CREATED = new Date('2026-01-05T00:00:00Z').toISOString();

  it('S20: a gate tied to merged #1 and an open #2 on the same issue give one row, #2, with #2\'s age', () => {
    // The overlay cleared the gate its PR's merge ended: no gate waiting, the note says so.
    const builders = [makeBuilder({ issueId: '42', prGatePr: 1, gatePrNote: 'PR #1 merged', pr: { number: 1, merged: true, state: 'merged' } })];
    const prs = [makePR({ id: '2', linkedIssue: '42', reviewStatus: 'REVIEW_REQUIRED', createdAt: FOLLOW_ON_CREATED })];

    const items = buildItems(prs, builders);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: 'pr-2', issueOrPR: '#2', kind: 'PR review', waitingSince: FOLLOW_ON_CREATED });
    expect(items.some(i => i.key === 'pr-1' || i.key.startsWith('gate-'))).toBe(false);
  });

  it('lists a follow-on PR on its own terms while the builder\'s gate still waits on its first PR', () => {
    const builders = [makeBuilder({ issueId: '42', blocked: 'PR review', blockedGate: 'pr', blockedSince: GATE_REQUESTED, prReady: true, prGatePr: 1 })];
    const prs = [
      makePR({ id: '1', linkedIssue: '42', createdAt: new Date('2026-01-01T00:00:00Z').toISOString() }),
      makePR({ id: '2', linkedIssue: '42', reviewStatus: 'REVIEW_REQUIRED', createdAt: FOLLOW_ON_CREATED }),
    ];

    const items = buildItems(prs, builders);

    expect(items.find(i => i.key === 'pr-1')!.waitingSince).toBe(GATE_REQUESTED);
    expect(items.find(i => i.key === 'pr-2')!.waitingSince).toBe(FOLLOW_ON_CREATED);
  });

  it('drops a follow-on PR with no review outstanding, as it would an unaffiliated one', () => {
    const builders = [makeBuilder({ issueId: '42', prGatePr: 1, gatePrNote: 'PR #1 merged' })];
    const prs = [makePR({ id: '2', linkedIssue: '42', reviewStatus: 'APPROVED', createdAt: FOLLOW_ON_CREATED })];

    expect(buildItems(prs, builders)).toEqual([]);
  });

  it('gives no row to a builder\'s PR still in review (gate not requested, last pr_history = the open PR)', () => {
    // prGatePr is the last pr_history entry: the PR the gate will be asked for.
    const builders = [makeBuilder({ issueId: '42', prGatePr: 100, prReady: false })];
    const prs = [makePR({ id: '100', linkedIssue: '42', reviewStatus: 'REVIEW_REQUIRED' })];

    expect(buildItems(prs, builders)).toEqual([]);
  });

  it('keeps a prReady builder\'s own PR as a gate-aged PR row', () => {
    const builders = [makeBuilder({ issueId: '42', blocked: 'PR review', blockedGate: 'pr', blockedSince: GATE_REQUESTED, prReady: true, prGatePr: 100 })];
    const prs = [makePR({ id: '100', linkedIssue: '42' })];

    const items = buildItems(prs, builders);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: 'pr-100', waitingSince: GATE_REQUESTED });
  });

  it('treats a builder with no gate PR (null, or absent from an older Tower) as deciding its linked PR', () => {
    for (const prGatePr of [null, undefined]) {
      const ready = [makeBuilder({ issueId: '42', blocked: 'PR review', blockedGate: 'pr', blockedSince: GATE_REQUESTED, prReady: true, prGatePr })];
      expect(buildItems([makePR({ id: '100', linkedIssue: '42' })], ready)[0]).toMatchObject({ key: 'pr-100', waitingSince: GATE_REQUESTED });
      const inReview = [makeBuilder({ issueId: '42', prReady: false, prGatePr })];
      expect(buildItems([makePR({ id: '100', linkedIssue: '42', reviewStatus: 'REVIEW_REQUIRED' })], inReview)).toEqual([]);
    }
  });

  it('lets a linked builder whose gate decides the PR keep it, even beside one whose gate decides another', () => {
    const builders = [
      makeBuilder({ id: 'spir-42', issueId: '42', prGatePr: 1, gatePrNote: 'PR #1 merged' }),
      makeBuilder({ id: 'bugfix-42', issueId: '42', prGatePr: 2, prReady: false }),
    ];
    const prs = [makePR({ id: '2', linkedIssue: '42', reviewStatus: 'REVIEW_REQUIRED', createdAt: FOLLOW_ON_CREATED })];

    // #2 is the second builder's PR, still in review: no row until its gate is asked.
    expect(buildItems(prs, builders)).toEqual([]);
  });
});
