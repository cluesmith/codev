/**
 * Spec 2045 Phase 5 (R8c): the filter matches workspace name, architect name, builder id, and
 * issue title or number; a match keeps its ancestors and opens them.
 */
import { describe, it, expect } from 'vitest';
import { builderMatches, filterSiteTree } from '../../src/site/siteFilter.js';
import { buildSiteTree, siteRowKey } from '../../src/site/siteTree.js';
import type { SiteTree } from '../../src/site/siteTree.js';
import { siteExpandedKeys } from '../../src/site/siteExpansion.js';
import { NOW, agentsReport, architect, builder, workspace } from './fixtures.js';

const CODEV = '/Users/dev/codev';

function sampleTree(): SiteTree {
  return buildSiteTree({
    agents: agentsReport([
      workspace('codev', {
        architects: [architect('main'), architect('review')],
        builders: [
          builder('aspir-2045', { issueTitle: 'Tower page: the Site view' }),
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

const ids = (t: SiteTree) => t.running.map((ws) => ({
  ws: ws.name,
  architects: ws.architects.map((a) => ({
    name: a.name,
    builders: a.builders.map((b) => b.id),
    finished: a.finished?.builders.map((b) => b.id) ?? null,
  })),
}));

describe('the filter', () => {
  it('is off for a blank box', () => {
    expect(filterSiteTree(sampleTree(), '')).toBeNull();
    expect(filterSiteTree(sampleTree(), '   ')).toBeNull();
  });

  it('keeps a matching builder with its architect and workspace, and opens them', () => {
    const result = filterSiteTree(sampleTree(), '2044')!;
    expect(ids(result.tree)).toEqual([{ ws: 'codev', architects: [{ name: 'main', builders: ['air-2044'], finished: null }] }]);
    expect(result.expand).toEqual(new Set([siteRowKey.workspace(CODEV), siteRowKey.architect(CODEV, 'main')]));
    expect(result.matches).toBe(1);
  });

  it('matches an issue title and an issue number, case-blind, with or without #', () => {
    expect(ids(filterSiteTree(sampleTree(), 'REFUND')!.tree)[0].architects[0].builders).toEqual(['bugfix-321']);
    expect(ids(filterSiteTree(sampleTree(), '#321')!.tree)[0].architects[0].builders).toEqual(['bugfix-321']);
    expect(builderMatches({ id: 'x', issueId: '77', issueTitle: null }, '#77')).toBe(true);
    expect(builderMatches({ id: 'x', issueId: '77', issueTitle: null }, '#')).toBe(false);
  });

  it('keeps every row below a matching architect', () => {
    const result = filterSiteTree(sampleTree(), 'review')!;
    expect(ids(result.tree)).toEqual([{ ws: 'codev', architects: [{ name: 'review', builders: ['aspir-1990'], finished: null }] }]);
    expect(result.expand.has(siteRowKey.workspace(CODEV))).toBe(true);
  });

  it('keeps every row below a matching workspace, opening nothing more', () => {
    const result = filterSiteTree(sampleTree(), 'shop')!;
    expect(ids(result.tree)).toEqual([{ ws: 'shop-api', architects: [{ name: 'main', builders: ['bugfix-321'], finished: null }] }]);
    expect(result.expand.size).toBe(0);
  });

  it('shows a matching finished builder unfolded', () => {
    const result = filterSiteTree(sampleTree(), '1800')!;
    expect(ids(result.tree)).toEqual([{ ws: 'codev', architects: [{ name: 'main', builders: [], finished: ['bugfix-1800'] }] }]);
    expect(result.expand.has(siteRowKey.finished(CODEV, 'main'))).toBe(true);
    expect(result.expand.has(siteRowKey.architect(CODEV, 'main'))).toBe(true);
  });

  it('keeps the stopped workspaces that match and opens their group', () => {
    const result = filterSiteTree(sampleTree(), 'mobile')!;
    expect(result.tree.running).toEqual([]);
    expect(result.tree.stopped.workspaces.map((w) => w.name)).toEqual(['mobile-app']);
    expect(result.tree.stopped.label).toBe('Stopped workspaces · 2');
    expect(result.expand.has(siteRowKey.stoppedGroup)).toBe(true);
  });

  it('says when nothing matches', () => {
    const result = filterSiteTree(sampleTree(), 'no such thing')!;
    expect(result.matches).toBe(0);
    expect(result.tree.running).toEqual([]);
    expect(result.tree.stopped.workspaces).toEqual([]);
  });

  it('opens what it matches on top of the remembered expansion, which clearing it restores', () => {
    const tree = sampleTree();
    const remembered = new Map([[siteRowKey.workspace(CODEV), false]]);
    const filtered = filterSiteTree(tree, 'aspir-2045')!;
    expect(siteExpandedKeys(filtered.tree, remembered, filtered.expand).has(siteRowKey.workspace(CODEV))).toBe(true);
    expect(siteExpandedKeys(tree, remembered).has(siteRowKey.workspace(CODEV))).toBe(false);
  });
});
