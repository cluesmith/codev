/**
 * Spec 2045 Phase 6, Issue #2060, Spec 2093: the Machine view put together, and the pane API's `machine`
 * methods.
 *
 * - Overview in the view's own element; Decisions, and Workspaces with the footer (R17), in the page's
 *   panels; the decisions read's 2 s cadence on Overview and Decisions only, the usage read on Overview
 *   only; the Attention label's counts, the stuck terminals' on every tab (Spec 2294).
 * - Spec 2093: the Machine block's two charts from the usage read, and what it says when that read
 *   fails or Tower has none.
 * - Each Overview row lands on its row in its tab; headings and "Machine details" select tabs (R1);
 *   Start goes through the page and re-reads.
 * - Tower unreachable (the page's stream down and the latest read reaching nothing) is said once on
 *   each tab, not by each read (R13a).
 * - A section that cannot be drawn says so, and the others stay.
 * - `codevMachineManagerPane.machine`: mount, update, nudge, and their refusals.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within, waitFor } from '@testing-library/react';
import type { MachineAgentsReport, MachineStatus, MachineUsageReport } from '@cluesmith/codev-types';
// The pane API also holds the Machine Manager's pane, whose terminal (xterm) needs a canvas jsdom lacks.
vi.mock('../../src/components/Terminal.js', () => ({ Terminal: () => null }));

import { MachineView } from '../../src/machine/MachineView.js';
import { createMachineInputStore, INITIAL_MACHINE_INPUT } from '../../src/machine/machineInput.js';
import type { MachineInputStore, MachineViewHost, MachineViewInput, WorkspaceLaunch } from '../../src/machine/machineInput.js';
import { createMachineReads } from '../../src/machine/machineReads.js';
import type { ReadSnapshot, MachineReads, MachineReadsState } from '../../src/machine/machineReads.js';
import type { AgeClock } from '../../src/machine/ageClock.js';
import { createExpansionMemory } from '../../src/machine/machineExpansion.js';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { createMachineManagerPaneApi } from '../../src/pane/paneApi.js';
import { agentsReport, ago, architect, builder, coordinatorQuestion, DAY, decisionsReport, decisionsWorkspace, HOUR, item, MIN, NOW, request, requestsOf, served, stuckManager, stuckTerminal, workspace } from './fixtures.js';

/** A `MachineReads` whose state the test sets. */
function fakeReads(initial: Partial<MachineReadsState> = {}) {
  let state: MachineReadsState = {
    agents: { data: null, readAt: null, failure: null },
    decisions: { data: null, readAt: null, failure: null },
    usage: { data: null, readAt: null, failure: null },
    unreachable: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  /** The answers `readAgentsAgain` waits for, in order. */
  const again: Array<(snapshot: ReadSnapshot<MachineAgentsReport>) => void> = [];
  const reads = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(),
    stop: vi.fn(),
    nudge: vi.fn(),
    readAgentsAgain: vi.fn(() => new Promise<ReadSnapshot<MachineAgentsReport>>((resolve) => { again.push(resolve); })),
    setMachineShown: vi.fn(),
    setOverviewShown: vi.fn(),
    decisionsChanged: vi.fn(),
    set(next: Partial<MachineReadsState>) {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    /** The read `readAgentsAgain` waits for answers with `agents`, as the real reads do: state first. */
    answerAgain(agents: ReadSnapshot<MachineAgentsReport>) {
      reads.set({ agents });
      again.shift()!(agents);
    },
  };
  return reads satisfies MachineReads & { set: unknown };
}

const unreadSetting = () => new ConversationSettingStore({ read: () => new Promise(() => {}), write: async (value) => value });

const fixedClock: AgeClock = { now: () => NOW, subscribe: () => () => {} };

function hostDouble() {
  return {
    openIde: vi.fn<(folder: string) => void>(),
    startWorkspace: vi.fn<(path: string) => Promise<WorkspaceLaunch>>(async () => ({})),
    stopWorkspace: vi.fn<(path: string) => Promise<void>>(async () => {}),
    selectTab: vi.fn<(id: string) => void>(),
    showTabCounts: vi.fn<MachineViewHost['showTabCounts']>(),
    showMachineManager: vi.fn<() => void>(),
    showFallback: vi.fn<(reason: string) => void>(),
  } satisfies MachineViewHost;
}

function machineStatus(): MachineStatus {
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
    harnesses: [{ name: 'claude', installed: true, signedIn: true, plan: 'Ultra', reason: null }],
    machineManager: null,
  } as unknown as MachineStatus;
}

/** A usage read with an hour of made-up samples, the last load above the CPU count. */
function usageReport(): MachineUsageReport {
  const end = NOW;
  const buckets = Array.from({ length: 12 }, (_, i) => ({
    at: new Date(end - (12 - i) * 5 * 60_000).toISOString(),
    loadPeak: i === 11 ? 20.5 : 4 + i / 10,
    memoryUsedPeak: 30 * 1024 ** 3,
  }));
  return {
    generatedAt: new Date(end).toISOString(),
    load: {
      since: new Date(end - 60 * 60_000).toISOString(),
      bucketMinutes: 5,
      cpus: 18,
      memoryTotal: 64 * 1024 ** 3,
      loadReason: null,
      buckets,
      latest: { at: new Date(end - 60_000).toISOString(), load: 20.5, memoryUsed: 30 * 1024 ** 3 },
    },
    usage: null,
    usageReason: 'not read by this build',
  };
}

/** The page's panels for the Decisions and Workspaces tabs, in the document as the page's are. */
function pagePanels() {
  const decisions = document.createElement('div');
  const workspaces = document.createElement('div');
  document.body.append(decisions, workspaces);
  return { decisions, workspaces };
}

