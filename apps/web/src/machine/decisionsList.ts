/**
 * Spec 2045 (R2): the Decisions tab's one list of every open decision on this Tower, from the decisions
 * read (`MachineDecisionsReport`). Pure: no React, no DOM.
 *
 * - **Membership.** The unruled items (nothing yet under `**Your word:**`) under `## Open` in each
 *   running workspace's Decisions file, as the Decisions tab's parser gives them. An item with a
 *   problem of its own is listed like any other; its card shows the problem.
 * - **Identity.** A workspace and an item id together: `main-14` repeats across workspaces. A
 *   repeated id inside one file (the parser's `duplicate-id`) is counted, as the tab's cards are.
 * - **Order** (Spec 2209, D5): by kind, in the groups' order (operational, tasks, decisions,
 *   information, then a kind the page does not know), the workspace tab's own `groupByKind`. Within
 *   a group, oldest stamp instant first; items with no instant after all dated ones. Ties, and the
 *   undated, by workspace name, then by place in the file, last first (the file is written newest
 *   first, so its last item is its oldest).
 * - **Notes.** A file that cannot be read gives one note with its reason, and no items. A
 *   file-level problem gives one note naming it (worded at render by the tab's own text), beside
 *   whatever items the parser still gives; it carries the ids of the items the file holds outside
 *   `## Open` (Issue #2437), which the list does not show. A workspace with no file gives nothing.
 * - **Requests** (Spec 2269): each workspace's open requests to its `main`, in a list of their own
 *   beside the items, oldest first. They need no Decisions file, so a workspace with none, or with one
 *   that cannot be read, lists its requests too. One counts as waiting on the owner while its last word
 *   is the architect's, or the architect never got it; one the architect is still answering is listed,
 *   and counted apart as responding (Issue #2295), never as waiting.
 * - **Tracked requests** (Spec 2299): those the owner set aside, in a list of their own and not among
 *   `requests`, in the same order. They count nowhere and open no row of their own accord.
 * - **On ice** (Spec 2496): the items the owner put on ice, in a list of their own (`iced`) and not among
 *   `rows`, oldest first as the rows are but not by kind. They count nowhere; the menu narrows them.
 * - **Stuck terminals** (Spec 2294): each workspace's, with a Decisions file or without, and the Machine
 *   Manager's, which belongs to no workspace. Oldest first, in a list of their own, counted apart too.
 */

import type {
  DecisionItem,
  DecisionFollowup,
  DecisionKind,
  DecisionQaEntry,
  DecisionRequest,
  DecisionRequests,
  DecisionsDocument,
  DecisionsFileProblem,
  MachineDecisionsReport,
  MachineDecisionsWorkspace,
  MachineStatus,
  StuckTerminal,
} from '@cluesmith/codev-types';
import { formatAgeWords } from '@cluesmith/codev-sdk/builder-helpers';
import {
  architectOfDecisionId,
  decisionKindOf,
  decisionKindRecommends,
  groupDecisionsByKind,
  isDecisionOnIce,
  isDecisionWaiting,
  isPendingQuestion,
  isResponding,
  requestTitle,
  respondingLabel,
  waitsOnOwner,
} from '@cluesmith/codev-workspace-views';
import type { AttentionCounts, DecisionKindGroup, DocumentGone } from '@cluesmith/codev-workspace-views';
import { compareText, compareWorkspaces } from './machineOrder.js';

export interface MachineDecisionRow {
  /** Unique in the list, stable across reads: the workspace, the id, and its count in the file. */
  key: string;
  workspacePath: string;
  workspaceName: string;
  item: DecisionItem;
  /** Its place in its file's `## Open` section, from 0. */
  position: number;
  /** Its stamp's instant (epoch ms); null when it has none the parser could convert. */
  instant: number | null;
  /** "main recommends approve"; null when the item has no recommended option or no architect prefix. */
  recommendation: string | null;
  /** Its age in words ("12 min"); null with no instant. */
  age: string | null;
  /** Spec 2209: where its questions stand ("asked, waiting for web"); null when none was asked. */
  asked: string | null;
  /** Issue #2268: the number of the question `asked` names when it is with its architect: the row shows it pending. */
  pending: number | null;
  /** Spec 2209: its kind, `unknown` for one the page does not know: the group it is listed in. */
  kind: DecisionKind | 'unknown';
}

