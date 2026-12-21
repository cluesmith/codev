/**
 * Spec 2045 Phase 5 (R5–R8): the tree built from the agents read: owners, states, folds, chips,
 * the stopped group and the order.
 */
import { describe, it, expect } from 'vitest';
import {
  agentStatus,
  buildMachineTree,
  builderPhaseText,
  machineRowKey,
  machineRowPlace,
  workspaceActivityTime,
} from '../../src/machine/machineTree.js';
import type { MachineArchitectNode, MachineTree, MachineWorkspaceNode } from '../../src/machine/machineTree.js';
import { machineActivityState } from '@cluesmith/codev-sdk/builder-helpers';
import { DAY, HOUR, MIN, NOW, agentsReport, ago, architect, builder, served, workspace } from './fixtures.js';
import type { MachineAgentsWorkspace } from '@cluesmith/codev-types';

function tree(workspaces: MachineAgentsWorkspace[], decisions: Record<string, number> = {}): MachineTree {
  const counts = new Map(Object.entries(decisions).map(([name, n]) => [`/Users/dev/${name}`, n]));
  return buildMachineTree({ agents: agentsReport(workspaces), openDecisions: counts, now: NOW });
}

function only(t: MachineTree): MachineWorkspaceNode {
  expect(t.running).toHaveLength(1);
  return t.running[0];
}

function architectNamed(ws: MachineWorkspaceNode, name: string | null): MachineArchitectNode {
  const found = ws.architects.find((a) => a.name === name);
  if (!found) throw new Error(`no architect row ${String(name)} in ${ws.architects.map((a) => a.name).join(', ')}`);
  return found;
}

describe('owner fallback (R7)', () => {
  it('puts a builder under the architect that spawned it', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main'), architect('review')],
      builders: [builder('aspir-1990', { spawnedByArchitect: 'review' }), builder('air-2044')],
    })]));
    expect(architectNamed(ws, 'review').builders.map((b) => b.id)).toEqual(['aspir-1990']);
    expect(architectNamed(ws, 'main').builders.map((b) => b.id)).toEqual(['air-2044']);
  });

  it('puts a builder with no recorded owner under main', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main'), architect('review')],
      builders: [builder('air-2044', { spawnedByArchitect: null })],
    })]));
    expect(architectNamed(ws, 'main').builders.map((b) => b.id)).toEqual(['air-2044']);
  });

  it('puts it under "no architect" when main is not running, even beside other architects', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('review')],
      builders: [builder('air-2044', { spawnedByArchitect: null })],
    })]));
    expect(ws.architects.map((a) => a.name)).toEqual(['review', null]);
    const none = architectNamed(ws, null);
    expect(none.status).toBeNull();
    expect(none.running).toBe(false);
    expect(none.hasTerminal).toBe(false);
    expect(none.builders.map((b) => b.id)).toEqual(['air-2044']);
  });

  it('shows a "no architect" row for a running workspace with builders and no architect', () => {
    const ws = only(tree([workspace('codev', { architects: [], builders: [builder('air-1')] })]));
    expect(ws.architects.map((a) => a.name)).toEqual(['main']);
    // Owner recorded as main, main not running: a Stopped row named main.
    expect(ws.architects[0].status?.word).toBe('Stopped');

    const noOwner = only(tree([workspace('codev', { architects: [], builders: [builder('air-1', { spawnedByArchitect: null })] })]));
    expect(noOwner.architects.map((a) => a.name)).toEqual([null]);
    expect(noOwner.summary).toBe('no architects · 1 builder');
  });

  it('gives a recorded owner that is not running a Stopped row under its name', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main')],
      builders: [builder('aspir-7', { spawnedByArchitect: 'ghost' })],
    })]));
    const ghost = architectNamed(ws, 'ghost');
    expect(ghost.running).toBe(false);
    expect(ghost.tabId).toBeNull();
    expect(ghost.hasTerminal).toBe(false);
    expect(ghost.status).toMatchObject({ glyph: 'stopped', word: 'Stopped', text: 'Stopped' });
    expect(ghost.builders.map((b) => b.id)).toEqual(['aspir-7']);
  });

  it('gives an architect that has yet to start a row saying what it waits for, neither stopped nor running (Spec 2178)', () => {
    const words = 'held until codex is signed in, on profile codex';
    const ws = only(tree([workspace('codev', {
      architects: [architect('main')],
      architectsNotStarted: [{ name: 'review', words }],
      builders: [builder('air-1'), builder('aspir-7', { spawnedByArchitect: 'review' })],
    })]));
    expect(ws.architects.map((a) => [a.name, a.notStarted])).toEqual([['main', null], ['review', words]]);
    const review = architectNamed(ws, 'review');
    expect(review).toMatchObject({ running: false, status: null, hasTerminal: false, tabId: null });
    expect(review.builders.map((b) => b.id)).toEqual(['aspir-7']);
    // It is not counted among the workspace's running architects.
    expect(ws.summary).toBe('1 architect · 2 builders');
  });

  it('orders architect rows main first, then by name, "no architect" last', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('review'), architect('main'), architect('ide')],
      builders: [builder('a-1', { spawnedByArchitect: 'gone' })],
    })]));
    expect(ws.architects.map((a) => a.name)).toEqual(['main', 'gone', 'ide', 'review']);
  });
});

