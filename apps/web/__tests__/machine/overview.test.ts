/**
 * Issue #2060, Spec 2093: the Overview's model (`overview.ts`), from the same reads the Decisions
 * and Workspaces tabs draw: the five-item cap and "and N more", the stuck terminals before the items
 * (Spec 2294), the Workspaces block's heading (never a stopped count) and its table's rows with their
 * Agents cells, each read's failed state, and what the tab labels carry.
 */
import { describe, it, expect } from 'vitest';
import type { MachineUsage, MachineUsageReport } from '@cluesmith/codev-types';
import { buildDecisionsList, COORDINATOR_ROW_KEY } from '../../src/machine/decisionsList.js';
import {
  agentsCellText,
  formatMinutes,
  formatTokens,
  OVERVIEW_DECISIONS_MAX,
  OVERVIEW_TIME_NOTE,
  OVERVIEW_TOKENS_HEADING,
  overviewDecisions,
  overviewTimeColumn,
  overviewTokensColumn,
  overviewWorkspaces,
  overviewWorkspaceTable,
  machineTabCounts,
  workspaceAgentCounts,
} from '../../src/machine/overview.js';
import type { ReadProblem, ReadSnapshot } from '../../src/machine/machineReads.js';
import { buildMachineTree, machineRowKey } from '../../src/machine/machineTree.js';
import {
  agentsReport,
  ago,
  architect,
  builder,
  coordinatorQuestion,
  DAY,
  decisionsReport,
  decisionsWorkspace,
  HOUR,
  item,
  MIN,
  NOW,
  request,
  requestsOf,
  trackedOf,
  served,
  stuckManager,
  stuckTerminal,
  workspace,
} from './fixtures.js';

const time = (epochMs: number) => `t${epochMs}`;

/** No usage read has answered yet. */
const NO_USAGE: ReadSnapshot<MachineUsageReport> = { data: null, readAt: null, failure: null };

type TokenRow = MachineUsage['rows'][number]['tokens'];
const READ_TOKENS: MachineUsage['tokens'] = {
  state: 'read',
  asOf: new Date(NOW - 2 * MIN).toISOString(),
  sources: [
    { harness: 'claude', state: 'read', reason: null },
    { harness: 'codex', state: 'read', reason: null },
    { harness: 'gemini', state: 'not-recorded', reason: 'Gemini keeps no session records Codev can read' },
  ],
};

/** A usage read that answered with these minutes (and tokens) per workspace, and these states. */
function usageWith(
  rows: Array<[string | null, number] | [string | null, number, TokenRow]>,
  timeState: MachineUsage['time'] = { state: 'read', since: null, reason: null },
  tokens: MachineUsage['tokens'] = READ_TOKENS,
): ReadSnapshot<MachineUsageReport> {
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    data: {
      generatedAt: iso(NOW),
      load: { since: iso(NOW - HOUR), bucketMinutes: 5, cpus: 8, memoryTotal: 16 * 1024 ** 3, loadReason: null, buckets: [], latest: null },
      usage: {
        windowStart: iso(NOW - DAY),
        windowEnd: iso(NOW),
        rows: rows.map(([path, minutes, tokenRow]) => ({ path, tokens: tokenRow ?? [], minutes })),
        tokens,
        time: timeState,
        quota: [],
      },
      usageReason: null,
    },
    readAt: NOW,
    failure: null,
  };
}

/** `n` open items in alpha, the oldest first by their stamps (main-1 oldest). */
function decisions(n: number) {
  const items = Array.from({ length: n }, (_, i) => item(`main-${i + 1}`, {
    question: `Question ${i + 1}?`,
    stamp: { raw: '', instant: ago((n - i) * HOUR) },
  }));
  return buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', items)]), NOW);
}

