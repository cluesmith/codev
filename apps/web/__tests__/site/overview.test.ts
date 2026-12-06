/**
 * Issue #2060, Spec 2093: the Overview's model (`overview.ts`), from the same reads the Decisions
 * and Workspaces tabs draw: the five-item cap and "and N more", the asking lines in the tree's
 * words, the Workspaces block's heading (never a stopped count) and its table's rows with their
 * Agents cells, each read's failed state, and what the tab labels carry.
 */
import { describe, it, expect } from 'vitest';
import { buildDecisionsList } from '../../src/site/decisionsList.js';
import {
  agentsCellText,
  OVERVIEW_DECISIONS_MAX,
  overviewDecisions,
  overviewWorkspaces,
  overviewWorkspaceTable,
  siteTabCounts,
  workspaceAgentCounts,
} from '../../src/site/overview.js';
import type { ReadProblem } from '../../src/site/siteReads.js';
import { buildSiteTree, siteRowKey } from '../../src/site/siteTree.js';
import {
  agentsReport,
  ago,
  architect,
  builder,
  DAY,
  decisionsReport,
  decisionsWorkspace,
  HOUR,
  item,
  MIN,
  NOW,
  served,
  workspace,
} from './fixtures.js';

const time = (epochMs: number) => `t${epochMs}`;

/** `n` open items in alpha, the oldest first by their stamps (main-1 oldest). */
function decisions(n: number) {
  const items = Array.from({ length: n }, (_, i) => item(`main-${i + 1}`, {
    question: `Question ${i + 1}?`,
    stamp: { raw: '', instant: ago((n - i) * HOUR) },
  }));
  return buildDecisionsList(decisionsReport([decisionsWorkspace('alpha', items)]), NOW);
}