describe('state mapping (R8)', () => {
  const statusOf = (agentState: Parameters<typeof machineActivityState>[0], lastDataAt: string | null) =>
    agentStatus(machineActivityState(agentState, lastDataAt, NOW), NOW);

  it('words each served state with its glyph and age', () => {
    expect(statusOf(served('working'), ago(10_000))).toMatchObject({ glyph: 'working', word: 'Working', text: 'Working · 2 min' });
    expect(statusOf(served('idle', { since: ago(40 * MIN) }), ago(40 * MIN))).toMatchObject({ glyph: 'idle', word: 'Idle', text: 'Idle · 40 min' });
    expect(statusOf(served('dead', { since: ago(3 * HOUR) }), null)).toMatchObject({ glyph: 'stopped', word: 'Exited', text: 'Exited · 3 h' });
  });

  it('words an asking agent with what it asks', () => {
    const asking = statusOf(served('needs-input', {
      since: ago(4 * MIN),
      needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm run deploy:preview' },
    }), ago(4 * MIN));
    expect(asking).toMatchObject({
      glyph: 'asking',
      word: 'Asking',
      ask: 'at a permission prompt: Bash npm run deploy:preview',
      text: 'Asking · at a permission prompt: Bash npm run deploy:preview · 4 min',
    });
    expect(statusOf(served('needs-input'), null).ask).toBe('needs input');
  });

  it('words an agent Tower reads at a Claude Code dialog with what it asks, as asking (Issue #2146)', () => {
    const words = 'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal';
    const atDialog = statusOf(served('needs-input', { since: ago(4 * MIN), source: 'tower', needsInput: { kind: 'dialog', summary: words } }), ago(4 * MIN));
    expect(atDialog).toMatchObject({ glyph: 'asking', word: 'Asking', ask: words, text: `Asking · ${words} · 4 min` });
  });

  it('words an agent in whose terminal no input box is found as that, and as no dialog (Issue #2214)', () => {
    const none = statusOf(served('needs-input', { source: 'tower', needsInput: { kind: 'dialog', screen: 'no-input-box' } }), null);
    expect(none.ask).toBe('no input box found in its terminal for a while; look there before pressing any key');
  });

  it('words an agent with only a background task running as idle, the task beside it (Issue #2336)', () => {
    const idle = statusOf(served('idle', { since: ago(12 * MIN), backgroundWork: true }), ago(10_000));
    expect(idle).toMatchObject({ glyph: 'idle', word: 'Idle', background: 'background task running', text: 'Idle · background task running · 12 min' });
    expect(statusOf(served('idle'), null).background).toBeNull();
    const ws = only(tree([workspace('codev', {
      architects: [architect('main', { agentState: served('idle', { backgroundWork: true }) })],
      builders: [builder('air-1', { agentState: served('idle', { backgroundWork: true }) })],
    })]));
    expect(ws.working).toBe(false);
    expect(ws.activity).toEqual({ working: 0, asking: 0, idle: 2 });
  });

  it('reads a stale working as idle', () => {
    expect(statusOf(served('working', { since: ago(HOUR) }), ago(20 * MIN))).toMatchObject({ word: 'Idle', since: ago(20 * MIN) });
  });

  it('reads an agent with no served state by PTY silence', () => {
    expect(statusOf(null, ago(MIN)).word).toBe('Working');
    expect(statusOf(null, ago(HOUR)).word).toBe('Idle');
  });

  it('keeps a gated builder its own activity and gives it a neutral gate chip', () => {
    const ws = only(tree([workspace('codev', {
      builders: [builder('aspir-2045', {
        blockedGate: 'pr',
        blockedSince: ago(12 * MIN),
        agentState: served('blocked', { activity: 'idle', activityAt: ago(12 * MIN), since: ago(12 * MIN) }),
      })],
    })]));
    const b = architectNamed(ws, 'main').builders[0];
    expect(b.status.word).toBe('Idle');
    expect(b.gate).toEqual({ name: 'pr', since: ago(12 * MIN), text: 'at pr gate · 12 min' });
  });

  it('marks agents that have a terminal to open', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main', { agentState: served('dead') })],
      builders: [builder('a-1'), builder('a-2', { tabId: null }), builder('a-3', { agentState: served('dead') })],
    })]));
    const main = architectNamed(ws, 'main');
    expect(main.hasTerminal).toBe(false);
    expect(main.tabId).toBe('architect');
    const byId = Object.fromEntries(main.builders.map((b) => [b.id, b.hasTerminal]));
    expect(byId).toEqual({ 'a-1': true, 'a-2': false, 'a-3': false });
  });
});

