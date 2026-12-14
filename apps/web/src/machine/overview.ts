/**
 * Issue #2060, Spec 2093: the Overview tab's model, from the same reads the Decisions and
 * Workspaces tabs draw. Pure: no React, no DOM.
 *
 * - **Decisions**: "Attention · N waiting", with "· N responding" beside it while a request is being
 *   answered (Issue #2295); the list's first five items one line each, in its order
 *   (by kind, then oldest first; Spec 2209), each with its kind, and "and N more". Spec 2269: after the
 *   items, the requests waiting on the owner, oldest first, counted with them; a request still with
 *   its architect is not listed here.
 * - **Workspaces** (Spec 2093 R3): "Workspaces · N running", never a stopped count; every agent
 *   that is asking, in the tree's words and order; then the table: one row per running workspace in
 *   the tree's order (by name), each with its chips, its Agents cell, its Tokens cell and its Your time
 *   cell; then each stopped workspace with tokens or time in the window, by name in the same order
 *   (`compareWorkspaces`); then "Not in a workspace" when any tokens or time belong to none; then
 *   "All", the sum of the rows above. Under it, a note naming the tokens' sources and as of when, and
 *   what the time is and misses.
 * - **The tab labels**: the open decisions' count and the "N responding" chip (Issue #2295), and the tree's "N asking" chip for the whole machine.
 * - **A failed read** says so in its own block, in the words its tab uses (`readProblemText`), so a
 *   read that failed never looks like an empty list.
 */

import type { DecisionKind, MachineTokenSource, MachineUsageReport, MachineUsageRow, TimeReporting } from '@cluesmith/codev-types';
import { attentionCounts, respondingText } from '@cluesmith/codev-workspace-views';
import type { MachineDecisionsList } from './decisionsList.js';
import { decisionRef, listCounts } from './decisionsList.js';
import { capitalized, MACHINE_NOUN } from './machineNoun.js';
import { compareWorkspaces } from './machineOrder.js';
import { ABSENT_READ_REASON, readProblem, readProblemText } from './machineReads.js';
import type { ReadProblem, ReadSnapshot } from './machineReads.js';
import { askingChip } from './machineTree.js';
import type { MachineAgentStatus, MachineTree, MachineWorkspaceNode } from './machineTree.js';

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
  /** "alpha › main-14"; a request's workspace, "alpha" (Spec 2269). */
  ref: string;
  title: string;
  age: string | null;
  /** Spec 2209: the item's kind (`decisionKindOf`), as the list's row and its group name it; `request` for a request (Spec 2269). */
  kind: DecisionKind | 'unknown' | 'request';
}

export interface OverviewDecisions {
  /** "Attention · 3 waiting", "Attention · 3 waiting · 1 responding"; "Attention" with neither, and before the first answer. */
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
  /** "1 h 48 min", "18.4M", "0 min"; "reading…" or "not known" when there is no figure. */
  text: string;
  /** False in place of a figure: the cell is muted. */
  known: boolean;
  /** Its tooltip: why there is no figure, or what a figure is made of (tokens by harness and kind); null for none. */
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
  /** "1 responding" (Issue #2295); null with no request being answered. */
  respondingChip: string | null;
  askingChip: string | null;
  /** Its agents, for a running workspace; null otherwise. */
  counts: OverviewAgentCounts | null;
  /** "1 architect · 3 builders · 2 working", zero parts left out; "no agents" for none; "stopped"; "" for none. */
  agents: string;
  /** Tokens over the window (Spec 2093 R5). */
  tokens: OverviewFigure;
  /** Your time (Spec 2093 R4). */
  time: OverviewFigure;
}

