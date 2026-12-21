/**
 * Spec 2269: the owner's requests to the workspace's main architect, in the Attention view: the form,
 * the Requests group and its count, a reply and Done, refusals and a retry's press id, a reply held when
 * its request leaves, a host without the new actions, and a Tower that sends no requests. Spec 2299:
 * Track, the Tracking group, and a request's return from it.
 *
 * The polling hook is replaced by a stateful fake, as in DecisionsView.ask.test.tsx, so a test can push
 * the document a poll would bring. The thread's own drawing is Thread.tsx's (Issue #2268, tested with
 * it); here only that a request's thread folds and shows the pending word as an item's does.
 */
import { useCallback, useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import type { DecisionItem, DecisionQaEntry, DecisionRequest, DecisionRequests, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';
import type { DecisionRequestResult, DecisionsViewHost } from '../host.js';

let initialState: DecisionsState = { status: 'loading' };
let pushState: (state: DecisionsState) => void = () => { throw new Error('DecisionsView is not rendered'); };
const applied: DecisionRequests[] = [];

vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: () => {
    const [state, setState] = useState<DecisionsState>(initialState);
    pushState = setState;
    const applyDocument = useCallback((document: DecisionsDocument) => setState({ status: 'ready', document }), []);
    const applyRequests = useCallback((requests: DecisionRequests) => {
      applied.push(requests);
      setState(prev => (prev.status === 'ready' ? { status: 'ready', document: { ...prev.document, requests } } : prev));
    }, []);
    return { state, applyDocument, applyRequests };
  },
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { pendingWord } from '../components/decisions/Thread.js';
import { reconcile } from '../components/decisions/rulingState.js';
import type { RulingState } from '../components/decisions/rulingState.js';
import { fakeDecisionsHost, fakeRequestsHost } from './fakeHost.js';

let host = fakeRequestsHost();

const at = (hhmm: string) => `2026-12-11T${hhmm}:00.000Z`;
function asked(number: number, markdown: string, overrides: Partial<Extract<DecisionQaEntry, { kind: 'asked' }>> = {}): DecisionQaEntry {
  return { kind: 'asked', number, markdown, time: '2026-12-11 10:05 UTC', instant: at('10:05'), to: 'main', answered: false, delivery: 'delivered', ...overrides };
}
function answer(number: number, markdown: string): DecisionQaEntry {
  return { kind: 'answer', name: 'main', number, markdown, time: '2026-12-11 10:12 UTC', instant: at('10:12') };
}

/** A request main is answering: its one question unanswered. */
const PENDING: DecisionRequest = { id: 'request.0a1b2c3d', qa: [asked(1, 'Rebuild the docs index\nand tell me when it is done.')], waitingOn: 'architect' };
/** The same once main has answered it. */
const rebuilt = (): DecisionRequest => ({ ...PENDING, qa: [{ ...PENDING.qa[0], answered: true } as DecisionQaEntry, answer(1, 'Rebuilt.')], waitingOn: 'owner' });
/** A request whose last word is main's. */
const ANSWERED: DecisionRequest = {
  id: 'request.4e5f6a7b',
  qa: [asked(1, 'Which port does the trial Tower use?', { answered: true }), answer(1, 'Port 4300. Shall I start it?')],
  waitingOn: 'owner',
};

const ITEM: DecisionItem = {
  id: 'main-1',
  stamp: null,
  question: 'Ship it?',
  bodyMarkdown: '',
  options: [{ word: 'ship', description: 'ship it', recommended: true }],
  currentRuling: '',
  qa: [],
  questionTo: 'main',
  fingerprint: 'fp-main-1',
  problems: [],
  writable: true,
};

function requestsOf(open: DecisionRequest[], to: string | null = 'main'): DecisionRequests {
  return { to, workspaceName: 'codev', open };
}

function documentOf(items: DecisionItem[], requests: DecisionRequests | undefined): DecisionsDocument {
  return {
    path: 'codev/state/pending-decisions.md',
    version: JSON.stringify([items, requests]),
    items,
    ruledMarkdown: '',
    problems: [],
    ...(requests && { requests }),
  };
}

function show(requests: DecisionRequests | undefined, items: DecisionItem[] = [], shownHost: DecisionsViewHost = host) {
  initialState = { status: 'ready', document: documentOf(items, requests) };
  return render(<DecisionsView host={shownHost} isActive />);
}

function push(requests: DecisionRequests | undefined, items: DecisionItem[] = []) {
  act(() => pushState({ status: 'ready', document: documentOf(items, requests) }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

const success = (id: string, open: DecisionRequest[]): DecisionRequestResult => ({ kind: 'requests', id, requests: requestsOf(open) });

/** The form's label, as jsdom names it (it spaces the workspace's name, which sits in a span of its own). */
const FORM_NAME = /^Ask codev ?'s main architect$/;
const formBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: FORM_NAME });
const typeRequest = (text: string) => fireEvent.change(formBox(), { target: { value: text } });
const form = () => formBox().closest('form')!;
const sendButton = () => within(form()).getByRole<HTMLButtonElement>('button');
const pressSend = () => act(async () => { fireEvent.click(within(form()).getByRole('button')); });

const group = () => screen.getByRole('group', { name: 'Requests' });
const responding = () => screen.getByRole('group', { name: 'Responding' });
const heading = (of: HTMLElement) => within(of).getAllByRole('heading')[0];
/** The top line: the view's title and its counts. */
const topLine = () => screen.getByRole('heading', { name: 'Attention' }).parentElement;
const card = (title: string) => screen.getByRole('article', { name: title });
const replyBox = (title: string) => within(card(title)).getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask main' });
const typeReply = (title: string, text: string) => fireEvent.change(replyBox(title), { target: { value: text } });
const replyButton = (title: string) => within(replyBox(title).closest('form')!).getByRole<HTMLButtonElement>('button');
const pressReply = (title: string) => act(async () => { fireEvent.click(replyButton(title)); });
const doneButton = (title: string) => within(card(title)).getByRole<HTMLButtonElement>('button', { name: /^(Done|Ending…)$/ });
const pressDone = (title: string) => act(async () => { fireEvent.click(doneButton(title)); });

const PENDING_TITLE = 'Rebuild the docs index';
const ANSWERED_TITLE = 'Which port does the trial Tower use?';

beforeEach(() => {
  host = fakeRequestsHost();
  applied.length = 0;
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-11T12:00:00Z') });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the request form', () => {
  it('is one box and one Send, labelled for the workspace\'s main, with the no-secrets line under the box', () => {
    show(requestsOf([]));
    expect(formBox()).toHaveAttribute('placeholder', 'Your request');
    expect(within(form()).getAllByRole('button')).toHaveLength(1);
    expect(within(form()).getAllByRole('textbox')).toHaveLength(1);
    const noSecrets = within(form()).getByText('Do not type a password or key here.');
    expect(formBox().compareDocumentPosition(noSecrets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sendButton()).toBeDisabled();
  });

  it('sends the words, trimmed, as a new request with a press id of its own; clears; and the request appears', async () => {
    const made: DecisionRequest = { id: 'request.99aa88bb', qa: [asked(1, 'Tidy the backlog.')], waitingOn: 'architect' };
    host.sendRequest.mockResolvedValueOnce(success(made.id, [made]));
    show(requestsOf([]));
    typeRequest('  Tidy the backlog.\n');
    await pressSend();

    expect(host.sendRequest).toHaveBeenCalledExactlyOnceWith({ text: 'Tidy the backlog.', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(formBox()).toHaveValue('');
    expect(applied).toEqual([requestsOf([made])]);
    expect(card('Tidy the backlog.')).toBeInTheDocument();
  });

  it('is read-only while its press is in flight', async () => {
    const reply = deferred<DecisionRequestResult>();
    host.sendRequest.mockReturnValueOnce(reply.promise);
    show(requestsOf([]));
    typeRequest('Tidy the backlog.');
    await pressSend();
    expect(formBox()).toHaveAttribute('readonly');
    expect(within(form()).getByRole('button')).toHaveTextContent('Sending…');
    expect(within(form()).getByRole('button')).toBeDisabled();
    await act(async () => reply.resolve(success('request.99aa88bb', [])));
    expect(formBox()).not.toHaveAttribute('readonly');
  });

  it('keeps the words with the reason on a refusal, and a retry sends the same press id', async () => {
    host.sendRequest
      .mockResolvedValueOnce({ kind: 'refused', code: 'workspace-stopped', message: 'codev is not running, and this request was not sent. Start it, then send it again.' })
      .mockResolvedValueOnce(success('request.99aa88bb', []));
    show(requestsOf([]));
    typeRequest('Tidy the backlog.');
    await pressSend();
    expect(within(form()).getByRole('alert')).toHaveTextContent('this request was not sent');
    expect(formBox()).toHaveValue('Tidy the backlog.');

    await pressSend();
    const [first, second] = host.sendRequest.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
    expect(formBox()).toHaveValue('');
    expect(within(form()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('makes a new press id when the words change, and says so when the host throws', async () => {
    host.sendRequest
      .mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' })
      .mockRejectedValueOnce(new Error('boom'));
    show(requestsOf([]));
    typeRequest('Tidy the backlog.');
    await pressSend();
    typeRequest('Tidy the backlog, please.');
    await pressSend();
    const [first, second] = host.sendRequest.mock.calls.map(([body]) => body);
    expect(second.requestId).not.toBe(first.requestId);
    expect(within(form()).getByRole('alert')).toHaveTextContent('The request could not be sent: boom');
    expect(formBox()).toHaveValue('Tidy the backlog, please.');
  });

  it('is one line saying so where the workspace has no main', () => {
    show(requestsOf([PENDING], null));
    expect(screen.queryByRole('textbox', { name: FORM_NAME })).not.toBeInTheDocument();
    expect(screen.getAllByText('main is not an architect in this workspace, so there is nobody to ask.').length).toBeGreaterThan(0);
    // Its requests still show, and can be ended, but not replied to.
    expect(within(card(PENDING_TITLE)).queryByRole('textbox')).not.toBeInTheDocument();
    expect(doneButton(PENDING_TITLE)).toBeInTheDocument();
  });
});

describe('the Requests group', () => {
  it('sits under the form and above the kind groups, oldest first; the requests being answered come after everything that waits (Issue #2295)', () => {
    const later: DecisionRequest = { id: 'request.77777777', qa: [asked(1, 'Tidy the backlog.', { answered: true }), answer(1, 'Tidied.')], waitingOn: 'owner' };
    show(requestsOf([PENDING, ANSWERED, later]), [ITEM]);
    expect(form().compareDocumentPosition(group()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('group').map(g => g.getAttribute('aria-label')).filter(name => ['Requests', 'Decisions', 'Responding'].includes(name ?? '')))
      .toEqual(['Requests', 'Decisions', 'Responding']);
    const titles = (of: HTMLElement) => within(of).getAllByRole('article').map(article => within(article).getByRole('heading').textContent);
    expect(titles(group())).toEqual([ANSWERED_TITLE, 'Tidy the backlog.']);
    expect(titles(responding())).toEqual([PENDING_TITLE]);
    expect(within(card(PENDING_TITLE)).getByText(PENDING.id)).toHaveClass('decisions-request-id');
    const entries = within(within(card(ANSWERED_TITLE)).getByRole('list', { name: 'Questions and answers' })).getAllByRole('listitem');
    expect(entries.map(entry => entry.textContent)).toEqual([
      expect.stringContaining('Which port does the trial Tower use?'),
      expect.stringContaining('Port 4300. Shall I start it?'),
    ]);
  });

  it('folds a request\'s earlier exchanges, as an item\'s thread folds (Issue #2268)', () => {
    const long: DecisionRequest = {
      id: 'request.5c6d7e8f',
      qa: [
        asked(1, 'First question.', { answered: true }), answer(1, 'First answer.'),
        asked(2, 'Second question.', { answered: true }), answer(2, 'Second answer.'),
        asked(3, 'Third question.'),
      ],
      waitingOn: 'architect',
    };
    show(requestsOf([long]));
    const shown = card('First question.');
    expect(within(shown).getAllByRole('listitem').map(entry => entry.textContent)).toEqual([
      expect.stringContaining('Second question.'),
      expect.stringContaining('Second answer.'),
      expect.stringContaining('Third question.'),
    ]);
    fireEvent.click(within(shown).getByRole('button', { name: /2 earlier questions and answers/ }));
    expect(within(shown).getAllByRole('listitem')).toHaveLength(5);
  });

  it('says the words once: the heading draws them only while the first question is folded away (Issue #2459)', () => {
    // Drawn: the heading's class; a screen reader still reads it, as the card's name.
    const headingDrawn = (title: string) => within(card(title)).getByRole('heading', { name: title }).classList.contains('decisions-card-question');
    const firstDrawn = (title: string, words: string) => within(card(title)).queryAllByRole('listitem').some(entry => entry.textContent?.includes(words));
    // Fresh, with no answer: the first question is in sight, under "You asked", with all its lines; no heading drawn.
    show(requestsOf([PENDING]));
    expect(headingDrawn(PENDING_TITLE)).toBe(false);
    expect(within(card(PENDING_TITLE)).getByRole('heading', { name: PENDING_TITLE })).toHaveClass('decisions-visually-hidden');
    expect(firstDrawn(PENDING_TITLE, 'Rebuild the docs index\nand tell me when it is done.')).toBe(true);
    expect(within(card(PENDING_TITLE)).getAllByRole('listitem')[0]).toHaveTextContent(/^You asked/);
    // Answered once, the first exchange is still in sight.
    act(() => pushState({ status: 'ready', document: documentOf([], requestsOf([rebuilt()])) }));
    expect(headingDrawn(PENDING_TITLE)).toBe(false);
    expect(firstDrawn(PENDING_TITLE, 'Rebuild the docs index')).toBe(true);
    // With the first exchange folded away, the heading says the words; opening the fold shows the question and hides
    // the heading; folding it again draws the heading again.
    const long: DecisionRequest = {
      id: 'request.5c6d7e8f',
      qa: [
        asked(1, 'First question.', { answered: true }), answer(1, 'First answer.'),
        asked(2, 'Second question.', { answered: true }), answer(2, 'Second answer.'),
        asked(3, 'Third question.'),
      ],
      waitingOn: 'architect',
    };
    act(() => pushState({ status: 'ready', document: documentOf([], requestsOf([long])) }));
    expect(headingDrawn('First question.')).toBe(true);
    expect(firstDrawn('First question.', 'First question.')).toBe(false);
    const fold = within(card('First question.')).getByRole('button', { name: /2 earlier questions and answers/ });
    fireEvent.click(fold);
    expect(firstDrawn('First question.', 'First question.')).toBe(true);
    expect(headingDrawn('First question.')).toBe(false);
    fireEvent.click(fold);
    expect(headingDrawn('First question.')).toBe(true);
  });

  it('shows the pending word, keyed by the request, on a question still with main (Issue #2268), and says main is responding, never that it waits (Issue #2295)', () => {
    show(requestsOf([PENDING]));
    const state = card(PENDING_TITLE).querySelector('.decisions-thread-awaiting')!;
    expect(within(card(PENDING_TITLE)).getByText(pendingWord(PENDING.id, 1))).toBeInTheDocument();
    expect(state).toHaveTextContent(/^\w+… · main is responding · asked 10:05 AM$/);
    // Read by everyone, not by a screen reader alone.
    expect(state.querySelector('.decisions-visually-hidden')).toBeNull();
    expect(card(PENDING_TITLE)).not.toHaveTextContent(/waiting/i);
  });

  it('says an earlier question the answer passed over has none, not that main is responding: the request is answered (Issue #2295)', () => {
    const passedOver: DecisionRequest = {
      id: 'request.5c6d7e8f',
      qa: [asked(1, 'Start it.'), asked(2, 'Or not?', { answered: true }), answer(2, 'Started.')],
      waitingOn: 'owner',
    };
    show(requestsOf([passedOver]));
    const states = card('Start it.').querySelectorAll('.decisions-thread-awaiting');
    expect([...states].map(state => state.textContent)).toEqual(['No answer to this one · asked 10:05 AM']);
    expect(screen.getByText('1 waiting')).toBeInTheDocument();
  });

  it('counts in each group what it holds, and at the top what waits and, beside it, what main is answering (Issue #2295)', () => {
    show(requestsOf([PENDING, ANSWERED]), [ITEM]);
    expect(heading(group())).toHaveTextContent(/^Requests1$/);
    expect(heading(responding())).toHaveTextContent(/^Responding1$/);
    // One item waiting, and one request whose last word is main's; the one main is answering is counted apart.
    expect(topLine()).toHaveTextContent(/^Attention2 waiting · 1 responding$/);
  });

  it('moves a request from responding to waiting when its answer arrives; each count shows only while it is not zero (Issue #2295)', () => {
    show(requestsOf([PENDING]));
    expect(screen.queryByRole('group', { name: 'Requests' })).not.toBeInTheDocument();
    expect(within(responding()).getByRole('article', { name: PENDING_TITLE })).toBeInTheDocument();
    expect(topLine()).toHaveTextContent(/^Attention1 responding$/);
    push(requestsOf([rebuilt()]));
    expect(within(group()).getByRole('article', { name: PENDING_TITLE })).toBeInTheDocument();
    expect(topLine()).toHaveTextContent(/^Attention1 waiting$/);
    expect(screen.queryByText(/responding/i)).not.toBeInTheDocument();
    push(requestsOf([]));
    expect(topLine()).toHaveTextContent(/^Attention$/);
  });

  it('shows a request main did not get with what waits on the owner, saying so (Issue #2295)', () => {
    const dismissed: DecisionRequest = { ...PENDING, qa: [{ ...PENDING.qa[0], delivery: 'dismissed' } as DecisionQaEntry], waitingOn: 'owner' };
    show(requestsOf([dismissed]));
    expect(within(group()).getByRole('article', { name: PENDING_TITLE })).toHaveTextContent('main did not get this. Ask again.');
    expect(screen.queryByRole('group', { name: 'Responding' })).not.toBeInTheDocument();
    expect(topLine()).toHaveTextContent(/^Attention1 waiting$/);
  });

  it('keeps the owner typing where they were when the answer moves the request (Issue #2295)', () => {
    show(requestsOf([PENDING]));
    replyBox(PENDING_TITLE).focus();
    typeReply(PENDING_TITLE, 'And the search index too.');
    (replyBox(PENDING_TITLE) as HTMLTextAreaElement).setSelectionRange(3, 7);
    push(requestsOf([rebuilt()]));
    const box = replyBox(PENDING_TITLE) as HTMLTextAreaElement;
    expect(group()).toContainElement(box);
    expect(box).toHaveFocus();
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['And the search index too.', 3, 7]);
  });

  it('takes no focus when the owner had left the reply box before the answer moved the request (Issue #2295)', () => {
    show(requestsOf([PENDING]));
    replyBox(PENDING_TITLE).focus();
    replyBox(PENDING_TITLE).blur();
    push(requestsOf([rebuilt()]));
    expect(document.body).toHaveFocus();
    replyBox(PENDING_TITLE).focus();
    formBox().focus();
    push(requestsOf([PENDING]));
    expect(formBox()).toHaveFocus();
  });

  it('takes no focus when a request the owner was typing on left the list and came back (Issue #2295)', async () => {
    show(requestsOf([PENDING]));
    replyBox(PENDING_TITLE).focus();
    push(requestsOf([]));
    await Promise.resolve();
    push(requestsOf([PENDING]));
    expect(document.body).toHaveFocus();
  });

  it('is not there with no open request, and then the view says nothing needs attention', () => {
    show(requestsOf([]));
    expect(screen.queryByRole('group', { name: 'Requests' })).not.toBeInTheDocument();
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
  });

  it('keeps the view from saying nothing needs attention while a request is open', () => {
    show(requestsOf([PENDING]));
    expect(screen.queryByText('Nothing needs your attention.')).not.toBeInTheDocument();
  });
});

describe('a reply', () => {
  it('goes to main on its request, trimmed, with a press id, and the box clears', async () => {
    const replied: DecisionRequest = { ...ANSWERED, qa: [...ANSWERED.qa, asked(2, 'Yes, start it.')], waitingOn: 'architect' };
    host.sendRequest.mockResolvedValueOnce(success(ANSWERED.id, [PENDING, replied]));
    show(requestsOf([PENDING, ANSWERED]));
    expect(replyBox(ANSWERED_TITLE)).toHaveAttribute('placeholder', 'Your reply');
    expect(within(card(ANSWERED_TITLE)).getByText('Do not type a password or key here.')).toBeInTheDocument();
    expect(replyButton(ANSWERED_TITLE)).toBeDisabled();

    typeReply(ANSWERED_TITLE, ' Yes, start it. ');
    await pressReply(ANSWERED_TITLE);

    expect(host.sendRequest).toHaveBeenCalledExactlyOnceWith({ id: ANSWERED.id, text: 'Yes, start it.', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(replyBox(ANSWERED_TITLE)).toHaveValue('');
    expect(within(card(ANSWERED_TITLE)).getAllByRole('listitem')).toHaveLength(3);
  });

  it('keeps its words with the reason, sends the same press id again, and a new one for new words', async () => {
    host.sendRequest
      .mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' })
      .mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' })
      .mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' });
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes.');
    await pressReply(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('Could not reach Tower');
    expect(replyBox(ANSWERED_TITLE)).toHaveValue('Yes.');
    await pressReply(ANSWERED_TITLE);
    typeReply(ANSWERED_TITLE, 'Yes, please.');
    await pressReply(ANSWERED_TITLE);
    const [first, second, third] = host.sendRequest.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
    expect(third.requestId).not.toBe(first.requestId);
    expect(third).toEqual({ id: ANSWERED.id, text: 'Yes, please.', requestId: third.requestId });
  });

  it('says so when the host throws, and keeps its words', async () => {
    host.sendRequest.mockRejectedValueOnce(new Error('boom'));
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes.');
    await pressReply(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('The reply could not be sent: boom');
    expect(replyBox(ANSWERED_TITLE)).toHaveValue('Yes.');
  });

  it('refused because the request was ended elsewhere, is held with the reason once the request leaves', async () => {
    host.sendRequest.mockResolvedValueOnce({ kind: 'refused', code: 'request-done', message: 'The owner ended request.4e5f6a7b, so nothing more is added to it.' });
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes.');
    await pressReply(ANSWERED_TITLE);
    push(requestsOf([]));
    const heldCard = within(screen.getByRole('region', { name: 'Held drafts' })).getByRole('article', { name: `Held reply for ${ANSWERED.id}` });
    expect(heldCard).toHaveTextContent('This request was ended, so your reply was not sent.');
    expect(within(heldCard).getByRole('alert')).toHaveTextContent('nothing more is added to it');
  });

  it('is read-only while in flight, and Done waits for it', async () => {
    const reply = deferred<DecisionRequestResult>();
    host.sendRequest.mockReturnValueOnce(reply.promise);
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes.');
    await pressReply(ANSWERED_TITLE);
    expect(replyBox(ANSWERED_TITLE)).toHaveAttribute('readonly');
    expect(replyButton(ANSWERED_TITLE)).toHaveTextContent('Sending…');
    expect(doneButton(ANSWERED_TITLE)).toBeDisabled();
    await act(async () => reply.resolve(success(ANSWERED.id, [ANSWERED])));
    expect(replyBox(ANSWERED_TITLE)).not.toHaveAttribute('readonly');
    expect(doneButton(ANSWERED_TITLE)).toBeEnabled();
  });
});

describe('Done', () => {
  it('is a plain button, never the reply\'s submit, and ends the request, which leaves the view', async () => {
    host.endRequest.mockResolvedValueOnce(success(ANSWERED.id, [PENDING]));
    show(requestsOf([PENDING, ANSWERED]));
    expect(doneButton(ANSWERED_TITLE)).toHaveAttribute('type', 'button');
    expect(replyBox(ANSWERED_TITLE).closest('form')!.contains(doneButton(ANSWERED_TITLE))).toBe(false);

    await pressDone(ANSWERED_TITLE);

    expect(host.endRequest).toHaveBeenCalledExactlyOnceWith(ANSWERED.id);
    expect(host.sendRequest).not.toHaveBeenCalled();
    expect(screen.queryByRole('article', { name: ANSWERED_TITLE })).not.toBeInTheDocument();
    expect(card(PENDING_TITLE)).toBeInTheDocument();
  });

  it('says why when it does not go, and the request stays', async () => {
    host.endRequest.mockResolvedValueOnce({ kind: 'refused', code: 'workspace-stopped', message: 'codev is not running, and this request was not ended. Start it, then press Done again.' });
    show(requestsOf([ANSWERED]));
    await pressDone(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('this request was not ended');
    expect(doneButton(ANSWERED_TITLE)).toBeEnabled();
  });

  it('says so when the host throws', async () => {
    host.endRequest.mockRejectedValueOnce(new Error('boom'));
    show(requestsOf([ANSWERED]));
    await pressDone(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('The request could not be ended: boom');
  });

  it('shows Ending… and stays disabled while in flight', async () => {
    const reply = deferred<DecisionRequestResult>();
    host.endRequest.mockReturnValueOnce(reply.promise);
    show(requestsOf([ANSWERED]));
    await pressDone(ANSWERED_TITLE);
    expect(doneButton(ANSWERED_TITLE)).toHaveTextContent('Ending…');
    expect(doneButton(ANSWERED_TITLE)).toBeDisabled();
    await act(async () => reply.resolve(success(ANSWERED.id, [])));
    expect(screen.queryByRole('group', { name: 'Requests' })).not.toBeInTheDocument();
  });
});

describe('a reply whose request leaves', () => {
  const held = () => screen.getByRole('region', { name: 'Held drafts' });

  it('is held at the top, saying the request was ended, and Discard removes it', () => {
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes, start it.');
    push(requestsOf([]));

    const heldCard = within(held()).getByRole('article', { name: `Held reply for ${ANSWERED.id}` });
    expect(heldCard).toHaveTextContent('Held reply');
    expect(heldCard).toHaveTextContent(ANSWERED_TITLE);
    expect(heldCard).toHaveTextContent('This request was ended, so your reply was not sent.');
    expect(heldCard).toHaveTextContent('Yes, start it.');
    // Never sendable: its request has ended.
    expect(within(heldCard).queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();

    fireEvent.click(within(heldCard).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });

  it('is held when the owner presses Done with a reply still typed', async () => {
    host.endRequest.mockResolvedValueOnce(success(ANSWERED.id, []));
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Never mind.');
    await pressDone(ANSWERED_TITLE);
    expect(within(held()).getByRole('article', { name: `Held reply for ${ANSWERED.id}` })).toHaveTextContent('Never mind.');
  });

  it('is held, as any draft, when the file is gone', () => {
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes.');
    act(() => pushState({ status: 'not-found', message: 'There is no decisions file.' }));
    expect(within(held()).getByRole('article', { name: `Held reply for ${ANSWERED.id}` }))
      .toHaveTextContent('The decisions file is gone, so this reply was not sent.');
  });

  it('leaves nothing behind when its box was empty', () => {
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, '  ');
    push(requestsOf([]));
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });

  it('is kept by a store that reads the requests apart from a missing file (the landing page), and held when the workspace stops', () => {
    const typed: RulingState = {
      drafts: new Map(), held: [], submitting: new Set(), notKnown: new Map(), questions: new Map(), asking: new Set(), sendingHeld: new Set(), sentWithRuling: [],
      replies: new Map([[ANSWERED.id, { title: ANSWERED_TITLE, text: 'Yes.' }]]),
      replying: new Set(), ending: new Set(), tracking: new Set(), endRefusals: new Map(), icing: new Set<string>(), iceRefusals: new Map(), done: [], nextHeldKey: 0,
    };
    // A request needs no decisions file: with its requests known, a missing file holds nothing.
    expect(reconcile(typed, null, 'file-missing', requestsOf([ANSWERED]))).toBe(typed);
    expect(reconcile(typed, null, 'file-missing', requestsOf([])).held).toEqual([
      { key: 0, kind: 'reply', id: ANSWERED.id, question: ANSWERED_TITLE, text: 'Yes.', reason: 'request-ended' },
    ]);
    expect(reconcile(typed, null, 'workspace-stopped', requestsOf([ANSWERED])).held).toEqual([
      { key: 0, kind: 'reply', id: ANSWERED.id, question: ANSWERED_TITLE, text: 'Yes.', reason: 'workspace-stopped' },
    ]);
  });

  it('is kept, not held, while a read carries no requests', () => {
    show(requestsOf([ANSWERED]));
    typeReply(ANSWERED_TITLE, 'Yes.');
    act(() => pushState({ status: 'loading' }));
    push(requestsOf([ANSWERED]));
    expect(replyBox(ANSWERED_TITLE)).toHaveValue('Yes.');
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });
});

describe('Track and the Tracking group (Spec 2299)', () => {
  const TRACKED_AT = '2026-12-11T11:00:00.000Z';
  const listsOf = (open: DecisionRequest[], tracked: DecisionRequest[]): DecisionRequests => ({ ...requestsOf(open), tracked });
  const moved = (id: string, open: DecisionRequest[], tracked: DecisionRequest[]): DecisionRequestResult => ({ kind: 'requests', id, requests: listsOf(open, tracked) });
  const aside = (request: DecisionRequest): DecisionRequest => ({ ...request, trackedAt: TRACKED_AT });
  const trackButton = (title: string) => within(card(title)).getByRole<HTMLButtonElement>('button', { name: /^(Track|Tracking…)$/ });
  const pressTrack = (title: string) => act(async () => { fireEvent.click(trackButton(title)); });
  const tracking = () => screen.queryByText('Tracking', { selector: 'summary' })?.closest('details') ?? null;
  const trackedCard = (title: string) => within(tracking()!).getByRole('article', { name: title, hidden: true });
  const countsLine = () => document.querySelector('.decisions-count')?.textContent ?? null;

  it('is a plain button before Done, in its row and its style, on an open request whoever it waits on', () => {
    show(listsOf([PENDING, ANSWERED], []));
    for (const title of [PENDING_TITLE, ANSWERED_TITLE]) {
      expect(trackButton(title)).toHaveAttribute('type', 'button');
      expect(trackButton(title).className).toBe(doneButton(title).className);
      expect(trackButton(title).nextElementSibling).toBe(doneButton(title));
    }
    expect(tracking()).toBeNull();
  });

  it('moves the request to a collapsed group with the number in it, and out of both counts', async () => {
    host.trackRequest.mockResolvedValueOnce(moved(ANSWERED.id, [PENDING], [aside(ANSWERED)]));
    host.trackRequest.mockResolvedValueOnce(moved(PENDING.id, [], [aside(ANSWERED), aside(PENDING)]));
    show(listsOf([PENDING, ANSWERED], []));
    expect(countsLine()).toBe('1 waiting · 1 responding');

    await pressTrack(ANSWERED_TITLE);

    expect(host.trackRequest).toHaveBeenCalledExactlyOnceWith({ id: ANSWERED.id, answers: 1 });
    expect(screen.queryByRole('group', { name: 'Requests' })).not.toBeInTheDocument();
    expect(tracking()).not.toHaveAttribute('open');
    expect(tracking()!.querySelector('summary')).toHaveTextContent('Tracking 1');
    expect(countsLine()).toBe('1 responding');
    // Below what is being answered (Issue #2295), and above Closed.
    expect(tracking()!.previousElementSibling).toBe(screen.getByRole('group', { name: 'Responding' }));

    // One main is still answering leaves its count too.
    await pressTrack(PENDING_TITLE);
    expect(host.trackRequest).toHaveBeenLastCalledWith({ id: PENDING.id, answers: 0 });
    expect(tracking()!.querySelector('summary')).toHaveTextContent('Tracking 2');
    expect(countsLine()).toBeNull();
  });

  it('sends how many answers the document gives the request, the replaced and the folded ones included', async () => {
    const long: DecisionRequest = {
      id: ANSWERED.id, waitingOn: 'owner',
      qa: [
        asked(1, 'Which port does the trial Tower use?', { answered: true }), { ...answer(1, 'Port 4300.'), superseded: true } as DecisionQaEntry, answer(1, 'Port 4301.'),
        asked(2, 'And the second?', { answered: true }), answer(2, 'Port 4302.'),
        asked(3, 'And the third?', { answered: true }), answer(3, 'Port 4303.'),
      ],
    };
    show(listsOf([long], []));
    // Folded: the thread draws fewer than it holds.
    expect(within(card(ANSWERED_TITLE)).getAllByRole('listitem').length).toBeLessThan(long.qa.length);
    await pressTrack(ANSWERED_TITLE);
    expect(host.trackRequest).toHaveBeenCalledExactlyOnceWith({ id: long.id, answers: 4 });
  });

  it('shows each tracked request in the group, in the order sent, with its thread, its box and Done and no Track; it sits above Closed', () => {
    show(listsOf([], [aside(ANSWERED), aside(PENDING)]));
    const cards = within(tracking()!).getAllByRole('article', { hidden: true });
    expect(cards.map(shown => shown.querySelector('h3')!.textContent)).toEqual([ANSWERED_TITLE, PENDING_TITLE]);
    const shown = within(trackedCard(ANSWERED_TITLE));
    expect(shown.getAllByRole('listitem', { hidden: true })).toHaveLength(2);
    expect(shown.getByRole('textbox', { hidden: true })).toBeInTheDocument();
    expect(shown.getAllByRole('button', { hidden: true }).map(button => button.textContent)).toEqual(['Send', 'Done']);
    expect(shown.queryByText('Tracked')).not.toBeInTheDocument();
    expect(tracking()!.nextElementSibling!.querySelector('summary')).toHaveTextContent('Closed');
  });

  it('says nothing needs attention with only tracked requests, above the group', () => {
    show(listsOf([], [aside(ANSWERED)]));
    expect(countsLine()).toBeNull();
    const nothing = screen.getByText('Nothing needs your attention.');
    expect(nothing.compareDocumentPosition(tracking()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Requests' })).not.toBeInTheDocument();
  });

  it('a request answered since is back in the open list, says Tracked beside its id, and can be tracked again', async () => {
    show(listsOf([], [aside(PENDING)]));
    const back: DecisionRequest = { ...aside(PENDING), waitingOn: 'owner', qa: [asked(1, 'Rebuild the docs index', { answered: true }), answer(1, 'Done.')] };
    push(listsOf([back], []));
    expect(tracking()).toBeNull();
    expect(within(card(PENDING_TITLE)).getByText(PENDING.id).nextElementSibling).toHaveTextContent('Tracked');
    expect(screen.getByText('1 waiting')).toBeInTheDocument();
    await pressTrack(PENDING_TITLE);
    expect(host.trackRequest).toHaveBeenCalledExactlyOnceWith({ id: PENDING.id, answers: 1 });
  });

  it('keeps a typed reply as the request moves into the group and back, and sends it from there', async () => {
    host.trackRequest.mockResolvedValueOnce(moved(ANSWERED.id, [], [aside(ANSWERED)]));
    host.sendRequest.mockResolvedValueOnce(moved(ANSWERED.id, [], [aside(ANSWERED)]));
    show(listsOf([ANSWERED], []));
    typeReply(ANSWERED_TITLE, 'Yes, start it.');
    await pressTrack(ANSWERED_TITLE);
    const box = () => within(trackedCard(ANSWERED_TITLE)).getByRole<HTMLTextAreaElement>('textbox', { hidden: true });
    expect(box()).toHaveValue('Yes, start it.');
    push(listsOf([aside(ANSWERED)], []));
    expect(replyBox(ANSWERED_TITLE)).toHaveValue('Yes, start it.');
    push(listsOf([], [aside(ANSWERED)]));
    await act(async () => { fireEvent.submit(box().closest('form')!); });
    expect(host.sendRequest).toHaveBeenCalledExactlyOnceWith({ id: ANSWERED.id, text: 'Yes, start it.', requestId: expect.any(String) });
    expect(box()).toHaveValue('');
    expect(screen.queryByRole('region', { name: 'Held drafts' })).not.toBeInTheDocument();
  });

  it('Done in the group ends the request', async () => {
    host.endRequest.mockResolvedValueOnce(moved(ANSWERED.id, [], []));
    show(listsOf([], [aside(ANSWERED)]));
    await act(async () => { fireEvent.click(within(trackedCard(ANSWERED_TITLE)).getByRole('button', { name: 'Done', hidden: true })); });
    expect(host.endRequest).toHaveBeenCalledExactlyOnceWith(ANSWERED.id);
    expect(tracking()).toBeNull();
  });

  it('while a press is in flight, says so and takes no other: Done, Send and Track all wait', async () => {
    const reply = deferred<DecisionRequestResult>();
    host.trackRequest.mockReturnValueOnce(reply.promise);
    show(listsOf([ANSWERED], []));
    typeReply(ANSWERED_TITLE, 'Yes.');
    await pressTrack(ANSWERED_TITLE);
    expect(trackButton(ANSWERED_TITLE)).toHaveTextContent('Tracking…');
    for (const button of [trackButton, doneButton, replyButton]) expect(button(ANSWERED_TITLE)).toBeDisabled();
    await act(async () => reply.resolve({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' }));
    for (const button of [trackButton, doneButton, replyButton]) expect(button(ANSWERED_TITLE)).toBeEnabled();
  });

  it("says on the card why a press did not go, in the place Done's reason has, until the next press of either", async () => {
    host.trackRequest.mockResolvedValueOnce({ kind: 'refused', code: 'workspace-stopped', message: 'codev is not running, and this request was not tracked. Start it, then press Track again.' });
    host.trackRequest.mockRejectedValueOnce(new Error('boom'));
    host.endRequest.mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' });
    show(listsOf([ANSWERED], []));
    await pressTrack(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('this request was not tracked');
    await pressTrack(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('The request could not be tracked: boom');
    await pressDone(ANSWERED_TITLE);
    expect(within(card(ANSWERED_TITLE)).getByRole('alert')).toHaveTextContent('Could not reach Tower');
  });

  it('a host without trackRequest shows no Track, and the group with what it can do; one with no request members, read-only', () => {
    const { trackRequest: _trackRequest, ...older } = fakeRequestsHost();
    show(listsOf([ANSWERED], [aside(PENDING)]), [], older);
    expect(within(card(ANSWERED_TITLE)).queryByRole('button', { name: 'Track' })).not.toBeInTheDocument();
    expect(within(trackedCard(PENDING_TITLE)).getByRole('button', { name: 'Done', hidden: true })).toBeInTheDocument();
    cleanup();
    show(listsOf([], [aside(PENDING)]), [], fakeDecisionsHost());
    expect(within(trackedCard(PENDING_TITLE)).queryAllByRole('button', { hidden: true })).toHaveLength(0);
    expect(within(trackedCard(PENDING_TITLE)).queryAllByRole('textbox', { hidden: true })).toHaveLength(0);
  });

  it('a Tower older than Track shows neither Track nor the group, whatever the host can send', () => {
    show(requestsOf([ANSWERED]));
    expect(doneButton(ANSWERED_TITLE)).toBeInTheDocument();
    expect(within(card(ANSWERED_TITLE)).queryByRole('button', { name: 'Track' })).not.toBeInTheDocument();
    expect(tracking()).toBeNull();
  });
});

describe('a host without the request actions', () => {
  it('shows the requests read-only: their threads, no form, no reply box, no Done', () => {
    show(requestsOf([PENDING, ANSWERED]), [], fakeDecisionsHost());
    expect(screen.queryByRole('textbox', { name: FORM_NAME })).not.toBeInTheDocument();
    for (const of of [group(), responding()]) {
      expect(within(of).queryAllByRole('textbox')).toHaveLength(0);
      expect(within(of).queryAllByRole('button')).toHaveLength(0);
    }
    expect(within(card(ANSWERED_TITLE)).getAllByRole('listitem')).toHaveLength(2);
    expect(topLine()).toHaveTextContent(/^Attention1 waiting · 1 responding$/);
  });

  it('takes a member named request, a host\'s own helper, for nothing (the VS Code webview\'s host has one)', () => {
    const helper = vi.fn();
    show(requestsOf([ANSWERED]), [], { ...fakeDecisionsHost(), request: helper } as DecisionsViewHost);
    expect(screen.queryByRole('textbox', { name: FORM_NAME })).not.toBeInTheDocument();
    expect(within(group()).queryAllByRole('textbox')).toHaveLength(0);
    expect(helper).not.toHaveBeenCalled();
  });

  it('with only endRequest, shows Done and no reply box', () => {
    const { sendRequest: _sendRequest, ...ends } = fakeRequestsHost();
    show(requestsOf([ANSWERED]), [], ends);
    expect(screen.queryByRole('textbox', { name: FORM_NAME })).not.toBeInTheDocument();
    expect(within(card(ANSWERED_TITLE)).queryByRole('textbox')).not.toBeInTheDocument();
    expect(doneButton(ANSWERED_TITLE)).toBeInTheDocument();
  });

  it('with only sendRequest, shows the form and the reply box and no Done', () => {
    const { endRequest: _endRequest, ...sends } = fakeRequestsHost();
    show(requestsOf([ANSWERED]), [], sends);
    expect(formBox()).toBeInTheDocument();
    expect(replyBox(ANSWERED_TITLE)).toBeInTheDocument();
    expect(within(card(ANSWERED_TITLE)).queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
  });
});

describe('a Tower that sends no requests', () => {
  it('shows neither the form nor the Requests group', () => {
    show(undefined, [ITEM]);
    expect(screen.queryByRole('textbox', { name: FORM_NAME })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Requests' })).not.toBeInTheDocument();
    expect(screen.getByText('1 waiting')).toBeInTheDocument();
  });
});

describe('an item whose id takes the request prefix', () => {
  it('says why it takes no question', () => {
    show(requestsOf([]), [{ ...ITEM, id: 'request.11112222', questionTo: null }], { ...host, ask: vi.fn() });
    expect(screen.getByText("This item's id begins request., which is kept for requests, so a question about it cannot be sent.")).toBeInTheDocument();
  });
});

it('puts a follow-up in Tracking without a request or question state, and keeps its reply draft on reread', async () => {
  const followup = {
    id: 'followup.00000001', architect: 'review', title: 'Check the migration', owes: 'Report to the owner',
    openedAt: at('10:06'), dueAt: at('10:05'), latestNewsAt: at('10:06'), endedAt: null,
    posts: [{ kind: 'news' as const, markdown: 'It ran.', at: at('10:06') }],
  };
  const requests = { ...requestsOf([]), followups: [followup] };
  show(requests, [ITEM]);
  const tracking = screen.getByText('Tracking', { selector: 'summary' }).closest('details')!;
  tracking.open = true;
  const card = within(tracking).getByRole('article', { name: followup.title });
  expect(card).toHaveTextContent('review follows up');
  expect(card).toHaveTextContent('Overdue:');
  expect(card).toHaveTextContent('Latest news:');
  expect(card.querySelector('.decisions-pending')).toBeNull();
  expect(within(card).queryByRole('button', { name: 'Track' })).not.toBeInTheDocument();
  expect(document.querySelector('.decisions-count')).toHaveTextContent(/^1 waiting$/);
  const box = within(card).getByRole('textbox', { name: 'Reply to review' });
  fireEvent.change(box, { target: { value: 'Please include the time.' } });
  push({ ...requests, followups: [{ ...followup }] }, [ITEM]);
  expect(box).toHaveValue('Please include the time.');
});