describe('builder rows', () => {
  it('shows the protocol phase with plan progress where porch has it', () => {
    const planPhases = [
      { id: 'phase_1', title: 'One', status: 'complete' },
      { id: 'phase_skipped', title: 'Skipped', status: 'skipped' },
      { id: 'phase_2', title: 'Two', status: 'in_progress' },
      { id: 'phase_3', title: 'Three', status: 'pending' },
    ];
    expect(builderPhaseText({ phase: 'phase_2', protocolPhase: 'implement', planPhases })).toBe('implement 2 of 3');
    expect(builderPhaseText({ phase: 'review', protocolPhase: 'review', planPhases })).toBe('review');
    expect(builderPhaseText({ phase: 'specify', protocolPhase: 'specify', planPhases: [] })).toBe('specify');
    expect(builderPhaseText({ phase: 'phase_9', protocolPhase: '', planPhases })).toBe('phase_9');
  });

  it('shows the PR chip with merged or draft where known', () => {
    const ws = only(tree([workspace('codev', {
      builders: [
        builder('a-1', { pr: { number: 2051, merged: false, draft: null } }),
        builder('a-2', { pr: { number: 2052, merged: true, draft: false } }),
        builder('a-3', { pr: { number: 2053, merged: false, draft: true } }),
        builder('a-4'),
      ],
    })]));
    const prs = Object.fromEntries(architectNamed(ws, 'main').builders.map((b) => [b.id, b.pr?.text ?? null]));
    expect(prs).toEqual({ 'a-1': 'PR #2051', 'a-2': 'PR #2052 · merged', 'a-3': 'PR #2053 · draft', 'a-4': null });
  });

  // Spec 2458: the builder's own estimate, never the computed progress.
  it("carries the builder's estimate, null when it said none or its Tower is older", () => {
    const older = builder('a-4');
    delete (older as Partial<typeof older>).estimate;
    const ws = only(tree([workspace('codev', {
      builders: [
        builder('a-1', { estimate: 40, progress: 50 }),
        builder('a-2', { estimate: 0 }),
        builder('a-3', { estimate: null, progress: 50 }),
        older,
      ],
    })]));
    const estimates = Object.fromEntries(architectNamed(ws, 'main').builders.map((b) => [b.id, b.estimate]));
    expect(estimates).toEqual({ 'a-1': 40, 'a-2': 0, 'a-3': null, 'a-4': null });
  });

  it('words a gate with no known time without an age', () => {
    const ws = only(tree([workspace('codev', { builders: [builder('a-1', { blockedGate: 'plan-approval', blockedSince: null })] })]));
    expect(architectNamed(ws, 'main').builders[0].gate?.text).toBe('at plan-approval gate');
  });

  it('orders builders asking, at a gate, working, idle, then by id', () => {
    const ws = only(tree([workspace('codev', {
      builders: [
        builder('idle-1', { agentState: served('idle') }),
        builder('work-1'),
        builder('gate-1', { blockedGate: 'pr', agentState: served('blocked', { activity: 'working', activityAt: ago(MIN) }) }),
        builder('ask-1', { agentState: served('needs-input') }),
      ],
    })]));
    expect(architectNamed(ws, 'main').builders.map((b) => b.id)).toEqual(['ask-1', 'gate-1', 'work-1', 'idle-1']);
  });
});

