/**
 * Spec 2045 Phase 6: the Decisions list as rendered. Rows (R2), expanding in place to the Decisions
 * tab's own card and ruling through the workspace's rule route (R3), held drafts at the top, the
 * failure and note lines (R2, R13a), an image that does not load (the card's note; the item can
 * still be ruled), and item content that stays inert (R19a). Spec 2294: the Stuck group.
 *
 * `fetch` is stubbed: the cards' host is the dashboard's own (`createDecisionsHost`), at each
 * workspace's `./workspace/<enc>/`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within, waitFor } from '@testing-library/react';
import type { DecisionItem, DecisionRequest, DecisionRequests, DecisionsDocument, MachineDecisionsReport } from '@cluesmith/codev-types';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import { pendingWord } from '@cluesmith/codev-workspace-views';
import { DecisionsPanel } from '../../src/machine/DecisionsPanel.js';
import type { DecisionsPanelProps } from '../../src/machine/DecisionsPanel.js';
import type { ReadSnapshot } from '../../src/machine/machineReads.js';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { ago, answerEntry, askedEntry, decisionsReport, decisionsWorkspace, HOUR, item, MIN, NOW, option, request, requestsOf, stuckManager, stuckTerminal, trackedOf } from './fixtures.js';

/** Issue #2443: a card's words: the buttons that say whether they are chosen. */
const wordsIn = (scope: HTMLElement) => within(scope).queryAllByRole<HTMLButtonElement>('button').filter(button => button.hasAttribute('aria-pressed'));

