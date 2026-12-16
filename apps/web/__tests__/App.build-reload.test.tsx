/**
 * Issue #2375: the dashboard, reloaded for a new build, lands where it was: the tab it showed and the
 * same address. The tab goes in the address as a `?tab=` link for the reload, and the reloaded page
 * opens it and takes it out again. A fullscreen page's address names its tab already, and is left as
 * it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const hoisted = vi.hoisted(() => {
  let value: unknown = null;
  const listeners = new Set<() => void>();
  return {
    state: {
      get: () => value,
      set(next: unknown) {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    mobile: false,
  };
});

const STATE = {
  architects: [{ name: 'main', port: 0, pid: 1, terminalId: 'arch-1' }],
  builders: [{ id: 'B1', name: 'B1', port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-B1' }],
  utils: [],
  annotations: [],
};

vi.mock('../src/hooks/useBuilderStatus.js', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useBuilderStatus: () => ({ state: useSyncExternalStore(hoisted.state.subscribe, hoisted.state.get), refresh: () => {} }),
  };
});
vi.mock('../src/conversation/useConversationSetting.js', () => {
  const setting = { value: 'off', status: 'ready', writing: false, error: null, set: async () => true, retry: () => {} };
  return { useConversationSetting: () => setting };
});
vi.mock('../src/components/Terminal.js', () => ({
  Terminal: ({ wsPath }: { wsPath: string }) => <div data-testid={`terminal-${wsPath}`} />,
}));
vi.mock('../src/hooks/useMediaQuery.js', () => ({ useMediaQuery: () => hoisted.mobile }));
vi.mock('../src/components/WorkView.js', () => ({ WorkView: () => <div data-testid="work-view">Work</div> }));

const { App } = await import('../src/components/App.js');
const { reloadOnTab } = await import('../src/hooks/useBuildReload.js');

function open(search: string): void {
  window.history.replaceState({}, '', `/workspace/ws/${search}`);
  render(<App />);
  act(() => hoisted.state.set(STATE));
}

/** The page reloaded for a new build: its address as the reload left it, opened again. */
async function reloadForNewBuild(): Promise<void> {
  const reload = vi.fn();
  reloadOnTab(reload);
  expect(reload).toHaveBeenCalledTimes(1);
  const left = window.location.search;
  cleanup();
  hoisted.state.set(null);
  open(left);
}

const selected = () => screen.getAllByRole('tab').filter(tab => tab.getAttribute('aria-selected') === 'true').map(tab => tab.textContent);

beforeEach(() => {
  hoisted.mobile = false;
});

afterEach(() => {
  cleanup();
  hoisted.state.set(null);
  window.history.replaceState({}, '', '/');
});

describe('a reload for a new build lands where the page was (Issue #2375)', () => {
  it.each([
    ['a wide screen', false],
    ['a phone', true],
  ])('on %s: the tab it showed, at the same address', async (_where, mobile) => {
    hoisted.mobile = mobile;
    open('');
    fireEvent.click(await screen.findByRole('tab', { name: /B1/ }));
    expect(selected().some(label => label?.includes('B1'))).toBe(true);

    await reloadForNewBuild();
    await waitFor(() => expect(selected().some(label => label?.includes('B1'))).toBe(true));
    expect(window.location.pathname).toBe('/workspace/ws/');
    expect(window.location.search).toBe('');
  });

  it('on the Work tab, the address is not touched', async () => {
    open('?x=1');
    await screen.findByRole('tab', { name: /B1/ });
    const reload = vi.fn();
    reloadOnTab(reload);
    expect(window.location.search).toBe('?x=1');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a fullscreen page's address is left as it is: it names the tab already", async () => {
    const address = '?tab=B1&fullscreen=1';
    open(address);
    await act(async () => {});
    const reload = vi.fn();
    reloadOnTab(reload);
    expect(window.location.search).toBe(address);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
