/**
 * Issue #2060, Spec 2093: the Overview tab's model, from the same reads the Decisions and
 * Workspaces tabs draw. Pure: no React, no DOM.
 *
 * - **Decisions**: "Decisions · N open", the oldest five open items one line each, and "and N more".
 * - **Workspaces** (Spec 2093 R3): "Workspaces · N running", never a stopped count; every agent
 *   that is asking, in the tree's words and order; then the table: one row per running workspace in
 *   the tree's order, each with its chips, its Agents cell and its Your time cell; then each stopped
 *   workspace with time in the window, by name; then "Not in a workspace" when any time belongs to
 *   none; then "All", the sum of the rows above. Under it, a note on what the time is and misses.
 * - **The tab labels**: the open decisions' count, and the tree's "N asking" chip for the whole site.
 * - **A failed read** says so in its own block, in the words its tab uses (`readProblemText`), so a
 *   read that failed never looks like an empty list.
 */

import type { SiteUsageReport } from '@cluesmith/codev-types';
import type { SiteDecisionsList } from './decisionsList.js';
import { decisionRef } from './decisionsList.js';
import { capitalized, SITE_NOUN } from './siteNoun.js';
import { ABSENT_READ_REASON, readProblemText } from './siteReads.js';
import type { ReadProblem, ReadSnapshot } from './siteReads.js';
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

/** A figure cell: the figure, or what is said in its place ("reading…", "not known") with why. */
export interface OverviewFigure {
  /** "1 h 48 min", "0 min"; "reading…" or "not known" when there is no figure. */
  text: string;
  /** False in place of a figure: the cell is muted. */
  known: boolean;
  /** Why there is no figure, for its tooltip; null with a figure. */
  title: string | null;
}

/** One row of the Workspaces block's table. */
export interface OverviewWorkspaceRow {
  /** A running workspace; a stopped one (or one no longer known) with time in the window; or time in none. */
  kind: 'running' | 'stopped' | 'none';
  /** The workspace's path; null for "Not in a workspace". */
  path: string | null;
  /** Its row on the Workspaces tab, where its link lands; null when it has none there. */
  key: string | null;
  name: string;
  decisionsChip: string | null;
  askingChip: string | null;
  /** Its agents, for a running workspace; null otherwise. */
  counts: OverviewAgentCounts | null;
  /** "1 architect · 3 builders · 2 working", zero parts left out; "no agents" for none; "stopped"; "" for none. */
  agents: string;
  /** Your time (Spec 2093 R4). */
  time: OverviewFigure;
}

export interface OverviewWorkspaces {
  /** "Workspaces · 4 running"; "Workspaces" before the first answer. Never a stopped count. */
  heading: string;
  asking: OverviewAskingLine[];
  /**
   * The table's rows: each running workspace, in the tree's order (`compareWorkspaces`); each stopped
   * one with time in the window, by name; "Not in a workspace" when any time belongs to none.
   */
  rows: OverviewWorkspaceRow[];
  /** "All": the sum of the rows' figures, in the same state as they are; null with no rows. */
  total: { time: OverviewFigure } | null;
  /** What the time is and misses, its "since", and why it is not known or not saved; null with no rows. */
  timeNote: string | null;
  /** The read answered and nothing is running. */
  noneRunning: boolean;
  note: OverviewNote | null;
}

/** Spec 2093 (R3, R4): what the table's Your time column reads of the usage read. */
export interface OverviewTimeColumn {
  /** Each workspace's minutes in the window, by path (null: in no workspace); null with no figures. */
  minutes: ReadonlyMap<string | null, number> | null;
  /** What each cell says in place of a figure; null with figures. */
  placeholder: OverviewFigure | null;
  /** The note's words about the time. */
  note: string;
}

/** What the time is, and what it misses (R4's limits). */
export const OVERVIEW_TIME_NOTE =
  "Your time is an estimate, in 6-minute blocks, from what you typed or sent to Tower's terminals: " +
  'reading, thinking and work away from them are missed, so it leans low; one keypress claims a whole ' +
  'block, so scattered touches lean high.';

