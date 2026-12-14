/**
 * Spec 2045 Phase 5 (R2): the Decisions list's membership, identity, order, recommendation, notes
 * and empty state, and the counts the tree's chips use.
 */
import { describe, it, expect } from 'vitest';
import {
  architectOfItemId,
  buildDecisionsList,
  decisionAsked,
  decisionPending,
  decisionRecommendation,
  decisionsMenu,
  initialDecisionExpansion,
  narrowDecisionsList,
  openDecisionCounts,
  sameDecisionCounts,
  rulingInputs,
} from '../../src/machine/decisionsList.js';
import type { MachineStatus, MachineWorkspace } from '@cluesmith/codev-types';
import { HOUR, MIN, NOW, ago, decisionsReport, decisionsWorkspace, item, option } from './fixtures.js';

const stamped = (id: string, msAgo: number, extra = {}) => item(id, { stamp: { raw: 'r', instant: ago(msAgo) }, ...extra });
const unstamped = (id: string) => item(id, { stamp: null });

describe('membership', () => {
  it('lists the unruled items of every workspace in the read, and leaves ruled ones out', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-2', HOUR), stamped('main-1', 2 * HOUR, { currentRuling: 'approve', writable: false })]),
      decisionsWorkspace('shop-api', [stamped('main-14', 3 * HOUR)]),
    ]), NOW);
    expect(list.rows.map((r) => `${r.workspaceName} › ${r.item.id}`)).toEqual(['shop-api › main-14', 'codev › main-2']);
  });

  it('lists an item with a problem of its own like any other', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [item('', { problems: ['id-missing'], writable: false }), item('main-3', { problems: ['your-word-missing'], writable: false })]),
    ]), NOW);
    expect(list.rows.map((r) => r.item.id)).toEqual(['main-3', '']);
  });

  it('is empty when no item is open, and a workspace with no file adds nothing', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', []),
      decisionsWorkspace('bare', [], { hasFile: false, open: null }),
    ]), NOW);
    expect(list).toEqual({ rows: [], groups: [], notes: [] });
  });
});

describe('identity', () => {
  it('keeps the same id in two workspaces apart', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-1', HOUR)]),
      decisionsWorkspace('shop-api', [stamped('main-1', 2 * HOUR)]),
    ]), NOW);
    expect(list.rows.map((r) => [r.workspacePath, r.item.id])).toEqual([['/Users/dev/shop-api', 'main-1'], ['/Users/dev/codev', 'main-1']]);
    expect(new Set(list.rows.map((r) => r.key)).size).toBe(2);
  });

  it('keeps a repeated id in one file apart, and its keys stable when items re-order', () => {
    const dup = (n: number) => stamped('main-5', n * MIN, { problems: ['duplicate-id'], writable: false, question: `copy ${n}` });
    const keys = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [dup(1), dup(2)])]), NOW).rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(2);
    const again = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [dup(1), dup(2)])]), NOW).rows.map((r) => r.key);
    expect(again).toEqual(keys);
  });
});

describe('order', () => {
  it('puts the oldest instant first and the undated after every dated item', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('a', [unstamped('main-9'), stamped('main-1', MIN)]),
      decisionsWorkspace('b', [stamped('main-2', 2 * HOUR), item('main-3', { stamp: { raw: '3 Dec, 9am PST?', instant: null, unconvertedReason: 'unknown-zone' } })]),
    ]), NOW);
    expect(list.rows.map((r) => `${r.workspaceName}/${r.item.id}`)).toEqual(['b/main-2', 'a/main-1', 'a/main-9', 'b/main-3']);
  });

  it('breaks ties, and orders the undated, by workspace name, then by place in the file, last first', () => {
    const at = 30 * MIN;
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('zeta', [stamped('main-1', at)]),
      decisionsWorkspace('alpha', [unstamped('main-7'), unstamped('main-6'), stamped('main-2', at), stamped('main-3', at)]),
    ]), NOW);
    expect(list.rows.map((r) => `${r.workspaceName}/${r.item.id}`))
      .toEqual(['alpha/main-3', 'alpha/main-2', 'zeta/main-1', 'alpha/main-6', 'alpha/main-7']);
  });
});

