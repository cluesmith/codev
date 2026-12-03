/**
 * Issue #2060: the Overview tab's model, from the same reads the Decisions and Teams tabs draw.
 * Pure: no React, no DOM.
 *
 * - **Decisions**: "Decisions · N open", the oldest five open items one line each, and "and N more".
 * - **Teams**: "Teams · N running · N stopped"; every agent that is asking, in the tree's words and
 *   order; one line per running team with its chips and its working and idle agents; the stopped
 *   group's count and how many of them have open decisions.
 * - **The tab labels**: the open decisions' count, and the tree's "N asking" chip for the whole site.
 * - **A failed read** says so in its own block, in the words its tab uses (`readProblemText`), so a
 *   read that failed never looks like an empty list.
 */

import type { SiteDecisionsList } from './decisionsList.js';
import { decisionRef } from './decisionsList.js';
import { capitalized, SITE_NOUN } from './siteNoun.js';
import { readProblemText } from './siteReads.js';
import type { ReadProblem } from './siteReads.js';
import { askingChip, siteRowKey } from './siteTree.js';
import type { SiteAgentStatus, SiteTree } from './siteTree.js';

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

export interface OverviewTeamLine {
  key: string;
  name: string;
  decisionsChip: string | null;
  askingChip: string | null;
  /** "2 working · 1 idle", zero parts left out; null when both are zero. */
  agents: string | null;
}

export interface OverviewTeams {
  /** "Teams · 4 running · 3 stopped"; "Teams" before the first answer. */
  heading: string;
  asking: OverviewAskingLine[];
  teams: OverviewTeamLine[];
  /** "3 stopped · 1 with open decisions"; null with none stopped. */
  stopped: string | null;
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

/** "2 working · 1 idle": zero parts left out. */
export function agentsText(activity: { working: number; idle: number }): string | null {
  const parts = [
    ...(activity.working > 0 ? [`${activity.working} working`] : []),
    ...(activity.idle > 0 ? [`${activity.idle} idle`] : []),
  ];
  return parts.length === 0 ? null : parts.join(' · ');
}

export function overviewTeams(tree: SiteTree | null, problem: ReadProblem | null, formatTime: (epochMs: number) => string): OverviewTeams {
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
  const stopped = tree?.stopped ?? null;
  return {
    heading: tree === null ? heading : `${heading} · ${tree.counts}`,
    asking,
    teams: (tree?.running ?? []).map((ws) => ({
      key: ws.key,
      name: ws.name,
      decisionsChip: ws.decisionsChip,
      askingChip: ws.askingChip,
      agents: agentsText(ws.activity),
    })),
    stopped: stopped === null || stopped.count === 0
      ? null
      : `${stopped.count} stopped${stopped.withDecisions > 0 ? ` · ${stopped.withDecisions} with open decisions` : ''}`,
    noneRunning: tree !== null && tree.running.length === 0,
    note: readNote(tree !== null, problem, "the site's agents", "Reading the site's agents…", formatTime),
  };
}

/** The stopped group's row key: where the Overview's stopped line lands. */
export const STOPPED_GROUP_KEY = siteRowKey.stoppedGroup;

/** What the Decisions and Teams tabs' labels carry; null for nothing (none open, none asking, or not read yet). */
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
