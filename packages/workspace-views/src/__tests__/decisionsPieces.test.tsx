/**
 * Spec 2045 Phase 4: the Decisions view's pieces, shown outside the view as the Tower page's Machine
 * list shows them. A card in another tree rules through its own store and host exactly as the tab
 * does; two workspaces' items with the same id keep their drafts, their rulings and their DOM ids
 * apart; held drafts name their workspace; and the anchor a deep link scrolls to.
 */
import { useCallback, useState } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act, waitFor } from '@testing-library/react';
import type { DecisionItem, DecisionsDocument, DecisionsRuleRequest } from '@cluesmith/codev-types';
import {
  DecisionCard,
  DecisionsHostProvider,
  DecisionsView,
  HeldDrafts,
  decisionCardDomId,
  decisionCardKeys,
  useRulingState,
} from '../index.js';
import type { DecisionsViewHost, DocumentGone, RulingDocument } from '../index.js';
import { NO_RULINGS, freshDraft, notKnownOutcome, reconcile } from '../components/decisions/rulingState.js';
import { fakeDecisionsHost } from './fakeHost.js';

/** Issue #2443: a card's words: the buttons that say whether they are chosen. */
const wordsIn = (scope: HTMLElement) => within(scope).queryAllByRole<HTMLButtonElement>('button').filter(button => button.hasAttribute('aria-pressed'));

afterEach(() => {
  cleanup();
});

function makeItem(id: string, question: string, overrides: Partial<DecisionItem> = {}): DecisionItem {
  return {
    id,
    stamp: null,
    question,
    bodyMarkdown: '',
    options: [
      { word: 'approve', description: 'merge it', recommended: true },
      { word: 'rework', description: 'send it back', recommended: false },
    ],
    currentRuling: '',
    qa: [],
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
    ...overrides,
  };
}

/** A document as the Machine read gives it: the open section only, no `## Ruled` history. */
function openSection(version: string, ...items: DecisionItem[]): Omit<DecisionsDocument, 'ruledMarkdown'> {
  return { path: 'codev/state/pending-decisions.md', version, items, problems: [] };
}

function fullDocument(version: string, ...items: DecisionItem[]): DecisionsDocument {
  return { ...openSection(version, ...items), ruledMarkdown: '' };
}

/** Each workspace's latest document, settable from a test as a re-read would set it. */
const setters = new Map<string, (doc: RulingDocument | null) => void>();

/** One workspace's items as a page outside the view would list them: its own host, store and held drafts. */
function Workspace({ name, host, initial, gone = 'file-missing' }: { name: string; host: DecisionsViewHost; initial: RulingDocument; gone?: DocumentGone }) {
  const [doc, setDoc] = useState<RulingDocument | null>(initial);
  setters.set(name, setDoc);
  const onDocument = useCallback((next: DecisionsDocument) => setDoc(next), []);
  const { ruling, handlers, onDiscard, heldDomId } = useRulingState(doc, doc === null ? gone : null, host, onDocument);
  return (
    <DecisionsHostProvider host={host}>
      <section aria-label={name}>
        {ruling.held.length > 0 && <HeldDrafts held={ruling.held} domId={heldDomId} onDiscard={onDiscard} scope={name} />}
        {doc?.items.map(item => <DecisionCard key={item.id} item={item} ruling={ruling} handlers={handlers} scope={name} />)}
      </section>
    </DecisionsHostProvider>
  );
}

function card(scope: string, question: string): HTMLElement {
  return within(screen.getByRole('region', { name: scope })).getByRole('article', { name: question });
}

function comment(within_: HTMLElement): HTMLElement {
  return within(within_).getByRole('textbox', { name: /^Your own answer/ });
}

/** Issue #2431: the send button, whatever it sends (`Send “approve”`, `Send my own answer`, `Choose a word or type your answer`). */
function sendButton(within_: HTMLElement): HTMLElement {
  return within(within_).getByRole('button', { name: /^(Send |Choose a word or type your answer$|Type your answer$)/ });
}