// A session opened from the Stuck group holds a terminal (xterm), which needs a canvas jsdom lacks: StuckSession.test.tsx.
vi.mock('../../src/components/Terminal.js', () => ({ Terminal: () => null }));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => jsonResponse(500, {}));
  vi.stubGlobal('fetch', fetchMock);
  (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'machine-test-key';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function snapshot(report: MachineDecisionsReport | null, failure: ReadSnapshot<MachineDecisionsReport>['failure'] = null): ReadSnapshot<MachineDecisionsReport> {
  return { data: report, readAt: report ? NOW - 5_000 : null, failure };
}

function renderPanel(report: MachineDecisionsReport | null, overrides: Partial<DecisionsPanelProps> = {}) {
  const onOpenIde = vi.fn();
  const onRuled = vi.fn();
  const onShowMachineManager = vi.fn();
  const props: DecisionsPanelProps = {
    snapshot: snapshot(report),
    now: NOW,
    ide: { available: true, reason: null },
    onOpenIde,
    onRuled,
    onShowMachineManager,
    conversationSetting: new ConversationSettingStore({ read: () => new Promise(() => {}), write: async (value) => value }),
    active: true,
    showReadProblem: true,
    ...overrides,
  };
  const view = render(<DecisionsPanel {...props} />);
  return { ...view, props, onOpenIde, onRuled, onShowMachineManager };
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.codev-machine-decision')];
}

/**
 * A row's ref: its link, or once an item's row is open (Issue #2443: the card's head then says it, so the row
 * drops its link) its fold control's name.
 */
function refOf(row: Element): string | undefined {
  const link = row.querySelector('.codev-machine-decision__ref');
  if (link) return link.textContent ?? undefined;
  return row.querySelector('.codev-machine-chevron')?.getAttribute('aria-label')?.replace(/^Hide /, '');
}

function rowFor(ref: string): HTMLElement {
  const row = rows().find((r) => refOf(r) === ref);
  if (!row) throw new Error(`No row ${ref}`);
  return row;
}

function expand(ref: string) {
  act(() => { fireEvent.click(screen.getByRole('button', { name: `Show ${ref}` })); });
}

/** Issue #2439: an open row's one box, its owner's words: a note, the owner's own answer, or a question sent by `Ask its architect`. */
function ownWords(within_: HTMLElement): HTMLElement {
  return within(within_).getByRole('textbox', { name: /^Your own answer/ });
}

/** The document the rule route answers with: `id` ruled with `word`. */
function ruledDocument(items: DecisionItem[], id: string, word: string): DecisionsDocument {
  return {
    path: 'codev/state/pending-decisions.md',
    version: 'v-after',
    items: items.map((i) => (i.id === id ? { ...i, currentRuling: word, writable: false } : i)),
    problems: [],
    ruledMarkdown: '',
  };
}

/** The one status line other than Issue #2431's done line, which is always there. */
function otherStatus(): HTMLElement {
  const lines = screen.getAllByRole('status').filter((line) => !line.classList.contains('codev-machine-decisions__done'));
  expect(lines).toHaveLength(1);
  return lines[0];
}

const ALPHA = '/Users/dev/alpha';
const BETA = '/Users/dev/beta';

describe('Spec 2045 Phase 6: the Decisions list as rendered', () => {
  it('lists the unruled items of every workspace, oldest first, each row with its ref, question, recommendation, age and icons', () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [
        item('main-2', { stamp: { raw: 'r', instant: ago(12 * MIN) } }),
        item('main-1', { currentRuling: 'approve', writable: false }),
      ]),
      decisionsWorkspace('beta', [item('review-7', { stamp: { raw: 'r', instant: ago(2 * HOUR) } })]),
    ]));
    expect(screen.getByRole('heading', { name: 'Attention' }).parentElement).toHaveTextContent('Attention· 2 waiting');
    expect(rows().map(refOf)).toEqual(['beta › review-7', 'alpha › main-2']);
    const row = rowFor('alpha › main-2');
    expect(row).toHaveTextContent('Question main-2?');
    expect(row).toHaveTextContent('main recommends approve');
    expect(row).toHaveTextContent('12 min');
    const dashboard = within(row).getByRole('link', { name: 'Open main-2 in alpha\'s Attention tab' });
    expect(dashboard.getAttribute('href')).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/?tab=decisions&item=main-2`);
    expect(dashboard).toHaveAttribute('target', '_blank');
    expect(within(row).getByRole('button', { name: 'Open alpha in the Codev IDE' })).toBeInTheDocument();
    // Collapsed: more than one item.
    expect(row.querySelector('.decisions-card')).toBeNull();
  });

  it('puts each row under its kind\'s heading, a decision where Tower gives none, says the kind once there and not on the row, and credits no recommendation on a task (Spec 2209)', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [
      item('main-1'),
      item('main-2', { kind: 'task', options: [option('done', true), option('cannot')] }),
      item('main-3', { kind: 'operational' }),
      item('main-4', { kind: 'unknown', kindWritten: 'urgent', writable: false }),
    ])]));
    const groupOf = (ref: string) => rowFor(ref).closest('[role="group"]')?.getAttribute('aria-label');
    expect(groupOf('alpha › main-1')).toBe('Decisions');
    expect(groupOf('alpha › main-2')).toBe('Tasks');
    expect(groupOf('alpha › main-3')).toBe('Operational');
    expect(groupOf('alpha › main-4')).toBe('Unknown kind');
    // Said once, by the heading (architect, 2026-12-11).
    expect(document.querySelector('.codev-machine-decisions__group .codev-machine-decision__kind')).toBeNull();
    expect(rowFor('alpha › main-2')).not.toHaveTextContent('recommends');
    expect(rowFor('alpha › main-3')).toHaveTextContent('main recommends approve');
  });

  it('groups the rows by kind, each group under its heading and count, oldest first within it (Spec 2209)', () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [
        item('main-1', { stamp: { raw: 'r', instant: ago(3 * HOUR) } }),
        item('main-2', { kind: 'task', stamp: { raw: 'r', instant: ago(HOUR) } }),
        item('main-3', { kind: 'operational', stamp: { raw: 'r', instant: ago(MIN) } }),
      ]),
      decisionsWorkspace('beta', [item('review-7', { kind: 'task', stamp: { raw: 'r', instant: ago(2 * HOUR) } })]),
    ]));
    const groups = [...document.querySelectorAll<HTMLElement>('.codev-machine-decisions__group')];
    expect(groups.map((g) => [
      g.querySelector('.codev-machine-decisions__group-heading')?.textContent,
      [...g.querySelectorAll('.codev-machine-decision')].map(refOf),
    ])).toEqual([
      ['Operational1', ['alpha › main-3']],
      ['Tasks2', ['beta › review-7', 'alpha › main-2']],
      ['Decisions1', ['alpha › main-1']],
    ]);
    expect(screen.getByRole('group', { name: 'Tasks' })).toBe(groups[1]);
    expect(screen.getByRole('heading', { name: 'Attention', level: 2 }).parentElement).toHaveTextContent('Attention· 4 waiting');
  });

  describe('the workspace menu (Spec 2209)', () => {
    const twoWorkspaces = () => decisionsReport([
      decisionsWorkspace('alpha', [item('main-1', { stamp: { raw: 'r', instant: ago(HOUR) } }), item('main-2', { kind: 'task' })]),
      decisionsWorkspace('beta', [item('review-7', { stamp: { raw: 'r', instant: ago(2 * HOUR) } })]),
    ]);
    const menu = () => screen.queryByRole('combobox', { name: 'Workspace' });
    const refs = () => rows().map(refOf);
    const choose = (value: string) => act(() => { fireEvent.change(menu()!, { target: { value } }); });

    it('is offered when more than one workspace has something waiting, each with its count', () => {
      renderPanel(twoWorkspaces());
      expect([...menu()!.querySelectorAll('option')].map((o) => [o.textContent, o.getAttribute('value')])).toEqual([
        ['All workspaces (3)', ''],
        ['alpha (2)', ALPHA],
        ['beta (1)', BETA],
      ]);
    });

    it('is not offered with one workspace waiting', () => {
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')]), decisionsWorkspace('beta', [])]));
      expect(menu()).toBeNull();
    });

    it("narrows the list to the chosen workspace's rows; the heading still counts every one", () => {
      renderPanel(twoWorkspaces());
      choose(BETA);
      expect(refs()).toEqual(['beta › review-7']);
      expect(screen.getByRole('heading', { name: 'Attention', level: 2 }).parentElement).toHaveTextContent('Attention· 3 waiting');
      choose('');
      expect(refs()).toEqual(['alpha › main-2', 'beta › review-7', 'alpha › main-1']);
    });

    it('shows everything again once the chosen workspace has nothing left waiting', () => {
      const { rerender, props } = renderPanel(twoWorkspaces());
      choose(BETA);
      const ruled = decisionsReport([
        twoWorkspaces().workspaces[0],
        decisionsWorkspace('beta', [item('review-7', { currentRuling: 'approve', writable: false })]),
        decisionsWorkspace('gamma', [item('ops-1')]),
      ]);
      rerender(<DecisionsPanel {...props} snapshot={snapshot(ruled)} />);
      expect(refs()).toEqual(['alpha › main-2', 'alpha › main-1', 'gamma › ops-1']);
      expect((menu() as HTMLSelectElement).value).toBe('');
    });

    it('gives way to a row the Overview sends the person to', () => {
      const { rerender, props } = renderPanel(twoWorkspaces());
      choose(BETA);
      expect(refs()).toEqual(['beta › review-7']);
      // The Overview's key for alpha › main-1, as the list makes it.
      const key = `decision:${JSON.stringify([ALPHA, 'main-1', 0])}`;
      rerender(<DecisionsPanel {...props} reveal={{ key, seq: 1 }} />);
      expect(refs()).toContain('alpha › main-1');
      expect((menu() as HTMLSelectElement).value).toBe('');
      expect(rowFor('alpha › main-1').dataset.expanded).toBe('true');
    });
  });

  it('opens the only row when the list holds one item', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]));
    expect(rowFor('alpha › main-1').querySelector('.decisions-card')).not.toBeNull();
  });

  it('opens a lone item that arrives on an empty list, and leaves later items as the person set them', () => {
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [])]));
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]))} />);
    expect(rowFor('alpha › main-1').querySelector('.decisions-card')).not.toBeNull();
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')])]))} />);
    expect(rowFor('alpha › main-1').querySelector('.decisions-card')).not.toBeNull();
    expect(rowFor('alpha › main-2').querySelector('.decisions-card')).toBeNull();
  });

  it('shows an item with its own problem read-only, saying why, as the tab does', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [
      item('main-1', { problems: ['duplicate-id'], writable: false }),
      item('main-1', { problems: ['duplicate-id'], writable: false, question: 'The other main-1?' }),
    ])]));
    const [first] = rows();
    act(() => { fireEvent.click(within(first).getByRole('button', { name: 'Show alpha › main-1' })); });
    const card = first.querySelector('.decisions-card') as HTMLElement;
    expect(card).toHaveTextContent('Another open item has the same id. Items that share an id are read-only until the ids differ.');
    expect(within(card).queryByRole('button', { name: /^(Send|Choose one)/ })).toBeNull();
    // A card that cannot be written lists its words and offers none to press (Issue #2443).
    expect(wordsIn(card)).toHaveLength(0);
  });

  it('says the question, workspace and id once while a row is open: in its card, the row keeping its fold control and its two buttons (Issue #2443)', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [
      item('main-1', { question: 'Ship the new export?' }),
      item('main-2', { question: 'Keep the old one?' }),
    ])]));
    const folded = rowFor('alpha › main-2');
    expand('alpha › main-1');
    const open = rowFor('alpha › main-1');
    const line = open.querySelector('.codev-machine-decision__row') as HTMLElement;
    expect(line.querySelector('.codev-machine-decision__ref')).toBeNull();
    expect(line).not.toHaveTextContent('Ship the new export?');
    expect(line.querySelector('.codev-machine-decision__meta')).toBeNull();
    expect(within(line).getByRole('button', { name: 'Hide alpha › main-1' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(line).getByRole('link', { name: "Open main-1 in alpha's Attention tab" })).toBeInTheDocument();
    expect(within(line).getByRole('button', { name: 'Open alpha in the Codev IDE' })).toBeInTheDocument();
    const head = open.querySelector('.decisions-card-head') as HTMLElement;
    expect(head).toHaveTextContent('Ship the new export?');
    expect(head).toHaveTextContent('alpha');
    expect(head).toHaveTextContent('main-1');
    // The folded row is as it was.
    expect(folded.querySelector('.codev-machine-decision__ref')).toHaveTextContent('alpha › main-2');
    expect(folded).toHaveTextContent('Keep the old one?');
    // Folded again, the row says them again.
    act(() => { fireEvent.click(within(line).getByRole('button', { name: 'Hide alpha › main-1' })); });
    expect(rowFor('alpha › main-1')).toHaveTextContent('Ship the new export?');
  });

  it('anchors an id at its first listed row when its first occurrence is ruled', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [
      item('main-1', { currentRuling: 'approve', writable: false }),
      item('main-1', { question: 'Second main-1?' }),
    ])]));
    // The only listed row: open, and carrying the id's anchor.
    expect(document.getElementById(`decisions-item:${encodeURIComponent(ALPHA)}:main-1`)).toHaveTextContent('Second main-1?');
  });

  it('says "Nothing needs your attention." when nothing waits', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [])]));
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
  });

  it('rules through the workspace\'s own rule route, and the ruled item leaves the list at once', async () => {
    const items = [item('main-1'), item('main-2', { stamp: { raw: 'r', instant: ago(2 * HOUR) } })];
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, document: ruledDocument(items, 'main-1', 'approve') }));
    const { onRuled } = renderPanel(decisionsReport([decisionsWorkspace('alpha', items)]));
    expand('alpha › main-1');
    const card = rowFor('alpha › main-1');
    act(() => { fireEvent.click(within(card).getByRole('button', { name: /approve/ })); });
    act(() => { fireEvent.click(within(card).getByRole('button', { name: /^Send “/ })); });
    await waitFor(() => expect(onRuled).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/rule`);
    expect(init.method).toBe('POST');
    // With the pane's key, as every request the page makes.
    expect(Object.values(init.headers as Record<string, string>)).toContain('machine-test-key');
    expect(JSON.parse(String(init.body))).toEqual({ id: 'main-1', fingerprint: 'fp-main-1', word: 'approve' });
    await waitFor(() => expect(rows().map(refOf)).toEqual(['alpha › main-2']));
  });

  it('keeps two workspaces\' items with the same id apart: each rules to its own workspace', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'stale', message: 'The item changed since you opened it.' }));
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')]),
      decisionsWorkspace('beta', [item('main-1')]),
    ]));
    expand('alpha › main-1');
    expand('beta › main-1');
    const beta = rowFor('beta › main-1');
    act(() => { fireEvent.change(within(beta).getByRole('textbox'), { target: { value: 'only for beta' } }); });
    expect(within(rowFor('alpha › main-1')).getByRole('textbox')).toHaveValue('');
    act(() => { fireEvent.click(within(beta).getByRole('button', { name: 'Send my own answer' })); });
    await waitFor(() => expect(within(rowFor('beta › main-1')).getByRole('alert')).toHaveTextContent('The item changed since you opened it.'));
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(`./workspace/${encodeWorkspacePath(BETA)}/api/decisions/rule`);
    // A refusal keeps the draft.
    expect(within(rowFor('beta › main-1')).getByRole('textbox')).toHaveValue('only for beta');
    // Each card carries its own anchor.
    expect(document.getElementById(`decisions-item:${encodeURIComponent(ALPHA)}:main-1`)).not.toBeNull();
    expect(document.getElementById(`decisions-item:${encodeURIComponent(BETA)}:main-1`)).not.toBeNull();
  });

  it('asks through the workspace\'s own ask route, shows the question, and says where it stands on the closed row (Spec 2209)', async () => {
    const question = { kind: 'asked' as const, number: 1, time: 't', instant: ago(MIN), markdown: 'Why now?', to: 'main', answered: false, delivery: 'delivered' as const };
    const items = [item('main-1', { questionTo: 'main' }), item('main-2', { questionTo: 'main', stamp: { raw: 'r', instant: ago(2 * HOUR) } })];
    const answered: DecisionsDocument = {
      path: 'codev/state/pending-decisions.md', version: 'v2', problems: [], ruledMarkdown: '',
      items: [{ ...items[0], qa: [question] }, items[1]],
    };
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, document: answered }));
    const { onRuled, rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', items)]));
    expand('alpha › main-1');
    const row = () => rowFor('alpha › main-1');
    const box = ownWords(row());
    act(() => { fireEvent.change(box, { target: { value: 'Why now?' } }); });
    act(() => { fireEvent.click(within(row()).getByRole('button', { name: 'Ask its architect' })); });
    await waitFor(() => expect(within(row()).getByText('Why now?')).toBeInTheDocument());
    // The decisions are read again at once, so the question's own state follows.
    expect(onRuled).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/ask`);
    expect(Object.values(init.headers as Record<string, string>)).toContain('machine-test-key');
    expect(JSON.parse(String(init.body))).toEqual({ id: 'main-1', question: 'Why now?', requestId: expect.any(String) });

    // Open, the row shows the question itself; closed, where it stands.
    expect(row()).not.toHaveTextContent('asked, waiting for main');
    act(() => { fireEvent.click(within(row()).getByRole('button', { name: 'Hide alpha › main-1' })); });
    expect(row()).toHaveTextContent('asked, waiting for main');
    // Issue #2268: drawn as the card draws it, the word and dots; a screen reader still hears who it waits for.
    const pending = row().querySelector('.decisions-pending')!;
    expect(pending.querySelector('[aria-hidden="true"]')).toHaveTextContent(new RegExp(`^${pendingWord('main-1', 1)}…$`));
    expect(pending.querySelector('.decisions-visually-hidden')).toHaveTextContent('asked, waiting for main');
    expect(pending.querySelector('[aria-hidden="true"]')).toHaveAttribute('title', 'asked, waiting for main');
    const withAnswer = item('main-1', { questionTo: 'main', qa: [{ ...question, answered: true }, { kind: 'answer', name: 'main', number: 1, time: 't', instant: ago(0), markdown: 'Because.' }] });
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [withAnswer, items[1]])]))} />);
    expect(within(row()).getByText('answered')).toBeInTheDocument();
    expect(rowFor('alpha › main-2')).not.toHaveTextContent('asked');
  });

  it('keeps half-typed words while its row is closed, and holds them when its item goes (Spec 2209)', () => {
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1', { questionTo: 'main' }), item('main-2')])]));
    expand('alpha › main-1');
    const box = ownWords(rowFor('alpha › main-1'));
    act(() => { fireEvent.change(box, { target: { value: 'Why now?' } }); });
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Hide alpha › main-1' })); });
    expand('alpha › main-1');
    expect(ownWords(rowFor('alpha › main-1'))).toHaveValue('Why now?');
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-2')])]))} />);
    const held = screen.getByRole('article', { name: 'Held draft for main-1 in alpha' });
    expect(within(held).getByText('Why now?')).toBeInTheDocument();
  });

  it('sends the box\'s text with the chosen word as its note, and no question (Issue #2439)', async () => {
    const items = [item('main-1', { questionTo: 'main' }), item('main-2', { stamp: { raw: 'r', instant: ago(2 * HOUR) } })];
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, document: ruledDocument(items, 'main-1', 'approve') }));
    renderPanel(decisionsReport([decisionsWorkspace('alpha', items)]));
    expand('alpha › main-1');
    const card = () => rowFor('alpha › main-1');
    act(() => { fireEvent.change(ownWords(card()), { target: { value: 'What about the fleet?' } }); });
    act(() => { fireEvent.click(within(card()).getByRole('button', { name: /approve/ })); });
    act(() => { fireEvent.click(within(card()).getByRole('button', { name: /^Send “/ })); });

    await waitFor(() => expect(rows().map(refOf)).toEqual(['alpha › main-2']));
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['rule']);
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({ id: 'main-1', word: 'approve', comment: 'What about the fleet?' });
    expect(screen.queryByText(/your question went/)).toBeNull();
  });

  it('offers Send on a held question once its item can be asked again, and sends it through the workspace\'s ask route (#2244)', async () => {
    const one = item('main-1', { questionTo: 'main' });
    // Issue #2439: typed while the item took no word, so in its question box.
    const noWord = item('main-1', { questionTo: 'main', writable: false, problems: ['your-word-missing'] });
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [noWord, item('main-2')])]));
    expand('alpha › main-1');
    const box = within(rowFor('alpha › main-1')).getByRole('textbox', { name: 'Ask main' });
    act(() => { fireEvent.change(box, { target: { value: 'Why now?' } }); });
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-2')])]))} />);
    const held = () => screen.getByRole('article', { name: 'Held question for main-1 in alpha' });
    expect(within(held()).queryByRole('button', { name: 'Send' })).toBeNull();

    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [one, item('main-2')])]))} />);
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, document: { path: 'codev/state/pending-decisions.md', version: 'v2', problems: [], ruledMarkdown: '', items: [one, item('main-2')] } }));
    act(() => { fireEvent.click(within(held()).getByRole('button', { name: 'Send' })); });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Held drafts in alpha' })).toBeNull());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/ask`);
    expect(JSON.parse(String(init.body))).toEqual({ id: 'main-1', question: 'Why now?', requestId: expect.any(String) });
  });

  it('never says nothing needs attention while a draft is held at the top (#2244)', () => {
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]));
    act(() => { fireEvent.change(within(rowFor('alpha › main-1')).getByRole('textbox', { name: /^Your own answer/ }), { target: { value: 'my unsent word' } }); });
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [])]))} />);
    const held = screen.getByRole('region', { name: 'Held drafts in alpha' });
    expect(screen.queryByText('Nothing needs your attention.')).toBeNull();
    act(() => { fireEvent.click(within(held).getByRole('button', { name: 'Discard' })); });
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
  });

  it('holds a draft whose item was ruled elsewhere at the top of the list, named with its workspace, until discarded', () => {
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')])]));
    expand('alpha › main-1');
    act(() => { fireEvent.change(within(rowFor('alpha › main-1')).getByRole('textbox'), { target: { value: 'my unsent word' } }); });
    const ruled = decisionsReport([decisionsWorkspace('alpha', [item('main-1', { currentRuling: 'approve', writable: false }), item('main-2')])]);
    rerender(<DecisionsPanel {...props} snapshot={snapshot(ruled)} />);
    const held = screen.getByRole('region', { name: 'Held drafts in alpha' });
    expect(within(held).getByText('alpha ›')).toBeInTheDocument();
    // Issue #2439: the page chose no word, so the owner's words are all that is held.
    expect(held.querySelector('pre')?.textContent).toBe('my unsent word');
    // The list is above-and-separate: the ruled row has left it.
    expect(rows().map(refOf)).toEqual(['alpha › main-2']);
    act(() => { fireEvent.click(within(held).getByRole('button', { name: 'Discard' })); });
    expect(screen.queryByRole('region', { name: 'Held drafts in alpha' })).toBeNull();
  });

  it('holds an unsent draft when its workspace stops and leaves the read, until discarded', () => {
    const { rerender, props } = renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')]),
      decisionsWorkspace('beta', [item('review-7')]),
    ]));
    expand('beta › review-7');
    act(() => { fireEvent.change(within(rowFor('beta › review-7')).getByRole('textbox'), { target: { value: 'wait for CI' } }); });
    // beta stopped: the next read lists only alpha.
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]))} />);
    expect(rows().map(refOf)).toEqual(['alpha › main-1']);
    const held = screen.getByRole('region', { name: 'Held drafts in beta' });
    expect(within(held).getByText('beta ›')).toBeInTheDocument();
    expect(within(held).getByRole('note')).toHaveTextContent('Its workspace is no longer running, so this draft was not sent.');
    expect(held.querySelector('pre')?.textContent).toBe('wait for CI');
    act(() => { fireEvent.click(within(held).getByRole('button', { name: 'Discard' })); });
    expect(screen.queryByRole('region', { name: 'Held drafts in beta' })).toBeNull();
  });

  it('says when the first read failed, and when a later one did over the last good list', () => {
    const { rerender, props } = renderPanel(null, {
      snapshot: { data: null, readAt: null, failure: { kind: 'refused', reason: 'Tower answered 500', at: NOW } },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not read what waits on you: Tower answered 500');
    const report = decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')])]);
    rerender(<DecisionsPanel {...props} snapshot={{ data: report, readAt: NOW - 60_000, failure: { kind: 'unreachable', reason: 'Tower did not answer within 10 s', at: NOW } }} />);
    expect(otherStatus()).toHaveTextContent(/^As read at .+; the latest read failed: Tower did not answer within 10 s$/);
    expect(rows()).toHaveLength(2);
  });

  it('names an unreadable file, and a file-level problem in the tab\'s own words', () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [], { open: null, hasFile: null, reason: 'its configured path is outside the workspace' }),
      decisionsWorkspace('beta', [item('main-1')], {
        open: { path: 'codev/state/pending-decisions.md', version: 'v', items: [item('main-1')], problems: ['open-multiple'] },
      }),
    ]));
    const notes = screen.getAllByRole('note').filter((n) => n.classList.contains('codev-machine-note'));
    expect(notes.map((n) => n.textContent)).toEqual([
      'alpha: its Decisions file could not be read: its configured path is outside the workspace',
      'beta: This file has more than one ## Open section. Every item is read-only until there is one.',
    ]);
  });

  it('Issue #2437: names the items a file holds outside ## Open, and does not say nothing needs attention', () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [], {
        open: { path: 'codev/state/pending-decisions.md', version: 'v', items: [], problems: ['items-outside-open'], outsideOpen: ['main-1'] },
      }),
    ]));
    const notes = screen.getAllByRole('note').filter((n) => n.classList.contains('codev-machine-note'));
    expect(notes.map((n) => n.textContent)).toEqual(['alpha: This file has 1 item outside ## Open, not shown here: main-1.']);
    expect(screen.queryByText('Nothing needs your attention.')).not.toBeInTheDocument();
  });

  it('shows the card\'s note for an image that does not load, and the item can still be ruled', async () => {
    const items = [item('main-1', { bodyMarkdown: 'See ![the shot](shots/one.png) here.' })];
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('api/decisions/image')) return jsonResponse(404, { ok: false, message: 'There is no such file.' });
      return jsonResponse(200, { ok: true, document: ruledDocument(items, 'main-1', 'approve') });
    });
    const { onRuled } = renderPanel(decisionsReport([decisionsWorkspace('alpha', items)]));
    const card = rowFor('alpha › main-1');
    await waitFor(() => expect(within(card).getByText('Image not loaded')).toBeInTheDocument());
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/image?path=shots%2Fone.png`);
    act(() => { fireEvent.click(within(card).getByRole('button', { name: /approve/ })); });
    act(() => { fireEvent.click(within(card).getByRole('button', { name: /^Send “/ })); });
    await waitFor(() => expect(onRuled).toHaveBeenCalled());
  });

  it('renders item content inert (R19a): no script, no handler, no javascript: link', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const marker = window as unknown as { __machineR19a?: number };
    delete marker.__machineR19a;
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1', {
      bodyMarkdown: [
        '<script>window.__machineR19a = 1</script>',
        '<img src="x.png" onerror="window.__machineR19a = 2">',
        '[click me](javascript:window.__machineR19a=3)',
        '<a href="javascript:window.__machineR19a=4">raw link</a>',
      ].join('\n\n'),
    })])]));
    const card = rowFor('alpha › main-1').querySelector('.decisions-card') as HTMLElement;
    expect(card).not.toBeNull();
    // The body was rendered (so the checks below are about it), without what makes it run.
    expect(card).toHaveTextContent('click me');
    expect(card).toHaveTextContent('raw link');
    // The markdown link is refused by the renderer (left as text); the raw one is kept, its href removed.
    expect([...card.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['raw link', null]]);
    expect(card.querySelector('script')).toBeNull();
    expect(card.querySelector('[onerror]')).toBeNull();
    for (const link of card.querySelectorAll('a')) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^\s*javascript:/i);
      act(() => { fireEvent.click(link); });
    }
    expect(open).not.toHaveBeenCalled();
    expect(marker.__machineR19a).toBeUndefined();
  });

  it('opens an http(s) link from an item in a new tab with no opener', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1', { bodyMarkdown: '[the PR](https://example.com/pr/1)' })])]));
    act(() => { fireEvent.click(screen.getByText('the PR')); });
    expect(open).toHaveBeenCalledWith('https://example.com/pr/1', '_blank', 'noopener');
  });
});

describe('Spec 2294: stuck terminals on the landing page', () => {
  const report = () => decisionsReport([
    decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN, { heldMessages: 2 })] }),
    // With no Decisions file.
    decisionsWorkspace('beta', [], { hasFile: false, open: null, stuck: [stuckTerminal('review', 12 * MIN, { why: 'review asks permission to run <b>npm test</b>.', action: 'Answer it in its terminal.' })] }),
  ], { machineManagerStuck: stuckManager(20 * MIN) });
  const cards = () => screen.queryAllByRole('article').filter((el) => el.classList.contains('decisions-stuck-card'));
  const menu = () => screen.getByRole('combobox', { name: 'Workspace' }) as HTMLSelectElement;

  it('come above every other group, oldest first across workspaces, each open with its reason and what to do', () => {
    renderPanel(report());
    const groups = screen.getAllByRole('group').filter((el) => el.classList.contains('codev-machine-decisions__group'));
    expect(groups.map((el) => el.getAttribute('aria-label'))).toEqual(['Stuck', 'Decisions']);
    expect(cards().map((card) => card.querySelector('h3')?.textContent)).toEqual(['Machine Manager', 'beta › review', 'alpha › main']);
    // Tower's words, as text: what they hold is never markup.
    expect(cards()[1]).toHaveTextContent('review asks permission to run <b>npm test</b>.');
    expect(cards()[1]).toHaveTextContent('Answer it in its terminal.');
    expect(cards()[1].querySelector('b')).toBeNull();
    expect(cards()[2]).toHaveTextContent('2 messages are held for it.');
    expect(screen.getByRole('heading', { name: 'Attention', level: 2 }).parentElement).toHaveTextContent('Attention· 1 waiting · 3 stuck');
  });

  it("the menu counts them, and narrows them to one workspace; the Machine Manager's is under every workspace only", () => {
    renderPanel(report());
    expect([...menu().options].map((o) => o.textContent)).toEqual(['All workspaces (1 waiting · 3 stuck)', 'alpha (1 waiting · 1 stuck)', 'beta (1 stuck)']);
    act(() => { fireEvent.change(menu(), { target: { value: BETA } }); });
    expect(cards().map((card) => card.querySelector('h3')?.textContent)).toEqual(['beta › review']);
    act(() => { fireEvent.change(menu(), { target: { value: '' } }); });
    expect(cards()).toHaveLength(3);
  });

  it('leave with the read that no longer lists them, and only then is there nothing to do', () => {
    const only = decisionsReport([decisionsWorkspace('alpha', [], { stuck: [stuckTerminal('main', MIN)] })]);
    const { rerender, props } = renderPanel(only);
    expect(cards()).toHaveLength(1);
    expect(screen.queryByText('Nothing needs your attention.')).toBeNull();
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [], { stuck: [] })]))} />);
    expect(cards()).toHaveLength(0);
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
  });

  it("the Machine Manager's Open shows its pane; it has none with no running session", () => {
    const { onShowMachineManager, rerender, props } = renderPanel(report());
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Open Machine Manager' })); });
    expect(onShowMachineManager).toHaveBeenCalledTimes(1);
    rerender(<DecisionsPanel {...props} snapshot={snapshot({ ...report(), machineManagerStuck: stuckManager(MIN, { terminalId: null }) })} />);
    expect(screen.queryByRole('button', { name: 'Open Machine Manager' })).toBeNull();
  });

  it('the one the Overview sent the person to is shown, ringed and focused, and the menu gives way to it', () => {
    const { rerender, props } = renderPanel(report());
    act(() => { fireEvent.change(menu(), { target: { value: ALPHA } }); });
    const key = `stuck:${JSON.stringify([BETA, 'stuck.architect.review'])}`;
    rerender(<DecisionsPanel {...props} reveal={{ key, seq: 1 }} />);
    expect(menu().value).toBe('');
    const card = screen.getByRole('article', { name: 'beta › review' });
    expect(document.activeElement).toBe(card);
    expect(card).toHaveAttribute('data-linked');
  });
});

describe('Spec 2299: Track and the Tracking group on the landing page', () => {
  const A = 'request.0000000a';
  const B = 'request.0000000b';
  const C = 'request.0000000c';
  const PORT = request(A, 'Which port does the trial Tower use?', 3 * HOUR, true);
  const DOCS = request(B, 'Rebuild the docs index', 2 * HOUR, true);
  const PAGE = request(C, 'Speed up the page', 4 * HOUR);
  const PORT_TITLE = 'Which port does the trial Tower use?';

  const count = () => screen.getByRole('heading', { name: 'Attention' }).parentElement!.querySelector('.codev-machine-decisions__count')?.textContent ?? null;
  const tracking = () => document.querySelector<HTMLDetailsElement>('.codev-machine-decisions__tracking');
  const trackedRows = () => [...tracking()!.querySelectorAll<HTMLElement>('.codev-machine-request')];
  // The words, from the row's fold control, which names the request open or folded (Issue #2459: an open row's
  // card says them, not the row).
  const titleOf = (row: HTMLElement) => row.querySelector('.codev-machine-chevron')!.getAttribute('aria-label')!.replace(/^(Show|Hide) [^']*'s request: /, '');
  const menu = () => screen.getByRole('combobox', { name: 'Workspace' });
  const menuWords = () => within(menu()).getAllByRole('option').map((o) => o.textContent);

  it('Track on a row goes through its workspace, and moves it to a collapsed group at once, every count dropping by one', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, id: A, requests: trackedOf('alpha', [], [PORT]) }));
    const { onRuled } = renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], { requests: trackedOf('alpha', [PORT], []) }),
      decisionsWorkspace('beta', [], { requests: trackedOf('beta', [DOCS], []) }),
    ]));
    expect(count()).toBe('· 3 waiting');
    expect(menuWords()).toEqual(['All workspaces (3)', 'alpha (2)', 'beta (1)']);
    expect(tracking()).toBeNull();

    act(() => { fireEvent.click(screen.getByRole('button', { name: `Show alpha's request: ${PORT_TITLE}` })); });
    await act(async () => { fireEvent.click(within(screen.getByRole('article', { name: PORT_TITLE })).getByRole('button', { name: 'Track' })); });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/requests/track`);
    expect(JSON.parse(String(init.body))).toEqual({ id: A, answers: 1 });
    expect(onRuled).toHaveBeenCalledTimes(1);
    expect(count()).toBe('· 2 waiting');
    expect(menuWords()).toEqual(['All workspaces (2)', 'alpha (1)', 'beta (1)']);
    expect(screen.getByRole('group', { name: 'Requests' }).querySelector('.codev-machine-decisions__group-heading')).toHaveTextContent(/^Requests1$/);
    expect(tracking()!.open).toBe(false);
    expect(tracking()!.querySelector('summary')).toHaveTextContent(/^Tracking 1$/);
    expect(trackedRows().map(titleOf)).toEqual([PORT_TITLE]);
  });

  it("is last in the panel and holds every running workspace's, oldest first, each open to its card without Track, and foldable", () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], { requests: trackedOf('alpha', [], [PORT]) }),
      decisionsWorkspace('beta', [], { hasFile: false, open: null, requests: trackedOf('beta', [], [PAGE, DOCS]) }),
    ]));
    expect(trackedRows().map((row) => [row.querySelector('.codev-machine-decision__ref')!.textContent, titleOf(row)])).toEqual([
      ['beta', 'Speed up the page'], ['alpha', PORT_TITLE], ['beta', 'Rebuild the docs index'],
    ]);
    expect(tracking()!.compareDocumentPosition(screen.getByRole('group', { name: 'Decisions' })) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    const cards = within(tracking()!).getAllByRole('article', { hidden: true });
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      const buttons = within(card).getAllByRole('button', { hidden: true }).map((button) => button.textContent);
      expect(buttons).toContain('Done');
      expect(buttons).not.toContain('Track');
    }
    const row = () => trackedRows()[1];
    act(() => { fireEvent.click(within(row()).getByRole('button', { name: `Hide alpha's request: ${PORT_TITLE}`, hidden: true })); });
    expect(within(row()).queryByRole('article', { hidden: true })).toBeNull();
    expect(row()).toHaveTextContent('answered');
    act(() => { fireEvent.click(within(row()).getByRole('button', { name: `Show alpha's request: ${PORT_TITLE}`, hidden: true })); });
    expect(within(row()).getByRole('article', { hidden: true })).toHaveTextContent(A);
  });

  it('with only tracked requests, says nothing needs attention; the menu keeps their workspaces, counted 0, and narrows the group', () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [], { requests: trackedOf('alpha', [], [PORT]) }),
      decisionsWorkspace('beta', [], { requests: trackedOf('beta', [], [DOCS, PAGE]) }),
    ]));
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
    expect(count()).toBeNull();
    expect(menuWords()).toEqual(['All workspaces (0)', 'alpha (0)', 'beta (0)']);
    act(() => { fireEvent.change(menu(), { target: { value: BETA } }); });
    expect(trackedRows().map(titleOf)).toEqual(['Speed up the page', 'Rebuild the docs index']);
    expect(tracking()!.querySelector('summary')).toHaveTextContent(/^Tracking 2$/);
  });

  it('a new answer brings the request back to its row, waiting and marked, with the reply typed on it kept', () => {
    const before = decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: trackedOf('alpha', [], [PORT]) })]);
    const { rerender, props } = renderPanel(before);
    act(() => { fireEvent.change(within(tracking()!).getByRole('textbox', { name: 'Ask main', hidden: true }), { target: { value: 'And the second?' } }); });
    const back: DecisionRequest = { ...PORT, trackedAt: ago(MIN), qa: [...PORT.qa, answerEntry(1, 'Port 4301, sorry.', 0)] };
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: trackedOf('alpha', [back], []) })]))} />);
    expect(tracking()).toBeNull();
    expect(count()).toBe('· 2 waiting');
    act(() => { fireEvent.click(screen.getByRole('button', { name: `Show alpha's request: ${PORT_TITLE}` })); });
    const card = screen.getByRole('article', { name: PORT_TITLE });
    expect(within(card).getByText('Tracked')).toBeInTheDocument();
    expect(within(card).getByRole('textbox', { name: 'Ask main' })).toHaveValue('And the second?');
    expect(screen.queryByRole('region', { name: 'Held drafts in alpha' })).toBeNull();
  });

  it('a request the owner is typing a reply on comes back with its card open, and the cursor where it was', () => {
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')], { requests: trackedOf('alpha', [], [PORT]) })]));
    act(() => { tracking()!.open = true; });
    const box = within(tracking()!).getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask main' });
    act(() => { box.focus(); });
    act(() => { fireEvent.change(box, { target: { value: 'And the second?' } }); });
    box.setSelectionRange(4, 4);
    const back: DecisionRequest = { ...PORT, trackedAt: ago(MIN), qa: [...PORT.qa, answerEntry(1, 'Port 4301, sorry.', 0)] };
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')], { requests: trackedOf('alpha', [back], []) })]))} />);
    const moved = within(screen.getByRole('group', { name: 'Requests' })).getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask main' });
    expect(moved).toHaveValue('And the second?');
    expect(moved).toHaveFocus();
    expect(moved.selectionStart).toBe(4);
  });

  it('a Tower older than Track shows neither', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [PORT]) })]));
    const card = screen.getByRole('article', { name: PORT_TITLE });
    expect(within(card).getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Track' })).toBeNull();
    expect(tracking()).toBeNull();
  });
});

