/**
 * Spec 2045 Phase 5 (R2): the Decisions list's membership, identity, order, recommendation, notes
 * and empty state, and the counts the tree's chips use. Spec 2294: the stuck terminals.
 */
import { describe, it, expect } from 'vitest';
import {
  architectOfItemId,
  buildDecisionsList,
  decisionAsked,
  decisionPending,
  decisionRecommendation,
  decisionsMenu,
  decisionsWaiting,
  initialDecisionExpansion,
  listCounts,
  narrowDecisionsList,
  openDecisionCounts,
  requestState,
  requestTargets,
  sameDecisionCounts,
  rulingInputs,
  respondingCounts,
  respondingRequestCount,
  waitingRequestCount,
  withStuckRow,
} from '../../src/machine/decisionsList.js';
import type { MachineStatus, MachineWorkspace } from '@cluesmith/codev-types';
import { pendingWord } from '@cluesmith/codev-workspace-views';
import { HOUR, MIN, NOW, ago, answerEntry, askedEntry, decisionsReport, decisionsWorkspace, item, option, request, requestsOf, stuckManager, stuckTerminal, trackedOf } from './fixtures.js';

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
    expect(list).toEqual({ rows: [], groups: [], notes: [], requests: [], tracked: [], iced: [], followups: [], stuck: [] });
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
      { path: '/Users/dev/codev', name: 'codev', waiting: 1, stuck: 0, responding: 0 },
      { path: '/Users/dev/shop-api', name: 'shop-api', waiting: 2, stuck: 0, responding: 0 },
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

  it('Issue #2437: a note for the items outside ## Open carries their ids, and they are not rows', () => {
    const ws = decisionsWorkspace('codev', []);
    ws.open!.problems = ['items-outside-open'];
    ws.open!.outsideOpen = ['main-1'];
    const list = buildDecisionsList(decisionsReport([ws]), NOW);
    expect(list.rows).toEqual([]);
    expect(list.notes).toEqual([expect.objectContaining({ kind: 'file-problem', problem: 'items-outside-open', outsideOpen: ['main-1'] })]);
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
    expect(rulingInputs(ws)).toEqual({ doc: ws.open, gone: null, requests: null });
    expect(rulingInputs(decisionsWorkspace('codev', [], { hasFile: false, open: null }))).toEqual({ doc: null, gone: 'file-missing', requests: null });
    expect(rulingInputs(decisionsWorkspace('codev', [], { hasFile: true, open: null, reason: 'EACCES' }))).toEqual({ doc: null, gone: null, requests: null });
    // No longer in the read: it stopped, and its items left the list.
    expect(rulingInputs(null)).toEqual({ doc: null, gone: 'workspace-stopped', requests: null });
  });

  it("gives a workspace's requests, read apart from its file, so its replies are reconciled with no file too (Spec 2269)", () => {
    const requests = requestsOf('codev', [request('request.0000000a', 'Rebuild it.', HOUR)]);
    expect(rulingInputs(decisionsWorkspace('codev', [], { hasFile: false, open: null, requests }))).toEqual({ doc: null, gone: 'file-missing', requests });
    expect(rulingInputs(decisionsWorkspace('codev', [], { hasFile: true, open: null, reason: 'EACCES', requests }))).toEqual({ doc: null, gone: null, requests });
  });
});

