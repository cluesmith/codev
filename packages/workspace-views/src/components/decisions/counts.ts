/**
 * Issue #2295: what the Attention surfaces count, in the order they say it. Each count is said only
 * while it is not zero. One place for the words, so every heading says them alike; a further count is
 * one more word here, and its number from each caller.
 */
const COUNT_WORDS = ['waiting', 'responding'] as const;

/** How many of each: `waiting` on the owner; `responding`, the requests an architect is still answering. */
export type AttentionCounts = Readonly<Record<(typeof COUNT_WORDS)[number], number>>;

/** "2 waiting · 1 responding", "2 waiting", "1 responding"; null with nothing to count. */
export function attentionCounts(counts: AttentionCounts): string | null {
  const said = COUNT_WORDS.filter((word) => counts[word] > 0).map((word) => `${counts[word]} ${word}`);
  return said.length === 0 ? null : said.join(' · ');
}

/** The same beside a name whose bare number has always been what waits: "2" while nothing else is counted. */
export function attentionCountsShort(counts: AttentionCounts): string | null {
  const said = attentionCounts(counts);
  return said === `${counts.waiting} waiting` ? String(counts.waiting) : said;
}

/** "1 responding", for a chip of its own; null for none. */
export function respondingText(responding: number): string | null {
  return attentionCounts({ waiting: 0, responding });
}