describe('Spec 2269: requests on the landing page', () => {
  const A = 'request.0000000a';
  const B = 'request.0000000b';
  const PENDING = request(A, 'Rebuild the docs index\nand tell me when it is done.', 2 * HOUR);
  const ANSWERED = request(B, 'Which port does the trial Tower use?', 3 * HOUR, true);

  const formBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /main architect$/ });
  const form = () => formBox().closest('form')!;
  const sendButton = () => within(form()).getByRole<HTMLButtonElement>('button', { name: /^(Send|Sending…)$/ });
  const selector = () => within(form()).getByRole<HTMLSelectElement>('combobox', { name: 'Workspace to ask' });
  const groupHeading = () => requestsGroup().querySelector('.codev-machine-decisions__group-heading');
  const requestsGroup = () => screen.getByRole('group', { name: 'Requests' });
  const respondingGroup = () => screen.getByRole('group', { name: 'Responding' });
  const requestRows = () => [...document.querySelectorAll<HTMLElement>('.codev-machine-request')];
  const header = () => screen.getByRole('heading', { name: 'Attention' }).parentElement;
  const requestRow = (title: string) => {
    // By its fold control, which names the request open or folded (Issue #2459).
    const row = requestRows().find((r) => r.querySelector('.codev-machine-chevron')?.getAttribute('aria-label')?.endsWith(`'s request: ${title}`));
    if (!row) throw new Error(`No request row ${title}`);
    return row;
  };
  const showRequest = (workspace: string, title: string) => {
    act(() => { fireEvent.click(screen.getByRole('button', { name: `Show ${workspace}'s request: ${title}` })); });
  };
  const ok = (id: string, requests: DecisionRequests) => jsonResponse(200, { ok: true, id, requests });

  describe('the form', () => {
    it('is not shown by a Tower that sends no requests', () => {
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]));
      expect(screen.queryByRole('textbox', { name: /main architect$/ })).toBeNull();
      expect(screen.queryByText(/has a main architect/)).toBeNull();
    });

    it('is one line when no running workspace has a main architect', () => {
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [], null) })]));
      expect(screen.getByText('No running workspace has a main architect.')).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: /main architect$/ })).toBeNull();
    });

    it('chooses the one workspace with a main, offering no other, and sends once words are typed', () => {
      renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', []) }),
        decisionsWorkspace('beta', [], { requests: requestsOf('beta', [], null) }),
      ]));
      expect(within(selector()).getAllByRole('option').map((o) => o.textContent)).toEqual(['alpha']);
      expect(selector()).toHaveValue(ALPHA);
      expect(formBox()).toHaveAccessibleName("Ask alpha's main architect");
      expect(form()).toHaveTextContent('Do not type a password or key here.');
      expect(sendButton()).toBeDisabled();
      act(() => { fireEvent.change(formBox(), { target: { value: 'Rebuild it.' } }); });
      expect(sendButton()).toBeEnabled();
    });

    it('starts on "Choose a workspace" with several, and keeps Send disabled until one is chosen', () => {
      renderPanel(decisionsReport([
        decisionsWorkspace('beta', [], { requests: requestsOf('beta', []) }),
        decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', []) }),
      ]));
      expect(within(selector()).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a workspace', 'alpha', 'beta']);
      expect(selector()).toHaveValue('');
      act(() => { fireEvent.change(formBox(), { target: { value: 'Rebuild it.' } }); });
      expect(sendButton()).toBeDisabled();
      act(() => { fireEvent.change(selector(), { target: { value: BETA } }); });
      expect(sendButton()).toBeEnabled();
      expect(formBox()).toHaveAccessibleName("Ask beta's main architect");
    });

    it('forgets a choice whose workspace leaves the read, so Send waits for another', () => {
      const both = decisionsReport([
        decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', []) }),
        decisionsWorkspace('beta', [], { requests: requestsOf('beta', []) }),
        decisionsWorkspace('gamma', [], { requests: requestsOf('gamma', []) }),
      ]);
      const { rerender, props } = renderPanel(both);
      act(() => { fireEvent.change(selector(), { target: { value: BETA } }); });
      act(() => { fireEvent.change(formBox(), { target: { value: 'Rebuild it.' } }); });
      rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([both.workspaces[0], both.workspaces[2]]))} />);
      expect(selector()).toHaveValue('');
      expect(sendButton()).toBeDisabled();
      // The words stay.
      expect(formBox()).toHaveValue('Rebuild it.');
    });

    it("sends to the chosen workspace's requests route; the box clears and the request shows as a row at once", async () => {
      const sent = requestsOf('beta', [PENDING]);
      fetchMock.mockImplementation(async () => ok(A, sent));
      const { onRuled } = renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', []) }),
        decisionsWorkspace('beta', [], { hasFile: false, open: null, requests: requestsOf('beta', []) }),
      ]));
      act(() => { fireEvent.change(selector(), { target: { value: BETA } }); });
      act(() => { fireEvent.change(formBox(), { target: { value: '  Rebuild the docs index\nand tell me when it is done. ' } }); });
      await act(async () => { fireEvent.click(sendButton()); });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`./workspace/${encodeWorkspacePath(BETA)}/api/decisions/requests`);
      expect(Object.values(init.headers as Record<string, string>)).toContain('machine-test-key');
      expect(JSON.parse(String(init.body))).toEqual({ text: 'Rebuild the docs index\nand tell me when it is done.', requestId: expect.any(String) });
      expect(formBox()).toHaveValue('');
      expect(onRuled).toHaveBeenCalledTimes(1);
      // Without the next read.
      expect(requestRow('Rebuild the docs index')).toHaveTextContent('beta');
    });

    it('keeps the words with the reason on a refusal, and a retry sends the same press id', async () => {
      fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'workspace-stopped', message: 'alpha is not running, and this request was not sent. Start it, then send it again.' }));
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', []) })]));
      act(() => { fireEvent.change(formBox(), { target: { value: 'Rebuild it.' } }); });
      await act(async () => { fireEvent.click(sendButton()); });
      expect(within(form()).getByRole('alert')).toHaveTextContent('alpha is not running, and this request was not sent.');
      expect(formBox()).toHaveValue('Rebuild it.');
      await act(async () => { fireEvent.click(sendButton()); });
      const ids = fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)).requestId);
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBe(ids[0]);
    });
  });

  describe('the Requests group', () => {
    it('lists the answered requests above the kind groups and those being answered under them (Issue #2295), each row with its workspace, words, age and where it stands', () => {
      renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [PENDING]) }),
        decisionsWorkspace('beta', [], { requests: requestsOf('beta', [ANSWERED]) }),
      ]));
      const groups = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
      expect(groups).toEqual(['Requests', 'Decisions', 'Responding']);
      expect(requestRows().map((r) => r.querySelector('.codev-machine-decision__question')?.textContent))
        .toEqual(['Which port does the trial Tower use?', 'Rebuild the docs index']);
      const pending = requestRow('Rebuild the docs index');
      expect(pending.querySelector('.codev-machine-decision__ref')).toHaveTextContent('alpha');
      expect(pending).toHaveTextContent('2 h');
      // Issue #2268: with main, it shows the pending word, as an item's row does.
      const word = pending.querySelector('.decisions-pending')!;
      expect(word.querySelector('[aria-hidden="true"]')).toHaveTextContent(new RegExp(`^${pendingWord(A, 1)}…$`));
      // Issue #2295: and beside it, for everyone to read, that main is responding; never that it waits.
      expect(word).toHaveTextContent(/ · main is responding$/);
      expect(word.querySelector('.decisions-visually-hidden')).toBeNull();
      expect(pending).not.toHaveTextContent(/waiting/i);
      expect(within(requestRow('Which port does the trial Tower use?')).getByText('answered')).toHaveClass('codev-machine-decision__answered');
      // The row's link opens its workspace's Attention tab.
      const link = within(pending).getByRole('link', { name: "Open alpha's Attention tab" });
      expect(link.getAttribute('href')).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/?tab=decisions`);
    });

    it('counts the requests waiting on the owner, and beside them those main is answering (Issue #2295): in the heading, the group and the menu', () => {
      renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [PENDING]) }),
        decisionsWorkspace('beta', [], { requests: requestsOf('beta', [ANSWERED]) }),
      ]));
      expect(header()).toHaveTextContent(/^Attention· 2 waiting · 1 respondingby kind, oldest first$/);
      expect(groupHeading()).toHaveTextContent(/^Requests1$/);
      expect(within(respondingGroup()).getByRole('heading', { name: /^Responding/ })).toHaveTextContent(/^Responding1$/);
      const menu = screen.getByRole('combobox', { name: 'Workspace' });
      expect(within(menu).getAllByRole('option').map((o) => o.textContent)).toEqual(['All workspaces (2 waiting · 1 responding)', 'alpha (1 waiting · 1 responding)', 'beta (1)']);
    });

    it('says only what main is responding to while no request waits on the owner, and never that nothing needs attention while one is open', () => {
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [PENDING]) })]));
      expect(screen.queryByRole('group', { name: 'Requests' })).toBeNull();
      expect(header()).toHaveTextContent(/^Attention· 1 respondingby kind, oldest first$/);
      expect(screen.queryByText('Nothing needs your attention.')).toBeNull();
    });

    it('lists a workspace with only a request in the menu, and narrows the requests to the one chosen', () => {
      renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [item('main-1')]),
        decisionsWorkspace('beta', [], { hasFile: false, open: null, requests: requestsOf('beta', [PENDING]) }),
      ]));
      const menu = () => screen.getByRole('combobox', { name: 'Workspace' });
      expect(within(menu()).getAllByRole('option').map((o) => o.textContent)).toEqual(['All workspaces (1 waiting · 1 responding)', 'alpha (1)', 'beta (1 responding)']);
      act(() => { fireEvent.change(menu(), { target: { value: ALPHA } }); });
      expect(requestRows()).toHaveLength(0);
      act(() => { fireEvent.change(menu(), { target: { value: BETA } }); });
      expect(requestRows()).toHaveLength(1);
      expect(rows().filter((r) => !r.classList.contains('codev-machine-request'))).toHaveLength(0);
    });

    it('an answer moves an open row up with its card, and the owner goes on typing in it (Issue #2295)', () => {
      const alpha = (request: DecisionRequest) => snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [request]) })]));
      const { rerender, props } = renderPanel(alpha(PENDING).data!);
      showRequest('alpha', 'Rebuild the docs index');
      const box = () => within(screen.getByRole('article', { name: 'Rebuild the docs index' })).getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask main' });
      act(() => { box().focus(); });
      act(() => { fireEvent.change(box(), { target: { value: 'And the search index.' } }); });
      expect(respondingGroup()).toContainElement(box());
      const answered: DecisionRequest = { ...PENDING, qa: [{ ...PENDING.qa[0], answered: true } as DecisionRequest['qa'][number], answerEntry(1, 'Rebuilt.', 0)], waitingOn: 'owner' };
      rerender(<DecisionsPanel {...props} snapshot={alpha(answered)} />);
      expect(requestsGroup()).toContainElement(box());
      expect(screen.queryByRole('group', { name: 'Responding' })).toBeNull();
      expect(box()).toHaveValue('And the search index.');
      expect(box()).toHaveFocus();
    });

    it('opens a lone request in place, to its card with its thread', () => {
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [ANSWERED]) })]));
      const card = within(requestRow('Which port does the trial Tower use?')).getByRole('article', { name: 'Which port does the trial Tower use?' });
      expect(card).toHaveTextContent(B);
      expect(card).toHaveTextContent('Answer to request.0000000b.');
      // Open, the row shows the thread itself, not where it stands.
      expect(requestRow('Which port does the trial Tower use?').querySelector('.codev-machine-decision__meta')).not.toHaveTextContent('answered');
    });

    it("says an open request's words once, in its card's heading: the open row keeps its workspace, not the words; a folded row says them (Issue #2459)", () => {
      const title = 'Which port does the trial Tower use?';
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [ANSWERED]) })]));
      const row = () => requestRow(title);
      const line = () => row().querySelector('.codev-machine-decision__row')!;
      // Folded: the row says the words, and there is no card.
      expect(line().querySelector('.codev-machine-decision__question')).toHaveTextContent(title);
      expect(within(row()).queryByRole('article')).toBeNull();
      showRequest('alpha', title);
      // Open: the card's heading says them; the row keeps its workspace link and its fold control, which names the request.
      expect(within(row()).getByRole('heading', { name: title })).toBeInTheDocument();
      expect(line().querySelector('.codev-machine-decision__question')).toBeNull();
      expect(line()).not.toHaveTextContent(title);
      expect(line().querySelector('.codev-machine-decision__ref')).toHaveTextContent('alpha');
      expect(within(row()).getByRole('button', { name: `Hide alpha's request: ${title}` })).toHaveAttribute('aria-expanded', 'true');
      // Folded again, the row says them again.
      act(() => { fireEvent.click(within(row()).getByRole('button', { name: `Hide alpha's request: ${title}` })); });
      expect(line().querySelector('.codev-machine-decision__question')).toHaveTextContent(title);
    });

    it('opens the request row the Overview sent the person to', () => {
      const report = decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [ANSWERED]) })]);
      const key = `request:${JSON.stringify([ALPHA, B])}`;
      renderPanel(report, { reveal: { key, seq: 1 } });
      expect(requestRow('Which port does the trial Tower use?')).toHaveAttribute('data-expanded', 'true');
      expect(screen.getByRole('article', { name: 'Which port does the trial Tower use?' })).toBeInTheDocument();
    });
  });

  describe("a request's card", () => {
    it("replies through its workspace's requests route, and shows the thread the reply returned without waiting for a read", async () => {
      const replied: DecisionRequest = {
        ...ANSWERED,
        qa: [...ANSWERED.qa, askedEntry(2, 'Yes, start it.', 0)],
        waitingOn: 'architect',
      };
      fetchMock.mockImplementation(async () => ok(B, requestsOf('alpha', [replied])));
      const { onRuled } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [ANSWERED]) })]));
      showRequest('alpha', 'Which port does the trial Tower use?');
      const card = () => screen.getByRole('article', { name: 'Which port does the trial Tower use?' });
      act(() => { fireEvent.change(within(card()).getByRole('textbox', { name: 'Ask main' }), { target: { value: 'Yes, start it.' } }); });
      await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: 'Send' })); });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/requests`);
      expect(JSON.parse(String(init.body))).toEqual({ id: B, text: 'Yes, start it.', requestId: expect.any(String) });
      expect(onRuled).toHaveBeenCalledTimes(1);
      expect(within(card()).getByRole('textbox', { name: 'Ask main' })).toHaveValue('');
      expect(card()).toHaveTextContent('Yes, start it.');
      // No longer waiting on the owner: main is answering it.
      expect(screen.getByRole('heading', { name: 'Attention' }).parentElement).toHaveTextContent('Attention· 1 waiting · 1 responding');
    });

    it('ends the request with Done through the done route, and its row leaves at once', async () => {
      fetchMock.mockImplementation(async () => ok(B, requestsOf('alpha', [])));
      renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [ANSWERED]) })]));
      showRequest('alpha', 'Which port does the trial Tower use?');
      await act(async () => { fireEvent.click(within(screen.getByRole('article', { name: 'Which port does the trial Tower use?' })).getByRole('button', { name: 'Done' })); });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/requests/done`);
      expect(JSON.parse(String(init.body))).toEqual({ id: B });
      expect(screen.queryByRole('group', { name: 'Requests' })).toBeNull();
    });

    it("works in a workspace whose file cannot be read, and leaves what the read said of the file", async () => {
      fetchMock.mockImplementation(async () => ok(B, requestsOf('alpha', [])));
      renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [], { open: null, reason: 'the Decisions file could not be read: EACCES', requests: requestsOf('alpha', [ANSWERED]) }),
      ]));
      expect(screen.getByRole('note')).toHaveTextContent('its Decisions file could not be read: the Decisions file could not be read: EACCES');
      await act(async () => { fireEvent.click(within(screen.getByRole('article', { name: 'Which port does the trial Tower use?' })).getByRole('button', { name: 'Done' })); });
      expect(screen.queryByRole('group', { name: 'Requests' })).toBeNull();
      // The requests patch set the requests alone: the file is still the one the read could not read.
      expect(screen.getByRole('note')).toHaveTextContent('its Decisions file could not be read');
    });

    it('keeps a reply typed in a workspace with no decisions file across reads: a request needs no file', () => {
      const report = () => decisionsReport([decisionsWorkspace('alpha', [], { hasFile: false, open: null, requests: requestsOf('alpha', [ANSWERED]) })]);
      const { rerender, props } = renderPanel(report());
      const box = () => within(screen.getByRole('article', { name: 'Which port does the trial Tower use?' })).getByRole('textbox', { name: 'Ask main' });
      act(() => { fireEvent.change(box(), { target: { value: 'Yes.' } }); });
      rerender(<DecisionsPanel {...props} snapshot={snapshot(report())} />);
      expect(box()).toHaveValue('Yes.');
      expect(screen.queryByRole('region', { name: 'Held drafts in alpha' })).toBeNull();
    });

    it('holds a reply whose request was ended elsewhere at the top, and the list never says nothing needs attention while it is held', () => {
      const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', [ANSWERED]) })]));
      act(() => {
        fireEvent.change(within(screen.getByRole('article', { name: 'Which port does the trial Tower use?' })).getByRole('textbox', { name: 'Ask main' }), { target: { value: 'Yes, start it.' } });
      });
      rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [], { requests: requestsOf('alpha', []) })]))} />);
      const held = screen.getByRole('region', { name: 'Held drafts in alpha' });
      expect(held).toHaveTextContent('This request was ended, so your reply was not sent.');
      expect(held).toHaveTextContent('Yes, start it.');
      expect(screen.queryByText('Nothing needs your attention.')).toBeNull();
      act(() => { fireEvent.click(within(held).getByRole('button', { name: 'Discard' })); });
      expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
    });

    it('holds a reply when its workspace stops, as a draft is held', () => {
      const { rerender, props } = renderPanel(decisionsReport([
        decisionsWorkspace('alpha', [item('main-1')]),
        decisionsWorkspace('beta', [], { requests: requestsOf('beta', [ANSWERED]) }),
      ]));
      showRequest('beta', 'Which port does the trial Tower use?');
      act(() => {
        fireEvent.change(within(screen.getByRole('article', { name: 'Which port does the trial Tower use?' })).getByRole('textbox', { name: 'Ask main' }), { target: { value: 'Yes.' } });
      });
      rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]))} />);
      expect(screen.getByRole('region', { name: 'Held drafts in beta' })).toHaveTextContent('Its workspace is no longer running, so this reply was not sent.');
    });
  });

  it('answers a later answer on its row, as a read brings it', () => {
    const { rerender, props } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [PENDING]) })]));
    expect(requestRow('Rebuild the docs index').querySelector('.decisions-pending')).not.toBeNull();
    const answered: DecisionRequest = { ...PENDING, qa: [{ ...PENDING.qa[0], answered: true } as typeof PENDING.qa[0], answerEntry(1, 'Done.', 0)], waitingOn: 'owner' };
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [answered]) })]))} />);
    expect(within(requestRow('Rebuild the docs index')).getByText('answered')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Attention' }).parentElement).toHaveTextContent('Attention· 2 waiting');
  });
});

