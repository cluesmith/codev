/**
 * Issue #2431: answering by choosing. Issue #2439: no word starts chosen, and the owner's own words alone
 * are an answer; the send button names what it sends; nothing but that button (or Ctrl or
 * Cmd with Enter in the note) sends; one press is one request; and a ruling with no answer leaves its
 * card not known, with Read again, until a read finishes it or a pressed Read again makes it live.
 *
 * The polling hook is replaced by a stateful fake, as in DecisionsView.ruling.test.tsx, so a test can
 * push the document a poll would read.
 */
import { useCallback, useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import type { DecisionItem, DecisionOption, DecisionsDocument, DecisionsRuleRequest } from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';
import type { DecisionRuleResult, DecisionRulingResult, DecisionsFetchResult, DecisionsViewHost } from '../host.js';

let initialState: DecisionsState = { status: 'loading' };
let pushState: (state: DecisionsState) => void = () => { throw new Error('DecisionsView is not rendered'); };
const applyDocument = vi.fn<(doc: DecisionsDocument) => void>();

function useFakeDecisions() {
  const [state, setState] = useState<DecisionsState>(initialState);
  pushState = setState;
  const apply = useCallback((doc: DecisionsDocument) => {
    applyDocument(doc);
    setState({ status: 'ready', document: doc });
  }, []);
  return { state, applyDocument: apply };
}

vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: () => useFakeDecisions(),
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { RULING_ANSWER_MS, useRulingState } from '../components/decisions/rulingState.js';
import type { RulingStore } from '../components/decisions/rulingState.js';
import { fakeDecisionsHost } from './fakeHost.js';

/** Issue #2443: a card's words: the buttons that say whether they are chosen. */
const wordsIn = (scope: HTMLElement) => within(scope).queryAllByRole<HTMLButtonElement>('button').filter(button => button.hasAttribute('aria-pressed'));

const OPTIONS: DecisionOption[] = [
  { word: 'accept', description: 'merge as is', recommended: true },
  { word: 'rework', description: 'send back', recommended: false },
  { word: 'hold', description: '', recommended: false },
];

function makeItem(id: string, question: string, overrides: Partial<DecisionItem> = {}): DecisionItem {
  return {
    id,
    stamp: null,
    question,
    bodyMarkdown: '',
    options: OPTIONS,
    currentRuling: '',
    qa: [],
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
    ...overrides,
  };
}

function makeDocument(version: string, ...items: DecisionItem[]): DecisionsDocument {
  return { path: 'codev/state/pending-decisions.md', version, items, ruledMarkdown: '', problems: [] };
}

const MERGE = makeItem('main-12', 'Merge the onboarding scan fix?');
const Q = MERGE.question;
/** MERGE as Tower shows it once ruled with `text`. */
const ruledWith = (text: string) => ({ ...MERGE, currentRuling: text, writable: false, fingerprint: 'fp-ruled' });

let host: ReturnType<typeof fakeDecisionsHost>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function show(doc: DecisionsDocument, viewHost: DecisionsViewHost = host) {
  initialState = { status: 'ready', document: doc };
  return render(<DecisionsView host={viewHost} isActive />);
}

function pushDocument(doc: DecisionsDocument) {
  act(() => pushState({ status: 'ready', document: doc }));
}

function card(question = Q): HTMLElement {
  return screen.getByRole('article', { name: question });
}

function wordButton(word: string, question = Q): HTMLButtonElement {
  const found = wordsIn(card(question)).find(r => r.value === word);
  if (!found) throw new Error(`no ${word} word on "${question}"`);
  return found;
}

function checkedWord(question = Q): string | undefined {
  return wordsIn(card(question)).find(r => r.getAttribute('aria-pressed') === 'true')?.value;
}

function note(question = Q): HTMLTextAreaElement {
  return within(card(question)).getByRole<HTMLTextAreaElement>('textbox', { name: /^Your own answer/ });
}

/** The send button, whatever it reads. */
function button(question = Q): HTMLButtonElement {
  return within(card(question)).getByRole<HTMLButtonElement>('button', { name: /^(Send|Choose a word or type your answer|Type your answer|Read again)/ });
}

function form(question = Q): HTMLElement {
  return card(question).querySelector<HTMLElement>('.decisions-form')!;
}

/** Issue #2443: whether every word is inert (still focusable), as while a ruling is out. */
function expectWordsInert(inert: boolean, question = Q) {
  const all = wordsIn(within(card(question)).getByRole('group', { name: 'Your word' }));
  expect(all.length).toBeGreaterThan(0);
  for (const word of all) {
    if (inert) expect(word).toHaveAttribute('aria-disabled', 'true');
    else expect(word).not.toHaveAttribute('aria-disabled');
  }
}

function type(text: string, question = Q) {
  fireEvent.change(note(question), { target: { value: text } });
}

async function press(question = Q) {
  await act(async () => { fireEvent.click(button(question)); });
}

/** Issue #2439: the owner presses a word (accept unless named); the page chooses none. */
function choose(word = 'accept', question = Q) {
  fireEvent.click(wordButton(word, question));
}

/** Lets the promises a resolved answer started settle, inside act. */
async function settle(run: () => void = () => {}) {
  await act(async () => { run(); });
}

function expectLive(live: boolean, question = Q) {
  if (live) expect(button(question)).not.toHaveAttribute('aria-disabled');
  else expect(button(question)).toHaveAttribute('aria-disabled', 'true');
}

function heldDrafts(): HTMLElement | null {
  return screen.queryByRole('region', { name: 'Held drafts' });
}

const NOT_KNOWN = 'It is not known whether this was sent.';

/** Pressed (accept, chosen by the owner), with the deadline past and no answer: the card is not known. Fake timers only. */
async function pressIntoNotKnown(answer: Promise<DecisionRuleResult> = new Promise(() => {})) {
  host.rule.mockReturnValueOnce(answer);
  choose();
  await press();
  await settle(() => { vi.advanceTimersByTime(RULING_ANSWER_MS); });
  expect(button()).toHaveAccessibleName('Read again');
}

beforeEach(() => {
  host = fakeDecisionsHost();
});

afterEach(() => {
  cleanup();
  applyDocument.mockReset();
  vi.useRealTimers();
});

describe('Issue #2439: no word is chosen when a card is first shown', () => {
  const option = (word: string, recommended: boolean) => ({ word, description: '', recommended });

  it.each([
    ['a decision', {}],
    ['an operational item', { kind: 'operational' as const }],
    ['a task with one word', { kind: 'task' as const, options: [option('done', true)] }],
    ['a task with several words', { kind: 'task' as const, options: [option('done', true), option('cannot', false)] }],
    ['information, its seen', { kind: 'information' as const, options: [option('seen', true)] }],
    ['a decision with one word, recommended', { options: [option('accept', true)] }],
  ])('not for %s', (_case, overrides) => {
    show(makeDocument('v1', makeItem('main-12', Q, overrides)));
    expect(checkedWord()).toBeUndefined();
    expect(button()).toHaveAccessibleName('Choose a word or type your answer');
    expectLive(false);
  });

  it('so a press on an untouched card sends nothing', async () => {
    show(makeDocument('v1', MERGE));
    await press();
    expect(host.rule).not.toHaveBeenCalled();
  });

  it('a word goes once the owner has pressed it', async () => {
    host.rule.mockResolvedValue({ kind: 'document', document: makeDocument('v2', ruledWith('rework')) });
    show(makeDocument('v1', MERGE));
    fireEvent.click(wordButton('rework'));
    expect(button()).toHaveAccessibleName('Send “rework”');
    await press();
    expect(host.rule).toHaveBeenCalledExactlyOnceWith({ id: 'main-12', fingerprint: 'fp-main-12', word: 'rework' });
  });
});

describe('an untouched card holds no draft', () => {
  const moved = () => ({ ...MERGE, options: [{ ...OPTIONS[0]!, recommended: false }, { ...OPTIONS[1]!, recommended: true }, OPTIONS[2]!] });

  it('sets no unsent marker and is not held when its item leaves', () => {
    show(makeDocument('v1', MERGE));
    expect(form()).not.toHaveAttribute('data-codev-unsent');
    pushDocument(makeDocument('v2'));
    expect(heldDrafts()).not.toBeInTheDocument();
  });

  it('chooses nothing when its recommendation moves', () => {
    show(makeDocument('v1', MERGE));
    pushDocument(makeDocument('v2', moved()));
    expect(checkedWord()).toBeUndefined();
    expect(button()).toHaveAccessibleName('Choose a word or type your answer');
  });

  it('a word pressed is the owner\'s: marked, and kept when the recommendation moves', () => {
    show(makeDocument('v1', MERGE));
    choose();
    expect(form()).toHaveAttribute('data-codev-unsent');
    pushDocument(makeDocument('v2', moved()));
    expect(checkedWord()).toBe('accept');
  });

  it('a keystroke makes a draft of the words alone, held as they are when its item leaves', () => {
    show(makeDocument('v1', MERGE));
    type('n');
    expect(form()).not.toHaveAttribute('data-codev-unsent');
    pushDocument(makeDocument('v2'));
    const held = screen.getByRole('article', { name: 'Held draft for main-12' });
    expect(held.querySelector('pre')?.textContent).toBe('n');
  });

  it('Issue #2443: a chosen word pressed again is taken back, with no Clear choice; no change of recommendation brings one back', () => {
    show(makeDocument('v1', MERGE));
    choose();
    expect(checkedWord()).toBe('accept');
    expect(within(card()).queryByRole('button', { name: 'Clear choice' })).not.toBeInTheDocument();
    choose();
    expect(checkedWord()).toBeUndefined();
    expect(wordButton('accept')).toHaveAttribute('aria-pressed', 'false');
    pushDocument(makeDocument('v2', moved()));
    expect(checkedWord()).toBeUndefined();
  });
});

describe('the send button', () => {
  it('reads Choose a word or type your answer with nothing, Send my own answer for words alone, Send “<word>” with a word', () => {
    show(makeDocument('v1', MERGE));
    expect(button()).toHaveAccessibleName('Choose a word or type your answer');
    expectLive(false);
    type('why a new tool?');
    expect(button()).toHaveAccessibleName('Send my own answer');
    expectLive(true);
    fireEvent.click(wordButton('hold'));
    expect(button()).toHaveAccessibleName('Send “hold”');
    fireEvent.click(wordButton('hold'));
    expect(button()).toHaveAccessibleName('Send my own answer');
  });

  it('reads Type your answer on an item that offers no words, then Send my own answer once the box holds text', () => {
    show(makeDocument('v1', makeItem('main-12', Q, { options: [] })));
    expect(button()).toHaveAccessibleName('Type your answer');
    expectLive(false);
    type('go ahead');
    expect(button()).toHaveAccessibleName('Send my own answer');
    expectLive(true);
  });

  it('sends the owner\'s words alone as the answer, no word with them', async () => {
    host.rule.mockResolvedValue({ kind: 'error', message: 'no' });
    show(makeDocument('v1', MERGE));
    type('  not this way  ');
    await press();
    expect(host.rule).toHaveBeenCalledExactlyOnceWith({ id: 'main-12', fingerprint: 'fp-main-12', word: undefined, comment: 'not this way' });
  });

  it('with nothing to send is focusable, and neither its click nor Ctrl+Enter in the box sends', async () => {
    show(makeDocument('v1', MERGE));
    button().focus();
    expect(button()).toHaveFocus();
    expect(button()).not.toBeDisabled();
    await press();
    fireEvent.keyDown(note(), { key: 'Enter', ctrlKey: true });
    expect(host.rule).not.toHaveBeenCalled();
  });

  it('Issue #2443: with nothing to send, a press puts the focus in the box, and sends nothing', async () => {
    show(makeDocument('v1', MERGE));
    button().focus();
    await press();
    expect(note()).toHaveFocus();
    expect(host.rule).not.toHaveBeenCalled();
    // A word taken back leaves nothing to send again: the press goes to the box once more.
    choose();
    choose();
    button().focus();
    await press();
    expect(note()).toHaveFocus();
    expect(host.rule).not.toHaveBeenCalled();
  });

  it('Issue #2443: on an item that lists no word, a press on Type your answer puts the focus in the box', async () => {
    show(makeDocument('v1', makeItem('main-12', Q, { options: [] })));
    button().focus();
    await press();
    expect(note()).toHaveFocus();
    expect(host.rule).not.toHaveBeenCalled();
  });
});

describe('nothing but the send button sends', () => {
  it('has no form around the words, and Enter or a click on a word sends nothing', () => {
    show(makeDocument('v1', MERGE));
    expect(wordButton('accept').closest('form')).toBeNull();
    expect(form().tagName).toBe('DIV');
    fireEvent.keyDown(wordButton('accept'), { key: 'Enter' });
    // A click on a word's meaning is a click on the word.
    fireEvent.click(wordButton('rework').querySelector('.decisions-option-desc')!);
    expect(host.rule).not.toHaveBeenCalled();
    expect(checkedWord()).toBe('rework');
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
  ])('sends with %s and Enter in the note', async (_key, modifier) => {
    host.rule.mockResolvedValue({ kind: 'error', message: 'no' });
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it');
    await act(async () => { fireEvent.keyDown(note(), { key: 'Enter', ...modifier }); });
    expect(host.rule).toHaveBeenCalledExactlyOnceWith({ id: 'main-12', fingerprint: 'fp-main-12', word: 'accept', comment: 'ship it' });
  });

  it('sends nothing with Enter alone, or with Ctrl and Enter during a composition', async () => {
    show(makeDocument('v1', MERGE));
    type('ship it');
    await act(async () => {
      fireEvent.keyDown(note(), { key: 'Enter' });
      fireEvent.keyDown(note(), { key: 'Enter', ctrlKey: true, isComposing: true });
      fireEvent.keyDown(note(), { key: 'Enter', ctrlKey: true, keyCode: 229 });
    });
    expect(host.rule).not.toHaveBeenCalled();
  });
});

describe('while a ruling is out', () => {
  it('reads Sending…, keeps the words and the note read-only and the focus where it was, and sends once', async () => {
    host.rule.mockReturnValue(new Promise(() => {}));
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it');
    wordButton('accept').focus();
    await press();

    expect(button()).toHaveTextContent('Sending…');
    expectLive(false);
    expectWordsInert(true);
    expect(note()).toHaveAttribute('readonly');
    expect(wordButton('accept')).toHaveFocus();
    expect(wordButton('accept')).toBeEnabled();

    await press();
    await act(async () => { fireEvent.keyDown(note(), { key: 'Enter', ctrlKey: true }); });
    expect(host.rule).toHaveBeenCalledOnce();
  });

  it('changes nothing for a press on another word or on the chosen one, or a key on the focused word', async () => {
    host.rule.mockReturnValue(new Promise(() => {}));
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    expectReadOnlyWords();
  });
});

/** The words and the note are read-only: nothing a person does to them changes the choice or the note. */
function expectReadOnlyWords(noteText = '') {
  expectWordsInert(true);
  fireEvent.click(wordButton('rework'));
  fireEvent.click(wordButton('hold').querySelector('.decisions-option-word')!);
  // The chosen word pressed again is not taken back while it is out.
  fireEvent.click(wordButton('accept'));
  fireEvent.keyDown(wordButton('accept'), { key: 'Enter' });
  fireEvent.keyDown(wordButton('accept'), { key: ' ' });
  fireEvent.change(note(), { target: { value: 'typed anyway' } });
  expect(checkedWord()).toBe('accept');
  expect(note()).toHaveValue(noteText);
}

describe('what comes back', () => {
  it('done: the card shows what was written and takes no word', async () => {
    host.rule.mockResolvedValue({ kind: 'document', document: makeDocument('v2', ruledWith('accept\n\nship it')) });
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it');
    await press();
    expect(card().querySelector('pre.decisions-ruling-text')?.textContent).toBe('accept\n\nship it');
    expect(wordsIn(card())).toHaveLength(0);
    expect(heldDrafts()).not.toBeInTheDocument();
  });

  it.each([
    ['refused', { kind: 'refused', code: 'item-changed', message: 'main-12 changed after you last saw it; nothing was written.' }],
    ['error', { kind: 'error', message: 'Not connected to Tower: the ruling was not sent.' }],
  ] as const)('%s: the reason in an alert, the choice and note kept, the button live', async (_kind, result) => {
    host.rule.mockResolvedValue(result);
    show(makeDocument('v1', MERGE));
    fireEvent.click(wordButton('rework'));
    type('the tests first');
    await press();
    expect(within(card()).getByRole('alert')).toHaveTextContent(result.message);
    expect(checkedWord()).toBe('rework');
    expect(note()).toHaveValue('the tests first');
    expect(note()).not.toHaveAttribute('readonly');
    expect(button()).toHaveAccessibleName('Send “rework”');
    expectLive(true);
  });

  it('not-known from the host: the card says so with the host\'s message, read-only, with Read again', async () => {
    host.rule.mockResolvedValue({ kind: 'not-known', message: 'Tower did not answer: Request timeout' });
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it');
    await press();
    const alert = within(card()).getByRole('alert');
    expect(alert).toHaveTextContent(new RegExp(`^${NOT_KNOWN.replace('.', '\\.')}\\s*Tower did not answer: Request timeout$`));
    expect(button()).toHaveAccessibleName('Read again');
    expectLive(true);
    expectWordsInert(true);
    expect(note()).toHaveAttribute('readonly');
    expect(note()).toHaveValue('ship it');
    expectReadOnlyWords('ship it');
  });

  it('a rule() that throws: not known, with the error\'s message', async () => {
    host.rule.mockRejectedValue(new Error('socket hang up'));
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    expect(within(card()).getByRole('alert')).toHaveTextContent(/^It is not known whether this was sent\.\s*socket hang up$/);
    expect(button()).toHaveAccessibleName('Read again');
  });

  it('a chosen word no longer offered: cleared and named, the note kept', () => {
    show(makeDocument('v1', MERGE));
    fireEvent.click(wordButton('rework'));
    type('my note');
    pushDocument(makeDocument('v2', { ...MERGE, options: [OPTIONS[0]!, OPTIONS[2]!] }));
    expect(checkedWord()).toBeUndefined();
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'The option rework you chose is no longer offered, so your choice was cleared. Your words are kept.',
    );
    expect(note()).toHaveValue('my note');
  });
});

