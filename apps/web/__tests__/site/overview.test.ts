/**
 * Issue #2060: the Overview's model (`overview.ts`), from the same reads the Decisions and Teams
 * tabs draw: the five-item cap and "and N more", the asking lines in the tree's words, each team's
 * line, the stopped line, each read's failed state, and what the tab labels carry.
 */
import { describe, it, expect } from 'vitest';
import { buildDecisionsList } from '../../src/site/decisionsList.js';
import { agentsText, OVERVIEW_DECISIONS_MAX, overviewDecisions, overviewTeams, siteTabCounts } from '../../src/site/overview.js';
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

describe('Issue #2060: the Overview, Teams block', () => {
  it('heads the block with the running and stopped counts', () => {
    expect(overviewTeams(tree(), null, time).heading).toBe('Teams · 3 running · 2 stopped');
    expect(overviewTeams(null, null, time).heading).toBe('Teams');
  });

  it('lists every agent that is asking, in the tree\'s words and order, landing on its row', () => {
    const block = overviewTeams(tree(), null, time);
    // codev first: the tree puts the team with an agent working first (R8a).
    expect(block.asking).toEqual([
      { key: siteRowKey.builder('/Users/dev/codev', 'air-2044'), who: 'codev › air-2044', detail: 'asking a question · 2 min' },
      { key: siteRowKey.architect('/Users/dev/docs-site', 'main'), who: 'docs-site › main', detail: 'at a permission prompt: Bash npm run deploy · 4 min' },
    ]);
  });

  it('one line per running team, in the tree\'s order, with its chips and its working and idle agents', () => {
    const block = overviewTeams(tree(new Map([['/Users/dev/codev', 2]])), null, time);
    expect(block.teams).toEqual([
      { key: siteRowKey.workspace('/Users/dev/codev'), name: 'codev', decisionsChip: '2 decisions', askingChip: '1 asking', agents: '2 working · 2 idle' },
      { key: siteRowKey.workspace('/Users/dev/docs-site'), name: 'docs-site', decisionsChip: null, askingChip: '1 asking', agents: null },
      { key: siteRowKey.workspace('/Users/dev/quiet'), name: 'quiet', decisionsChip: null, askingChip: null, agents: null },
    ]);
  });

  it('words the working and idle counts with zero parts left out', () => {
    expect(agentsText({ working: 2, idle: 1 })).toBe('2 working · 1 idle');
    expect(agentsText({ working: 0, idle: 3 })).toBe('3 idle');
    expect(agentsText({ working: 1, idle: 0 })).toBe('1 working');
    expect(agentsText({ working: 0, idle: 0 })).toBeNull();
  });

  it('the stopped line: the count, and how many have open decisions as the collapsed group words it', () => {
    expect(overviewTeams(tree(), null, time).stopped).toBe('2 stopped');
    const withDecisions = tree(new Map([['/Users/dev/blog', 1]]));
    expect(overviewTeams(withDecisions, null, time).stopped).toBe('2 stopped · 1 with open decisions');
    expect(withDecisions.stopped.label).toBe('Stopped teams · 2 · 1 with open decisions');
    const noneStopped = buildSiteTree({ agents: agentsReport([workspace('alpha')]), openDecisions: new Map(), now: NOW });
    expect(overviewTeams(noneStopped, null, time).stopped).toBeNull();
  });

  it('says when nothing is running', () => {
    const stoppedOnly = buildSiteTree({ agents: agentsReport([workspace('alpha', { running: false })]), openDecisions: new Map(), now: NOW });
    expect(overviewTeams(stoppedOnly, null, time)).toMatchObject({ noneRunning: true, teams: [], asking: [], stopped: '1 stopped' });
    expect(overviewTeams(tree(), null, time).noneRunning).toBe(false);
  });

  it('a read that failed says so: never as an empty list', () => {
    expect(overviewTeams(null, null, time).note).toEqual({ text: "Reading the site's agents…", alert: false });
    const first = overviewTeams(null, { kind: 'first-failed', reason: 'Tower answered 500' }, time);
    expect(first).toMatchObject({ teams: [], noneRunning: false, note: { text: "Could not read the site's agents: Tower answered 500", alert: true } });
    const stale = overviewTeams(tree(), { kind: 'stale', readAt: NOW - DAY, reason: 'timed out' }, time);
    expect(stale.teams).toHaveLength(3);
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

  it('the asking count is the sum of the teams\' "N asking" chips', () => {
    const t = tree();
    const chips = t.running.reduce((sum, ws) => sum + ws.asking, 0);
    expect(siteTabCounts(null, t).workspaces).toBe(`${chips} asking`);
    expect(overviewTeams(t, null, time).asking).toHaveLength(chips);
  });
});