describe('Issue #2344: a base and the IDE per workspace, for a host that embeds these views', () => {
  const A = 'request.0000000a';
  const B = 'request.0000000b';
  const ELSEWHERE = 'https://elsewhere.example/w/alpha/';
  const report = () => decisionsReport([
    decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [request(A, 'Rebuild the docs index', HOUR, true)]) }),
    decisionsWorkspace('beta', [item('review-7')], { requests: requestsOf('beta', [request(B, 'Which port does it use?', 2 * HOUR, true)]) }),
  ]);
  const hrefs = () => [...document.querySelectorAll('.codev-machine-decisions a[href]')].map((a) => a.getAttribute('href') ?? '');
  /** Rule `ref`'s item with a free answer, and give the URL it was sent to. */
  async function ruleUrl(ref: string): Promise<string> {
    fetchMock.mockClear();
    expand(ref);
    const row = rowFor(ref);
    act(() => { fireEvent.change(within(row).getByRole('textbox'), { target: { value: 'an answer' } }); });
    act(() => { fireEvent.click(within(row).getByRole('button', { name: 'Send my own answer' })); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    return (fetchMock.mock.calls[0] as [string])[0];
  }

  beforeEach(() => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'stale', message: 'The item changed since you opened it.' }));
  });

  it("workspaceBase moves the links and the routes of that workspace, and only of it: its rows' links, its host's routes", async () => {
    renderPanel(report());
    const before = hrefs();
    // Absent: every row link on the workspace's own base (the item rows and the request rows).
    expect(before.filter((href) => href.startsWith(`./workspace/${encodeWorkspacePath(ALPHA)}/`))).toHaveLength(4);
    expect(before.filter((href) => href.startsWith(`./workspace/${encodeWorkspacePath(BETA)}/`))).toHaveLength(4);
    cleanup();

    const workspaceBase = vi.fn((path: string) => (path === ALPHA ? ELSEWHERE : `./workspace/${encodeWorkspacePath(path)}/`));
    renderPanel(report(), { workspaceBase });
    const alphaBase = `./workspace/${encodeWorkspacePath(ALPHA)}/`;
    expect(hrefs()).toEqual(before.map((href) => (href.startsWith(alphaBase) ? ELSEWHERE + href.slice(alphaBase.length) : href)));
    expect(within(rowFor('alpha › main-1')).getByRole('link', { name: "Open main-1 in alpha's Attention tab" }))
      .toHaveAttribute('href', `${ELSEWHERE}?tab=decisions&item=main-1`);
    expect(screen.getByRole('link', { name: 'alpha' })).toHaveAttribute('href', `${ELSEWHERE}?tab=decisions`);
    expect(await ruleUrl('alpha › main-1')).toBe(`${ELSEWHERE}api/decisions/rule`);
    expect(await ruleUrl('beta › review-7')).toBe(`./workspace/${encodeWorkspacePath(BETA)}/api/decisions/rule`);
  });

  it("without workspaceBase, the row links follow baseUrl as the routes do (before #2344 they ignored it)", async () => {
    renderPanel(report(), { baseUrl: '/t/tower-b/' });
    const base = `/t/tower-b/workspace/${encodeWorkspacePath(ALPHA)}/`;
    expect(within(rowFor('alpha › main-1')).getByRole('link', { name: "Open main-1 in alpha's Attention tab" }))
      .toHaveAttribute('href', `${base}?tab=decisions&item=main-1`);
    expect(screen.getByRole('link', { name: 'alpha' })).toHaveAttribute('href', `${base}?tab=decisions`);
    expect(await ruleUrl('alpha › main-1')).toBe(`${base}api/decisions/rule`);
  });

  it("ideFor gives each workspace's rows its own IDE availability, over the view's one ide", () => {
    const ideFor = vi.fn((path: string) => (path === ALPHA ? { available: false, reason: 'Not on this host.' } : null));
    const { onOpenIde } = renderPanel(report(), { ide: { available: true, reason: null }, ideFor });
    // alpha's item row and request row.
    const alphaIde = screen.getAllByRole('button', { name: 'Open alpha in the Codev IDE (not available: Not on this host.)' });
    expect(alphaIde).toHaveLength(2);
    for (const button of alphaIde) expect(button).toBeDisabled();
    // beta: the host knows nothing of it yet.
    const betaIde = screen.getAllByRole('button', { name: /^Open beta in the Codev IDE/ });
    expect(betaIde).toHaveLength(2);
    expect(betaIde[0].closest('[title]')).toHaveAttribute('title', 'Not available: Whether the Codev IDE is available is not known yet.');
    act(() => { fireEvent.click(betaIde[0]); });
    expect(onOpenIde).not.toHaveBeenCalled();
    cleanup();

    const opened = renderPanel(report(), { ide: null, ideFor: (path) => (path === BETA ? { available: true, reason: null } : null) });
    act(() => { fireEvent.click(within(rowFor('beta › review-7')).getByRole('button', { name: 'Open beta in the Codev IDE' })); });
    expect(opened.onOpenIde).toHaveBeenCalledWith(BETA);
  });

  it("shows no workspace path anywhere: a path is only a map key and an option's value, so a host can key workspaces its own way", async () => {
    const full = decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], {
        path: 'host-a:7',
        requests: trackedOf('alpha', [request(A, 'Rebuild the docs index', HOUR, true)], [request('request.0000000c', 'Kept aside', 3 * HOUR)]),
        stuck: [stuckTerminal('main', 4 * MIN)],
      }),
      decisionsWorkspace('beta', [item('review-7')], { path: 'host-b:9', requests: requestsOf('beta', [request(B, 'Which port does it use?', 2 * HOUR)]) }),
      decisionsWorkspace('gamma', [], { path: 'host-c:3', hasFile: true, open: null, reason: 'it is locked' }),
    ]);
    const bases: Record<string, string> = { 'host-a:7': 'https://a.example/w/7/', 'host-b:9': 'https://b.example/w/9/', 'host-c:3': 'https://c.example/w/3/' };
    renderPanel(full, { workspaceBase: (key) => bases[key] });
    const section = document.querySelector<HTMLElement>('.codev-machine-decisions')!;
    // Each kind of row, the menu, the request form's selector and the note are there.
    expect(screen.getByRole('group', { name: 'Stuck' })).toBeInTheDocument();
    expect(section.querySelector('.codev-machine-decisions__tracking')).not.toBeNull();
    expect(screen.getByRole('combobox', { name: 'Workspace' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Workspace to ask' })).toBeInTheDocument();
    expect(section).toHaveTextContent('gamma: its Decisions file could not be read: it is locked');

    const keys = Object.keys(bases);
    // Raw, or in either form a path takes in a URL.
    const shows = (text: string) => keys.some((key) => [key, encodeURIComponent(key), encodeWorkspacePath(key)].some((form) => text.includes(form)));
    expect(shows(section.textContent ?? '')).toBe(false);
    for (const element of section.querySelectorAll('*')) {
      for (const attr of element.attributes) {
        // The two places a path may be: an option's value, and a row's key.
        if ((element.tagName === 'OPTION' && attr.name === 'value') || attr.name === 'data-row-key') continue;
        // Element ids carry it encoded, as anchors; nothing shows them.
        if (['id', 'aria-controls', 'aria-labelledby', 'aria-describedby'].includes(attr.name)) continue;
        expect(shows(attr.value) ? `${element.tagName} ${attr.name}="${attr.value}"` : null).toBeNull();
      }
    }
    expect([...section.querySelectorAll('option')].filter((o) => keys.includes(o.value)).length).toBeGreaterThan(0);
    // The keys reach the host's own bases: links and routes alike.
    expect(within(rowFor('alpha › main-1')).getByRole('link', { name: "Open main-1 in alpha's Attention tab" }))
      .toHaveAttribute('href', 'https://a.example/w/7/?tab=decisions&item=main-1');
    expect(await ruleUrl('beta › review-7')).toBe('https://b.example/w/9/api/decisions/rule');
  });
});

