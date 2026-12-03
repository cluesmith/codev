/**
 * Spec 2045 Phase 6: the Site view put together, and the pane API's `site` methods.
 *
 * - The layout, top to bottom: the machine line, Decisions, Workspaces, the footer (R17).
 * - "Machine details" selects the page's Machine tab (R1); Start goes through the page and re-reads.
 * - Tower unreachable (the page's stream down and the latest read reaching nothing) is said once,
 *   not by each read (R13a).
 * - A section that cannot be drawn says so, and the others stay.
 * - `codevSiteManagerPane.site`: mount, update, nudge, and their refusals.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within, waitFor } from '@testing-library/react';
import type { SiteStatus } from '@cluesmith/codev-types';
// The pane API also holds the Site Manager's pane, whose terminal (xterm) needs a canvas jsdom lacks.
vi.mock('../../src/components/Terminal.js', () => ({ Terminal: () => null }));

import { SiteView } from '../../src/site/SiteView.js';
import { createSiteInputStore, INITIAL_SITE_INPUT } from '../../src/site/siteInput.js';
import type { SiteInputStore, SiteViewHost } from '../../src/site/siteInput.js';
import type { SiteReads, SiteReadsState } from '../../src/site/siteReads.js';
import type { AgeClock } from '../../src/site/ageClock.js';
import { createExpansionMemory } from '../../src/site/siteExpansion.js';
import { createSiteManagerPaneApi } from '../../src/pane/paneApi.js';
import { agentsReport, decisionsReport, decisionsWorkspace, item, NOW, workspace } from './fixtures.js';

/** A `SiteReads` whose state the test sets. */
function fakeReads(initial: Partial<SiteReadsState> = {}) {
  let state: SiteReadsState = {
    agents: { data: null, readAt: null, failure: null },
    decisions: { data: null, readAt: null, failure: null },
    unreachable: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const reads = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(),
    stop: vi.fn(),
    nudge: vi.fn(),
    setSiteShown: vi.fn(),
    decisionsChanged: vi.fn(),
    set(next: Partial<SiteReadsState>) {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
  };
  return reads satisfies SiteReads & { set: unknown };
}

const fixedClock: AgeClock = { now: () => NOW, subscribe: () => () => {} };

function hostDouble() {
  return {
    openIde: vi.fn<(folder: string) => void>(),
    startWorkspace: vi.fn<(path: string) => Promise<void>>(async () => {}),
    selectTab: vi.fn<(id: string) => void>(),
    showFallback: vi.fn<(reason: string) => void>(),
  } satisfies SiteViewHost;
}

function siteStatus(): SiteStatus {
  return {
    generatedAt: new Date(NOW).toISOString(),
    hostname: 'test',
    platform: 'darwin',
    cpus: 18,
    load: { one: 5.6, five: 5, fifteen: 4 },
    loadReason: null,
    memory: { total: 64 * 1024 ** 3, available: 34 * 1024 ** 3, availableReason: null },
    volumes: [{ path: '/', total: 1000 * 1024 ** 3, free: 148 * 1024 ** 3, reason: null, workspaces: [] }],
    workspaces: [],
    codevVersion: '3.3.8',
    harnesses: [{ name: 'claude', installed: true, signedIn: true, reason: null }],
    siteManager: null,
  } as unknown as SiteStatus;
}

function renderView(reads = fakeReads(), input: SiteInputStore = createSiteInputStore()) {
  const host = hostDouble();
  const view = render(
    <SiteView host={host} input={input} reads={reads} clock={fixedClock} expansion={createExpansionMemory(null)} />,
  );
  return { ...view, host, reads, input };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Spec 2045 Phase 6: the Site view', () => {
  it('lays out the machine line, Decisions, Workspaces and the footer, top to bottom', () => {
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null },
      decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]), readAt: NOW, failure: null },
    });
    const input = createSiteInputStore();
    input.update({ reading: { site: siteStatus(), readAt: new Date(NOW).toISOString() }, shown: true });
    const { container } = renderView(reads, input);
    const order = [...container.querySelectorAll('.codev-site-machine, .codev-site-decisions, .codev-site-workspaces, .codev-site-footer')]
      .map((el) => el.className.split(' ')[0]);
    expect(order).toEqual(['codev-site-machine', 'codev-site-decisions', 'codev-site-workspaces', 'codev-site-footer']);
    expect(screen.getByRole('list', { name: 'The machine' })).toHaveTextContent('Load 5.6 of 18 CPUs');
    expect(screen.getByRole('list', { name: 'States' })).toHaveTextContent('WorkingAskingIdleStopped');
    expect(screen.getByText('To add, stop, restart or remove a workspace, ask the Site Manager on the left.')).toBeInTheDocument();
  });

  it('starts its reads on mounting, follows whether the tab is shown, and stops on unmounting', () => {
    const { reads, input, unmount } = renderView();
    expect(reads.start).toHaveBeenCalledTimes(1);
    expect(reads.setSiteShown).toHaveBeenLastCalledWith(false);
    act(() => { input.update({ shown: true }); });
    expect(reads.setSiteShown).toHaveBeenLastCalledWith(true);
    unmount();
    expect(reads.stop).toHaveBeenCalledTimes(1);
  });

  it('selects the Machine tab from "Machine details"', () => {
    const { host } = renderView();
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Machine details' })); });
    expect(host.selectTab).toHaveBeenCalledWith('machine');
  });

  it('starts a stopped workspace through the page, then reads the agents again', async () => {
    const reads = fakeReads({ agents: { data: agentsReport([workspace('gamma', { running: false })]), readAt: NOW, failure: null } });
    const { host } = renderView(reads);
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Expand Stopped workspaces/ })); });
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Start gamma' })); });
    await waitFor(() => expect(reads.nudge).toHaveBeenCalledTimes(1));
    expect(host.startWorkspace).toHaveBeenCalledWith('/Users/dev/gamma');
  });

  it('says once that Tower cannot be reached when the stream is down and the reads reach nothing', () => {
    const failure = { kind: 'unreachable' as const, reason: 'Tower could not be reached: Failed to fetch', at: NOW };
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW - 60_000, failure },
      decisions: { data: null, readAt: null, failure },
      unreachable: failure,
    });
    const input = createSiteInputStore();
    input.update({ streamConnected: false });
    renderView(reads, input);
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(/^Tower cannot be reached: Tower could not be reached: Failed to fetch\. What is shown is as read at /);
    expect(screen.queryByText(/Could not read the open decisions/)).toBeNull();
    expect(screen.queryByText(/latest read failed/)).toBeNull();
    // The last good tree stays.
    expect(screen.getByRole('treegrid')).toBeInTheDocument();
    // With the stream up, the reads say their own lines instead.
    act(() => { input.update({ streamConnected: true }); });
    expect(screen.queryByText(/^Tower cannot be reached/)).toBeNull();
    expect(screen.getByText(/Could not read the open decisions: Tower could not be reached/)).toBeInTheDocument();
    expect(screen.getByText(/the latest read failed: Tower could not be reached/)).toBeInTheDocument();
  });

  it('keeps the rest of the view when one section cannot be drawn', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reads = fakeReads({ agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null } });
    // A store that hands the view a reading the machine line cannot draw: the real store takes such a
    // reading as a failed read (below), so this one stands in for a fault the store did not foresee.
    const badReading = { ...INITIAL_SITE_INPUT, reading: { site: {} as SiteStatus, readAt: new Date(NOW).toISOString() } };
    const input: SiteInputStore = { get: () => badReading, update: () => {}, subscribe: () => () => {} };
    renderView(reads, input);
    expect(screen.getByRole('alert')).toHaveTextContent(/^The machine line could not be shown: /);
    expect(screen.getByRole('treegrid')).toBeInTheDocument();
  });

  it("a reading that is not /api/site's contract shows as a failed read, keeping the last good one", () => {
    const reads = fakeReads({ agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null } });
    const input = createSiteInputStore();
    input.update({ reading: { site: siteStatus(), readAt: new Date(NOW).toISOString() } });
    renderView(reads, input);
    act(() => { input.update({ reading: { site: {} as SiteStatus, readAt: new Date(NOW).toISOString() }, readError: null }); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Load 5\.6 of 18 CPUs/)).toBeInTheDocument();
    expect(screen.getByText(/the latest read failed: Tower's answer was not in the expected form/)).toBeInTheDocument();
  });
});