describe('order by kind (Spec 2209, D5)', () => {
  it('groups by kind, operational first and an unknown kind last, oldest first within each, across workspaces', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [
        stamped('main-1', 5 * HOUR),
        stamped('main-2', 4 * HOUR, { kind: 'information' }),
        // The newest item of all, and operational: it is listed above older items of every other kind.
        stamped('main-3', MIN, { kind: 'operational' }),
        stamped('main-4', 6 * HOUR, { kind: 'weather', kindWritten: 'weather', writable: false }),
      ]),
      decisionsWorkspace('shop-api', [
        stamped('main-7', 2 * HOUR, { kind: 'task' }),
        stamped('main-8', 9 * HOUR),
        stamped('main-9', 3 * HOUR, { kind: 'task' }),
      ]),
    ]), NOW);
    expect(list.groups.map((g) => [g.heading, g.items.map((r) => `${r.workspaceName} › ${r.item.id}`)])).toEqual([
      ['Operational', ['codev › main-3']],
      ['Tasks', ['shop-api › main-9', 'shop-api › main-7']],
      ['Decisions', ['shop-api › main-8', 'codev › main-1']],
      ['Information', ['codev › main-2']],
      ['Unknown kind', ['codev › main-4']],
    ]);
    expect(list.rows).toEqual(list.groups.flatMap((g) => g.items));
    expect(list.rows.map((r) => r.kind)).toEqual(['operational', 'task', 'task', 'decision', 'decision', 'information', 'unknown']);
  });

  it('leaves an empty group out, and counts a ruled item in none', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-1', HOUR), stamped('main-2', HOUR, { kind: 'task', currentRuling: '`done`', writable: false })]),
    ]), NOW);
    expect(list.groups.map((g) => [g.kind, g.items.length])).toEqual([['decision', 1]]);
  });
});

describe('the workspace menu (Spec 2209, D5)', () => {
  const report = () => decisionsReport([
    decisionsWorkspace('shop-api', [stamped('main-1', HOUR, { kind: 'task' }), stamped('main-2', 2 * HOUR)]),
    decisionsWorkspace('codev', [stamped('main-3', 3 * HOUR, { kind: 'operational' })]),
    decisionsWorkspace('quiet', [stamped('main-4', HOUR, { currentRuling: 'approve', writable: false })]),
  ]);

  it('offers each workspace with something waiting, by name, with its count', () => {
    expect(decisionsMenu(buildDecisionsList(report(), NOW))).toEqual([
      { path: '/Users/dev/codev', name: 'codev', waiting: 1 },
      { path: '/Users/dev/shop-api', name: 'shop-api', waiting: 2 },
    ]);
  });

  it('is not offered when fewer than two workspaces have something waiting', () => {
    expect(decisionsMenu(buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-1', HOUR), stamped('main-2', HOUR)]),
      decisionsWorkspace('quiet', []),
    ]), NOW))).toEqual([]);
    expect(decisionsMenu(buildDecisionsList(decisionsReport([]), NOW))).toEqual([]);
  });

  it("narrows the rows and the groups to one workspace's, leaving the notes; none narrows nothing", () => {
    const list = buildDecisionsList(decisionsReport([
      ...report().workspaces,
      decisionsWorkspace('broken', [], { open: null, reason: 'could not read it' }),
    ]), NOW);
    const narrowed = narrowDecisionsList(list, '/Users/dev/shop-api');
    expect(narrowed.groups.map((g) => [g.heading, g.items.map((r) => r.item.id)])).toEqual([['Tasks', ['main-1']], ['Decisions', ['main-2']]]);
    expect(narrowed.rows.map((r) => r.item.id)).toEqual(['main-1', 'main-2']);
    expect(narrowed.notes).toEqual(list.notes);
    expect(narrowed.notes).toHaveLength(1);
    expect(narrowDecisionsList(list, null)).toBe(list);
  });
});