describe('Issue #2431: after a ruling, and the decision rows\' Esc and Not sent', () => {
  // Oldest first: alpha › main-1, beta › review-7, alpha › main-2.
  const alphaItems = [item('main-1', { stamp: { raw: 'r', instant: ago(3 * HOUR) } }), item('main-2', { stamp: { raw: 'r', instant: ago(HOUR) } })];
  const betaItems = [item('review-7', { stamp: { raw: 'r', instant: ago(2 * HOUR) } })];
  const twoWorkspaces = (alpha = alphaItems, beta = betaItems) => decisionsReport([decisionsWorkspace('alpha', alpha), decisionsWorkspace('beta', beta)]);
  const ruledItem = (i: DecisionItem, text: string): DecisionItem => ({ ...i, currentRuling: text, writable: false });
  const refs = () => rows().map(refOf);

  /** The list's done line: a polite status, outside every card. */
  function doneStatus(): HTMLElement {
    const status = document.querySelector<HTMLElement>('.codev-machine-decisions__done');
    if (!status) throw new Error('no done line');
    expect(status).toHaveAttribute('role', 'status');
    expect(status.closest('article')).toBeNull();
    return status;
  }
  const section = () => document.querySelector<HTMLElement>('section.codev-machine-decisions')!;
  const toggleOf = (ref: string) => within(rowFor(ref)).getByRole('button', { name: new RegExp(`^(Show|Hide) ${ref}$`) });
  const cardOf = (ref: string) => rowFor(ref).querySelector<HTMLElement>('.decisions-card');
  const sendButton = (ref: string) => within(rowFor(ref)).getByRole('button', { name: /^(Send|Sending|Choose a word or type your answer|Read again)/ });
  /** Issue #2439: the owner presses approve on a row's card; the page chooses no word. */
  const approve = (ref: string) => act(() => { fireEvent.click(within(rowFor(ref)).getByRole('button', { name: /approve/ })); });
  /** The rule route answers each press with what `answer` gives; every other route fails. */
  function ruleAnswers(answer: () => Promise<Response>) {
    fetchMock.mockImplementation(async (url: string) => (String(url).endsWith('/rule') ? answer() : jsonResponse(500, {})));
  }
  const ruledIn = (items: DecisionItem[], id: string, word: string) => async () => jsonResponse(200, { ok: true, document: ruledDocument(items, id, word) });
  async function pressSend(ref: string) {
    await act(async () => { fireEvent.click(sendButton(ref)); });
  }

  it('has its status region there, empty, before any ruling', () => {
    renderPanel(twoWorkspaces());
    expect(doneStatus()).toBeEmptyDOMElement();
  });

  it('says what went and how many still wait across the workspaces, and the next row\'s open card takes the focus', async () => {
    ruleAnswers(ruledIn(alphaItems, 'main-1', 'approve'));
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    expand('beta › review-7');
    approve('alpha › main-1');
    sendButton('alpha › main-1').focus();
    await pressSend('alpha › main-1');
    await waitFor(() => expect(refs()).toEqual(['beta › review-7', 'alpha › main-2']));
    expect(doneStatus()).toHaveTextContent(/^Sent “approve”\. 2 wait on you\.$/);
    expect(document.activeElement).toBe(cardOf('beta › review-7'));
  });

  it('puts the focus on the next row\'s toggle when that row is closed', async () => {
    ruleAnswers(ruledIn(alphaItems, 'main-1', 'approve'));
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    approve('alpha › main-1');
    sendButton('alpha › main-1').focus();
    await pressSend('alpha › main-1');
    await waitFor(() => expect(refs()).toEqual(['beta › review-7', 'alpha › main-2']));
    expect(document.activeElement).toBe(toggleOf('beta › review-7'));
  });

  it('puts the focus on the nearest row before when none after takes a word, and on the list when none is left', async () => {
    const one = [alphaItems[0]];
    ruleAnswers(ruledIn(betaItems, 'review-7', 'approve'));
    renderPanel(twoWorkspaces(one));
    expand('beta › review-7');
    approve('beta › review-7');
    sendButton('beta › review-7').focus();
    await pressSend('beta › review-7');
    await waitFor(() => expect(refs()).toEqual(['alpha › main-1']));
    expect(document.activeElement).toBe(toggleOf('alpha › main-1'));

    ruleAnswers(ruledIn(one, 'main-1', 'approve'));
    expand('alpha › main-1');
    approve('alpha › main-1');
    sendButton('alpha › main-1').focus();
    await pressSend('alpha › main-1');
    await waitFor(() => expect(refs()).toEqual([]));
    expect(doneStatus()).toHaveTextContent(/^Sent “approve”\. Nothing else waits on you\.$/);
    expect(document.activeElement).toBe(section());
  });

  it('leaves the focus where the owner has gone, when a read finishes a ruling not known', async () => {
    ruleAnswers(async () => { throw new TypeError('Failed to fetch'); });
    const { rerender, props } = renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    approve('alpha › main-1');
    await pressSend('alpha › main-1');
    await waitFor(() => expect(sendButton('alpha › main-1')).toHaveAccessibleName('Read again'));
    toggleOf('alpha › main-2').focus();
    rerender(<DecisionsPanel {...props} snapshot={snapshot(twoWorkspaces([ruledItem(alphaItems[0], 'approve'), alphaItems[1]]))} />);
    expect(refs()).toEqual(['beta › review-7', 'alpha › main-2']);
    expect(doneStatus()).toHaveTextContent(/^Sent “approve”\. 2 wait on you\.$/);
    expect(document.activeElement).toBe(toggleOf('alpha › main-2'));
  });

  it('says two workspaces\' rulings one read finishes in one line, each sent, then the count once', async () => {
    ruleAnswers(async () => { throw new TypeError('Failed to fetch'); });
    const { rerender, props } = renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    expand('beta › review-7');
    approve('alpha › main-1');
    await pressSend('alpha › main-1');
    act(() => { fireEvent.click(within(rowFor('beta › review-7')).getByRole('button', { name: /check-first/ })); });
    await pressSend('beta › review-7');
    await waitFor(() => expect(sendButton('beta › review-7')).toHaveAccessibleName('Read again'));
    rerender(<DecisionsPanel {...props} snapshot={snapshot(twoWorkspaces(
      [ruledItem(alphaItems[0], 'approve'), alphaItems[1]],
      [ruledItem(betaItems[0], 'check-first')],
    ))} />);
    expect(refs()).toEqual(['alpha › main-2']);
    expect(doneStatus()).toHaveTextContent(/^Sent “approve”\. Sent “check-first”\. 1 waits on you\.$/);
    expect(doneStatus().children).toHaveLength(1);
  });

  it('Esc in a card closes its row, keeps the draft, says Not sent, and puts the focus on the row\'s toggle', () => {
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    const note = within(rowFor('alpha › main-1')).getByRole('textbox', { name: /^Your own answer/ });
    act(() => { fireEvent.change(note, { target: { value: 'after CI' } }); });
    note.focus();
    act(() => { fireEvent.keyDown(note, { key: 'Escape' }); });
    expect(cardOf('alpha › main-1')).toBeNull();
    expect(document.activeElement).toBe(toggleOf('alpha › main-1'));
    expect(toggleOf('alpha › main-1')).toHaveAttribute('aria-expanded', 'false');
    expect(within(rowFor('alpha › main-1')).getByText('Not sent')).toBeInTheDocument();
    expand('alpha › main-1');
    expect(within(rowFor('alpha › main-1')).getByRole('textbox', { name: /^Your own answer/ })).toHaveValue('after CI');
    expect(within(rowFor('alpha › main-1')).queryByText('Not sent')).toBeNull();
  });

  it('Esc does nothing during a composition, or once something in the card has handled it', () => {
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    const note = within(rowFor('alpha › main-1')).getByRole('textbox', { name: /^Your own answer/ });
    act(() => { fireEvent.keyDown(note, { key: 'Escape', isComposing: true }); });
    act(() => { fireEvent.keyDown(note, { key: 'Escape', keyCode: 229 }); });
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    handled.preventDefault();
    act(() => { note.dispatchEvent(handled); });
    expect(cardOf('alpha › main-1')).not.toBeNull();
  });

  it('says Not sent on a closed row for the owner\'s word, never for an untouched card', () => {
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    act(() => { fireEvent.click(toggleOf('alpha › main-1')); });
    expect(within(rowFor('alpha › main-1')).queryByText('Not sent')).toBeNull();
    expand('alpha › main-1');
    act(() => { fireEvent.click(within(rowFor('alpha › main-1')).getByRole('button', { name: /check-first/ })); });
    act(() => { fireEvent.click(toggleOf('alpha › main-1')); });
    expect(within(rowFor('alpha › main-1')).getByText('Not sent')).toBeInTheDocument();
    // Another workspace's item of the same row place says nothing.
    expect(within(rowFor('beta › review-7')).queryByText('Not sent')).toBeNull();
  });

  it('keeps a ruling being sent across a closed row, says no Not sent for it, and takes its answer while closed', async () => {
    let answer!: (response: Response) => void;
    ruleAnswers(() => new Promise<Response>((resolve) => { answer = resolve; }));
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    approve('alpha › main-1');
    act(() => { fireEvent.change(within(rowFor('alpha › main-1')).getByRole('textbox', { name: /^Your own answer/ }), { target: { value: 'ship' } }); });
    await pressSend('alpha › main-1');
    expect(sendButton('alpha › main-1')).toHaveAccessibleName('Sending…');
    act(() => { fireEvent.click(toggleOf('alpha › main-1')); });
    expect(within(rowFor('alpha › main-1')).queryByText('Not sent')).toBeNull();
    expand('alpha › main-1');
    expect(sendButton('alpha › main-1')).toHaveAccessibleName('Sending…');
    act(() => { fireEvent.click(toggleOf('alpha › main-1')); });
    toggleOf('alpha › main-1').focus();
    await act(async () => { answer(jsonResponse(200, { ok: true, document: ruledDocument(alphaItems, 'main-1', 'approve\n\nship') })); });
    await waitFor(() => expect(refs()).toEqual(['beta › review-7', 'alpha › main-2']));
    expect(doneStatus()).toHaveTextContent(/^Sent “approve”\. 2 wait on you\.$/);
  });

  it('keeps a ruling not known across a closed row, saying no Not sent, and reopens it not known', async () => {
    ruleAnswers(async () => { throw new TypeError('Failed to fetch'); });
    renderPanel(twoWorkspaces());
    expand('alpha › main-1');
    act(() => { fireEvent.click(within(rowFor('alpha › main-1')).getByRole('button', { name: /check-first/ })); });
    await pressSend('alpha › main-1');
    await waitFor(() => expect(sendButton('alpha › main-1')).toHaveAccessibleName('Read again'));
    act(() => { fireEvent.click(toggleOf('alpha › main-1')); });
    expect(within(rowFor('alpha › main-1')).queryByText('Not sent')).toBeNull();
    expand('alpha › main-1');
    expect(sendButton('alpha › main-1')).toHaveAccessibleName('Read again');
    expect(within(rowFor('alpha › main-1')).getByRole('alert')).toHaveTextContent('It is not known whether this was sent.');
    expect(within(rowFor('alpha › main-1')).getByRole('button', { name: /check-first/ })).toBePressed();
  });
});

