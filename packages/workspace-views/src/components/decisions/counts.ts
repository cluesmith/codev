/**
 * Issue #2295: what the Attention surfaces count, in the order they say it. Each count is said only
 * while it is not zero. One place for the words, so every heading says them alike; a further count is
 * one more word here, and its number from each caller.
 */
const COUNT_WORDS = ['waiting', 'stuck', 'responding'] as const;

/**
 * How many of each: `waiting` on the owner; `stuck`, the terminals that cannot go on without a person
 * (Spec 2294), never counted in `waiting`, and absent for none; `responding`, the requests an architect
 * is still answering.
 */
export interface AttentionCounts {
  readonly waiting: number;
  readonly stuck?: number;
  readonly responding: number;
}

/** "3 waiting · 2 stuck · 1 responding", "2 waiting", "1 stuck"; null with nothing to count. */
export function attentionCounts(counts: AttentionCounts): string | null {
  const said = COUNT_WORDS.flatMap((word) => ((counts[word] ?? 0) > 0 ? [`${counts[word]} ${word}`] : []));
  return said.length === 0 ? null : said.join(' · ');
}

/** The same beside a name whose bare number has always been what waits: "2" while nothing else is counted. */
export function attentionCountsShort(counts: AttentionCounts): string | null {
  const said = attentionCounts(counts);
  return said === `${counts.waiting} waiting` ? String(counts.waiting) : said;
}

/** "2 stuck", for a chip of its own (Spec 2294); null for none. */
export function stuckText(stuck: number): string | null {
  return attentionCounts({ waiting: 0, stuck, responding: 0 });
}

/** "1 responding", for a chip of its own; null for none. */
export function respondingText(responding: number): string | null {
  return attentionCounts({ waiting: 0, responding });
}