/** Spec 2269: one of a workspace's requests to its `main`, as the list's Requests group shows it, or (Spec 2299) its Tracking group. */
export interface MachineRequestRow {
  /** Unique in the list, stable across reads: the workspace and the request's id. */
  key: string;
  workspacePath: string;
  workspaceName: string;
  request: DecisionRequest;
  /** The first line of the owner's first words. */
  title: string;
  /** Whose turn it is, from Tower's own rule; `owner` counts as waiting on the owner. */
  waitingOn: DecisionRequest['waitingOn'];
  /** Where it stands: "main is responding", "not yet with main", "main did not get it", or "answered". */
  state: string;
  /** Issue #2268: the number of its latest question while that is with the architect: the row shows it pending. */
  pending: number | null;
  /** When the owner first wrote it (epoch ms); null from a Tower that records no instant. */
  instant: number | null;
  /** Its age in words ("12 min"); null with no instant. */
  age: string | null;
}

/** In the existing Tracking list, never in the request/count buckets. */
export interface MachineFollowupRow {
  key: string;
  workspacePath: string;
  workspaceName: string;
  title: string;
  followup: DecisionFollowup;
}

/** Spec 2294: one stuck terminal of the machine, as the list's Stuck group shows it. */
export interface MachineStuckRow {
  /** Unique in the list, stable across reads: the workspace and the terminal's id. */
  key: string;
  /** Null for the Machine Manager's, which belongs to no workspace. */
  workspacePath: string | null;
  workspaceName: string | null;
  terminal: StuckTerminal;
  /** "alpha › main"; "Machine Manager". */
  name: string;
  /** How long it has been stuck, in words ("12 min"). */
  age: string | null;
  /**
   * Issue #2403: its workspace's Tower takes its terminal's socket through Codev Cloud's tunnel without
   * the key in the browser (`terminalOverTunnel`). False for the Machine Manager's and from an older Tower.
   */
  terminalOverTunnel: boolean;
}

export type MachineDecisionsNote =
  | { key: string; kind: 'file-problem'; workspacePath: string; workspaceName: string; problem: DecisionsFileProblem; outsideOpen: string[] }
  | { key: string; kind: 'unreadable'; workspacePath: string; workspaceName: string; reason: string };

export interface MachineDecisionsList {
  /** Every item waiting on the owner, in the list's order: `groups`' rows, one group after another. */
  rows: MachineDecisionRow[];
  /** The rows by kind (Spec 2209), in the groups' order; an empty group is left out. */
  groups: DecisionKindGroup<MachineDecisionRow>[];
  /** One muted line each, by workspace name. */
  notes: MachineDecisionsNote[];
  /** Spec 2269: every running workspace's open requests, oldest first, waiting on the owner or not. */
  requests: MachineRequestRow[];
  /** Spec 2299: every running workspace's tracked requests, oldest first. */
  tracked: MachineRequestRow[];
  /** Spec 2496: every running workspace's items on ice, in the rows' order but not by kind. Counted nowhere. */
  iced: MachineDecisionRow[];
  followups: MachineFollowupRow[];
  /** Spec 2294: every running workspace's stuck terminals and the Machine Manager's, oldest first. */
  stuck: MachineStuckRow[];
}

/** Spec 2269: how many of the list's requests wait on the owner. */
export function waitingRequestCount(list: Pick<MachineDecisionsList, 'requests'>): number {
  return list.requests.filter((row) => waitsOnOwner(row)).length;
}

