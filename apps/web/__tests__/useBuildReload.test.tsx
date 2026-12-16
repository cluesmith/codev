/**
 * Issue #2375: the dashboard's wiring, end to end in the page. A frame on the event stream reaches the
 * page's watch (`useBuildReload` → `currentBuildWatch()`, made as `main.tsx` makes it), which waits for
 * quiet, asks Tower for the page's own address, and reloads through `reloadOnTab`, back on the tab shown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({ listener: null as null | ((payload?: unknown) => void) }));

vi.mock('../src/hooks/useSSE.js', () => ({
  useSSE: (listener: (payload?: unknown) => void) => {
    hoisted.listener = listener;
  },
}));

const { useBuildReload, reloadOnTab } = await import('../src/hooks/useBuildReload.js');
const { IDLE_MS, RELOADED_FOR_KEY, RETRY_MS, pageBuildWatch } = await import('../src/lib/buildReload.js');

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe("the dashboard's reload for a new build (Issue #2375)", () => {
  it('reloads on the tab shown once the page is quiet and Tower answers for its address', async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/workspace/ws/');
    window.__CODEV_BUILD__ = 'a1';
    const fetch = vi.fn(async () => new Response('<!doctype html>'));
    fetch.mockRejectedValueOnce(new TypeError('Tower is restarting'));
    vi.stubGlobal('fetch', fetch);
    const reload = vi.fn();
    pageBuildWatch(() => reloadOnTab(reload));
    renderHook(() => useBuildReload('B1'));
    const address = window.location.href;

    act(() => hoisted.listener?.({ type: 'connected', id: 'c1', build: 'b2' }));
    await vi.advanceTimersByTimeAsync(IDLE_MS - RETRY_MS);
    expect(fetch).not.toHaveBeenCalled();

    // Quiet: Tower is asked, and does not answer.
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(fetch).toHaveBeenCalledWith(address, expect.objectContaining({ cache: 'no-store' }));
    expect(reload).not.toHaveBeenCalled();

    // It answers next time.
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?tab=B1');
    expect(window.sessionStorage.getItem(RELOADED_FOR_KEY)).toBe('b2');
  });
});
