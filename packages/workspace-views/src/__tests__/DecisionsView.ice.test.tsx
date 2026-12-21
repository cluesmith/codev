/**
 * Spec 2496: putting items on ice in the Attention view. The card's Put on ice, until… and Bring back (shown
 * only with the host's members and a Tower that sends `onIce`), the press in flight and a refusal, the On ice
 * group (absent, collapsed, counted, Bring back, answering from it), the counts, the batch's choices, and an
 * unsent draft and question that stay with an item moving into and out of On ice. The pure pieces too.
 *
 * The polling hook is replaced by a stateful fake, as in DecisionsView.requests.test.tsx.
 */
import { useCallback, useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import type { DecisionItem, DecisionRequests, DecisionsDocument, ItemOnIce } from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';
import type { DecisionRulingResult, DecisionsViewHost } from '../host.js';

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
import { isOnIce, isWaiting, waitingCount } from '../components/decisions/kinds.js';
import { ICE_MANY_START, iceManyChoices, iceManyRequest, iceWhen, offersIce, untilOfDay } from '../components/decisions/ice.js';
import { fakeDecisionsHost, fakeIceHost } from './fakeHost.js';

/** 2026-12-20 10:00 in the test's zone. */
const NOW = new Date(2026, 11, 20, 10, 0);
const SINCE = new Date(2026, 11, 20, 9, 0).toISOString();
const DAY_22 = new Date(2026, 11, 22).toISOString();

function item(id: string, question: string, overrides: Partial<DecisionItem> = {}): DecisionItem {
  return {
    id,
    stamp: null,
    question,
    bodyMarkdown: '',
    options: [{ word: 'ship', description: 'ship it', recommended: true }],
    currentRuling: '',
    qa: [],
    questionTo: id.replace(/-\d+$/, ''),
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
    onIce: null,
    ...overrides,
  };
}

const iced = (entry: DecisionItem, until: string | null = null): DecisionItem => ({ ...entry, onIce: { since: SINCE, until } });

const SHIP = item('main-1', 'Ship it?');
const PORT = item('web-4', 'Which port?');

function documentOf(items: DecisionItem[]): DecisionsDocument {
  return { path: 'codev/state/pending-decisions.md', version: JSON.stringify(items), items, ruledMarkdown: '', problems: [] };
}

let host = fakeIceHost();

function show(items: DecisionItem[], shownHost: DecisionsViewHost = host) {
  initialState = { status: 'ready', document: documentOf(items) };
  return render(<DecisionsView host={shownHost} isActive />);
}

function push(items: DecisionItem[]) {
  act(() => pushState({ status: 'ready', document: documentOf(items) }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

const answered = (items: DecisionItem[]): DecisionRulingResult => ({ kind: 'document', document: documentOf(items) });

const card = (question: string) => screen.getByRole('heading', { name: question }).closest('article') as HTMLElement;
const onIceGroup = () => screen.queryByText('On ice', { selector: 'summary' })?.closest('details') ?? null;
const count = () => document.querySelector('.decisions-count')?.textContent ?? null;
const press = (element: HTMLElement) => act(async () => { fireEvent.click(element); });

beforeEach(() => {
  host = fakeIceHost();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('what waits and what is on ice', () => {
  it('counts an item on ice in no waiting count, and reads one from an older Tower (no field) as not on ice', () => {
    expect(isOnIce(iced(SHIP))).toBe(true);
    expect(isOnIce(SHIP)).toBe(false);
    // An older Tower's item: no `onIce` at all (typed as the reads take it, or TypeScript refuses a weak type).
    const { onIce: _gone, ...rest } = SHIP;
    const older: Pick<DecisionItem, 'onIce'> & typeof rest = rest;
    expect(isOnIce(older)).toBe(false);
    expect(isWaiting(older)).toBe(true);
    expect(isWaiting(iced(SHIP))).toBe(false);
    expect(waitingCount({ items: [iced(SHIP), PORT] })).toBe(1);
  });

  it('says since and until when, and until the owner says', () => {
    const onIce: ItemOnIce = { since: SINCE, until: DAY_22 };
    expect(iceWhen(onIce)).toEqual({ since: 'on ice since Dec 20, 2026', until: 'until Dec 22, 2026' });
    expect(iceWhen({ since: SINCE, until: null }).until).toBe('until you say');
  });

  it('takes a day after today as 00:00 of it in this zone, and refuses today, an earlier day or no day', () => {
    expect(untilOfDay('2026-12-22', NOW)).toEqual({ ok: true, until: DAY_22 });
    expect(untilOfDay('2026-12-20', NOW)).toEqual({ ok: false, message: 'Choose a day after today.' });
    expect(untilOfDay('2026-12-01', NOW)).toEqual({ ok: false, message: 'Choose a day after today.' });
    expect(untilOfDay('', NOW).ok).toBe(false);
    expect(untilOfDay('2026-02-30', NOW).ok).toBe(false);
  });

  it("offers the batch all open items, and each architect's where more than one has some; never one ruled or on ice", () => {
    const ruled = item('main-2', 'Done?', { currentRuling: 'ship' });
    expect(iceManyChoices([SHIP, iced(item('main-3', 'Later?')), ruled])).toEqual([{ key: 'all', label: 'All open items (1)', ids: ['main-1'] }]);
    expect(iceManyChoices([SHIP, PORT, item('web-5', 'Which host?')])).toEqual([
      { key: 'all', label: 'All open items (3)', ids: ['main-1', 'web-4', 'web-5'] },
      { key: 'architect:main', label: "main's open items (1)", ids: ['main-1'] },
      { key: 'architect:web', label: "web's open items (2)", ids: ['web-4', 'web-5'] },
    ]);
    expect(iceManyChoices([iced(SHIP)])).toEqual([]);
    const choices = iceManyChoices([SHIP, PORT]);
    expect(iceManyRequest(choices, { ...ICE_MANY_START, choice: 'architect:web' }, NOW)).toEqual({ ok: true, ids: ['web-4'] });
    expect(iceManyRequest(choices, { choice: 'all', dated: true, day: '2026-12-22' }, NOW)).toEqual({ ok: true, ids: ['main-1', 'web-4'], until: DAY_22 });
    expect(iceManyRequest(choices, { choice: 'all', dated: true, day: '2026-12-20' }, NOW).ok).toBe(false);
  });

  it('offers ice only from a Tower whose items carry onIce', () => {
    expect(offersIce([SHIP])).toBe(true);
    const { onIce: _gone, ...rest } = SHIP;
    const older: Pick<DecisionItem, 'onIce'> = rest as Pick<DecisionItem, 'onIce'>;
    expect(offersIce([older])).toBe(false);
  });
});

describe('the card', () => {
  it('shows Put on ice and until… on an open item, after the card\'s own actions', () => {
    show([SHIP]);
    const ship = card('Ship it?');
    expect(within(ship).getByRole('button', { name: 'Put on ice' })).toBeInTheDocument();
    expect(within(ship).getByRole('button', { name: 'until…' })).toBeInTheDocument();
  });

  it('shows none without the host members, and none from a Tower that sends no onIce', () => {
    show([SHIP], fakeDecisionsHost());
    expect(screen.queryByRole('button', { name: 'Put on ice' })).toBeNull();
    cleanup();
    const { onIce: _gone, ...older } = SHIP;
    show([older]);
    expect(screen.queryByRole('button', { name: 'Put on ice' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Put on ice…' })).toBeNull();
  });

  it('offers no Put on ice on an item already ruled', () => {
    show([item('main-2', 'Done?', { currentRuling: 'ship', writable: false })]);
    expect(screen.queryByRole('button', { name: 'Put on ice' })).toBeNull();
  });

  it('puts it on ice at one press, until the owner says: the card waits while it is out, then moves to On ice and the count drops', async () => {
    const reply = deferred<DecisionRulingResult>();
    host.iceItems.mockReturnValue(reply.promise);
    show([SHIP, PORT]);
    expect(count()).toBe('2 waiting');
    await press(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' }));
    expect(host.iceItems).toHaveBeenCalledWith({ ids: ['main-1'] });
    const ship = card('Ship it?');
    expect(within(ship).getByRole('button', { name: 'Putting on ice…' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(ship).getByRole('button', { name: /^Send|Choose/ })).toHaveAttribute('aria-disabled', 'true');
    expect(within(ship).getByRole('textbox')).toHaveAttribute('readonly');

    await act(async () => reply.resolve(answered([iced(SHIP), PORT])));
    expect(count()).toBe('1 waiting');
    const group = onIceGroup()!;
    expect(group).not.toHaveAttribute('open');
    expect(group.querySelector('summary')).toHaveTextContent('On ice 1');
    expect(within(group).getByText('on ice since Dec 20, 2026 · until you say')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Decisions' })?.textContent ?? '').not.toContain('Ship it?');
  });

  it('shows a refusal on the card and leaves the item where it was', async () => {
    host.iceItems.mockResolvedValue({ kind: 'refused', code: 'item-unsettled', message: 'Item main-1 was written moments ago, so nothing was put on ice; press again in a moment.' });
    show([SHIP]);
    await press(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' }));
    expect(within(card('Ship it?')).getByRole('alert')).toHaveTextContent('written moments ago');
    expect(onIceGroup()).toBeNull();
    expect(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' })).not.toHaveAttribute('aria-disabled');
  });

  it('drops a card\'s refusal once the item has moved: put on ice another way, then brought back, it shows none', async () => {
    host.iceItems.mockResolvedValue({ kind: 'refused', code: 'item-unsettled', message: 'Item main-1 was written moments ago, so nothing was put on ice; press again in a moment.' });
    show([SHIP]);
    await press(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' }));
    expect(within(card('Ship it?')).getByRole('alert')).toHaveTextContent('written moments ago');
    push([iced(SHIP)]);
    push([SHIP]);
    expect(within(card('Ship it?')).queryByRole('alert')).toBeNull();
  });

  it('keeps a card\'s refusal while the item stays as it was', async () => {
    host.iceItems.mockResolvedValue({ kind: 'refused', code: 'item-unsettled', message: 'Item main-1 was written moments ago, so nothing was put on ice; press again in a moment.' });
    show([SHIP]);
    await press(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' }));
    push([SHIP, PORT]);
    expect(within(card('Ship it?')).getByRole('alert')).toHaveTextContent('written moments ago');
  });

  it('until… opens a day field in place; today is refused there before any request, a later day goes as its 00:00', async () => {
    host.iceItems.mockResolvedValue(answered([iced(SHIP, DAY_22)]));
    show([SHIP]);
    await press(within(card('Ship it?')).getByRole('button', { name: 'until…' }));
    const field = within(card('Ship it?')).getByLabelText<HTMLInputElement>('Back on');
    expect(field.min).toBe('2026-12-21');
    const put = within(card('Ship it?')).getByRole('button', { name: 'Put on ice' });
    expect(put).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(field, { target: { value: '2026-12-20' } });
    expect(within(card('Ship it?')).getByRole('alert')).toHaveTextContent('Choose a day after today.');
    await press(put);
    expect(host.iceItems).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '2026-12-22' } });
    await press(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' }));
    expect(host.iceItems).toHaveBeenCalledWith({ ids: ['main-1'], until: DAY_22 });
    expect(within(onIceGroup()!).getByText('on ice since Dec 20, 2026 · until Dec 22, 2026')).toBeInTheDocument();
  });

  it('until…, then Cancel, puts nothing on ice', async () => {
    show([SHIP]);
    await press(within(card('Ship it?')).getByRole('button', { name: 'until…' }));
    await press(within(card('Ship it?')).getByRole('button', { name: 'Cancel' }));
    expect(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' })).toBeInTheDocument();
    expect(host.iceItems).not.toHaveBeenCalled();
  });
});

describe('the On ice group', () => {
  it('is absent with nothing on ice', () => {
    show([SHIP]);
    expect(onIceGroup()).toBeNull();
  });

  it('says nothing needs attention above it when only items on ice are left', () => {
    show([iced(SHIP)]);
    expect(screen.getByText('Nothing needs your attention.')).toBeInTheDocument();
    expect(onIceGroup()).not.toBeNull();
    expect(count()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Put on ice…' })).toBeNull();
  });

  it('stands directly above Tracking, under every item group', () => {
    initialState = { status: 'ready', document: { ...documentOf([iced(SHIP), PORT]), requests: { to: 'main', workspaceName: 'codev', open: [], tracked: [{ id: 'request.0a1b2c3d', qa: [], waitingOn: 'architect' }] } } };
    render(<DecisionsView host={host} isActive />);
    const summaries = [...document.querySelectorAll('summary')].map(summary => summary.textContent);
    expect(summaries.slice(0, 2)).toEqual(['On ice 1', 'Tracking 1']);
  });

  it('opens a row to the item\'s card, which shows Bring back in place of Put on ice; Bring back returns it to the count', async () => {
    host.uniceItems.mockResolvedValue(answered([SHIP]));
    show([iced(SHIP)]);
    const group = onIceGroup()!;
    await press(within(group).getByRole('button', { name: 'Ship it?' }));
    const shown = card('Ship it?');
    expect(within(shown).queryByRole('button', { name: 'Put on ice' })).toBeNull();
    expect(within(shown).getByText('on ice since Dec 20, 2026, until you say')).toBeInTheDocument();
    // The row's own Bring back, then the card's.
    expect(within(group).getAllByRole('button', { name: 'Bring back' })).toHaveLength(2);
    await press(within(group).getAllByRole('button', { name: 'Bring back' })[0]);
    expect(host.uniceItems).toHaveBeenCalledWith({ ids: ['main-1'] });
    expect(onIceGroup()).toBeNull();
    expect(count()).toBe('1 waiting');
  });

  it('answers from the On ice list as from the open list', async () => {
    host.rule.mockResolvedValue(answered([{ ...SHIP, currentRuling: 'ship', writable: false }]));
    show([iced(SHIP)]);
    await press(within(onIceGroup()!).getByRole('button', { name: 'Ship it?' }));
    await press(within(card('Ship it?')).getByRole('button', { name: /^ship/ }));
    await press(within(card('Ship it?')).getByRole('button', { name: 'Send “ship”' }));
    expect(host.rule).toHaveBeenCalledWith(expect.objectContaining({ id: 'main-1', word: 'ship' }));
    expect(onIceGroup()).toBeNull();
  });

  it('keeps an unsent draft with the item into and out of On ice', async () => {
    host.iceItems.mockResolvedValue(answered([iced(SHIP)]));
    host.uniceItems.mockResolvedValue(answered([SHIP]));
    show([SHIP]);
    fireEvent.change(within(card('Ship it?')).getByRole('textbox'), { target: { value: 'Not before Friday' } });
    await press(within(card('Ship it?')).getByRole('button', { name: 'Put on ice' }));
    await press(within(onIceGroup()!).getByRole('button', { name: 'Ship it?' }));
    expect(within(card('Ship it?')).getByRole('textbox')).toHaveValue('Not before Friday');
    await press(within(card('Ship it?')).getByRole('button', { name: 'Bring back' }));
    expect(onIceGroup()).toBeNull();
    expect(within(card('Ship it?')).getByRole('textbox')).toHaveValue('Not before Friday');
  });

  it('keeps an unsent question with an item that takes no word into and out of On ice', async () => {
    const unknown = item('main-7', 'Odd kind?', { kind: 'unknown', kindWritten: 'other', writable: false, options: [] });
    host.iceItems.mockResolvedValue(answered([iced(unknown)]));
    host.uniceItems.mockResolvedValue(answered([unknown]));
    show([unknown]);
    fireEvent.change(within(card('Odd kind?')).getByRole('textbox'), { target: { value: 'What kind is it?' } });
    await press(within(card('Odd kind?')).getByRole('button', { name: 'Put on ice' }));
    await press(within(onIceGroup()!).getByRole('button', { name: 'Odd kind?' }));
    expect(within(card('Odd kind?')).getByRole('textbox')).toHaveValue('What kind is it?');
    await press(within(card('Odd kind?')).getByRole('button', { name: 'Bring back' }));
    expect(within(card('Odd kind?')).getByRole('textbox')).toHaveValue('What kind is it?');
  });
});

describe('Put on ice… for several at once', () => {
  it("opens its choices in place, and puts one architect's open items on ice in one request", async () => {
    host.iceItems.mockResolvedValue(answered([SHIP, iced(PORT)]));
    show([SHIP, PORT]);
    await press(screen.getByRole('button', { name: 'Put on ice…' }));
    const form = screen.getByRole('group', { name: 'Put on ice' });
    expect(within(form).getByRole('radio', { name: 'All open items (2)' })).toBeChecked();
    expect(within(form).getByRole('radio', { name: 'until I say' })).toBeChecked();
    fireEvent.click(within(form).getByRole('radio', { name: "web's open items (1)" }));
    await press(within(form).getByRole('button', { name: 'Put on ice' }));
    expect(host.iceItems).toHaveBeenCalledWith({ ids: ['web-4'] });
    expect(screen.queryByRole('group', { name: 'Put on ice' })).toBeNull();
    expect(count()).toBe('1 waiting');
  });

  it('takes a date, and refuses one not after today before any request', async () => {
    host.iceItems.mockResolvedValue(answered([iced(SHIP, DAY_22)]));
    show([SHIP]);
    await press(screen.getByRole('button', { name: 'Put on ice…' }));
    const form = screen.getByRole('group', { name: 'Put on ice' });
    fireEvent.click(within(form).getByRole('radio', { name: 'until a date' }));
    fireEvent.change(within(form).getByLabelText('Back on'), { target: { value: '2026-12-20' } });
    expect(within(form).getByRole('button', { name: 'Put on ice' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(within(form).getByLabelText('Back on'), { target: { value: '2026-12-22' } });
    await press(within(form).getByRole('button', { name: 'Put on ice' }));
    expect(host.iceItems).toHaveBeenCalledWith({ ids: ['main-1'], until: DAY_22 });
  });

  it('keeps a refusal in the form, naming the item, and reads the page again', async () => {
    host.iceItems.mockResolvedValue({ kind: 'refused', code: 'already-ruled', message: 'Item web-4 already has your word under it, so nothing was put on ice.' });
    host.read.mockResolvedValue({ kind: 'document', document: documentOf([SHIP, { ...PORT, currentRuling: 'ship', writable: false }]) });
    show([SHIP, PORT]);
    await press(screen.getByRole('button', { name: 'Put on ice…' }));
    const form = screen.getByRole('group', { name: 'Put on ice' });
    await press(within(form).getByRole('button', { name: 'Put on ice' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Item web-4 already has your word');
    expect(host.read).toHaveBeenCalled();
    expect(count()).toBe('1 waiting');
    await press(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Put on ice' })).toBeNull();
  });

  it('stays open with its refusal when the re-read leaves no open item, and does not reopen by itself', async () => {
    host.iceItems.mockResolvedValue({ kind: 'refused', code: 'heading-missing', message: 'Item main-1 is not under ## Open, so nothing was put on ice.' });
    host.read.mockResolvedValue({ kind: 'document', document: documentOf([]) });
    show([SHIP]);
    await press(screen.getByRole('button', { name: 'Put on ice…' }));
    const form = screen.getByRole('group', { name: 'Put on ice' });
    await press(within(form).getByRole('button', { name: 'Put on ice' }));
    expect(host.read).toHaveBeenCalled();
    expect(within(screen.getByRole('group', { name: 'Put on ice' })).getByRole('alert')).toHaveTextContent('not under ## Open');
    expect(screen.getByText('No open item is left to put on ice.')).toBeInTheDocument();
    await press(within(screen.getByRole('group', { name: 'Put on ice' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Put on ice' })).toBeNull();
    push([PORT]);
    expect(screen.queryByRole('group', { name: 'Put on ice' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Put on ice…' })).toBeInTheDocument();
  });

  it('is not offered with no open item', () => {
    show([item('main-2', 'Done?', { currentRuling: 'ship', writable: false })]);
    expect(screen.queryByRole('button', { name: 'Put on ice…' })).toBeNull();
  });

  it('follows the document: a poll that brings an item back shows it in the open list', () => {
    show([iced(SHIP)]);
    push([SHIP]);
    expect(onIceGroup()).toBeNull();
    expect(count()).toBe('1 waiting');
  });
});

describe('the host', () => {
  it('compiles without the new members', () => {
    const older: DecisionsViewHost = fakeDecisionsHost();
    expect(older.iceItems).toBeUndefined();
  });
});