describe('stuck terminals (Spec 2294)', () => {
  const report = () => decisionsReport([
    decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN), stuckTerminal('review', 9 * MIN)] }),
    // With no Decisions file, and with one that cannot be read.
    decisionsWorkspace('beta', [], { hasFile: false, open: null, stuck: [stuckTerminal('main', 2 * HOUR)] }),
    decisionsWorkspace('gamma', [], { hasFile: null, open: null, reason: 'invalid path', stuck: [stuckTerminal('main', 4 * MIN)] }),
  ], { machineManagerStuck: stuckManager(20 * MIN) });

  it("lists every workspace's and the Machine Manager's, oldest first, then by name", () => {
    const list = buildDecisionsList(report(), NOW);
    expect(list.stuck.map((row) => [row.name, row.age, row.workspacePath])).toEqual([
      ['beta › main', '2 h', '/Users/dev/beta'],
      ['Machine Manager', '20 min', null],
      ['alpha › review', '9 min', '/Users/dev/alpha'],
      ['alpha › main', '4 min', '/Users/dev/alpha'],
      ['gamma › main', '4 min', '/Users/dev/gamma'],
    ]);
    expect(new Set(list.stuck.map((row) => row.key)).size).toBe(5);
  });

  it('counts them apart from what waits and what is being answered', () => {
    expect(listCounts(buildDecisionsList(report(), NOW))).toEqual({ waiting: 1, stuck: 5, responding: 0 });
    expect(decisionsWaiting(buildDecisionsList(report(), NOW))).toBe(1);
  });

  it("gives a workspace with only a stuck terminal its place in the menu; the Machine Manager's is in no workspace's", () => {
    expect(decisionsMenu(buildDecisionsList(report(), NOW))).toEqual([
      { path: '/Users/dev/alpha', name: 'alpha', waiting: 1, stuck: 2, responding: 0 },
      { path: '/Users/dev/beta', name: 'beta', waiting: 0, stuck: 1, responding: 0 },
      { path: '/Users/dev/gamma', name: 'gamma', waiting: 0, stuck: 1, responding: 0 },
    ]);
    const list = buildDecisionsList(report(), NOW);
    expect(narrowDecisionsList(list, '/Users/dev/alpha').stuck.map((row) => row.name)).toEqual(['alpha › review', 'alpha › main']);
    expect(narrowDecisionsList(list, null).stuck).toHaveLength(5);
  });

  it("carries each workspace's terminalOverTunnel onto its rows; false from a Tower that sends none, and for the Machine Manager's (Issue #2403)", () => {
    const marked = report();
    marked.workspaces[0].terminalOverTunnel = true;
    expect(buildDecisionsList(marked, NOW).stuck.map((row) => [row.name, row.terminalOverTunnel])).toEqual([
      ['beta › main', false],
      ['Machine Manager', false],
      ['alpha › review', true],
      ['alpha › main', true],
      ['gamma › main', false],
    ]);
  });

  it('are none from a Tower that sends none', () => {
    expect(buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', [])]), NOW).stuck).toEqual([]);
    expect(buildDecisionsList(decisionsReport([], { machineManagerStuck: null }), NOW).stuck).toEqual([]);
  });

  it('do not open a row beside them, nor keep a lone one closed', () => {
    const list = buildDecisionsList(report(), NOW);
    expect(initialDecisionExpansion(list)).toEqual(new Set([list.rows[0].key]));
  });

  it('keep an open session\'s row where it was when opened, whatever the list says of it now (Issue #2401)', () => {
    const rows = buildDecisionsList(report(), NOW).stuck;
    const kept = rows.find((row) => row.name === 'alpha › main')!;
    const names = (list: typeof rows) => list.map((row) => row.name);
    // Gone from the list: put back in its place.
    expect(names(withStuckRow(rows.filter((row) => row !== kept), kept))).toEqual(names(rows));
    // Stuck again since, which would sort it last: still in its place, once.
    const again = { ...kept, terminal: { ...kept.terminal, since: new Date(NOW).toISOString() } };
    expect(names(withStuckRow(rows.map((row) => (row === kept ? again : row)), kept))).toEqual(names(rows));
    // Every row above it gone: first.
    expect(names(withStuckRow(rows.slice(3), kept))).toEqual(['alpha › main', 'gamma › main']);
    expect(names(withStuckRow([], kept))).toEqual(['alpha › main']);
  });
});