function renderView(reads = fakeReads(), input: MachineInputStore = createMachineInputStore()) {
  const host = hostDouble();
  const panels = pagePanels();
  const view = render(
    <MachineView host={host} input={input} reads={reads} clock={fixedClock} expansion={createExpansionMemory(null)} panels={panels} conversationSetting={unreadSetting()} />,
  );
  return { ...view, host, reads, input, panels, overview: view.container };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** alpha (its architect asking, one decision open), beta (idle), gamma stopped with an open decision. */
function machineReads(): ReturnType<typeof fakeReads> {
  return fakeReads({
    agents: {
      data: agentsReport([
        workspace('alpha', { architects: [architect('main', { agentState: served('needs-input', { needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm test' } }) })] }),
        workspace('beta', { architects: [architect('main', { agentState: served('idle', { since: ago(2 * DAY) }), lastDataAt: ago(2 * DAY) })] }),
        workspace('gamma', { running: false }),
      ]),
      readAt: NOW,
      failure: null,
    },
    decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')]), decisionsWorkspace('beta', [])]), readAt: NOW, failure: null },
  });
}

describe('Issue #2060: the Machine view across the Overview, Decisions and Workspaces tabs', () => {
  it('draws Overview in its own element, and Decisions and Workspaces (with the footer) into the page\'s panels', () => {
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null },
      decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]), readAt: NOW, failure: null },
    });
    const input = createMachineInputStore();
    input.update({ reading: { machine: machineStatus(), readAt: new Date(NOW).toISOString() }, shown: true });
    const { overview, panels } = renderView(reads, input);
    const headings = [...overview.querySelectorAll('.codev-machine-overview__block h2')].map((h) => h.textContent);
    // Spec 2093 R0: the owner's order, Machine first and Workspaces last.
    expect(headings).toEqual(['Machine', 'Attention · 1 waiting', 'Harnesses', 'Workspaces · 1 running']);
    expect(within(overview).getByRole('list', { name: 'The machine' })).toHaveTextContent('Disk 148 GB free');
    // An Overview line, not grouped, keeps its kind, with its age, as one unit (architect, 2026-12-11).
    const meta = overview.querySelector('.codev-machine-overview__line .codev-machine-overview__meta');
    expect(meta?.querySelector('.codev-machine-decision__kind')).toHaveTextContent('Decision');
    expect(overview.querySelector('.codev-machine-overview__line > .codev-machine-decision__kind')).toBeNull();
    expect(overview.querySelector('.codev-machine-decisions, .codev-machine-workspaces, .codev-machine-footer')).toBeNull();
    expect(panels.decisions.querySelector('.codev-machine-decisions')).not.toBeNull();
    const order = [...panels.workspaces.querySelectorAll('.codev-machine-workspaces, .codev-machine-footer')].map((el) => el.className);
    expect(order).toEqual(['codev-machine-workspaces', 'codev-machine-footer']);
    expect(within(panels.workspaces).getByRole('treegrid', { name: 'Workspaces' })).toBeInTheDocument();
    expect(within(panels.workspaces).getByRole('list', { name: 'States' })).toHaveTextContent('WorkingAskingIdleStopped');
    expect(within(panels.workspaces).getByText('To restart or remove a workspace, ask the Machine Manager.')).toBeInTheDocument();
    // No row given: the Machine Manager is named with no link and has no row (Issue #2376).
    expect(panels.workspaces.querySelector('.codev-machine-footer a')).toBeNull();
    expect(panels.workspaces.querySelector('.codev-machine-row--machine-manager')).toBeNull();
  });

  it("Issue #2376: the page's Machine Manager row reaches the tree, first, and the footer links to its page; the row goes when the page drops it", () => {
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null },
      decisions: { data: decisionsReport([]), readAt: NOW, failure: null },
    });
    const input = createMachineInputStore();
    const href = 'https://tower.example/t/tower-a/?pane=manager';
    input.update({ shown: true, tab: 'workspaces', machineManager: { state: null, href } });
    const { panels } = renderView(reads, input);
    const rows = () => within(panels.workspaces).getAllByRole('row').map((row) => row.textContent);
    expect(rows()[0]).toBe('Machine Manager');
    const footer = panels.workspaces.querySelector<HTMLElement>('.codev-machine-footer__ask')!;
    expect(footer).toHaveTextContent('To restart or remove a workspace, ask the Machine Manager.');
    expect(within(footer).getByRole('link', { name: 'the Machine Manager' })).toHaveAttribute('href', href);
    act(() => {
      input.update({ machineManager: { state: { state: 'failed', harness: 'claude', reason: 'gone', readinessKnown: true, address: 'manager', since: '2026-12-02T00:00:00.000Z', terminalId: null }, href } });
    });
    expect(rows()[0]).toBe('Machine ManagerFailed');
    act(() => { input.update({ machineManager: null }); });
    expect(rows()[0]).toMatch(/^alpha/);
    expect(within(footer).queryByRole('link')).toBeNull();
  });

  it('starts its reads on mounting, tells them when Overview or Decisions is shown, and when Overview is, and stops on unmounting', () => {
    const { reads, input, unmount } = renderView();
    expect(reads.start).toHaveBeenCalledTimes(1);
    // Told what is shown first, so the first decisions read is made once (Spec 2294).
    expect(reads.setMachineShown.mock.invocationCallOrder[0]).toBeLessThan(reads.start.mock.invocationCallOrder[0]);
    const shown = () => [reads.setMachineShown.mock.lastCall?.[0], reads.setOverviewShown.mock.lastCall?.[0]];
    expect(shown()).toEqual([false, false]);
    act(() => { input.update({ shown: true, tab: 'overview' }); });
    expect(shown()).toEqual([true, true]);
    act(() => { input.update({ tab: 'decisions' }); });
    expect(shown()).toEqual([true, false]);
    act(() => { input.update({ tab: 'workspaces' }); });
    expect(shown()).toEqual([false, false]);
    act(() => { input.update({ tab: 'machine', shown: false }); });
    expect(shown()).toEqual([false, false]);
    act(() => { input.update({ tab: 'decisions', shown: true }); });
    expect(shown()).toEqual([true, false]);
    act(() => { input.update({ tab: 'overview' }); });
    expect(shown()).toEqual([true, true]);
    // Overview selected, but the tabs not seen (the browser tab hidden, the narrow pane switch): off.
    act(() => { input.update({ tab: 'overview', shown: false }); });
    expect(shown()).toEqual([false, false]);
    unmount();
    expect(reads.stop).toHaveBeenCalledTimes(1);
  });

  it('selects the Machine tab from "Machine details" and from the Machine heading', () => {
    const { host } = renderView();
    act(() => { fireEvent.click(screen.getByRole('link', { name: 'Machine details' })); });
    act(() => { fireEvent.click(screen.getByRole('link', { name: 'Machine' })); });
    expect(host.selectTab.mock.calls).toEqual([['machine'], ['machine']]);
  });

  it('tells the page what the Attention label carries, and drops it on a live update; an agent asking puts nothing on a label (Spec 2294)', () => {
    const reads = machineReads();
    const { host } = renderView(reads);
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: null, responding: null });
    act(() => {
      reads.set({
        agents: { data: agentsReport([workspace('alpha'), workspace('beta')]), readAt: NOW, failure: null },
        decisions: { data: decisionsReport([decisionsWorkspace('alpha', [])]), readAt: NOW, failure: null },
      });
    });
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: null, stuck: null, responding: null });
    const calls = host.showTabCounts.mock.calls.length;
    // A read that changes neither count tells the page nothing.
    act(() => { reads.set({ agents: { data: agentsReport([workspace('alpha'), workspace('beta')]), readAt: NOW, failure: null } }); });
    expect(host.showTabCounts).toHaveBeenCalledTimes(calls);
  });

  it('counts the requests waiting on the owner in the Attention label, the Overview and the tree chips; those main is answering beside them (Spec 2269, Issue #2295)', () => {
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha'), workspace('beta')]), readAt: NOW, failure: null },
      decisions: {
        data: decisionsReport([
          decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [request('request.0000000a', 'With main.', HOUR)]) }),
          decisionsWorkspace('beta', [], { hasFile: false, open: null, requests: requestsOf('beta', [request('request.0000000b', 'Answered.', HOUR, true)]) }),
        ]),
        readAt: NOW,
        failure: null,
      },
    });
    const { host, overview, panels } = renderView(reads);
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '2', stuck: null, responding: '1 responding' });
    expect(within(overview).getByRole('link', { name: 'Attention · 2 waiting · 1 responding' })).toBeInTheDocument();
    // The tree's chips, as the Overview's table shows them beside each workspace's name.
    const table = within(overview).getByRole('table', { name: 'Workspaces' });
    expect(within(table).getAllByRole('row').slice(1, 3).map((row) => row.querySelector('th, td')?.textContent)).toEqual(['alpha1 waiting on you1 responding', 'beta1 waiting on you']);
    expect(panels.workspaces).toHaveTextContent(/alpha1 architect · no builders1 waiting on you1 responding.*beta1 architect · no builders1 waiting on you/);
  });

  it('an answer moves a request from responding to waiting, in the label, the heading and the chip, on the read that brings it (Issue #2295)', () => {
    const withRequest = (answered: boolean) => ({
      data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { requests: requestsOf('alpha', [request('request.0000000a', 'Go.', HOUR, answered)]) })]),
      readAt: NOW,
      failure: null,
    });
    const reads = fakeReads({ agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null }, decisions: withRequest(false) });
    const { host, overview, panels } = renderView(reads);
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: null, responding: '1 responding' });
    expect(within(overview).getByRole('link', { name: 'Attention · 1 waiting · 1 responding' })).toBeInTheDocument();
    expect(panels.workspaces).toHaveTextContent(/1 waiting on you1 responding/);
    act(() => { reads.set({ decisions: withRequest(true) }); });
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '2', stuck: null, responding: null });
    expect(within(overview).getByRole('link', { name: 'Attention · 2 waiting' })).toBeInTheDocument();
    expect(panels.workspaces).toHaveTextContent(/2 waiting on you/);
    expect(panels.workspaces).not.toHaveTextContent('responding');
  });

  describe('the coordinator question (Spec 2388)', () => {
    const agents = { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null };
    const asked = () => decisionsReport([decisionsWorkspace('alpha', [item('main-1')])], { coordinatorQuestion: coordinatorQuestion() });

    it('is counted in the Attention label and the Overview heading, listed first there, and leaves both once answered', () => {
      const reads = fakeReads({ agents, decisions: { data: asked(), readAt: NOW, failure: null } });
      const { host, overview } = renderView(reads);
      expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '2', stuck: null, responding: null });
      const block = within(overview).getByRole('link', { name: 'Attention · 2 waiting' }).closest('section')!;
      expect(within(block).getAllByRole('listitem')[0]).toHaveTextContent("hubAllow your account's coordinator to message and read this Tower?Coordinator");
      act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])], { coordinatorQuestion: null }), readAt: NOW + 1000, failure: null } }); });
      expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: null, responding: null });
      expect(within(overview).getByRole('link', { name: 'Attention · 1 waiting' })).toBeInTheDocument();
    });

    it("answered on the Attention tab, it leaves the panel, the label and the Overview together; a read from before the answer, or a failed read after it, brings it back to none of them; a new registration's question shows", async () => {
      const deny = { answer: 'deny', recorded: true, changes: [], removed: [], switchChanged: false, cloudReport: null, releasedWaiting: 0, coordinator: {} };
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(deny), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      vi.stubGlobal('fetch', fetchMock);
      const reads = fakeReads({ agents, decisions: { data: asked(), readAt: NOW, failure: null } });
      const { host, overview, panels } = renderView(reads);
      const question = () => panels.decisions.querySelector('.codev-machine-coordinator');
      const overviewLine = () => within(overview).queryByRole('link', { name: /^hub/ });
      const gone = () => {
        expect(question()).toBeNull();
        expect(overviewLine()).toBeNull();
        expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: null, responding: null });
        expect(within(overview).getByRole('link', { name: 'Attention · 1 waiting' })).toBeInTheDocument();
      };
      expect(question()).not.toBeNull();
      expect(overviewLine()).not.toBeNull();

      act(() => { fireEvent.click(within(panels.decisions).getByRole('button', { name: 'Deny' })); });
      await waitFor(() => expect(question()).toBeNull());
      gone();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['./api/peer/coordinator']);
      expect(reads.decisionsChanged).toHaveBeenCalled();

      // A read made before the answer landed, still asking under the registration just answered.
      act(() => { reads.set({ decisions: { data: asked(), readAt: NOW + 1000, failure: null } }); });
      gone();
      // The read after it fails: the store keeps the last report, which still asked.
      act(() => { reads.set({ decisions: { ...reads.getState().decisions, failure: { kind: 'unreachable', reason: 'Tower did not answer', at: NOW + 3000 } } }); });
      gone();

      // Tower registered again: a new registration has no answer, and asks everywhere again.
      const again = coordinatorQuestion({ registration: { serverUrl: 'https://cloud.example', towerId: '01JSELFNEW00000000000000AA' } });
      act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])], { coordinatorQuestion: again }), readAt: NOW + 5000, failure: null } }); });
      expect(question()).not.toBeNull();
      expect(overviewLine()).not.toBeNull();
      expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '2', stuck: null, responding: null });
    });

    it('its line on the Overview switches to Attention with the question in view and focused', () => {
      const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
      const { host, overview, panels } = renderView(fakeReads({ agents, decisions: { data: asked(), readAt: NOW, failure: null } }));
      act(() => { fireEvent.click(within(overview).getByRole('link', { name: /^hub/ })); });
      expect(host.selectTab).toHaveBeenLastCalledWith('decisions');
      const question = within(panels.decisions).getByRole('group', { name: "Codev Cloud names hub as your account's coordinator." });
      expect(document.activeElement).toBe(question);
      expect(scroll.mock.contexts).toContain(question);
    });
  });

  describe('stuck terminals (Spec 2294)', () => {
    const agents = { data: agentsReport([workspace('alpha'), workspace('beta')]), readAt: NOW, failure: null };
    const withStuck = () => decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN)] }),
      // With no Decisions file.
      decisionsWorkspace('beta', [], { hasFile: false, open: null, stuck: [stuckTerminal('main', 12 * MIN)] }),
    ], { machineManagerStuck: stuckManager(MIN) });

    it('are counted in the Attention label and the Overview heading, the Machine Manager\'s with them, and leave both when they clear', () => {
      const reads = fakeReads({ agents, decisions: { data: withStuck(), readAt: NOW, failure: null } });
      const { host, overview } = renderView(reads);
      expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: '3 stuck', responding: null });
      expect(within(overview).getByRole('link', { name: 'Attention · 1 waiting · 3 stuck' })).toBeInTheDocument();
      act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')]), decisionsWorkspace('beta', [])], { machineManagerStuck: null }), readAt: NOW, failure: null } }); });
      expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: null, responding: null });
      expect(within(overview).getByRole('link', { name: 'Attention · 1 waiting' })).toBeInTheDocument();
    });

    it.each(['workspaces', 'machine'])('their number follows the decisions read on the %s tab too', (tab) => {
      const reads = fakeReads({ agents, decisions: { data: decisionsReport([decisionsWorkspace('alpha', [])]), readAt: NOW, failure: null } });
      const { host, input } = renderView(reads);
      act(() => { input.update({ shown: tab === 'workspaces', tab }); });
      act(() => { reads.set({ decisions: { data: withStuck(), readAt: NOW + 5_000, failure: null } }); });
      expect(host.showTabCounts.mock.lastCall?.[0].stuck).toBe('3 stuck');
    });

    it('a line on the Overview switches to Attention with that card in view, ringed and focused', () => {
      const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
      const { host, overview, panels } = renderView(fakeReads({ agents, decisions: { data: withStuck(), readAt: NOW, failure: null } }));
      act(() => { fireEvent.click(within(overview).getByRole('link', { name: /^beta › main/ })); });
      expect(host.selectTab).toHaveBeenLastCalledWith('decisions');
      const card = within(panels.decisions).getByRole('article', { name: 'beta › main' });
      expect(document.activeElement).toBe(card);
      expect(card).toHaveAttribute('data-linked');
      expect(scroll.mock.contexts).toContain(card.closest('li'));
      act(() => { card.blur(); });
      expect(card).not.toHaveAttribute('data-linked');
    });

    it('the Machine Manager\'s Open asks the page for its pane', () => {
      const { host, panels } = renderView(fakeReads({ agents, decisions: { data: withStuck(), readAt: NOW, failure: null } }));
      act(() => { fireEvent.click(within(panels.decisions).getByRole('button', { name: 'Open Machine Manager' })); });
      expect(host.showMachineManager).toHaveBeenCalledTimes(1);
    });
  });

  it('a heading switches to its tab; nothing on Overview rules, starts, expands or filters', () => {
    const { host, overview } = renderView(machineReads());
    act(() => { fireEvent.click(within(overview).getByRole('link', { name: 'Attention · 1 waiting' })); });
    act(() => { fireEvent.click(within(overview).getByRole('link', { name: 'Workspaces · 2 running' })); });
    expect(host.selectTab.mock.calls).toEqual([['decisions'], ['workspaces']]);
    expect(within(overview).queryByRole('textbox')).toBeNull();
    expect(within(overview).queryByRole('searchbox')).toBeNull();
    expect(within(overview).queryByRole('treegrid')).toBeNull();
    expect(within(overview).queryAllByRole('button')).toEqual([]);
  });

  it('every heading and row on Overview is an ordinary link, in tab order, to one of the page\'s tabs', () => {
    const { overview } = renderView(machineReads());
    const links = within(overview).getAllByRole('link');
    // In the page's order, each reached by Tab; none leads off the page (no Dashboard or IDE link here).
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Machine', '#machine-tab-panel-machine'],
      ['Machine details', '#machine-tab-panel-machine'],
      ['Attention · 1 waiting', '#machine-tab-panel-decisions'],
      ['alpha › main-1Question main-1?Decision1 h', '#machine-tab-panel-decisions'],
      ['Harnesses', '#machine-tab-panel-machine'],
      ['Workspaces · 2 running', '#machine-tab-panel-workspaces'],
      ['alpha1 waiting on you', '#machine-tab-panel-workspaces'],
      ['beta', '#machine-tab-panel-workspaces'],
    ]);
    for (const link of links) expect(link.tabIndex).toBe(0);
  });

  it('a decision row switches to Decisions with that item open, in view and focused', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { host, overview, panels } = renderView(machineReads());
    act(() => { fireEvent.click(within(overview).getByRole('link', { name: /^alpha › main-1/ })); });
    expect(host.selectTab).toHaveBeenLastCalledWith('decisions');
    const chevron = within(panels.decisions).getByRole('button', { name: 'Hide alpha › main-1' });
    expect(chevron).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(chevron);
    expect(scroll.mock.contexts).toContain(chevron.closest('li'));
  });

  it('a table row switches to Workspaces with its workspace open, its row in view and focused', async () => {
    const { host, overview, panels, input } = renderView(machineReads());
    const focusedRowText = () => (document.activeElement?.getAttribute('role') === 'row' ? document.activeElement.textContent ?? '' : null);

    act(() => { input.update({ tab: 'workspaces' }); });
    const betaRow = () => within(panels.workspaces).getAllByRole('row').find((row) => row.textContent?.startsWith('beta'))!;
    expect(betaRow()).toHaveAttribute('aria-expanded', 'false');
    act(() => { input.update({ tab: 'overview' }); });
    act(() => { fireEvent.click(within(overview).getByRole('link', { name: /^beta/ })); });
    expect(host.selectTab).toHaveBeenLastCalledWith('workspaces');
    act(() => { input.update({ tab: 'workspaces' }); });
    expect(betaRow()).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(focusedRowText()).toMatch(/^beta/));

    // The visit ends with the tab: beta is closed again.
    act(() => { input.update({ tab: 'overview' }); });
    expect(betaRow()).toHaveAttribute('aria-expanded', 'false');

  });

  it('the Workspaces block is a table of the running workspaces, and never says how many are stopped (Spec 2093 R3)', () => {
    const { overview } = renderView(machineReads());
    const table = within(overview).getByRole('table', { name: 'Workspaces' });
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Workspace', 'Agents', 'Tokens · 24 h', 'Your time']);
    const rows = within(table).getAllByRole('row').slice(1).map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
    // No usage read has answered: the tokens and the time say so, "All" included.
    expect(rows).toEqual([
      ['alpha1 waiting on you', '1 architect', 'reading…', 'reading…'],
      ['beta', '1 architect', 'reading…', 'reading…'],
      ['All', '', 'reading…', 'reading…'],
    ]);
    // gamma is stopped, with no time: no row, no count, no line.
    expect(overview.textContent).not.toMatch(/stopped|gamma/i);
  });

  it('the Tokens and Your time columns: each workspace\'s figures, a stopped one, "Not in a workspace", "All" and the note (Spec 2093 R3, R4, R5)', async () => {
    const report = usageReport();
    report.usage = {
      windowStart: new Date(NOW - DAY).toISOString(),
      windowEnd: new Date(NOW).toISOString(),
      rows: [
        { path: '/Users/dev/alpha', tokens: [{ harness: 'claude', input: 2_400_000, cachedInput: 15_000_000, output: 1_000_000 }], minutes: 108 },
        { path: '/Users/dev/gamma', tokens: [], minutes: 12 },
        { path: null, tokens: [{ harness: 'codex', input: 300_000, cachedInput: 50_000, output: 50_000 }], minutes: 6 },
      ],
      tokens: {
        state: 'read',
        asOf: new Date(NOW - 2 * 60_000).toISOString(),
        sources: [
          { harness: 'claude', state: 'read', reason: null },
          { harness: 'codex', state: 'read', reason: null },
          { harness: 'gemini', state: 'not-recorded', reason: 'Gemini keeps no session records Codev can read' },
        ],
      },
      time: { state: 'read', since: new Date(NOW - 3 * 60 * 60_000).toISOString(), reason: null },
      quota: [],
    };
    report.usageReason = null;
    const reads = machineReads();
    reads.set({ usage: { data: report, readAt: NOW, failure: null } });
    const { host, overview, panels, input } = renderView(reads);
    const table = within(overview).getByRole('table', { name: 'Workspaces' });
    const rows = within(table).getAllByRole('row').slice(1).map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['alpha1 waiting on you', '1 architect', '18.4M', '1 h 48 min'],
      ['beta', '1 architect', '0', '0 min'],
      ['gamma', 'stopped', '0', '12 min'],
      ['Not in a workspace', '', '400K', '6 min'],
      ['All', '', '18.8M', '2 h 6 min'],
    ]);
    // A token figure's tooltip splits it by harness and kind.
    expect(within(table).getByText('18.4M')).toHaveAttribute('title', 'Claude: 2.4M input · 15M cached input · 1M output');
    // "Not in a workspace" has no row on the Workspaces tab to land on: it is no link.
    expect(within(table).queryByRole('link', { name: /Not in a workspace/ })).toBeNull();
    // The note names the tokens' sources and as of when, then the estimate's limits and when the record began.
    const note = overview.querySelector('.codev-machine-overview__table-note')!;
    expect(note.textContent).toMatch(
      /^Tokens from Claude and Codex session records, as of .+\. Gemini keeps no session records Codev can read\. Your time is an estimate, in 6-minute blocks, .* scattered touches lean high\. Recorded since /,
    );
    // The stopped workspace's link lands on its row, in the Workspaces tab's stopped group, opened for it.
    const focusedRowText = () => (document.activeElement?.getAttribute('role') === 'row' ? document.activeElement.textContent ?? '' : null);
    act(() => { fireEvent.click(within(table).getByRole('link', { name: /^gamma/ })); });
    expect(host.selectTab).toHaveBeenLastCalledWith('workspaces');
    act(() => { input.update({ tab: 'workspaces' }); });
    await waitFor(() => expect(focusedRowText()).toMatch(/^gamma/));
    expect(within(panels.workspaces).getAllByRole('row').find((row) => row.textContent?.startsWith('Stopped workspaces'))).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps the table\'s tokens and time after a failed usage read, and says when they were read and why (Spec 2093 R10)', () => {
    const report = usageReport();
    report.usage = {
      windowStart: new Date(NOW - DAY).toISOString(),
      windowEnd: new Date(NOW).toISOString(),
      rows: [{ path: '/Users/dev/alpha', tokens: [{ harness: 'claude', input: 5_000, cachedInput: 0, output: 0 }], minutes: 18 }],
      tokens: { state: 'read', asOf: new Date(NOW - 2 * 60_000).toISOString(), sources: [{ harness: 'claude', state: 'read', reason: null }] },
      time: { state: 'read', since: null, reason: null },
      quota: [],
    };
    report.usageReason = null;
    const reads = machineReads();
    reads.set({ usage: { data: report, readAt: NOW - 120_000, failure: { kind: 'refused', reason: 'Tower answered 503', at: NOW } } });
    const { overview } = renderView(reads);
    const block = within(overview).getByRole('region', { name: /^Workspaces/ });
    const alpha = within(block).getAllByRole('row').find((row) => row.textContent?.startsWith('alpha'))!;
    expect([...alpha.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual(['1 architect', '5K', '18 min']);
    expect(within(block).getByText(/^Tokens and time as read at .+; the latest usage read failed: Tower answered 503$/)).toHaveAttribute('role', 'status');
    // A read that answers clears it.
    act(() => { reads.set({ usage: { data: report, readAt: NOW, failure: null } }); });
    expect(within(block).queryByText(/the latest usage read failed/)).toBeNull();
  });

  it('a Your time that is not known says so in every cell, with the reason as its tooltip, never 0 (Spec 2093 R3)', () => {
    // This answer serves no usage, and says why.
    const reads = machineReads();
    reads.set({ usage: { data: usageReport(), readAt: NOW, failure: null } });
    const { overview } = renderView(reads);
    const table = within(overview).getByRole('table', { name: 'Workspaces' });
    const cells = [...table.querySelectorAll('tr > td:last-child')];
    expect(cells.map((cell) => [cell.textContent, cell.getAttribute('title')])).toEqual([
      ['not known', 'not read by this build'],
      ['not known', 'not read by this build'],
      ['not known', 'not read by this build'],
    ]);
    expect(overview.textContent).not.toMatch(/\b0 min\b/);
  });

  it("Issue #2344: Codev's own page gives the tree all three acts: Add in its header, Stop on each running row, Start on each stopped row", () => {
    // The tree draws each only when it is given, for a host that embeds these views: a page that dropped one would lose its button.
    const { panels } = renderView(machineReads());
    const panel = panels.workspaces;
    expect(within(panel).getByRole('button', { name: 'Add a workspace' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Stop alpha' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Stop beta' })).toBeInTheDocument();
    act(() => { fireEvent.click(within(panel).getByRole('button', { name: /^Expand Stopped workspaces/ })); });
    expect(within(panel).getByRole('button', { name: 'Start gamma' })).toBeInTheDocument();
  });

  it('starts a stopped workspace through the page from the Workspaces tab, then reads the agents again', async () => {
    const reads = fakeReads({ agents: { data: agentsReport([workspace('gamma', { running: false })]), readAt: NOW, failure: null } });
    const { host, panels } = renderView(reads);
    act(() => { fireEvent.click(within(panels.workspaces).getByRole('button', { name: /^Expand Stopped workspaces/ })); });
    act(() => { fireEvent.click(within(panels.workspaces).getByRole('button', { name: 'Start gamma' })); });
    await waitFor(() => expect(reads.nudge).toHaveBeenCalledTimes(1));
    expect(host.startWorkspace).toHaveBeenCalledWith('/Users/dev/gamma');
  });

  it('says once on each tab that Tower cannot be reached when the stream is down and the reads reach nothing', () => {
    const failure = { kind: 'unreachable' as const, reason: 'Tower could not be reached: Failed to fetch', at: NOW };
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW - 60_000, failure },
      decisions: { data: null, readAt: null, failure },
      unreachable: failure,
    });
    const input = createMachineInputStore();
    input.update({ streamConnected: false });
    const { overview, panels } = renderView(reads, input);
    for (const tab of [overview, panels.decisions, panels.workspaces]) {
      const alerts = within(tab).getAllByRole('alert');
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toHaveTextContent(/^Tower cannot be reached: Tower could not be reached: Failed to fetch\. What is shown is as read at /);
    }
    expect(screen.queryByText(/Could not read what waits on you/)).toBeNull();
    expect(screen.queryByText(/latest read failed/)).toBeNull();
    // The last good tree stays, on Workspaces and on Overview.
    expect(within(panels.workspaces).getByRole('treegrid')).toBeInTheDocument();
    expect(within(overview).getByRole('link', { name: /^alpha/ })).toBeInTheDocument();
    // With the stream up, the reads say their own lines instead, on each tab that shows them.
    act(() => { input.update({ streamConnected: true }); });
    expect(screen.queryByText(/^Tower cannot be reached/)).toBeNull();
    expect(within(panels.decisions).getByText(/Could not read what waits on you: Tower could not be reached/)).toBeInTheDocument();
    expect(within(overview).getByText(/Could not read what waits on you: Tower could not be reached/)).toBeInTheDocument();
    expect(within(panels.workspaces).getByText(/the latest read failed: Tower could not be reached/)).toBeInTheDocument();
    expect(within(overview).getByText(/the latest read failed: Tower could not be reached/)).toBeInTheDocument();
  });

  it('keeps the rest of the view when one section cannot be drawn', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reads = fakeReads({ agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null } });
    // A store that hands the view a reading the machine line cannot draw: the real store takes such a
    // reading as a failed read (below), so this one stands in for a fault the store did not foresee.
    const badReading = { ...INITIAL_MACHINE_INPUT, reading: { machine: {} as MachineStatus, readAt: new Date(NOW).toISOString() } };
    const input: MachineInputStore = { get: () => badReading, update: () => {}, subscribe: () => () => {} };
    const { overview, panels } = renderView(reads, input);
    expect(within(overview).getByRole('alert')).toHaveTextContent(/^The machine line could not be shown: /);
    expect(within(overview).getByRole('link', { name: /^alpha/ })).toBeInTheDocument();
    expect(within(panels.workspaces).getByRole('treegrid')).toBeInTheDocument();
  });

  it("a reading that is not /api/machine's contract shows as a failed read, keeping the last good one", () => {
    const reads = fakeReads({ agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null } });
    const input = createMachineInputStore();
    input.update({ reading: { machine: machineStatus(), readAt: new Date(NOW).toISOString() } });
    renderView(reads, input);
    act(() => { input.update({ reading: { machine: {} as MachineStatus, readAt: new Date(NOW).toISOString() }, readError: null }); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Disk 148 GB free/)).toBeInTheDocument();
    expect(screen.getByText(/the latest read failed: Tower's answer was not in the expected form/)).toBeInTheDocument();
  });
});

