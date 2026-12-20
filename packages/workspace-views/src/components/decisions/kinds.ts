import type { DecisionItem, DecisionKind, DecisionsDocument } from '@cluesmith/codev-types';
import { isResponding, waitsOnOwner } from './requests.js';

/**
 * Spec 2209: what each kind of item is called, and the label over the owner's word. Kept here, not
 * imported from Tower: an item from a Tower with a kind this page does not know reads as unknown.
 */
const KINDS: Record<DecisionKind, { name: string; wordLabel: string; recommends: boolean }> = {
  decision: { name: 'Decision', wordLabel: 'Your word', recommends: true },
  task: { name: 'Task', wordLabel: 'When it is done', recommends: false },
  information: { name: 'Information', wordLabel: 'When you have read it', recommends: false },
  operational: { name: 'Operational', wordLabel: 'Your word', recommends: true },
};

/** An item's kind: `decision` for an item from a Tower that gives none, `unknown` for one this page does not know. */
export function kindOf(item: Pick<DecisionItem, 'kind'>): DecisionKind | 'unknown' {
  const kind = item.kind ?? 'decision';
  return Object.hasOwn(KINDS, kind) ? kind : 'unknown';
}

/** The kind in words: "Task"; "Unknown kind". */
export function kindName(kind: DecisionKind | 'unknown'): string {
  return kind === 'unknown' ? 'Unknown kind' : KINDS[kind].name;
}

/** The label over an item's word: "When it is done" on a task. */
export function wordLabel(kind: DecisionKind | 'unknown'): string {
  return kind === 'unknown' ? 'Your word' : KINDS[kind].wordLabel;
}

/** Whether an item's first option reads as recommended: not on a task or information, whose words are not a choice. */
export function recommends(kind: DecisionKind | 'unknown'): boolean {
  return kind !== 'unknown' && KINDS[kind].recommends;
}

/** The four, as the card names them when an item's kind is none of them. */
export const KNOWN_KINDS = 'decision, task, information or operational';

/**
 * Spec 2209 (D5): the groups items fall into, in the order they are shown: what is wrong with the
 * running system first, then what only the owner can do, then choices, then what is only to be
 * read. An item of a kind the page does not know comes last, in a group of its own.
 */
const GROUPS: readonly { kind: DecisionKind | 'unknown'; heading: string }[] = [
  { kind: 'operational', heading: 'Operational' },
  { kind: 'task', heading: 'Tasks' },
  { kind: 'decision', heading: 'Decisions' },
  { kind: 'information', heading: 'Information' },
  { kind: 'unknown', heading: 'Unknown kind' },
];

export interface KindGroup<T> {
  kind: DecisionKind | 'unknown';
  /** "Tasks". */
  heading: string;
  /** Its items, in the order given. */
  items: T[];
}

/**
 * `items` in their groups, in the groups' order, each keeping the order it was given in. An empty
 * group is left out.
 */
export function groupByKind<T>(items: readonly T[], itemOf: (entry: T) => Pick<DecisionItem, 'kind'>): KindGroup<T>[] {
  return GROUPS
    .map(({ kind, heading }) => ({ kind, heading, items: items.filter((entry) => kindOf(itemOf(entry)) === kind) }))
    .filter((group) => group.items.length > 0);
}

/** Spec 2496: whether the owner has put an item on ice. Absent (an older Tower) reads as not. */
export function isOnIce(item: Pick<DecisionItem, 'onIce'>): boolean {
  return item.onIce !== undefined && item.onIce !== null;
}

/**
 * Whether an item waits on the owner: nothing written yet under its word line, whatever its kind (Spec 2209:
 * the one count), and (Spec 2496) not on ice. For counts and grouping only: a card on ice can still be asked
 * about and answered, and tests `currentRuling` itself.
 */
export function isWaiting(item: Pick<DecisionItem, 'currentRuling' | 'onIce'>): boolean {
  return item.currentRuling === '' && !isOnIce(item);
}

/**
 * Spec 2269: everything in a document that waits on the owner: its items with nothing written under
 * their word line, and its open requests whose last word is the architect's.
 */
export function waitingCount(doc: Pick<DecisionsDocument, 'items' | 'requests'>): number {
  return doc.items.filter(isWaiting).length + (doc.requests?.open.filter(waitsOnOwner).length ?? 0);
}

/** Issue #2295: a document's open requests an architect is still answering, which {@link waitingCount} never counts. */
export function respondingCount(doc: Pick<DecisionsDocument, 'requests'>): number {
  return doc.requests?.open.filter(isResponding).length ?? 0;
}