function tree(openDecisions: Map<string, number> = new Map()) {
  return buildMachineTree({
    agents: agentsReport([
      workspace('docs-site', {
        architects: [architect('main', { agentState: served('needs-input', { since: ago(4 * MIN), needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm run deploy' } }) })],
      }),
      workspace('codev', {
        architects: [architect('main', { agentState: served('working'), lastDataAt: ago(5_000) }), architect('review', { agentState: served('idle') })],
        builders: [
          builder('air-2044', { agentState: served('needs-input', { since: ago(2 * MIN), needsInput: { kind: 'question' } }) }),
          builder('aspir-2045', { agentState: served('working') }),
          builder('bugfix-1', { agentState: served('idle') }),
          // Finished, folded away: neither counted nor listed, though asking.
          builder('spir-9', { phase: 'verified', protocolPhase: 'verified', agentState: served('needs-input', { needsInput: { kind: 'question' } }) }),
          // Exited: neither working nor idle.
          builder('bugfix-2', { agentState: served('dead') }),
        ],
      }),
      workspace('quiet', { architects: [] }),
      workspace('old-api', { running: false }),
      workspace('blog', { running: false }),
    ]),
    openDecisions,
    now: NOW,
  });
}

describe('Issue #2060: the Overview, Attention block', () => {
  it('lists the oldest five, one line each, and says how many more', () => {
    const block = overviewDecisions(decisions(8), null, time);
    expect(OVERVIEW_DECISIONS_MAX).toBe(5);
    expect(block.heading).toBe('Attention · 8 waiting');
    expect(block.lines.map((line) => line.ref)).toEqual(['alpha › main-1', 'alpha › main-2', 'alpha › main-3', 'alpha › main-4', 'alpha › main-5']);
    expect(block.lines[0]).toMatchObject({ title: 'Question 1?', age: '8 h' });
    expect(block.more).toBe('and 3 more');
    expect(block.empty).toBe(false);
    expect(block.note).toBeNull();
  });

  it('puts the stuck terminals first, oldest first, each with why it is stuck and for how long, and counts them apart (Spec 2294)', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN)] }),
      decisionsWorkspace('beta', [], { hasFile: false, open: null, stuck: [stuckTerminal('review', 12 * MIN, { why: 'review asks permission to run npm test.' })] }),
    ], { machineManagerStuck: stuckManager(MIN) }), NOW);
    const block = overviewDecisions(list, null, time);
    expect(block.heading).toBe('Attention · 1 waiting · 3 stuck');
    expect(block.lines.map(({ ref, title, age, kind }) => [ref, title, age, kind])).toEqual([
      ['beta › review', 'review asks permission to run npm test.', '12 min', 'stuck'],
      ['alpha › main', 'main is at a sign-in screen.', '4 min', 'stuck'],
      ['Machine Manager', 'manager is at a sign-in screen.', '1 min', 'stuck'],
      ['alpha › main-1', 'Question main-1?', '1 h', 'decision'],
    ]);
    expect(block.lines.slice(0, 3).map((line) => line.key)).toEqual(list.stuck.map((row) => row.key));
    expect(block.empty).toBe(false);
  });

  it('puts the coordinator question first, named by its coordinator, counted with what waits (Spec 2388)', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN)] }),
    ], { coordinatorQuestion: coordinatorQuestion() }), NOW);
    const block = overviewDecisions(list, null, time);
    expect(block.heading).toBe('Attention · 2 waiting · 1 stuck');
    expect(block.lines.map(({ key, ref, title, age, kind }) => [key, ref, title, age, kind])).toEqual([
      [COORDINATOR_ROW_KEY, 'hub', "Allow your account's coordinator to message and read this Tower?", null, 'coordinator'],
      [list.stuck[0].key, 'alpha › main', 'main is at a sign-in screen.', '4 min', 'stuck'],
      [list.rows[0].key, 'alpha › main-1', 'Question main-1?', '1 h', 'decision'],
    ]);
  });

  it('the coordinator question alone is not "nothing" (Spec 2388)', () => {
    const list = buildDecisionsList(decisionsReport([], { coordinatorQuestion: coordinatorQuestion() }), NOW);
    expect(overviewDecisions(list, null, time)).toMatchObject({ heading: 'Attention · 1 waiting', empty: false, more: null });
    expect(overviewDecisions(buildDecisionsList(decisionsReport([], { coordinatorQuestion: null }), NOW), null, time)).toMatchObject({ heading: 'Attention', empty: true });
  });

  it('a stuck terminal alone is not "nothing"', () => {
    const list = buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', [], { stuck: [stuckTerminal('main', MIN)] })]), NOW);
    expect(overviewDecisions(list, null, time)).toMatchObject({ heading: 'Attention · 1 stuck', empty: false, more: null });
  });

  it("lists the list's first five in its order, by kind and then oldest first, each with its kind (Spec 2209)", () => {
    const list = buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', [
      item('main-1', { stamp: { raw: 'a', instant: ago(5 * HOUR) } }),
      item('main-2', { kind: 'information', stamp: { raw: 'b', instant: ago(4 * HOUR) } }),
      item('main-3', { kind: 'task', stamp: { raw: 'c', instant: ago(3 * HOUR) } }),
      // The newest, and operational: above every older item of another kind.
      item('main-4', { kind: 'operational', stamp: { raw: 'd', instant: ago(MIN) } }),
      item('main-5', { kind: 'task', stamp: { raw: 'e', instant: ago(6 * HOUR) } }),
      item('main-6', { kind: 'weather' as never, stamp: { raw: 'f', instant: ago(7 * HOUR) } }),
    ])]), NOW);
    const block = overviewDecisions(list, null, time);
    expect(block.heading).toBe('Attention · 6 waiting');
    expect(block.lines.map((line) => [line.ref, line.kind])).toEqual([
      ['alpha › main-4', 'operational'],
      ['alpha › main-5', 'task'],
      ['alpha › main-3', 'task'],
      ['alpha › main-1', 'decision'],
      ['alpha › main-2', 'information'],
    ]);
    expect(block.more).toBe('and 1 more');
  });

  it('says nothing more at five or fewer', () => {
    expect(overviewDecisions(decisions(5), null, time)).toMatchObject({ heading: 'Attention · 5 waiting', more: null });
    expect(overviewDecisions(decisions(5), null, time).lines).toHaveLength(5);
    expect(overviewDecisions(decisions(1), null, time).lines).toHaveLength(1);
  });

  it('is empty with none open, and reading before the first answer', () => {
    expect(overviewDecisions(decisions(0), null, time)).toMatchObject({ heading: 'Attention', lines: [], more: null, empty: true, note: null });
    expect(overviewDecisions(null, null, time)).toMatchObject({
      heading: 'Attention',
      empty: false,
      note: { text: 'Reading what waits on you…', alert: false },
    });
  });

  it('lists the requests waiting on the owner after the items, oldest first, and counts them; not those with main (Spec 2269)', () => {
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], {
        requests: requestsOf('alpha', [request('request.0000000a', 'Which port?', 2 * HOUR, true), request('request.0000000b', 'Still with main.', 3 * HOUR)]),
      }),
      decisionsWorkspace('beta', [], { hasFile: false, open: null, requests: requestsOf('beta', [request('request.0000000c', 'Start it?\nNow.', 5 * HOUR, true)]) }),
    ]), NOW);
    const block = overviewDecisions(list, null, time);
    // Issue #2295: the one main is answering is counted beside what waits, and not listed.
    expect(block.heading).toBe('Attention · 3 waiting · 1 responding');
    expect(block.lines.map((line) => [line.ref, line.title, line.kind, line.age])).toEqual([
      ['alpha › main-1', 'Question main-1?', 'decision', '1 h'],
      ['beta', 'Start it?', 'request', '5 h'],
      ['alpha', 'Which port?', 'request', '2 h'],
    ]);
    // A line lands on its row in the Attention tab.
    expect(block.lines[1].key).toBe(list.requests.find((row) => row.request.id === 'request.0000000c')!.key);
    expect(block.empty).toBe(false);
  });

  it('counts requests in the five and in "and N more", and is empty when only requests with main are open (Spec 2269)', () => {
    const answered = (n: number) => request(`request.0000000${n}`, `Request ${n}`, n * HOUR, true);
    const list = buildDecisionsList(decisionsReport([
      decisionsWorkspace('alpha', Array.from({ length: 4 }, (_, i) => item(`main-${i + 1}`)), { requests: requestsOf('alpha', [answered(1), answered(2), answered(3)]) }),
    ]), NOW);
    const block = overviewDecisions(list, null, time);
    expect(block.lines.map((line) => line.kind)).toEqual(['decision', 'decision', 'decision', 'decision', 'request']);
    expect(block.more).toBe('and 2 more');
    const withMain = buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [request('request.0000000a', 'Go.', HOUR)]) })]), NOW);
    expect(overviewDecisions(withMain, null, time)).toMatchObject({ heading: 'Attention · 1 responding', lines: [], empty: true });
  });

  it('lists and counts no request the owner tracks (Spec 2299)', () => {
    const list = buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', [], { requests: trackedOf('alpha', [], [request('request.0000000a', 'Which port?', HOUR, true), request('request.0000000b', 'Go.', HOUR)]) })]), NOW);
    expect(overviewDecisions(list, null, time)).toMatchObject({ heading: 'Attention', lines: [], empty: true });
  });

  it('a read that failed says so: never as an empty list', () => {
    const first: ReadProblem = { kind: 'first-failed', reason: 'Tower answered 500' };
    expect(overviewDecisions(null, first, time)).toMatchObject({
      heading: 'Attention',
      lines: [],
      empty: false,
      note: { text: 'Could not read what waits on you: Tower answered 500', alert: true },
    });
    const stale: ReadProblem = { kind: 'stale', readAt: NOW - MIN, reason: 'Tower answered 502' };
    const block = overviewDecisions(decisions(2), stale, time);
    expect(block.lines).toHaveLength(2);
    expect(block.note).toEqual({ text: `As read at t${NOW - MIN}; the latest read failed: Tower answered 502`, alert: false });
  });
});