describe('a DecisionCard in another tree', () => {
  it('rules through its host and hands the returned document on, clearing the draft', async () => {
    const host = fakeDecisionsHost();
    const merge = makeItem('main-1', 'Merge PR 51?');
    host.rule.mockResolvedValueOnce({ kind: 'document', document: fullDocument('v2') });
    render(<Workspace name="codev" host={host} initial={openSection('v1', merge)} />);

    const mergeCard = card('codev', 'Merge PR 51?');
    fireEvent.click(within(mergeCard).getByRole('button', { name: /approve/ }));
    fireEvent.change(comment(mergeCard), { target: { value: '  ship it  ' } });
    await act(async () => {
      fireEvent.click(within(mergeCard).getByRole('button', { name: 'Send “approve”' }));
    });

    expect(host.rule).toHaveBeenCalledWith({ id: 'main-1', fingerprint: 'fp-main-1', word: 'approve', comment: 'ship it' });
    // The returned document has no items, so the card left and its draft with it: nothing is held.
    expect(screen.queryByRole('article', { name: 'Merge PR 51?' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Held drafts in codev' })).not.toBeInTheDocument();
  });

  it('shows a refusal on the card and keeps the draft', async () => {
    const host = fakeDecisionsHost();
    host.rule.mockResolvedValueOnce({ kind: 'refused', code: 'item-changed', message: 'The item changed; read it again.' });
    render(<Workspace name="codev" host={host} initial={openSection('v1', makeItem('main-1', 'Merge PR 51?'))} />);

    const mergeCard = card('codev', 'Merge PR 51?');
    fireEvent.change(comment(mergeCard), { target: { value: 'not yet' } });
    await act(async () => {
      fireEvent.click(sendButton(mergeCard));
    });

    expect(within(mergeCard).getByRole('alert')).toHaveTextContent('The item changed; read it again.');
    expect(comment(mergeCard)).toHaveValue('not yet');
  });

  it('renders its markdown through the provider\'s host: links open there and stop at the card', async () => {
    const host = fakeDecisionsHost();
    host.image.mockResolvedValue({ kind: 'not-loaded', message: 'no such file' });
    render(
      <Workspace
        name="codev"
        host={host}
        initial={openSection('v1', makeItem('main-1', 'Merge PR 51?', { bodyMarkdown: 'See https://example.com/pr/51\n\n![Shot](shot.png)' }))}
      />,
    );

    const outside = vi.fn();
    window.addEventListener('click', outside);
    try {
      const notPrevented = fireEvent.click(screen.getByRole('link', { name: 'https://example.com/pr/51' }));
      expect(notPrevented).toBe(false);
      expect(host.openExternal).toHaveBeenCalledWith('https://example.com/pr/51');
      expect(outside).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('click', outside);
    }
    await waitFor(() => expect(host.image).toHaveBeenCalledWith('shot.png', expect.any(AbortSignal)));
    expect((await screen.findByText('Image not loaded')).parentElement).toHaveAttribute('title', 'no such file');
  });

  it('asks through its own host, keeping two workspaces\' questions on the same id apart (Spec 2209)', async () => {
    const shown = makeItem('main-1', 'Q?', { questionTo: 'main' });
    const asked = { ...shown, qa: [{ kind: 'asked' as const, number: 1, time: 't', markdown: 'Why?', answered: false, to: 'main', delivery: 'held' as const }] };
    const codev = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>(async () => ({ kind: 'document', document: fullDocument('v2', asked) })) };
    const shop = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    render(<><Workspace name="codev" host={codev} initial={openSection('v1', shown)} /><Workspace name="shop" host={shop} initial={openSection('v1', shown)} /></>);
    // Issue #2439: the card takes a word, so its one box is the question's, sent by `Ask its architect`.
    const box = (scope: string) => comment(card(scope, 'Q?'));
    fireEvent.change(box('codev'), { target: { value: 'Why?' } });
    fireEvent.change(box('shop'), { target: { value: 'How?' } });
    await act(async () => { fireEvent.click(within(card('codev', 'Q?')).getByRole('button', { name: 'Ask its architect' })); });

    expect(codev.ask).toHaveBeenCalledExactlyOnceWith({ id: 'main-1', question: 'Why?', requestId: expect.any(String) });
    expect(shop.ask).not.toHaveBeenCalled();
    expect(within(card('codev', 'Q?')).getByText('Sending to main…')).toBeInTheDocument();
    expect(box('codev')).toHaveValue('');
    expect(box('shop')).toHaveValue('How?');
  });

  it('refuses to render its markdown outside a DecisionsHostProvider', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ruling = { drafts: new Map(), held: [], submitting: new Set<string>(), notKnown: new Map(), questions: new Map(), asking: new Set<string>(), sendingHeld: new Set<number>(), sentWithRuling: [], replies: new Map(), replying: new Set<string>(), ending: new Set<string>(), tracking: new Set<string>(), endRefusals: new Map(), done: [], nextHeldKey: 0 };
      const handlers = { onEdit: vi.fn(), onSubmit: vi.fn(), onReadAgain: vi.fn(), onShowHeld: vi.fn() };
      expect(() => render(
        <DecisionCard item={makeItem('main-1', 'Q?', { bodyMarkdown: 'text' })} ruling={ruling} handlers={handlers} />,
      )).toThrow('DecisionsView markdown rendered outside its host');
    } finally {
      quiet.mockRestore();
    }
  });

  it('refuses, in words, to render its markdown where there is no DOM (#2155: a server render)', () => {
    vi.stubGlobal('DOMParser', undefined);
    try {
      const ruling = { drafts: new Map(), held: [], submitting: new Set<string>(), notKnown: new Map(), questions: new Map(), asking: new Set<string>(), sendingHeld: new Set<number>(), sentWithRuling: [], replies: new Map(), replying: new Set<string>(), ending: new Set<string>(), tracking: new Set<string>(), endRefusals: new Map(), done: [], nextHeldKey: 0 };
      const handlers = { onEdit: vi.fn(), onSubmit: vi.fn(), onReadAgain: vi.fn(), onShowHeld: vi.fn() };
      expect(() => renderToString(
        <DecisionsHostProvider host={fakeDecisionsHost()}>
          <DecisionCard item={makeItem('main-1', 'Q?', { bodyMarkdown: '<b>text</b>' })} ruling={ruling} handlers={handlers} />
        </DecisionsHostProvider>,
      )).toThrow(/render only in a browser.*Mount them on the client/s);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the four kinds (Spec 2209)', () => {
  const show = (item: DecisionItem) => {
    const host = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    render(<Workspace name="codev" host={host} initial={openSection('v1', item)} />);
    return card('codev', item.question);
  };
  const words = (word: string, description: string, recommended: boolean) => ({ word, description, recommended });

  it.each([
    ['decision', 'Decision', 'Your word', true],
    ['operational', 'Operational', 'Your word', true],
    ['task', 'Task', 'When it is done', false],
    ['information', 'For your information', 'When you have read it', false],
  ] as const)('a %s says "%s" at the head of its card, labels its word "%s", Recommended only where the words are a choice (Issue #2443)', (kind, name, label, recommended) => {
    const options = kind === 'task'
      ? [words('done', 'you are signed in', true), words('cannot', 'say why in the comment', false)]
      : kind === 'information' ? [words('seen', 'close it', true)] : undefined;
    const itemCard = show(makeItem('main-1', 'What now?', { kind, questionTo: 'main', ...(options && { options }) }));
    expect(itemCard).toHaveAttribute('data-kind', kind);
    const head = itemCard.querySelector('.decisions-card-head')!;
    expect(head.querySelector('.decisions-card-kind')).toHaveTextContent(name);
    expect(head.querySelector('.decisions-card-tile')).toHaveAttribute('aria-hidden', 'true');
    expect(within(itemCard).getByRole('group', { name: label })).toBeInTheDocument();
    expect(within(itemCard).queryAllByText('Recommended')).toHaveLength(recommended ? 1 : 0);
    // The line about passwords, once on a task, above both boxes (architect, 2026-12-11).
    const line = within(itemCard).queryAllByText('Do not type a password or key here.');
    expect(line).toHaveLength(kind === 'task' ? 1 : 0);
    if (kind === 'task') expect(line[0]!.compareDocumentPosition(comment(itemCard)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Issue #2439: chooses nothing on an information item, not even its only word: the owner\'s own words go alone, and seen only once pressed', async () => {
    const host = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    host.rule.mockResolvedValue({ kind: 'refused', code: 'item-changed', message: 'The item changed; read it again.' });
    const seen = makeItem('main-1', 'The results', { kind: 'information', questionTo: 'main', options: [words('seen', 'close it', true)] });
    render(<Workspace name="codev" host={host} initial={openSection('v1', seen)} />);
    const itemCard = card('codev', 'The results');
    expect(within(itemCard).getByRole('button', { name: /^seen/ })).not.toBePressed();
    expect(within(itemCard).queryByRole('button', { name: 'Clear choice' })).not.toBeInTheDocument();
    expect(within(itemCard).getByText('The only word is not chosen for you either. You can object in your own words.')).toBeInTheDocument();
    // Chosen, it no longer says the word is not chosen: only the way back. Taken back, it says it again.
    fireEvent.click(within(itemCard).getByRole('button', { name: /^seen/ }));
    expect(itemCard.querySelector('.decisions-choices-hint')).toHaveTextContent(/^Press a word again to take it back\.$/);
    fireEvent.click(within(itemCard).getByRole('button', { name: /^seen/ }));
    expect(within(itemCard).getByRole('button', { name: /^seen/ })).not.toBePressed();
    expect(within(itemCard).getByText('The only word is not chosen for you either. You can object in your own words.')).toBeInTheDocument();
    expect(sendButton(itemCard)).toHaveAccessibleName('Choose a word or type your answer');
    expect(sendButton(itemCard)).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { fireEvent.click(sendButton(itemCard)); });
    expect(host.rule).not.toHaveBeenCalled();

    fireEvent.change(comment(itemCard), { target: { value: 'I object, because…' } });
    expect(sendButton(itemCard)).toHaveAccessibleName('Send my own answer');
    await act(async () => { fireEvent.click(sendButton(itemCard)); });
    expect(host.rule).toHaveBeenCalledExactlyOnceWith({ id: 'main-1', fingerprint: 'fp-main-1', word: undefined, comment: 'I object, because…' });

    // Pressed, the word goes with the words as its note; Issue #2443: pressed again, it is taken back.
    fireEvent.click(within(itemCard).getByRole('button', { name: /^seen/ }));
    expect(sendButton(itemCard)).toHaveAccessibleName('Send “seen”');
    fireEvent.click(within(itemCard).getByRole('button', { name: /^seen/ }));
    expect(within(itemCard).getByRole('button', { name: /^seen/ })).not.toBePressed();
    expect(sendButton(itemCard)).toHaveAccessibleName('Send my own answer');
    fireEvent.click(within(itemCard).getByRole('button', { name: /^seen/ }));
    await act(async () => { fireEvent.click(sendButton(itemCard)); });
    expect(host.rule).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'main-1', word: 'seen', comment: 'I object, because…' }));
  });

  it('Issue #2439: chooses nothing for the owner on a decision, not its recommended word, not its only one: the button is inert until the owner chooses or types', async () => {
    const host = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    const itemCard = show(makeItem('main-1', 'Merge it?', { options: [words('approve', 'merge it', true)] }));
    expect(within(itemCard).getByRole('button', { name: /^approve/ })).not.toBePressed();
    expect(within(itemCard).getByText('Recommended')).toBeInTheDocument();
    expect(sendButton(itemCard)).toHaveAccessibleName('Choose a word or type your answer');
    expect(sendButton(itemCard)).toHaveAttribute('aria-disabled', 'true');
    expect(host.rule).not.toHaveBeenCalled();
  });

  it('Issue #2439: says what an item that lists no word waits for: the owner\'s answer', () => {
    const itemCard = show(makeItem('main-1', 'Anything to add?', { options: [] }));
    expect(sendButton(itemCard)).toHaveAccessibleName('Type your answer');
    expect(sendButton(itemCard)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(comment(itemCard), { target: { value: 'No.' } });
    expect(sendButton(itemCard)).toHaveAccessibleName('Send my own answer');
  });

  it('reads an item from a Tower that gives no kind as a decision', () => {
    const itemCard = show(makeItem('main-1', 'Merge it?'));
    expect(within(itemCard).getByRole('group', { name: 'Your word' })).toBeInTheDocument();
  });

  it.each([
    ['one Tower calls unknown', { kind: 'unknown' as const, kindWritten: 'urgent', writable: false }, 'urgent'],
    ['a newer Tower knows and this page does not', { kind: 'incident' as never, writable: false }, 'incident'],
  ])('names a kind %s, takes no word, and takes a question', (_case, overrides, written) => {
    const itemCard = show(makeItem('main-1', 'What now?', { questionTo: 'main', ...overrides }));
    expect(within(itemCard).getByRole('note')).toHaveTextContent(
      `This item's kind, ${written}, is not one the tab knows (decision, task, information or operational), so it takes no word until the kind is fixed. You can still ask about it.`,
    );
    expect(wordsIn(itemCard)).toHaveLength(0);
    expect(within(itemCard).queryByRole('button', { name: /^(Send|Choose one)/ })).not.toBeInTheDocument();
    expect(within(itemCard).getByRole('list', { name: 'Options' })).toHaveTextContent('approve');
    expect(within(itemCard).queryByText('Recommended')).not.toBeInTheDocument();
    expect(within(itemCard).getByRole('textbox', { name: 'Ask main' })).toBeInTheDocument();
  });

  it('says a kind line with no kind names none', () => {
    const itemCard = show(makeItem('main-1', 'What now?', { questionTo: 'main', kind: 'unknown', kindWritten: '', writable: false }));
    expect(within(itemCard).getByRole('note')).toHaveTextContent(
      "This item's **Kind:** line names no kind (decision, task, information or operational), so it takes no word until the kind is fixed. You can still ask about it.",
    );
    expect(wordsIn(itemCard)).toHaveLength(0);
  });

  it('shows the kind as written as text, never as markup', () => {
    const itemCard = show(makeItem('main-1', 'What now?', { kind: 'unknown', kindWritten: '<img src=x onerror=alert(1)>', writable: false }));
    expect(itemCard.querySelector('img')).toBeNull();
    expect(within(itemCard).getByRole('note')).toHaveTextContent('<img src=x onerror=alert(1)>');
  });
});

describe('two workspaces with the same item id', () => {
  function showBoth() {
    const codev = fakeDecisionsHost();
    const shop = fakeDecisionsHost();
    render(
      <>
        <Workspace name="codev" host={codev} initial={openSection('v1', makeItem('main-1', 'Merge PR 51?'))} />
        <Workspace name="shop api" host={shop} initial={openSection('v1', makeItem('main-1', 'Merge PR 321?'))} />
      </>,
    );
    return { codev, shop };
  }

  it('keeps their drafts apart', () => {
    showBoth();
    fireEvent.change(comment(card('codev', 'Merge PR 51?')), { target: { value: 'codev word' } });
    expect(comment(card('shop api', 'Merge PR 321?'))).toHaveValue('');
    fireEvent.change(comment(card('shop api', 'Merge PR 321?')), { target: { value: 'shop word' } });
    expect(comment(card('codev', 'Merge PR 51?'))).toHaveValue('codev word');
  });

  it('rules each through its own workspace\'s host', async () => {
    const { codev, shop } = showBoth();
    shop.rule.mockResolvedValueOnce({ kind: 'document', document: fullDocument('v2') });
    const shopCard = card('shop api', 'Merge PR 321?');
    fireEvent.click(within(shopCard).getByRole('button', { name: /rework/ }));
    await act(async () => {
      fireEvent.click(within(shopCard).getByRole('button', { name: 'Send “rework”' }));
    });
    expect(shop.rule).toHaveBeenCalledWith(expect.objectContaining({ id: 'main-1', word: 'rework' } satisfies Partial<DecisionsRuleRequest>));
    expect(codev.rule).not.toHaveBeenCalled();
    expect(card('codev', 'Merge PR 51?')).toBeInTheDocument();
  });

  it('gives their cards different DOM ids, each the anchor of its scope', () => {
    showBoth();
    const codevCard = card('codev', 'Merge PR 51?');
    const shopCard = card('shop api', 'Merge PR 321?');
    expect(codevCard.id).toBe(decisionCardDomId('main-1', 'codev'));
    expect(shopCard.id).toBe(decisionCardDomId('main-1', 'shop api'));
    expect(document.getElementById(decisionCardDomId('main-1', 'shop api'))).toBe(shopCard);
  });

  it('holds a draft whose item left, naming its workspace, until it is discarded', () => {
    showBoth();
    fireEvent.change(comment(card('shop api', 'Merge PR 321?')), { target: { value: 'wait for CI' } });
    act(() => setters.get('shop api')?.(openSection('v2')));

    const held = screen.getByRole('article', { name: 'Held draft for main-1 in shop api' });
    expect(within(held).getByText('shop api ›')).toBeInTheDocument();
    // Issue #2439: the page chose no word, so the owner's words are all that is held.
    expect(held.querySelector('pre')?.textContent).toBe('wait for CI');
    expect(screen.getByRole('region', { name: 'Held drafts in shop api' })).toContainElement(held);
    // The other workspace's item of the same id is untouched.
    expect(card('codev', 'Merge PR 51?')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Held drafts in codev' })).not.toBeInTheDocument();

    fireEvent.click(within(held).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('article', { name: 'Held draft for main-1 in shop api' })).not.toBeInTheDocument();
  });

  it('holds a draft when its workspace stops, saying so, until it is discarded', () => {
    render(<Workspace name="shop api" host={fakeDecisionsHost()} initial={openSection('v1', makeItem('main-1', 'Merge PR 321?'))} gone="workspace-stopped" />);
    fireEvent.change(comment(card('shop api', 'Merge PR 321?')), { target: { value: 'wait for CI' } });
    // The page's read no longer lists the workspace: there is no document, and it is known to be gone.
    act(() => setters.get('shop api')?.(null));

    const held = screen.getByRole('article', { name: 'Held draft for main-1 in shop api' });
    expect(within(held).getByRole('note')).toHaveTextContent('Its workspace is no longer running, so this draft was not sent.');
    expect(held.querySelector('pre')?.textContent).toBe('wait for CI');
    fireEvent.click(within(held).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('article', { name: 'Held draft for main-1 in shop api' })).not.toBeInTheDocument();
  });

  it('points from a card still shown to its held draft at the top of the Attention list, not the tab', () => {
    showBoth();
    fireEvent.change(comment(card('codev', 'Merge PR 51?')), { target: { value: 'my draft' } });
    act(() => setters.get('codev')?.(openSection('v2', makeItem('main-1', 'Merge PR 51?', { currentRuling: 'approve', writable: false }))));

    expect(within(card('codev', 'Merge PR 51?')).getByText(/^An unsent draft for this item is held at the top of the Attention list\./))
      .toBeInTheDocument();
  });
});

describe('decisionCardDomId', () => {
  it('is the item id alone without a scope, and both with one', () => {
    expect(decisionCardDomId('main-3')).toBe('decisions-item:main-3');
    expect(decisionCardDomId('main-3', 'codev')).toBe('decisions-item:codev:main-3');
  });

  it('keeps every pair of scope and id apart, and holds no whitespace', () => {
    const ids = [
      decisionCardDomId('b-c', 'a'),
      decisionCardDomId('c', 'a-b'),
      decisionCardDomId('b:c', 'a'),
      decisionCardDomId('c', 'a:b'),
      decisionCardDomId('a:main-1'),
      decisionCardDomId('main-1', 'a'),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(decisionCardDomId('main 1', 'my shop')).not.toMatch(/\s/);
  });

  it('is the anchor of the Decisions tab\'s cards: unscoped, once per id, focusable by script only', async () => {
    const host = fakeDecisionsHost();
    host.read.mockResolvedValue({
      kind: 'document',
      document: fullDocument(
        'v1',
        makeItem('main-3', 'First?'),
        makeItem('main-3', 'Second with the same id?', { problems: ['duplicate-id'], writable: false }),
        makeItem('', 'No id?', { problems: ['id-missing'], writable: false }),
      ),
    });
    render(<DecisionsView host={host} isActive />);

    const first = await screen.findByRole('article', { name: 'First?' });
    expect(first.id).toBe(decisionCardDomId('main-3'));
    expect(first).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('article', { name: 'Second with the same id?' })).not.toHaveAttribute('id');
    expect(screen.getByRole('article', { name: 'No id?' })).not.toHaveAttribute('id');
    expect(screen.getByRole('article', { name: 'No id?' })).not.toHaveAttribute('tabindex');
  });
});

describe('decisionCardKeys', () => {
  it('keys each item by its id and occurrence, and anchors the first card of each id', () => {
    const items = [makeItem('main-3', 'A?'), makeItem('main-4', 'B?'), makeItem('main-3', 'C?'), makeItem('', 'D?'), makeItem('', 'E?')];
    expect(decisionCardKeys(items)).toEqual([
      { key: 'main-3#0', anchored: true },
      { key: 'main-4#0', anchored: true },
      { key: 'main-3#1', anchored: false },
      { key: '#0', anchored: true },
      { key: '#1', anchored: false },
    ]);
  });
});

describe('the markdown\'s styles outside the Decisions view', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'styles.css'), 'utf8');

  it('key the renderer\'s theme and image clamp on the markdown\'s own wrapper, not the view', () => {
    expect(css).not.toMatch(/\.decisions-view\s+\.codev-artifact-canvas-rendered/);
    expect(css).toMatch(/\.decisions-markdown \.codev-artifact-canvas-rendered \{[^}]*--codev-canvas-foreground/);
    expect(css).toMatch(/\.decisions-markdown \.codev-artifact-canvas-rendered img \{[^}]*max-width: 100%;[^}]*max-height: 480px;/);
  });

  it('apply to a card in another tree, whose markdown carries that wrapper', () => {
    render(<Workspace name="codev" host={fakeDecisionsHost()} initial={openSection('v1', makeItem('main-1', 'Q?', { bodyMarkdown: 'Some *text*' }))} />);
    const rendered = card('codev', 'Q?').querySelector('.codev-artifact-canvas-rendered');
    expect(rendered?.parentElement).toHaveClass('decisions-markdown');
    expect(card('codev', 'Q?').closest('.decisions-view')).toBeNull();
  });
});