describe('tracked requests (Spec 2299)', () => {
  const A = 'request.0000000a';
  const B = 'request.0000000b';
  const C = 'request.0000000c';
  const report = () => decisionsReport([
    decisionsWorkspace('codev', [item('main-1')], { requests: trackedOf('codev', [request(A, 'Open.', HOUR, true)], [request(B, 'Newer.', 2 * HOUR, true)]) }),
    decisionsWorkspace('docs', [], { hasFile: false, open: null, requests: trackedOf('docs', [], [request(C, 'Older.', 3 * HOUR)]) }),
  ]);
  const list = () => buildDecisionsList(report(), NOW);

  it('are a list of their own, oldest first across workspaces, keyed apart from the open ones', () => {
    expect(list().requests.map((r) => r.request.id)).toEqual([A]);
    expect(list().tracked.map((r) => [r.workspaceName, r.request.id, r.title, r.age, r.state])).toEqual([
      ['docs', C, 'Older.', '3 h', 'main is responding'],
      ['codev', B, 'Newer.', '2 h', 'answered'],
    ]);
    expect(list().tracked[1].key).toBe(`tracked:${JSON.stringify(['/Users/dev/codev', B])}`);
  });

  it('count nowhere, waiting or responding: the list, its requests, the menu and the workspace chips', () => {
    expect(waitingRequestCount(list())).toBe(1);
    expect(decisionsWaiting(list())).toBe(2);
    expect(listCounts(list())).toEqual({ waiting: 2, stuck: 0, responding: 0 });
    expect(respondingCounts(report(), null)).toEqual(new Map([['/Users/dev/codev', 0], ['/Users/dev/docs', 0]]));
    expect(openDecisionCounts(report(), null)).toEqual(new Map([['/Users/dev/codev', 2], ['/Users/dev/docs', 0]]));
  });

  it('keep their workspace in the menu, counted 0, and are narrowed with the rest', () => {
    expect(decisionsMenu(list()).map((ws) => [ws.name, ws.waiting, ws.responding])).toEqual([['codev', 2, 0], ['docs', 0, 0]]);
    expect(narrowDecisionsList(list(), '/Users/dev/docs')).toMatchObject({ rows: [], requests: [], tracked: [{ request: { id: C } }] });
  });

  it('are no row for the rule that opens a lone one', () => {
    const alone = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [], { requests: trackedOf('codev', [], [request(B, 'Aside.', HOUR)]) })]), NOW);
    expect(initialDecisionExpansion(alone)).toEqual(new Set());
    const beside = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [item('main-1')], { requests: trackedOf('codev', [], [request(B, 'Aside.', HOUR)]) })]), NOW);
    expect(initialDecisionExpansion(beside)).toEqual(new Set([beside.rows[0].key]));
  });

  it('reach the store that keeps the replies typed on them', () => {
    const [codev] = report().workspaces;
    expect(rulingInputs(codev).requests!.tracked!.map((r) => r.id)).toEqual([B]);
  });

  it('are none from a Tower older than Track', () => {
    expect(buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [], { requests: requestsOf('codev', [request(A, 'Go.', HOUR)]) })]), NOW).tracked).toEqual([]);
  });
});