describe('Spec 2093 R3: the Overview, Workspaces block', () => {
  it('heads the block with the running count only: never how many are stopped', () => {
    expect(overviewWorkspaces(tree(), null, time, NO_USAGE).heading).toBe('Workspaces · 3 running');
    expect(overviewWorkspaces(null, null, time, NO_USAGE).heading).toBe('Workspaces');
    const block = overviewWorkspaces(tree(new Map([['/Users/dev/blog', 1]])), null, time, NO_USAGE);
    expect(JSON.stringify(block)).not.toMatch(/stopped|old-api|blog/i);
  });

  it('says nothing of the agents that ask: what is stuck is in the Attention block (Spec 2294)', () => {
    expect(JSON.stringify(overviewWorkspaces(tree(), null, time, NO_USAGE))).not.toMatch(/asking/i);
  });

  it('the table: one row per running workspace, in the tree\'s order, with its chips and its Agents cell', () => {
    const t = tree(new Map([['/Users/dev/codev', 2]]));
    const reading = { text: 'reading…', known: false, title: null };
    const rows = overviewWorkspaceTable(t, overviewTimeColumn(NO_USAGE, time), overviewTokensColumn(NO_USAGE, time));
    expect(rows.map((row) => row.key)).toEqual(t.running.map((ws) => ws.key));
    expect(rows).toEqual([
      {
        kind: 'running',
        path: '/Users/dev/codev',
        key: machineRowKey.workspace('/Users/dev/codev'),
        name: 'codev',
        decisionsChip: '2 waiting on you',
        respondingChip: null,
        // main and review; air-2044, aspir-2045 and bugfix-1 (spir-9 finished, bugfix-2 exited).
        counts: { architects: 2, builders: 3, working: 2 },
        agents: '2 architects · 3 builders · 2 working',
        tokens: reading,
        time: reading,
      },
      { kind: 'running', path: '/Users/dev/docs-site', key: machineRowKey.workspace('/Users/dev/docs-site'), name: 'docs-site', decisionsChip: null, respondingChip: null, counts: { architects: 1, builders: 0, working: 0 }, agents: '1 architect', tokens: reading, time: reading },
      { kind: 'running', path: '/Users/dev/quiet', key: machineRowKey.workspace('/Users/dev/quiet'), name: 'quiet', decisionsChip: null, respondingChip: null, counts: { architects: 0, builders: 0, working: 0 }, agents: 'no agents', tokens: reading, time: reading },
    ]);
    expect(overviewWorkspaces(t, null, time, NO_USAGE).rows).toEqual(rows);
  });

  it('the working count leaves out an agent with only a background task running (Issue #2336)', () => {
    const background = served('idle', { backgroundWork: true });
    const [ws] = buildMachineTree({
      agents: agentsReport([workspace('codev', {
        architects: [architect('main', { agentState: background })],
        builders: [builder('b-1', { agentState: background }), builder('b-2', { agentState: served('working') })],
      })]),
      openDecisions: new Map(),
      now: NOW,
    }).running;
    expect(agentsCellText(workspaceAgentCounts(ws))).toBe('1 architect · 2 builders · 1 working');
  });

  it('the Agents cell leaves out finished builders and exited agents, and its working count is the tree\'s', () => {
    const t = buildMachineTree({
      agents: agentsReport([
        workspace('alpha', {
          architects: [architect('main', { agentState: served('dead') }), architect('review', { agentState: served('working'), lastDataAt: ago(5_000) })],
          builders: [
            builder('b-1', { agentState: served('working') }),
            builder('b-2', { agentState: served('working'), spawnedByArchitect: 'gone' }), // under a stopped architect: still counted
            builder('b-3', { agentState: served('dead') }), // exited, not finished: left out
            builder('b-4', { phase: 'complete', protocolPhase: 'complete', agentState: served('working') }), // finished: left out
          ],
        }),
      ]),
      openDecisions: new Map(),
      now: NOW,
    });
    const ws = t.running[0];
    // The tree's own figures count finished builders too: the cell does not use them.
    expect(ws.builderCount).toBe(4);
    expect(workspaceAgentCounts(ws)).toEqual({ architects: 1, builders: 2, working: 3 });
    expect(workspaceAgentCounts(ws).working).toBe(ws.activity.working);
    for (const running of tree().running) expect(workspaceAgentCounts(running).working).toBe(running.activity.working);
  });

  it('words the Agents cell with zero parts left out, and "no agents" for none', () => {
    expect(agentsCellText({ architects: 1, builders: 3, working: 2 })).toBe('1 architect · 3 builders · 2 working');
    expect(agentsCellText({ architects: 2, builders: 1, working: 0 })).toBe('2 architects · 1 builder');
    expect(agentsCellText({ architects: 0, builders: 2, working: 1 })).toBe('2 builders · 1 working');
    expect(agentsCellText({ architects: 1, builders: 0, working: 1 })).toBe('1 architect · 1 working');
    expect(agentsCellText({ architects: 0, builders: 0, working: 0 })).toBe('no agents');
  });

  it('says when nothing is running, with no rows', () => {
    const stoppedOnly = buildMachineTree({ agents: agentsReport([workspace('alpha', { running: false })]), openDecisions: new Map(), now: NOW });
    expect(overviewWorkspaces(stoppedOnly, null, time, NO_USAGE)).toMatchObject({ heading: 'Workspaces · 0 running', noneRunning: true, rows: [], total: null, timeNote: null });
    expect(overviewWorkspaces(tree(), null, time, NO_USAGE).noneRunning).toBe(false);
  });

  it('a read that failed says so: never as an empty table', () => {
    expect(overviewWorkspaces(null, null, time, NO_USAGE).note).toEqual({ text: "Reading the machine's agents…", alert: false });
    const first = overviewWorkspaces(null, { kind: 'first-failed', reason: 'Tower answered 500' }, time, NO_USAGE);
    expect(first).toMatchObject({ rows: [], noneRunning: false, note: { text: "Could not read the machine's agents: Tower answered 500", alert: true } });
    const stale = overviewWorkspaces(tree(), { kind: 'stale', readAt: NOW - DAY, reason: 'timed out' }, time, NO_USAGE);
    expect(stale.rows).toHaveLength(3);
    expect(stale.note).toEqual({ text: `As read at t${NOW - DAY}; the latest read failed: timed out`, alert: false });
  });
});

