/**
 * Issue #2060, Spec 2093: the Overview tab's model, from the same reads the Decisions and
 * Workspaces tabs draw. Pure: no React, no DOM.
 *
 * - **Decisions**: "Decisions · N open", the oldest five open items one line each, and "and N more".
 * - **Workspaces** (Spec 2093 R3): "Workspaces · N running", never a stopped count; every agent
 *   that is asking, in the tree's words and order; then the table, one row per running workspace in
 *   the tree's order, each with its chips and its Agents cell.
 * - **The tab labels**: the open decisions' count, and the tree's "N asking" chip for the whole site.
 * - **A failed read** says so in its own block, in the words its tab uses (`readProblemText`), so a
 *   read that failed never looks like an empty list.
 */

import type { SiteDecisionsList } from './decisionsList.js';
import { decisionRef } from './decisionsList.js';
import { capitalized, SITE_NOUN } from './siteNoun.js';
import { readProblemText } from './siteReads.js';
import type { ReadProblem } from './siteReads.js';
import { askingChip } from './siteTree.js';
import type { SiteAgentStatus, SiteTree, SiteWorkspaceNode } from './siteTree.js';

/** The most open decisions the Overview lists; "and N more" says the rest. */
export const OVERVIEW_DECISIONS_MAX = 5;

/** Where an Overview row lands: its tab, and the row there (a list row's or a tree row's key). */
export type OverviewTarget =
  | { tab: 'decisions'; key: string }
  | { tab: 'workspaces'; key: string };

/** A line under a block's heading in place of rows: still reading, or why the read failed. */
export interface OverviewNote {
  text: string;
  /** The read failed before any answer: nothing is shown in its place. */
  alert: boolean;
}

export interface OverviewDecisionLine {
  key: string;
  /** "alpha › main-14". */
  ref: string;
  title: string;
  age: string | null;
}

export interface OverviewDecisions {
  /** "Decisions · 3 open"; "Decisions" before the first answer. */
  heading: string;
  lines: OverviewDecisionLine[];
  /** "and 4 more"; null when every open item is listed. */
  more: string | null;
  /** The read answered and nothing is open. */
  empty: boolean;
  note: OverviewNote | null;
}

export interface OverviewAskingLine {
  /** The agent's tree row. */
  key: string;
  /** "docs-site › main". */
  who: string;
  /** "at a permission prompt: Bash · 4 min": the tree's words for what it asks, and its age. */
  detail: string;
}

/** The counts a workspace's Agents cell words (Spec 2093 R3). */
export interface OverviewAgentCounts {
  /** Its live architects whose agent has not exited. */
  architects: number;
  /** Its builders not finished (not folded away) whose agent has not exited. */
  builders: number;
  /** How many of those are working: the owner's "active". Equals the tree's `activity.working`. */
  working: number;
}

/** One row of the Workspaces block's table. */
export interface OverviewWorkspaceRow {
  /** Its row on the Workspaces tab, where its link lands. */
  key: string;
  name: string;
  decisionsChip: string | null;
  askingChip: string | null;
  counts: OverviewAgentCounts;
  /** "1 architect · 3 builders · 2 working", zero parts left out; "no agents" for none. */
  agents: string;
}

export interface OverviewWorkspaces {
  /** "Workspaces · 4 running"; "Workspaces" before the first answer. Never a stopped count. */
  heading: string;
  asking: OverviewAskingLine[];
  /** The table's rows: each running workspace, in the tree's order (`compareWorkspaces`). */
  rows: OverviewWorkspaceRow[];
  /** The read answered and nothing is running. */
  noneRunning: boolean;
  note: OverviewNote | null;
}

/** What a block says about its read, if anything: reading before the first answer, or the failure. */
function readNote(hasData: boolean, problem: ReadProblem | null, subject: string, reading: string, formatTime: (epochMs: number) => string): OverviewNote | null {
  if (problem !== null) return { text: readProblemText(subject, problem, formatTime), alert: problem.kind === 'first-failed' };
  return hasData ? null : { text: reading, alert: false };
}