describe('Spec 2296: a press on a notification', () => {
  const SHOP = '/Users/dev/shop';
  const good = (data: ReturnType<typeof decisionsReport>) => ({ decisions: { data, readAt: NOW, failure: null } });
  const shop = (...ids: string[]) => decisionsReport([decisionsWorkspace('books', [item('main-7')]), decisionsWorkspace('shop', ids.map((id) => item(id)))]);
  const failed = { kind: 'unreachable' as const, reason: 'no answer', at: NOW };

  /** The view on the page's Attention tab, as the page has selected it before it hands a press over. */
  function attention(initial: Partial<MachineReadsState> = {}) {
    const input = createMachineInputStore();
    input.update({ shown: true, tab: 'decisions', streamConnected: true });
    const view = renderView(fakeReads(initial), input);
    let seq = 0;
    const press = (id: string, path = SHOP) => act(() => input.update({ openItem: { workspace: path, item: id, seq: ++seq } }));
    const read = (next: Partial<MachineReadsState>) => act(() => view.reads.set(next));
    const opened = (id: string) => within(view.panels.decisions).queryByRole('button', { name: `Hide shop › ${id}` });
    const said = () => view.panels.decisions.querySelector('[aria-live="polite"]')!.textContent;
    return { ...view, press, read, opened, said };
  }

  it('waits for a read that began after it: what was read before decides nothing, and then its row is open, in view and focused', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const v = attention(good(shop('main-1')));
    v.press('main-2');
    expect(v.reads.decisionsChanged).toHaveBeenCalledTimes(1);
    expect(v.said()).toBe('');
    v.read(good(shop('main-2', 'main-1')));
    const chevron = v.opened('main-2')!;
    expect(document.activeElement).toBe(chevron);
    expect(scroll.mock.contexts).toContain(chevron.closest('li'));
    expect(v.said()).toBe('');
    // The page is on the tab already: the view selects none.
    expect(v.host.selectTab).not.toHaveBeenCalled();
    // Later reads land on nothing again.
    chevron.blur();
    v.read(good(shop('main-2', 'main-1')));
    expect(document.activeElement).toBe(document.body);
  });

  it('a row that was there already still waits for the read: it may have closed meanwhile', () => {
    const v = attention(good(shop('main-1', 'main-2')));
    v.press('main-2');
    expect(v.opened('main-2')).toBeNull();
    v.read(good(shop('main-1')));
    expect(v.said()).toBe('main-2 is no longer open.');
  });

  it('before the first read, and through reads that fail', () => {
    const v = attention();
    v.press('main-2');
    expect(v.said()).toBe('');
    v.read({ decisions: { data: null, readAt: null, failure: failed } });
    expect(v.said()).toBe('');
    v.read(good(shop('main-2')));
    expect(v.opened('main-2')).toBe(document.activeElement);

    const later = attention(good(shop('main-1')));
    const before = later.reads.getState().decisions;
    later.press('main-2');
    later.read({ decisions: { ...before, failure: failed } });
    expect(later.said()).toBe('');
    later.read(good(shop('main-2')));
    expect(later.opened('main-2')).not.toBeNull();
  });

  it('with the real reads: an answer already on its way, without the item, is dropped, and nothing says that it closed', async () => {
    const asked: Array<(report: ReturnType<typeof decisionsReport>) => void> = [];
    const reads = createMachineReads({
      fetch: (url) => (url.endsWith('/decisions')
        ? new Promise((resolve) => { asked.push((report) => resolve(new Response(JSON.stringify(report)))); })
        : new Promise(() => {})),
      authHeaders: () => ({}),
    });
    const input = createMachineInputStore();
    input.update({ shown: true, tab: 'decisions' });
    const panels = pagePanels();
    render(<MachineView host={hostDouble()} input={input} reads={reads} clock={fixedClock} expansion={createExpansionMemory(null)} panels={panels} conversationSetting={unreadSetting()} />);
    await waitFor(() => expect(asked).toHaveLength(1));
    act(() => input.update({ openItem: { workspace: SHOP, item: 'main-2', seq: 1 } }));
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => asked[0](shop('main-1')));
    expect(panels.decisions).not.toHaveTextContent('main-1');
    expect(panels.decisions).not.toHaveTextContent('no longer open');
    await act(async () => asked[1](shop('main-1', 'main-2')));
    await waitFor(() => expect(within(panels.decisions).getByRole('button', { name: 'Hide shop › main-2' })).toHaveFocus());
  });

  it('a request opens as an item does', () => {
    const id = 'request.1a2b3c4d';
    const v = attention();
    v.press(id);
    v.read(good(decisionsReport([decisionsWorkspace('shop', [item('main-1')], { requests: requestsOf('shop', [request(id, 'Print the cover', HOUR)]) })])));
    expect(document.activeElement).toBe(within(v.panels.decisions).getByRole('button', { name: "Hide shop's request: Print the cover" }));
  });

  it('gone, or its workspace stopped: the line says so, in view, without the focus, until the tab is left', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const v = attention(good(shop('main-1')));
    v.press('main-120');
    v.read(good(shop('main-1')));
    expect(v.said()).toBe('main-120 is no longer open.');
    expect((scroll.mock.contexts.at(-1) as Element).textContent).toBe('main-120 is no longer open.');
    expect(document.activeElement).toBe(document.body);

    v.press('main-1', '/Users/dev/press');
    expect(v.said()).toBe('');
    v.read(good(shop('main-1')));
    expect(v.said()).toBe('press is not running.');
    act(() => v.input.update({ tab: 'workspaces' }));
    expect(v.said()).toBe('');
    act(() => v.input.update({ tab: 'decisions' }));
    expect(v.said()).toBe('');
  });

  it('a line that stopped being true goes, and the item that came back does not take the person to it', () => {
    const v = attention();
    v.press('main-2');
    v.read(good(decisionsReport([decisionsWorkspace('books', [item('main-7')])])));
    expect(v.said()).toBe('shop is not running.');
    v.read(good(shop('main-1')));
    expect(v.said()).toBe('main-2 is no longer open.');
    v.read(good(shop('main-1', 'main-2')));
    expect(v.said()).toBe('');
    expect(v.opened('main-2')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('a file that cannot be read has not answered: that is said, and the item opens once it can be, leaving a focus that has moved on', () => {
    const v = attention();
    v.press('main-2');
    v.read(good(decisionsReport([decisionsWorkspace('shop', [], { open: null, reason: 'EACCES' })])));
    expect(v.said()).toBe('Whether main-2 is still open cannot be read now.');
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    elsewhere.focus();
    v.read(good(shop('main-1', 'main-2')));
    expect(v.said()).toBe('');
    expect(v.opened('main-2')).not.toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('a second press takes the place of one still waiting; the same item again opens it again', () => {
    const v = attention();
    v.press('main-1');
    v.press('main-2');
    v.read(good(shop('main-1', 'main-2')));
    expect(v.opened('main-1')).toBeNull();
    expect(v.opened('main-2')).toBe(document.activeElement);
    v.opened('main-2')!.blur();
    v.press('main-2');
    v.read(good(shop('main-1', 'main-2')));
    expect(v.opened('main-2')).toBe(document.activeElement);
  });

  it('a tab left while it waits: the read that comes then opens nothing', () => {
    const v = attention();
    v.press('main-2');
    act(() => v.input.update({ tab: 'overview' }));
    v.read(good(shop('main-1', 'main-2')));
    act(() => v.input.update({ tab: 'decisions' }));
    expect(v.opened('main-2')).toBeNull();
    expect(v.said()).toBe('');
  });

  it('the workspace menu gives way to it', () => {
    const v = attention(good(shop('main-1')));
    const menu = within(v.panels.decisions).getByRole('combobox', { name: /^Workspace/ });
    fireEvent.change(menu, { target: { value: '/Users/dev/books' } });
    v.press('main-1');
    v.read(good(shop('main-1')));
    expect(v.opened('main-1')).toBe(document.activeElement);
    expect(menu).toHaveValue('');
  });
});

describe('#2250: off Overview and Attention, the Attention label and the chips follow /api/machine', () => {
  const EARLIER = NOW - 60_000;

  /** `/api/machine` as the page hands it over: each running workspace's open decisions, read at `readAt`. */
  function reading(open: Record<string, number>, readAt: number): MachineViewInput['reading'] {
    const machine = machineStatus();
    machine.workspaces = Object.entries(open).map(([name, openDecisions]) => ({
      path: `/Users/dev/${name}`,
      name,
      running: true,
      agents: [],
      repository: null,
      repositoryReason: null,
      decisionsFile: true,
      openDecisions,
      decisionsReason: null,
    })) as unknown as MachineStatus['workspaces'];
    return { machine, readAt: new Date(readAt).toISOString() };
  }

  const label = (host: ReturnType<typeof hostDouble>) => host.showTabCounts.mock.lastCall?.[0].decisions;
  const chip = (panels: { workspaces: HTMLElement }) => within(panels.workspaces).queryByText(/waiting on you$/)?.textContent ?? null;

  /** On Overview, alpha's one open decision read by both reads; then the person moves to `left`. */
  function leaveOverview(left: Partial<MachineViewInput>) {
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null },
      decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]), readAt: EARLIER, failure: null },
    });
    const input = createMachineInputStore();
    input.update({ reading: reading({ alpha: 1 }, EARLIER - 1000), shown: true, tab: 'overview' });
    const view = renderView(reads, input);
    expect(label(view.host)).toBe('1');
    act(() => { input.update(left); });
    return view;
  }

  // The decisions are read more rarely on these tabs (R4, Spec 2294) than the page reads /api/machine.
  for (const [what, left, back] of [
    ['Workspaces selected (case 3)', { tab: 'workspaces' }, {}],
    ['Machine selected (case 3)', { tab: 'machine', shown: false }, {}],
    ['Workspaces selected, the tabs out of sight and back: the browser tab in the background, or the phone\'s pane switch (cases 5, 6)', { tab: 'workspaces', shown: false }, { shown: true }],
  ] as const) {
    it(`${what}: a newer /api/machine reading gives the label and the workspace's chip`, () => {
      const { host, input, panels } = leaveOverview(left);
      expect(chip(panels)).toBe('1 waiting on you');
      // Two items were added to the file meanwhile: /api/machine has them, the last decisions read does not.
      act(() => { input.update({ ...back, reading: reading({ alpha: 3 }, NOW) }); });
      expect(label(host)).toBe('3');
      expect(chip(panels)).toBe('3 waiting on you');
    });
  }

  it('whichever read answered last gives the label, the decisions read too (Spec 2294)', () => {
    const { host, input, panels, reads } = leaveOverview({ tab: 'workspaces' });
    act(() => { input.update({ reading: reading({ alpha: 3 }, NOW) }); });
    expect(label(host)).toBe('3');
    act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')])]), readAt: NOW + 5_000, failure: null } }); });
    expect(label(host)).toBe('2');
    expect(chip(panels)).toBe('2 waiting on you');
  });

  it('the requests being answered follow /api/machine too, for a workspace with no decisions file included (Issue #2295)', () => {
    const { host, input, panels } = leaveOverview({ tab: 'workspaces' });
    const withRequests = (waiting: number, responding: number, at: number): MachineViewInput['reading'] => {
      const read = reading({ alpha: 0 }, at)!;
      Object.assign(read.machine.workspaces[0], { decisionsFile: false, openDecisions: null, openRequests: { waiting, responding } });
      return read;
    };
    act(() => { input.update({ reading: withRequests(0, 1, NOW) }); });
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: null, stuck: null, responding: '1 responding' });
    expect(within(panels.workspaces).getByText('1 responding')).toBeInTheDocument();
    expect(chip(panels)).toBeNull();
    act(() => { input.update({ reading: withRequests(1, 0, NOW + 1000) }); });
    expect(host.showTabCounts).toHaveBeenLastCalledWith({ decisions: '1', stuck: null, responding: null });
    expect(chip(panels)).toBe('1 waiting on you');
  });

  it('back on Overview, the label keeps /api/machine\'s count until the decisions read answers, then takes the read\'s', () => {
    const { host, input, reads } = leaveOverview({ tab: 'workspaces' });
    act(() => { input.update({ reading: reading({ alpha: 3 }, NOW) }); });
    act(() => { input.update({ tab: 'overview' }); });
    // The decisions read's answer from before the person left is older: the label does not go back to it.
    expect(label(host)).toBe('3');
    act(() => {
      reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')])]), readAt: NOW + 1000, failure: null } });
    });
    expect(label(host)).toBe('2');
  });

  it('while the decisions read runs and has answered, an /api/machine answer landing after it does not override it', () => {
    const { host, input, reads } = leaveOverview({});
    // A ruling's re-read: one item left open. An /api/machine read begun before the ruling lands after it.
    act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1', { currentRuling: 'approve' })])]), readAt: NOW, failure: null } }); });
    expect(label(host)).toBeNull();
    act(() => { input.update({ reading: reading({ alpha: 1 }, NOW + 500) }); });
    expect(label(host)).toBeNull();
  });

  it('the coordinator question, which /api/machine does not carry, is added to its sum from the last decisions read (Spec 2388)', () => {
    const reads = fakeReads({
      agents: { data: agentsReport([workspace('alpha')]), readAt: NOW, failure: null },
      decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])], { coordinatorQuestion: coordinatorQuestion() }), readAt: EARLIER, failure: null },
    });
    const input = createMachineInputStore();
    input.update({ reading: reading({ alpha: 1 }, EARLIER - 1000), shown: true, tab: 'overview' });
    const { host } = renderView(reads, input);
    expect(label(host)).toBe('2');
    act(() => { input.update({ tab: 'workspaces' }); });
    act(() => { input.update({ reading: reading({ alpha: 3 }, NOW) }); });
    expect(label(host)).toBe('4');
    // Answered: the decisions read that follows asks it no more.
    act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])], { coordinatorQuestion: null }), readAt: NOW + 5_000, failure: null } }); });
    expect(label(host)).toBe('1');
    act(() => { input.update({ reading: reading({ alpha: 3 }, NOW + 10_000) }); });
    expect(label(host)).toBe('3');
  });

  it('a decisions read that fails after answering keeps no hold on the label: a newer /api/machine reading gives it', () => {
    const { host, input, reads } = leaveOverview({});
    act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')])]), readAt: NOW, failure: null } }); });
    expect(label(host)).toBe('1');
    // The read now fails; its last good answer stays, and /api/machine has two more items.
    act(() => { reads.set({ decisions: { ...reads.getState().decisions, failure: { kind: 'refused', reason: 'Tower answered 503', at: NOW + 1000 } } }); });
    act(() => { input.update({ reading: reading({ alpha: 3 }, NOW + 2000) }); });
    expect(label(host)).toBe('3');
    // It answers again: it gives the counts once more.
    act(() => { reads.set({ decisions: { data: decisionsReport([decisionsWorkspace('alpha', [item('main-1'), item('main-2')])]), readAt: NOW + 3000, failure: null } }); });
    expect(label(host)).toBe('2');
  });
});