it('uses the workspace Done route for a follow-up in Tracking, even without a tracked request', async () => {
  const at = new Date(NOW).toISOString();
  const id = 'followup.00000001';
  const followup = {
    id, architect: 'review', title: 'Check the migration', owes: 'Give the owner a report',
    openedAt: at, dueAt: null, latestNewsAt: at, endedAt: null,
    posts: [{ kind: 'news' as const, markdown: 'It ran.', at }],
  };
  const requests = trackedOf('alpha', [], []);
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, id, requests }));
  renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests, followups: [followup] })]));
  const group = document.querySelector<HTMLDetailsElement>('.codev-machine-decisions__tracking')!;
  expect(group.querySelector('summary')).toHaveTextContent('Tracking 1');
  group.open = true;
  const card = within(group).getByRole('article', { name: followup.title });
  expect(card).toHaveTextContent('review follows up');
  expect(card).toHaveTextContent('It ran.');
  expect(document.querySelector('.codev-machine-decisions__count')).toHaveTextContent('· 1 waiting');
  await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Done' })));
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain('/api/decisions/requests/done');
  expect(JSON.parse(init.body as string)).toEqual({ id });
  expect(document.querySelector('.codev-machine-decisions__tracking')).toBeNull();
  expect(document.querySelector('.codev-machine-decisions__count')).toHaveTextContent('· 1 waiting');
});