describe('a row', () => {
  it('credits the recommended option to the architect the id names, and ages its stamp', () => {
    const [row] = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [stamped('main-96', 12 * MIN)])]), NOW).rows;
    expect(row).toMatchObject({ recommendation: 'main recommends approve', age: '12 min', position: 0 });
  });

  it('recommends nothing for an id with no architect prefix, or an item with no options or none recommended', () => {
    expect(decisionRecommendation({ id: 'pick-a-cache', options: [option('a', true)] })).toBeNull();
    expect(decisionRecommendation({ id: 'review-7', options: [] })).toBeNull();
    expect(decisionRecommendation({ id: 'review-7', options: [option('A'), option('B')] })).toBeNull();
    expect(decisionRecommendation({ id: 'review-7', options: [option('A'), option('B', true)] })).toBe('review recommends B');
    // Spec 2209: a task's or information's words are not a choice; an operational item's are.
    expect(decisionRecommendation({ id: 'review-7', options: [option('done', true), option('cannot')], kind: 'task' })).toBeNull();
    expect(decisionRecommendation({ id: 'review-7', options: [option('seen', true)], kind: 'information' })).toBeNull();
    expect(decisionRecommendation({ id: 'review-7', options: [option('retry', true), option('wait')], kind: 'operational' })).toBe('review recommends retry');
    // An unknown kind takes no word, so the row recommends none, as its card shows no "Recommended".
    expect(decisionRecommendation({ id: 'review-7', options: [option('A', true), option('B')], kind: 'unknown' })).toBeNull();
    expect(decisionRecommendation({ id: 'review-7', options: [option('A', true), option('B')], kind: 'incident' as never })).toBeNull();
    expect(architectOfItemId('ide-review-12')).toBe('ide-review');
    expect(architectOfItemId('main')).toBeNull();
  });

  it('has no age without an instant', () => {
    const [row] = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [unstamped('main-1')])]), NOW).rows;
    expect(row.age).toBeNull();
    expect(row.instant).toBeNull();
  });
});

describe('where an item\'s questions stand (Spec 2209)', () => {
  const asked = (answered: boolean, extra = {}) => ({ kind: 'asked' as const, time: 't', markdown: 'Why?', answered, to: 'web', number: 1, ...extra });
  const answer = { kind: 'answer' as const, name: 'web', time: 't', markdown: 'Because.' };

  it.each([
    ['nothing asked', [], null],
    ['an answer the hub wrote with no question', [answer], null],
    ['a question waiting', [asked(false)], 'asked, waiting for web'],
    ['a question not yet delivered', [asked(false, { delivery: 'held', deliveryReason: 'web is not running' })], 'asked, waiting for web'],
    ['one answered, a second waiting', [asked(true), answer, asked(false, { to: 'main' })], 'asked, waiting for main'],
    ['a first still waiting, a second answered', [asked(false), asked(true), answer], 'asked, waiting for web'],
    ['every question answered', [asked(true), answer, asked(true), answer], 'answered'],
    ['a message someone dismissed', [asked(false, { delivery: 'dismissed' })], 'asked, web did not get it'],
    ['a question the hub pasted into the file', [asked(false, { to: undefined, number: undefined })], 'asked, waiting for an answer'],
  ])('%s', (_what, qa, words) => {
    expect(decisionAsked({ qa })).toBe(words);
  });

  // Issue #2268: the question the row names, when it is with its architect, is shown pending as on the card.
  it.each([
    ['nothing asked', [], null],
    ['a question with its architect', [asked(false, { delivery: 'delivered' })], 1],
    ['one answered, a second with its architect', [asked(true), answer, asked(false, { number: 2, to: 'main' })], 2],
    ['a first with its architect, a second answered', [asked(false), asked(true, { number: 2 }), answer], 1],
    ['the latest waiting not yet delivered, an earlier one with its architect', [asked(false), asked(false, { number: 2, delivery: 'held' })], null],
    ['a message someone dismissed', [asked(false, { delivery: 'dismissed' })], null],
    ['a question the hub pasted into the file', [asked(false, { to: undefined, number: undefined })], null],
    ['every question answered', [asked(true), answer], null],
  ])('pending: %s', (_what, qa, number) => {
    expect(decisionPending({ qa })).toBe(number);
  });
});

