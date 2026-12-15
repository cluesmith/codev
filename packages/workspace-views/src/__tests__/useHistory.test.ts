/**
 * Spec 2338: when the History group reads. Opening reads at once; a change of the box waits a quarter
 * second after the last keystroke; a change of the page's document reads again while the group is
 * open, never while it is closed or a chosen topic is shown; only the answer to the latest read, for
 * what the box holds now, is applied. A row's card is read on opening, dropped on closing.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DecisionHistoryTopic } from '@cluesmith/codev-types';
import type { DecisionHistoryResult, DecisionHistoryTopicResult } from '../host.js';
import { boxText, HISTORY_PAUSE_MS, offersHistory, useHistory } from '../hooks/useHistory.js';
import { fakeDecisionsHost, fakeHistoryHost } from './fakeHost.js';

function topic(n: number, overrides: Partial<DecisionHistoryTopic> = {}): DecisionHistoryTopic {
  return { key: `item:${n}`, type: 'item', id: `main-${n}`, title: `Topic ${n}`, outcome: 'ruled', word: 'approve', at: '2026-12-14T22:32:00.000Z', line: null, ...overrides };
}

/** A read the test answers when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

const answer = (...topics: DecisionHistoryTopic[]): DecisionHistoryResult => ({ kind: 'topics', topics, more: false });

let host = fakeHistoryHost();

beforeEach(() => {
  vi.useFakeTimers();
  host = fakeHistoryHost();
  host.history.mockImplementation(async () => answer(topic(1)));
});

afterEach(() => {
  vi.useRealTimers();
});

function mount(version = 'v1') {
  return renderHook(({ v }) => useHistory(host, v), { initialProps: { v: version } });
}

/** Lets answered reads land. */
async function settle() {
  await act(async () => {});
}

async function wait(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe('which hosts offer History', () => {
  it('is a host with both members, and no other', () => {
    expect(offersHistory(fakeHistoryHost())).toBe(true);
    expect(offersHistory(fakeDecisionsHost())).toBe(false);
    const { historyTopic: _, ...onlyHistory } = fakeHistoryHost();
    expect(offersHistory(onlyHistory)).toBe(false);
    const { history: __, ...onlyTopic } = fakeHistoryHost();
    expect(offersHistory(onlyTopic)).toBe(false);
  });
});

describe('useHistory reads', () => {
  it('nothing while closed, whatever the document does', async () => {
    const { rerender, result } = mount();
    rerender({ v: 'v2' });
    await wait(1000);
    expect(host.history).not.toHaveBeenCalled();
    expect(result.current.open).toBe(false);
    expect(result.current.list).toBeNull();
  });

  it('at once on opening, the latest with the box empty', async () => {
    const { result } = mount();
    act(() => result.current.setOpen(true));
    expect(host.history).toHaveBeenCalledExactlyOnceWith('');
    await settle();
    expect(result.current.list).toEqual({ query: '', topics: [topic(1)], more: false });
  });

  it('a quarter second after the last change of the box, with its text trimmed', async () => {
    const { result } = mount();
    act(() => result.current.setOpen(true));
    await settle();
    host.history.mockClear();
    act(() => result.current.edit('b'));
    await wait(HISTORY_PAUSE_MS - 1);
    act(() => result.current.edit('ba'));
    await wait(HISTORY_PAUSE_MS - 1);
    act(() => result.current.edit('back '));
    await wait(HISTORY_PAUSE_MS - 1);
    expect(host.history).not.toHaveBeenCalled();
    await wait(1);
    expect(host.history).toHaveBeenCalledExactlyOnceWith('back');
    // A space added reads nothing new: the words are the same.
    act(() => result.current.edit('back  '));
    await wait(HISTORY_PAUSE_MS);
    expect(host.history).toHaveBeenCalledTimes(1);
  });

  it('applies only the answer to the latest read', async () => {
    const first = deferred<DecisionHistoryResult>();
    const second = deferred<DecisionHistoryResult>();
    host.history.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = mount();
    act(() => result.current.setOpen(true));
    rerender({ v: 'v2' });
    expect(host.history).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve(answer(topic(2))));
    await act(async () => first.resolve(answer(topic(1))));
    expect(result.current.list?.topics).toEqual([topic(2)]);
  });

  it('drops an answer to text the box no longer holds', async () => {
    const late = deferred<DecisionHistoryResult>();
    const { result } = mount();
    act(() => result.current.setOpen(true));
    await settle();
    host.history.mockReturnValueOnce(late.promise);
    act(() => result.current.edit('back'));
    await wait(HISTORY_PAUSE_MS);
    act(() => result.current.edit('backup'));
    await act(async () => late.resolve(answer(topic(7))));
    expect(result.current.list).toEqual({ query: '', topics: [topic(1)], more: false });
  });

  it('again when the document changes while open, at once, and not when it changes while closed', async () => {
    const { result, rerender } = mount();
    act(() => result.current.setOpen(true));
    await settle();
    rerender({ v: 'v2' });
    expect(host.history).toHaveBeenCalledTimes(2);
    rerender({ v: 'v2' });
    expect(host.history).toHaveBeenCalledTimes(2);
    act(() => result.current.setOpen(false));
    rerender({ v: 'v3' });
    await wait(1000);
    expect(host.history).toHaveBeenCalledTimes(2);
    // Opened again: read again, at once, with what the box holds.
    act(() => result.current.setOpen(true));
    expect(host.history).toHaveBeenCalledTimes(3);
  });

  it('nothing while a chosen topic is shown, and again once the owner types', async () => {
    const { result, rerender } = mount();
    act(() => result.current.setOpen(true));
    await settle();
    act(() => result.current.choose(topic(4, { type: 'line', key: 'line:4', title: 'A line' })));
    host.history.mockClear();
    rerender({ v: 'v2' });
    act(() => result.current.setOpen(false));
    act(() => result.current.setOpen(true));
    await wait(1000);
    expect(host.history).not.toHaveBeenCalled();
    expect(result.current.chosen?.key).toBe('line:4');
    expect(result.current.text).toBe('A line');
    act(() => result.current.edit('A lin'));
    expect(result.current.chosen).toBeNull();
    await wait(HISTORY_PAUSE_MS);
    expect(host.history).toHaveBeenCalledExactlyOnceWith('A lin');
  });

  it('keeps the list last shown under a refusal, and clears the message with the next answer', async () => {
    const { result, rerender } = mount();
    act(() => result.current.setOpen(true));
    await settle();
    host.history.mockResolvedValueOnce({ kind: 'refused', code: 'workspace-stopped', message: 'This workspace is not running.' });
    rerender({ v: 'v2' });
    await settle();
    expect(result.current.error).toBe('This workspace is not running.');
    expect(result.current.list?.topics).toEqual([topic(1)]);
    rerender({ v: 'v3' });
    await settle();
    expect(result.current.error).toBeNull();
  });
});

