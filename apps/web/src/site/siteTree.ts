/**
 * Spec 2045 (R5–R8): the Workspaces tab's tree, workspace → architect → builder, built from the agents
 * read (`SiteAgentsReport`) and each workspace's open-decision count. Pure: no React, no DOM. The
 * component renders what this returns; ordering is `siteOrder.ts`, expansion `siteExpansion.ts`,
 * the filter `siteFilter.ts`, and the open icons' targets `targets.ts`.
 *
 * States come from the SDK's `siteActivityState`, worded by `describeNeedsInput` and aged by
 * `formatAgeWords`, so this page, the dashboard and the VS Code sidebar never disagree.
 */

import type { SiteAgentsReport, SiteAgentsWorkspace, SiteArchitectRow, SiteBuilderRow } from '@cluesmith/codev-types';
import {
  describeNeedsInput,
  formatAgeWords,
  isSiteFinishedBuilder,
  siteActivityState,
} from '@cluesmith/codev-sdk/builder-helpers';
import type { SiteActivity, SiteActivityReading } from '@cluesmith/codev-sdk/builder-helpers';
import {
  compareArchitectNames,
  compareBuilders,
  compareStoppedWorkspaces,
  compareText,
  compareWorkspaces,
  workspaceActivityTime,
} from './siteOrder.js';
import { SITE_NOUN } from './siteNoun.js';

// ---------------------------------------------------------------------------
// Row keys
// ---------------------------------------------------------------------------

/**
 * Each row's key: stable across reads (so expansion, focus and scroll hold while rows change in
 * place) and the key its remembered expansion is stored under. A kind, then its identifying parts
 * as JSON, so no path or name can make two rows' keys collide.
 */
export const siteRowKey = {
  workspace: (path: string) => `ws:${JSON.stringify([path])}`,
  /** `name` null: the "no architect" row. */
  architect: (path: string, name: string | null) => `arch:${JSON.stringify([path, name])}`,
  /** The "N finished builders" fold of one architect row. */
  finished: (path: string, architect: string | null) => `fold:${JSON.stringify([path, architect])}`,
  builder: (path: string, id: string) => `builder:${JSON.stringify([path, id])}`,
  stoppedGroup: 'stopped',
  stoppedWorkspace: (path: string) => `stopped-ws:${JSON.stringify([path])}`,
} as const;

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

/** The glyph's shape: a filled circle, a diamond, a ring, a dash. */
export type SiteGlyph = 'working' | 'asking' | 'idle' | 'stopped';

export type SiteStateWord = 'Working' | 'Asking' | 'Idle' | 'Exited' | 'Stopped';

export interface SiteAgentStatus<A extends SiteActivity | 'stopped' = SiteActivity | 'stopped'> {
  /** The agent's activity; `stopped` only for a named architect that is not running. */
  activity: A;
  glyph: SiteGlyph;
  word: SiteStateWord;
  /** What an asking agent asks (`describeNeedsInput`); null otherwise. */
  ask: string | null;
  /** When this state began (ISO 8601); null when unknown. */
  since: string | null;
  /** That time as an age in words ("12 min"); null when unknown. */
  age: string | null;
  /** The state in words: "Working · 2 min", "Asking · asking a question · 4 min", "Stopped". */
  text: string;
}

const GLYPH: Record<SiteActivity, SiteGlyph> = { working: 'working', asking: 'asking', idle: 'idle', exited: 'stopped' };
const WORD: Record<SiteActivity, SiteStateWord> = { working: 'Working', asking: 'Asking', idle: 'Idle', exited: 'Exited' };

/** An agent's status as the tree shows it, from the SDK's reading. */
export function agentStatus(reading: SiteActivityReading, now: number): SiteAgentStatus<SiteActivity> {
  const ask = reading.state === 'asking' ? describeNeedsInput(reading.needsInput) : null;
  const age = formatAgeWords(reading.since, now);
  const word = WORD[reading.state];
  return {
    activity: reading.state,
    glyph: GLYPH[reading.state],
    word,
    ask,
    since: reading.since,
    age,
    text: [word, ask, age].filter((part): part is string => !!part).join(' · '),
  };
}

/** A builder's recorded architect that is not running. */
export const STOPPED_ARCHITECT_STATUS: SiteAgentStatus<'stopped'> = {
  activity: 'stopped',
  glyph: 'stopped',
  word: 'Stopped',
  ask: null,
  since: null,
  age: null,
  text: 'Stopped',
};

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export interface SiteGateChip {
  name: string;
  since: string | null;
  /** "at pr gate · 2 h": where the work stands, not a call on the person. */
  text: string;
}

