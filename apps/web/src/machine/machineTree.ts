/**
 * Spec 2045 (R5–R8): the Workspaces tab's tree, workspace → architect → builder, built from the agents
 * read (`MachineAgentsReport`) and each workspace's open-decision count. Pure: no React, no DOM. The
 * component renders what this returns; ordering is `machineOrder.ts`, expansion `machineExpansion.ts`,
 * the filter `machineFilter.ts`, and the open icons' targets `targets.ts`.
 *
 * States come from the SDK's `machineActivityState`, worded by `describeNeedsInput` and aged by
 * `formatAgeWords`, so this page, the dashboard and the VS Code sidebar never disagree.
 */

import type { MachineAgentsReport, MachineAgentsWorkspace, MachineArchitectRow, MachineBuilderRow, MachineManagerState } from '@cluesmith/codev-types';
import {
  BACKGROUND_WORK_WORDS,
  describeNeedsInput,
  formatAgeWords,
  isMachineFinishedBuilder,
  machineActivityState,
} from '@cluesmith/codev-sdk/builder-helpers';
import type { MachineActivity, MachineActivityReading } from '@cluesmith/codev-sdk/builder-helpers';
import { respondingText } from '@cluesmith/codev-workspace-views';
import { compareArchitectNames, compareBuilders, compareText, compareWorkspaces } from './machineOrder.js';
import { MACHINE_NOUN } from './machineNoun.js';

// ---------------------------------------------------------------------------
// Row keys
// ---------------------------------------------------------------------------

/**
 * Each row's key: stable across reads (so expansion, focus and scroll hold while rows change in
 * place) and the key its remembered expansion is stored under. A kind, then its identifying parts
 * as JSON, so no path or name can make two rows' keys collide.
 */
export const machineRowKey = {
  workspace: (path: string) => `ws:${JSON.stringify([path])}`,
  /** `name` null: the "no architect" row. */
  architect: (path: string, name: string | null) => `arch:${JSON.stringify([path, name])}`,
  /** The "N finished builders" fold of one architect row. */
  finished: (path: string, architect: string | null) => `fold:${JSON.stringify([path, architect])}`,
  builder: (path: string, id: string) => `builder:${JSON.stringify([path, id])}`,
  stoppedGroup: 'stopped',
  stoppedWorkspace: (path: string) => `stopped-ws:${JSON.stringify([path])}`,
  /** Issue #2376: the Machine Manager's row, first in the tree when the host gives it. */
  machineManager: 'machine-manager',
} as const;

/** Issue #2376: the Machine Manager's row's name, by which the filter finds it. */
export const MACHINE_MANAGER_NAME = 'Machine Manager';

/**
 * Issue #2376: the Machine Manager's row, first in the Workspaces tree, as a host that shows the Machine
 * Manager on a page of its own gives it: its state, and that page, which the row opens in another tab.
 */