describe('Spec 2093: the Machine block\'s charts', () => {
  const machineBlock = (overview: HTMLElement) => within(overview).getByRole('region', { name: 'Machine' });

  it('draws the load and memory charts first, then the machine line; each picture named by its text', () => {
    const reads = fakeReads({ usage: { data: usageReport(), readAt: NOW, failure: null } });
    const input = createMachineInputStore();
    input.update({ reading: { machine: machineStatus(), readAt: new Date(NOW).toISOString() }, shown: true });
    const { overview } = renderView(reads, input);
    const block = machineBlock(overview);
    const figures = within(block).getAllByRole('figure');
    expect(figures.map((f) => f.getAttribute('aria-labelledby') && document.getElementById(f.getAttribute('aria-labelledby')!)?.textContent))
      .toEqual(['Load · 24 h · since ' + new Date(NOW - 60 * 60_000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }), expect.stringMatching(/^Memory in use · 24 h/)]);
    const pictures = within(block).getAllByRole('img');
    expect(pictures.map((p) => p.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Load now 20\.5 of 18 CPUs; peak 20\.5 at /),
      expect.stringMatching(/^Memory in use now 30 GB of 64 GB; peak 30 GB at /),
    ]);
    // The last load is above the CPU count: its step is in the warning colour.
    const loadPicture = pictures[0];
    expect([...loadPicture.querySelectorAll('[data-tone]')].map((g) => g.getAttribute('data-tone'))).toEqual(['normal', 'warning']);
    // Charts, then the line; the line has no load or memory of its own.
    const parts = [...block.querySelectorAll('.codev-machine-charts, .codev-machine-machine')].map((el) => el.className);
    expect(parts).toEqual(['codev-machine-charts', 'codev-machine-machine']);
    expect(within(block).getByRole('list', { name: 'The machine' }).textContent).not.toMatch(/Load|Memory/);
  });

  it('says it is reading before the first answer, and why when the first read fails', () => {
    const reads = fakeReads();
    const { overview } = renderView(reads);
    expect(within(machineBlock(overview)).getByText("Reading the machine's load…")).toBeInTheDocument();
    act(() => { reads.set({ usage: { data: null, readAt: null, failure: { kind: 'refused', reason: 'Tower answered 500', at: NOW } } }); });
    expect(within(machineBlock(overview)).getByRole('alert')).toHaveTextContent("Could not read the machine's load: Tower answered 500");
    expect(within(machineBlock(overview)).queryByRole('img')).toBeNull();
  });

  it('keeps the last charts after a failed read, with their time and why', () => {
    const reads = fakeReads({ usage: { data: usageReport(), readAt: NOW - 120_000, failure: { kind: 'refused', reason: 'Tower answered 503', at: NOW } } });
    const { overview } = renderView(reads);
    expect(within(machineBlock(overview)).getAllByRole('img')).toHaveLength(2);
    expect(within(machineBlock(overview)).getByText(/^As read at .+; the latest read failed: Tower answered 503$/)).toHaveAttribute('role', 'status');
  });

  it("says the charts are not available on this Tower's version when it has no usage read, while Decisions and Workspaces work", () => {
    const base = machineReads();
    const reads = fakeReads({
      ...base.getState(),
      usage: { data: null, readAt: null, failure: { kind: 'absent', reason: "not available on this Tower's version", at: NOW } },
    });
    const { overview } = renderView(reads);
    expect(within(machineBlock(overview)).getByText("The load charts are not available on this Tower's version.")).toBeInTheDocument();
    expect(within(overview).getByRole('link', { name: 'Attention · 1 waiting' })).toBeInTheDocument();
    expect(within(overview).getByRole('table', { name: 'Workspaces' })).toBeInTheDocument();
  });

  it("replaces the load chart with Tower's reason where the OS keeps no load average", () => {
    const report = usageReport();
    report.load = {
      ...report.load,
      loadReason: 'Windows keeps no load averages',
      buckets: report.load.buckets.map((b) => ({ ...b, loadPeak: null })),
      latest: { ...report.load.latest!, load: null },
    };
    const { overview } = renderView(fakeReads({ usage: { data: report, readAt: NOW, failure: null } }));
    const block = machineBlock(overview);
    expect(within(block).getByText('Windows keeps no load averages')).toBeInTheDocument();
    expect(within(block).getAllByRole('img').map((p) => p.getAttribute('aria-label'))).toEqual([expect.stringMatching(/^Memory in use now/)]);
  });
});