describe('finished builders', () => {
  it('fold into one line per architect: verified, complete, or exited with a merged PR', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main'), architect('review')],
      builders: [
        builder('done-b', { phase: 'verified', protocolPhase: 'verified' }),
        builder('done-a', { phase: 'complete', protocolPhase: 'complete' }),
        builder('merged-exit', { pr: { number: 5, merged: true, draft: false }, agentState: served('dead') }),
        builder('merged-alive', { pr: { number: 6, merged: true, draft: false } }),
        builder('exited-unmerged', { agentState: served('dead') }),
        builder('review-done', { spawnedByArchitect: 'review', phase: 'verified', protocolPhase: 'verified' }),
      ],
    })]));
    const main = architectNamed(ws, 'main');
    expect(main.finished).toMatchObject({ key: machineRowKey.finished('/Users/dev/codev', 'main'), label: '3 finished builders' });
    expect(main.finished?.builders.map((b) => b.id)).toEqual(['done-a', 'done-b', 'merged-exit']);
    expect(main.builders.map((b) => b.id)).toEqual(['merged-alive', 'exited-unmerged']);
    expect(architectNamed(ws, 'review').finished?.label).toBe('1 finished builder');
  });

  it('gives an architect with none no fold', () => {
    const ws = only(tree([workspace('codev', { builders: [builder('a-1')] })]));
    expect(architectNamed(ws, 'main').finished).toBeNull();
  });
});

describe("Issue #2492: each agent row's read row, for a host's hooks", () => {
  it('carries the read row of every builder, finished ones too, and of every live architect', () => {
    const live = builder('a-1', { terminalId: 'term-b1', harness: 'codex' });
    const done = builder('a-2', { protocolPhase: 'verified', phase: 'verified' });
    const main = architect('main', { terminalId: 'term-a', harness: 'claude' });
    const ws = only(tree([workspace('codev', { architects: [main], builders: [live, done] })]));
    const node = architectNamed(ws, 'main');
    expect(node.row).toBe(main);
    expect(node.builders.map((b) => b.row)).toEqual([live]);
    expect(node.builders[0].row).toBe(live);
    expect(node.finished?.builders[0].row).toBe(done);
  });

  it('gives no row to "no architect", a recorded owner that is not running, or one yet to start', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('review')],
      architectsNotStarted: [{ name: 'later', words: 'waits for its first message' }],
      builders: [builder('a-1', { spawnedByArchitect: 'gone' }), builder('a-2', { spawnedByArchitect: null })],
    })]));
    expect(architectNamed(ws, 'review').row).not.toBeNull();
    expect(architectNamed(ws, 'gone').row).toBeNull();
    expect(architectNamed(ws, 'later').row).toBeNull();
    expect(architectNamed(ws, null).row).toBeNull();
  });
});

