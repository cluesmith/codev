/**
 * Spec 2209: asking on an Attention item, and reading the answer there: the question box, each state a
 * question can be in, a retry's request id, a question kept as a draft is, and the ruling beside it.
 * Issue #2439: on an item that takes a word the card has one box, its note and its question, and
 * `Ask its architect` sends what is in it; the question box is an item's that takes no word.
 *
 * The polling hook is replaced by a stateful fake, as in DecisionsView.ruling.test.tsx, so a test can
 * push the document a poll would bring.
 */
import { useCallback, useState } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import type { DecisionItem, DecisionQaEntry, DecisionsAskRequest, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';
import type { DecisionRulingResult, DecisionsViewHost } from '../host.js';

let initialState: DecisionsState = { status: 'loading' };
let pushState: (state: DecisionsState) => void = () => { throw new Error('DecisionsView is not rendered'); };

vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: () => {
    const [state, setState] = useState<DecisionsState>(initialState);
    pushState = setState;
    const applyDocument = useCallback((document: DecisionsDocument) => setState({ status: 'ready', document }), []);
    return { state, applyDocument };
  },
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { pendingWord } from '../components/decisions/Thread.js';
import { fakeDecisionsHost } from './fakeHost.js';

/** Issue #2443: a card's words: the buttons that say whether they are chosen. */
const wordsIn = (scope: HTMLElement) => within(scope).queryAllByRole<HTMLButtonElement>('button').filter(button => button.hasAttribute('aria-pressed'));

const ask = vi.fn<(request: DecisionsAskRequest) => Promise<DecisionRulingResult>>();
const quiet = fakeDecisionsHost();
const host: DecisionsViewHost = { ...quiet, ask: request => ask(request) };

const ITEM: DecisionItem = {
  id: 'web-4',
  stamp: null,
  question: 'Keep the page when a session expires?',
  bodyMarkdown: 'The body.',
  options: [
    { word: 'keep', description: 'keep it', recommended: true },
    { word: 'close', description: 'close it', recommended: false },
  ],
  currentRuling: '',
  qa: [],
  questionTo: 'web',
  fingerprint: 'fp-web-4',
  problems: [],
  writable: true,
};

const item = (overrides: Partial<DecisionItem> = {}): DecisionItem => ({ ...ITEM, ...overrides });
/** Issue #2439: web-4 while it takes no word (its word line is missing): its card keeps the question box. */
const NO_WORD = item({ writable: false, problems: ['your-word-missing'] });

function documentOf(...items: DecisionItem[]): DecisionsDocument {
  return { path: 'codev/state/pending-decisions.md', version: JSON.stringify(items), items, ruledMarkdown: '', problems: [] };
}

function show(items: DecisionItem[], shownHost: DecisionsViewHost = host) {
  initialState = { status: 'ready', document: documentOf(...items) };
  return render(<DecisionsView host={shownHost} isActive />);
}

function push(...items: DecisionItem[]) {
  act(() => pushState({ status: 'ready', document: documentOf(...items) }));
}

const card = () => screen.getByRole('article', { name: ITEM.question });
/** The question box, on an item that takes no word. */
const box = (name = 'Ask web', inCard: HTMLElement = card()) => within(inCard).getByRole<HTMLTextAreaElement>('textbox', { name });
const button = () => within(card()).getByRole<HTMLButtonElement>('button', { name: /^Ask(ing…)?$/ });
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const press = () => act(async () => { fireEvent.click(button()); });
/** Issue #2439: the one box of an item that takes a word, and its `Ask its architect`. */
const oneBox = (inCard: HTMLElement = card()) => within(inCard).getByRole<HTMLTextAreaElement>('textbox', { name: /^Your own answer/ });
const askButton = (inCard: HTMLElement = card()) => within(inCard).getByRole<HTMLButtonElement>('button', { name: /^(Ask its architect|Asking…)$/ });
const typeIn = (text: string, inCard: HTMLElement = card()) => fireEvent.change(oneBox(inCard), { target: { value: text } });
const askIt = (inCard: HTMLElement = card()) => act(async () => { fireEvent.click(askButton(inCard)); });
/** A question typed on web-4 while it took no word, held as it left the file, and web-4 back taking a word. */
function heldThenBack(text = 'Why?', back: DecisionItem[] = [ITEM]) {
  type(text);
  push();
  push(...back);
}
const thread = () => within(card()).getByRole('list', { name: 'Questions and answers' });
const entries = () => within(thread()).getAllByRole('listitem').map(entry => entry.textContent);

/** An element's text, with the narrow space some engines put before AM and PM as an ordinary one. */
const plain = (element: Element) => element.textContent!.replace(/\u202f/g, ' ');
/** An element's text without the parts matching `selector`. */
function without(element: Element, selector: string): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll(selector).forEach(part => part.remove());
  return plain(copy);
}
/** What a screen reader hears of an element. */
const heard = (element: Element) => without(element, '[aria-hidden="true"]');
/** What is drawn of an element. */
const drawn = (element: Element) => without(element, '.decisions-visually-hidden');
/** The word web-4's first question shows while it is with web. */
const WORD = pendingWord('web-4', 1);