export interface SitePrChip {
  number: number;
  merged: boolean;
  /** Null when not known. */
  draft: boolean | null;
  /** "PR #2051", "PR #2051 · merged", "PR #2051 · draft". */
  text: string;
}

export interface SiteBuilderNode {
  kind: 'builder';
  key: string;
  id: string;
  /** Its dashboard tab, null when it has none. */
  tabId: string | null;
  issueId: string | null;
  issueTitle: string | null;
  /** The protocol phase with plan progress where porch has it: "implement 2 of 3". */
  phase: string;
  gate: SiteGateChip | null;
  pr: SitePrChip | null;
  worktreePath: string;
  status: SiteAgentStatus<SiteActivity>;
  /** Folded into its architect's "N finished builders". */
  finished: boolean;
  /** It has a terminal to open: a tab, and an agent that has not exited. */
  hasTerminal: boolean;
}

export interface SiteFinishedFold {
  key: string;
  /** "2 finished builders". */
  label: string;
  /** By id. */
  builders: SiteBuilderNode[];
}

export interface SiteArchitectNode {
  kind: 'architect';
  key: string;
  /** Null for the "no architect" row. */
  name: string | null;
  /** Whether it is a live architect of the workspace (not a recorded owner that is not running). */
  running: boolean;
  /** Its dashboard tab while it runs; null otherwise. */
  tabId: string | null;
  /** Null for the "no architect" row. */
  status: SiteAgentStatus | null;
  /** It has a terminal to open: running, and its agent has not exited. */
  hasTerminal: boolean;
  /** Its builders that are not finished, in R8a's order. */
  builders: SiteBuilderNode[];
  /** Its finished builders, folded; null when it has none. */
  finished: SiteFinishedFold | null;
}

export interface SiteWorkspaceNode {
  kind: 'workspace';
  key: string;
  path: string;
  name: string;
  /** Its live architects and its builders (finished ones too): what `summary` counts. */
  architectCount: number;
  builderCount: number;
  /** "3 architects · 4 builders", "1 architect · no builders". */
  summary: string;
  /** Its open decisions. */
  decisions: number;
  /** "3 decisions"; null when it has none. */
  decisionsChip: string | null;
  /** Its agents asking. */
  asking: number;
  /** "1 asking"; null when none is. */
  askingChip: string | null;
  /** Whether any of its agents is working. */
  working: boolean;
  /** Its agents on show (live architects, builders not folded away) in each state: what `asking` and `working` count. */
  activity: Record<'working' | 'asking' | 'idle', number>;
  /** R8a's activity time (epoch ms); null when unknown. */
  activityAt: number | null;
  /** "idle 2 d", for its collapsed row: none of its agents works and its activity is a day old or more. */
  idle: string | null;
  /** Why its agents could not all be read (R13a); null when they were. */
  error: string | null;
  architects: SiteArchitectNode[];
}

export interface SiteStoppedWorkspaceNode {
  kind: 'stopped-workspace';
  key: string;
  path: string;
  name: string;
  lastUsed: string | null;
  decisions: number;
  decisionsChip: string | null;
}

export interface SiteStoppedGroup {
  key: typeof siteRowKey.stoppedGroup;
  count: number;
  /** How many of them have open decisions (the R12 count). */
  withDecisions: number;
  /** "Stopped workspaces · 36", and " · 2 with open decisions" when any have them. */
  label: string;
  workspaces: SiteStoppedWorkspaceNode[];
}

export interface SiteTree {
  /** Running workspaces, in R8a's order. */
  running: SiteWorkspaceNode[];
  stopped: SiteStoppedGroup;
  /** "4 running · 36 stopped". */
  counts: string;
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `${n} ${one}` : `${n} ${many}`;
}

function countOrNone(n: number, one: string, many: string): string {
  return n === 0 ? `no ${many}` : plural(n, one, many);
}

/** "2 asking": the chip on a workspace's row, and on the Workspaces tab's label (Issue #2060); null for none. */
export function askingChip(asking: number): string | null {
  return asking > 0 ? `${asking} asking` : null;
}

/** "implement 2 of 3": the protocol phase, with the active plan phase's place among those not skipped. */
export function builderPhaseText(b: Pick<SiteBuilderRow, 'phase' | 'protocolPhase' | 'planPhases'>): string {
  const base = b.protocolPhase || b.phase;
  const phases = b.planPhases.filter((p) => p.status !== 'skipped');
  const index = phases.findIndex((p) => p.id === b.phase);
  if (index === -1) return base;
  return `${base} ${index + 1} of ${phases.length}`;
}