describe('the deadline', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('makes a ruling with no answer not known after 30 seconds, with no message under the line', async () => {
    host.rule.mockReturnValue(new Promise(() => {}));
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    await settle(() => { vi.advanceTimersByTime(RULING_ANSWER_MS - 1); });
    expect(button()).toHaveTextContent('Sending…');
    await settle(() => { vi.advanceTimersByTime(1); });
    expect(within(card()).getByRole('alert')).toHaveTextContent(new RegExp(`^${NOT_KNOWN.replace('.', '\\.')}$`));
    expect(button()).toHaveAccessibleName('Read again');
    expect(host.rule).toHaveBeenCalledOnce();
  });

  it('#2244: does not count a question sent first against the 30 seconds', async () => {
    const asked = deferred<DecisionRulingResult>();
    const asking = { ...host, ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>(() => asked.promise) };
    host.rule.mockReturnValue(new Promise(() => {}));
    const item = { ...MERGE, questionTo: 'main' };
    // Issue #2439: a card that takes a word has no question box, so the question to go first is one held
    // for it: typed while it took no word, held as it left the file, and the item back.
    show(makeDocument('v1', { ...item, writable: false, problems: ['your-word-missing'] }), asking);
    fireEvent.change(within(card()).getByRole('textbox', { name: 'Ask main' }), { target: { value: 'Why?' } });
    pushDocument(makeDocument('v1b'));
    pushDocument(makeDocument('v1c', item));
    choose();
    await press();
    await settle(() => { vi.advanceTimersByTime(RULING_ANSWER_MS * 2); });
    expect(host.rule).not.toHaveBeenCalled();
    expect(button()).toHaveTextContent('Sending…');

    await settle(() => { asked.resolve({ kind: 'document', document: makeDocument('v2', item) }); });
    expect(host.rule).toHaveBeenCalledOnce();
    await settle(() => { vi.advanceTimersByTime(RULING_ANSWER_MS - 1); });
    expect(button()).toHaveTextContent('Sending…');
    await settle(() => { vi.advanceTimersByTime(1); });
    expect(button()).toHaveAccessibleName('Read again');
  });
});