const at = (hhmm: string) => `2026-12-11T${hhmm}:00.000Z`;
function asked(number: number, markdown: string, overrides: Partial<Extract<DecisionQaEntry, { kind: 'asked' }>> = {}): DecisionQaEntry {
  return { kind: 'asked', number, markdown, time: '2026-12-11 10:05 UTC', instant: at('10:05'), to: 'web', answered: false, delivery: 'delivered', ...overrides };
}
function answer(number: number, markdown: string, instant = at('10:12')): DecisionQaEntry {
  return { kind: 'answer', name: 'web', number, markdown, time: '2026-12-11 10:12 UTC', instant };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-11T12:00:00Z') });
});

afterEach(() => {
  cleanup();
  ask.mockReset();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the question box, on an item that takes no word', () => {
  it('names who gets the question, and sends it, trimmed, with an id of its own', async () => {
    ask.mockResolvedValueOnce({ kind: 'document', document: documentOf({ ...NO_WORD, qa: [asked(1, 'Could retry hide it?')] }) });
    show([NO_WORD]);
    expect(button()).toBeDisabled();

    type('  Could retry hide it?\n');
    await press();

    expect(ask).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', question: 'Could retry hide it?', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(box()).toHaveValue('');
    expect(entries()).toEqual([expect.stringContaining('Could retry hide it?')]);
  });

  it('is not on an item that takes a word: its one box sits under the questions and answers, the buttons under it (Issue #2439)', () => {
    show([item({ qa: [asked(1, 'Why?')] })]);
    expect(within(card()).getAllByRole('textbox')).toEqual([oneBox()]);
    expect(within(card()).queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument();
    const order = [
      thread(),
      wordsIn(card())[0],
      oneBox(),
      within(card()).getByRole('button', { name: 'Choose a word or type your answer' }),
      askButton(),
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('is read-only while its question is in flight', async () => {
    const reply = deferred<DecisionRulingResult>();
    ask.mockReturnValueOnce(reply.promise);
    show([NO_WORD]);
    type('Why?');
    await press();
    expect(box()).toHaveAttribute('readonly');
    expect(button()).toHaveTextContent('Asking…');
    expect(button()).toBeDisabled();
    await act(async () => reply.resolve({ kind: 'document', document: documentOf(NO_WORD) }));
    expect(box()).not.toHaveAttribute('readonly');
  });

  it('takes a second question while the first waits', async () => {
    ask.mockResolvedValue({ kind: 'document', document: documentOf({ ...NO_WORD, qa: [asked(1, 'One?')] }) });
    show([NO_WORD]);
    type('One?');
    await press();
    type('Two?');
    await press();
    const ids = ask.mock.calls.map(([request]) => request.requestId);
    expect(new Set(ids).size).toBe(2);
  });

  it('shows on an item the tab cannot rule on', () => {
    show([item({ writable: false, problems: ['your-word-missing'] })]);
    expect(box()).toBeInTheDocument();
  });

  it('goes once the item is ruled, its thread still shown', () => {
    show([item({ currentRuling: 'keep', writable: false, qa: [asked(1, 'Why?')] })]);
    expect(within(card()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(entries()).toHaveLength(1);
  });

  it.each([
    ['a page that sends no questions', quiet, ITEM],
    ['a Tower that takes none', host, item({ questionTo: undefined })],
  ])('is not there for %s', (_what, shownHost, shown) => {
    show([shown], shownHost);
    expect(within(card()).queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument();
    expect(within(card()).getAllByRole('textbox')).toHaveLength(1);
    expect(card().querySelector('.decisions-ask-none')).toBeNull();
  });

  it.each([
    ['no id', item({ id: '', questionTo: null, problems: ['id-missing'] }), 'This item has no id, so a question about it cannot be sent.'],
    ['an id it shares', item({ questionTo: null, problems: ['duplicate-id'] }), 'Another open item has the same id, so a question about this one cannot be sent.'],
    ['nobody to answer it, where its id names main', item({ id: 'main-1', questionTo: null }), 'main is not an architect in this workspace, so there is nobody to ask.'],
    ['nobody to answer it, where its id names another', item({ id: 'web-4', questionTo: null }), 'Neither web, whose item this is, nor main is an architect in this workspace, so there is nobody to ask.'],
    ['nobody to answer it, where its id names nobody', item({ id: 'urgent', questionTo: null }), 'main is not an architect in this workspace, so there is nobody to ask.'],
  ])('gives way to the reason for an item with %s', (_what, shown, reason) => {
    show([shown]);
    expect(within(card()).queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument();
    expect(within(card()).getByText(reason)).toBeInTheDocument();
  });
});

describe('a question that did not go, from the one box (Issue #2439)', () => {
  const failed: DecisionRulingResult = { kind: 'error', message: 'Could not reach Tower: Failed to fetch' };

  it('stays in the box with the reason under it, and goes again under the same id', async () => {
    ask.mockResolvedValueOnce(failed).mockResolvedValueOnce({ kind: 'document', document: documentOf(ITEM) });
    show([ITEM]);
    typeIn('Why?');
    await askIt();
    const reason = within(card()).getByRole('alert');
    expect(reason).toHaveTextContent('Could not reach Tower');
    expect(oneBox().compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(oneBox()).toHaveValue('Why?');
    expect(oneBox()).toHaveFocus();

    await askIt();
    const [first, second] = ask.mock.calls.map(([request]) => request);
    expect(second).toEqual(first);
    expect(oneBox()).toHaveValue('');
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
    expect(quiet.rule).not.toHaveBeenCalled();
  });

  it('gets a new id when its text changes, and keeps its id when it comes back to the same text', async () => {
    ask.mockResolvedValue(failed);
    show([ITEM]);
    typeIn('Why?');
    await askIt();
    typeIn('Why not?');
    typeIn('Why? ');
    await askIt();
    typeIn('Why not?');
    await askIt();
    const ids = ask.mock.calls.map(([request]) => request.requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('says so when the host breaks its word and throws', async () => {
    ask.mockRejectedValueOnce(new Error('boom'));
    show([ITEM]);
    typeIn('Why?');
    await askIt();
    expect(within(card()).getByRole('alert')).toHaveTextContent('The question could not be sent: boom');
    expect(oneBox()).toHaveValue('Why?');
  });
});

describe('what a question says', () => {
  // A screen reader hears what the line said before Issue #2268; a question with its architect is drawn as pending.
  it.each([
    ['delivered', {}, "Waiting for web's answer · asked 10:05 AM", `${WORD}… · asked 10:05 AM`],
    ['not offered yet', { delivery: 'held' }, 'Sending to web…', 'Sending to web…'],
    ['held', { delivery: 'held', deliveryReason: 'web is not running' }, 'Not yet with web: web is not running', 'Not yet with web: web is not running'],
    ['dismissed', { delivery: 'dismissed' }, 'web did not get this. Ask again.', 'web did not get this. Ask again.'],
    ['forgotten by the inbox', { instant: '2026-11-01T10:05:00.000Z' }, "Waiting for web's answer · asked 40 days ago", `${WORD}… · asked 40 days ago`],
    ['asked the day before', { instant: '2026-12-10T23:59:00.000Z' }, "Waiting for web's answer · asked yesterday", `${WORD}… · asked yesterday`],
    ['in a state a later Tower adds', { delivery: 'queued' as 'held' }, "Waiting for web's answer · asked 10:05 AM", `${WORD}… · asked 10:05 AM`],
  ] as const)('%s', (_state, overrides, words, shown) => {
    show([item({ qa: [asked(1, 'Why?', overrides)] })]);
    const state = thread().querySelector('.decisions-thread-awaiting')!;
    expect(heard(state)).toBe(words);
    expect(drawn(state)).toBe(shown);
    expect(entries()[0]).toContain('Why?');
  });

  it('says a question the hub pasted is awaiting an answer, with no word', () => {
    show([item({ qa: [{ kind: 'asked', markdown: 'Why?', time: '6:07 am', answered: false }] })]);
    const state = thread().querySelector('.decisions-thread-awaiting')!;
    expect(heard(state)).toBe('Awaiting an answer');
    expect(drawn(state)).toBe('Awaiting an answer');
  });

  it('says nothing more once answered, even where its message never arrived', () => {
    show([item({ qa: [asked(1, 'Why?', { answered: true, delivery: 'held', deliveryReason: 'web is not running' }), answer(1, 'Because.')] })]);
    expect(thread().querySelector('.decisions-thread-awaiting')).toBeNull();
    expect(plain(within(thread()).getAllByRole('listitem')[1])).toBe('web·10:12 AMBecause.\n');
  });

  it('shows two questions answered out of order each with its own answer', () => {
    show([item({ qa: [asked(1, 'One?'), asked(2, 'Two?')] })]);
    push(item({ qa: [asked(1, 'One?'), asked(2, 'Two?', { answered: true }), answer(2, 'Second.')] }));
    expect(entries()).toEqual([
      expect.stringMatching(/One\?[^]*Waiting for web/), expect.not.stringContaining('Waiting'), expect.stringContaining('Second.'),
    ]);
    // The first is answered last: its answer is the newest, so neither exchange folds (Issue #2268).
    push(item({ qa: [asked(1, 'One?', { answered: true }), answer(1, 'First.', at('10:20')), asked(2, 'Two?', { answered: true }), answer(2, 'Second.')] }));
    expect(entries().map(text => /One\?|First\.|Two\?|Second\./.exec(text!)?.[0])).toEqual(['One?', 'First.', 'Two?', 'Second.']);
  });

  it.each([
    ['UTC', '10:05 AM', '10:12 AM'],
    ['Asia/Tokyo', '7:05 PM', '7:12 PM'],
    ['America/Los_Angeles', '2:05 AM', '2:12 AM'],
  ])('in the clock of a viewer in %s, for an entry from the file and one Tower recorded', (tz, pasted, recorded) => {
    vi.stubEnv('TZ', tz);
    show([item({ qa: [
      { kind: 'answer', name: 'Onboarding', markdown: 'Pasted.', time: '2:05 am', instant: at('10:05'), timeOnly: true },
      { kind: 'answer', name: 'Onboarding', markdown: 'Pasted, with no zone.', time: 'this morning' },
      answer(1, 'Recorded.'),
      answer(1, 'On another day.', '2026-12-03T20:00:00.000Z'),
    ] })]);
    const times = [...thread().querySelectorAll('.decisions-thread-time')].map(plain);
    expect(times.slice(0, 3)).toEqual([pasted, 'this morning', recorded]);
    expect(times[3]).toMatch(/^Dec [34], \d{1,2}:00 [AP]M$/);
  });

  it('gives a pasted time with no date as a time, whatever day it was read as', () => {
    show([item({ qa: [{ kind: 'answer', name: 'Main', markdown: 'Pasted.', time: '2:05 am', instant: '2026-12-10T10:05:00.000Z', timeOnly: true }] })]);
    expect(plain(thread().querySelector('time')!)).toBe('10:05 AM');
  });

  it('runs no script and keeps no raw tag of a question or an answer', () => {
    const hostile = 'Text <script>window.hurt = true</script><img src=x onerror="window.hurt = true"><iframe src="https://example.com"></iframe><style>body{display:none}</style> end';
    show([item({ qa: [asked(1, hostile, { answered: true }), answer(1, hostile)] })]);
    expect(thread().querySelector('script, iframe, style, [onerror]')).toBeNull();
    expect((window as { hurt?: boolean }).hurt).toBeUndefined();
    expect(entries()).toEqual([expect.stringMatching(/Text[^]*end/), expect.stringMatching(/Text[^]*end/)]);
  });
});

describe('an answer given again (Issue #2248)', () => {
  const superseded = (entry: DecisionQaEntry): DecisionQaEntry => ({ ...entry, superseded: true } as DecisionQaEntry);
  const items = () => within(thread()).getAllByRole('listitem');
  /** Issue #2268: a replaced answer folds; open the thread to see it where it stands. */
  const unfold = () => fireEvent.click(within(card()).getByRole('button', { name: /^\d+ earlier / }));

  it('one answer shows as it always has: no mark, nothing struck', () => {
    show([item({ qa: [asked(1, 'Why?', { answered: true }), answer(1, 'Because.')] })]);
    expect(thread().querySelector('.decisions-thread-superseded, .decisions-thread-superseded-tag')).toBeNull();
    expect(plain(items()[1])).toBe('web·10:12 AMBecause.\n');
  });

  it('the earlier answer stays where it is, marked Superseded beside its time; the latest is the answer', () => {
    show([item({ qa: [
      asked(1, 'What does it cost?', { answered: true }),
      superseded(answer(1, 'It costs $40.')),
      answer(1, 'It costs $400.', at('10:30')),
    ] })]);
    expect(items()).toHaveLength(2);
    unfold();
    const [question, first, second] = items();
    expect(question.classList.contains('decisions-thread-superseded')).toBe(false);
    expect(first.classList.contains('decisions-thread-superseded')).toBe(true);
    expect(plain(first.querySelector('.decisions-thread-label')!)).toBe('web·10:12 AM·Superseded');
    expect(first.textContent).toContain('It costs $40.');
    expect(second.classList.contains('decisions-thread-superseded')).toBe(false);
    expect(plain(second)).toBe('web·10:30 AMIt costs $400.\n');
  });

  it('each earlier answer of three is marked, and only answers to the question it answers', () => {
    show([item({ qa: [
      asked(1, 'One?', { answered: true }), superseded(answer(1, 'A.')), superseded(answer(1, 'B.')), answer(1, 'C.'),
      asked(2, 'Two?', { answered: true }), answer(2, 'Only.'),
    ] })]);
    unfold();
    expect(items().map(entry => [entry.textContent!.includes('Superseded'), entry.classList.contains('decisions-thread-superseded')]))
      .toEqual([[false, false], [true, true], [true, true], [false, false], [false, false], [false, false]]);
  });

  it('is dimmed and its words struck through by the shared stylesheet, the label left plain', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'styles.css'), 'utf8');
    // Issue #2443: dimmed by the quiet text colour, never by opacity, which took it under the text floor.
    expect(css).toMatch(/\.decisions-thread-superseded \.decisions-markdown \{\s*text-decoration: line-through;\s*color: var\(--codev-wv-fg-secondary,/);
    expect(css).not.toMatch(/\.decisions-thread-superseded \{\s*opacity/);
  });
});

describe('a long thread (Issue #2268)', () => {
  const LONG = [
    asked(1, 'One?', { answered: true }), answer(1, 'First.', at('10:06')),
    asked(2, 'Two?', { answered: true }), answer(2, 'Second.', at('10:07')),
    asked(3, 'Three?', { answered: true }), answer(3, 'Third.', at('10:08')),
  ];
  const fold = () => within(card()).queryByRole('button', { name: /earlier/ });
  const words = () => entries().map(text => /One\?|First\.|Two\?|Second\.|Three\?|Third\.|Four\?|Fourth\./.exec(text!)?.[0]);

  it('shows the last question and its answer, the rest behind one closed line not in the page', () => {
    show([item({ qa: LONG })]);
    expect(words()).toEqual(['Three?', 'Third.']);
    expect(fold()).toHaveAccessibleName('4 earlier questions and answers');
    expect(fold()).toHaveAttribute('aria-expanded', 'false');
    expect(fold()).toHaveTextContent('▸4 earlier questions and answers');
    expect(within(card()).queryByText('One?')).toBeNull();
    expect(within(card()).queryByText('Second.')).toBeNull();
  });

  it('opens them in place, in order, above the last exchange, and folds them again', () => {
    show([item({ qa: LONG })]);
    fireEvent.click(fold()!);
    expect(fold()).toHaveAttribute('aria-expanded', 'true');
    expect(fold()).toHaveTextContent('▾4 earlier questions and answers');
    expect(words()).toEqual(['One?', 'First.', 'Two?', 'Second.', 'Three?', 'Third.']);
    fireEvent.click(fold()!);
    expect(words()).toEqual(['Three?', 'Third.']);
  });

  it('stays open when a new question and its answer arrive, and a closed one folds the newly earlier exchange', () => {
    const longer = [...LONG, asked(4, 'Four?', { answered: true }), answer(4, 'Fourth.', at('10:09'))];
    show([item({ qa: LONG })]);
    fireEvent.click(fold()!);
    push(item({ qa: longer }));
    expect(words()).toEqual(['One?', 'First.', 'Two?', 'Second.', 'Three?', 'Third.', 'Four?', 'Fourth.']);
    expect(fold()).toHaveAccessibleName('6 earlier questions and answers');
    fireEvent.click(fold()!);
    expect(words()).toEqual(['Four?', 'Fourth.']);
  });

  it('shows one exchange as it always was, with no line', () => {
    show([item({ qa: [asked(1, 'One?', { answered: true }), answer(1, 'First.')] })]);
    expect(fold()).toBeNull();
    expect(words()).toEqual(['One?', 'First.']);
  });

  it('keeps a pending last question in view, its word the same on every poll', () => {
    show([item({ qa: [...LONG, asked(4, 'Four?')] })]);
    expect(words()).toEqual(['Three?', 'Third.', 'Four?']);
    const state = () => thread().querySelector('.decisions-thread-awaiting')!;
    const word = pendingWord('web-4', 4);
    expect(drawn(state())).toBe(`${word}… · asked 10:05 AM`);
    expect(heard(state())).toBe("Waiting for web's answer · asked 10:05 AM");
    // A pointer resting on the word shows who it waits for.
    expect(state().querySelector('[aria-hidden="true"]')).toHaveAttribute('title', "Waiting for web's answer");
    for (let poll = 0; poll < 5; poll++) {
      push(item({ qa: [...LONG, asked(4, 'Four?')] }));
      expect(drawn(state())).toBe(`${word}… · asked 10:05 AM`);
    }
  });

  it('keeps an earlier question still waiting in view, and shows its state as it was', () => {
    show([item({ qa: [asked(1, 'One?', { delivery: 'dismissed' }), ...LONG.slice(2)] })]);
    expect(words()).toEqual(['One?', 'Three?', 'Third.']);
    expect(within(card()).getByText('web did not get this. Ask again.')).toBeInTheDocument();
    expect(fold()).toHaveAccessibleName('2 earlier questions and answers');
  });

  it('draws the dots one by one, and still when motion is reduced', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'styles.css'), 'utf8');
    expect(css).toMatch(/\.decisions-pending-dots \{[^}]*animation: decisions-pending-dots /);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.decisions-pending-dots \{\s*animation: none;/);
  });
});

describe('beside a ruling (Issue #2439: one box)', () => {
  beforeEach(() => { quiet.rule.mockReset(); });

  it('leaves the box and the word as they were when an answer arrives; Send gives the word with the box as its note, and asks nothing', async () => {
    quiet.rule.mockResolvedValueOnce({ kind: 'document', document: documentOf() });
    show([item({ qa: [asked(1, 'Why?')] })]);
    fireEvent.click(wordsIn(card())[1]);
    typeIn('ship it');

    push(item({ qa: [asked(1, 'Why?', { answered: true }), answer(1, 'Because.')] }));

    expect(within(card()).getByText('Because.')).toBeInTheDocument();
    expect(oneBox()).toHaveValue('ship it');
    await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: 'Send “close”' })); });
    expect(quiet.rule).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', fingerprint: 'fp-web-4', word: 'close', comment: 'ship it' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks with the box\'s text: one request, the question in the thread, the box empty with the focus in it, the word still chosen, nothing ruled', async () => {
    ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why close it?')] })) });
    show([ITEM]);
    fireEvent.click(wordsIn(card())[1]);
    typeIn('  Why close it?\n');
    await askIt();

    expect(ask).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', question: 'Why close it?', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(entries()).toEqual([expect.stringContaining('Why close it?')]);
    expect(oneBox()).toHaveValue('');
    expect(oneBox()).toHaveFocus();
    expect(within(card()).getByRole('button', { name: /^close/ })).toBePressed();
    expect(within(card()).getByRole('button', { name: 'Send “close”' })).toBeInTheDocument();
    expect(within(card()).getAllByRole('textbox')).toHaveLength(1);
    expect(quiet.rule).not.toHaveBeenCalled();
  });

  it('holds both buttons and the box while the question is out: no word goes, by button or by key', async () => {
    const reply = deferred<DecisionRulingResult>();
    ask.mockReturnValueOnce(reply.promise);
    show([ITEM]);
    fireEvent.click(wordsIn(card())[0]);
    typeIn('Why?');
    await askIt();

    expect(oneBox()).toHaveAttribute('readonly');
    expect(oneBox()).toHaveFocus();
    expect(askButton()).toHaveTextContent('Asking…');
    expect(askButton()).toHaveAttribute('aria-disabled', 'true');
    const send = within(card()).getByRole('button', { name: 'Send “keep”' });
    expect(send).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { fireEvent.click(send); });
    fireEvent.keyDown(oneBox(), { key: 'Enter', ctrlKey: true });
    await askIt();
    expect(quiet.rule).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledOnce();
    for (const word of wordsIn(within(card()).getByRole('group', { name: 'Your word' }))) expect(word).toHaveAttribute('aria-disabled', 'true');

    await act(async () => reply.resolve({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) }));
    expect(oneBox()).not.toHaveAttribute('readonly');
    expect(oneBox()).toHaveValue('');
    expect(askButton()).toHaveTextContent('Ask its architect');
    expect(send).not.toHaveAttribute('aria-disabled');
  });

  it('leaves no draft once the question went, where the word left is the one the card starts with', async () => {
    ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) });
    show([ITEM]);
    typeIn('Why?');
    await askIt();
    // Nothing waits as unsent: the card holds no word the owner chose, so a reload for a new build is not held back.
    expect(card().querySelector('.decisions-form')).not.toHaveAttribute('data-codev-unsent');
    push();
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });
});

