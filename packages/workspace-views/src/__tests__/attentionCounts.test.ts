/** Issue #2295: the words every Attention heading counts in. */
import { describe, expect, it } from 'vitest';
import { attentionCounts, attentionCountsShort, respondingText, stuckText } from '../components/decisions/counts.js';

describe('the Attention counts in words', () => {
  it.each([
    [{ waiting: 3, responding: 1 }, '3 waiting · 1 responding', '3 waiting · 1 responding'],
    [{ waiting: 3, responding: 0 }, '3 waiting', '3'],
    [{ waiting: 0, responding: 2 }, '2 responding', '2 responding'],
    [{ waiting: 0, responding: 0 }, null, null],
  ])('%o: each said only while it is not zero', (counts, heading, short) => {
    expect(attentionCounts(counts)).toBe(heading);
    expect(attentionCountsShort(counts)).toBe(short);
  });

  it.each([
    [{ waiting: 3, stuck: 2, responding: 1 }, '3 waiting · 2 stuck · 1 responding', '3 waiting · 2 stuck · 1 responding'],
    [{ waiting: 3, stuck: 2, responding: 0 }, '3 waiting · 2 stuck', '3 waiting · 2 stuck'],
    [{ waiting: 0, stuck: 1, responding: 0 }, '1 stuck', '1 stuck'],
    [{ waiting: 3, stuck: 0, responding: 0 }, '3 waiting', '3'],
  ])('%o: the stuck terminals between the two, in their own word (Spec 2294)', (counts, heading, short) => {
    expect(attentionCounts(counts)).toBe(heading);
    expect(attentionCountsShort(counts)).toBe(short);
  });

  it('says nothing for a number below zero, as for zero', () => {
    expect(attentionCounts({ waiting: -1, stuck: -2, responding: -3 })).toBeNull();
  });

  it('says the stuck terminals alone, for a chip (Spec 2294)', () => {
    expect(stuckText(2)).toBe('2 stuck');
    expect(stuckText(0)).toBeNull();
  });

  it('says the requests being answered alone, for a chip', () => {
    expect(respondingText(1)).toBe('1 responding');
    expect(respondingText(0)).toBeNull();
  });
});