function gateChip(b: SiteBuilderRow, now: number): SiteGateChip | null {
  if (b.blockedGate === null) return null;
  const age = formatAgeWords(b.blockedSince, now);
  return {
    name: b.blockedGate,
    since: b.blockedSince,
    text: age === null ? `at ${b.blockedGate} gate` : `at ${b.blockedGate} gate · ${age}`,
  };
}

function prChip(b: SiteBuilderRow): SitePrChip | null {
  if (b.pr === null) return null;
  const mark = b.pr.merged ? ' · merged' : b.pr.draft === true ? ' · draft' : '';
  return { ...b.pr, text: `PR #${b.pr.number}${mark}` };
}

function builderNode(path: string, b: SiteBuilderRow, reading: SiteActivityReading, now: number): SiteBuilderNode {
  const status = agentStatus(reading, now);
  return {
    kind: 'builder',
    key: siteRowKey.builder(path, b.id),
    id: b.id,
    tabId: b.tabId,
    issueId: b.issueId,
    issueTitle: b.issueTitle,
    phase: builderPhaseText(b),
    gate: gateChip(b, now),
    pr: prChip(b),
    worktreePath: b.worktreePath,
    status,
    finished: isSiteFinishedBuilder({
      phase: b.phase,
      protocolPhase: b.protocolPhase,
      exited: reading.state === 'exited',
      merged: b.pr?.merged ?? false,
    }),
    hasTerminal: b.tabId !== null && reading.state !== 'exited',
  };
}

/** A live architect's row with its reading, computed once per tree. */
interface LiveArchitect {
  row: SiteArchitectRow;
  reading: SiteActivityReading;
}

function architectNode(
  path: string,
  name: string | null,
  live: LiveArchitect | null,
  builders: SiteBuilderNode[],
  now: number,
): SiteArchitectNode {
  const status = live !== null
    ? agentStatus(live.reading, now)
    : name === null ? null : STOPPED_ARCHITECT_STATUS;
  const orderFacts = (b: SiteBuilderNode) => ({ id: b.id, activity: b.status.activity, atGate: b.gate !== null });
  const active = builders.filter((b) => !b.finished).sort((a, b) => compareBuilders(orderFacts(a), orderFacts(b)));
  const finished = builders.filter((b) => b.finished).sort((a, b) => compareText(a.id, b.id));
  return {
    kind: 'architect',
    key: siteRowKey.architect(path, name),
    name,
    running: live !== null,
    tabId: live?.row.tabId ?? null,
    status,
    hasTerminal: live !== null && status?.activity !== 'exited',
    builders: active,
    finished: finished.length === 0 ? null : {
      key: siteRowKey.finished(path, name),
      label: plural(finished.length, 'finished builder', 'finished builders'),
      builders: finished,
    },
  };
}

/**
 * Each builder under the architect that spawned it (R7). No recorded owner: under `main`, or under
 * "no architect" when `main` is not running. A recorded owner that is not running: under a row for
 * that name, in the Stopped state.
 */
function architectNodes(
  ws: SiteAgentsWorkspace,
  live: ReadonlyMap<string, LiveArchitect>,
  builders: SiteBuilderNode[],
  now: number,
): SiteArchitectNode[] {
  const owned = new Map<string | null, SiteBuilderNode[]>();
  for (const a of ws.architects) owned.set(a.name, []);
  ws.builders.forEach((row, index) => {
    const owner = row.spawnedByArchitect ?? (live.has('main') ? 'main' : null);
    const list = owned.get(owner);
    if (list) list.push(builders[index]);
    else owned.set(owner, [builders[index]]);
  });
  return [...owned.entries()]
    .sort(([a], [b]) => compareArchitectNames(a, b))
    .map(([name, list]) => architectNode(ws.path, name, name === null ? null : live.get(name) ?? null, list, now));
}

