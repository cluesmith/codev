/**
 * Spec 2045 R19b, through the real pane API: a failure that no section's error boundary catches
 * unmounts the Machine view, and React reports it on its own schedule, after `machine.mount` (or
 * `machine.update`) has returned, so it never reaches the page's try/catch. The bundle tells the page
 * through `host.showFallback`, once, and the page shows its escape hatch.
 *
 * The view is replaced by one that fails while rendering, on its first render or once an update
 * says so: what fails is beside the point, only that nothing inside the view caught it. React runs
 * here as in a browser, outside `act()` (which would render inside the call and rethrow): the calls
 * return, and the test waits for what follows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import type { MachineInputStore, MachineViewHost } from '../../src/machine/machineInput.js';
import { createMachineManagerPaneApi } from '../../src/pane/paneApi.js';

vi.mock('../../src/machine/MachineView.js', () => ({
  MachineView({ input }: { input: MachineInputStore }) {
    const state = useSyncExternalStore(input.subscribe, input.get);
    if (state.readError === 'test: fail on first render' || state.shown) {
      throw new Error('test: the view failed');
    }
    return <p>the view</p>;
  },
}));

function hostDouble() {
  return {
    openIde: vi.fn<(folder: string) => void>(),
    startWorkspace: vi.fn(async () => ({})),
    stopWorkspace: vi.fn(async () => {}),
    selectTab: vi.fn<(id: string) => void>(),
    showTabCounts: vi.fn<MachineViewHost['showTabCounts']>(),
    showMachineManager: vi.fn<() => void>(),
    showFallback: vi.fn<(reason: string) => void>(),
  } satisfies MachineViewHost;
}

let element: HTMLElement;
/** The page's three panels for the view's tabs; the view's own root is Overview's. */
let panels: { overview: HTMLElement; decisions: HTMLElement; workspaces: HTMLElement };
const reactGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let actEnvironment: boolean | undefined;

beforeEach(() => {
  actEnvironment = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
  element = document.createElement('div');
  document.body.append(element);
  panels = { overview: element, decisions: document.createElement('div'), workspaces: document.createElement('div') };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  cleanup();
  element.remove();
  vi.restoreAllMocks();
});

describe('Spec 2045 R19b: a view that fails while rendering hands the page its fallback', () => {
  it('on the first render: mount returns, then the page is told why, once, and the view is gone', async () => {
    const api = createMachineManagerPaneApi();
    const host = hostDouble();
    api.machine.update({ readError: 'test: fail on first render' });
    expect(() => api.machine.mount(panels, host)).not.toThrow();
    await waitFor(() => expect(host.showFallback).toHaveBeenCalledWith('test: the view failed'));
    expect(host.showFallback).toHaveBeenCalledTimes(1);
    expect(element.textContent).toBe('');
  });

  it('on a later update: the update returns, then the page is told; later updates and nudges are harmless', async () => {
    const api = createMachineManagerPaneApi();
    const host = hostDouble();
    api.machine.mount(panels, host);
    await waitFor(() => expect(element.textContent).toBe('the view'));
    expect(host.showFallback).not.toHaveBeenCalled();

    expect(() => api.machine.update({ shown: true })).not.toThrow();
    await waitFor(() => expect(host.showFallback).toHaveBeenCalledWith('test: the view failed'));
    expect(element.textContent).toBe('');

    expect(() => {
      api.machine.update({ shown: false });
      api.machine.nudge();
    }).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.showFallback).toHaveBeenCalledTimes(1);
    expect(element.textContent).toBe('');
  });

  it('the page taking the view down from within the report (as its showFallback does) is harmless', async () => {
    const api = createMachineManagerPaneApi();
    const host = hostDouble();
    host.showFallback.mockImplementation(() => { api.machine.unmount(); });
    api.machine.update({ readError: 'test: fail on first render' });
    api.machine.mount(panels, host);
    await waitFor(() => expect(host.showFallback).toHaveBeenCalledTimes(1));
    expect(element.textContent).toBe('');
    const warnings = vi.mocked(console.error).mock.calls.map((call) => String(call[0]));
    expect(warnings.filter((text) => /unmount/i.test(text))).toEqual([]);
  });

  it('unmount takes a working view down; nudges after it are harmless', async () => {
    const api = createMachineManagerPaneApi();
    const host = hostDouble();
    api.machine.mount(panels, host);
    await waitFor(() => expect(element.textContent).toBe('the view'));
    api.machine.unmount();
    await waitFor(() => expect(element.textContent).toBe(''));
    expect(() => {
      api.machine.nudge();
      api.machine.update({ shown: false });
    }).not.toThrow();
    expect(host.showFallback).not.toHaveBeenCalled();
  });

  it('a host without showFallback is refused at mount, as any host lacking what the view needs', () => {
    const api = createMachineManagerPaneApi();
    const host: Partial<MachineViewHost> = hostDouble();
    delete host.showFallback;
    expect(() => api.machine.mount(panels, host as MachineViewHost)).toThrow(/lacks showFallback/);
  });
});
