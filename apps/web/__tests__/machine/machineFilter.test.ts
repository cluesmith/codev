/**
 * Spec 2045 Phase 5 (R8c): the filter matches workspace name, architect name, builder id, and
 * issue title or number; a match keeps its ancestors and opens them.
 */
import { describe, it, expect } from 'vitest';
import { builderMatches, filterMachineTree, machineManagerMatches } from '../../src/machine/machineFilter.js';
import { buildMachineTree, machineRowKey } from '../../src/machine/machineTree.js';
import type { MachineTree } from '../../src/machine/machineTree.js';
import { machineExpandedKeys } from '../../src/machine/machineExpansion.js';
import { NOW, agentsReport, architect, builder, workspace } from './fixtures.js';

const CODEV = '/Users/dev/codev';

function sampleTree(): MachineTree {
  return buildMachineTree({
    agents: agentsReport([
      workspace('codev', {
        architects: [architect('main'), architect('review')],
        builders: [
          builder('aspir-2045', { issueTitle: 'Tower page: the Machine view' }),
          builder('air-2044', { issueTitle: 'Rename the Home tab' }),
          builder('aspir-1990', { spawnedByArchitect: 'review', issueTitle: 'Caching the overview' }),
          builder('bugfix-1800', { phase: 'verified', protocolPhase: 'verified', issueTitle: 'Old fix' }),
        ],
      }),
      workspace('shop-api', { builders: [builder('bugfix-321', { issueTitle: 'Refund rounding' })] }),
      workspace('mobile-app', { running: false }),
      workspace('docs-site', { running: false }),
    ]),
    openDecisions: new Map(),
    now: NOW,
  });
}

const ids = (t: MachineTree) => t.running.map((ws) => ({
  ws: ws.name,
  architects: ws.architects.map((a) => ({
    name: a.name,
    builders: a.builders.map((b) => b.id),
    finished: a.finished?.builders.map((b) => b.id) ?? null,
  })),
}));

describe('the filter', () => {
  it('is off for a blank box', () => {
    expect(filterMachineTree(sampleTree(), '')).toBeNull();
    expect(filterMachineTree(sampleTree(), '   ')).toBeNull();
  });

  it('keeps a matching builder with its architect and workspace, and opens them', () => {
    const result = filterMachineTree(sampleTree(), '2044')!;
    expect(ids(result.tree)).toEqual([{ ws: 'codev', architects: [{ name: 'main', builders: ['air-2044'], finished: null }] }]);
    expect(result.expand).toEqual(new Set([machineRowKey.workspace(CODEV), machineRowKey.architect(CODEV, 'main')]));
    expect(result.matches).toBe(1);
  });

  it('matches an issue title and an issue number, case-blind, with or without #', () => {
    expect(ids(filterMachineTree(sampleTree(), 'REFUND')!.tree)[0].architects[0].builders).toEqual(['bugfix-321']);
    expect(ids(filterMachineTree(sampleTree(), '#321')!.tree)[0].architects[0].builders).toEqual(['bugfix-321']);
    expect(builderMatches({ id: 'x', issueId: '77', issueTitle: null }, '#77')).toBe(true);
    expect(builderMatches({ id: 'x', issueId: '77', issueTitle: null }, '#')).toBe(false);
  });

  it('keeps every row below a matching architect', () => {
    const result = filterMachineTree(sampleTree(), 'review')!;
    expect(ids(result.tree)).toEqual([{ ws: 'codev', architects: [{ name: 'review', builders: ['aspir-1990'], finished: null }] }]);
    expect(result.expand.has(machineRowKey.workspace(CODEV))).toBe(true);
  });

  it('keeps every row below a matching workspace, opening nothing more', () => {
    const result = filterMachineTree(sampleTree(), 'shop')!;
    expect(ids(result.tree)).toEqual([{ ws: 'shop-api', architects: [{ name: 'main', builders: ['bugfix-321'], finished: null }] }]);
    expect(result.expand.size).toBe(0);
  });

  it('shows a matching finished builder unfolded', () => {
    const result = filterMachineTree(sampleTree(), '1800')!;
    expect(ids(result.tree)).toEqual([{ ws: 'codev', architects: [{ name: 'main', builders: [], finished: ['bugfix-1800'] }] }]);
    expect(result.expand.has(machineRowKey.finished(CODEV, 'main'))).toBe(true);
    expect(result.expand.has(machineRowKey.architect(CODEV, 'main'))).toBe(true);
  });

  it('keeps the stopped workspaces that match and opens their group', () => {
    const result = filterMachineTree(sampleTree(), 'mobile')!;
    expect(result.tree.running).toEqual([]);
    expect(result.tree.stopped.workspaces.map((w) => w.name)).toEqual(['mobile-app']);
    expect(result.tree.stopped.label).toBe('Stopped workspaces · 2');
    expect(result.expand.has(machineRowKey.stoppedGroup)).toBe(true);
  });

  it('says when nothing matches', () => {
    const result = filterMachineTree(sampleTree(), 'no such thing')!;
    expect(result.matches).toBe(0);
    expect(result.tree.running).toEqual([]);
    expect(result.tree.stopped.workspaces).toEqual([]);
  });

  it('opens what it matches on top of the remembered expansion, which clearing it restores', () => {
    const tree = sampleTree();
    const remembered = new Map([[machineRowKey.workspace(CODEV), false]]);
    const filtered = filterMachineTree(tree, 'aspir-2045')!;
    expect(machineExpandedKeys(filtered.tree, remembered, filtered.expand).has(machineRowKey.workspace(CODEV))).toBe(true);
    expect(machineExpandedKeys(tree, remembered).has(machineRowKey.workspace(CODEV))).toBe(false);
  });
});

describe("Issue #2376: the Machine Manager's row and the filter", () => {
  it('is found by its name, case-blind, trimmed; a blank query keeps it', () => {
    for (const query of ['', '   ', 'machine', 'MANAGER', ' Machine Manager ', 'ne man']) expect(machineManagerMatches(query), query).toBe(true);
  });

  it('is dropped by a query its name does not hold', () => {
    for (const query of ['alpha', 'managers', 'machine-manager', 'shell']) expect(machineManagerMatches(query), query).toBe(false);
  });
});
