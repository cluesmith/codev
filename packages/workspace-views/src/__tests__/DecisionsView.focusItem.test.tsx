/**
 * Spec 2045 Phase 4 (R10): the Decisions view's `focusItem`, which the dashboard's
 * `?tab=decisions&item=<id>` link sets. Once a document is on screen, the item's card is scrolled
 * into view and focused, once; an id the document does not hold is consumed without a word; until
 * a document arrives (a failed or not-found first read, or a hidden view) the target is kept.
 *
 * The polling hook is a stateful fake, so a test can push what each read gives.
 */
import { useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, act, within, fireEvent } from '@testing-library/react';
import type { DecisionItem, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';

let initialState: DecisionsState = { status: 'loading' };
let pushState: (state: DecisionsState) => void = () => { throw new Error('DecisionsView is not rendered'); };

function useFakeDecisions() {
  const [state, setState] = useState<DecisionsState>(initialState);
  pushState = setState;
  return { state, applyDocument: (doc: DecisionsDocument) => setState({ status: 'ready', document: doc }) };
}

vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: () => useFakeDecisions(),
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { fakeDecisionsHost } from './fakeHost.js';

const host = fakeDecisionsHost();

function makeItem(id: string, question: string): DecisionItem {
  return {
    id,
    stamp: null,
    question,
    bodyMarkdown: '',
    options: [],
    currentRuling: '',
    qa: [],
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
  };
}

function makeDocument(version: string): DecisionsDocument {
  return {
    path: 'codev/state/pending-decisions.md',
    version,
    items: [makeItem('main-2', 'Raise the timeout?'), makeItem('main-3', 'Merge PR 51?')],
    ruledMarkdown: '',
    problems: [],
  };
}

const READY: DecisionsState = { status: 'ready', document: makeDocument('v1') };

/** The cards `scrollIntoView` was called on, in order (jsdom does not implement it). */
let scrolled: Element[];
const consumed = vi.fn<() => void>();

beforeEach(() => {
  scrolled = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: Element) { scrolled.push(this); },
  });
});

afterEach(() => {
  cleanup();
  consumed.mockReset();
  initialState = { status: 'loading' };
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function show(state: DecisionsState, focusItem: string | null | undefined, isActive = true) {
  initialState = state;
  return render(<DecisionsView host={host} isActive={isActive} focusItem={focusItem} onFocusItemConsumed={consumed} />);
}

function card(question: string): HTMLElement {
  return screen.getByRole('article', { name: question });
}

describe('DecisionsView focusItem (R10)', () => {
  it('scrolls the named card into view and focuses it once the document is there', () => {
    show(READY, 'main-3');
    expect(scrolled).toEqual([card('Merge PR 51?')]);
    expect(document.activeElement).toBe(card('Merge PR 51?'));
    expect(consumed).toHaveBeenCalledOnce();
  });

  it('rings the card it focused until focus leaves it', () => {
    show(READY, 'main-3');
    expect(card('Merge PR 51?')).toHaveAttribute('data-linked');
    expect(card('Raise the timeout?')).not.toHaveAttribute('data-linked');

    within(card('Raise the timeout?')).getByRole('textbox', { name: 'Comment or question' }).focus();
    expect(card('Merge PR 51?')).not.toHaveAttribute('data-linked');
  });

  it('does nothing without a target', () => {
    show(READY, undefined);
    show(READY, null);
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
    expect(consumed).not.toHaveBeenCalled();
  });

  it('consumes an id the document does not hold without moving anything', () => {
    show(READY, 'main-9');
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
    expect(consumed).toHaveBeenCalledOnce();
  });

  it.each<[string, DecisionsState]>([
    ['the first read failed', { status: 'error', message: 'Could not reach Tower: Failed to fetch', lastDocument: null }],
    ['the first read found no file', { status: 'not-found', message: 'There is no decisions file.' }],
    ['the first read has not answered', { status: 'loading' }],
  ])('keeps the target while %s, and acts on the next document', (_, first) => {
    show(first, 'main-3');
    expect(scrolled).toEqual([]);
    expect(consumed).not.toHaveBeenCalled();

    act(() => pushState(READY));
    expect(scrolled).toEqual([card('Merge PR 51?')]);
    expect(document.activeElement).toBe(card('Merge PR 51?'));
    expect(consumed).toHaveBeenCalledOnce();
  });

  it('waits until the view is on screen', () => {
    const { rerender } = show(READY, 'main-3', false);
    expect(scrolled).toEqual([]);
    expect(consumed).not.toHaveBeenCalled();

    rerender(<DecisionsView host={host} isActive focusItem="main-3" onFocusItemConsumed={consumed} />);
    expect(scrolled).toEqual([card('Merge PR 51?')]);
    expect(consumed).toHaveBeenCalledOnce();
  });

  it('acts once on a target its host keeps passing: a later read does not pull focus back', () => {
    show(READY, 'main-3');
    const box = within(card('Raise the timeout?')).getByRole('textbox', { name: 'Comment or question' });
    box.focus();
    fireEvent.change(box, { target: { value: 'typing' } });

    act(() => pushState({ status: 'ready', document: makeDocument('v2') }));
    expect(scrolled).toHaveLength(1);
    expect(document.activeElement).toBe(box);
    expect(consumed).toHaveBeenCalledOnce();
  });

  it('acts on a new target after the last one was cleared', () => {
    const { rerender } = show(READY, 'main-3');
    rerender(<DecisionsView host={host} isActive focusItem={null} onFocusItemConsumed={consumed} />);
    rerender(<DecisionsView host={host} isActive focusItem="main-2" onFocusItemConsumed={consumed} />);
    expect(scrolled).toEqual([card('Merge PR 51?'), card('Raise the timeout?')]);
    expect(document.activeElement).toBe(card('Raise the timeout?'));
    expect(consumed).toHaveBeenCalledTimes(2);
  });

  it('works without a consumed callback', () => {
    initialState = READY;
    render(<DecisionsView host={host} isActive focusItem="main-2" />);
    expect(document.activeElement).toBe(card('Raise the timeout?'));
  });
});