/** Issue #2295: how many of the list's requests an architect is still answering: none of them waits on the owner. */
export function respondingRequestCount(list: Pick<MachineDecisionsList, 'requests'>): number {
  return list.requests.filter((row) => isResponding(row)).length;
}

/** Spec 2269: everything in the list waiting on the owner: its items, and its requests whose last word is the architect's. */
export function decisionsWaiting(list: Pick<MachineDecisionsList, 'rows' | 'requests'>): number {
  return list.rows.length + waitingRequestCount(list);
}

/** Issue #2295: what the list counts, for the words its headings say it in (`attentionCounts`). */
export function listCounts(list: Pick<MachineDecisionsList, 'rows' | 'requests' | 'stuck'>): AttentionCounts {
  return { waiting: decisionsWaiting(list), stuck: list.stuck.length, responding: respondingRequestCount(list) };
}

/** "alpha › main-14": a row's workspace and item id, as the list and the Overview name it. */
export function decisionRef(row: Pick<MachineDecisionRow, 'workspaceName' | 'item'>): string {
  return `${row.workspaceName} › ${row.item.id || '(no id)'}`;
}

/** The architect an item id names: `<architect>-<n>`; null for an id that does not follow it. */
export const architectOfItemId: (id: string) => string | null = architectOfDecisionId;

/**
 * "main recommends approve": the parser's recommended option, credited to the architect the id's prefix
 * names. None where the card shows no "Recommended" (Spec 2209): on a task or information, whose words
 * are not a choice, and on a kind the page does not know, which takes no word.
 */
export function decisionRecommendation(item: Pick<DecisionItem, 'id' | 'options' | 'kind'>): string | null {
  if (!decisionKindRecommends(decisionKindOf(item))) return null;
  const architect = architectOfItemId(item.id);
  const recommended = item.options.find((option) => option.recommended);
  if (architect === null || recommended === undefined) return null;
  return `${architect} recommends ${recommended.word}`;
}

/**
 * Spec 2209: where an item's questions stand, for a row that does not show them: the latest one still
 * unanswered, else "answered"; null when none was asked.
 */
export function decisionAsked(item: Pick<DecisionItem, 'qa'>): string | null {
  if (!item.qa.some((entry) => entry.kind === 'asked')) return null;
  const waiting = latestWaiting(item);
  if (waiting === undefined) return 'answered';
  // A question the hub pasted into the file names nobody.
  const to = waiting.to ?? 'an answer';
  return waiting.delivery === 'dismissed' ? `asked, ${to} did not get it` : `asked, waiting for ${to}`;
}

/** The latest question on an item still waiting for its answer, the one {@link decisionAsked} names. */
function latestWaiting(item: Pick<DecisionItem, 'qa'>): Extract<DecisionQaEntry, { kind: 'asked' }> | undefined {
  return item.qa.filter((entry): entry is Extract<DecisionQaEntry, { kind: 'asked' }> => entry.kind === 'asked' && !entry.answered).at(-1);
}

/**
 * Issue #2268: the number of the question {@link decisionAsked} names, when it is with its architect
 * waiting for the answer, so the row shows the word and dots the card does; null otherwise.
 */
export function decisionPending(item: Pick<DecisionItem, 'qa'>): number | null {
  const waiting = latestWaiting(item);
  return waiting !== undefined && isPendingQuestion(waiting) ? waiting.number : null;
}

/**
 * Whether an item is open, waiting on the owner: nothing written yet under its `**Your word:**` line,
 * whatever its kind, and (Spec 2496) not on ice. The workspace tab's own test (Spec 2209: one count everywhere).
 */
export const isUnruled: (item: Pick<DecisionItem, 'currentRuling' | 'onIce'>) => boolean = isDecisionWaiting;

function stampInstant(item: DecisionItem): number | null {
  const iso = item.stamp?.instant ?? null;
  if (iso === null) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
}

