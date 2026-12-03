/**
 * Spec 2045 (R8c): the Site tree's filter. One text box narrows the tree as the person types,
 * matching workspace name, architect name, builder id, and issue title or number, case-blind.
 *
 * - A row that matches keeps its ancestors visible and opens them. Its own descendants stay
 *   visible, opened or closed as they were: a matching workspace shows all of its agents.
 * - A finished builder that matches is shown unfolded: its fold opens, holding the matches only.
 * - The stopped group keeps the stopped workspaces that match, and opens when any does.
 * - Labels and counts are left as they are: they describe the workspaces, not the filter.
 *
 * Pure: the component keeps the remembered expansion apart, so clearing the box restores it.
 */

import { siteRowKey } from './siteTree.js';
import type { SiteArchitectNode, SiteBuilderNode, SiteTree, SiteWorkspaceNode } from './siteTree.js';

export interface SiteFilterResult {
  /** The query as matched: trimmed, lower-cased. */
  query: string;
  /** The tree with only what the filter keeps. */
  tree: SiteTree;
  /** Rows the filter opens: every ancestor of a match. */
  expand: ReadonlySet<string>;
  /** How many rows match; 0 means one line says nothing does. */
  matches: number;
}

/** The query as it is matched; '' when the box is blank. */
export function normalizeSiteFilter(query: string): string {
  return query.trim().toLowerCase();
}

function contains(text: string | null, query: string): boolean {
  return text !== null && text.toLowerCase().includes(query);
}

/** A builder matches on its id, its issue's title, or its issue number (`2044` or `#2044`). */
export function builderMatches(b: Pick<SiteBuilderNode, 'id' | 'issueId' | 'issueTitle'>, query: string): boolean {
  if (contains(b.id, query) || contains(b.issueTitle, query)) return true;
  const number = query.startsWith('#') ? query.slice(1) : query;
  return number !== '' && contains(b.issueId, number);
}

interface Pruned<T> {
  node: T;
  matches: number;
}

function pruneArchitect(
  architect: SiteArchitectNode,
  keepAll: boolean,
  query: string,
  expand: Set<string>,
): Pruned<SiteArchitectNode> | null {
  const selfMatches = contains(architect.name, query);
  // Below a matching workspace or architect, every row stays.
  const keep = keepAll || selfMatches;
  const activeMatching = architect.builders.filter((b) => builderMatches(b, query));
  const finishedMatching = architect.finished?.builders.filter((b) => builderMatches(b, query)) ?? [];
  if (activeMatching.length > 0 || finishedMatching.length > 0) expand.add(architect.key);

  let finished = keep ? architect.finished : null;
  if (architect.finished && finishedMatching.length > 0) {
    expand.add(architect.finished.key);
    if (!keep) finished = { ...architect.finished, builders: finishedMatching };
  }
  const builders = keep ? architect.builders : activeMatching;
  if (!keep && builders.length === 0 && finished === null) return null;
  return {
    node: { ...architect, builders, finished },
    matches: Number(selfMatches) + activeMatching.length + finishedMatching.length,
  };
}

function pruneWorkspace(ws: SiteWorkspaceNode, query: string, expand: Set<string>): Pruned<SiteWorkspaceNode> | null {
  const selfMatches = contains(ws.name, query);
  let matches = Number(selfMatches);
  const architects: SiteArchitectNode[] = [];
  for (const architect of ws.architects) {
    const pruned = pruneArchitect(architect, selfMatches, query, expand);
    if (pruned === null) continue;
    architects.push(pruned.node);
    matches += pruned.matches;
  }
  if (matches > Number(selfMatches)) expand.add(ws.key);
  if (!selfMatches && architects.length === 0) return null;
  return { node: { ...ws, architects }, matches };
}

/** The filtered tree; null for a blank query (the whole tree, with the remembered expansion). */
export function filterSiteTree(tree: SiteTree, rawQuery: string): SiteFilterResult | null {
  const query = normalizeSiteFilter(rawQuery);
  if (query === '') return null;
  const expand = new Set<string>();
  let matches = 0;
  const running: SiteWorkspaceNode[] = [];
  for (const ws of tree.running) {
    const pruned = pruneWorkspace(ws, query, expand);
    if (pruned === null) continue;
    running.push(pruned.node);
    matches += pruned.matches;
  }
  const stopped = tree.stopped.workspaces.filter((ws) => contains(ws.name, query));
  if (stopped.length > 0) expand.add(siteRowKey.stoppedGroup);
  matches += stopped.length;
  return {
    query,
    tree: { ...tree, running, stopped: { ...tree.stopped, workspaces: stopped } },
    expand,
    matches,
  };
}
