/**
 * Issue #2431: what a list says and where its focus goes once a ruling is done. Pure, so the shared
 * Decisions view and the Tower page's Machine list, whose order and count span workspaces, say and do
 * the same.
 */

/** What went: `Sent “wait”.`, or for the owner's words alone (Issue #2439: the owner's own answer) `Sent your own answer.` */
function sentSentence(sent: { word?: string }): string {
  return sent.word === undefined ? 'Sent your own answer.' : `Sent “${sent.word}”.`;
}

/** What still waits on the owner, the list's own count after the ruling. */
function waitingSentence(waiting: number): string {
  if (waiting <= 0) return 'Nothing else waits on you.';
  return waiting === 1 ? '1 waits on you.' : `${waiting} wait on you.`;
}

/**
 * The one line a list says for the rulings done in one go: what went, for each in the order given,
 * then what still waits, once. `Sent “wait”. 2 wait on you.`
 */
export function doneLine(sent: readonly { word?: string }[], waiting: number): string {
  return [...sent.map(sentSentence), waitingSentence(waiting)].join(' ');
}

/**
 * The card that takes the focus after `doneKey`'s ruling: in `before`, the list's order from before
 * the ruling, the first key after `doneKey` that still takes a word, else the nearest before it that
 * does; null when none does, or `doneKey` was not in the list.
 */
export function nextFocusKey(before: readonly string[], doneKey: string, takesWord: (key: string) => boolean): string | null {
  const at = before.indexOf(doneKey);
  if (at < 0) return null;
  for (let i = at + 1; i < before.length; i++) {
    if (before[i] !== doneKey && takesWord(before[i]!)) return before[i]!;
  }
  for (let i = at - 1; i >= 0; i--) {
    if (before[i] !== doneKey && takesWord(before[i]!)) return before[i]!;
  }
  return null;
}

/**
 * Whether the focus may be moved for a ruling done on `card`: it is in that card, or nowhere: the
 * page's body (where it falls when the element holding it leaves), or `list` itself, the list's own
 * element, which a press on no control in it focuses. Anywhere else the owner has gone on to
 * something, and the focus stays.
 */
export function focusIsFree(card: Element | null, list: Element | null = null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || (list !== null && active === list) || (card !== null && card.contains(active));
}
