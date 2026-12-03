/**
 * Spec 2045 Phase 5 (R13a): an answer from either site read reaches the models only when every
 * entry the models read is the contract; one bad entry makes the whole answer a malformed read.
 */
import { describe, it, expect } from 'vitest';
import { isSiteAgentsReport, isSiteDecisionsReport } from '../../src/site/reportShapes.js';
import {
  agentsReport,
  architect,
  builder,
  decisionsReport,
  decisionsWorkspace,
  item,
  served,
  workspace,
} from './fixtures.js';

const fullAgents = () => agentsReport([
  workspace('codev', {
    architects: [architect('main', { agentState: served('needs-input', { needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } }) })],
    builders: [
      builder('aspir-1', {
        planPhases: [{ id: 'phase_1', title: 'One', status: 'complete' }],
        blockedGate: 'pr',
        blockedSince: '2026-12-02T11:00:00.000Z',
        pr: { number: 1, merged: false, draft: null },
        agentState: served('blocked', { activity: 'idle' }),
      }),
      builder('aspir-2', { agentState: null, tabId: null, issueId: null, issueTitle: null, spawnedByArchitect: null }),
    ],
  }),
  workspace('off', { running: false, lastUsed: null, error: 'unreadable' }),
], { available: false, reason: 'not running' });

const fullDecisions = () => decisionsReport([
  decisionsWorkspace('codev', [
    item('main-1', {
      qa: [
        { kind: 'asked', time: '11:02', markdown: 'Why B?', answered: true },
        { kind: 'answer', name: 'main', time: '11:05', markdown: 'Cheaper.' },
      ],
    }),
    item('main-2', { stamp: null, currentRuling: 'approve', writable: false }),
    item('main-3', {
      stamp: { raw: '9:00 PST?', instant: null, unconvertedReason: 'unknown-zone' },
      problems: ['your-word-missing'],
      writable: false,
    }),
    item('main-4', { stamp: { raw: '9:00', instant: '2026-12-02T09:00:00.000Z', timeOnly: true } }),
  ]),
  decisionsWorkspace('bare', [], { hasFile: false, open: null }),
  decisionsWorkspace('bad', [], { hasFile: null, filePath: null, open: null, reason: 'invalid path' }),
]);

/** `report` with one nested value replaced, by a path of keys and indexes. */
function withValue<T>(report: T, path: Array<string | number>, value: unknown): unknown {
  const copy = structuredClone(report) as Record<string | number, unknown>;
  let at: Record<string | number, unknown> = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[path[path.length - 1]] = value;
  return copy;
}

describe('the agents read', () => {
  it('accepts the contract, every nullable field included', () => {
    expect(isSiteAgentsReport(fullAgents())).toBe(true);
  });

  it.each([
    ['no answer', null, null],
    ['an IDE with no availability', ['ide'], null],
    ['a workspace list that is not a list', ['workspaces'], 'none'],
    ['a workspace that is null', ['workspaces', 0], null],
    ['a workspace with no running flag', ['workspaces', 0, 'running'], undefined],
    ['an architect that is null', ['workspaces', 0, 'architects', 0], null],
    ['an architect with no name', ['workspaces', 0, 'architects', 0, 'name'], 7],
    ['a served state of no known kind', ['workspaces', 0, 'architects', 0, 'agentState', 'state'], 'sleeping'],
    ['an ask of no known kind', ['workspaces', 0, 'architects', 0, 'agentState', 'needsInput'], { kind: 'shout' }],
    ['a builder that is null', ['workspaces', 0, 'builders', 0], null],
    ['a builder with no worktree', ['workspaces', 0, 'builders', 0, 'worktreePath'], null],
    ['a plan phase with no id', ['workspaces', 0, 'builders', 0, 'planPhases', 0], { status: 'complete' }],
    ['a PR with a text number', ['workspaces', 0, 'builders', 0, 'pr', 'number'], '1'],
    ['a builder state with no since', ['workspaces', 0, 'builders', 0, 'agentState', 'since'], null],
  ])('refuses %s', (_name, path, value) => {
    const body = path === null ? value : withValue(fullAgents(), path, value);
    expect(isSiteAgentsReport(body)).toBe(false);
  });
});

describe('the decisions read', () => {
  it('accepts the contract, every nullable field included', () => {
    expect(isSiteDecisionsReport(fullDecisions())).toBe(true);
  });

  it.each([
    ['no answer', null, null],
    ['a workspace that is null', ['workspaces', 0], null],
    ['an open section with no items list', ['workspaces', 0, 'open', 'items'], 'none'],
    ['an item that is null', ['workspaces', 0, 'open', 'items', 0], null],
    ['an item with no id', ['workspaces', 0, 'open', 'items', 0, 'id'], null],
    ['an item whose stamp has no raw text', ['workspaces', 0, 'open', 'items', 0, 'stamp'], { instant: null }],
    ['an option that is null', ['workspaces', 0, 'open', 'items', 0, 'options', 0], null],
    ['an item with no ruling text', ['workspaces', 0, 'open', 'items', 0, 'currentRuling'], undefined],
    ['a Q&A entry that is null', ['workspaces', 0, 'open', 'items', 0, 'qa', 0], null],
    ['a Q&A entry of no known kind', ['workspaces', 0, 'open', 'items', 0, 'qa', 0, 'kind'], 'remark'],
    ['a question with no markdown', ['workspaces', 0, 'open', 'items', 0, 'qa', 0, 'markdown'], undefined],
    ['a question with no answered flag', ['workspaces', 0, 'open', 'items', 0, 'qa', 0, 'answered'], 'yes'],
    ['an answer with no name', ['workspaces', 0, 'open', 'items', 0, 'qa', 1, 'name'], null],
    ['an answer with no time', ['workspaces', 0, 'open', 'items', 0, 'qa', 1, 'time'], 5],
    ['an item problem of no known kind', ['workspaces', 0, 'open', 'items', 2, 'problems'], ['odd']],
    ['an unconverted stamp with no known reason', ['workspaces', 0, 'open', 'items', 2, 'stamp', 'unconvertedReason'], 'late'],
    ['a time-only flag that is not true', ['workspaces', 0, 'open', 'items', 3, 'stamp', 'timeOnly'], false],
    ['a file problem of no known kind', ['workspaces', 0, 'open', 'problems'], ['on-fire']],
    ['a workspace with no file flag', ['workspaces', 1, 'hasFile'], 'no'],
  ])('refuses %s', (_name, path, value) => {
    const body = path === null ? value : withValue(fullDecisions(), path, value);
    expect(isSiteDecisionsReport(body)).toBe(false);
  });
});