describe('a workspace image the browser refuses', () => {
  it('keeps the "Image not loaded" note, with a tooltip that claims no cause', async () => {
    // jsdom has no object URLs (as in DecisionsView.images.test.tsx).
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() });
    const host = fakeDecisionsHost();
    host.image.mockResolvedValue({ kind: 'image', blob: new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }) });
    render(<Workspace name="codev" host={host} initial={openSection('v1', makeItem('main-1', 'Q?', { bodyMarkdown: '![Shot](shot.png)' }))} />);

    const image = screen.getByRole('img', { name: 'Shot' });
    await waitFor(() => expect(image).toHaveAttribute('src', 'blob:shot'));
    // A page whose content policy refuses `blob:` images, like a file that is not an image, fires `error`.
    fireEvent.error(image);
    const note = screen.getByText('Image not loaded').parentElement;
    expect(note).toHaveTextContent('Image not loaded Shot shot.png');
    expect(note).toHaveAttribute('title', 'The browser did not show this image.');
  });
});

describe('Issue #2439: freshDraft, the card before the owner touches it, chooses no word', () => {
  const option = (word: string, recommended: boolean) => ({ word, description: '', recommended });
  const chosen = (overrides: Partial<DecisionItem>) => freshDraft(makeItem('main-1', 'Q?', overrides)).word;

  it.each([
    ['a decision', { kind: 'decision' as const }],
    ['an item from a Tower that gives no kind (a decision)', {}],
    ['an operational item', { kind: 'operational' as const }],
    ['a decision with one word, recommended', { options: [option('approve', true)] }],
    ['a task with one word', { kind: 'task' as const, options: [option('done', true)] }],
    ['a task with several words', { kind: 'task' as const, options: [option('done', true), option('cannot', false)] }],
    ['an information item (its seen)', { kind: 'information' as const, options: [option('seen', true)] }],
    ['an item that offers no words', { options: [] }],
  ])('chooses nothing for %s', (_case, overrides) => {
    expect(chosen(overrides)).toBeUndefined();
  });

  it('is a draft with the item\'s question and an empty note, nothing more', () => {
    expect(freshDraft(makeItem('main-1', 'Merge it?'))).toEqual({ question: 'Merge it?', comment: '' });
  });
});