describe('Spec 2093 R3, R4: the table\'s Your time column', () => {
  const figure = (text: string) => ({ text, known: true, title: null });

  it('words minutes as hours and minutes', () => {
    expect([0, 6, 36, 60, 108, 1440].map(formatMinutes)).toEqual(['0 min', '6 min', '36 min', '1 h', '1 h 48 min', '24 h']);
  });

  it('gives each running workspace its minutes (0 for none), then the stopped ones with time by name, then "Not in a workspace", and "All" their sum', () => {
    const usage = usageWith([
      ['/Users/dev/codev', 108],
      ['/Users/dev/docs-site', 36],
      ['/Users/dev/old-api', 12], // stopped, in the tree
      ['/Users/dev/blog', 0], // stopped, no time: not shown
      ['/Users/dev/gone', 6], // no longer known to the agents read
      [null, 6],
    ]);
    const block = overviewWorkspaces(tree(), null, time, usage);
    expect(block.rows.map((row) => [row.kind, row.name, row.agents, row.time.text])).toEqual([
      ['running', 'codev', '2 architects · 3 builders · 2 working', '1 h 48 min'],
      ['running', 'docs-site', '1 architect', '36 min'],
      ['running', 'quiet', 'no agents', '0 min'],
      ['stopped', 'gone', 'stopped', '6 min'],
      ['stopped', 'old-api', 'stopped', '12 min'],
      ['none', 'Not in a workspace', '', '6 min'],
    ]);
    expect(block.rows.find((row) => row.name === 'old-api')).toMatchObject({ key: machineRowKey.stoppedWorkspace('/Users/dev/old-api'), counts: null });
    // Not on the Workspaces tab: no row to land on.
    expect(block.rows.find((row) => row.name === 'gone')!.key).toBeNull();
    expect(block.rows.find((row) => row.kind === 'none')!.key).toBeNull();
    expect(block.total!.time).toEqual(figure('2 h 48 min'));
    expect(block.timeNote).toBe(OVERVIEW_TIME_NOTE);
    // Still never a stopped count in the heading.
    expect(block.heading).toBe('Workspaces · 3 running');
  });

  it('orders the stopped rows as the tree orders its workspaces: case-blind, numbers by value (Issue #2138)', () => {
    // A byte-order compare would give Zeta, api, web10, web2.
    const usage = usageWith([['/Users/dev/Zeta', 6], ['/Users/dev/web10', 6], ['/Users/dev/api', 6], ['/Users/dev/web2', 6]]);
    const block = overviewWorkspaces(tree(), null, time, usage);
    expect(block.rows.filter((row) => row.kind === 'stopped').map((row) => row.name)).toEqual(['api', 'web2', 'web10', 'Zeta']);
  });

  it('"All" equals the sum of the rows above it', () => {
    const block = overviewWorkspaces(tree(), null, time, usageWith([['/Users/dev/codev', 54], ['/Users/dev/quiet', 6], [null, 12]]));
    expect(block.rows.map((row) => row.time.text)).toEqual(['54 min', '0 min', '6 min', '12 min']);
    expect(block.total!.time.text).toBe('1 h 12 min');
  });

  it('with no time anywhere, every row says 0 min and there is no "Not in a workspace" row', () => {
    const block = overviewWorkspaces(tree(), null, time, usageWith([]));
    expect(block.rows.map((row) => row.time.text)).toEqual(['0 min', '0 min', '0 min']);
    expect(block.total!.time).toEqual(figure('0 min'));
  });

  it('the note says since when the record runs, when it is younger than the window, and "yesterday" when it began the day before', () => {
    const readAt = new Date(2026, 11, 5, 14, 30).getTime();
    const noteFor = (since: number) => {
      const usage = usageWith([['/Users/dev/codev', 6]], { state: 'read', since: new Date(since).toISOString(), reason: null });
      usage.data!.generatedAt = new Date(readAt).toISOString();
      return overviewWorkspaces(tree(), null, time, usage).timeNote;
    };
    const today = new Date(2026, 11, 5, 9, 12).getTime();
    expect(noteFor(today)).toBe(`${OVERVIEW_TIME_NOTE} Recorded since t${today}.`);
    const lastNight = new Date(2026, 11, 4, 23, 0).getTime();
    expect(noteFor(lastNight)).toBe(`${OVERVIEW_TIME_NOTE} Recorded since t${lastNight} yesterday.`);
  });

  it('a record that could not be saved still gives its figures, and the note says why', () => {
    const block = overviewWorkspaces(tree(), null, time, usageWith([['/Users/dev/codev', 6]], {
      state: 'unsaved', since: null, reason: 'the record of your input could not be saved: disk full',
    }));
    expect(block.rows[0].time).toEqual(figure('6 min'));
    expect(block.timeNote).toBe(`${OVERVIEW_TIME_NOTE} The record of your input could not be saved: disk full; this run's counts are kept in memory only.`);
  });

  // Issue #2113 (R6): while the Tower reports your time to Codev Cloud, the note says so.
  it('while reporting is on, the note says when it last sent and how many blocks are still owed', () => {
    const readAt = new Date(2026, 11, 5, 14, 30).getTime();
    const noteFor = (reporting: MachineUsage['time']['reporting'], state: MachineUsage['time']['state'] = 'read') => {
      const usage = usageWith([], { state, since: null, reason: state === 'read' ? null : 'database is locked', reporting });
      usage.data!.generatedAt = new Date(readAt).toISOString();
      return overviewWorkspaces(tree(), null, time, usage).timeNote;
    };
    const sent = new Date(2026, 11, 5, 14, 6).getTime();
    expect(noteFor(null)).toBe(OVERVIEW_TIME_NOTE);
    expect(noteFor(undefined)).toBe(OVERVIEW_TIME_NOTE);
    expect(noteFor({ lastSentAt: new Date(sent).toISOString(), owedBlocks: 0, problem: null, nextTryAt: null }))
      .toBe(`${OVERVIEW_TIME_NOTE} Your time is reported to Codev Cloud: last sent t${sent}, 0 blocks still owed.`);
    const lastWeek = new Date(2026, 10, 28, 9, 0).getTime();
    const retry = new Date(2026, 11, 5, 15, 30).getTime();
    expect(noteFor({ lastSentAt: new Date(lastWeek).toISOString(), owedBlocks: 1, problem: 'Codev Cloud does not take time reports yet', nextTryAt: new Date(retry).toISOString() }))
      .toBe(`${OVERVIEW_TIME_NOTE} Your time is reported to Codev Cloud: last sent t${lastWeek} on ${new Date(lastWeek).toDateString()}, 1 block still owed. Codev Cloud does not take time reports yet. Next try t${retry}.`);
    expect(noteFor({ lastSentAt: null, owedBlocks: 12, problem: 'this Tower is not connected to Codev Cloud', nextTryAt: null }))
      .toBe(`${OVERVIEW_TIME_NOTE} Your time is reported to Codev Cloud: nothing sent yet, 12 blocks still owed. This Tower is not connected to Codev Cloud.`);
    // With the time not known, the note still says reporting is on.
    expect(noteFor({ lastSentAt: null, owedBlocks: null, problem: 'the record of your input could not be read: database is locked', nextTryAt: null }, 'unreadable'))
      .toBe('Your time is not known: database is locked. Your time is reported to Codev Cloud: nothing sent yet, how many blocks are owed is not known. The record of your input could not be read: database is locked.');
  });

  it.each<[string, ReadSnapshot<MachineUsageReport>, string]>([
    ['the record could not be read', usageWith([], { state: 'unreadable', since: null, reason: 'the record of your input could not be read: database is locked' }), 'the record of your input could not be read: database is locked'],
    ['no usage is read here', { ...usageWith([]), data: { ...usageWith([]).data!, usage: null, usageReason: 'not read: under a test' } }, 'not read: under a test'],
    ['the first usage read failed', { data: null, readAt: null, failure: { kind: 'refused', reason: 'Tower answered 500', at: NOW } }, 'the usage read failed: Tower answered 500'],
    ['this Tower does not serve the usage read', { data: null, readAt: null, failure: { kind: 'absent', reason: 'HTTP 404', at: NOW } }, "not available on this Tower's version"],
  ])('when %s, every cell and "All" say "not known" with the reason, never 0', (_name, usage, reason) => {
    const block = overviewWorkspaces(tree(), null, time, usage);
    const unknown = { text: 'not known', known: false, title: reason };
    expect(block.rows.map((row) => row.time)).toEqual([unknown, unknown, unknown]);
    expect(block.total!.time).toEqual(unknown);
    expect(block.timeNote).toBe(`Your time is not known: ${reason}.`);
  });

  it('before the first usage read answers, every cell and "All" say "reading…"', () => {
    const block = overviewWorkspaces(tree(), null, time, NO_USAGE);
    const reading = { text: 'reading…', known: false, title: null };
    expect(block.rows.map((row) => row.time)).toEqual([reading, reading, reading]);
    expect(block.total).toEqual({ tokens: reading, time: reading });
  });

  it('a later usage read that failed keeps the last figures, and the block says when they were read and why the latest failed (R10)', () => {
    const answered = usageWith([['/Users/dev/codev', 18]]);
    expect(overviewWorkspaces(tree(), null, time, answered).usageNote).toBeNull();
    const stale = { ...answered, readAt: NOW - 2 * MIN, failure: { kind: 'refused' as const, reason: 'Tower answered 503', at: NOW } };
    const block = overviewWorkspaces(tree(), null, time, stale);
    expect(block.rows[0].time).toEqual(figure('18 min'));
    expect(block.usageNote).toEqual({ text: `Tokens and time as read at t${NOW - 2 * MIN}; the latest usage read failed: Tower answered 503`, alert: false });
    // The agents read's own line is separate, and both can show at once.
    const both = overviewWorkspaces(tree(), { kind: 'stale', readAt: NOW - DAY, reason: 'timed out' }, time, stale);
    expect([both.note?.text, both.usageNote?.text]).toEqual([
      `As read at t${NOW - DAY}; the latest read failed: timed out`,
      `Tokens and time as read at t${NOW - 2 * MIN}; the latest usage read failed: Tower answered 503`,
    ]);
  });

  it('no usage line when there is nothing kept: a first read that failed (the cells say why), no usage read on this Tower, or no rows', () => {
    const failure = { kind: 'refused' as const, reason: 'Tower answered 500', at: NOW };
    const first = overviewWorkspaces(tree(), null, time, { data: null, readAt: null, failure });
    expect(first.usageNote).toBeNull();
    expect(first.timeNote).toBe('Your time is not known: the usage read failed: Tower answered 500.');
    const absent = { ...usageWith([['/Users/dev/codev', 18]]), failure: { kind: 'absent' as const, reason: "not available on this Tower's version", at: NOW } };
    expect(overviewWorkspaces(tree(), null, time, absent).usageNote).toBeNull();
    const stale = { ...usageWith([]), failure };
    expect(overviewWorkspaces(null, null, time, stale).usageNote).toBeNull();
  });
});