export interface OverviewWorkspaces {
  /** "Workspaces · 4 running"; "Workspaces" before the first answer. Never a stopped count. */
  heading: string;
  asking: OverviewAskingLine[];
  /**
   * The table's rows: each running workspace, in the tree's order (`compareWorkspaces`: by name); each
   * stopped one with tokens or time in the window, by name in that same order; "Not in a workspace" when
   * any belong to none.
   */
  rows: OverviewWorkspaceRow[];
  /** "All": the sum of the rows' figures, in the same state as they are; null with no rows. */
  total: { tokens: OverviewFigure; time: OverviewFigure } | null;
  /** The Tokens column's heading: "Tokens · 24 h", with "· Codex only" when only some sources were read. */
  tokensHeading: string;
  /** The tokens' sources, as of when, and what is not known or passed over; null with no rows or nothing to say. */
  tokensNote: string | null;
  /** What the time is and misses, its "since", and why it is not known or not saved; null with no rows. */
  timeNote: string | null;
  /** The read answered and nothing is running. */
  noneRunning: boolean;
  /** The agents read's line: reading before its first answer, or its failure. */
  note: OverviewNote | null;
  /**
   * The usage read's line (R10): when the table keeps the tokens and time of an earlier read because
   * the latest failed, when they were read and why the latest failed; null otherwise, and with no
   * rows. A first read that failed needs none: its cells are "not known" and the notes say why.
   */
  usageNote: OverviewNote | null;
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
export function overviewTimeColumn(usage: ReadSnapshot<MachineUsageReport>, formatTime: (epochMs: number) => string): OverviewTimeColumn {
  if (usage.failure?.kind === 'absent') return notKnown(ABSENT_READ_REASON);
  const report = usage.data;
  if (report === null) {
    if (usage.failure !== null) return notKnown(`the usage read failed: ${usage.failure.reason}`);
    return { minutes: null, placeholder: { text: 'reading…', known: false, title: null }, note: OVERVIEW_TIME_NOTE };
  }
  if (report.usage === null) return notKnown(report.usageReason ?? 'not read');
  const { time, rows } = report.usage;
  const readAt = Date.parse(report.generatedAt);
  const reporting = time.reporting ? reportingText(time.reporting, readAt, formatTime) : null;
  if (time.state === 'unreadable') {
    const column = notKnown(time.reason ?? 'not read');
    return reporting === null ? column : { ...column, note: `${column.note} ${reporting}` };
  }
  const minutes = new Map<string | null, number>();
  for (const row of rows) {
    if (row.minutes > 0) minutes.set(row.path, (minutes.get(row.path) ?? 0) + row.minutes);
  }
  const parts = [OVERVIEW_TIME_NOTE];
  if (time.since !== null) parts.push(`Recorded since ${sinceText(Date.parse(time.since), Date.parse(report.generatedAt), formatTime)}.`);
  if (time.state === 'unsaved') parts.push(`${capitalized(time.reason ?? 'the record could not be saved')}; this run's counts are kept in memory only.`);
  if (reporting !== null) parts.push(reporting);
  return { minutes, placeholder: null, note: parts.join(' ') };
}

/**
 * Issue #2113: while this Tower reports your time to Codev Cloud, that it does, when it last sent,
 * how many blocks are still owed, and why it is not sending, when it is not.
 */
function reportingText(reporting: TimeReporting, readAt: number, formatTime: (epochMs: number) => string): string {
  const sent = reporting.lastSentAt === null ? 'nothing sent yet' : `last sent ${whenText(Date.parse(reporting.lastSentAt), readAt, formatTime)}`;
  const owed = reporting.owedBlocks === null
    ? 'how many blocks are owed is not known'
    : `${reporting.owedBlocks} ${reporting.owedBlocks === 1 ? 'block' : 'blocks'} still owed`;
  const parts = [`Your time is reported to Codev Cloud: ${sent}, ${owed}.`];
  if (reporting.problem !== null) parts.push(`${capitalized(reporting.problem)}.`);
  if (reporting.nextTryAt !== null) parts.push(`Next try ${whenText(Date.parse(reporting.nextTryAt), readAt, formatTime)}.`);
  return parts.join(' ');
}

/** A time of day, with its date when it is not the read's day. */
function whenText(at: number, readAt: number, formatTime: (epochMs: number) => string): string {
  const day = (epochMs: number) => new Date(epochMs).toDateString();
  return day(at) === day(readAt) ? formatTime(at) : `${formatTime(at)} on ${day(at)}`;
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

/** Spec 2093 (R3, R5): what the table's Tokens column reads of the usage read. */
export interface OverviewTokensColumn {
  /** Each workspace's tokens by source, by path (null: in no workspace); null with no figures. */
  sums: ReadonlyMap<string | null, MachineUsageRow['tokens']> | null;
  /** What each cell says in place of a figure; null with figures. */
  placeholder: OverviewFigure | null;
  heading: string;
  /** The note's words about the tokens; null when there is nothing to say. */
  note: string | null;
}

export const OVERVIEW_TOKENS_HEADING = 'Tokens · 24 h';

const HARNESS_NAMES: Record<MachineTokenSource['harness'], string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };

const TOKEN_UNITS: ReadonlyArray<[string, number]> = [['B', 1e9], ['M', 1e6], ['K', 1e3]];

/** "18.4M", "184M", "920K", "12.3K", "740", "0": one decimal under 100 of a unit. */
export function formatTokens(n: number): string {
  const whole = Math.round(n);
  for (let i = 0; i < TOKEN_UNITS.length; i++) {
    const [unit, size] = TOKEN_UNITS[i];
    if (whole < size) continue;
    const value = whole / size;
    const text = value < 100 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
    // Rounded up to the next unit ("1000K"): say it in that unit.
    if (Number(text) >= 1000 && i > 0) return `${(whole / TOKEN_UNITS[i - 1][1]).toFixed(1).replace(/\.0$/, '')}${TOKEN_UNITS[i - 1][0]}`;
    return `${text}${unit}`;
  }
  return String(whole);
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function sentence(text: string): string {
  return `${capitalized(text)}${/[.…]$/.test(text) ? '' : '.'}`;
}

function tokensNotKnown(reason: string): OverviewTokensColumn {
  return { sums: null, placeholder: { text: 'not known', known: false, title: reason }, heading: OVERVIEW_TOKENS_HEADING, note: `Tokens are not known: ${reason}.` };
}

const sumOf = (tokens: MachineUsageRow['tokens']) => tokens.reduce((sum, t) => sum + t.input + t.cachedInput + t.output, 0);

/**
 * The Tokens column from the usage read (R3's states): figures when every source Codev reads was
 * read; "reading…" in every cell while any is on its first pass; the sources read, named in the
 * heading, when others could not be; "not known" with the reasons when none could. A read that could
 * not be made, or a Tower that does not serve it, is "not known", never zero.
 */
export function overviewTokensColumn(usage: ReadSnapshot<MachineUsageReport>, formatTime: (epochMs: number) => string): OverviewTokensColumn {
  if (usage.failure?.kind === 'absent') return tokensNotKnown(ABSENT_READ_REASON);
  const report = usage.data;
  if (report === null) {
    if (usage.failure !== null) return tokensNotKnown(`the usage read failed: ${usage.failure.reason}`);
    return { sums: null, placeholder: { text: 'reading…', known: false, title: null }, heading: OVERVIEW_TOKENS_HEADING, note: null };
  }
  if (report.usage === null) return tokensNotKnown(report.usageReason ?? 'not read');
  const { tokens, rows } = report.usage;
  const counted = tokens.sources.filter((s) => s.state !== 'not-recorded');
  const notRecorded = tokens.sources.filter((s) => s.state === 'not-recorded' && s.reason !== null).map((s) => sentence(s.reason!));
  if (tokens.state === 'reading') {
    return {
      sums: null,
      placeholder: { text: 'reading…', known: false, title: null },
      heading: OVERVIEW_TOKENS_HEADING,
      note: `Tokens: reading the ${joinNames(counted.map((s) => HARNESS_NAMES[s.harness]))} session records…`,
    };
  }
  const unknown = counted.filter((s) => s.state !== 'read');
  const why = (s: MachineTokenSource) => `${HARNESS_NAMES[s.harness]}: ${s.reason ?? 'not read'}`;
  if (tokens.state === 'unreadable') return tokensNotKnown(unknown.map(why).join('; ') || 'no session records were read');

  const read = counted.filter((s) => s.state === 'read');
  const readNames = read.map((s) => HARNESS_NAMES[s.harness]);
  const sums = new Map<string | null, MachineUsageRow['tokens']>();
  for (const row of rows) {
    if (sumOf(row.tokens) > 0) sums.set(row.path, [...(sums.get(row.path) ?? []), ...row.tokens]);
  }
  const asOf = tokens.asOf === null ? '' : `, as of ${formatTime(Date.parse(tokens.asOf))}`;
  const parts = [`Tokens from ${joinNames(readNames)} session records${asOf}.`];
  for (const source of unknown) parts.push(`${HARNESS_NAMES[source.harness]}'s are not known: ${source.reason ?? 'not read'}.`);
  for (const source of read) if (source.reason !== null) parts.push(sentence(source.reason));
  parts.push(...notRecorded);
  return {
    sums,
    placeholder: null,
    heading: tokens.state === 'partial' ? `${OVERVIEW_TOKENS_HEADING} · ${joinNames(readNames)} only` : OVERVIEW_TOKENS_HEADING,
    note: parts.join(' '),
  };
}

/** The tooltip of a token figure: each harness's input, cached input and output. */
function tokensSplit(tokens: MachineUsageRow['tokens']): string | null {
  const byHarness = new Map<string, { input: number; cachedInput: number; output: number }>();
  for (const t of tokens) {
    const into = byHarness.get(t.harness) ?? { input: 0, cachedInput: 0, output: 0 };
    into.input += t.input;
    into.cachedInput += t.cachedInput;
    into.output += t.output;
    byHarness.set(t.harness, into);
  }
  const lines = [...byHarness].map(([harness, c]) =>
    `${HARNESS_NAMES[harness as MachineTokenSource['harness']] ?? harness}: ${formatTokens(c.input)} input · ${formatTokens(c.cachedInput)} cached input · ${formatTokens(c.output)} output`);
  return lines.length > 0 ? lines.join('\n') : null;
}

function tokensFigureOf(column: OverviewTokensColumn, tokens: MachineUsageRow['tokens']): OverviewFigure {
  if (column.placeholder !== null) return column.placeholder;
  return { text: formatTokens(sumOf(tokens)), known: true, title: tokensSplit(tokens) };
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

export function overviewDecisions(list: MachineDecisionsList | null, problem: ReadProblem | null, formatTime: (epochMs: number) => string): OverviewDecisions {
  const lines: OverviewDecisionLine[] = [
    ...(list?.rows ?? []).map((row) => ({ key: row.key, ref: decisionRef(row), title: row.item.question, age: row.age, kind: row.kind })),
    ...(list?.requests ?? []).filter((row) => row.waitingOn === 'owner')
      .map((row) => ({ key: row.key, ref: row.workspaceName, title: row.title, age: row.age, kind: 'request' as const })),
  ];
  const shown = lines.slice(0, OVERVIEW_DECISIONS_MAX);
  return {
    heading: ['Attention', list && attentionCounts(listCounts(list))].filter(Boolean).join(' · '),
    lines: shown,
    more: lines.length > shown.length ? `and ${lines.length - shown.length} more` : null,
    empty: list !== null && lines.length === 0,
    note: readNote(list !== null, problem, 'what waits on you', 'Reading what waits on you…', formatTime),
  };
}

function askingDetail(status: MachineAgentStatus): string {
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
export function workspaceAgentCounts(ws: MachineWorkspaceNode): OverviewAgentCounts {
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
 * then each stopped workspace with tokens or time in the window, by name as the tree orders them (one
 * the agents read no longer knows is shown under its path's last segment); then "Not in a workspace"
 * when any tokens or time belong to none. Usage rows are joined to the tree's workspaces by path.
 */
export function overviewWorkspaceTable(tree: MachineTree | null, time: OverviewTimeColumn, tokens: OverviewTokensColumn): OverviewWorkspaceRow[] {
  if (tree === null) return [];
  const tokensOf = (path: string | null) => tokensFigureOf(tokens, tokens.sums?.get(path) ?? []);
  const running: OverviewWorkspaceRow[] = tree.running.map((ws) => {
    const counts = workspaceAgentCounts(ws);
    return {
      kind: 'running',
      path: ws.path,
      key: ws.key,
      name: ws.name,
      decisionsChip: ws.decisionsChip,
      respondingChip: ws.respondingChip,
      askingChip: ws.askingChip,
      counts,
      agents: agentsCellText(counts),
      tokens: tokensOf(ws.path),
      time: timeFigure(time, ws.path),
    };
  });

  // Every path with tokens or time in the window.
  const usagePaths = new Set<string | null>([...(time.minutes?.keys() ?? []), ...(tokens.sums?.keys() ?? [])]);
  const shown = new Set(tree.running.map((ws) => ws.path));
  const stopped: (OverviewWorkspaceRow & { path: string })[] = [];
  for (const path of usagePaths) {
    if (path === null || shown.has(path)) continue;
    const node = tree.stopped.workspaces.find((ws) => ws.path === path);
    stopped.push({
      kind: 'stopped',
      path,
      key: node?.key ?? null,
      name: node?.name ?? lastSegment(path),
      // Issue #2156: nothing of a stopped workspace is read, so it never carries a decisions count.
      decisionsChip: null,
      respondingChip: null,
      askingChip: null,
      counts: null,
      agents: 'stopped',
      tokens: tokensOf(path),
      time: timeFigure(time, path),
    });
  }
  stopped.sort(compareWorkspaces);

  const none: OverviewWorkspaceRow[] = usagePaths.has(null)
    ? [{ kind: 'none', path: null, key: null, name: `Not in a ${MACHINE_NOUN.one}`, decisionsChip: null, respondingChip: null, askingChip: null, counts: null, agents: '', tokens: tokensOf(null), time: timeFigure(time, null) }]
    : [];
  return [...running, ...stopped, ...none];
}

/** The usage read's line over kept figures (R10), or null. */
function keptUsageNote(usage: ReadSnapshot<MachineUsageReport>, formatTime: (epochMs: number) => string): OverviewNote | null {
  if (usage.failure?.kind === 'absent') return null;
  const problem = readProblem(usage);
  if (problem?.kind !== 'stale') return null;
  return { text: `Tokens and time as read at ${formatTime(problem.readAt)}; the latest usage read failed: ${problem.reason}`, alert: false };
}

/** "All": the sum of the rows' figures, or the rows' own placeholder. */
function totalOf(rows: OverviewWorkspaceRow[], time: OverviewTimeColumn, tokens: OverviewTokensColumn): OverviewWorkspaces['total'] {
  if (rows.length === 0) return null;
  const minutes = rows.reduce((sum, row) => sum + (time.minutes?.get(row.path) ?? 0), 0);
  return {
    tokens: tokensFigureOf(tokens, rows.flatMap((row) => tokens.sums?.get(row.path) ?? [])),
    time: time.placeholder ?? { text: formatMinutes(minutes), known: true, title: null },
  };
}

export function overviewWorkspaces(
  tree: MachineTree | null,
  problem: ReadProblem | null,
  formatTime: (epochMs: number) => string,
  usage: ReadSnapshot<MachineUsageReport>,
): OverviewWorkspaces {
  const heading = capitalized(MACHINE_NOUN.many);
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
  const tokens = overviewTokensColumn(usage, formatTime);
  const rows = overviewWorkspaceTable(tree, time, tokens);
  return {
    heading: tree === null ? heading : `${heading} · ${tree.running.length} running`,
    asking,
    rows,
    total: totalOf(rows, time, tokens),
    tokensHeading: tokens.heading,
    tokensNote: rows.length === 0 ? null : tokens.note,
    timeNote: rows.length === 0 ? null : time.note,
    noneRunning: tree !== null && tree.running.length === 0,
    note: readNote(tree !== null, problem, "the machine's agents", "Reading the machine's agents…", formatTime),
    usageNote: rows.length === 0 ? null : keptUsageNote(usage, formatTime),
  };
}

/** What the Decisions and Workspaces tabs' labels carry; null for nothing (none waiting, none asking, or not read yet). */
export interface MachineTabCounts {
  /** "3": what waits on the owner (Spec 2209), the Overview's and the list's number. */
  decisions: string | null;
  /** "1 responding", beside it (Issue #2295): the requests an architect is still answering. */
  responding: string | null;
  /** "2 asking". */
  workspaces: string | null;
}

/**
 * `waiting`: what waits on the owner across the running workspaces (0 before a read); `responding`: the
 * requests their architects are still answering.
 */
export function machineTabCounts(waiting: number, responding: number, tree: MachineTree | null): MachineTabCounts {
  const asking = (tree?.running ?? []).reduce((sum, ws) => sum + ws.asking, 0);
  return { decisions: waiting > 0 ? String(waiting) : null, responding: respondingText(responding), workspaces: askingChip(asking) };
}
