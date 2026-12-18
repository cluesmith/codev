/**
 * Spec 2338: the History group in the Attention view (test scenarios 13 to 16): closed on every mount
 * with no count, read on opening and when the document changes while open; its rows, the line note and
 * a row opened in place to a read-only card; the one box, the rows narrowing under it, and the states of section 7;
 * and History or Closed by what the host offers, never both.
 *
 * The polling hook is replaced by a stateful fake, as in DecisionsView.requests.test.tsx, so a test can
 * push the document a poll would bring. When the group reads is useHistory's (useHistory.test.ts); here,
 * what the owner sees and does.
 */
import { useCallback, useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import type {
  DecisionHistoryCard,
  DecisionHistoryTopic,
  DecisionItem,
  DecisionQaEntry,
  DecisionRequests,
  DecisionsDocument,
} from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';
import type { DecisionHistoryResult, DecisionHistoryTopicResult, DecisionsViewHost } from '../host.js';

let initialState: DecisionsState = { status: 'loading' };
let pushState: (state: DecisionsState) => void = () => { throw new Error('DecisionsView is not rendered'); };

vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: () => {
    const [state, setState] = useState<DecisionsState>(initialState);
    pushState = setState;
    const applyDocument = useCallback((document: DecisionsDocument) => setState({ status: 'ready', document }), []);
    const applyRequests = useCallback((requests: DecisionRequests) => {
      setState(prev => (prev.status === 'ready' ? { status: 'ready', document: { ...prev.document, requests } } : prev));
    }, []);
    return { state, applyDocument, applyRequests };
  },
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { historyWhen } from '../components/decisions/HistoryCard.js';
import { pendingWord } from '../components/decisions/Thread.js';
import { HISTORY_PAUSE_MS } from '../hooks/useHistory.js';
import { fakeDecisionsHost, fakeHistoryHost } from './fakeHost.js';

/** Issue #2443: a card's words: the buttons that say whether they are chosen. */
const wordsIn = (scope: HTMLElement) => within(scope).queryAllByRole<HTMLButtonElement>('button').filter(button => button.hasAttribute('aria-pressed'));

const AT = '2026-12-14T22:32:00.000Z';
const LEFT = '2026-12-14T22:40:00.000Z';

function topic(n: number, overrides: Partial<DecisionHistoryTopic> = {}): DecisionHistoryTopic {
  return { key: `item:${n}`, type: 'item', id: `main-${n}`, title: `Topic ${n}`, outcome: 'ruled', word: 'approve', at: AT, line: null, ...overrides };
}
function lineTopic(n: number, id: string, text: string): DecisionHistoryTopic {
  return { key: `line:${n}`, type: 'line', id, title: `**${id}** · ${text}`, outcome: null, word: null, at: null, line: `- **${id}** · ${text}` };
}

const RULED = topic(1, { title: 'Ship the backup job?' });
const DONE: DecisionHistoryTopic = {
  key: 'request:request.0a1b2c3d', type: 'request', id: 'request.0a1b2c3d', title: 'Rebuild the docs index',
  outcome: 'ended', word: null, at: '2026-12-14T21:00:00.000Z', line: null,
};
const CLOSED = topic(2, { title: 'Rotate the keys?', outcome: 'closed', word: null, at: LEFT });
const LINE_1 = lineTopic(1, 'main-40', 'ruled `merge` 9:02 pm: merged');
const LINE_2 = lineTopic(2, 'main-39', 'ruled `hold` 8:10 pm');

const asked = (number: number, markdown: string, answered: boolean): DecisionQaEntry =>
  ({ kind: 'asked', number, markdown, time: '2026-12-14 21:05 UTC', instant: '2026-12-14T21:05:00.000Z', to: 'main', answered, delivery: 'delivered' });
const answer = (number: number, markdown: string): DecisionQaEntry =>
  ({ kind: 'answer', name: 'main', number, markdown, time: '2026-12-14 21:12 UTC', instant: `2026-12-14T21:1${number}:00.000Z` });

const ITEM: DecisionItem = {
  id: 'main-1',
  stamp: null,
  question: 'Ship the backup job?',
  bodyMarkdown: 'The **backup** job runs nightly.',
  options: [{ word: 'approve', description: 'ship it', recommended: true }, { word: 'hold', description: 'wait a week', recommended: false }],
  currentRuling: '',
  // Two answered exchanges, the first folded, then a question that never had its answer.
  qa: [asked(1, 'Which disk?', true), answer(1, 'The second.'), asked(2, 'How long does it take?', true), answer(2, 'Ten minutes.'), asked(3, 'And the restore?', false)],
  questionTo: 'main',
  fingerprint: 'fp-main-1',
  problems: [],
  writable: false,
  kind: 'decision',
};

const ITEM_CARD: DecisionHistoryCard = {
  type: 'item',
  key: RULED.key,
  item: ITEM,
  outcome: 'ruled',
  ruling: { word: 'approve', text: 'approve\n\nShip it <b>tonight</b>.', at: AT, route: 'tab' },
  closingLine: '- **main-1** · ruled `approve` 10:32 pm: shipped',
  leftAt: LEFT,
};

const CLOSED_CARD: DecisionHistoryCard = {
  type: 'item',
  key: CLOSED.key,
  item: { ...ITEM, id: 'main-2', question: 'Rotate the keys?', qa: [], kind: 'task', options: [{ word: 'done', description: '', recommended: false }] },
  outcome: 'closed',
  ruling: null,
  closingLine: null,
  leftAt: LEFT,
};

const REQUEST_CARD: DecisionHistoryCard = {
  type: 'request',
  key: DONE.key,
  request: {
    id: 'request.0a1b2c3d',
    qa: [asked(1, 'Rebuild the docs index', true), answer(1, 'Rebuilt.'), asked(2, 'And the search?', false)],
    waitingOn: 'architect',
    trackedAt: '2026-12-14T20:00:00.000Z',
  },
  doneAt: '2026-12-14T21:00:00.000Z',
};

const CARDS: Record<string, DecisionHistoryCard> = { [RULED.key]: ITEM_CARD, [CLOSED.key]: CLOSED_CARD, [DONE.key]: REQUEST_CARD };

function documentOf(version: string, items: DecisionItem[] = []): DecisionsDocument {
  return { path: 'codev/state/pending-decisions.md', version, items, ruledMarkdown: '- **main-40** · ruled `merge` 9:02 pm: merged', problems: [] };
}

const topics = (...list: DecisionHistoryTopic[]): DecisionHistoryResult => ({ kind: 'topics', topics: list, more: false });

let host = fakeHistoryHost();

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  host = fakeHistoryHost();
  host.history.mockImplementation(async () => topics(RULED, DONE, CLOSED, LINE_1, LINE_2));
  host.historyTopic.mockImplementation(async (key): Promise<DecisionHistoryTopicResult> => (
    CARDS[key] ? { kind: 'topic', topic: CARDS[key] } : { kind: 'refused', code: 'not-found', message: "This topic is not in this workspace's history." }
  ));
  initialState = { status: 'ready', document: documentOf('v1') };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function show(viewHost: DecisionsViewHost = host) {
  return render(<DecisionsView host={viewHost} isActive />);
}

const group = () => screen.getByText('History', { selector: 'summary' }).closest('details')!;
const box = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search all history' });

/** Lets answered reads land. */
async function settle() {
  await act(async () => {});
}

/** A press on the summary; the page hears the details' toggle event as a task of its own, after it. */
async function pressSummary() {
  fireEvent.click(within(group()).getByText('History', { selector: 'summary' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

const openGroup = pressSummary;
const closeGroup = pressSummary;

/** Types into the box and lets the quarter second pass and the answer land. */
async function type(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_PAUSE_MS); });
}

const row = (name: string) => screen.getByText(name, { selector: '.decisions-history-title' }).closest('li')!;
const chevron = (name: string) => screen.getByRole('button', { name: new RegExp(`^(Show|Hide) ${name.replace(/[?.]/g, '\\$&')}$`) });

async function openRow(name: string) {
  fireEvent.click(chevron(name));
  await settle();
}

describe('History, closed (scenario 13)', () => {
  it('is closed on mount, at the very bottom, with no count, and reads nothing', async () => {
    show();
    const details = group();
    expect(details).not.toHaveAttribute('open');
    expect(details.querySelector('summary')).toHaveTextContent(/^History$/);
    expect(details.parentElement!.lastElementChild).toBe(details);
    await settle();
    expect(host.history).not.toHaveBeenCalled();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it("leaves the page's count as it is without History", () => {
    const waiting: DecisionItem = { ...ITEM, currentRuling: '', writable: true, qa: [] };
    initialState = { status: 'ready', document: documentOf('v1', [waiting]) };
    show(fakeDecisionsHost());
    const without = document.querySelector('.decisions-count')!.textContent;
    cleanup();
    show();
    expect(document.querySelector('.decisions-count')!.textContent).toBe(without);
  });

  it('reads once on opening, again when the document changes while open, and not while closed', async () => {
    show();
    act(() => pushState({ status: 'ready', document: documentOf('v2') }));
    await settle();
    expect(host.history).not.toHaveBeenCalled();
    await openGroup();
    expect(group()).toHaveAttribute('open');
    expect(host.history).toHaveBeenCalledExactlyOnceWith('');
    act(() => pushState({ status: 'ready', document: documentOf('v3') }));
    await settle();
    expect(host.history).toHaveBeenCalledTimes(2);
    await closeGroup();
    act(() => pushState({ status: 'ready', document: documentOf('v4') }));
    await settle();
    expect(host.history).toHaveBeenCalledTimes(2);
  });

  it('is closed again on a new mount', async () => {
    show();
    await openGroup();
    cleanup();
    show();
    expect(group()).not.toHaveAttribute('open');
  });
});

describe('History, its rows (scenario 14)', () => {
  it('lists each kept topic with how it ended and when, then the lines under their one note', async () => {
    show();
    await openGroup();
    expect(within(row('Ship the backup job?')).getByText('approve').tagName).toBe('CODE');
    expect(within(row('Rebuild the docs index')).getByText('done')).toBeInTheDocument();
    expect(within(row('Rotate the keys?')).getByText('closed')).toBeInTheDocument();
    const when = within(row('Ship the backup job?')).getByText(historyWhen(AT));
    expect(when.tagName).toBe('TIME');
    expect(when).toHaveAttribute('datetime', AT);
    // Kept topics first, in Tower's order.
    const titles = [...document.querySelectorAll('.decisions-history-title')].map(title => title.textContent);
    expect(titles).toEqual(['Ship the backup job?', 'Rebuild the docs index', 'Rotate the keys?']);
    // One note, above the lines; each line its own row, rendered as markdown, with no chevron.
    expect(screen.getAllByText('Kept only as their line in the decisions file: nothing more to open.')).toHaveLength(1);
    const lines = screen.getByRole('list', { name: 'Lines of ## Ruled' });
    expect(within(lines).getAllByRole('listitem').filter(item => item.classList.contains('decisions-history-row'))).toHaveLength(2);
    expect(within(lines).getByText('main-40').tagName).toBe('STRONG');
    expect(within(lines).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Show / })).toHaveLength(3);
  });

  it('says "ruled", with no empty word, for a ruling with no word whose comment begins with a blank line', async () => {
    host.history.mockImplementation(async () => topics(topic(3, { title: 'A comment alone', word: '' })));
    show();
    await openGroup();
    expect(within(row('A comment alone')).getByText('ruled')).toBeInTheDocument();
    expect(row('A comment alone').querySelector('code')).toBeNull();
  });

  it('lets a link and a picture in a card do what they do on an open card, and nothing else', async () => {
    const acting = {
      ...fakeHistoryHost(),
      ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>(),
      sendRequest: vi.fn<NonNullable<DecisionsViewHost['sendRequest']>>(),
      endRequest: vi.fn<NonNullable<DecisionsViewHost['endRequest']>>(),
      trackRequest: vi.fn<NonNullable<DecisionsViewHost['trackRequest']>>(),
    };
    acting.history.mockImplementation(host.history);
    const linked: DecisionHistoryCard = {
      ...ITEM_CARD,
      item: { ...ITEM, bodyMarkdown: 'See [the run](https://example.com/run/7).\n\n![remote](https://example.com/shot.png)' },
    };
    acting.historyTopic.mockResolvedValue({ kind: 'topic', topic: linked });
    show(acting);
    await openGroup();
    await openRow('Ship the backup job?');
    const card = within(row('Ship the backup job?').querySelector<HTMLElement>('.decisions-history-body')!).getByRole('article');
    fireEvent.click(within(card).getByRole('link', { name: 'the run' }));
    expect(acting.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/run/7');
    fireEvent.click(within(card).getByRole('img', { name: 'remote' }));
    expect(acting.showImage).toHaveBeenCalledExactlyOnceWith({ src: 'https://example.com/shot.png', alt: 'remote' });
    // Reading, never writing: no member that acts on a topic was called.
    for (const member of [acting.rule, acting.ask, acting.sendRequest, acting.endRequest, acting.trackRequest]) {
      expect(member).not.toHaveBeenCalled();
    }
  });

  it('says so when nothing has ended, and shows the line rows alone when the log is empty', async () => {
    host.history.mockResolvedValueOnce(topics());
    show();
    await openGroup();
    expect(within(group()).getByText('Nothing has ended here yet.')).toBeInTheDocument();
    cleanup();
    host.history.mockResolvedValueOnce(topics(LINE_1));
    show();
    await openGroup();
    expect(within(group()).getByText('Kept only as their line in the decisions file: nothing more to open.')).toBeInTheDocument();
    expect(within(group()).queryByText('Nothing has ended here yet.')).not.toBeInTheDocument();
  });

  it("opens a ruled item in place to the card it had: its body, thread, options, ruling and line, with nothing to press but the thread's fold", async () => {
    show();
    await openGroup();
    await openRow('Ship the backup job?');
    expect(host.historyTopic).toHaveBeenCalledExactlyOnceWith('item:1');
    expect(chevron('Ship the backup job?')).toHaveAttribute('aria-expanded', 'true');
    const body = row('Ship the backup job?').querySelector('.decisions-history-body')!;
    const card = within(body as HTMLElement).getByRole('article');
    expect(card).not.toHaveAttribute('id');
    expect(within(card).getByRole('heading', { name: 'Ship the backup job?' })).toBeInTheDocument();
    expect(within(card).getByText('backup').tagName).toBe('STRONG');
    expect(within(card).getByRole('list', { name: 'Options' })).toHaveTextContent('approve: ship it');
    // The ruling, verbatim: the tag in it is text.
    expect(card.querySelector('.decisions-history-ruling')).toHaveTextContent(`Ruled approve · ${historyWhen(AT)} · on the Attention page`);
    expect(within(card).getByText(/Ship it <b>tonight<\/b>\./).tagName).toBe('PRE');
    expect(card.querySelector('.decisions-history-closing')).toHaveTextContent('Its line in ## Ruled');
    expect(card.querySelector('.decisions-history-closing')).toHaveTextContent('main-1 · ruled approve 10:32 pm: shipped');
    // A question that never had its answer says so, never that someone is answering it.
    expect(within(card).getByText(/No answer to this one/)).toBeInTheDocument();
    expect(within(card).queryByText(new RegExp(pendingWord('main-1', 3)))).not.toBeInTheDocument();
    // Read-only.
    expect(card.querySelector('textarea, input, select, form')).toBeNull();
    expect(wordsIn(card)).toHaveLength(0);
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['▸2 earlier questions and answers']);
  });

  it('draws no question box on a host that takes questions, and says a closed item had no word', async () => {
    const asking = { ...fakeHistoryHost(), ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>() };
    asking.history.mockImplementation(host.history);
    asking.historyTopic.mockImplementation(host.historyTopic);
    show(asking);
    await openGroup();
    await openRow('Ship the backup job?');
    await openRow('Rotate the keys?');
    for (const name of ['Ship the backup job?', 'Rotate the keys?']) {
      const body = row(name).querySelector<HTMLElement>('.decisions-history-body')!;
      expect(body.querySelector('textarea')).toBeNull();
      expect(within(body).queryByRole('button', { name: /Ask/ })).not.toBeInTheDocument();
    }
    const closed = row('Rotate the keys?').querySelector<HTMLElement>('.decisions-history-body')!;
    expect(closed.querySelector('.decisions-history-ending')).toHaveTextContent(`Closed with no word Tower saw · ${historyWhen(LEFT)}`);
    expect(within(closed).queryByRole('button')).not.toBeInTheDocument();
    expect(asking.ask).not.toHaveBeenCalled();
  });

  it("opens a done request to its thread and Done, with no box, Track, Done button or Tracked mark on a host that has all three", async () => {
    const requests = {
      ...fakeHistoryHost(),
      sendRequest: vi.fn<NonNullable<DecisionsViewHost['sendRequest']>>(),
      endRequest: vi.fn<NonNullable<DecisionsViewHost['endRequest']>>(),
      trackRequest: vi.fn<NonNullable<DecisionsViewHost['trackRequest']>>(),
    };
    requests.history.mockImplementation(host.history);
    requests.historyTopic.mockImplementation(host.historyTopic);
    show(requests);
    await openGroup();
    // Not the title alone: a pointer on the title opens the row too.
    fireEvent.click(screen.getByText('Rebuild the docs index', { selector: '.decisions-history-title' }));
    await settle();
    const card = within(row('Rebuild the docs index').querySelector<HTMLElement>('.decisions-history-body')!).getByRole('article');
    expect(within(card).getByText('Rebuilt.')).toBeInTheDocument();
    expect(card.querySelector('.decisions-history-ending')).toHaveTextContent(`Done · ${historyWhen('2026-12-14T21:00:00.000Z')}`);
    expect(within(card).queryByText('Tracked')).not.toBeInTheDocument();
    expect(within(card).queryByText(/is responding/)).not.toBeInTheDocument();
    expect(within(card).getByText(/No answer to this one/)).toBeInTheDocument();
    expect(card.querySelector('textarea, input, form')).toBeNull();
    expect(within(card).queryByRole('button', { name: /^(Done|Track|Send)$/ })).not.toBeInTheDocument();
  });

  it("shows a refused card's message in its place, keeps a card as read until its row closes, and reads it again on opening again", async () => {
    host.history.mockImplementation(async () => topics(topic(9, { title: 'Gone since' }), RULED));
    show();
    await openGroup();
    await openRow('Gone since');
    expect(within(row('Gone since')).getByRole('alert')).toHaveTextContent("This topic is not in this workspace's history.");
    await openRow('Ship the backup job?');
    act(() => pushState({ status: 'ready', document: documentOf('v2') }));
    await settle();
    expect(host.historyTopic).toHaveBeenCalledTimes(2);
    expect(row('Ship the backup job?').querySelector('article')).not.toBeNull();
    await openRow('Ship the backup job?');
    expect(chevron('Ship the backup job?')).toHaveAttribute('aria-expanded', 'false');
    expect(row('Ship the backup job?').querySelector('article')).toBeNull();
    await openRow('Ship the backup job?');
    expect(host.historyTopic).toHaveBeenCalledTimes(3);
  });

  it("shows a refused read's message above the list last shown", async () => {
    show();
    await openGroup();
    host.history.mockResolvedValueOnce({ kind: 'refused', code: 'workspace-stopped', message: 'This workspace is not running.' });
    act(() => pushState({ status: 'ready', document: documentOf('v2') }));
    await settle();
    expect(within(group()).getByRole('alert')).toHaveTextContent('This workspace is not running.');
    expect(row('Ship the backup job?')).toBeInTheDocument();
  });

  it('says Loading… until the first answer, and only its message when that is refused', async () => {
    let answerRead!: (result: DecisionHistoryResult) => void;
    host.history.mockReturnValueOnce(new Promise(resolve => { answerRead = resolve; }));
    show();
    await openGroup();
    expect(within(group()).getByText('Loading…')).toBeInTheDocument();
    await act(async () => answerRead({ kind: 'error', message: 'Could not reach Tower: offline' }));
    expect(within(group()).queryByText('Loading…')).not.toBeInTheDocument();
    expect(within(group()).getByRole('alert')).toHaveTextContent('Could not reach Tower: offline');
  });
});

describe('History, the box (scenario 15)', () => {
  const OLD = topic(80, { title: 'Backup the old disk', at: '2025-03-02T09:00:00.000Z' });
  const searched = (more = false): DecisionHistoryResult => ({
    kind: 'topics',
    topics: [
      topic(3, { title: 'Backup tonight?' }),
      topic(4, { title: 'Rotate the keys' }),
      OLD,
      lineTopic(5, 'main-12', 'backup moved'),
    ],
    more,
  });

  const titles = () => [...document.querySelectorAll('.decisions-history-title')].map(title => title.textContent);

  it('is one plain search box that sends at most 200 characters, with no drop-down', async () => {
    show();
    await openGroup();
    expect(box()).toHaveAttribute('placeholder', 'Search all history');
    expect(box()).toHaveAttribute('maxlength', '200');
    expect(box()).toHaveAttribute('type', 'search');
    expect(within(group()).getAllByRole('searchbox')).toHaveLength(1);
    expect(within(group()).queryByRole('combobox')).not.toBeInTheDocument();
    expect(box()).not.toHaveAttribute('aria-expanded');
    expect(box()).not.toHaveAttribute('aria-controls');
  });

  it('reads after the pause, not at the keystroke, and narrows the list to the answer', async () => {
    show();
    await openGroup();
    host.history.mockImplementation(async q => (q === '' ? topics(RULED) : searched()));
    fireEvent.change(box(), { target: { value: 'back' } });
    // Not at once. The exact quarter second is useHistory.test.ts's to pin: here the fake clock also
    // follows real time (shouldAdvanceTime), so a boundary a millisecond wide would race a loaded run.
    await settle();
    expect(host.history).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_PAUSE_MS); });
    expect(host.history).toHaveBeenLastCalledWith('back');
    expect(row('Backup the old disk')).toBeInTheDocument();
    expect(screen.queryByText('Ship the backup job?')).not.toBeInTheDocument();
  });

  it('narrows to rows alone, a line among them rendered as text, and nothing drops under the box', async () => {
    host.history.mockImplementation(async q => (q === '' ? topics(RULED) : searched()));
    show();
    await openGroup();
    box().focus();
    await type('back');
    expect(titles()).toEqual(['Backup tonight?', 'Rotate the keys', 'Backup the old disk']);
    const lines = screen.getByRole('list', { name: 'Lines of ## Ruled' });
    expect(within(lines).getByText('main-12').tagName).toBe('STRONG');
    expect(group().textContent).not.toContain('**');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    // The keys that chose a suggestion do nothing now.
    host.history.mockClear();
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await settle();
    expect(box()).toHaveValue('back');
    expect(titles()).toEqual(['Backup tonight?', 'Rotate the keys', 'Backup the old disk']);
    expect(host.history).not.toHaveBeenCalled();
    expect(host.historyTopic).not.toHaveBeenCalled();
  });

  it('opens a narrowed row in place on a tap on its title, and keeps the list narrowed', async () => {
    host.history.mockImplementation(async q => (q === '' ? topics(RULED) : searched()));
    host.historyTopic.mockResolvedValue({ kind: 'topic', topic: { ...ITEM_CARD, key: OLD.key, item: { ...ITEM, question: 'Backup the old disk' } } });
    show();
    await openGroup();
    await type('back');
    fireEvent.click(screen.getByText('Backup the old disk', { selector: '.decisions-history-title' }));
    await settle();
    expect(host.historyTopic).toHaveBeenCalledExactlyOnceWith('item:80');
    expect(chevron('Backup the old disk')).toHaveAttribute('aria-expanded', 'true');
    expect(box()).toHaveValue('back');
    expect(titles()).toEqual(['Backup tonight?', 'Rotate the keys', 'Backup the old disk']);
    // A change of the document reads the narrowed list again; the open row stays open.
    host.history.mockClear();
    act(() => pushState({ status: 'ready', document: documentOf('v2') }));
    await settle();
    expect(host.history).toHaveBeenCalledExactlyOnceWith('back');
    expect(chevron('Backup the old disk')).toHaveAttribute('aria-expanded', 'true');
  });

  it('says when nothing matches, says when more match than fifty, and returns to the last fifty when cleared', async () => {
    host.history.mockImplementation(async q => (q === '' ? { kind: 'topics', topics: [RULED], more: true } : q === 'zzz' ? topics() : searched(true)));
    show();
    await openGroup();
    // The latest fifty of more say nothing of the rest.
    expect(within(group()).queryByText(/More match than these fifty/)).not.toBeInTheDocument();
    await type('zzz');
    expect(within(group()).getByText('Nothing matches “zzz”.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Topics' })).not.toBeInTheDocument();
    await type('back');
    expect(within(group()).getByText('More match than these fifty: add a word to narrow them.')).toBeInTheDocument();
    await type('');
    expect(host.history).toHaveBeenLastCalledWith('');
    expect(row('Ship the backup job?')).toBeInTheDocument();
    expect(within(group()).queryByText(/More match than these fifty/)).not.toBeInTheDocument();
  });

  it('keeps the box and the open rows when closed and opened again, and reads again', async () => {
    host.history.mockImplementation(async q => (q === '' ? topics(RULED, CLOSED) : searched()));
    show();
    await openGroup();
    await openRow('Rotate the keys?');
    await type('back');
    await closeGroup();
    await openGroup();
    expect(box()).toHaveValue('back');
    expect(host.history).toHaveBeenCalledTimes(3);
    expect(host.history).toHaveBeenLastCalledWith('back');
    await type('');
    expect(chevron('Rotate the keys?')).toHaveAttribute('aria-expanded', 'true');
    expect(host.historyTopic).toHaveBeenCalledTimes(1);
  });
});

describe('History or Closed, by what the host offers (scenario 16)', () => {
  it('shows History and no Closed for a host with both members', () => {
    show();
    expect(screen.getByText('History', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.queryByText('Closed', { selector: 'summary' })).not.toBeInTheDocument();
  });

  it.each([
    ['neither member', fakeDecisionsHost()],
    ['history alone', (({ historyTopic: _, ...rest }) => rest)(fakeHistoryHost())],
    ['historyTopic alone', (({ history: _, ...rest }) => rest)(fakeHistoryHost())],
  ])('shows the Closed list, as today, and no History, for a host with %s', (_, viewHost) => {
    show(viewHost);
    const closed = screen.getByText('Closed', { selector: 'summary' }).closest('details')!;
    expect(within(closed).getByText('main-40').tagName).toBe('STRONG');
    expect(screen.queryByText('History', { selector: 'summary' })).not.toBeInTheDocument();
  });
});