describe('Spec 2093 R3, R5: the table\'s Tokens column', () => {
  const claude = (input: number, cachedInput: number, output: number): TokenRow => [{ harness: 'claude', input, cachedInput, output }];
  const both = (c: number, x: number): TokenRow => [
    { harness: 'claude', input: c, cachedInput: 0, output: 0 },
    { harness: 'codex', input: x, cachedInput: 0, output: 0 },
  ];

  it('words token counts compactly', () => {
    expect([0, 740, 999, 1000, 12_345, 920_000, 999_960, 18_400_000, 184_000_000, 2_500_000_000].map(formatTokens))
      .toEqual(['0', '740', '999', '1K', '12.3K', '920K', '1M', '18.4M', '184M', '2.5B']);
  });

  it('gives each row its tokens (0 for none), a stopped workspace with tokens only a row, and "All" the sum of the rows', () => {
    const usage = usageWith([
      ['/Users/dev/codev', 108, both(12_000_000, 6_000_000)],
      ['/Users/dev/blog', 0, claude(1_500_000, 500_000, 200_000)], // stopped, tokens only
      [null, 0, claude(300_000, 0, 100_000)],
    ]);
    const block = overviewWorkspaces(tree(), null, time, usage);
    expect(block.rows.map((row) => [row.kind, row.name, row.tokens.text, row.time.text])).toEqual([
      ['running', 'codev', '18M', '1 h 48 min'],
      ['running', 'docs-site', '0', '0 min'],
      ['running', 'quiet', '0', '0 min'],
      ['stopped', 'blog', '2.2M', '0 min'],
      ['none', 'Not in a workspace', '400K', '0 min'],
    ]);
    expect(block.total!.tokens.text).toBe('20.6M');
    expect(block.tokensHeading).toBe(OVERVIEW_TOKENS_HEADING);
  });

  it('a figure\'s tooltip splits it by harness and kind; "All" splits the sum', () => {
    const usage = usageWith([
      ['/Users/dev/codev', 0, [{ harness: 'claude', input: 1_200_000, cachedInput: 9_000_000, output: 300_000 }, { harness: 'codex', input: 40_000, cachedInput: 2_000, output: 5_000 }]],
      [null, 0, claude(1000, 0, 0)],
    ]);
    const block = overviewWorkspaces(tree(), null, time, usage);
    expect(block.rows[0].tokens).toEqual({
      text: '10.5M',
      known: true,
      title: 'Claude: 1.2M input · 9M cached input · 300K output\nCodex: 40K input · 2K cached input · 5K output',
    });
    expect(block.rows[1].tokens).toEqual({ text: '0', known: true, title: null });
    expect(block.total!.tokens.title).toBe('Claude: 1.2M input · 9M cached input · 300K output\nCodex: 40K input · 2K cached input · 5K output');
  });

  it('the note names the sources read and as of when, and what keeps none', () => {
    const block = overviewWorkspaces(tree(), null, time, usageWith([['/Users/dev/codev', 6, claude(10, 0, 0)]]));
    expect(block.tokensNote).toBe(`Tokens from Claude and Codex session records, as of t${NOW - 2 * MIN}. Gemini keeps no session records Codev can read.`);
  });

  it('a read source that passed files or lines over says so in the note, and still gives its figures', () => {
    const tokens: MachineUsage['tokens'] = {
      ...READ_TOKENS,
      sources: [{ harness: 'claude', state: 'read', reason: '2 Claude session files could not be read' }, READ_TOKENS.sources[1]],
    };
    const block = overviewWorkspaces(tree(), null, time, usageWith([['/Users/dev/codev', 0, claude(10, 0, 0)]], undefined, tokens));
    expect(block.rows[0].tokens.text).toBe('10');
    expect(block.tokensNote).toBe(`Tokens from Claude and Codex session records, as of t${NOW - 2 * MIN}. 2 Claude session files could not be read.`);
  });

  it('while any source is on its first pass, every cell and "All" say "reading…"', () => {
    const tokens: MachineUsage['tokens'] = { state: 'reading', asOf: null, sources: [READ_TOKENS.sources[0], { harness: 'codex', state: 'reading', reason: null }] };
    const block = overviewWorkspaces(tree(), null, time, usageWith([['/Users/dev/codev', 6, claude(10, 0, 0)]], undefined, tokens));
    const reading = { text: 'reading…', known: false, title: null };
    expect(block.rows.map((row) => row.tokens)).toEqual([reading, reading, reading]);
    expect(block.total!.tokens).toEqual(reading);
    expect(block.tokensNote).toBe('Tokens: reading the Claude and Codex session records…');
    // The time is its own column: still figures.
    expect(block.rows[0].time.text).toBe('6 min');
  });

  it('one source unreadable beside one read: the heading names the one read, the cells sum it, the note says why', () => {
    const tokens: MachineUsage['tokens'] = {
      state: 'partial',
      asOf: READ_TOKENS.asOf,
      sources: [{ harness: 'claude', state: 'unreadable', reason: "could not list Claude's session records (EACCES)" }, READ_TOKENS.sources[1], READ_TOKENS.sources[2]],
    };
    const usage = usageWith([['/Users/dev/codev', 0, [{ harness: 'codex', input: 900, cachedInput: 0, output: 100 }]], [null, 0, [{ harness: 'codex', input: 50, cachedInput: 0, output: 0 }]]], undefined, tokens);
    const block = overviewWorkspaces(tree(), null, time, usage);
    expect(block.tokensHeading).toBe('Tokens · 24 h · Codex only');
    expect(block.rows.map((row) => row.tokens.text)).toEqual(['1K', '0', '0', '50']);
    expect(block.total!.tokens.text).toBe('1.1K');
    expect(block.tokensNote).toBe(
      `Tokens from Codex session records, as of t${NOW - 2 * MIN}. Claude's are not known: could not list Claude's session records (EACCES). Gemini keeps no session records Codev can read.`,
    );
  });

  it('no source read: every cell and "All" say "not known" with the reasons, never 0', () => {
    const tokens: MachineUsage['tokens'] = {
      state: 'unreadable',
      asOf: null,
      sources: [
        { harness: 'claude', state: 'unreadable', reason: 'unrecognised record format' },
        { harness: 'codex', state: 'unreadable', reason: "could not list Codex's session records (EACCES)" },
      ],
    };
    const block = overviewWorkspaces(tree(), null, time, usageWith([['/Users/dev/codev', 6]], undefined, tokens));
    const reason = "Claude: unrecognised record format; Codex: could not list Codex's session records (EACCES)";
    const unknown = { text: 'not known', known: false, title: reason };
    expect(block.rows.map((row) => row.tokens)).toEqual([unknown, unknown, unknown]);
    expect(block.total!.tokens).toEqual(unknown);
    expect(block.tokensNote).toBe(`Tokens are not known: ${reason}.`);
  });

  it.each<[string, ReadSnapshot<MachineUsageReport>, string]>([
    ['no usage is read here', { ...usageWith([]), data: { ...usageWith([]).data!, usage: null, usageReason: 'not read: under a test' } }, 'not read: under a test'],
    ['the first usage read failed', { data: null, readAt: null, failure: { kind: 'refused', reason: 'Tower answered 500', at: NOW } }, 'the usage read failed: Tower answered 500'],
    ['this Tower does not serve the usage read', { data: null, readAt: null, failure: { kind: 'absent', reason: 'HTTP 404', at: NOW } }, "not available on this Tower's version"],
  ])('when %s, the tokens are "not known" with the reason', (_name, usage, reason) => {
    const column = overviewTokensColumn(usage, time);
    expect(column.placeholder).toEqual({ text: 'not known', known: false, title: reason });
    expect(column.note).toBe(`Tokens are not known: ${reason}.`);
  });

  it('a later usage read that failed keeps the last figures, and says so', () => {
    const stale = { ...usageWith([['/Users/dev/codev', 0, claude(5000, 0, 0)]]), failure: { kind: 'refused' as const, reason: 'Tower answered 503', at: NOW } };
    const block = overviewWorkspaces(tree(), null, time, stale);
    expect(block.rows[0].tokens.text).toBe('5K');
    expect(block.usageNote?.text).toBe(`Tokens and time as read at t${NOW}; the latest usage read failed: Tower answered 503`);
  });
});

describe('Issue #2060: what the tab labels carry', () => {
  it('the open decisions, the stuck terminals (Spec 2294) and the requests being answered (Issue #2295), each by itself; nothing at zero', () => {
    expect(machineTabCounts(3, 0, 0)).toEqual({ decisions: '3', stuck: null, responding: null });
    expect(machineTabCounts(3, 2, 1)).toEqual({ decisions: '3', stuck: '2 stuck', responding: '1 responding' });
    expect(machineTabCounts(0, 1, 0)).toEqual({ decisions: null, stuck: '1 stuck', responding: null });
    expect(machineTabCounts(0, 0, 0)).toEqual({ decisions: null, stuck: null, responding: null });
  });
});
