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
import { freshDraft, notKnownOutcome } from '../components/decisions/rulingState.js';
import { fakeDecisionsHost } from './fakeHost.js';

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
  return within(within_).getByRole('textbox', { name: 'Optional note' });
}

/** Issue #2431: the send button, whatever it sends (`Send "approve"`, `Send note`, `Choose one`). */
function sendButton(within_: HTMLElement): HTMLElement {
  return within(within_).getByRole('button', { name: /^(Send |Choose one$)/ });
}

describe('a DecisionCard in another tree', () => {
  it('rules through its host and hands the returned document on, clearing the draft', async () => {
    const host = fakeDecisionsHost();
    const merge = makeItem('main-1', 'Merge PR 51?');
    host.rule.mockResolvedValueOnce({ kind: 'document', document: fullDocument('v2') });
    render(<Workspace name="codev" host={host} initial={openSection('v1', merge)} />);

    const mergeCard = card('codev', 'Merge PR 51?');
    fireEvent.click(within(mergeCard).getByRole('radio', { name: /approve/ }));
    fireEvent.change(comment(mergeCard), { target: { value: '  ship it  ' } });
    await act(async () => {
      fireEvent.click(within(mergeCard).getByRole('button', { name: 'Send "approve"' }));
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
    const box = (scope: string) => within(card(scope, 'Q?')).getByRole('textbox', { name: 'Ask main' });
    fireEvent.change(box('codev'), { target: { value: 'Why?' } });
    fireEvent.change(box('shop'), { target: { value: 'How?' } });
    await act(async () => { fireEvent.click(within(card('codev', 'Q?')).getByRole('button', { name: 'Ask' })); });

    expect(codev.ask).toHaveBeenCalledExactlyOnceWith({ id: 'main-1', question: 'Why?', requestId: expect.any(String) });
    expect(shop.ask).not.toHaveBeenCalled();
    expect(within(card('codev', 'Q?')).getByText('Sending to main…')).toBeInTheDocument();
    expect(box('codev')).toHaveValue('');
    expect(box('shop')).toHaveValue('How?');
  });

  it('refuses to render its markdown outside a DecisionsHostProvider', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ruling = { drafts: new Map(), held: [], submitting: new Set<string>(), notKnown: new Map(), questions: new Map(), asking: new Set<string>(), sendingHeld: new Set<number>(), sentWithRuling: [], replies: new Map(), replying: new Set<string>(), ending: new Set<string>(), tracking: new Set<string>(), endRefusals: new Map(), nextHeldKey: 0 };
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
      const ruling = { drafts: new Map(), held: [], submitting: new Set<string>(), notKnown: new Map(), questions: new Map(), asking: new Set<string>(), sendingHeld: new Set<number>(), sentWithRuling: [], replies: new Map(), replying: new Set<string>(), ending: new Set<string>(), tracking: new Set<string>(), endRefusals: new Map(), nextHeldKey: 0 };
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
    ['information', 'Information', 'When you have read it', false],
  ] as const)('a %s (%s) labels its word "%s", Recommended only where the words are a choice; its kind is its group\'s heading, not on the card', (kind, _name, label, recommended) => {
    const options = kind === 'task'
      ? [words('done', 'you are signed in', true), words('cannot', 'say why in the comment', false)]
      : kind === 'information' ? [words('seen', 'close it', true)] : undefined;
    const itemCard = show(makeItem('main-1', 'What now?', { kind, questionTo: 'main', ...(options && { options }) }));
    expect(itemCard.querySelector('.decisions-kind, [data-kind]')).toBeNull();
    expect(within(itemCard).getByRole('radiogroup', { name: label })).toBeInTheDocument();
    expect(within(itemCard).queryAllByText('Recommended')).toHaveLength(recommended ? 1 : 0);
    // The line about passwords, once on a task, above both boxes (architect, 2026-12-11).
    const line = within(itemCard).queryAllByText('Do not type a password or key here.');
    expect(line).toHaveLength(kind === 'task' ? 1 : 0);
    if (kind === 'task') {
      const ask = within(itemCard).getByRole('textbox', { name: 'Ask main' });
      expect(line[0]!.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('chooses the only word of an information item or task, so one press of the send button gives it; Clear choice takes it away', async () => {
    const host = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    const seen = makeItem('main-1', 'The results', { kind: 'information', questionTo: 'main', options: [words('seen', 'close it', true)] });
    render(<Workspace name="codev" host={host} initial={openSection('v1', seen)} />);
    const itemCard = card('codev', 'The results');
    expect(within(itemCard).getByRole('radio', { name: /^seen/ })).toBeChecked();
    // Typing a comment keeps it chosen.
    fireEvent.change(comment(itemCard), { target: { value: 'thanks' } });
    expect(within(itemCard).getByRole('radio', { name: /^seen/ })).toBeChecked();
    fireEvent.click(within(itemCard).getByRole('button', { name: 'Clear choice' }));
    expect(within(itemCard).getByRole('radio', { name: /^seen/ })).not.toBeChecked();
    fireEvent.change(comment(itemCard), { target: { value: 'thanks, later' } });
    expect(within(itemCard).getByRole('radio', { name: /^seen/ })).not.toBeChecked();
    fireEvent.click(within(itemCard).getByRole('radio', { name: /^seen/ }));
    fireEvent.click(within(itemCard).getByRole('button', { name: 'Send "seen"' }));
    await waitFor(() => expect(host.rule).toHaveBeenCalledWith(expect.objectContaining({ id: 'main-1', word: 'seen', comment: 'thanks, later' })));
  });

  it('sends an untouched information item\'s only word with one press of the send button', async () => {
    const host = { ...fakeDecisionsHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    const seen = makeItem('main-1', 'The results', { kind: 'information', options: [words('seen', 'close it', true)] });
    render(<Workspace name="codev" host={host} initial={openSection('v1', seen)} />);
    fireEvent.click(within(card('codev', 'The results')).getByRole('button', { name: 'Send "seen"' }));
    await waitFor(() => expect(host.rule).toHaveBeenCalledWith(expect.objectContaining({ id: 'main-1', word: 'seen', comment: undefined })));
  });

  it('Issue #2431: chooses a decision\'s recommended word for the owner, its only one included', () => {
    const itemCard = show(makeItem('main-1', 'Merge it?', { options: [words('approve', 'merge it', true)] }));
    expect(within(itemCard).getByRole('radio', { name: /^approve/ })).toBeChecked();
    expect(sendButton(itemCard)).toHaveAccessibleName('Send "approve"');
    expect(sendButton(itemCard)).not.toHaveAttribute('aria-disabled');
  });

  it('reads an item from a Tower that gives no kind as a decision', () => {
    const itemCard = show(makeItem('main-1', 'Merge it?'));
    expect(within(itemCard).getByRole('radiogroup', { name: 'Your word' })).toBeInTheDocument();
  });

  it.each([
    ['one Tower calls unknown', { kind: 'unknown' as const, kindWritten: 'urgent', writable: false }, 'urgent'],
    ['a newer Tower knows and this page does not', { kind: 'incident' as never, writable: false }, 'incident'],
  ])('names a kind %s, takes no word, and takes a question', (_case, overrides, written) => {
    const itemCard = show(makeItem('main-1', 'What now?', { questionTo: 'main', ...overrides }));
    expect(within(itemCard).getByRole('note')).toHaveTextContent(
      `This item's kind, ${written}, is not one the tab knows (decision, task, information or operational), so it takes no word until the kind is fixed. You can still ask about it.`,
    );
    expect(within(itemCard).queryByRole('radio')).not.toBeInTheDocument();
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
    expect(within(itemCard).queryByRole('radio')).not.toBeInTheDocument();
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
    fireEvent.click(within(shopCard).getByRole('radio', { name: /rework/ }));
    await act(async () => {
      fireEvent.click(within(shopCard).getByRole('button', { name: 'Send "rework"' }));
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
    // Issue #2431: the keystroke made the page's chosen word the owner's, with the note.
    expect(held.querySelector('pre')?.textContent).toBe('approve\n\nwait for CI');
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
    expect(held.querySelector('pre')?.textContent).toBe('approve\n\nwait for CI');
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

describe('Issue #2431: freshDraft, the choice the page makes before the owner touches a card', () => {
  const option = (word: string, recommended: boolean) => ({ word, description: '', recommended });
  const chosen = (overrides: Partial<DecisionItem>) => freshDraft(makeItem('main-1', 'Q?', overrides)).word;

  it.each([
    ['a decision', { kind: 'decision' as const }, 'approve'],
    ['an item from a Tower that gives no kind (a decision)', {}, 'approve'],
    ['an operational item', { kind: 'operational' as const }, 'approve'],
    ['a decision whose recommended word is not its first', { options: [option('rework', false), option('approve', true)] }, 'approve'],
    ['a decision with no word marked recommended', { options: [option('approve', false), option('rework', false)] }, undefined],
    ['a task with one word', { kind: 'task' as const, options: [option('done', true)] }, 'done'],
    ['a task with several words', { kind: 'task' as const, options: [option('done', true), option('cannot', false)] }, undefined],
    ['an information item (its seen)', { kind: 'information' as const, options: [option('seen', true)] }, 'seen'],
    ['an item that offers no words', { options: [] }, undefined],
  ])('chooses for %s: %s', (_case, overrides, word) => {
    expect(chosen(overrides)).toBe(word);
  });

  it('is a draft with the item\'s question and an empty note, nothing more', () => {
    expect(freshDraft(makeItem('main-1', 'Merge it?'))).toEqual({ question: 'Merge it?', comment: '', word: 'approve' });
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