function compareRows(a: MachineDecisionRow, b: MachineDecisionRow): number {
  if (a.instant !== null && b.instant !== null && a.instant !== b.instant) return a.instant - b.instant;
  if ((a.instant === null) !== (b.instant === null)) return a.instant === null ? 1 : -1;
  return compareText(a.workspaceName, b.workspaceName)
    || compareText(a.workspacePath, b.workspacePath)
    || b.position - a.position;
}

/** A workspace's rows: its items waiting on the owner (`open`), or (Spec 2496) those on ice (`iced`). */
function workspaceRows(ws: MachineDecisionsWorkspace, now: number, which: 'open' | 'iced' = 'open'): MachineDecisionRow[] {
  if (ws.open === null) return [];
  const seen = new Map<string, number>();
  const rows: MachineDecisionRow[] = [];
  ws.open.items.forEach((item, position) => {
    const n = seen.get(item.id) ?? 0;
    seen.set(item.id, n + 1);
    if (!(which === 'open' ? isUnruled(item) : isDecisionOnIce(item))) return;
    const instant = stampInstant(item);
    rows.push({
      key: `decision:${JSON.stringify([ws.path, item.id, n])}`,
      workspacePath: ws.path,
      workspaceName: ws.name,
      item,
      position,
      instant,
      recommendation: decisionRecommendation(item),
      age: instant === null ? null : formatAgeWords(new Date(instant).toISOString(), now),
      asked: decisionAsked(item),
      pending: decisionPending(item),
      kind: decisionKindOf(item),
    });
  });
  return rows;
}

/**
 * Spec 2269: where a request stands, whoever's turn it is: answered once its latest
 * question has an answer; otherwise who is responding to it (Issue #2295: never that it waits), or
 * that its message has not reached them, and its number while it is with them, for the pending word.
 */
export function requestState(request: Pick<DecisionRequest, 'qa'>): { state: string; pending: number | null } {
  const latest = request.qa.filter((entry): entry is Extract<DecisionQaEntry, { kind: 'asked' }> => entry.kind === 'asked').at(-1);
  if (latest === undefined || latest.answered) return { state: 'answered', pending: null };
  const to = latest.to ?? 'main';
  if (latest.delivery === 'dismissed') return { state: `${to} did not get it`, pending: null };
  if (latest.delivery === 'held') return { state: `not yet with ${to}`, pending: null };
  return { state: respondingLabel(to), pending: isPendingQuestion(latest) ? latest.number : null };
}

function requestInstant(request: DecisionRequest): number | null {
  const iso = request.qa.find((entry) => entry.kind === 'asked')?.instant;
  if (iso === undefined) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
}

/** A request's row in one of the two lists (Spec 2299). The keys differ, so a request that moves between them is another row. */
export function requestRowKey(which: 'open' | 'tracked', workspacePath: string, requestId: string): string {
  return `${which === 'open' ? 'request' : 'tracked'}:${JSON.stringify([workspacePath, requestId])}`;
}

/** One of a workspace's lists of requests, each with its place in it (Tower's order, oldest first), for ties. */
function workspaceRequests(ws: MachineDecisionsWorkspace, which: 'open' | 'tracked', now: number): Array<MachineRequestRow & { position: number }> {
  return (ws.requests?.[which] ?? []).map((request, position) => {
    const instant = requestInstant(request);
    return {
      key: requestRowKey(which, ws.path, request.id),
      workspacePath: ws.path,
      workspaceName: ws.name,
      request,
      title: requestTitle(request),
      waitingOn: request.waitingOn,
      ...requestState(request),
      instant,
      age: instant === null ? null : formatAgeWords(new Date(instant).toISOString(), now),
      position,
    };
  });
}

function compareRequests(a: MachineRequestRow & { position: number }, b: MachineRequestRow & { position: number }): number {
  if (a.instant !== null && b.instant !== null && a.instant !== b.instant) return a.instant - b.instant;
  if ((a.instant === null) !== (b.instant === null)) return a.instant === null ? 1 : -1;
  return compareText(a.workspaceName, b.workspaceName)
    || compareText(a.workspacePath, b.workspacePath)
    || a.position - b.position;
}