export interface MachineManagerRow {
  /** Its state as the host last read it (`/api/status`'s `machineManager`); null before the first read. */
  state: MachineManagerState | null;
  /** The page showing it at full size. */
  href: string;
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

/** The glyph's shape: a filled circle, a diamond, a ring, a dash. */
export type MachineGlyph = 'working' | 'asking' | 'idle' | 'stopped';

export type MachineStateWord = 'Working' | 'Asking' | 'Idle' | 'Exited' | 'Stopped';

export interface MachineAgentStatus<A extends MachineActivity | 'stopped' = MachineActivity | 'stopped'> {
  /** The agent's activity; `stopped` only for a named architect that is not running. */
  activity: A;
  glyph: MachineGlyph;
  word: MachineStateWord;
  /** What an asking agent asks (`describeNeedsInput`); null otherwise. */
  ask: string | null;
  /** "background task running" beside an idle agent that left one running (Issue #2336); null otherwise. */
  background: string | null;
  /** When this state began (ISO 8601); null when unknown. */
  since: string | null;
  /** That time as an age in words ("12 min"); null when unknown. */
  age: string | null;
  /** The state in words: "Working · 2 min", "Asking · asking a question · 4 min", "Idle · background task running · 12 min", "Stopped". */
  text: string;
}

const GLYPH: Record<MachineActivity, MachineGlyph> = { working: 'working', asking: 'asking', idle: 'idle', exited: 'stopped' };
const WORD: Record<MachineActivity, MachineStateWord> = { working: 'Working', asking: 'Asking', idle: 'Idle', exited: 'Exited' };

/** An agent's status as the tree shows it, from the SDK's reading. */
export function agentStatus(reading: MachineActivityReading, now: number): MachineAgentStatus<MachineActivity> {
  const ask = reading.state === 'asking' ? describeNeedsInput(reading.needsInput) : null;
  const background = reading.backgroundWork ? BACKGROUND_WORK_WORDS : null;
  const age = formatAgeWords(reading.since, now);
  const word = WORD[reading.state];
  return {
    activity: reading.state,
    glyph: GLYPH[reading.state],
    word,
    ask,
    background,
    since: reading.since,
    age,
    text: [word, ask, background, age].filter((part): part is string => !!part).join(' · '),
  };
}

/** A builder's recorded architect that is not running. */
export const STOPPED_ARCHITECT_STATUS: MachineAgentStatus<'stopped'> = {
  activity: 'stopped',
  glyph: 'stopped',
  word: 'Stopped',
  ask: null,
  background: null,
  since: null,
  age: null,
  text: 'Stopped',
};

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export interface MachineGateChip {
  name: string;
  since: string | null;
  /** "at pr gate · 2 h": where the work stands, not a call on the person. */
  text: string;
}

export interface MachinePrChip {
  number: number;
  merged: boolean;
  /** Null when not known. */
  draft: boolean | null;
  /** "PR #2051", "PR #2051 · merged", "PR #2051 · draft". */
  text: string;
}

export interface MachineBuilderNode {
  kind: 'builder';
  key: string;
  id: string;
  /** Its dashboard tab, null when it has none. */
  tabId: string | null;
  issueId: string | null;
  issueTitle: string | null;
  /** The protocol phase with plan progress where porch has it: "implement 2 of 3". */
  phase: string;
  /** Spec 2458: the builder's own estimate (0, 10, … 100); null when it has said none, or its Tower is older. */
  estimate: number | null;
  gate: MachineGateChip | null;
  pr: MachinePrChip | null;
  worktreePath: string;
  status: MachineAgentStatus<MachineActivity>;
  /** Folded into its architect's "N finished builders". */
  finished: boolean;
  /** It has a terminal to open: a tab, and an agent that has not exited. */
  hasTerminal: boolean;
  /** Issue #2492: the agents read's row it was built from, for a host's agent hooks. */
  row: MachineBuilderRow;
}

export interface MachineFinishedFold {
  key: string;
  /** "2 finished builders". */
  label: string;
  /** By id. */
  builders: MachineBuilderNode[];
}

export interface MachineArchitectNode {
  kind: 'architect';
  key: string;
  /** Null for the "no architect" row. */
  name: string | null;
  /** Whether it is a live architect of the workspace (not a recorded owner that is not running). */
  running: boolean;
  /** Its dashboard tab while it runs; null otherwise. */
  tabId: string | null;
  /** Null for the "no architect" row, and for one that has yet to start. */
  status: MachineAgentStatus | null;
  /** What an architect that has yet to start waits for (Spec 2178); null for any other. */
  notStarted: string | null;
  /** It has a terminal to open: running, and its agent has not exited. */
  hasTerminal: boolean;
  /**
   * Issue #2492: the agents read's row of the live architect, for a host's agent hooks; null for the "no
   * architect" row, a recorded owner that is not running, and one that has yet to start.
   */
  row: MachineArchitectRow | null;
  /** Its builders that are not finished, in R8a's order (`compareBuilders`). */
  builders: MachineBuilderNode[];
  /** Its finished builders, folded; null when it has none. */
  finished: MachineFinishedFold | null;
}

export interface MachineWorkspaceNode {
  kind: 'workspace';
  key: string;
  path: string;
  name: string;
  /** Its live architects and its builders (finished ones too): what `summary` counts. */
  architectCount: number;
  builderCount: number;
  /** "3 architects · 4 builders", "1 architect · no builders". */
  summary: string;
  /** What waits on the owner in its Decisions file (Spec 2209: the one count). */
  decisions: number;
  /** "3 waiting on you"; null when nothing waits. */
  decisionsChip: string | null;
  /** Issue #2295: "1 responding", its requests an architect is still answering; null with none. */
  respondingChip: string | null;
  /** Its agents asking: what opens its row by default. */
  asking: number;
  /** Whether any of its agents is working. */
  working: boolean;
  /** Its agents on show (live architects, builders not folded away) in each state: what `asking` and `working` count. */
  activity: Record<'working' | 'asking' | 'idle', number>;
  /** "idle 2 d", for its collapsed row: none of its agents works and its activity is a day old or more. */
  idle: string | null;
  /** Why its agents could not all be read (R13a); null when they were. */
  error: string | null;
  architects: MachineArchitectNode[];
}

/** Issue #2156: nothing of a stopped workspace is read, so its row carries no decisions. */
export interface MachineStoppedWorkspaceNode {
  kind: 'stopped-workspace';
  key: string;
  path: string;
  name: string;
}

export interface MachineStoppedGroup {
  key: typeof machineRowKey.stoppedGroup;
  count: number;
  /** "Stopped workspaces · 36". */
  label: string;
  /** By name (`compareWorkspaces`), as the running workspaces are. */
  workspaces: MachineStoppedWorkspaceNode[];
}

export interface MachineTree {
  /** Running workspaces, by name (`compareWorkspaces`). */
  running: MachineWorkspaceNode[];
  stopped: MachineStoppedGroup;
  /** "4 running · 36 stopped". */
  counts: string;
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A workspace's activity time (epoch ms), for its "idle 2 d": `now` while any of its agents is working;
 * otherwise the newest time one of them changed state (went idle, asking or exited: the reading's
 * `since`). Null when no agent's time is known. It no longer orders the rows (Issue #2138).
 */
export function workspaceActivityTime(readings: readonly MachineActivityReading[], now: number): number | null {
  if (readings.some((reading) => reading.state === 'working')) return now;
  let newest: number | null = null;
  for (const reading of readings) {
    if (reading.since === null) continue;
    const at = Date.parse(reading.since);
    if (Number.isNaN(at)) continue;
    if (newest === null || at > newest) newest = at;
  }
  return newest;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `${n} ${one}` : `${n} ${many}`;
}

function countOrNone(n: number, one: string, many: string): string {
  return n === 0 ? `no ${many}` : plural(n, one, many);
}

/** "implement 2 of 3": the protocol phase, with the active plan phase's place among those not skipped. */
export function builderPhaseText(b: Pick<MachineBuilderRow, 'phase' | 'protocolPhase' | 'planPhases'>): string {
  const base = b.protocolPhase || b.phase;
  const phases = b.planPhases.filter((p) => p.status !== 'skipped');
  const index = phases.findIndex((p) => p.id === b.phase);
  if (index === -1) return base;
  return `${base} ${index + 1} of ${phases.length}`;
}

function gateChip(b: MachineBuilderRow, now: number): MachineGateChip | null {
  if (b.blockedGate === null) return null;
  const age = formatAgeWords(b.blockedSince, now);
  return {
    name: b.blockedGate,
    since: b.blockedSince,
    text: age === null ? `at ${b.blockedGate} gate` : `at ${b.blockedGate} gate · ${age}`,
  };
}

function prChip(b: MachineBuilderRow): MachinePrChip | null {
  if (b.pr === null) return null;
  const mark = b.pr.merged ? ' · merged' : b.pr.draft === true ? ' · draft' : '';
  return { ...b.pr, text: `PR #${b.pr.number}${mark}` };
}

function builderNode(path: string, b: MachineBuilderRow, reading: MachineActivityReading, now: number): MachineBuilderNode {
  const status = agentStatus(reading, now);
  return {
    kind: 'builder',
    key: machineRowKey.builder(path, b.id),
    id: b.id,
    tabId: b.tabId,
    issueId: b.issueId,
    issueTitle: b.issueTitle,
    phase: builderPhaseText(b),
    estimate: b.estimate ?? null,
    gate: gateChip(b, now),
    pr: prChip(b),
    worktreePath: b.worktreePath,
    status,
    finished: isMachineFinishedBuilder({
      phase: b.phase,
      protocolPhase: b.protocolPhase,
      exited: reading.state === 'exited',
      merged: b.pr?.merged ?? false,
    }),
    hasTerminal: b.tabId !== null && reading.state !== 'exited',
    row: b,
  };
}

/** A live architect's row with its reading, computed once per tree. */
interface LiveArchitect {
  row: MachineArchitectRow;
  reading: MachineActivityReading;
}

function architectNode(
  path: string,
  name: string | null,
  live: LiveArchitect | null,
  notStarted: string | null,
  builders: MachineBuilderNode[],
  now: number,
): MachineArchitectNode {
  const status = live !== null
    ? agentStatus(live.reading, now)
    : name === null || notStarted !== null ? null : STOPPED_ARCHITECT_STATUS;
  const orderFacts = (b: MachineBuilderNode) => ({ id: b.id, activity: b.status.activity, atGate: b.gate !== null });
  const active = builders.filter((b) => !b.finished).sort((a, b) => compareBuilders(orderFacts(a), orderFacts(b)));
  const finished = builders.filter((b) => b.finished).sort((a, b) => compareText(a.id, b.id));
  return {
    kind: 'architect',
    key: machineRowKey.architect(path, name),
    name,
    running: live !== null,
    tabId: live?.row.tabId ?? null,
    status,
    notStarted,
    hasTerminal: live !== null && status?.activity !== 'exited',
    row: live?.row ?? null,
    builders: active,
    finished: finished.length === 0 ? null : {
      key: machineRowKey.finished(path, name),
      label: plural(finished.length, 'finished builder', 'finished builders'),
      builders: finished,
    },
  };
}

/**
 * Each builder under the architect that spawned it (R7). No recorded owner: under `main`, or under
 * "no architect" when `main` is not running. A recorded owner that is not running: under a row for
 * that name, in the Stopped state. An architect that has yet to start has a row too, saying what it
 * waits for (Spec 2178).
 */
function architectNodes(
  ws: MachineAgentsWorkspace,
  live: ReadonlyMap<string, LiveArchitect>,
  builders: MachineBuilderNode[],
  now: number,
): MachineArchitectNode[] {
  const owned = new Map<string | null, MachineBuilderNode[]>();
  for (const a of ws.architects) owned.set(a.name, []);
  const notStarted = new Map((ws.architectsNotStarted ?? []).map((a) => [a.name, a.words]));
  for (const name of notStarted.keys()) owned.set(name, []);
  ws.builders.forEach((row, index) => {
    const owner = row.spawnedByArchitect ?? (live.has('main') ? 'main' : null);
    const list = owned.get(owner);
    if (list) list.push(builders[index]);
    else owned.set(owner, [builders[index]]);
  });
  return [...owned.entries()]
    .sort(([a], [b]) => compareArchitectNames(a, b))
    .map(([name, list]) => architectNode(
      ws.path,
      name,
      name === null ? null : live.get(name) ?? null,
      name === null ? null : notStarted.get(name) ?? null,
      list,
      now,
    ));
}

function runningWorkspaceNode(ws: MachineAgentsWorkspace, decisions: number, responding: number, now: number): MachineWorkspaceNode {
  const live = new Map(ws.architects.map((row) => [row.name, { row, reading: machineActivityState(row.agentState, row.lastDataAt, now) }]));
  const builderReadings = ws.builders.map((b) => machineActivityState(b.agentState, b.lastDataAt, now));
  const builders = ws.builders.map((b, i) => builderNode(ws.path, b, builderReadings[i], now));
  // The workspace's own figures (asking, working, activity) are its rows on show: a finished builder
  // is folded away, so it does not open the row with nothing to see.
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
    key: machineRowKey.workspace(ws.path),
    path: ws.path,
    name: ws.name,
    architectCount: ws.architects.length,
    builderCount: ws.builders.length,
    summary: `${countOrNone(ws.architects.length, 'architect', 'architects')} · ${countOrNone(ws.builders.length, 'builder', 'builders')}`,
    decisions,
    decisionsChip: decisions > 0 ? `${decisions} waiting on you` : null,
    respondingChip: respondingText(responding),
    asking,
    working,
    activity,
    idle: idleAge === null ? null : `idle ${idleAge}`,
    error: ws.error,
    architects: architectNodes(ws, live, builders, now),
  };
}

export interface MachineTreeInput {
  agents: MachineAgentsReport;
  /** Open decisions by workspace path (`openDecisionCounts`); a path not in it has none. */
  openDecisions: ReadonlyMap<string, number>;
  /** Issue #2295: requests being answered, by workspace path (`respondingCounts`); a path not in it has none. */
  responding?: ReadonlyMap<string, number>;
  now: number;
}

export function buildMachineTree({ agents, openDecisions, responding, now }: MachineTreeInput): MachineTree {
  const decisionsOf = (path: string) => openDecisions.get(path) ?? 0;
  const running = agents.workspaces
    .filter((ws) => ws.running)
    .map((ws) => runningWorkspaceNode(ws, decisionsOf(ws.path), responding?.get(ws.path) ?? 0, now))
    .sort(compareWorkspaces);
  const stoppedWorkspaces: MachineStoppedWorkspaceNode[] = agents.workspaces
    .filter((ws) => !ws.running)
    .map((ws) => ({
      kind: 'stopped-workspace' as const,
      key: machineRowKey.stoppedWorkspace(ws.path),
      path: ws.path,
      name: ws.name,
    }))
    .sort(compareWorkspaces);
  return {
    running,
    stopped: {
      key: machineRowKey.stoppedGroup,
      count: stoppedWorkspaces.length,
      label: `Stopped ${MACHINE_NOUN.many} · ${stoppedWorkspaces.length}`,
      workspaces: stoppedWorkspaces,
    },
    counts: `${running.length} running · ${stoppedWorkspaces.length} stopped`,
  };
}

/** Where a row sits in a tree: the rows above it, outermost first, and whether it has rows under it. */
export interface MachineRowPlace {
  ancestors: string[];
  hasChildren: boolean;
}

/**
 * The place of the row `key` in `tree`; null when the tree has no such row. The stopped group is a
 * row only while it holds a workspace (a filter can leave it with none).
 */
export function machineRowPlace(tree: MachineTree, key: string): MachineRowPlace | null {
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