describe('an answer that comes after the deadline', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('a document finishes the card', async () => {
    const answer = deferred<DecisionRuleResult>();
    show(makeDocument('v1', MERGE));
    await pressIntoNotKnown(answer.promise);
    const ruled = makeDocument('v2', ruledWith('accept'));
    await settle(() => { answer.resolve({ kind: 'document', document: ruled }); });
    expect(applyDocument).toHaveBeenCalledExactlyOnceWith(ruled);
    expect(card().querySelector('pre.decisions-ruling-text')?.textContent).toBe('accept');
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a refusal makes the card live again with the reason', async () => {
    const answer = deferred<DecisionRuleResult>();
    show(makeDocument('v1', MERGE));
    type('ship it');
    await pressIntoNotKnown(answer.promise);
    await settle(() => { answer.resolve({ kind: 'refused', code: 'item-changed', message: 'changed; nothing was written' }); });
    expect(within(card()).getByRole('alert')).toHaveTextContent('changed; nothing was written');
    expect(button()).toHaveAccessibleName('Send “accept”');
    expectLive(true);
    expect(note()).toHaveValue('ship it');
    expect(note()).not.toHaveAttribute('readonly');
  });

  it('a not-known changes nothing', async () => {
    const answer = deferred<DecisionRuleResult>();
    show(makeDocument('v1', MERGE));
    await pressIntoNotKnown(answer.promise);
    await settle(() => { answer.resolve({ kind: 'not-known', message: 'late and unreadable' }); });
    expect(within(card()).getByRole('alert')).toHaveTextContent(new RegExp(`^${NOT_KNOWN.replace('.', '\\.')}$`));
    expect(button()).toHaveAccessibleName('Read again');
  });

  it('is dropped while a Read again is out', async () => {
    const answer = deferred<DecisionRuleResult>();
    const read = deferred<DecisionsFetchResult>();
    host.read.mockReturnValueOnce(read.promise);
    show(makeDocument('v1', MERGE));
    await pressIntoNotKnown(answer.promise);
    await press();
    await settle(() => { answer.resolve({ kind: 'document', document: makeDocument('v2', ruledWith('accept')) }); });
    expect(applyDocument).not.toHaveBeenCalled();
    expect(button()).toHaveAccessibleName('Read again');

    await settle(() => { read.resolve({ kind: 'document', document: makeDocument('v3', MERGE) }); });
    expect(button()).toHaveAccessibleName('Send “accept”');
  });

  it('is dropped once a Read again has made the card live', async () => {
    const answer = deferred<DecisionRuleResult>();
    host.read.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', MERGE) });
    show(makeDocument('v1', MERGE));
    await pressIntoNotKnown(answer.promise);
    await press();
    expect(button()).toHaveAccessibleName('Send “accept”');
    await settle(() => { answer.resolve({ kind: 'refused', code: 'item-changed', message: 'late refusal' }); });
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
    expectLive(true);
  });

  it('is dropped while a later press is out, which keeps its own answer', async () => {
    const first = deferred<DecisionRuleResult>();
    const second = deferred<DecisionRuleResult>();
    host.read.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', MERGE) });
    show(makeDocument('v1', MERGE));
    await pressIntoNotKnown(first.promise);
    await press();
    host.rule.mockReturnValueOnce(second.promise);
    await press();
    expect(button()).toHaveTextContent('Sending…');

    // Read again's read went to the view; nothing after it has.
    applyDocument.mockClear();

    await settle(() => { first.resolve({ kind: 'document', document: makeDocument('v3', ruledWith('accept')) }); });
    expect(applyDocument).not.toHaveBeenCalled();
    expect(button()).toHaveTextContent('Sending…');

    const ruled = makeDocument('v4', ruledWith('accept'));
    await settle(() => { second.resolve({ kind: 'document', document: ruled }); });
    expect(applyDocument).toHaveBeenCalledExactlyOnceWith(ruled);
    expect(host.rule).toHaveBeenCalledTimes(2);
  });
});