describe('Spec 2093: the Harnesses block', () => {
  const OFF = 'Quota reading is turned off (tower.quotaCalls in ~/.codev/config.json)';

  function withQuota(): MachineUsageReport {
    const report = usageReport();
    const asOf = new Date(NOW - 20 * 60_000).toISOString();
    return {
      ...report,
      usage: {
        windowStart: new Date(NOW - DAY).toISOString(),
        windowEnd: new Date(NOW).toISOString(),
        rows: [],
        tokens: { state: 'unreadable', asOf: null, sources: [] },
        time: { state: 'unreadable', since: null, reason: 'not read by this build' },
        quota: [
          {
            harness: 'claude', state: 'read', reason: null, nextTryAt: null,
            accounts: [
              { label: 'owner@example.com', current: true, plan: 'Ultra', asOf, groups: [{ name: null, windows: [
                { label: '5-hour', usedPercent: 31, resetsAt: new Date(NOW + 3 * 60 * 60_000).toISOString() },
                { label: 'weekly', usedPercent: 93, resetsAt: new Date(NOW + 3 * DAY).toISOString() },
              ] }] },
              { label: 'second@example.com', current: false, plan: 'Pro', asOf, groups: [{ name: null, windows: [
                { label: '5-hour', usedPercent: 80, resetsAt: null },
                { label: 'weekly', usedPercent: 74, resetsAt: null },
              ] }] },
            ],
          },
          { harness: 'gemini', state: 'off', reason: OFF, nextTryAt: null, accounts: [] },
        ],
      },
      usageReason: null,
    };
  }

  function rendered(report: MachineUsageReport) {
    const reads = fakeReads({ usage: { data: report, readAt: NOW, failure: null } });
    const input = createMachineInputStore();
    const machine = machineStatus();
    machine.harnesses = [
      { name: 'claude', installed: true, signedIn: true, plan: 'Ultra', reason: null, checkedAt: null, error: null },
      { name: 'codex', installed: false, signedIn: null, plan: null, reason: 'not installed', checkedAt: null, error: null },
      { name: 'gemini', installed: true, signedIn: true, plan: null, reason: 'as the Gemini consult lane last recorded it, 3 h ago', checkedAt: null, error: null },
    ];
    input.update({ reading: { machine, readAt: new Date(NOW).toISOString() }, shown: true });
    const { overview } = renderView(reads, input);
    return within(overview).getByRole('region', { name: 'Harnesses' });
  }

  it('a row per installed harness: sign-in, plan, account, each window as a bar with its share; the note under them', () => {
    const block = rendered(withQuota());
    const rows = within(block).getByRole('list', { name: 'Harnesses' });
    expect([...rows.querySelectorAll(':scope > li')].map((li) => li.getAttribute('data-harness'))).toEqual(['claude', 'gemini']);

    const claude = rows.querySelector('[data-harness="claude"]') as HTMLElement;
    expect(claude.querySelector('.codev-machine-harness__head')!.textContent).toMatch(/^Claudesigned in· Ultra· owner@example\.comas of /);
    const windows = within(claude).getByRole('list', { name: 'Claude quota' });
    expect([...windows.querySelectorAll('li')].map((li) => [li.querySelector('.codev-machine-quota__label')!.textContent, li.querySelector('.codev-machine-quota__used')!.textContent, li.getAttribute('data-tone')]))
      .toEqual([['weekly', '93%', 'warning']]);
    // #2364: Claude's 5-hour window is left out, here and in the other account's line; the weekly
    // one is a bar filled to its share.
    const fills = [...windows.querySelectorAll('.codev-machine-quota__fill')];
    expect(fills.map((f) => [f.getAttribute('width'), f.getAttribute('data-tone')])).toEqual([['93.0', 'warning']]);
    expect(claude.querySelector('.codev-machine-harness__other')!.textContent).toMatch(/^other account seen today: second@example\.com · Pro · weekly 74% · as of /);

    // Turned off: sign-in still shown, the setting named in place of the windows.
    const gemini = rows.querySelector('[data-harness="gemini"]') as HTMLElement;
    expect(gemini.textContent).toContain('signed in(as the Gemini consult lane last recorded it, 3 h ago)');
    expect(gemini.querySelector('.codev-machine-harness__note')!.textContent).toBe(OFF);
    expect(gemini.querySelectorAll('.codev-machine-quota')).toHaveLength(0);

    expect(within(block).getByText('Claude and Gemini quota come from endpoints their makers do not document.')).toBeInTheDocument();
  });

  it('#2364: a Claude reading of only a 5-hour window shows the sign-in, plan, account and time, with no bar and no note', () => {
    const report = withQuota();
    const claudeQuota = report.usage!.quota[0];
    claudeQuota.accounts = [{ ...claudeQuota.accounts[0], groups: [{ name: null, windows: [{ label: '5-hour', usedPercent: 31, resetsAt: null }] }] }];
    const claude = within(rendered(report)).getByRole('list', { name: 'Harnesses' }).querySelector('[data-harness="claude"]') as HTMLElement;
    expect(claude.querySelector('.codev-machine-harness__head')!.textContent).toMatch(/^Claudesigned in· Ultra· owner@example\.comas of /);
    expect(claude.querySelectorAll('.codev-machine-quota, .codev-machine-harness__group, .codev-machine-harness__note')).toHaveLength(0);
  });

  it('#2374: Gemini\'s 5-hour windows are left out too, and a group of only that window leaves no empty box', () => {
    const report = withQuota();
    report.usage!.quota[1] = {
      harness: 'gemini', state: 'read', reason: null, nextTryAt: null, signedInAt: new Date(NOW - 60_000).toISOString(),
      accounts: [{ label: null, current: true, plan: null, asOf: new Date(NOW - 60_000).toISOString(), groups: [
        { name: 'Gemini Models', windows: [
          { label: '5-hour', usedPercent: 10, resetsAt: new Date(NOW + 3 * 60 * 60_000).toISOString() },
          { label: 'weekly', usedPercent: 35, resetsAt: new Date(NOW + 3 * DAY).toISOString() },
        ] },
        { name: 'Claude and GPT models', windows: [{ label: '5-hour', usedPercent: 0, resetsAt: new Date(NOW + 3 * 60 * 60_000).toISOString() }] },
      ] }],
    };
    const gemini = within(rendered(report)).getByRole('list', { name: 'Harnesses' }).querySelector('[data-harness="gemini"]') as HTMLElement;
    expect([...gemini.querySelectorAll('.codev-machine-harness__group-name')].map((n) => n.textContent)).toEqual(['Gemini Models']);
    const windows = within(gemini).getByRole('list', { name: 'Gemini quota: Gemini Models' });
    expect([...windows.querySelectorAll('li')].map((li) => [li.querySelector('.codev-machine-quota__label')!.textContent, li.querySelector('.codev-machine-quota__used')!.textContent]))
      .toEqual([['weekly', '35%']]);
    expect(gemini.querySelectorAll('.codev-machine-harness__note')).toHaveLength(0);
  });

  it('a Tower that read no usage says why in each row, and still shows the sign-ins', () => {
    const block = rendered(usageReport());
    expect([...block.querySelectorAll('.codev-machine-harness__note')].map((n) => n.textContent))
      .toEqual(['quota not read by this build', 'quota not read by this build']);
    expect(block.querySelectorAll('.codev-machine-quota')).toHaveLength(0);
  });
});

