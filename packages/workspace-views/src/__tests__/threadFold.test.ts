/**
 * Issue #2268: which of an item's questions and answers a folded thread leaves out, what its fold line
 * says, and the word a pending question shows.
 */
import { describe, it, expect } from 'vitest';
import type { DecisionQaEntry } from '@cluesmith/codev-types';
import { foldedEntries, foldedLabel, isPendingQuestion, pendingWord, PENDING_WORDS } from '../components/decisions/Thread.js';

const at = (hhmm: string) => `2026-12-11T${hhmm}:00.000Z`;
type Asked = Extract<DecisionQaEntry, { kind: 'asked' }>;

function asked(number: number, overrides: Partial<Asked> = {}): DecisionQaEntry {
  return { kind: 'asked', number, markdown: `Q${number}?`, time: 't', instant: at('10:00'), to: 'web', answered: true, delivery: 'delivered', ...overrides };
}
function answer(number: number, hhmm: string, superseded = false): DecisionQaEntry {
  return { kind: 'answer', name: 'web', number, markdown: `A${number}`, time: 't', instant: at(hhmm), ...(superseded && { superseded: true }) };
}
/** Entries the hub pasted into the file: no number, a time as written, often no instant. */
const pastedQuestion = (answered: boolean): DecisionQaEntry => ({ kind: 'asked', markdown: 'Pasted?', time: '6:07 am', answered });
const pastedAnswer = (): DecisionQaEntry => ({ kind: 'answer', name: 'Onboarding', markdown: 'Pasted.', time: '6:09 am' });

const folded = (entries: DecisionQaEntry[]) => [...foldedEntries(entries)].sort((a, b) => a - b);

describe('foldedEntries', () => {
  it('folds nothing in one exchange: a question and its answer look as they always did', () => {
    expect(folded([asked(1), answer(1, '10:05')])).toEqual([]);
    expect(folded([asked(1, { answered: false })])).toEqual([]);
  });

  it('folds the earlier exchanges, keeping the last question and its answer', () => {
    expect(folded([asked(1), answer(1, '10:05'), asked(2), answer(2, '10:10'), asked(3), answer(3, '10:15')])).toEqual([0, 1, 2, 3]);
  });

  it('folds an answer a later one replaced, even in a single exchange', () => {
    expect(folded([asked(1), answer(1, '10:05', true), answer(1, '10:10')])).toEqual([1]);
  });

  it('folds a replaced answer with the rest, and keeps the exchange holding the newest answer where the thread puts it', () => {
    // Q1 was answered again after Q2's answer: the newest answer is Q1's, so Q1 stays, its first answer folds.
    expect(folded([asked(1), answer(1, '10:05', true), answer(1, '10:30'), asked(2), answer(2, '10:20')])).toEqual([1]);
  });

  it('keeps a pending last question, and folds the answered exchanges before the newest answer', () => {
    const entries = [asked(1), answer(1, '10:05'), asked(2), answer(2, '10:10'), asked(3, { answered: false })];
    expect(folded(entries)).toEqual([0, 1]);
    expect(isPendingQuestion(entries[4])).toBe(true);
  });

  it('keeps both exchanges when the first question is answered after the second was asked', () => {
    // Q1 and Q2 asked, then A1: the thread is Q1 A1 Q2. Q1 holds the newest answer, Q2 is the last question.
    expect(folded([asked(1), answer(1, '10:20'), asked(2, { answered: false })])).toEqual([]);
    // Then A2 arrives: it is the newest answer and Q2 the last question, so Q1's exchange folds.
    expect(folded([asked(1), answer(1, '10:20'), asked(2), answer(2, '10:25')])).toEqual([0, 1]);
    // A2 given first, A1 after it: A1 is the newest, so both stay.
    expect(folded([asked(1), answer(1, '10:25'), asked(2), answer(2, '10:20')])).toEqual([]);
  });

  it.each([
    ['waiting for its answer', { answered: false }],
    ['its architect did not get', { answered: false, delivery: 'dismissed' as const }],
    ['not yet with its architect', { answered: false, delivery: 'held' as const, deliveryReason: 'web is not running' }],
  ])('never folds an earlier question %s', (_state, overrides) => {
    expect(folded([asked(1, overrides), asked(2), answer(2, '10:10'), asked(3), answer(3, '10:15')])).toEqual([1, 2]);
  });

  it('groups the entries the hub pasted the same way, by their order', () => {
    // Pasted entries carry no instant: the later answer in the thread is the newer.
    expect(folded([pastedQuestion(true), pastedAnswer(), pastedQuestion(true), pastedAnswer(), pastedQuestion(false)])).toEqual([0, 1]);
    expect(folded([pastedQuestion(true), pastedAnswer(), pastedQuestion(false)])).toEqual([]);
  });

  it('folds pasted entries ahead of the questions asked on the page', () => {
    expect(folded([pastedQuestion(true), pastedAnswer(), asked(1), answer(1, '10:05')])).toEqual([0, 1]);
  });

  it('treats answers before any question as one exchange: kept while it holds the newest answer', () => {
    expect(folded([pastedAnswer(), pastedAnswer()])).toEqual([]);
    expect(folded([pastedAnswer(), asked(1), answer(1, '10:05')])).toEqual([0]);
  });

  it('folds nothing in an empty thread', () => {
    expect(folded([])).toEqual([]);
  });
});

describe('foldedLabel', () => {
  it.each([
    [[asked(1), answer(1, '10:05'), asked(2), answer(2, '10:10'), asked(3), answer(3, '10:15')], '4 earlier questions and answers'],
    [[asked(1), answer(1, '10:05', true), answer(1, '10:10')], '1 earlier answer'],
    [[asked(1), answer(1, '10:05', true), answer(1, '10:06', true), answer(1, '10:10')], '2 earlier answers'],
    [[pastedAnswer(), asked(1), answer(1, '10:05')], '1 earlier answer'],
  ])('%#: %s', (entries, words) => {
    expect(foldedLabel(entries, foldedEntries(entries))).toBe(words);
  });
});

describe('pendingWord', () => {
  it('is one of the collaboration words, the same every time for the same question', () => {
    const word = pendingWord('web-4', 1);
    expect(PENDING_WORDS).toContain(word);
    for (let i = 0; i < 20; i++) expect(pendingWord('web-4', 1)).toBe(word);
  });

  it('varies from question to question, and between items', () => {
    const words = new Set(Array.from({ length: 40 }, (_, i) => pendingWord('web-4', i + 1)));
    expect(words.size).toBeGreaterThan(3);
    const items = new Set(['main-1', 'main-2', 'web-3', 'web-4', 'tower-12', 'onboarding-7'].map(id => pendingWord(id, 1)));
    expect(items.size).toBeGreaterThan(1);
  });
});

describe('isPendingQuestion', () => {
  it.each([
    ['with its architect', asked(1, { answered: false }), true],
    ['in a state a later Tower adds', asked(1, { answered: false, delivery: 'queued' as 'held' }), true],
    ['answered', asked(1), false],
    ['not yet offered', asked(1, { answered: false, delivery: 'held' }), false],
    ['dismissed', asked(1, { answered: false, delivery: 'dismissed' }), false],
    ['pasted into the file', pastedQuestion(false), false],
    ['an answer', answer(1, '10:05'), false],
  ])('%s: %s', (_state, entry, pending) => {
    expect(isPendingQuestion(entry)).toBe(pending);
  });
});