describe("useHistory's cards", () => {
  const card = (key: string): DecisionHistoryTopicResult => ({
    kind: 'topic',
    topic: { type: 'request', key, request: { id: 'request.0a1b2c3d', qa: [], waitingOn: 'owner' }, doneAt: '2026-12-14T10:00:00.000Z' },
  });

  it('reads one on opening its row, drops it on closing, and reads it again on opening again', async () => {
    host.historyTopic.mockImplementation(async key => card(key));
    const { result } = mount();
    act(() => result.current.toggleRow('request:request.0a1b2c3d'));
    expect(result.current.cards.get('request:request.0a1b2c3d')).toEqual({ status: 'loading' });
    await settle();
    expect(result.current.cards.get('request:request.0a1b2c3d')).toMatchObject({ status: 'card' });
    act(() => result.current.toggleRow('request:request.0a1b2c3d'));
    expect(result.current.openRows.size).toBe(0);
    expect(result.current.cards.size).toBe(0);
    act(() => result.current.toggleRow('request:request.0a1b2c3d'));
    expect(host.historyTopic).toHaveBeenCalledTimes(2);
  });

  it('drops a card that lands after its row was closed', async () => {
    const late = deferred<DecisionHistoryTopicResult>();
    host.historyTopic.mockReturnValueOnce(late.promise);
    const { result } = mount();
    act(() => result.current.toggleRow('item:3'));
    act(() => result.current.toggleRow('item:3'));
    await act(async () => late.resolve(card('item:3')));
    expect(result.current.cards.size).toBe(0);
  });

  it('keeps a refusal as the card', async () => {
    host.historyTopic.mockResolvedValueOnce({ kind: 'refused', code: 'not-found', message: "This topic is not in this workspace's history." });
    const { result } = mount();
    act(() => result.current.toggleRow('item:9'));
    await settle();
    expect(result.current.cards.get('item:9')).toEqual({ status: 'failed', message: "This topic is not in this workspace's history." });
  });

  it('opens a chosen kept topic, once, and not a chosen line', async () => {
    host.historyTopic.mockImplementation(async key => card(key));
    const { result } = mount();
    act(() => result.current.choose(topic(2)));
    expect(result.current.openRows).toEqual(new Set(['item:2']));
    act(() => result.current.choose(topic(2)));
    expect(host.historyTopic).toHaveBeenCalledTimes(1);
    act(() => result.current.choose(topic(5, { type: 'line', key: 'line:5' })));
    expect(host.historyTopic).toHaveBeenCalledTimes(1);
  });
});

describe('boxText', () => {
  it('is the title, cut to 200, never through a surrogate pair', () => {
    expect(boxText('Short')).toBe('Short');
    expect(boxText('x'.repeat(250))).toBe('x'.repeat(200));
    expect(boxText(`${'x'.repeat(199)}😀tail`)).toBe('x'.repeat(199));
  });
});
