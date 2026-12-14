/**
 * Spec 1819 Phase 4: useDecisions — visibility-aware, non-overlapping,
 * generation-guarded polling of the decisions document, through the host's `read`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import type { DecisionItem, DecisionRequests, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionsFetchResult } from '../host.js';
import { useDecisions, DECISIONS_POLL_MS } from '../hooks/useDecisions.js';

/** The host's `read`, as a fake: each test says what it answers. */
const mockRead = vi.fn<(tick?: number) => Promise<DecisionsFetchResult>>();
const read = () => mockRead();

function makeDocument(version: string): DecisionsDocument {
  return { path: 'codev/state/pending-decisions.md', version, items: [], ruledMarkdown: '', problems: [] };
}

function documentResult(version: string): DecisionsFetchResult {
  return { kind: 'document', document: makeDocument(version) };
}

/** A fetch whose answer the test releases by hand. */
function deferred() {
  let resolve!: (result: DecisionsFetchResult) => void;
  const promise = new Promise<DecisionsFetchResult>(r => { resolve = r; });
  return { promise, resolve };
}

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Let resolved fetches settle and React apply their state. */
async function flush() {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  mockRead.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useDecisions — fetching and polling', () => {
  it('fetches on activation and shows the document', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    expect(result.current.state.status).toBe('loading');
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v1') });
  });

  it('does not fetch while the tab is inactive, and fetches at once when it becomes active', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    const { result, rerender } = renderHook(({ active }) => useDecisions(read, active), { initialProps: { active: false } });
    await advance(DECISIONS_POLL_MS * 3);
    expect(mockRead).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe('loading');

    rerender({ active: true });
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe('ready');
  });

  it('polls every DECISIONS_POLL_MS while active and visible', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    renderHook(() => useDecisions(read, true));
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(1);
    await advance(DECISIONS_POLL_MS);
    expect(mockRead).toHaveBeenCalledTimes(2);
    await advance(DECISIONS_POLL_MS);
    expect(mockRead).toHaveBeenCalledTimes(3);
  });

  it('stops polling when the tab becomes inactive', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    const { rerender } = renderHook(({ active }) => useDecisions(read, active), { initialProps: { active: true } });
    await flush();
    rerender({ active: false });
    await advance(DECISIONS_POLL_MS * 5);
    expect(mockRead).toHaveBeenCalledTimes(1);
  });

  it('pauses while the page is hidden and fetches at once when it is visible again', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    renderHook(() => useDecisions(read, true));
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(1);

    act(() => setVisibility('hidden'));
    await advance(DECISIONS_POLL_MS * 5);
    expect(mockRead).toHaveBeenCalledTimes(1);

    act(() => setVisibility('visible'));
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(2);
    await advance(DECISIONS_POLL_MS);
    expect(mockRead).toHaveBeenCalledTimes(3);
  });

  it('does not start polling when mounted on a hidden page', async () => {
    visibility = 'hidden';
    mockRead.mockResolvedValue(documentResult('v1'));
    renderHook(() => useDecisions(read, true));
    await advance(DECISIONS_POLL_MS * 3);
    expect(mockRead).not.toHaveBeenCalled();
  });
});

describe('useDecisions — the host\'s read', () => {
  it('neither reads nor restarts polling when re-rendered with a new read function', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    // A new arrow on every render, as a view passing `() => host.read()` gives it.
    const { rerender } = renderHook(({ tick }) => useDecisions(() => mockRead(tick), true), { initialProps: { tick: 0 } });
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(1);

    // Re-render (as each keystroke in a comment box does) partway through a poll interval.
    await advance(DECISIONS_POLL_MS / 2);
    for (let tick = 1; tick <= 5; tick++) rerender({ tick });
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(1);

    // The interval kept its schedule, and the next poll calls the latest function.
    await advance(DECISIONS_POLL_MS / 2);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(mockRead).toHaveBeenLastCalledWith(5);
  });
});