describe('Spec 2045 Phase 6: codevSiteManagerPane.site', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('api/site/agents')) {
        return new Response(JSON.stringify(agentsReport([workspace('alpha')])), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  it('is part of the one global the bundle adds, beside the Site Manager pane\'s mount and update', () => {
    const api = createSiteManagerPaneApi();
    expect(Object.keys(api).sort()).toEqual(['mount', 'site', 'update']);
    expect(Object.keys(api.site).sort()).toEqual(['mount', 'nudge', 'unmount', 'update']);
  });

  it('mounts the view once, with a host that has what it needs, and reads the agents', async () => {
    const api = createSiteManagerPaneApi();
    const element = document.createElement('div');
    document.body.append(element);
    expect(() => api.site.mount(element, { openIde: () => {} } as unknown as SiteViewHost)).toThrow(/lacks startWorkspace, selectTab, showFallback/);
    api.site.update({ shown: true });
    act(() => { api.site.mount(element, hostDouble()); });
    expect(() => api.site.mount(element, hostDouble())).toThrow(/already mounted/);
    await waitFor(() => expect(within(element).getByRole('treegrid', { name: 'Workspaces' })).toBeInTheDocument());
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('./api/site/agents');
    element.remove();
  });

  it('refuses an update it does not understand, and takes a nudge before mounting', () => {
    const api = createSiteManagerPaneApi();
    expect(() => api.site.update({ bogus: 1 } as never)).toThrow(/does not take bogus/);
    expect(() => api.site.update(null as never)).toThrow(TypeError);
    expect(() => api.site.nudge()).not.toThrow();
  });
});
