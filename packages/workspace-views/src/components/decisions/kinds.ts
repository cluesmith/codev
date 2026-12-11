import type { DecisionItem, DecisionKind } from '@cluesmith/codev-types';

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