function stuckRow(terminal: StuckTerminal, ws: Pick<MachineDecisionsWorkspace, 'path' | 'name' | 'terminalOverTunnel'> | null, now: number): MachineStuckRow {
  return {
    key: `stuck:${JSON.stringify([ws?.path ?? null, terminal.id])}`,
    workspacePath: ws?.path ?? null,
    workspaceName: ws?.name ?? null,
    terminal,
    name: ws === null ? 'Machine Manager' : `${ws.name} › ${terminal.agent}`,
    age: formatAgeWords(terminal.since, now),
    terminalOverTunnel: ws?.terminalOverTunnel === true,
  };
}

/** Spec 2294: the Stuck group's order, oldest first. Issue #2401: a session open under its card keeps its place by it. */
export function compareStuckRows(a: Pick<MachineStuckRow, 'terminal' | 'name' | 'key'>, b: Pick<MachineStuckRow, 'terminal' | 'name' | 'key'>): number {
  return Date.parse(a.terminal.since) - Date.parse(b.terminal.since) || compareText(a.name, b.name) || compareText(a.key, b.key);
}

/**
 * Issue #2401: `rows`, in the Stuck group's order, with `kept` in its place among them, in place of any row
 * of its key: an open session's row stays where it was when opened, whatever the list says of it now.
 */
export function withStuckRow(rows: readonly MachineStuckRow[], kept: MachineStuckRow): MachineStuckRow[] {
  const others = rows.filter((row) => row.key !== kept.key);
  const at = others.findIndex((row) => compareStuckRows(kept, row) < 0);
  return at === -1 ? [...others, kept] : [...others.slice(0, at), kept, ...others.slice(at)];
}

/** Spec 2294: the report's stuck terminals, oldest first; none from a Tower that sends none. */
function stuckRows(report: MachineDecisionsReport, now: number): MachineStuckRow[] {
  return [
    ...(report.machineManagerStuck ? [stuckRow(report.machineManagerStuck, null, now)] : []),
    ...report.workspaces.flatMap((ws) => (ws.stuck ?? []).map((terminal) => stuckRow(terminal, ws, now))),
  ].sort(compareStuckRows);
}

function workspaceNotes(ws: MachineDecisionsWorkspace): MachineDecisionsNote[] {
  const base = { workspacePath: ws.path, workspaceName: ws.name };
  if (ws.reason !== null) {
    return [{ key: `unreadable:${JSON.stringify([ws.path])}`, kind: 'unreadable', ...base, reason: ws.reason }];
  }
  return (ws.open?.problems ?? []).map((problem) => ({
    key: `problem:${JSON.stringify([ws.path, problem])}`,
    kind: 'file-problem' as const,
    ...base,
    problem,
    outsideOpen: ws.open?.outsideOpen ?? [],
  }));
}

export function buildDecisionsList(report: MachineDecisionsReport, now: number): MachineDecisionsList {
  const byName = [...report.workspaces].sort(compareWorkspaces);
  const groups = groupDecisionsByKind(byName.flatMap((ws) => workspaceRows(ws, now)).sort(compareRows), (row) => row.item);
  const requestRows = (which: 'open' | 'tracked'): MachineRequestRow[] =>
    byName.flatMap((ws) => workspaceRequests(ws, which, now)).sort(compareRequests).map(({ position: _position, ...row }) => row);
  return {
    rows: groups.flatMap((group) => group.items),
    groups,
    notes: byName.flatMap(workspaceNotes),
    requests: requestRows('open'),
    tracked: requestRows('tracked'),
    iced: byName.flatMap((ws) => workspaceRows(ws, now, 'iced')).sort(compareRows),
    followups: byName.flatMap((ws) => (ws.followups ?? []).map((followup) => ({
      key: `followup:${JSON.stringify([ws.path, followup.id])}`, workspacePath: ws.path, workspaceName: ws.name,
      title: followup.title, followup,
    }))).sort((a, b) => compareText(a.followup.openedAt, b.followup.openedAt)),
    stuck: stuckRows(report, now),
  };
}