describe('requests (Spec 2269)', () => {
  const A = 'request.0000000a';
  const B = 'request.0000000b';
  const C = 'request.0000000c';

  it("lists every running workspace's open requests, oldest first across workspaces, a workspace with no file or an unreadable one included", () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('shop-api', [], { hasFile: false, open: null, requests: requestsOf('shop-api', [request(A, 'Rebuild the docs index\nand tell me.', 2 * HOUR)]) }),
      decisionsWorkspace('codev', [item('main-1')], { requests: requestsOf('codev', [request(B, 'Which port?', 3 * HOUR, true), request(C, 'Start it.', 10 * MIN)]) }),
      decisionsWorkspace('locked', [], { open: null, reason: 'EACCES', requests: requestsOf('locked', []) }),
    ]), NOW);
    expect(list.requests.map((r) => [r.workspaceName, r.request.id, r.title, r.age])).toEqual([
      ['codev', B, 'Which port?', '3 h'],
      ['shop-api', A, 'Rebuild the docs index', '2 h'],
      ['codev', C, 'Start it.', '10 min'],
    ]);
    expect(list.requests[0].key).toBe(`request:${JSON.stringify(['/Users/dev/codev', B])}`);
    // Requests are not items.
    expect(list.rows.map((r) => r.item.id)).toEqual(['main-1']);
  });

  it('keeps Tower\'s order for requests with no instant, after the dated ones, by workspace name', () => {
    const undated = (id: string) => ({ ...request(id, id, HOUR), qa: [askedEntry(1, id, HOUR, { instant: undefined })] });
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('beta', [], { requests: requestsOf('beta', [undated(C)]) }),
      decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [undated(B), request(A, 'Dated.', 5 * MIN), undated('request.0000000d')]) }),
    ]), NOW);
    expect(list.requests.map((r) => r.request.id)).toEqual([A, B, 'request.0000000d', C]);
    expect(list.requests[1].age).toBeNull();
  });

  it('lists nothing from a Tower that sends no requests', () => {
    expect(buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [item('main-1')])]), NOW).requests).toEqual([]);
  });

  it('counts a request as waiting on the owner only once its last word is the architect\'s, beside the items', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [item('main-1'), item('main-2', { currentRuling: 'approve' })], {
        requests: requestsOf('codev', [request(A, 'Waits on main.', HOUR), request(B, 'Answered.', HOUR, true)]),
      }),
    ]), NOW);
    expect(waitingRequestCount(list)).toBe(1);
    expect(decisionsWaiting(list)).toBe(2);
    // Issue #2295: the one main is answering is counted apart, never as waiting.
    expect(respondingRequestCount(list)).toBe(1);
  });

  describe('where a request stands', () => {
    it.each([
      ['its one question with main', request(A, 'Go.', HOUR), { state: 'main is responding', pending: 1 }],
      ['answered', request(A, 'Go.', HOUR, true), { state: 'answered', pending: null }],
      ['a reply with main after an answer',
        { id: A, qa: [askedEntry(1, 'Go.', HOUR, { answered: true }), answerEntry(1, 'Which?', 50 * MIN), askedEntry(2, 'That one.', 40 * MIN)], waitingOn: 'architect' as const },
        { state: 'main is responding', pending: 2 }],
      ['its latest question answered, an earlier one not (the owner replied before the answer)',
        { id: A, qa: [askedEntry(1, 'Go.', HOUR), askedEntry(2, 'Also this.', 50 * MIN, { answered: true }), answerEntry(2, 'Both done.', 40 * MIN)], waitingOn: 'owner' as const },
        { state: 'answered', pending: null }],
      ['held at the inbox: with main but not yet given', { id: A, qa: [askedEntry(1, 'Go.', HOUR, { delivery: 'held', deliveryReason: 'main is not running' })], waitingOn: 'architect' as const },
        { state: 'not yet with main', pending: null }],
      ['a message someone dismissed', { id: A, qa: [askedEntry(1, 'Go.', HOUR, { delivery: 'dismissed' })], waitingOn: 'owner' as const },
        { state: 'main did not get it', pending: null }],
    ])('%s', (_what, req, expected) => {
      expect(requestState(req)).toEqual(expected);
    });

    it('one whose message was dismissed counts as waiting on the owner, never as responding; one held stays responding (Issue #2295)', () => {
      const undelivered = (id: string, delivery: 'held' | 'dismissed', waitingOn: 'owner' | 'architect') => ({ id, qa: [askedEntry(1, `${delivery}.`, HOUR, { delivery })], waitingOn });
      const report = decisionsReport([
        decisionsWorkspace('codev', [], { requests: requestsOf('codev', [undelivered(A, 'dismissed', 'owner'), undelivered(B, 'held', 'architect')]) }),
      ]);
      const list = buildDecisionsList(report, NOW);
      expect(list.requests.map((row) => [row.state, row.waitingOn])).toEqual([['main did not get it', 'owner'], ['not yet with main', 'architect']]);
      expect([decisionsWaiting(list), respondingRequestCount(list)]).toEqual([1, 1]);
      expect([...openDecisionCounts(report, null).values(), ...respondingCounts(report, null).values()]).toEqual([1, 1]);
    });

    it('is on the row, with its title from the first line of the first words', () => {
      const [row] = buildDecisionsList(decisionsReport([
        decisionsWorkspace('codev', [], { requests: requestsOf('codev', [request(A, '\n  Rebuild the docs index  \nthen tell me.', HOUR)]) }),
      ]), NOW).requests;
      expect(row).toMatchObject({ title: 'Rebuild the docs index', state: 'main is responding', pending: 1, waitingOn: 'architect' });
      // The row's pending word is the card's, keyed by the request.
      expect(pendingWord(row.request.id, 1)).toBe(pendingWord(A, 1));
    });
  });

  describe('the workspace menu', () => {
    const report = () => decisionsReport([
      decisionsWorkspace('shop-api', [item('main-1')]),
      decisionsWorkspace('codev', [], { hasFile: false, open: null, requests: requestsOf('codev', [request(A, 'Waits on main.', HOUR)]) }),
      decisionsWorkspace('docs', [], { requests: requestsOf('docs', [request(B, 'Answered.', HOUR, true), request(C, 'Waits.', HOUR)]) }),
    ]);

    it('offers a workspace with only a request, counting what waits on the owner and, apart, what is being answered', () => {
      expect(decisionsMenu(buildDecisionsList(report(), NOW))).toEqual([
        { path: '/Users/dev/codev', name: 'codev', waiting: 0, stuck: 0, responding: 1 },
        { path: '/Users/dev/docs', name: 'docs', waiting: 1, stuck: 0, responding: 1 },
        { path: '/Users/dev/shop-api', name: 'shop-api', waiting: 1, stuck: 0, responding: 0 },
      ]);
    });

    it('counts a workspace with only a request toward the two a menu needs', () => {
      expect(decisionsMenu(buildDecisionsList(decisionsReport([
        decisionsWorkspace('shop-api', [item('main-1')]),
        decisionsWorkspace('codev', [], { requests: requestsOf('codev', [request(A, 'Waits on main.', HOUR)]) }),
      ]), NOW))).toHaveLength(2);
      expect(decisionsMenu(buildDecisionsList(decisionsReport([
        decisionsWorkspace('codev', [item('main-1')], { requests: requestsOf('codev', [request(A, 'Waits on main.', HOUR)]) }),
      ]), NOW))).toEqual([]);
    });

    it("narrows the requests to one workspace's", () => {
      const list = buildDecisionsList(report(), NOW);
      expect(narrowDecisionsList(list, '/Users/dev/docs').requests.map((r) => r.request.id)).toEqual([B, C]);
      expect(narrowDecisionsList(list, '/Users/dev/shop-api').requests).toEqual([]);
      expect(narrowDecisionsList(list, '/Users/dev/shop-api').rows.map((r) => r.item.id)).toEqual(['main-1']);
    });
  });

  it('opens a lone request when it is all the list holds, and nothing when a request and an item are listed', () => {
    const one = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [], { requests: requestsOf('codev', [request(A, 'Go.', HOUR)]) })]), NOW);
    expect(initialDecisionExpansion(one)).toEqual(new Set([one.requests[0].key]));
    const two = buildDecisionsList(decisionsReport([decisionsWorkspace('codev', [item('main-1')], { requests: requestsOf('codev', [request(A, 'Go.', HOUR)]) })]), NOW);
    expect(initialDecisionExpansion(two).size).toBe(0);
  });

  it('adds the requests waiting on the owner to a workspace\'s count, a workspace with no file included', () => {
    const counts = openDecisionCounts(decisionsReport([
      decisionsWorkspace('codev', [item('main-1')], { requests: requestsOf('codev', [request(A, 'Answered.', HOUR, true), request(B, 'Waits.', HOUR)]) }),
      decisionsWorkspace('nofile', [], { hasFile: false, open: null, requests: requestsOf('nofile', [request(C, 'Answered.', HOUR, true)]) }),
    ]), null);
    expect(Object.fromEntries(counts)).toEqual({ '/Users/dev/codev': 2, '/Users/dev/nofile': 1 });
  });

  describe("Issue #2295: each workspace's requests being answered", () => {
    const answering = (name: string, over = {}) => decisionsWorkspace(name, [item('main-1')], { requests: requestsOf(name, [request(A, 'Answered.', HOUR, true), request(B, 'Asked.', HOUR)]), ...over });
    const machineRow = (name: string, over: Partial<MachineWorkspace>) => ({ path: `/Users/dev/${name}`, name, running: true, openDecisions: null, ...over }) as MachineWorkspace;
    const machine = (...workspaces: MachineWorkspace[]) => ({ workspaces }) as unknown as MachineStatus;

    it('come from the decisions read, a workspace with no file included, and never join the open decisions', () => {
      const report = decisionsReport([answering('codev'), answering('nofile', { hasFile: false, open: null }), decisionsWorkspace('old-tower', [])]);
      expect(Object.fromEntries(respondingCounts(report, null))).toEqual({ '/Users/dev/codev': 1, '/Users/dev/nofile': 1, '/Users/dev/old-tower': 0 });
      expect(Object.fromEntries(openDecisionCounts(report, null))).toEqual({ '/Users/dev/codev': 2, '/Users/dev/nofile': 1, '/Users/dev/old-tower': 0 });
    });

    it('come from /api/machine for a workspace the decisions read has not answered for; none where it sends none', () => {
      const reading = machine(
        machineRow('codev', { openDecisions: 4, openRequests: { waiting: 1, responding: 3 } }),
        machineRow('nofile', { openRequests: { waiting: 2, responding: 1 } }),
        machineRow('old-tower', { openDecisions: 1 }),
        machineRow('unreadable', { openRequests: null }),
      );
      expect(Object.fromEntries(respondingCounts(null, reading))).toEqual({ '/Users/dev/codev': 3, '/Users/dev/nofile': 1 });
      expect(respondingCounts(decisionsReport([answering('codev')]), reading).get('/Users/dev/codev')).toBe(1);
      // A workspace with no file has no count of open decisions: its answered requests are counted, as the list counts them.
      expect(Object.fromEntries(openDecisionCounts(null, reading))).toEqual({ '/Users/dev/codev': 4, '/Users/dev/nofile': 2, '/Users/dev/old-tower': 1 });
    });

    it('a workspace whose file cannot be read has the same counts from either read: its requests', () => {
      const unreadable = { decisionsFile: true, decisionsReason: 'x.md could not be read: EACCES', openRequests: { waiting: 1, responding: 1 } };
      const fromMachine = machine(machineRow('codev', unreadable));
      const fromDecisions = decisionsReport([answering('codev', { hasFile: true, open: null, reason: unreadable.decisionsReason })]);
      for (const [decisions, reading] of [[null, fromMachine], [fromDecisions, null]] as const) {
        expect(openDecisionCounts(decisions, reading).get('/Users/dev/codev')).toBe(1);
        expect(respondingCounts(decisions, reading).get('/Users/dev/codev')).toBe(1);
      }
    });
  });

  describe("the form's workspaces", () => {
    it('are the running workspaces whose main is registered, by name, and no others', () => {
      expect(requestTargets(decisionsReport([
        decisionsWorkspace('shop-api', [], { requests: requestsOf('shop-api', []) }),
        decisionsWorkspace('nomain', [], { requests: requestsOf('nomain', [], null) }),
        decisionsWorkspace('codev', [], { hasFile: false, open: null, requests: requestsOf('codev', []) }),
      ]))).toEqual([{ path: '/Users/dev/codev', name: 'codev' }, { path: '/Users/dev/shop-api', name: 'shop-api' }]);
    });

    it('are none, not absent, when no running workspace has a main or none is running', () => {
      expect(requestTargets(decisionsReport([decisionsWorkspace('nomain', [], { requests: requestsOf('nomain', [], null) })]))).toEqual([]);
      expect(requestTargets(decisionsReport([]))).toEqual([]);
    });

    it('are absent from a Tower that sends no requests', () => {
      expect(requestTargets(decisionsReport([decisionsWorkspace('codev', [])]))).toBeNull();
    });
  });
});