describe('Read again', () => {
  beforeEach(() => {
    host.rule.mockResolvedValue({ kind: 'not-known', message: 'no answer' });
  });

  it('reads and never rules, and is aria-disabled while its read is out', async () => {
    const read = deferred<DecisionsFetchResult>();
    host.read.mockReturnValueOnce(read.promise);
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    await press();
    expect(host.read).toHaveBeenCalledOnce();
    expect(host.rule).toHaveBeenCalledOnce();
    expect(button()).toHaveAccessibleName('Read again');
    expectLive(false);
    expectWordsInert(true);
    await press();
    expect(host.read).toHaveBeenCalledOnce();
    await settle(() => { read.resolve({ kind: 'document', document: makeDocument('v2', MERGE) }); });
    expect(host.rule).toHaveBeenCalledOnce();
  });

  it('makes a card whose item is still open live again, with the choice and note as they were', async () => {
    const open = makeDocument('v2', MERGE);
    host.read.mockResolvedValueOnce({ kind: 'document', document: open });
    show(makeDocument('v1', MERGE));
    fireEvent.click(wordButton('rework'));
    type('the tests first');
    await press();
    await press();
    expect(applyDocument).toHaveBeenCalledExactlyOnceWith(open);
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
    expect(checkedWord()).toBe('rework');
    expect(note()).toHaveValue('the tests first');
    expect(note()).not.toHaveAttribute('readonly');
    expectWordsInert(false);
    expect(button()).toHaveAccessibleName('Send “rework”');
    expectLive(true);
    expect(host.rule).toHaveBeenCalledOnce();
  });

  it('clears and names a word the open item no longer offers', async () => {
    host.read.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', { ...MERGE, options: [OPTIONS[0]!, OPTIONS[2]!] }) });
    show(makeDocument('v1', MERGE));
    fireEvent.click(wordButton('rework'));
    type('kept');
    await press();
    await press();
    expect(checkedWord()).toBeUndefined();
    expect(within(card()).getByRole('status')).toHaveTextContent('Your words are kept.');
    expect(note()).toHaveValue('kept');
  });

  it('finishes a card whose item was ruled with exactly what was sent, line endings aside', async () => {
    host.read.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', ruledWith('accept\r\n\r\nship it\r\nafter CI')) });
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it\nafter CI');
    await press();
    await press();
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
    expect(card().querySelector('pre.decisions-ruling-text')).not.toBeNull();
    expect(heldDrafts()).not.toBeInTheDocument();
  });

  it.each([
    ['ruled otherwise', makeDocument('v2', ruledWith('rework')), 'Text has been written under main-12 since you started this draft'],
    ['gone', makeDocument('v2'), 'main-12 is no longer under ## Open'],
    ['duplicated', makeDocument('v2',
      { ...MERGE, problems: ['duplicate-id'], writable: false },
      { ...MERGE, question: 'Another main-12', problems: ['duplicate-id'], writable: false }), 'Another open item now has the id main-12'],
  ])('holds the draft at the top when the item is %s', async (_case, doc, reason) => {
    host.read.mockResolvedValueOnce({ kind: 'document', document: doc });
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it');
    await press();
    await press();
    const held = screen.getByRole('article', { name: 'Held draft for main-12' });
    expect(within(held).getByRole('note')).toHaveTextContent(reason);
    expect(held.querySelector('pre')?.textContent).toBe('accept\n\nship it');
  });

  it.each([
    ['error', { kind: 'error', message: 'Could not reach Tower: Failed to fetch' }],
    ['not-found', { kind: 'not-found', message: 'There is no decisions file at codev/state/pending-decisions.md.' }],
  ] as const)('leaves the card not known when the read answers %s, with its message, and Read again live', async (_kind, result) => {
    host.read.mockResolvedValueOnce(result);
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    await press();
    const alert = within(card()).getByRole('alert');
    expect(alert).toHaveTextContent(NOT_KNOWN);
    expect(alert).toHaveTextContent('no answer');
    expect(alert).toHaveTextContent(result.message);
    expect(button()).toHaveAccessibleName('Read again');
    expectLive(true);
    expect(applyDocument).not.toHaveBeenCalled();
  });

  it('leaves the card not known when read() throws, saying so', async () => {
    host.read.mockRejectedValueOnce(new Error('boom'));
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    await press();
    expect(within(card()).getByRole('alert')).toHaveTextContent('The decisions could not be read: boom');
    expectLive(true);
  });
});