describe('workspace rows (R5)', () => {
  it('summarises architects and builders', () => {
    const t = tree([
      workspace('a', { architects: [architect('main'), architect('review'), architect('ide')], builders: [builder('x-1'), builder('x-2'), builder('x-3'), builder('x-4')] }),
      workspace('b', { builders: [] }),
    ]);
    const byName = Object.fromEntries(t.running.map((w) => [w.name, w.summary]));
    expect(byName).toEqual({ a: '3 architects · 4 builders', b: '1 architect · no builders' });
  });

  it('carries the decisions chip, and how many of its agents ask with no chip for them (Spec 2294)', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main', { agentState: served('needs-input') })],
      builders: [builder('a-1', { agentState: served('needs-input') })],
    })], { codev: 3 }));
    expect(ws).toMatchObject({ decisions: 3, decisionsChip: '3 waiting on you', asking: 2 });
    expect(JSON.stringify(ws)).not.toContain('2 asking');
    const quiet = only(tree([workspace('codev')], { codev: 1 }));
    expect(quiet).toMatchObject({ decisionsChip: '1 waiting on you', asking: 0 });
  });

  it('carries the requests being answered as a chip of their own, never in what waits (Issue #2295)', () => {
    const { running } = buildMachineTree({
      agents: agentsReport([workspace('codev'), workspace('docs'), workspace('quiet')]),
      openDecisions: new Map([['/Users/dev/codev', 1]]),
      responding: new Map([['/Users/dev/codev', 2], ['/Users/dev/docs', 1], ['/Users/dev/quiet', 0]]),
      now: NOW,
    });
    expect(running.map((ws) => [ws.name, ws.decisionsChip, ws.respondingChip])).toEqual([
      ['codev', '1 waiting on you', '2 responding'],
      ['docs', null, '1 responding'],
      ['quiet', null, null],
    ]);
  });

  it('leaves folded (finished) builders out of its asking, working and activity figures', () => {
    const ws = only(tree([workspace('codev', {
      architects: [architect('main', { agentState: served('idle', { since: ago(3 * DAY) }) })],
      builders: [
        builder('done-ask', { phase: 'verified', protocolPhase: 'verified', agentState: served('needs-input') }),
        builder('done-work', { phase: 'complete', protocolPhase: 'complete' }),
      ],
    })]));
    expect(ws).toMatchObject({ asking: 0, working: false, idle: 'idle 3 d' });
  });

  it('says "idle 2 d" when none of its agents works and its activity is a day old', () => {
    const idle = only(tree([workspace('mobile', {
      architects: [architect('main', { agentState: served('idle', { since: ago(2 * DAY + HOUR) }), lastDataAt: ago(2 * DAY + HOUR) })],
    })]));
    expect(idle.idle).toBe('idle 2 d');
    const recent = only(tree([workspace('mobile', {
      architects: [architect('main', { agentState: served('idle', { since: ago(23 * HOUR) }) })],
    })]));
    expect(recent.idle).toBeNull();
    const working = only(tree([workspace('mobile', {
      architects: [architect('main', { agentState: served('idle', { since: ago(3 * DAY) }) })],
      builders: [builder('a-1')],
    })]));
    expect(working.idle).toBeNull();
  });

  it('keeps a workspace whose agents could not all be read, with the reason', () => {
    const ws = only(tree([workspace('broken', { error: 'its .builders directory could not be read: EACCES', builders: [] })]));
    expect(ws.error).toBe('its .builders directory could not be read: EACCES');
    expect(ws.architects.map((a) => a.name)).toEqual(['main']);
  });

  it('orders running workspaces by name: open decisions, an agent asking and recent activity do not move a row (Issue #2138)', () => {
    const t = tree([
      workspace('quiet', { architects: [architect('main', { agentState: served('idle', { since: ago(DAY) }) })] }),
      workspace('ruling', { architects: [architect('main', { agentState: served('idle', { since: ago(2 * DAY) }) })] }),
      workspace('Kiosk', { architects: [architect('main', { agentState: served('needs-input') })] }),
      workspace('busy', { builders: [builder('a-1')] }),
      workspace('app10'),
      workspace('app2'),
    ], { ruling: 1 });
    expect(t.running.map((w) => w.name)).toEqual(['app2', 'app10', 'busy', 'Kiosk', 'quiet', 'ruling']);
    // The rows still say what used to move them.
    const row = (name: string) => t.running.find((w) => w.name === name)!;
    expect(row('ruling').decisionsChip).toBe('1 waiting on you');
    expect(row('Kiosk').asking).toBe(1);
    expect(row('busy').working).toBe(true);
  });

  it('breaks a tie of names by path', () => {
    const t = tree([
      workspace('codev', { path: '/Users/zed/codev' }),
      workspace('codev', { path: '/Users/amy/codev' }),
    ]);
    expect(t.running.map((w) => w.path)).toEqual(['/Users/amy/codev', '/Users/zed/codev']);
  });
});