describe('Spec 2496: items on ice', () => {
  const SINCE = new Date(2026, 11, 2).toISOString();
  const onIce = { since: SINCE, until: null };

  it('lists them apart from the rows, oldest first across workspaces, in no group and in no count', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-2', HOUR, { onIce: null }), stamped('main-3', 2 * HOUR, { onIce })]),
      decisionsWorkspace('shop-api', [stamped('main-14', 3 * HOUR, { onIce })]),
    ]), NOW);
    expect(list.rows.map((r) => r.item.id)).toEqual(['main-2']);
    expect(list.groups.flatMap((group) => group.items.map((r) => r.item.id))).toEqual(['main-2']);
    expect(list.iced.map((r) => `${r.workspaceName} › ${r.item.id}`)).toEqual(['shop-api › main-14', 'codev › main-3']);
    expect(listCounts(list)).toEqual({ waiting: 1, stuck: 0, responding: 0 });
  });

  it('keeps a workspace with only items on ice in the menu, counted 0, and narrows them with it', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-2', HOUR, { onIce: null })]),
      decisionsWorkspace('shop-api', [stamped('main-14', 3 * HOUR, { onIce })]),
    ]), NOW);
    expect(decisionsMenu(list).map((ws) => [ws.name, ws.waiting])).toEqual([['codev', 1], ['shop-api', 0]]);
    expect(narrowDecisionsList(list, '/Users/dev/codev').iced).toEqual([]);
    expect(narrowDecisionsList(list, '/Users/dev/shop-api').iced.map((r) => r.item.id)).toEqual(['main-14']);
  });

  it("leaves them out of the tree's chips", () => {
    const counts = openDecisionCounts(decisionsReport([
      decisionsWorkspace('codev', [stamped('main-2', HOUR, { onIce: null }), stamped('main-3', HOUR, { onIce })]),
    ]), null);
    expect(counts.get('/Users/dev/codev')).toBe(1);
  });
});