describe('a poll, while a card is not known', () => {
  beforeEach(() => {
    host.rule.mockResolvedValue({ kind: 'not-known', message: '' });
  });

  it('never makes it live while its item is still open', async () => {
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    pushDocument(makeDocument('v2', { ...MERGE, bodyMarkdown: 'changed', fingerprint: 'fp-v2' }));
    expect(button()).toHaveAccessibleName('Read again');
    expect(within(card()).getByRole('alert')).toHaveTextContent(NOT_KNOWN);
  });

  it('finishes it when the item is ruled with exactly what was sent', async () => {
    show(makeDocument('v1', MERGE));
    choose();
    type('ship it');
    await press();
    pushDocument(makeDocument('v2', ruledWith('accept\n\nship it')));
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
    expect(heldDrafts()).not.toBeInTheDocument();
    // Its draft is gone: an item with the same id that opens later starts afresh, and can be sent.
    pushDocument(makeDocument('v3', MERGE));
    expect(note()).toHaveValue('');
    expect(checkedWord()).toBeUndefined();
    expect(button()).toHaveAccessibleName('Choose a word or type your answer');
  });

  it('holds its draft when the item is ruled otherwise, and a later item with the same id can be sent', async () => {
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    pushDocument(makeDocument('v2', ruledWith('hold')));
    expect(screen.getByRole('article', { name: 'Held draft for main-12' }).querySelector('pre')?.textContent).toBe('accept');
    pushDocument(makeDocument('v3', MERGE));
    host.rule.mockResolvedValueOnce({ kind: 'error', message: 'sent again' });
    choose();
    await press();
    expect(host.rule).toHaveBeenCalledTimes(2);
  });
});