describe('stopped workspaces', () => {
  it('form one group, counted, and show nothing of their decisions (Issue #2156: nothing of them is read)', () => {
    const t = tree([
      workspace('live'),
      workspace('old', { running: false, lastUsed: ago(10 * DAY) }),
      workspace('pending', { running: false, lastUsed: ago(20 * DAY) }),
      workspace('new', { running: false, lastUsed: ago(DAY) }),
    ], { pending: 2 });
    expect(t.counts).toBe('1 running · 3 stopped');
    expect(t.stopped).toEqual(expect.objectContaining({ key: 'stopped', count: 3, label: 'Stopped workspaces · 3' }));
    expect(t.stopped).not.toHaveProperty('withDecisions');
    // By name (Issue #2138): when each was last used does not move a row. A count given for a
    // stopped workspace is not shown: its row carries no decisions at all.
    expect(t.stopped.workspaces).toEqual([
      expect.objectContaining({ name: 'new' }),
      expect.objectContaining({ name: 'old' }),
      expect.objectContaining({ name: 'pending' }),
    ]);
    for (const ws of t.stopped.workspaces) expect(Object.keys(ws).sort()).toEqual(['key', 'kind', 'name', 'path']);
  });

  it('are ordered by name as the running ones are: case-blind, numbers by value, ties by path', () => {
    const t = tree([
      workspace('web10', { running: false, lastUsed: ago(HOUR) }),
      workspace('Web2', { running: false, lastUsed: null }),
      workspace('api', { running: false, lastUsed: ago(30 * DAY), path: '/Users/zed/api' }),
      workspace('api', { running: false, lastUsed: ago(DAY), path: '/Users/amy/api' }),
    ]);
    expect(t.stopped.workspaces.map((w) => w.path)).toEqual(['/Users/amy/api', '/Users/zed/api', '/Users/dev/Web2', '/Users/dev/web10']);
  });

  it('says no more than the count when none has open decisions', () => {
    const t = tree([workspace('off', { running: false })]);
    expect(t.stopped.label).toBe('Stopped workspaces · 1');
    expect(tree([]).stopped).toMatchObject({ count: 0, workspaces: [] });
  });
});