/**
 * One workspace in the list's menu (Spec 2209): its name, how many of its items and requests wait on
 * the owner, how many of its terminals are stuck (Spec 2294), and how many of its requests are being
 * answered (Issue #2295).
 */
export interface DecisionsMenuWorkspace {
  path: string;
  name: string;
  waiting: number;
  stuck: number;
  responding: number;
}

/**
 * The workspaces the list's menu offers, by name: those with something listed, an item or a request
 * (Spec 2269), a tracked one included (Spec 2299), an item on ice (Spec 2496), or a stuck terminal (Spec 2294), each counting what of
 * it waits on the owner, is stuck and is being answered; a tracked request or an item on ice is none of these. Empty when
 * fewer than two have, since a menu of one would hide nothing. The Machine Manager belongs to no
 * workspace, so its stuck terminal is in none.
 */
export function decisionsMenu(list: Pick<MachineDecisionsList, 'rows' | 'requests' | 'tracked' | 'iced' | 'followups' | 'stuck'>): DecisionsMenuWorkspace[] {
  const byPath = new Map<string, DecisionsMenuWorkspace>();
  const add = (row: { workspacePath: string; workspaceName: string }, counted: 'waiting' | 'stuck' | 'responding' | null) => {
    const entry = byPath.get(row.workspacePath) ?? { path: row.workspacePath, name: row.workspaceName, waiting: 0, stuck: 0, responding: 0 };
    if (counted !== null) entry[counted] += 1;
    byPath.set(row.workspacePath, entry);
  };
  for (const row of list.rows) add(row, 'waiting');
  for (const row of list.requests) add(row, waitsOnOwner(row) ? 'waiting' : 'responding');
  for (const row of list.tracked) add(row, null);
  for (const row of list.iced) add(row, null);
  for (const row of list.followups) add(row, null);
  for (const row of list.stuck) {
    if (row.workspacePath !== null && row.workspaceName !== null) add({ workspacePath: row.workspacePath, workspaceName: row.workspaceName }, 'stuck');
  }
  if (byPath.size < 2) return [];
  return [...byPath.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.path, b.path));
}

/**
 * The list as the menu narrows it: the chosen workspace's rows and requests, tracked ones too, and its
 * stuck terminals alone, each group with what is left in it, an emptied group left out. `null` chooses
 * every workspace, and alone shows the Machine Manager's stuck terminal. The notes are not narrowed: each
 * says a file could not be read, which a menu must not hide.
 */
export function narrowDecisionsList(list: MachineDecisionsList, workspacePath: string | null): MachineDecisionsList {
  if (workspacePath === null) return list;
  const groups = list.groups
    .map((group) => ({ ...group, items: group.items.filter((row) => row.workspacePath === workspacePath) }))
    .filter((group) => group.items.length > 0);
  return {
    rows: groups.flatMap((group) => group.items),
    groups,
    notes: list.notes,
    requests: list.requests.filter((row) => row.workspacePath === workspacePath),
    tracked: list.tracked.filter((row) => row.workspacePath === workspacePath),
    iced: list.iced.filter((row) => row.workspacePath === workspacePath),
    followups: list.followups.filter((row) => row.workspacePath === workspacePath),
    stuck: list.stuck.filter((row) => row.workspacePath === workspacePath),
  };
}

/**
 * The rows open when the list is first shown: the only one, item or request (Spec 2269), when the list
 * holds one; else none.
 */
export function initialDecisionExpansion(list: Pick<MachineDecisionsList, 'rows' | 'requests'>): Set<string> {
  const all = [...list.requests, ...list.rows];
  return all.length === 1 ? new Set([all[0].key]) : new Set();
}