describe('a host that answers only today\'s kinds', () => {
  it('shows its error under the words with the button live, as before', async () => {
    const rule = vi.fn<(request: DecisionsRuleRequest) => Promise<DecisionRulingResult>>(async () => ({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' }));
    const todays = { ...fakeDecisionsHost(), rule } satisfies DecisionsViewHost;
    show(makeDocument('v1', MERGE), todays);
    choose();
    expect(button()).toHaveAccessibleName('Send “accept”');
    await press();
    expect(within(card()).getByRole('alert')).toHaveTextContent('Could not reach Tower: Failed to fetch');
    expect(within(card()).getByRole('alert')).not.toHaveTextContent(NOT_KNOWN);
    expectLive(true);
    expect(note()).not.toHaveAttribute('readonly');
  });
});

describe('the store: one request for one press, whoever calls it', () => {
  let store: RulingStore;
  function Store({ doc, storeHost }: { doc: DecisionsDocument; storeHost: DecisionsViewHost }) {
    store = useRulingState(doc, null, storeHost, () => {});
    return null;
  }
  const draft = { question: Q, word: 'accept', comment: '' };

  it('ignores a second press while the first is out, even in the same tick', async () => {
    host.rule.mockReturnValue(new Promise(() => {}));
    render(<Store doc={makeDocument('v1', MERGE)} storeHost={host} />);
    await act(async () => {
      store.handlers.onSubmit(MERGE, draft);
      store.handlers.onSubmit(MERGE, draft);
    });
    await act(async () => { store.handlers.onSubmit(MERGE, draft); });
    expect(host.rule).toHaveBeenCalledOnce();
  });

  it('ignores a press while the outcome is not known, until a Read again makes the card live', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'not-known', message: '' });
    host.read.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', MERGE) });
    render(<Store doc={makeDocument('v1', MERGE)} storeHost={host} />);
    await act(async () => { store.handlers.onSubmit(MERGE, draft); });
    expect(store.ruling.notKnown.has('main-12')).toBe(true);
    await act(async () => { store.handlers.onSubmit(MERGE, draft); });
    expect(host.rule).toHaveBeenCalledOnce();

    await act(async () => { store.handlers.onReadAgain(MERGE); });
    expect(store.ruling.notKnown.has('main-12')).toBe(false);
    host.rule.mockResolvedValueOnce({ kind: 'error', message: 'no' });
    await act(async () => { store.handlers.onSubmit(MERGE, draft); });
    expect(host.rule).toHaveBeenCalledTimes(2);
  });

  it('clears its deadlines when it goes, so none fires after', async () => {
    vi.useFakeTimers();
    host.rule.mockReturnValue(new Promise(() => {}));
    const { unmount } = render(<Store doc={makeDocument('v1', MERGE)} storeHost={host} />);
    await act(async () => { store.handlers.onSubmit(MERGE, draft); });
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('after a ruling is done', () => {
  const RENAME = makeItem('main-13', 'Rename the flag?');
  const DROP = makeItem('main-14', 'Drop the old route?');
  /** `item` as Tower shows it once ruled with `text`. */
  const ruled = (item: DecisionItem, text: string): DecisionItem => ({ ...item, currentRuling: text, writable: false, fingerprint: `${item.fingerprint}-ruled` });

  /** The view's done line: a polite status, outside every card. */
  function doneStatus(): HTMLElement {
    const status = document.querySelector<HTMLElement>('.decisions-done');
    if (!status) throw new Error('no done line');
    expect(status).toHaveAttribute('role', 'status');
    expect(status.closest('article')).toBeNull();
    return status;
  }

  function blurAll() {
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
  }

  it('has its status region there, empty, before any ruling', () => {
    show(makeDocument('v1', MERGE));
    expect(doneStatus()).toBeEmptyDOMElement();
  });

  it('says what went and how many still wait, requests waiting on the owner counted', async () => {
    const requests = { to: 'main', workspaceName: 'codev', open: [
      { id: 'request.4e5f6a7b', qa: [], waitingOn: 'owner' as const },
      { id: 'request.0a1b2c3d', qa: [], waitingOn: 'architect' as const },
    ] };
    host.rule.mockResolvedValueOnce({ kind: 'document', document: { ...makeDocument('v2', ruled(MERGE, 'accept'), RENAME), requests } });
    show({ ...makeDocument('v1', MERGE, RENAME), requests });
    choose();
    await press();
    expect(doneStatus()).toHaveTextContent(/^Sent "accept"\. 2 wait on you\.$/);
  });

  it('says the owner\'s own answer, and that nothing else waits', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', ruled(MERGE, 'later')) });
    show(makeDocument('v1', MERGE));
    type('later');
    await press();
    expect(doneStatus()).toHaveTextContent(/^Sent your own answer\. Nothing else waits on you\.$/);
  });

  it('says the same words again as a new line', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', ruled(MERGE, 'accept'), RENAME, DROP) });
    show(makeDocument('v1', MERGE, RENAME, DROP));
    choose();
    await press();
    const first = doneStatus().firstElementChild;
    expect(first).toHaveTextContent('Sent "accept". 2 wait on you.');
    const LATER = makeItem('main-15', 'Bump the version?');
    pushDocument(makeDocument('v3', ruled(MERGE, 'accept'), RENAME, DROP, LATER));
    host.rule.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v4', ruled(MERGE, 'accept'), ruled(RENAME, 'accept'), DROP, LATER) });
    choose('accept', RENAME.question);
    await press(RENAME.question);
    expect(doneStatus().firstElementChild).not.toBe(first);
    expect(doneStatus()).toHaveTextContent(/^Sent "accept"\. 2 wait on you\.$/);
  });

  it('moves the focus from the send button to the next card that takes a word, in the order shown', async () => {
    // Shown by kind: the task first, then the two decisions in the file's order.
    const TASK = makeItem('main-20', 'Rotate the key?', { kind: 'task', options: [{ word: 'done', description: '', recommended: true }] });
    host.rule.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', ruled(MERGE, 'accept'), TASK, RENAME) });
    show(makeDocument('v1', MERGE, TASK, RENAME));
    choose();
    button().focus();
    await press();
    expect(document.activeElement).toBe(card(RENAME.question));
  });

  it('moves the focus from nowhere, to the nearest card before when none after takes a word', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', MERGE, ruled(RENAME, 'accept'), ruled(DROP, 'hold')) });
    show(makeDocument('v1', MERGE, RENAME, ruled(DROP, 'hold')));
    choose('accept', RENAME.question);
    blurAll();
    await press(RENAME.question);
    expect(document.activeElement).toBe(card(Q));
  });

  it('leaves the focus where it is when it is in another card\'s note', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'not-known', message: '' });
    show(makeDocument('v1', MERGE, RENAME));
    choose();
    await press();
    note(RENAME.question).focus();
    pushDocument(makeDocument('v2', ruled(MERGE, 'accept'), RENAME));
    expect(doneStatus()).toHaveTextContent('Sent "accept". 1 waits on you.');
    expect(document.activeElement).toBe(note(RENAME.question));
  });

  it('keeps the focus on the last card, never on a stuck card\'s Open', async () => {
    const stuck = {
      id: 'stuck.architect.main', kind: 'architect' as const, agent: 'main', cause: 'screen' as const, since: '2026-12-17T08:00:00.000Z',
      why: 'Waiting at a dialog.', action: 'Answer it in its terminal.', heldMessages: 0, tabId: 'architect', terminalId: 'term-main', harness: 'claude' as const,
    };
    const stuckHost = { ...host, openSession: vi.fn() };
    host.rule.mockResolvedValueOnce({ kind: 'document', document: { ...makeDocument('v2', ruled(MERGE, 'accept')), stuck: [stuck] } });
    show({ ...makeDocument('v1', MERGE), stuck: [stuck] }, stuckHost);
    expect(screen.getByRole('button', { name: 'Open main' })).toBeInTheDocument();
    choose();
    button().focus();
    await press();
    expect(document.activeElement).toBe(card(Q));
  });

  it('says a ruling a poll finishes once, and moves the focus from its Read again', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'not-known', message: '' });
    show(makeDocument('v1', MERGE, RENAME));
    choose();
    await press();
    button().focus();
    expect(button()).toHaveAccessibleName('Read again');
    pushDocument(makeDocument('v2', ruled(MERGE, 'accept'), RENAME));
    const said = doneStatus().firstElementChild;
    expect(said).toHaveTextContent(/^Sent "accept"\. 1 waits on you\.$/);
    expect(document.activeElement).toBe(card(RENAME.question));
    pushDocument(makeDocument('v3', ruled(MERGE, 'accept'), { ...RENAME, bodyMarkdown: 'changed' }));
    expect(doneStatus().firstElementChild).toBe(said);
    expect(doneStatus().children).toHaveLength(1);
  });

  it('says two rulings one poll finishes in one line, each sent, then the count once', async () => {
    host.rule.mockResolvedValue({ kind: 'not-known', message: '' });
    show(makeDocument('v1', MERGE, RENAME, DROP));
    choose();
    await press();
    fireEvent.click(wordButton('rework', RENAME.question));
    await press(RENAME.question);
    pushDocument(makeDocument('v2', ruled(MERGE, 'accept'), ruled(RENAME, 'rework'), DROP));
    expect(doneStatus()).toHaveTextContent(/^Sent "accept"\. Sent "rework"\. 1 waits on you\.$/);
  });

  it('says a ruling a pressed Read again finds done', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'not-known', message: '' });
    host.read.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', ruled(MERGE, 'accept')) });
    show(makeDocument('v1', MERGE));
    choose();
    await press();
    await press();
    expect(host.read).toHaveBeenCalledOnce();
    expect(doneStatus()).toHaveTextContent(/^Sent "accept"\. Nothing else waits on you\.$/);
  });

  it('says a ruling whose answer came after the deadline', async () => {
    vi.useFakeTimers();
    const answer = deferred<DecisionRuleResult>();
    show(makeDocument('v1', MERGE, RENAME));
    await pressIntoNotKnown(answer.promise);
    expect(doneStatus()).toBeEmptyDOMElement();
    await settle(() => answer.resolve({ kind: 'document', document: makeDocument('v2', ruled(MERGE, 'accept'), RENAME) }));
    expect(doneStatus()).toHaveTextContent(/^Sent "accept"\. 1 waits on you\.$/);
  });
});