describe('workspace activity time (what "idle 2 d" reads)', () => {
  it('is now while any agent works', () => {
    expect(workspaceActivityTime([
      { state: 'idle', since: ago(HOUR) },
      { state: 'working', since: ago(5 * HOUR) },
    ], NOW)).toBe(NOW);
  });

  it('is otherwise the newest state change (idle, asking or exited)', () => {
    expect(workspaceActivityTime([
      { state: 'idle', since: ago(HOUR) },
      { state: 'exited', since: ago(10 * MIN) },
      { state: 'asking', since: ago(30 * MIN) },
    ], NOW)).toBe(NOW - 10 * MIN);
  });

  it('is null when no time is known', () => {
    expect(workspaceActivityTime([{ state: 'idle', since: null }], NOW)).toBeNull();
    expect(workspaceActivityTime([], NOW)).toBeNull();
  });
});

describe('row keys', () => {
  it('are stable and distinct for any path or name', () => {
    expect(machineRowKey.workspace('/a:b')).not.toBe(machineRowKey.workspace('/a'));
    expect(machineRowKey.architect('/a', 'main')).not.toBe(machineRowKey.architect('/a', null));
    expect(machineRowKey.architect('/a","b', 'c')).not.toBe(machineRowKey.architect('/a', 'b","c'));
    expect(machineRowKey.finished('/a', 'main')).not.toBe(machineRowKey.architect('/a', 'main'));
  });
});

describe('Issue #2060: what the Overview reads from the tree', () => {
  const codev = () => tree([
    workspace('codev', {
      architects: [architect('main', { agentState: served('working'), lastDataAt: ago(5_000) }), architect('review')],
      builders: [
        builder('air-1', { agentState: served('needs-input', { needsInput: { kind: 'question' } }) }),
        builder('air-2', { spawnedByArchitect: 'review', agentState: served('idle') }),
        builder('spir-3', { phase: 'verified', protocolPhase: 'verified', agentState: served('working') }),
        builder('bugfix-4', { agentState: served('dead') }),
      ],
    }),
    workspace('old', { running: false }),
  ]);

  it("counts a workspace's agents on show in each state: what its asking and working say", () => {
    const ws = codev().running[0];
    // main working; review idle; air-1 asking; air-2 idle; spir-3 folded away; bugfix-4 exited.
    expect(ws.activity).toEqual({ working: 1, asking: 1, idle: 2 });
    expect(ws.asking).toBe(ws.activity.asking);
    expect(ws.working).toBe(true);
  });

  it("finds a row's place: its ancestors, outermost first, and whether rows sit under it", () => {
    const t = codev();
    const ws = machineRowKey.workspace('/Users/dev/codev');
    const main = machineRowKey.architect('/Users/dev/codev', 'main');
    const fold = machineRowKey.finished('/Users/dev/codev', 'main');
    expect(machineRowPlace(t, ws)).toEqual({ ancestors: [], hasChildren: true });
    expect(machineRowPlace(t, main)).toEqual({ ancestors: [ws], hasChildren: true });
    expect(machineRowPlace(t, machineRowKey.builder('/Users/dev/codev', 'air-1'))).toEqual({ ancestors: [ws, main], hasChildren: false });
    expect(machineRowPlace(t, fold)).toEqual({ ancestors: [ws, main], hasChildren: true });
    expect(machineRowPlace(t, machineRowKey.builder('/Users/dev/codev', 'spir-3'))).toEqual({ ancestors: [ws, main, fold], hasChildren: false });
    expect(machineRowPlace(t, machineRowKey.stoppedGroup)).toEqual({ ancestors: [], hasChildren: true });
    expect(machineRowPlace(t, machineRowKey.stoppedWorkspace('/Users/dev/old'))).toEqual({ ancestors: [machineRowKey.stoppedGroup], hasChildren: false });
    expect(machineRowPlace(t, machineRowKey.workspace('/Users/dev/gone'))).toBeNull();
    // No stopped workspace (none at all, or none a filter shows): no group row.
    expect(machineRowPlace(tree([workspace('a')]), machineRowKey.stoppedGroup)).toBeNull();
  });
});