describe('notes', () => {
  it('gives an unreadable file one note with its reason, and no items', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('locked', [], { open: null, hasFile: true, reason: 'the Decisions file could not be read: EACCES' }),
      decisionsWorkspace('outside', [], { open: null, hasFile: null, filePath: null, reason: 'dashboard.decisionsFile is outside the workspace' }),
    ]), NOW);
    expect(list.rows).toEqual([]);
    expect(list.notes).toEqual([
      expect.objectContaining({ kind: 'unreadable', workspaceName: 'locked', reason: 'the Decisions file could not be read: EACCES' }),
      expect.objectContaining({ kind: 'unreadable', workspaceName: 'outside', reason: 'dashboard.decisionsFile is outside the workspace' }),
    ]);
  });

  it('gives each file-level problem a note beside the items the parser still gives', () => {
    const ws = decisionsWorkspace('codev', [item('main-1', { writable: false })]);
    ws.open!.problems = ['open-multiple', 'ruled-multiple'];
    const list = buildDecisionsList(decisionsReport([ws]), NOW);
    expect(list.rows.map((r) => r.item.id)).toEqual(['main-1']);
    expect(list.notes.map((n) => n.kind === 'file-problem' && n.problem)).toEqual(['open-multiple', 'ruled-multiple']);
    expect(new Set(list.notes.map((n) => n.key)).size).toBe(2);
  });
});

describe('first expansion', () => {
  it('opens the only row, and none of several', () => {
    const one = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [item('main-1')])]), NOW);
    expect(initialDecisionExpansion(one)).toEqual(new Set([one.rows[0].key]));
    const two = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [item('main-1'), item('main-2')])]), NOW);
    expect(initialDecisionExpansion(two).size).toBe(0);
  });
});

describe('open decision counts', () => {
  const machineWorkspace = (name: string, openDecisions: number | null): MachineWorkspace => ({
    path: `/Users/dev/${name}`,
    name,
    running: true,
    agents: [],
    repository: null,
    repositoryReason: null,
    decisionsFile: openDecisions !== null,
    openDecisions,
    decisionsReason: null,
  });
  const machine = (workspaces: MachineWorkspace[]) => ({ workspaces }) as unknown as MachineStatus;

  it('counts unruled items from the decisions read, and /api/machine for a running one it has not answered for yet', () => {
    const counts = openDecisionCounts(
      decisionsReport([
        decisionsWorkspace('codev', [item('main-1'), item('main-2', { currentRuling: 'approve' })]),
        decisionsWorkspace('locked', [], { open: null, reason: 'unreadable' }),
      ]),
      machine([machineWorkspace('codev', 5), machineWorkspace('just-started', 2), machineWorkspace('none', null)]),
    );
    expect(Object.fromEntries(counts)).toEqual({ '/Users/dev/codev': 1, '/Users/dev/locked': 0, '/Users/dev/just-started': 2 });
  });

  it('uses /api/machine alone before the first decisions read', () => {
    expect(Object.fromEntries(openDecisionCounts(null, machine([machineWorkspace('codev', 3)])))).toEqual({ '/Users/dev/codev': 3 });
    expect(openDecisionCounts(null, null).size).toBe(0);
  });

  it('tells counts that are the same from counts that differ, whatever their order', () => {
    const counts = (entries: Array<[string, number]>) => new Map(entries);
    expect(sameDecisionCounts(counts([['/a', 1], ['/b', 0]]), counts([['/b', 0], ['/a', 1]]))).toBe(true);
    expect(sameDecisionCounts(counts([['/a', 1]]), counts([['/a', 2]]))).toBe(false);
    expect(sameDecisionCounts(counts([['/a', 1]]), counts([['/a', 1], ['/b', 0]]))).toBe(false);
    expect(sameDecisionCounts(counts([['/a', 0]]), counts([['/b', 0]]))).toBe(false);
  });
});

describe('ruling inputs', () => {
  it('reconciles drafts against the whole open section, and holds them when the file or the workspace is gone', () => {
    const ws = decisionsWorkspace('codev', [item('main-1', { currentRuling: 'approve' })]);
    expect(rulingInputs(ws)).toEqual({ doc: ws.open, gone: null });
    expect(rulingInputs(decisionsWorkspace('codev', [], { hasFile: false, open: null }))).toEqual({ doc: null, gone: 'file-missing' });
    expect(rulingInputs(decisionsWorkspace('codev', [], { hasFile: true, open: null, reason: 'EACCES' }))).toEqual({ doc: null, gone: null });
    // No longer in the read: it stopped, and its items left the list.
    expect(rulingInputs(null)).toEqual({ doc: null, gone: 'workspace-stopped' });
  });
});