describe('Spec 2496: On ice and Put on ice… on the landing page', () => {
  const SINCE = new Date(2026, 11, 2).toISOString();
  const onIce = { since: SINCE, until: null };
  const fresh = (id: string, extra: Partial<DecisionItem> = {}) => item(id, { onIce: null, ...extra });
  const parked = (id: string, extra: Partial<DecisionItem> = {}) => item(id, { onIce, ...extra });
  const count = () => screen.getByRole('heading', { name: 'Attention' }).parentElement!.querySelector('.codev-machine-decisions__count')?.textContent ?? null;
  const onIceGroup = () => document.querySelector<HTMLDetailsElement>('.codev-machine-decisions__on-ice');
  const documentOf = (items: DecisionItem[]): DecisionsDocument => ({ path: 'codev/state/pending-decisions.md', version: 'v-after', items, problems: [], ruledMarkdown: '' });

  it('lists the items on ice in a collapsed group above Tracking, each with since and until, counted nowhere', () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [fresh('main-1'), parked('main-2')], { requests: trackedOf('alpha', [], [request('request.0000000a', 'Which port?', HOUR, true)]) }),
      decisionsWorkspace('beta', [parked('main-3', { stamp: { raw: 'r', instant: ago(3 * HOUR) } })]),
    ]));
    expect(count()).toBe('· 1 waiting');
    const group = onIceGroup()!;
    expect(group.open).toBe(false);
    expect(group.querySelector('summary')).toHaveTextContent(/^On ice 2$/);
    expect(group.compareDocumentPosition(document.querySelector('.codev-machine-decisions__tracking:not(.codev-machine-decisions__on-ice)')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const iced = [...group.querySelectorAll<HTMLElement>('.codev-machine-decision')];
    expect(iced.map((row) => row.querySelector('.codev-machine-decision__ref')!.textContent)).toEqual(['beta › main-3', 'alpha › main-2']);
    expect(iced[0]).toHaveTextContent('on ice since Dec 2, 2026');
    expect(iced[0]).toHaveTextContent('until you say');
    expect(screen.getByRole('group', { name: 'Decisions' })).not.toHaveTextContent('Question main-2?');
  });

  it('says nothing needs attention with only items on ice', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [parked('main-2')])]));
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
    expect(count()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Put on ice…' })).toBeNull();
  });

  it("opens a row to the item's card, which offers Bring back", () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [parked('main-2')])]));
    act(() => { fireEvent.click(within(onIceGroup()!).getByRole('button', { name: 'Show alpha › main-2', hidden: true })); });
    const card = within(onIceGroup()!).getByRole('article', { hidden: true });
    expect(within(card).getByRole('button', { name: 'Bring back', hidden: true })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Put on ice', hidden: true })).toBeNull();
  });

  it("Bring back on a row goes through its workspace's unice route, and the item returns to the list and its count", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, document: documentOf([fresh('main-2')]) }));
    const { onRuled } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [parked('main-2')])]));
    await act(async () => { fireEvent.click(within(onIceGroup()!).getByRole('button', { name: 'Bring back', hidden: true })); });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`./workspace/${encodeWorkspacePath(ALPHA)}/api/decisions/unice`);
    expect(JSON.parse(String(init.body))).toEqual({ ids: ['main-2'] });
    expect(onRuled).toHaveBeenCalledTimes(1);
    expect(onIceGroup()).toBeNull();
    expect(count()).toBe('· 1 waiting');
  });

  it('shows a refused Bring back on its row', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'workspace-stopped', message: 'The workspace is stopped, and nothing was brought back.' }));
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [parked('main-2')])]));
    await act(async () => { fireEvent.click(within(onIceGroup()!).getByRole('button', { name: 'Bring back', hidden: true })); });
    expect(within(onIceGroup()!).getByRole('alert', { hidden: true })).toHaveTextContent('nothing was brought back');
  });

  it("Put on ice… asks which workspace when every one is shown, then puts its choice on ice through that workspace", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true, document: documentOf([parked('main-3'), parked('web-4')]) }));
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [fresh('main-1')]),
      decisionsWorkspace('beta', [fresh('main-3'), fresh('web-4')]),
    ]));
    expect(count()).toBe('· 3 waiting');
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Put on ice…' })); });
    const dialog = screen.getByRole('alertdialog', { name: 'Put on ice' });
    const workspace = within(dialog).getByRole('combobox', { name: 'Workspace' });
    expect(within(workspace).getAllByRole('option').map((o) => o.textContent)).toEqual(['alpha', 'beta']);
    act(() => { fireEvent.change(workspace, { target: { value: BETA } }); });
    expect(within(dialog).getAllByRole('radio').map((radio) => radio.parentElement!.textContent)).toEqual([
      'All open items (2)', "main's open items (1)", "web's open items (1)", 'until I say', 'until a date',
    ]);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Put on ice' })); });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`./workspace/${encodeWorkspacePath(BETA)}/api/decisions/ice`);
    expect(JSON.parse(String(init.body))).toEqual({ ids: ['main-3', 'web-4'] });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(count()).toBe('· 1 waiting');
    expect(onIceGroup()!.querySelector('summary')).toHaveTextContent(/^On ice 2$/);
  });

  it("asks no workspace for the menu's own, and keeps a refusal in the dialog, reading the list again", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'already-ruled', message: 'Item main-1 already has your word under it, so nothing was put on ice.' }));
    const { onRuled } = renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [fresh('main-1')]),
      decisionsWorkspace('beta', [fresh('main-3')]),
    ]));
    act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: ALPHA } }); });
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Put on ice…' })); });
    const dialog = screen.getByRole('alertdialog', { name: 'Put on ice' });
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Put on ice' })); });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Item main-1 already has your word');
    expect(onRuled).toHaveBeenCalledTimes(1);
    act(() => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('stays open with its refusal when the next read leaves no open item, and does not reopen by itself when one comes', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'heading-missing', message: 'Item main-1 is not under ## Open, so nothing was put on ice.' }));
    const { props, rerender } = renderPanel(decisionsReport([decisionsWorkspace('alpha', [fresh('main-1')])]));
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Put on ice…' })); });
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Put on ice' })).getByRole('button', { name: 'Put on ice' })); });
    // The list read again: nothing open is left.
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [])]))} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Put on ice' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('not under ## Open');
    expect(within(dialog).getByText('No open item is left to put on ice.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Put on ice' })).toBeDisabled();
    act(() => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [fresh('main-4')])]))} />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it("keeps a refusal with its workspace: when that one leaves the list, it says whose it was, and the choices start again", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { ok: false, code: 'workspace-stopped', message: 'The workspace is stopped, and nothing was put on ice.' }));
    const { props, rerender } = renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [fresh('main-1')]),
      decisionsWorkspace('beta', [fresh('main-3'), fresh('web-4')]),
    ]));
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Put on ice…' })); });
    const dialog = screen.getByRole('alertdialog', { name: 'Put on ice' });
    act(() => { fireEvent.change(within(dialog).getByRole('combobox', { name: 'Workspace' }), { target: { value: BETA } }); });
    act(() => { fireEvent.click(within(dialog).getByRole('radio', { name: "main's open items (1)" })); });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Put on ice' })); });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('The workspace is stopped');
    // beta leaves the list; alpha is what the dialog now shows.
    rerender(<DecisionsPanel {...props} snapshot={snapshot(decisionsReport([decisionsWorkspace('alpha', [fresh('main-1')])]))} />);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/^beta: The workspace is stopped/);
    expect(within(dialog).getByRole('radio', { name: 'All open items (1)' })).toBeChecked();
  });

  it('offers no Put on ice… from a Tower whose items carry no onIce', () => {
    renderPanel(decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]));
    expect(screen.queryByRole('button', { name: 'Put on ice…' })).toBeNull();
  });
});