/**
 * Each running workspace's open decisions, for the tree's chips. One the decisions read answered for
 * counts its unruled items there, and its requests waiting on the owner (Spec 2269), as the list does;
 * before the first decisions read, it counts what `/api/machine` reported for it (R12), which Tower
 * takes from the same parse cache and the same records: its open decisions, or, where there is no count
 * of those (no file, or one that cannot be read), its requests waiting on the owner (Issue #2295), which
 * is what the decisions read counts for it too, so a count holds when the page changes read. A
 * workspace with no count in either has none, and a stopped one never has one: neither read reads it
 * (Issue #2156).
 */
export function openDecisionCounts(decisions: MachineDecisionsReport | null, machine: MachineStatus | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ws of machine?.workspaces ?? []) {
    const waiting = ws.openDecisions ?? ws.openRequests?.waiting;
    if (waiting !== undefined) counts.set(ws.path, waiting);
  }
  for (const ws of decisions?.workspaces ?? []) {
    const items = ws.open === null ? 0 : ws.open.items.filter(isUnruled).length;
    counts.set(ws.path, items + (ws.requests?.open.filter(waitsOnOwner).length ?? 0));
  }
  return counts;
}

/**
 * Issue #2295: each running workspace's requests an architect is still answering, for the tree's chips,
 * from the same two reads in the same order as {@link openDecisionCounts}. None from a Tower that sends none.
 */
export function respondingCounts(decisions: MachineDecisionsReport | null, machine: MachineStatus | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ws of machine?.workspaces ?? []) {
    if (ws.openRequests) counts.set(ws.path, ws.openRequests.responding);
  }
  for (const ws of decisions?.workspaces ?? []) counts.set(ws.path, ws.requests?.open.filter(isResponding).length ?? 0);
  return counts;
}

/** Whether two `openDecisionCounts` or `respondingCounts` results hold the same counts. */
export function sameDecisionCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, count] of a) {
    if (b.get(path) !== count) return false;
  }
  return true;
}

/**
 * What a workspace's draft store (`useRulingState`) is reconciled against: its whole `## Open`
 * section, ruled items included, so a draft whose item was ruled elsewhere is held and worded as
 * the tab words it. `ws` is the workspace's entry in the latest read, or null when the read no
 * longer lists it (it stopped): its items left the list, so its drafts are held (R3), as they are
 * when the read found no file. An unreadable file is neither, so its drafts wait for the next good
 * read. Spec 2269: and its requests, open and tracked, read apart from the file, which a reply is reconciled
 * against; null from a Tower that sends none, which keeps every reply.
 */
export function rulingInputs(ws: MachineDecisionsWorkspace | null): {
  doc: Pick<DecisionsDocument, 'items'> | null;
  gone: DocumentGone | null;
  requests: DecisionRequests | null;
} {
  if (ws === null) return { doc: null, gone: 'workspace-stopped', requests: null };
  const requests = ws.requests === undefined ? null
    : ws.followups === undefined ? ws.requests : { ...ws.requests, followups: ws.followups };
  return { doc: ws.open, gone: ws.hasFile === false ? 'file-missing' : null, requests };
}

/** Spec 2269: a running workspace the request form can send to, its `main` being registered. */
export interface RequestTarget {
  path: string;
  name: string;
}

/**
 * Spec 2269: the request form's workspace choices, by name: the running workspaces whose `main` is
 * registered, and no others. Null when the read carries no requests at all (a Tower older than
 * requests): the page then shows no form. A read with no running workspace cannot tell the two
 * apart; it gives an empty list, whose one line ("No running workspace has a main architect.") is
 * true of either Tower.
 */
export function requestTargets(report: MachineDecisionsReport): RequestTarget[] | null {
  if (report.workspaces.length > 0 && report.workspaces.every((ws) => ws.requests === undefined)) return null;
  return report.workspaces
    .filter((ws) => ws.requests?.to === 'main')
    .sort(compareWorkspaces)
    .map((ws) => ({ path: ws.path, name: ws.name }));
}