function runningWorkspaceNode(ws: SiteAgentsWorkspace, decisions: number, now: number): SiteWorkspaceNode {
  const live = new Map(ws.architects.map((row) => [row.name, { row, reading: siteActivityState(row.agentState, row.lastDataAt, now) }]));
  const builderReadings = ws.builders.map((b) => siteActivityState(b.agentState, b.lastDataAt, now));
  const builders = ws.builders.map((b, i) => builderNode(ws.path, b, builderReadings[i], now));
  // The workspace's own figures (asking, working, activity) are its rows on show: a finished builder
  // is folded away, so it neither puts "1 asking" on the row nor opens it with nothing to see.
  const readings = [
    ...[...live.values()].map((a) => a.reading),
    ...builderReadings.filter((_, i) => !builders[i].finished),
  ];
  const activity = {
    working: readings.filter((r) => r.state === 'working').length,
    asking: readings.filter((r) => r.state === 'asking').length,
    idle: readings.filter((r) => r.state === 'idle').length,
  };
  const asking = activity.asking;
  const working = activity.working > 0;
  const activityAt = workspaceActivityTime(readings, now);
  const idleAge = !working && activityAt !== null && now - activityAt >= DAY_MS
    ? formatAgeWords(new Date(activityAt).toISOString(), now)
    : null;
  return {
    kind: 'workspace',
    key: siteRowKey.workspace(ws.path),
    path: ws.path,
    name: ws.name,
    architectCount: ws.architects.length,
    builderCount: ws.builders.length,
    summary: `${countOrNone(ws.architects.length, 'architect', 'architects')} · ${countOrNone(ws.builders.length, 'builder', 'builders')}`,
    decisions,
    decisionsChip: decisions > 0 ? plural(decisions, 'decision', 'decisions') : null,
    asking,
    askingChip: askingChip(asking),
    working,
    activity,
    activityAt,
    idle: idleAge === null ? null : `idle ${idleAge}`,
    error: ws.error,
    architects: architectNodes(ws, live, builders, now),
  };
}

export interface SiteTreeInput {
  agents: SiteAgentsReport;
  /** Open decisions by workspace path (`openDecisionCounts`); a path not in it has none. */
  openDecisions: ReadonlyMap<string, number>;
  now: number;
}

export function buildSiteTree({ agents, openDecisions, now }: SiteTreeInput): SiteTree {
  const decisionsOf = (path: string) => openDecisions.get(path) ?? 0;
  const running = agents.workspaces
    .filter((ws) => ws.running)
    .map((ws) => runningWorkspaceNode(ws, decisionsOf(ws.path), now))
    .sort(compareWorkspaces);
  const stoppedWorkspaces: SiteStoppedWorkspaceNode[] = agents.workspaces
    .filter((ws) => !ws.running)
    .map((ws) => {
      const decisions = decisionsOf(ws.path);
      return {
        kind: 'stopped-workspace' as const,
        key: siteRowKey.stoppedWorkspace(ws.path),
        path: ws.path,
        name: ws.name,
        lastUsed: ws.lastUsed,
        decisions,
        decisionsChip: decisions > 0 ? plural(decisions, 'decision', 'decisions') : null,
      };
    })
    .sort(compareStoppedWorkspaces);
  const withDecisions = stoppedWorkspaces.filter((ws) => ws.decisions > 0).length;
  return {
    running,
    stopped: {
      key: siteRowKey.stoppedGroup,
      count: stoppedWorkspaces.length,
      withDecisions,
      label: `Stopped ${SITE_NOUN.many} · ${stoppedWorkspaces.length}${withDecisions > 0 ? ` · ${withDecisions} with open decisions` : ''}`,
      workspaces: stoppedWorkspaces,
    },
    counts: `${running.length} running · ${stoppedWorkspaces.length} stopped`,
  };
}

/** Where a row sits in a tree: the rows above it, outermost first, and whether it has rows under it. */
export interface SiteRowPlace {
  ancestors: string[];
  hasChildren: boolean;
}

/**
 * The place of the row `key` in `tree`; null when the tree has no such row. The stopped group is a
 * row only while it holds a workspace (a filter can leave it with none).
 */
export function siteRowPlace(tree: SiteTree, key: string): SiteRowPlace | null {
  if (key === tree.stopped.key) return tree.stopped.workspaces.length > 0 ? { ancestors: [], hasChildren: true } : null;
  if (tree.stopped.workspaces.some((ws) => ws.key === key)) return { ancestors: [tree.stopped.key], hasChildren: false };
  for (const ws of tree.running) {
    if (ws.key === key) return { ancestors: [], hasChildren: ws.architects.length > 0 };
    for (const architect of ws.architects) {
      if (architect.key === key) {
        return { ancestors: [ws.key], hasChildren: architect.builders.length > 0 || architect.finished !== null };
      }
      if (architect.builders.some((b) => b.key === key)) return { ancestors: [ws.key, architect.key], hasChildren: false };
      if (architect.finished === null) continue;
      if (architect.finished.key === key) return { ancestors: [ws.key, architect.key], hasChildren: true };
      if (architect.finished.builders.some((b) => b.key === key)) {
        return { ancestors: [ws.key, architect.key, architect.finished.key], hasChildren: false };
      }
    }
  }
  return null;
}