describe('Issue #2061: Add and Stop on the Workspaces tab, settled by what the agents read shows', () => {
  const agents = (workspaces: Parameters<typeof agentsReport>[0]): ReadSnapshot<MachineAgentsReport> => ({ data: agentsReport(workspaces), readAt: NOW, failure: null });
  const row = (panel: HTMLElement, name: RegExp) => within(panel).getAllByRole('row').find((r) => name.test(r.textContent ?? ''))!;
  const focusedRowText = () => (document.activeElement?.getAttribute('role') === 'row' ? document.activeElement.textContent : null);

  function onWorkspacesTab(reads: ReturnType<typeof fakeReads>) {
    const input = createMachineInputStore();
    input.update({ shown: true, tab: 'workspaces' });
    return renderView(reads, input);
  }

  async function add(panel: HTMLElement, path: string) {
    act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Add a workspace' })); });
    act(() => { fireEvent.change(within(panel).getByRole('textbox', { name: "Directory on Tower's machine" }), { target: { value: path } }); });
    act(() => { fireEvent.submit(within(panel).getByRole('form', { name: 'Add a workspace' })); });
  }

  it('Add launches the path; once a read shows the workspace running, by the key Tower named, its row is open and focused, noting the adoption for the visit', async () => {
    const reads = fakeReads({ agents: agents([workspace('alpha')]) });
    const { host, input, panels } = onWorkspacesTab(reads);
    host.startWorkspace.mockResolvedValue({ success: true, adopted: true, workspacePath: '/Users/dev/fresh' } as WorkspaceLaunch);
    await add(panels.workspaces, '~/fresh');
    expect(host.startWorkspace).toHaveBeenCalledWith('~/fresh');
    await waitFor(() => expect(reads.nudge).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(panels.workspaces).queryByRole('form')).toBeNull());
    expect(within(panels.workspaces).queryByText(/Adopted/)).toBeNull();

    act(() => { reads.set({ agents: agents([workspace('alpha'), workspace('fresh', { builders: [builder('air-1')] })]) }); });
    await waitFor(() => expect(focusedRowText()).toMatch(/^fresh/));
    expect(row(panels.workspaces, /^fresh/)).toHaveAttribute('aria-expanded', 'true');
    expect(row(panels.workspaces, /^fresh/)).toHaveTextContent("Adopted: Codev's files were added to it.");

    // The visit ends with the tab, and the note with it.
    act(() => { input.update({ tab: 'overview' }); });
    act(() => { input.update({ tab: 'workspaces' }); });
    expect(within(panels.workspaces).queryByText(/Adopted/)).toBeNull();
  });

  it("a refusal says Tower's reason, keeping the form; an answer that does not name the workspace says it was added, not refused", async () => {
    const reads = fakeReads({ agents: agents([workspace('alpha')]) });
    const { host, panels } = onWorkspacesTab(reads);
    host.startWorkspace.mockRejectedValueOnce(new Error('Path does not exist: /Users/dev/nowhere'));
    await add(panels.workspaces, '/Users/dev/nowhere');
    await waitFor(() => expect(within(panels.workspaces).getByRole('alert')).toHaveTextContent('Could not add it: Path does not exist: /Users/dev/nowhere'));
    expect(within(panels.workspaces).getByRole('form')).toBeInTheDocument();
    expect(reads.nudge).not.toHaveBeenCalled();

    act(() => { fireEvent.change(within(panels.workspaces).getByRole('textbox', { name: "Directory on Tower's machine" }), { target: { value: '/Users/dev/fresh' } }); });
    act(() => { fireEvent.submit(within(panels.workspaces).getByRole('form', { name: 'Add a workspace' })); });
    await waitFor(() => expect(within(panels.workspaces).getByRole('alert')).toHaveTextContent('Tower added it, but its answer did not name it, so its row is not opened here.'));
    expect(reads.nudge).toHaveBeenCalledTimes(1);
  });

  it('a landing after Add or Stop leaves the focus where the person moved it meanwhile: the row opens, the focus stays', async () => {
    const reads = fakeReads({ agents: agents([workspace('alpha'), workspace('gamma', { running: false })]) });
    const { host, panels } = onWorkspacesTab(reads);
    const elsewhere = document.body.appendChild(document.createElement('textarea'));
    try {
      host.startWorkspace.mockResolvedValue({ success: true, workspacePath: '/Users/dev/fresh' } as WorkspaceLaunch);
      await add(panels.workspaces, '/Users/dev/fresh');
      await waitFor(() => expect(within(panels.workspaces).queryByRole('form')).toBeNull());
      // Typing in the Machine Manager's terminal when the read shows the workspace running.
      act(() => { elsewhere.focus(); });
      act(() => { reads.set({ agents: agents([workspace('alpha'), workspace('fresh', { builders: [builder('air-1')] }), workspace('gamma', { running: false })]) }); });
      await waitFor(() => expect(row(panels.workspaces, /^fresh/)).toHaveAttribute('aria-expanded', 'true'));
      expect(document.activeElement).toBe(elsewhere);

      // From alpha's row, as a keyboard user reaches its Stop (a click on it sets pointer modality instead).
      act(() => { row(panels.workspaces, /^alpha/).focus(); });
      stopAlpha(panels.workspaces);
      await waitFor(() => expect(focusedRowText()).toMatch(/^alpha/));
      // Typing in the filter when the read shows it stopped.
      const filter = within(panels.workspaces).getByRole('searchbox');
      act(() => { filter.focus(); });
      act(() => { reads.answerAgain(agents([workspace('alpha', { running: false }), workspace('fresh', { builders: [builder('air-1')] }), workspace('gamma', { running: false })])); });
      await waitFor(() => expect(row(panels.workspaces, /^Stopped workspaces/)).toHaveAttribute('aria-expanded', 'true'));
      expect(within(panels.workspaces).getByRole('button', { name: 'Start alpha' })).toBeInTheDocument();
      expect(document.activeElement).toBe(filter);
    } finally {
      elsewhere.remove();
    }
  });

  function stopAlpha(panel: HTMLElement) {
    act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Stop alpha' })); });
    act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Stop' })); });
  }

  it('Stop goes through the page, then waits for a read begun after the answer: seen stopped, its row is in the stopped group with Start, focused', async () => {
    const reads = fakeReads({ agents: agents([workspace('alpha'), workspace('gamma', { running: false })]) });
    const { host, panels } = onWorkspacesTab(reads);
    stopAlpha(panels.workspaces);
    expect(host.stopWorkspace).toHaveBeenCalledWith('/Users/dev/alpha');
    await waitFor(() => expect(reads.readAgentsAgain).toHaveBeenCalledTimes(1));
    // Until that read answers, the row is running and says it is stopping.
    expect(within(panels.workspaces).getByRole('button', { name: 'Stop alpha' })).toHaveTextContent('Stopping…');

    act(() => { reads.answerAgain(agents([workspace('alpha', { running: false }), workspace('gamma', { running: false })])); });
    await waitFor(() => expect(focusedRowText()).toMatch(/^alpha/));
    expect(row(panels.workspaces, /^Stopped workspaces/)).toHaveAttribute('aria-expanded', 'true');
    expect(within(panels.workspaces).getByRole('button', { name: 'Start alpha' })).toBeInTheDocument();
    expect(within(panels.workspaces).queryByRole('button', { name: 'Stop alpha' })).toBeNull();
  });

  it('a read that still shows it running is said on the row, which stays running', async () => {
    const reads = fakeReads({ agents: agents([workspace('alpha')]) });
    const { panels } = onWorkspacesTab(reads);
    stopAlpha(panels.workspaces);
    await waitFor(() => expect(reads.readAgentsAgain).toHaveBeenCalledTimes(1));
    act(() => { reads.answerAgain(agents([workspace('alpha')])); });
    await waitFor(() => expect(within(row(panels.workspaces, /^alpha/)).getByRole('alert')).toHaveTextContent('Tower answered the stop, but the next read still shows it running.'));
    expect(within(panels.workspaces).getByRole('button', { name: 'Stop alpha' })).toBeEnabled();
  });

  it("a refusal is said on the row, and nothing is read for it", async () => {
    const reads = fakeReads({ agents: agents([workspace('alpha')]) });
    const { host, panels } = onWorkspacesTab(reads);
    host.stopWorkspace.mockRejectedValue(new Error('Tower is still starting up. Try again shortly.'));
    stopAlpha(panels.workspaces);
    await waitFor(() => expect(within(row(panels.workspaces, /^alpha/)).getByRole('alert')).toHaveTextContent('Could not stop it: Tower is still starting up. Try again shortly.'));
    expect(reads.readAgentsAgain).not.toHaveBeenCalled();
  });
});