describe('the store tells its page each ruling done, once', () => {
  let store: RulingStore;
  const told: string[][] = [];
  function Store({ doc, storeHost }: { doc: DecisionsDocument; storeHost: DecisionsViewHost }) {
    const onRulingDone = useCallback((done: readonly { id: string; word?: string }[]) => {
      told.push(done.map(entry => `${entry.id}:${entry.word ?? ''}`));
    }, []);
    store = useRulingState(doc, null, storeHost, () => {}, undefined, { onRulingDone });
    return null;
  }
  beforeEach(() => { told.length = 0; });

  it('for the rule\'s document, and drops it once told', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'document', document: makeDocument('v2', ruledWith('accept')) });
    const { rerender } = render(<Store doc={makeDocument('v1', MERGE)} storeHost={host} />);
    await act(async () => { store.handlers.onSubmit(MERGE, { question: Q, word: 'accept', comment: '' }); });
    expect(told).toEqual([['main-12:accept']]);
    expect(store.ruling.done).toEqual([]);
    rerender(<Store doc={makeDocument('v2', ruledWith('accept'))} storeHost={host} />);
    expect(told).toHaveLength(1);
  });

  it('for a poll that finishes two at once, in one call, in the order pressed', async () => {
    host.rule.mockResolvedValue({ kind: 'not-known', message: '' });
    const OTHER = makeItem('main-13', 'Rename the flag?');
    const { rerender } = render(<Store doc={makeDocument('v1', MERGE, OTHER)} storeHost={host} />);
    await act(async () => { store.handlers.onSubmit(OTHER, { question: OTHER.question, comment: 'a note' }); });
    await act(async () => { store.handlers.onSubmit(MERGE, { question: Q, word: 'accept', comment: '' }); });
    rerender(<Store doc={makeDocument('v2', ruledWith('accept'), { ...OTHER, currentRuling: 'a note', writable: false })} storeHost={host} />);
    expect(told).toEqual([['main-13:', 'main-12:accept']]);
  });

  it('never for a ruling that was held, refused or is still not known', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'refused', code: 'item-changed', message: 'no' });
    const { rerender } = render(<Store doc={makeDocument('v1', MERGE)} storeHost={host} />);
    await act(async () => { store.handlers.onSubmit(MERGE, { question: Q, word: 'accept', comment: '' }); });
    host.rule.mockResolvedValueOnce({ kind: 'not-known', message: '' });
    await act(async () => { store.handlers.onSubmit(MERGE, { question: Q, word: 'accept', comment: '' }); });
    rerender(<Store doc={makeDocument('v2', { ...MERGE, bodyMarkdown: 'changed' })} storeHost={host} />);
    rerender(<Store doc={makeDocument('v3', ruledWith('hold'))} storeHost={host} />);
    expect(store.ruling.held).toHaveLength(1);
    expect(told).toEqual([]);
  });
});