export function overviewDecisions(list: SiteDecisionsList | null, problem: ReadProblem | null, formatTime: (epochMs: number) => string): OverviewDecisions {
  const rows = list?.rows ?? [];
  const shown = rows.slice(0, OVERVIEW_DECISIONS_MAX);
  return {
    heading: list === null ? 'Decisions' : `Decisions · ${rows.length} open`,
    lines: shown.map((row) => ({ key: row.key, ref: decisionRef(row), title: row.item.question, age: row.age })),
    more: rows.length > shown.length ? `and ${rows.length - shown.length} more` : null,
    empty: list !== null && rows.length === 0,
    note: readNote(list !== null, problem, 'the open decisions', 'Reading the open decisions…', formatTime),
  };
}

function askingDetail(status: SiteAgentStatus): string {
  return [status.ask, status.age].filter((part): part is string => !!part).join(' · ');
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `${n} ${one}` : `${n} ${many}`;
}

/**
 * A running workspace's Agents cell counts, from the tree's architect nodes: each live architect,
 * and each architect node's `builders` (which leave out the finished fold), with any agent that
 * has exited left out. Not the node's `architectCount`/`builderCount`, which count finished
 * builders too.
 */
export function workspaceAgentCounts(ws: SiteWorkspaceNode): OverviewAgentCounts {
  const counts: OverviewAgentCounts = { architects: 0, builders: 0, working: 0 };
  for (const architect of ws.architects) {
    if (architect.running && architect.status !== null && architect.status.activity !== 'exited') {
      counts.architects += 1;
      if (architect.status.activity === 'working') counts.working += 1;
    }
    for (const builder of architect.builders) {
      if (builder.status.activity === 'exited') continue;
      counts.builders += 1;
      if (builder.status.activity === 'working') counts.working += 1;
    }
  }
  return counts;
}

/** "1 architect · 3 builders · 2 working", zero parts left out; "no agents" when there are none. */
export function agentsCellText(counts: OverviewAgentCounts): string {
  if (counts.architects === 0 && counts.builders === 0) return 'no agents';
  return [
    ...(counts.architects > 0 ? [plural(counts.architects, 'architect', 'architects')] : []),
    ...(counts.builders > 0 ? [plural(counts.builders, 'builder', 'builders')] : []),
    ...(counts.working > 0 ? [`${counts.working} working`] : []),
  ].join(' · ');
}

/** The Workspaces block's table (Spec 2093 R3): one row per running workspace, in the tree's order. */
export function overviewWorkspaceTable(tree: SiteTree | null): OverviewWorkspaceRow[] {
  return (tree?.running ?? []).map((ws) => {
    const counts = workspaceAgentCounts(ws);
    return {
      key: ws.key,
      name: ws.name,
      decisionsChip: ws.decisionsChip,
      askingChip: ws.askingChip,
      counts,
      agents: agentsCellText(counts),
    };
  });
}

export function overviewWorkspaces(tree: SiteTree | null, problem: ReadProblem | null, formatTime: (epochMs: number) => string): OverviewWorkspaces {
  const heading = capitalized(SITE_NOUN.many);
  const asking: OverviewAskingLine[] = [];
  for (const ws of tree?.running ?? []) {
    for (const architect of ws.architects) {
      // The agents the row's "N asking" counts: live architects and the builders not folded away.
      if (architect.running && architect.name !== null && architect.status?.activity === 'asking') {
        asking.push({ key: architect.key, who: `${ws.name} › ${architect.name}`, detail: askingDetail(architect.status) });
      }
      for (const builder of architect.builders) {
        if (builder.status.activity === 'asking') {
          asking.push({ key: builder.key, who: `${ws.name} › ${builder.id}`, detail: askingDetail(builder.status) });
        }
      }
    }
  }
  return {
    heading: tree === null ? heading : `${heading} · ${tree.running.length} running`,
    asking,
    rows: overviewWorkspaceTable(tree),
    noneRunning: tree !== null && tree.running.length === 0,
    note: readNote(tree !== null, problem, "the site's agents", "Reading the site's agents…", formatTime),
  };
}

/** What the Decisions and Workspaces tabs' labels carry; null for nothing (none open, none asking, or not read yet). */
export interface SiteTabCounts {
  /** "3". */
  decisions: string | null;
  /** "2 asking". */
  workspaces: string | null;
}

export function siteTabCounts(list: SiteDecisionsList | null, tree: SiteTree | null): SiteTabCounts {
  const open = list?.rows.length ?? 0;
  const asking = (tree?.running ?? []).reduce((sum, ws) => sum + ws.asking, 0);
  return { decisions: open > 0 ? String(open) : null, workspaces: askingChip(asking) };
}