describe('Spec 2045 Phase 6: codevMachineManagerPane.machine', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('api/machine/agents')) {
        return new Response(JSON.stringify(agentsReport([workspace('alpha')])), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  it('is part of the one global the bundle adds, beside the Machine Manager pane\'s mount, update, towerEvent (Spec 2245), showMachineManager (Spec 2294), unmount (Issue #2376) and the notifications (Spec 2296)', () => {
    const api = createMachineManagerPaneApi();
    expect(Object.keys(api).sort()).toEqual(['machine', 'mount', 'notifications', 'showMachineManager', 'towerEvent', 'unmount', 'update']);
    expect(Object.keys(api.notifications).sort()).toEqual(['managerChanged', 'mount', 'towerEvent']);
    expect(Object.keys(api.machine).sort()).toEqual(['mount', 'nudge', 'unmount', 'update']);
  });

  it('mounts the view once, into its three panels, with a host that has what it needs, and reads the agents', async () => {
    const api = createMachineManagerPaneApi();
    const panels = { overview: document.createElement('div'), ...pagePanels() };
    document.body.append(panels.overview);
    expect(() => api.machine.mount(panels, { openIde: () => {} } as unknown as MachineViewHost)).toThrow(/lacks startWorkspace, stopWorkspace, selectTab, showTabCounts, showMachineManager, showFallback/);
    expect(() => api.machine.mount({ overview: panels.overview } as never, hostDouble())).toThrow(/panels lack decisions, workspaces/);
    expect(() => api.machine.mount(panels.overview as never, hostDouble())).toThrow(/panels lack overview, decisions, workspaces/);
    api.machine.update({ shown: true });
    act(() => { api.machine.mount(panels, hostDouble()); });
    expect(() => api.machine.mount(panels, hostDouble())).toThrow(/already mounted/);
    await waitFor(() => expect(within(panels.workspaces).getByRole('treegrid', { name: 'Workspaces' })).toBeInTheDocument());
    expect(within(panels.overview).getByRole('heading', { name: 'Workspaces · 1 running' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('./api/machine/agents');
  });

  it('refuses an update it does not understand, and takes a nudge before mounting', () => {
    const api = createMachineManagerPaneApi();
    expect(() => api.machine.update({ bogus: 1 } as never)).toThrow(/does not take bogus/);
    expect(() => api.machine.update(null as never)).toThrow(TypeError);
    expect(() => api.machine.nudge()).not.toThrow();
  });
});