function tree(openDecisions: Map<string, number> = new Map()) {
  return buildSiteTree({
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

describe('Issue #2060: the Overview, Decisions block', () => {
  it('lists the oldest five, one line each, and says how many more', () => {
    const block = overviewDecisions(decisions(8), null, time);
    expect(OVERVIEW_DECISIONS_MAX).toBe(5);
    expect(block.heading).toBe('Decisions · 8 open');
    expect(block.lines.map((line) => line.ref)).toEqual(['alpha › main-1', 'alpha › main-2', 'alpha › main-3', 'alpha › main-4', 'alpha › main-5']);
    expect(block.lines[0]).toMatchObject({ title: 'Question 1?', age: '8 h' });
    expect(block.more).toBe('and 3 more');
    expect(block.empty).toBe(false);
    expect(block.note).toBeNull();
  });

  it('says nothing more at five or fewer', () => {
    expect(overviewDecisions(decisions(5), null, time)).toMatchObject({ heading: 'Decisions · 5 open', more: null });
    expect(overviewDecisions(decisions(5), null, time).lines).toHaveLength(5);
    expect(overviewDecisions(decisions(1), null, time).lines).toHaveLength(1);
  });

  it('is empty with none open, and reading before the first answer', () => {
    expect(overviewDecisions(decisions(0), null, time)).toMatchObject({ heading: 'Decisions · 0 open', lines: [], more: null, empty: true, note: null });
    expect(overviewDecisions(null, null, time)).toMatchObject({
      heading: 'Decisions',
      empty: false,
      note: { text: 'Reading the open decisions…', alert: false },
    });
  });

  it('a read that failed says so: never as an empty list', () => {
    const first: ReadProblem = { kind: 'first-failed', reason: 'Tower answered 500' };
    expect(overviewDecisions(null, first, time)).toMatchObject({
      heading: 'Decisions',
      lines: [],
      empty: false,
      note: { text: 'Could not read the open decisions: Tower answered 500', alert: true },
    });
    const stale: ReadProblem = { kind: 'stale', readAt: NOW - MIN, reason: 'Tower answered 502' };
    const block = overviewDecisions(decisions(2), stale, time);
    expect(block.lines).toHaveLength(2);
    expect(block.note).toEqual({ text: `As read at t${NOW - MIN}; the latest read failed: Tower answered 502`, alert: false });
  });
});

describe('Spec 2093 R3: the Overview, Workspaces block', () => {
  it('heads the block with the running count only: never how many are stopped', () => {
    expect(overviewWorkspaces(tree(), null, time).heading).toBe('Workspaces · 3 running');
    expect(overviewWorkspaces(null, null, time).heading).toBe('Workspaces');
    const block = overviewWorkspaces(tree(new Map([['/Users/dev/blog', 1]])), null, time);
    expect(JSON.stringify(block)).not.toMatch(/stopped|old-api|blog/i);
  });

  it('lists every agent that is asking, in the tree\'s words and order, landing on its row', () => {
    const block = overviewWorkspaces(tree(), null, time);
    // codev first: the tree puts the workspace with an agent working first (R8a).
    expect(block.asking).toEqual([
      { key: siteRowKey.builder('/Users/dev/codev', 'air-2044'), who: 'codev › air-2044', detail: 'asking a question · 2 min' },
      { key: siteRowKey.architect('/Users/dev/docs-site', 'main'), who: 'docs-site › main', detail: 'at a permission prompt: Bash npm run deploy · 4 min' },
    ]);
  });

  it('the table: one row per running workspace, in the tree\'s order, with its chips and its Agents cell', () => {
    const t = tree(new Map([['/Users/dev/codev', 2]]));
    const rows = overviewWorkspaceTable(t);
    expect(rows.map((row) => row.key)).toEqual(t.running.map((ws) => ws.key));
    expect(rows).toEqual([
      {
        key: siteRowKey.workspace('/Users/dev/codev'),
        name: 'codev',
        decisionsChip: '2 decisions',
        askingChip: '1 asking',
        // main and review; air-2044, aspir-2045 and bugfix-1 (spir-9 finished, bugfix-2 exited).
        counts: { architects: 2, builders: 3, working: 2 },
        agents: '2 architects · 3 builders · 2 working',
      },
      { key: siteRowKey.workspace('/Users/dev/docs-site'), name: 'docs-site', decisionsChip: null, askingChip: '1 asking', counts: { architects: 1, builders: 0, working: 0 }, agents: '1 architect' },
      { key: siteRowKey.workspace('/Users/dev/quiet'), name: 'quiet', decisionsChip: null, askingChip: null, counts: { architects: 0, builders: 0, working: 0 }, agents: 'no agents' },
    ]);
    expect(overviewWorkspaces(t, null, time).rows).toEqual(rows);
  });

  it('the Agents cell leaves out finished builders and exited agents, and its working count is the tree\'s', () => {
    const t = buildSiteTree({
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
    const stoppedOnly = buildSiteTree({ agents: agentsReport([workspace('alpha', { running: false })]), openDecisions: new Map(), now: NOW });
    expect(overviewWorkspaces(stoppedOnly, null, time)).toMatchObject({ heading: 'Workspaces · 0 running', noneRunning: true, rows: [], asking: [] });
    expect(overviewWorkspaces(tree(), null, time).noneRunning).toBe(false);
  });

  it('a read that failed says so: never as an empty table', () => {
    expect(overviewWorkspaces(null, null, time).note).toEqual({ text: "Reading the site's agents…", alert: false });
    const first = overviewWorkspaces(null, { kind: 'first-failed', reason: 'Tower answered 500' }, time);
    expect(first).toMatchObject({ rows: [], noneRunning: false, note: { text: "Could not read the site's agents: Tower answered 500", alert: true } });
    const stale = overviewWorkspaces(tree(), { kind: 'stale', readAt: NOW - DAY, reason: 'timed out' }, time);
    expect(stale.rows).toHaveLength(3);
    expect(stale.note).toEqual({ text: `As read at t${NOW - DAY}; the latest read failed: timed out`, alert: false });
  });
});

describe('Issue #2060: what the tab labels carry', () => {
  it('the open decisions, and the site-wide asking chip; nothing at zero or before a read', () => {
    expect(siteTabCounts(decisions(3), tree())).toEqual({ decisions: '3', workspaces: '2 asking' });
    expect(siteTabCounts(decisions(0), buildSiteTree({ agents: agentsReport([workspace('alpha')]), openDecisions: new Map(), now: NOW })))
      .toEqual({ decisions: null, workspaces: null });
    expect(siteTabCounts(null, null)).toEqual({ decisions: null, workspaces: null });
  });

  it('the asking count is the sum of the workspaces\' "N asking" chips', () => {
    const t = tree();
    const chips = t.running.reduce((sum, ws) => sum + ws.asking, 0);
    expect(siteTabCounts(null, t).workspaces).toBe(`${chips} asking`);
    expect(overviewWorkspaces(t, null, time).asking).toHaveLength(chips);
  });
});