describe('useDecisions — race safety', () => {
  it('skips ticks while a fetch is in flight, so fetches never overlap', async () => {
    const slow = deferred();
    mockRead.mockReturnValueOnce(slow.promise).mockResolvedValue(documentResult('v2'));
    const { result } = renderHook(() => useDecisions(read, true));
    await advance(DECISIONS_POLL_MS * 4);
    expect(mockRead).toHaveBeenCalledTimes(1);

    slow.resolve(documentResult('v1'));
    await flush();
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v1') });

    await advance(DECISIONS_POLL_MS);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v2') });
  });

  it('discards a poll that started before applyDocument and lands after it', async () => {
    mockRead.mockResolvedValueOnce(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();

    const stale = deferred();
    mockRead.mockReturnValueOnce(stale.promise);
    await advance(DECISIONS_POLL_MS);
    expect(mockRead).toHaveBeenCalledTimes(2);

    // A successful write answers with the newer document while that poll is in flight.
    act(() => result.current.applyDocument(makeDocument('v3-written')));
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v3-written') });

    // The poll read the file before the write and now answers with the older version.
    stale.resolve(documentResult('v2-before-write'));
    await flush();
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v3-written') });

    // The next poll, started after the write, is applied as usual.
    mockRead.mockResolvedValueOnce(documentResult('v4'));
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v4') });
  });

  it('keeps the same state object when the version is unchanged', async () => {
    // A fresh document object each time, with the same version.
    mockRead.mockImplementation(async () => documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    const first = result.current.state;

    await advance(DECISIONS_POLL_MS * 3);
    expect(mockRead).toHaveBeenCalledTimes(4);
    expect(result.current.state).toBe(first);
  });

  it('shows a new answer on an item whose file has not changed (Spec 2209)', async () => {
    const item = (qa: DecisionItem['qa']): DecisionItem => ({
      id: 'main-1', stamp: null, question: 'Q?', bodyMarkdown: '', options: [], currentRuling: '', qa, fingerprint: 'the same', problems: [], writable: true,
    });
    const asked = { kind: 'asked' as const, number: 1, time: 't', markdown: 'Why?', answered: true };
    mockRead.mockResolvedValueOnce({ kind: 'document', document: { ...makeDocument('v1'), items: [item([])] } });
    mockRead.mockResolvedValue({ kind: 'document', document: { ...makeDocument('v2'), items: [item([asked, { kind: 'answer', number: 1, name: 'main', time: 't', markdown: 'Because.' }])] } });
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toMatchObject({ status: 'ready', document: { items: [{ qa: [{ markdown: 'Why?' }, { markdown: 'Because.' }] }] } });
  });

  it('replaces the document when the version changes', async () => {
    mockRead.mockResolvedValueOnce(documentResult('v1')).mockResolvedValue(documentResult('v2'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    const first = result.current.state;
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).not.toBe(first);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v2') });
  });
});

describe('useDecisions — not-found and error states', () => {
  it('shows not-found when the server says the file is gone, and recovers when it returns', async () => {
    mockRead
      .mockResolvedValueOnce(documentResult('v1'))
      .mockResolvedValueOnce({ kind: 'not-found', message: 'There is no decisions file at codev/state/pending-decisions.md.' })
      .mockResolvedValue(documentResult('v2'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toEqual({
      status: 'not-found',
      message: 'There is no decisions file at codev/state/pending-decisions.md.',
    });
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v2') });
  });

  it('keeps the last document under an error, and clears the error on the next good read', async () => {
    mockRead
      .mockResolvedValueOnce(documentResult('v1'))
      .mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower: Failed to fetch' })
      .mockResolvedValue(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toEqual({
      status: 'error',
      message: 'Could not reach Tower: Failed to fetch',
      lastDocument: makeDocument('v1'),
    });
    // Same version as before the error: still a transition back to ready.
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v1') });
  });

  it('has no last document for an error before any successful read', async () => {
    mockRead.mockResolvedValue({ kind: 'error', message: 'The codev config could not be loaded: bad JSON' });
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    expect(result.current.state).toEqual({
      status: 'error',
      message: 'The codev config could not be loaded: bad JSON',
      lastDocument: null,
    });
  });
});

describe('useDecisions — applyRequests (Spec 2269)', () => {
  const REQUESTS: DecisionRequests = { to: 'main', workspaceName: 'codev', open: [{ id: 'request.0a1b2c3d', qa: [], waitingOn: 'architect' }] };

  it('lays the requests an action returned over the document, keeping its version', async () => {
    mockRead.mockResolvedValue(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    act(() => result.current.applyRequests(REQUESTS));
    expect(result.current.state).toEqual({ status: 'ready', document: { ...makeDocument('v1'), requests: REQUESTS } });
  });

  it('is replaced by the next poll, which carries the requests under a new version', async () => {
    mockRead.mockResolvedValueOnce(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    act(() => result.current.applyRequests(REQUESTS));
    mockRead.mockResolvedValueOnce(documentResult('v2'));
    await advance(DECISIONS_POLL_MS);
    expect(result.current.state).toEqual({ status: 'ready', document: makeDocument('v2') });
  });

  it('discards a poll that started before it and lands after it', async () => {
    mockRead.mockResolvedValueOnce(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    const slow = deferred();
    mockRead.mockReturnValueOnce(slow.promise);
    await advance(DECISIONS_POLL_MS);
    act(() => result.current.applyRequests(REQUESTS));
    slow.resolve(documentResult('v0-stale'));
    await flush();
    expect(result.current.state).toEqual({ status: 'ready', document: { ...makeDocument('v1'), requests: REQUESTS } });
  });

  it('patches the last document kept under an error, and nothing while there is none', async () => {
    mockRead.mockResolvedValueOnce(documentResult('v1'));
    const { result } = renderHook(() => useDecisions(read, true));
    await flush();
    mockRead.mockResolvedValueOnce({ kind: 'error', message: 'Could not reach Tower' });
    await advance(DECISIONS_POLL_MS);
    act(() => result.current.applyRequests(REQUESTS));
    expect(result.current.state).toEqual({ status: 'error', message: 'Could not reach Tower', lastDocument: { ...makeDocument('v1'), requests: REQUESTS } });

    mockRead.mockResolvedValueOnce({ kind: 'not-found', message: 'No file.' });
    await advance(DECISIONS_POLL_MS);
    const before = result.current.state;
    act(() => result.current.applyRequests(REQUESTS));
    expect(result.current.state).toBe(before);
  });
});