describe('Issue #2431: notKnownOutcome, what a document says of a ruling whose outcome was not known', () => {
  const sent = (word: string | undefined, comment: string) => ({ question: 'Q?', comment, ...(word !== undefined && { word }) });
  const ruledWith = (currentRuling: string) => openSection('v2', makeItem('main-1', 'Q?', { currentRuling, writable: false }));

  it.each([
    ['a word alone', sent('approve', ''), 'approve'],
    ['a note alone', sent(undefined, '  not yet  '), 'not yet'],
    ['a word and a note', sent('approve', 'ship it'), 'approve\n\nship it'],
    ['a word and a two-line note written back with CRLF', sent('approve', 'ship it\nafter CI'), 'approve\r\n\r\nship it\r\nafter CI'],
    ['a note sent with CRLF, written back with LF', sent('approve', 'ship it\r\nafter CI'), 'approve\n\nship it\nafter CI'],
    ['a note with a lone CR', sent(undefined, 'a\rb'), 'a\nb'],
  ])('is done when the item is ruled with exactly what was sent: %s', (_case, draft, ruling) => {
    expect(notKnownOutcome(ruledWith(ruling), undefined, 'main-1', draft)).toBe('done');
  });

  it.each([
    ['another word', sent('approve', ''), 'rework'],
    ['the word with another note', sent('approve', 'ship it'), 'approve\n\nhold it'],
    ['the word without the note sent', sent('approve', 'ship it'), 'approve'],
  ])('holds it as ruled when the item is ruled with %s', (_case, draft, ruling) => {
    expect(notKnownOutcome(ruledWith(ruling), undefined, 'main-1', draft)).toBe('ruled');
  });

  it('is open while the item still takes a word', () => {
    expect(notKnownOutcome(openSection('v2', makeItem('main-1', 'Q?')), undefined, 'main-1', sent('approve', ''))).toBe('open');
  });

  it.each([
    ['gone', openSection('v2'), undefined, 'gone'],
    ['duplicated', openSection('v2',
      makeItem('main-1', 'Q?', { problems: ['duplicate-id'], writable: false }),
      makeItem('main-1', 'Q2?', { problems: ['duplicate-id'], writable: false })), undefined, 'duplicate'],
    ['not writable', openSection('v2', makeItem('main-1', 'Q?', { problems: ['your-word-multiple'], writable: false })), undefined, 'not-writable'],
    ['in a missing file', null, 'file-missing' as const, 'file-missing'],
    ['in a stopped workspace', null, 'workspace-stopped' as const, 'workspace-stopped'],
  ])('gives the reason to hold it when the item is %s', (_case, doc, gone, reason) => {
    expect(notKnownOutcome(doc, gone, 'main-1', sent('approve', ''))).toBe(reason);
  });
});