describe('a question half typed when its item stops taking it', () => {
  const held = () => screen.getByRole('article', { name: 'Held question for web-4' });

  it.each([
    ['leaves the file', [], 'is no longer under ## Open'],
    ['is ruled elsewhere', [item({ currentRuling: 'keep', writable: false })], 'since you started this question, so the tab no longer takes questions on it'],
    ['comes to share its id', [ITEM, item({ question: 'Another' })].map(i => ({ ...i, problems: ['duplicate-id' as const], questionTo: null, writable: false })), 'Another open item now has the id web-4'],
    ['loses the last architect', [item({ questionTo: null })], 'No architect can be asked about web-4 any more'],
  ])('is held at the top when it %s', (_what, after, reason) => {
    show([NO_WORD]);
    type('Why?');
    push(...after);
    expect(within(held()).getByRole('note')).toHaveTextContent(reason);
    expect(within(held()).getByRole('note')).toHaveTextContent('this question was not sent');
    expect(held().querySelector('pre')).toHaveTextContent('Why?');
    expect(within(held()).getByText(ITEM.question)).toBeInTheDocument();
    fireEvent.click(within(held()).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });

  it('is pointed to from its card', () => {
    show([NO_WORD]);
    type('Why?');
    push(item({ currentRuling: 'keep', writable: false }));
    expect(within(card()).getByText(/An unsent question for this item is held at the top of the tab/)).toBeInTheDocument();
  });

  it('stays in its box, now naming the hub, when another architect takes its questions', () => {
    show([NO_WORD]);
    type('Why?');
    push({ ...NO_WORD, questionTo: 'main' });
    expect(box('Ask main')).toHaveValue('Why?');
  });

  it('is carried into the one box when its item comes to take a word (Issue #2439)', () => {
    show([NO_WORD]);
    type('Why?');
    push(ITEM);
    expect(within(card()).getAllByRole('textbox')).toEqual([oneBox()]);
    expect(oneBox()).toHaveValue('Why?');
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });

  it('waits for its reply when it is in flight, and is then held if it did not go', async () => {
    const reply = deferred<DecisionRulingResult>();
    ask.mockReturnValueOnce(reply.promise);
    show([NO_WORD]);
    type('Why?');
    await press();
    push();
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
    await act(async () => reply.resolve({ kind: 'refused', code: 'heading-missing', message: 'Item web-4 is closed.' }));
    expect(held()).toBeInTheDocument();
  });

  it('leaves nothing behind when the box was empty', () => {
    show([NO_WORD]);
    type('Why?');
    type('  ');
    push();
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });
});

describe('#2244: the owner\'s words on an item never stay behind', () => {
  const held = (what = 'question') => screen.getByRole('article', { name: `Held ${what} for web-4` });
  const sendButton = () => within(held()).queryByRole('button', { name: 'Send' });
  const choose = () => fireEvent.click(wordsIn(card())[0]);
  const submit = () => act(async () => { fireEvent.click(within(card()).getByRole('button', { name: /^Send “/ })); });
  const ruled = (...qa: DecisionQaEntry[]) => documentOf(item({ currentRuling: 'keep', writable: false, qa }));

  // A reset, not a clear: a ruling a failed test left queued must not answer the next test's send.
  beforeEach(() => { quiet.rule.mockReset(); });

  // Issue #2439: an item that takes a word has no question box, so the question still to go is one held for it.
  describe('ruling an item with a question held for it', () => {
    it('sends the question to its architect first, then the word, and says both went', async () => {
      show([NO_WORD]);
      heldThenBack('What about the fleet?');
      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'What about the fleet?')] })) });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: ruled(asked(1, 'What about the fleet?')) });
      choose();
      await submit();

      expect(ask).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', question: 'What about the fleet?', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
      expect(quiet.rule).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', fingerprint: 'fp-web-4', word: 'keep', comment: undefined });
      expect(ask.mock.invocationCallOrder[0]).toBeLessThan(quiet.rule.mock.invocationCallOrder[0]);
      expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
      expect(screen.getByText('web-4: your question went to web, then your word.')).toHaveAttribute('role', 'status');
      expect(entries()).toEqual([expect.stringContaining('What about the fleet?')]);
    });

    it('still gives the word when the question cannot go, and keeps the question held, saying why', async () => {
      show([NO_WORD]);
      heldThenBack('What about the fleet?');
      ask.mockResolvedValueOnce({ kind: 'refused', code: 'no-recipient', message: 'Nobody can be asked about web-4, so the question was not sent.' });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: ruled() });
      choose();
      await submit();

      expect(quiet.rule).toHaveBeenCalledOnce();
      expect(held().querySelector('pre')).toHaveTextContent('What about the fleet?');
      expect(within(held()).getByRole('alert')).toHaveTextContent('Nobody can be asked about web-4');
      expect(sendButton()).not.toBeInTheDocument();
      expect(within(held()).getByRole('button', { name: 'Discard' })).toBeInTheDocument();
      expect(screen.queryByText(/went to web/)).not.toBeInTheDocument();
    });

    it('sends the held question as a question and the box\'s text as the word\'s note (Issue #2439)', async () => {
      show([NO_WORD]);
      heldThenBack('Why?');
      typeIn('ship it');
      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: ruled(asked(1, 'Why?')) });
      choose();
      await submit();

      expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'web-4', question: 'Why?' }));
      expect(quiet.rule).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', fingerprint: 'fp-web-4', word: 'keep', comment: 'ship it' });
      expect(ask.mock.invocationCallOrder[0]).toBeLessThan(quiet.rule.mock.invocationCallOrder[0]);
      expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
      expect(screen.getByText('web-4: your question went to web, then your word.')).toBeInTheDocument();
    });

    it('with no question, requests the word in the same press, as before', () => {
      quiet.rule.mockReturnValueOnce(new Promise(() => {}));
      show([ITEM]);
      choose();
      fireEvent.click(within(card()).getByRole('button', { name: /^Send “/ }));
      expect(quiet.rule).toHaveBeenCalledOnce();
      expect(ask).not.toHaveBeenCalled();
    });

    it('says nothing of questions when there were none', async () => {
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: ruled() });
      show([ITEM]);
      choose();
      await submit();
      expect(ask).not.toHaveBeenCalled();
      expect(screen.queryByText(/went to web/)).not.toBeInTheDocument();
    });

    it('sends a question once when it was held twice', async () => {
      show([NO_WORD]);
      heldThenBack('Why?', [NO_WORD]);
      heldThenBack('Why?');
      expect(screen.getAllByRole('article', { name: 'Held question for web-4' })).toHaveLength(2);
      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: ruled(asked(1, 'Why?')) });
      choose();
      await submit();

      expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'Why?' }));
      expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
      expect(screen.getByText('web-4: your question went to web, then your word.')).toBeInTheDocument();
    });

    it('keeps one line: a later ruling that carried a question replaces it', async () => {
      const other = item({ id: 'web-5', question: 'Close the old page?', fingerprint: 'fp-web-5' });
      const otherCard = () => screen.getByRole('article', { name: other.question });
      show([NO_WORD, { ...other, writable: false, problems: ['your-word-missing'] }]);
      type('Why?');
      fireEvent.change(box('Ask web', otherCard()), { target: { value: 'And this one?' } });
      push();
      push(ITEM, other);
      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] }), other) });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ currentRuling: 'keep', writable: false, qa: [asked(1, 'Why?')] }), other) });
      choose();
      await submit();
      expect(screen.getByText('web-4: your question went to web, then your word.')).toBeInTheDocument();

      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ currentRuling: 'keep', writable: false, qa: [asked(1, 'Why?')] }), { ...other, qa: [asked(1, 'And this one?')] }) });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ currentRuling: 'keep', writable: false, qa: [asked(1, 'Why?')] }), { ...other, currentRuling: 'keep', writable: false, qa: [asked(1, 'And this one?')] }) });
      fireEvent.click(wordsIn(otherCard())[0]);
      await act(async () => { fireEvent.click(within(otherCard()).getByRole('button', { name: /^Send “/ })); });

      // Issue #2431's done line, also a status, says the word apart from this one.
      expect(screen.getAllByRole('status').filter(line => !line.classList.contains('decisions-done')).map(line => line.textContent))
        .toEqual(['web-5: your question went to web, then your word.']);
    });

    it('drops the line once the item leaves ## Open', async () => {
      show([NO_WORD]);
      heldThenBack('Why?');
      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) });
      quiet.rule.mockResolvedValueOnce({ kind: 'document', document: ruled(asked(1, 'Why?')) });
      choose();
      await submit();
      push();
      expect(screen.queryByText(/went to web/)).not.toBeInTheDocument();
    });
  });

  describe('a held question', () => {
    it('can be sent once its item reads as open again, after a half-written file held it as gone', async () => {
      show([NO_WORD]);
      type('Why?');
      push();
      expect(sendButton()).not.toBeInTheDocument();
      expect(within(held()).getByRole('note')).toHaveTextContent('web-4 is no longer under ## Open');

      push(ITEM);
      // The reason it was held no longer holds, so the card does not repeat it.
      expect(within(held()).getByRole('note')).toHaveTextContent(/^This question was not sent\. web-4 takes questions again, so you can send it\.$/);
      ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) });
      await act(async () => { fireEvent.click(sendButton()!); });

      expect(ask).toHaveBeenCalledExactlyOnceWith({ id: 'web-4', question: 'Why?', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
      expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
      expect(entries()).toEqual([expect.stringContaining('Why?')]);
    });

    it('is judged by its item as it stands now, not by why it was held', () => {
      show([NO_WORD]);
      type('Why?');
      push(item({ currentRuling: 'keep', writable: false }));
      expect(sendButton()).not.toBeInTheDocument();
      push(item({ questionTo: null }));
      expect(sendButton()).not.toBeInTheDocument();
      push(item({ currentRuling: '' }));
      expect(sendButton()).toBeInTheDocument();
    });

    it('keeps its card when Send does not go, says why, and goes again under the same id', async () => {
      show([NO_WORD]);
      heldThenBack('Why?');
      ask
        .mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' })
        .mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'Why?')] })) });
      await act(async () => { fireEvent.click(sendButton()!); });
      expect(within(held()).getByRole('alert')).toHaveTextContent('Could not reach Tower');
      await act(async () => { fireEvent.click(sendButton()!); });

      const [first, second] = ask.mock.calls.map(([request]) => request);
      expect(second).toEqual(first);
      expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
    });

    it('is read-only while it is being sent', async () => {
      const reply = deferred<DecisionRulingResult>();
      ask.mockReturnValueOnce(reply.promise);
      show([NO_WORD]);
      heldThenBack('Why?');
      await act(async () => { fireEvent.click(sendButton()!); });
      expect(within(held()).getByRole('button', { name: 'Sending…' })).toBeDisabled();
      await act(async () => reply.resolve({ kind: 'document', document: documentOf(ITEM) }));
      expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
    });

    it('keeps the tab from saying nothing needs attention while it is held', () => {
      show([NO_WORD]);
      type('Why?');
      push();
      expect(held()).toBeInTheDocument();
      expect(screen.queryByText('Nothing needs your attention.')).not.toBeInTheDocument();
      fireEvent.click(within(held()).getByRole('button', { name: 'Discard' }));
      expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
    });

    it('a held ruling draft keeps Discard alone, as before', () => {
      show([ITEM]);
      fireEvent.click(wordsIn(card())[0]);
      push();
      push(ITEM);
      expect(within(held('draft')).queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
      expect(within(held('draft')).getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    });
  });

  it('a question goes against the item as it now stands after its architect rewrote its body, recommendation and word line', async () => {
    show([ITEM]);
    typeIn('What about the fleet?');
    push(item({
      bodyMarkdown: 'The body.\n\n- **Being revised:** a new round is under way.\n- **Recommendation (web):** `close`, until it lands.',
      options: [{ word: 'close', description: 'wait for the round', recommended: true }, { word: 'keep', description: 'keep it as it is', recommended: false }],
      fingerprint: 'fp-web-4-rewritten',
    }));
    ask.mockResolvedValueOnce({ kind: 'document', document: documentOf(item({ qa: [asked(1, 'What about the fleet?')] })) });
    await askIt();
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'web-4', question: 'What about the fleet?' }));
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });
});