describe('the store\'s unsent items', () => {
  let store: RulingStore;
  function Store({ doc }: { doc: DecisionsDocument }) {
    store = useRulingState(doc, null, host, () => {});
    return null;
  }
  const doc = makeDocument('v1', MERGE);

  it('hold none for an untouched card, or a draft with no text', () => {
    render(<Store doc={doc} />);
    expect(store.unsent.size).toBe(0);
    act(() => { store.handlers.onEdit(MERGE, { word: undefined }); });
    expect(store.ruling.drafts.has('main-12')).toBe(true);
    expect(store.unsent.size).toBe(0);
  });

  it('hold the owner\'s word or note, the same set while it holds, and not while it is sending or not known', async () => {
    render(<Store doc={doc} />);
    act(() => { store.handlers.onEdit(MERGE, { comment: 'n' }); });
    const unsent = store.unsent;
    expect([...unsent]).toEqual(['main-12']);
    act(() => { store.handlers.onEdit(MERGE, { comment: 'no' }); });
    expect(store.unsent).toBe(unsent);

    const answer = deferred<DecisionRuleResult>();
    host.rule.mockReturnValueOnce(answer.promise);
    await act(async () => { store.handlers.onSubmit(MERGE, store.ruling.drafts.get('main-12')!); });
    expect(store.unsent.size).toBe(0);
    await settle(() => answer.resolve({ kind: 'not-known', message: '' }));
    expect(store.ruling.notKnown.has('main-12')).toBe(true);
    expect(store.unsent.size).toBe(0);
  });

  it('hold a draft refused, which is still unsent', async () => {
    host.rule.mockResolvedValueOnce({ kind: 'refused', code: 'item-changed', message: 'no' });
    render(<Store doc={doc} />);
    act(() => { store.handlers.onEdit(MERGE, { word: 'rework' }); });
    await act(async () => { store.handlers.onSubmit(MERGE, store.ruling.drafts.get('main-12')!); });
    expect([...store.unsent]).toEqual(['main-12']);
  });
});