describe('Issue #2431: a card that takes a word, as a keyboard and a screen reader find it', () => {
  const askingHost = () => ({ ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() });
  const show = (item: DecisionItem, host: DecisionsViewHost = askingHost()) => {
    render(<Workspace name="codev" host={host} initial={openSection('v1', item)} />);
    return card('codev', item.question);
  };
  const merge = (overrides: Partial<DecisionItem> = {}) => makeItem('main-1', 'Merge it?', {
    bodyMarkdown: 'The body.',
    questionTo: 'main',
    options: [
      { word: 'approve', description: 'merge it', recommended: true },
      { word: 'rework', description: 'send it back', recommended: false },
      { word: 'hold', description: '', recommended: false },
    ],
    ...overrides,
  });
  const follows = (earlier: Element, later: Element) => Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('names each word by the word and its Recommended tag, and describes it by its meaning', () => {
    const itemCard = show(merge());
    const approve = within(itemCard).getByRole('button', { name: 'approve Recommended' });
    expect(approve).toHaveAccessibleDescription('merge it');
    expect(within(itemCard).getByRole('button', { name: 'rework' })).toHaveAccessibleDescription('send it back');
    expect(within(itemCard).getByRole('button', { name: 'hold' })).toHaveAccessibleDescription('');
  });

  it('draws a word as separate parts a host may lay out: the mark, the word, its tag, its meaning', () => {
    const itemCard = show(merge());
    const parts = (word: string) => [...within(itemCard).getByRole('button', { name: new RegExp(`^${word}`) }).children]
      .map(part => `${part.className}: ${part.textContent}`);
    expect(parts('approve')).toEqual(['decisions-choice-mark: ', 'decisions-option-word: approve', 'decisions-badge: Recommended', 'decisions-option-desc: merge it']);
    expect(parts('rework')).toEqual(['decisions-choice-mark: ', 'decisions-option-word: rework', 'decisions-option-desc: send it back']);
    expect(parts('hold')).toEqual(['decisions-choice-mark: ', 'decisions-option-word: hold']);
    // Spaces between the parts, so the text reads as words when copied.
    const text = (word: string) => within(itemCard).getByRole('button', { name: new RegExp(`^${word}`) }).textContent;
    expect(text('approve')).toBe('approve Recommended merge it');
    expect(text('rework')).toBe('rework send it back');
    expect(text('hold')).toBe('hold');
  });

  it('Issue #2443: says which word is chosen, and a chosen word pressed again is taken back; there is no Clear choice', () => {
    const itemCard = show(merge());
    const approve = within(itemCard).getByRole('button', { name: 'approve Recommended' });
    const rework = within(itemCard).getByRole('button', { name: 'rework' });
    expect(wordsIn(itemCard).map(word => word.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
    expect(within(itemCard).getByText('Nothing is chosen for you. Press a word again to take it back.')).toBeInTheDocument();
    fireEvent.click(approve);
    expect(approve).toBePressed();
    expect(within(itemCard).getByRole('button', { name: 'approve Recommended', pressed: true })).toBe(approve);
    // Chosen, it no longer says nothing is chosen: only the way back.
    expect(itemCard.querySelector('.decisions-choices-hint')).toHaveTextContent(/^Press a word again to take it back\.$/);
    expect(within(itemCard).queryByRole('button', { name: 'Clear choice' })).not.toBeInTheDocument();
    fireEvent.click(rework);
    expect(wordsIn(itemCard).map(word => word.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    fireEvent.click(rework);
    expect(wordsIn(itemCard).map(word => word.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
    expect(sendButton(itemCard)).toHaveAccessibleName('Choose a word or type your answer');
    expect(itemCard.querySelector('.decisions-choices-hint')).toHaveTextContent(/^Nothing is chosen for you\. Press a word again to take it back\.$/);
  });

  it('keeps the item\'s body and its form apart, neither inside the other', () => {
    const itemCard = show(merge());
    const body = itemCard.querySelector('.decisions-card-body')!;
    const form = itemCard.querySelector('.decisions-form')!;
    expect(body.contains(form) || form.contains(body)).toBe(false);
    expect(follows(body, form)).toBe(true);
  });

  it('groups the words under their legend, each inert (and still focusable) only while the ruling is out', async () => {
    const host = askingHost();
    let answer!: (result: Awaited<ReturnType<DecisionsViewHost['rule']>>) => void;
    host.rule.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const itemCard = show(merge(), host);
    const group = within(itemCard).getByRole('group', { name: 'Your word' });
    expect(wordsIn(group)).toHaveLength(3);
    for (const word of wordsIn(group)) expect(word).not.toHaveAttribute('aria-disabled');
    const approve = within(itemCard).getByRole('button', { name: 'approve Recommended' });
    fireEvent.click(approve);
    await act(async () => { fireEvent.click(sendButton(itemCard)); });
    for (const word of wordsIn(group)) {
      expect(word).toHaveAttribute('aria-disabled', 'true');
      expect(word).toBeEnabled();
    }
    // A press while it is out changes nothing: the word sent stays chosen.
    fireEvent.click(approve);
    expect(approve).toBePressed();
    await act(async () => { answer({ kind: 'refused', code: 'item-changed', message: 'The item changed; read it again.' }); });
    for (const word of wordsIn(group)) expect(word).not.toHaveAttribute('aria-disabled');
  });

  it('is in tab order: each word, the box, the send button, Ask its architect (Issue #2443: each word a stop of its own)', () => {
    const itemCard = show(merge());
    fireEvent.click(within(itemCard).getByRole('button', { name: 'approve Recommended' }));
    const order = [
      within(itemCard).getByRole('button', { name: 'approve Recommended' }),
      within(itemCard).getByRole('button', { name: 'rework' }),
      within(itemCard).getByRole('button', { name: 'hold' }),
      comment(itemCard),
      sendButton(itemCard),
      within(itemCard).getByRole('button', { name: 'Ask its architect' }),
    ];
    for (let i = 1; i < order.length; i += 1) expect(follows(order[i - 1]!, order[i]!)).toBe(true);
    for (const control of order) expect(control).not.toHaveAttribute('tabindex');
    for (const word of order.slice(0, 3)) expect(word).toHaveAttribute('type', 'button');
  });
});

/** Issue #2439: an `ask` that answers when the test says. */
function deferredAsk() {
  let answer!: (result: Awaited<ReturnType<NonNullable<DecisionsViewHost['ask']>>>) => void;
  const ask = vi.fn<NonNullable<DecisionsViewHost['ask']>>(() => new Promise(resolve => { answer = resolve; }));
  return { ask, answer: (result: Parameters<typeof answer>[0]) => answer(result) };
}

describe('Issue #2439: one box, and Ask its architect sends what is in it', () => {
  const follows = (earlier: Element, later: Element) => Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
  const askingHost = () => ({ ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() });
  const show = (item: DecisionItem, host: DecisionsViewHost = askingHost()) => {
    render(<Workspace name="codev" host={host} initial={openSection('v1', item)} />);
    return card('codev', item.question);
  };
  const merge = (overrides: Partial<DecisionItem> = {}) => makeItem('main-1', 'Merge it?', { questionTo: 'main', ...overrides });
  const askButton = (itemCard: HTMLElement) => within(itemCard).getByRole('button', { name: /^(Ask its architect|Asking…)$/ });
  const textboxes = () => screen.getAllByRole('textbox');

  it('labels its one box as the owner\'s own words, a question among them', () => {
    const itemCard = show(merge());
    expect(within(itemCard).getAllByRole('textbox')).toEqual([comment(itemCard)]);
    expect(comment(itemCard)).toHaveAttribute('placeholder', 'Your own answer, a note, or a question');
    expect(follows(comment(itemCard), sendButton(itemCard))).toBe(true);
    expect(follows(sendButton(itemCard), askButton(itemCard))).toBe(true);
  });

  it('sends the typed text as one question: no second box at any moment, the word still chosen, nothing ruled, the box empty with the focus in it', async () => {
    const { ask, answer } = deferredAsk();
    const host = { ...fakeDecisionsHost(), ask };
    const asked = { ...merge(), qa: [{ kind: 'asked' as const, number: 1, time: 't', markdown: 'Why rework?', answered: false, to: 'main', delivery: 'delivered' as const }] };
    const itemCard = show(merge(), host);
    const boxes = new Set<number>();
    const observer = new MutationObserver(() => { boxes.add(textboxes().length); });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    try {
      fireEvent.click(within(itemCard).getByRole('button', { name: /^rework/ }));
      fireEvent.change(comment(itemCard), { target: { value: 'Why rework?' } });
      await act(async () => { fireEvent.click(askButton(itemCard)); });
      expect(ask).toHaveBeenCalledExactlyOnceWith({ id: 'main-1', question: 'Why rework?', requestId: expect.any(String) });
      expect(comment(itemCard)).toHaveFocus();
      expect(comment(itemCard)).toHaveAttribute('readonly');
      await act(async () => { answer({ kind: 'document', document: fullDocument('v2', asked) }); });
    } finally {
      observer.disconnect();
    }
    expect([...boxes]).toEqual([1]);
    expect(textboxes()).toEqual([comment(itemCard)]);
    expect(comment(itemCard)).toHaveValue('');
    expect(comment(itemCard)).toHaveFocus();
    expect(within(itemCard).getByRole('list', { name: 'Questions and answers' })).toHaveTextContent('Why rework?');
    expect(within(itemCard).getByRole('button', { name: /^rework/ })).toBePressed();
    expect(host.rule).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledOnce();
  });

  it('with the box empty, is inert but keeps its place in tab order: a press puts the focus in the box and sends nothing', async () => {
    const host = askingHost();
    const itemCard = show(merge(), host);
    expect(askButton(itemCard)).toHaveAttribute('aria-disabled', 'true');
    expect(askButton(itemCard)).not.toBeDisabled();
    expect(askButton(itemCard)).not.toHaveAttribute('tabindex');
    fireEvent.change(comment(itemCard), { target: { value: '   ' } });
    askButton(itemCard).focus();
    await act(async () => { fireEvent.click(askButton(itemCard)); });
    expect(comment(itemCard)).toHaveFocus();
    expect(host.ask).not.toHaveBeenCalled();
    expect(host.rule).not.toHaveBeenCalled();
    expect(textboxes()).toHaveLength(1);
    fireEvent.change(comment(itemCard), { target: { value: 'Why?' } });
    expect(askButton(itemCard)).not.toHaveAttribute('aria-disabled');
  });

  it('sends no question with the word: Send gives the chosen word with the box as its note', async () => {
    const host = askingHost();
    host.rule.mockResolvedValueOnce({ kind: 'document', document: fullDocument('v2') });
    const itemCard = show(merge(), host);
    fireEvent.click(within(itemCard).getByRole('button', { name: /^approve/ }));
    fireEvent.change(comment(itemCard), { target: { value: 'after CI' } });
    await act(async () => { fireEvent.click(within(itemCard).getByRole('button', { name: 'Send “approve”' })); });
    expect(host.rule).toHaveBeenCalledExactlyOnceWith({ id: 'main-1', fingerprint: 'fp-main-1', word: 'approve', comment: 'after CI' });
    expect(host.ask).not.toHaveBeenCalled();
  });

  it('keeps the text of a refused question, with the reason under the box', async () => {
    const host = askingHost();
    host.ask.mockResolvedValueOnce({ kind: 'refused', code: 'no-recipient', message: 'Nobody can be asked about main-1.' });
    const itemCard = show(merge(), host);
    fireEvent.change(comment(itemCard), { target: { value: 'Why?' } });
    await act(async () => { fireEvent.click(askButton(itemCard)); });
    const reason = within(itemCard).getByRole('alert');
    expect(reason).toHaveTextContent('Nobody can be asked about main-1.');
    expect(follows(comment(itemCard), reason)).toBe(true);
    expect(comment(itemCard)).toHaveValue('Why?');
    expect(askButton(itemCard)).toHaveTextContent('Ask its architect');
  });

  it('reads correctly while its ruling\'s outcome is not known: the box read-only, the button inert', async () => {
    const host = askingHost();
    host.rule.mockResolvedValueOnce({ kind: 'not-known', message: 'Tower did not answer.' });
    const itemCard = show(merge(), host);
    fireEvent.click(within(itemCard).getByRole('button', { name: /^approve/ }));
    fireEvent.change(comment(itemCard), { target: { value: 'after CI' } });
    await act(async () => { fireEvent.click(within(itemCard).getByRole('button', { name: 'Send “approve”' })); });
    expect(within(itemCard).getByRole('button', { name: 'Read again' })).toBeInTheDocument();
    expect(comment(itemCard)).toHaveAttribute('readonly');
    expect(askButton(itemCard)).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { fireEvent.click(askButton(itemCard)); });
    expect(host.ask).not.toHaveBeenCalled();
  });

  it('points to a held draft of its item as a draft, one unsent draft whatever was held', () => {
    const handlers = { onEdit: vi.fn(), onSubmit: vi.fn(), onReadAgain: vi.fn(), onShowHeld: vi.fn(), question: { onEdit: vi.fn(), onAsk: vi.fn(), onAskNote: vi.fn() } };
    const held = [{ key: 1, kind: 'question' as const, id: 'main-1', question: 'Merge it?', text: 'Why?', reason: 'gone' as const }];
    render(
      <DecisionsHostProvider host={fakeDecisionsHost()}>
        <DecisionCard item={merge()} ruling={{ ...NO_RULINGS, held }} handlers={handlers} />
      </DecisionsHostProvider>,
    );
    expect(screen.getByRole('article', { name: 'Merge it?' })).toHaveTextContent('An unsent draft for this item is held at the top of the tab.');
  });

  it('gives way, under the buttons, to the reason where nobody can be asked about the item, its placeholder offering no question', () => {
    const itemCard = show(merge({ questionTo: null }));
    expect(within(itemCard).queryByRole('button', { name: 'Ask its architect' })).toBeNull();
    const reason = within(itemCard).getByText('main is not an architect in this workspace, so there is nobody to ask.');
    expect(follows(sendButton(itemCard), reason)).toBe(true);
    expect(comment(itemCard)).toHaveAttribute('placeholder', 'Your own answer, or a note');
  });

  it.each([
    ['from a Tower that takes no questions', merge({ questionTo: undefined }), askingHost()],
    ['on a page that sends none', merge(), fakeDecisionsHost()],
  ])('is not there %s, and neither is the reason', (_case, item, host) => {
    const itemCard = show(item, host);
    expect(within(itemCard).queryByRole('button', { name: 'Ask its architect' })).toBeNull();
    expect(itemCard.querySelector('.decisions-ask-none, .decisions-ask')).toBeNull();
    expect(comment(itemCard)).toHaveAttribute('placeholder', 'Your own answer, or a note');
  });

  it('is not there on a card that takes no word: its question box shows as it always has, above where the words would be', () => {
    const itemCard = show(merge({ kind: 'later' as DecisionItem['kind'], kindWritten: 'later', writable: false }));
    expect(within(itemCard).queryByRole('button', { name: 'Ask its architect' })).toBeNull();
    const box = within(itemCard).getByRole('textbox', { name: 'Ask main' });
    expect(follows(box, within(itemCard).getByRole('list', { name: 'Options' }))).toBe(true);
  });
});

describe('Issue #2439: reconcile carries a question typed on an item into its one box once the item takes a word', () => {
  const doc = (overrides: Partial<DecisionItem> = {}) => openSection('v1', makeItem('main-1', 'Merge it?', { questionTo: 'main', ...overrides }));
  const typed = (text: string) => new Map([['main-1', { title: 'Merge it?', text }]]);

  it('puts the question in the box', () => {
    const after = reconcile({ ...NO_RULINGS, questions: typed('Why?') }, doc(), null);
    expect(after.questions.size).toBe(0);
    expect(after.drafts.get('main-1')).toEqual({ question: 'Merge it?', comment: 'Why?' });
    expect(reconcile(after, doc(), null)).toBe(after);
  });

  it('puts the note first and the question on a new line, keeping the word chosen', () => {
    const drafts = new Map([['main-1', { question: 'Merge it?', word: 'rework', comment: 'after CI' }]]);
    const after = reconcile({ ...NO_RULINGS, drafts, questions: typed('Why?') }, doc(), null);
    expect(after.drafts.get('main-1')).toEqual({ question: 'Merge it?', word: 'rework', comment: 'after CI\nWhy?' });
    expect(after.questions.size).toBe(0);
  });

  it('drops an empty question and leaves the box as it was', () => {
    const after = reconcile({ ...NO_RULINGS, questions: typed('  ') }, doc(), null);
    expect(after.questions.size).toBe(0);
    expect(after.drafts.size).toBe(0);
  });

  it('waits while the question is in flight, and leaves it where the item takes no word', () => {
    const asking = { ...NO_RULINGS, questions: typed('Why?'), asking: new Set(['main-1']) };
    expect(reconcile(asking, doc(), null)).toBe(asking);
    const noWord = { ...NO_RULINGS, questions: typed('Why?') };
    expect(reconcile(noWord, doc({ writable: false, problems: ['your-word-missing'] }), null)).toBe(noWord);
  });
});
