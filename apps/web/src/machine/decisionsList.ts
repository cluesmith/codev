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
 *   whatever items the parser still gives. A workspace with no file gives nothing.
 */

import type {
  DecisionItem,
  DecisionKind,
  DecisionQaEntry,
  DecisionsDocument,
  DecisionsFileProblem,
  MachineDecisionsReport,
  MachineDecisionsWorkspace,
  MachineStatus,
} from '@cluesmith/codev-types';
import { formatAgeWords } from '@cluesmith/codev-sdk/builder-helpers';
import { architectOfDecisionId, decisionKindOf, decisionKindRecommends, groupDecisionsByKind, isDecisionWaiting, isPendingQuestion } from '@cluesmith/codev-workspace-views';
import type { DecisionKindGroup, DocumentGone } from '@cluesmith/codev-workspace-views';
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

export type MachineDecisionsNote =
  | { key: string; kind: 'file-problem'; workspacePath: string; workspaceName: string; problem: DecisionsFileProblem }
  | { key: string; kind: 'unreadable'; workspacePath: string; workspaceName: string; reason: string };

export interface MachineDecisionsList {
  /** Every item waiting on the owner, in the list's order: `groups`' rows, one group after another. */
  rows: MachineDecisionRow[];
  /** The rows by kind (Spec 2209), in the groups' order; an empty group is left out. */
  groups: DecisionKindGroup<MachineDecisionRow>[];
  /** One muted line each, by workspace name. */
  notes: MachineDecisionsNote[];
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
 * whatever its kind. The workspace tab's own test (Spec 2209: one count everywhere).
 */
export const isUnruled: (item: Pick<DecisionItem, 'currentRuling'>) => boolean = isDecisionWaiting;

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

function workspaceRows(ws: MachineDecisionsWorkspace, now: number): MachineDecisionRow[] {
  if (ws.open === null) return [];
  const seen = new Map<string, number>();
  const rows: MachineDecisionRow[] = [];
  ws.open.items.forEach((item, position) => {
    const n = seen.get(item.id) ?? 0;
    seen.set(item.id, n + 1);
    if (!isUnruled(item)) return;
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
  }));
}

export function buildDecisionsList(report: MachineDecisionsReport, now: number): MachineDecisionsList {
  const byName = [...report.workspaces].sort(compareWorkspaces);
  const groups = groupDecisionsByKind(byName.flatMap((ws) => workspaceRows(ws, now)).sort(compareRows), (row) => row.item);
  return {
    rows: groups.flatMap((group) => group.items),
    groups,
    notes: byName.flatMap(workspaceNotes),
  };
}

/** One workspace in the list's menu (Spec 2209): its name, and how many of its items wait. */
export interface DecisionsMenuWorkspace {
  path: string;
  name: string;
  waiting: number;
}

/**
 * The workspaces the list's menu offers, by name: those with something waiting. Empty when fewer
 * than two have, since a menu of one would hide nothing.
 */
export function decisionsMenu(list: Pick<MachineDecisionsList, 'rows'>): DecisionsMenuWorkspace[] {
  const byPath = new Map<string, DecisionsMenuWorkspace>();
  for (const row of list.rows) {
    const entry = byPath.get(row.workspacePath);
    if (entry) entry.waiting += 1;
    else byPath.set(row.workspacePath, { path: row.workspacePath, name: row.workspaceName, waiting: 1 });
  }
  if (byPath.size < 2) return [];
  return [...byPath.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.path, b.path));
}

/**
 * The list as the menu narrows it: the chosen workspace's rows alone, each group with what is left
 * in it, an emptied group left out. `null` chooses every workspace. The notes are not narrowed: each
 * says a file could not be read, which a menu must not hide.
 */
export function narrowDecisionsList(list: MachineDecisionsList, workspacePath: string | null): MachineDecisionsList {
  if (workspacePath === null) return list;
  const groups = list.groups
    .map((group) => ({ ...group, items: group.items.filter((row) => row.workspacePath === workspacePath) }))
    .filter((group) => group.items.length > 0);
  return { rows: groups.flatMap((group) => group.items), groups, notes: list.notes };
}

/** The rows open when the list is first shown: the first row when it is the only one, else none. */
export function initialDecisionExpansion(list: MachineDecisionsList): Set<string> {
  return list.rows.length === 1 ? new Set([list.rows[0].key]) : new Set();
}

/**
 * Each running workspace's open decisions, for the tree's chips. One the decisions read answered for
 * counts its unruled items there, as the list does; before the first decisions read, it counts what
 * `/api/machine` reported for it (R12), which Tower takes from the same parse cache. A workspace with
 * no count in either has none, and a stopped one never has one: neither read reads it (Issue #2156).
 */
export function openDecisionCounts(decisions: MachineDecisionsReport | null, machine: MachineStatus | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ws of machine?.workspaces ?? []) {
    if (ws.openDecisions !== null) counts.set(ws.path, ws.openDecisions);
  }
  for (const ws of decisions?.workspaces ?? []) {
    counts.set(ws.path, ws.open === null ? 0 : ws.open.items.filter(isUnruled).length);
  }
  return counts;
}

/** Whether two `openDecisionCounts` results hold the same counts. */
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
 * read.
 */
export function rulingInputs(ws: MachineDecisionsWorkspace | null): { doc: Pick<DecisionsDocument, 'items'> | null; gone: DocumentGone | null } {
  if (ws === null) return { doc: null, gone: 'workspace-stopped' };
  return { doc: ws.open, gone: ws.hasFile === false ? 'file-missing' : null };
}