/** "1 h 48 min", "2 h", "36 min", "0 min". */
export function formatMinutes(minutes: number): string {
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function notKnown(reason: string): { minutes: null; placeholder: OverviewFigure; note: string } {
  return { minutes: null, placeholder: { text: 'not known', known: false, title: reason }, note: `Your time is not known: ${reason}.` };
}

/**
 * The Your time column from the usage read: each workspace's minutes, or what every cell says in
 * their place. A read that could not be made, a Tower that does not serve the read, and a record
 * that could not be read are "not known" with the reason, never zero.
 */
export function overviewTimeColumn(usage: ReadSnapshot<SiteUsageReport>, formatTime: (epochMs: number) => string): OverviewTimeColumn {
  if (usage.failure?.kind === 'absent') return notKnown(ABSENT_READ_REASON);
  const report = usage.data;
  if (report === null) {
    if (usage.failure !== null) return notKnown(`the usage read failed: ${usage.failure.reason}`);
    return { minutes: null, placeholder: { text: 'reading…', known: false, title: null }, note: OVERVIEW_TIME_NOTE };
  }
  if (report.usage === null) return notKnown(report.usageReason ?? 'not read');
  const { time, rows } = report.usage;
  if (time.state === 'unreadable') return notKnown(time.reason ?? 'not read');
  const minutes = new Map<string | null, number>();
  for (const row of rows) {
    if (row.minutes > 0) minutes.set(row.path, (minutes.get(row.path) ?? 0) + row.minutes);
  }
  const parts = [OVERVIEW_TIME_NOTE];
  if (time.since !== null) parts.push(`Recorded since ${sinceText(Date.parse(time.since), Date.parse(report.generatedAt), formatTime)}.`);
  if (time.state === 'unsaved') parts.push(`${capitalized(time.reason ?? 'the record could not be saved')}; this run's counts are kept in memory only.`);
  return { minutes, placeholder: null, note: parts.join(' ') };
}

/**
 * When the record began: a time of day, with "yesterday" when it is not the read's day (a record
 * younger than the 24 h window can have begun on the day before).
 */
function sinceText(since: number, readAt: number, formatTime: (epochMs: number) => string): string {
  const day = (epochMs: number) => new Date(epochMs).toDateString();
  return day(since) === day(readAt) ? formatTime(since) : `${formatTime(since)} yesterday`;
}

function timeFigure(column: OverviewTimeColumn, path: string | null): OverviewFigure {
  if (column.placeholder !== null) return column.placeholder;
  return { text: formatMinutes(column.minutes?.get(path) ?? 0), known: true, title: null };
}

/** The last path segment: what a workspace no longer known is shown by. */
function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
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

/**
 * The Workspaces block's table (Spec 2093 R3): one row per running workspace, in the tree's order;
 * then each stopped workspace with time in the window, by name (one the agents read no longer knows
 * is shown under its path's last segment); then "Not in a workspace" when any time belongs to none.
 * Usage rows are joined to the tree's workspaces by path.
 */
export function overviewWorkspaceTable(tree: SiteTree | null, time: OverviewTimeColumn): OverviewWorkspaceRow[] {
  if (tree === null) return [];
  const running: OverviewWorkspaceRow[] = tree.running.map((ws) => {
    const counts = workspaceAgentCounts(ws);
    return {
      kind: 'running',
      path: ws.path,
      key: ws.key,
      name: ws.name,
      decisionsChip: ws.decisionsChip,
      askingChip: ws.askingChip,
      counts,
      agents: agentsCellText(counts),
      time: timeFigure(time, ws.path),
    };
  });

  const shown = new Set(tree.running.map((ws) => ws.path));
  const stopped: OverviewWorkspaceRow[] = [];
  for (const path of time.minutes?.keys() ?? []) {
    if (path === null || shown.has(path)) continue;
    const node = tree.stopped.workspaces.find((ws) => ws.path === path);
    stopped.push({
      kind: 'stopped',
      path,
      key: node?.key ?? null,
      name: node?.name ?? lastSegment(path),
      decisionsChip: node?.decisionsChip ?? null,
      askingChip: null,
      counts: null,
      agents: 'stopped',
      time: timeFigure(time, path),
    });
  }
  stopped.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const none: OverviewWorkspaceRow[] = time.minutes?.has(null)
    ? [{ kind: 'none', path: null, key: null, name: `Not in a ${SITE_NOUN.one}`, decisionsChip: null, askingChip: null, counts: null, agents: '', time: timeFigure(time, null) }]
    : [];
  return [...running, ...stopped, ...none];
}

/** "All": the sum of the rows' figures, or the rows' own placeholder. */
function totalOf(rows: OverviewWorkspaceRow[], time: OverviewTimeColumn): { time: OverviewFigure } | null {
  if (rows.length === 0) return null;
  if (time.placeholder !== null) return { time: time.placeholder };
  const minutes = rows.reduce((sum, row) => sum + (time.minutes?.get(row.path) ?? 0), 0);
  return { time: { text: formatMinutes(minutes), known: true, title: null } };
}

export function overviewWorkspaces(
  tree: SiteTree | null,
  problem: ReadProblem | null,
  formatTime: (epochMs: number) => string,
  usage: ReadSnapshot<SiteUsageReport>,
): OverviewWorkspaces {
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
  const time = overviewTimeColumn(usage, formatTime);
  const rows = overviewWorkspaceTable(tree, time);
  return {
    heading: tree === null ? heading : `${heading} · ${tree.running.length} running`,
    asking,
    rows,
    total: totalOf(rows, time),
    timeNote: rows.length === 0 ? null : time.note,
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
