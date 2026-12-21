/**
 * Spec 2045 Phase 6: the Workspaces tree as rendered (React Aria's Tree): keyboard movement (R20),
 * every icon named (R9), the IDE icon disabled with its reason, the filter (R8c), remembered and
 * live expansion (R8b, R8d), the finished fold and the stopped group with Start (R7).
 *
 * Real Tab movement and layout are checked in a browser (Phase 9); here React Aria's key handling
 * is driven with key events.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { render, screen, cleanup, fireEvent, act, within, waitFor } from '@testing-library/react';
import type { MachineAgentsReport, MachineManagerState, MachineManagerStateName } from '@cluesmith/codev-types';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import { MachineTreeSection } from '../../src/machine/MachineTreeView.js';
import type { MachineAgentAction, MachineAgentRowRef, MachineTreeSectionProps } from '../../src/machine/MachineTreeView.js';
import { buildMachineTree, machineRowKey } from '../../src/machine/machineTree.js';
import { createExpansionMemory, MACHINE_EXPANSION_STORAGE_KEY } from '../../src/machine/machineExpansion.js';
import { dashboardBase } from '../../src/machine/targets.js';
import type { ExpansionStorage } from '../../src/machine/machineExpansion.js';
import { agentsReport, ago, architect, builder, DAY, MIN, NOW, served, workspace } from './fixtures.js';

afterEach(cleanup);

function memoryStorage(initial: Record<string, string> = {}): ExpansionStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

/** alpha: working (open by default), two architects, builders at a gate, working, idle and finished. beta: idle a day (closed). Two stopped. */
function machineReport(): MachineAgentsReport {
  return agentsReport([
    workspace('alpha', {
      architects: [architect('main', { agentState: served('working'), lastDataAt: ago(5_000) }), architect('review')],
      builders: [
        builder('aspir-2045', { agentState: served('idle'), blockedGate: 'pr', blockedSince: ago(12 * MIN), pr: { number: 2051, merged: false, draft: false } }),
        builder('air-2044', { protocolPhase: 'implement', phase: 'phase_2', planPhases: [{ id: 'phase_1', title: 'One', status: 'complete' }, { id: 'phase_2', title: 'Two', status: 'in_progress' }, { id: 'phase_3', title: 'Three', status: 'pending' }] }),
        builder('bugfix-7', { protocolPhase: 'verified', phase: 'verified', agentState: served('idle') }),
        builder('aspir-1990', { spawnedByArchitect: 'review', agentState: served('idle') }),
      ],
    }),
    workspace('beta', {
      architects: [architect('main', { agentState: served('idle', { since: ago(2 * DAY) }), lastDataAt: ago(2 * DAY) })],
    }),
    workspace('gamma', { running: false }),
    workspace('delta', { running: false }),
  ]);
}

function renderTree(overrides: Partial<MachineTreeSectionProps> = {}, report = machineReport()) {
  const storage = memoryStorage();
  const memory = createExpansionMemory(storage);
  const onOpenIde = vi.fn();
  const onStartWorkspace = vi.fn(async () => {});
  const onAddWorkspace = vi.fn(async (_path: string) => {});
  const onStopWorkspace = vi.fn(async (_path: string) => {});
  const props: MachineTreeSectionProps = {
    tree: buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW }),
    problemText: null,
    firstReadFailed: false,
    showReading: true,
    ide: report.ide,
    memory,
    onOpenIde,
    onStartWorkspace,
    onAddWorkspace,
    onStopWorkspace,
    ...overrides,
  };
  const view = render(<MachineTreeSection {...props} />);
  return { ...view, storage, memory, onOpenIde, onStartWorkspace, props };
}

function rowNamed(name: string | RegExp): HTMLElement {
  const row = screen.getAllByRole('row').find((r) => {
    const text = r.textContent ?? '';
    return typeof name === 'string' ? text.includes(name) : name.test(text);
  });
  if (!row) throw new Error(`No row with ${String(name)}`);
  return row;
}

function rowTexts(): string[] {
  return screen.getAllByRole('row').map((row) => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
}

function focusRow(row: HTMLElement) {
  act(() => { row.focus(); });
}

function press(key: string) {
  const target = document.activeElement;
  if (!target) throw new Error('Nothing has focus');
  act(() => {
    fireEvent.keyDown(target, { key });
    fireEvent.keyUp(target, { key });
  });
}

describe('Spec 2045 Phase 6: the tree as rendered', () => {
  it('is a treegrid named Workspaces (Issue #2060), with rows in R8a order (by name), open as R8b says', () => {
    renderTree();
    const tree = screen.getByRole('treegrid', { name: 'Workspaces' });
    expect(tree).toBeInTheDocument();
    const texts = rowTexts();
    // alpha is open (an agent works); beta (idle 2 days) is closed and says so; the stopped group is closed.
    expect(texts[0]).toMatch(/^alpha2 architects · 4 builders/);
    expect(texts.some((t) => t.startsWith('main') && t.includes('Working'))).toBe(true);
    expect(texts.some((t) => t.includes('aspir-2045'))).toBe(true);
    expect(texts.find((t) => t.startsWith('beta'))).toMatch(/1 architect · no builders · idle 2 d/);
    expect(texts.at(-1)).toBe('Stopped workspaces · 2');
    expect(texts.some((t) => t.startsWith('gamma'))).toBe(false);
  });

  it('shows the builder row facts: phase with progress, gate chip, PR chip; the state as the glyph\'s name', () => {
    renderTree();
    const gated = rowNamed('aspir-2045');
    expect(within(gated).getByText('at pr gate · 12 min')).toBeInTheDocument();
    expect(within(gated).getByText('PR #2051')).toBeInTheDocument();
    expect(within(gated).getByRole('img', { name: /^Idle/ })).toBeInTheDocument();
    expect(gated.textContent).not.toMatch(/Idle/);
    const working = rowNamed('air-2044');
    expect(within(working).getByText('implement 2 of 3')).toBeInTheDocument();
    expect(within(working).getByRole('img', { name: /^Working/ })).toBeInTheDocument();
  });

  it('shows an agent with only a background task running as idle, with the task in muted words (Issue #2336)', () => {
    const report = machineReport();
    report.workspaces[0].architects[1].agentState = served('idle', { backgroundWork: true });
    report.workspaces[0].builders.find((b) => b.id === 'aspir-1990')!.agentState = served('idle', { backgroundWork: true });
    renderTree({}, report);
    const row = rowNamed(/^review/);
    expect(row.querySelector('.codev-machine-state')!.textContent).toBe('Idle · background task running · 2 min');
    expect(row.querySelector('.codev-machine-state__word')!.textContent).toBe('Idle');
    const builderRow = rowNamed('aspir-1990');
    expect(within(builderRow).getByRole('img', { name: /^Idle/ })).toBeInTheDocument();
    expect(within(builderRow).getByText('background task running')).toHaveClass('codev-machine-muted');
    expect(screen.getAllByText('background task running')).toHaveLength(1); // that builder's alone
  });

  it('prints what an architect that has yet to start waits for, with no glyph and no state word (Spec 2178)', () => {
    const report = machineReport();
    report.workspaces[0].architectsNotStarted = [{ name: 'design', words: 'held until codex is signed in, on profile codex' }];
    renderTree({}, report);
    const row = rowNamed(/^design/);
    expect(row.textContent).toContain('held until codex is signed in, on profile codex');
    expect(row.textContent).not.toMatch(/Stopped|Exited|Idle|Working/);
    expect(row.querySelector('.codev-machine-glyph')).toBeNull();
  });

  it('folds finished builders into "N finished builders", which opens in place', () => {
    renderTree();
    expect(rowTexts().some((t) => t.includes('bugfix-7'))).toBe(false);
    const fold = rowNamed('1 finished builder');
    act(() => { fireEvent.click(within(fold).getByRole('button')); });
    expect(rowTexts().some((t) => t.includes('bugfix-7'))).toBe(true);
  });

  it('gives every icon an accessible name, Dashboard then IDE, with the builder\'s worktree as the IDE folder', () => {
    const { onOpenIde } = renderTree();
    for (const row of screen.getAllByRole('row')) {
      const icons = row.querySelectorAll('.codev-machine-icon');
      if (icons.length === 0) continue;
      expect(icons).toHaveLength(2);
      expect(icons[0].tagName).toBe('A');
      expect(icons[0].getAttribute('aria-label')).toMatch(/^Open .*(dashboard|Decisions tab)/);
      expect(icons[0].getAttribute('target')).toBe('_blank');
      expect(icons[0].getAttribute('rel')).toContain('noopener');
      expect(icons[1].getAttribute('aria-label')).toMatch(/in the Codev IDE$/);
    }
    const gated = rowNamed('aspir-2045');
    const dashboard = within(gated).getByRole('link', { name: "Open aspir-2045's terminal in the dashboard" });
    expect(dashboard.getAttribute('href')).toBe(`./workspace/${encodeWorkspacePath('/Users/dev/alpha')}/?tab=builder-aspir-2045`);
    act(() => { fireEvent.click(within(gated).getByRole('button', { name: "Open aspir-2045's worktree in the Codev IDE" })); });
    expect(onOpenIde).toHaveBeenCalledWith('/repo/.builders/aspir-2045');
  });

  it('shows the IDE icon disabled, with the reason, when the IDE server is not available', () => {
    const report = machineReport();
    report.ide = { available: false, reason: 'The Codev IDE server is not running.' };
    const { onOpenIde } = renderTree({ ide: report.ide }, report);
    const ws = rowNamed(/^alpha/);
    const ide = within(ws).getByRole('button', { name: /^Open alpha in the Codev IDE \(not available: The Codev IDE server is not running\.\)$/ });
    expect(ide).toBeDisabled();
    expect(ide.closest('[title]')?.getAttribute('title')).toBe('Not available: The Codev IDE server is not running.');
    act(() => { fireEvent.click(ide); });
    expect(onOpenIde).not.toHaveBeenCalled();
  });

  it('names a row with no live terminal after its workspace\'s dashboard', () => {
    const report = agentsReport([workspace('solo', { architects: [], builders: [builder('air-1', { spawnedByArchitect: null })] })]);
    renderTree({ ide: report.ide }, report);
    const noArchitect = rowNamed('no architect');
    expect(within(noArchitect).getByRole('link', { name: "Open solo's dashboard" })).toBeInTheDocument();
  });

  describe('keyboard (R20)', () => {
    it('moves between rows with the arrows, Home and End', () => {
      renderTree();
      const rows = screen.getAllByRole('row');
      focusRow(rows[0]);
      press('ArrowDown');
      expect(document.activeElement).toBe(screen.getAllByRole('row')[1]);
      press('End');
      expect(document.activeElement?.textContent).toMatch(/^Stopped workspaces/);
      press('Home');
      expect(document.activeElement?.textContent).toMatch(/^alpha/);
      press('ArrowUp');
      expect(document.activeElement?.textContent).toMatch(/^alpha/);
    });

    it('opens a row with Right and closes it with Left; Left on a child goes to its parent', () => {
      renderTree();
      const beta = rowNamed(/^beta/);
      expect(beta).toHaveAttribute('aria-expanded', 'false');
      focusRow(beta);
      press('ArrowRight');
      expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'true');
      press('ArrowDown');
      expect(document.activeElement?.textContent).toMatch(/^main/);
      press('ArrowLeft');
      expect(document.activeElement?.textContent).toMatch(/^beta/);
      press('ArrowLeft');
      expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'false');
    });

    it('keeps a row\'s links and buttons in the tab order, and lets Tab move into them', () => {
      renderTree();
      const ws = rowNamed(/^alpha/);
      const controls = within(ws).getAllByRole('link').concat(within(ws).getAllByRole('button').filter((b) => !b.hasAttribute('slot') && !b.classList.contains('codev-machine-chevron')));
      for (const control of controls) expect(control.tabIndex).toBeGreaterThanOrEqual(0);
      focusRow(ws);
      // React Aria leaves Tab to the browser while the row has a control after the focused element.
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      act(() => { ws.dispatchEvent(tab); });
      expect(tab.defaultPrevented).toBe(false);
    });
  });

  describe('expansion', () => {
    it('remembers what the person opens and closes, and restores it on a new tree', () => {
      const { storage, unmount } = renderTree();
      const beta = rowNamed(/^beta/);
      act(() => { fireEvent.click(within(beta).getAllByRole('button')[0]); });
      const alpha = rowNamed(/^alpha/);
      act(() => { fireEvent.click(within(alpha).getAllByRole('button')[0]); });
      const stored = JSON.parse(storage.data.get(MACHINE_EXPANSION_STORAGE_KEY) ?? '{}') as Record<string, boolean>;
      expect(stored).toEqual({ 'ws:["/Users/dev/beta"]': true, 'ws:["/Users/dev/alpha"]': false });
      unmount();
      render(
        <MachineTreeSection
          tree={buildMachineTree({ agents: machineReport(), openDecisions: new Map(), now: NOW })}
          problemText={null}
          firstReadFailed={false}
          showReading
          ide={machineReport().ide}
          memory={createExpansionMemory(storage)}
          onOpenIde={() => {}}
          onStartWorkspace={async () => {}}
          onAddWorkspace={async () => {}}
          onStopWorkspace={async () => {}}
        />,
      );
      expect(rowNamed(/^alpha/)).toHaveAttribute('aria-expanded', 'false');
      expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'true');
    });

    it('never closes an open row on a live update: alpha stops working and stays open, focus stays on its row', () => {
      const { rerender, props } = renderTree();
      const builderRow = rowNamed('air-2044');
      focusRow(builderRow);
      const idle = machineReport();
      for (const ws of idle.workspaces) {
        for (const a of ws.architects) a.agentState = served('idle');
        for (const b of ws.builders) b.agentState = served('idle');
      }
      rerender(<MachineTreeSection {...props} tree={buildMachineTree({ agents: idle, openDecisions: new Map(), now: NOW })} />);
      expect(rowNamed(/^alpha/)).toHaveAttribute('aria-expanded', 'true');
      expect(document.activeElement?.textContent).toMatch(/air-2044/);
      expect(within(rowNamed('air-2044')).getByRole('img', { name: /^Idle/ })).toBeInTheDocument();
    });
  });

  describe('filter (R8c)', () => {
    it('narrows to the match and its ancestors, opened; clearing restores the expansion', () => {
      renderTree();
      const box = screen.getByRole('searchbox');
      act(() => { fireEvent.change(box, { target: { value: '1990' } }); });
      expect(rowTexts().map((t) => t.split(' ')[0])).toEqual([
        expect.stringMatching(/^alpha/),
        expect.stringMatching(/^review/),
        expect.stringMatching(/^aspir-1990/),
      ]);
      act(() => { fireEvent.change(box, { target: { value: 'beta' } }); });
      expect(rowNamed(/^beta/)).toBeInTheDocument();
      act(() => { fireEvent.change(box, { target: { value: '' } }); });
      expect(rowNamed(/^alpha/)).toHaveAttribute('aria-expanded', 'true');
      expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'false');
    });

    it('says so in one line when nothing matches', () => {
      renderTree();
      act(() => { fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing-like-it' } }); });
      expect(screen.getByText('Nothing matches “nothing-like-it”.')).toBeInTheDocument();
      expect(screen.queryByRole('treegrid')).toBeNull();
    });

    it('does not remember what is opened or closed while filtering', () => {
      const { storage } = renderTree();
      act(() => { fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'alpha' } }); });
      act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getAllByRole('button')[0]); });
      expect(storage.data.has(MACHINE_EXPANSION_STORAGE_KEY)).toBe(false);
    });
  });

  describe('stopped workspaces (R7)', () => {
    it('start through the page, saying why beside the button when a start fails', async () => {
      const onStartWorkspace = vi.fn(async (path: string) => {
        if (path.endsWith('gamma')) throw new Error('not a codev workspace');
      });
      renderTree({ onStartWorkspace });
      act(() => { fireEvent.click(within(rowNamed('Stopped workspaces')).getByRole('button')); });
      const gamma = rowNamed(/^gamma/);
      expect(gamma.getAttribute('title') ?? gamma.querySelector('[title]')?.getAttribute('title')).toBe('/Users/dev/gamma');
      act(() => { fireEvent.click(within(gamma).getByRole('button', { name: 'Start gamma' })); });
      expect(onStartWorkspace).toHaveBeenCalledWith('/Users/dev/gamma');
      await waitFor(() => expect(within(rowNamed(/^gamma/)).getByRole('alert')).toHaveTextContent('Could not start it: not a codev workspace'));
      act(() => { fireEvent.click(within(rowNamed(/^delta/)).getByRole('button', { name: 'Start delta' })); });
      await waitFor(() => expect(within(rowNamed(/^delta/)).queryByRole('alert')).toBeNull());
    });

    it('Start and Stop are the only actions: Stop only on running workspaces\' rows, and no Restart anywhere (Issue #2061)', () => {
      renderTree();
      act(() => { fireEvent.click(within(rowNamed('Stopped workspaces')).getByRole('button')); });
      const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '');
      expect(names.filter((n) => /restart/i.test(n))).toEqual([]);
      expect(names.filter((n) => /stop/i.test(n) && !/^Start/.test(n))).toEqual(['Stop alpha', 'Stop beta']);
      for (const button of screen.getAllByRole('button', { name: /^Stop / })) {
        expect(button.closest('[data-row-key]')).toHaveClass('codev-machine-row--workspace');
      }
    });
  });

  it('says why the agents could not be read, and nothing else, when the first read failed', () => {
    renderTree({ tree: null, problemText: "Could not read the machine's agents: Tower answered 500", firstReadFailed: true });
    expect(screen.getByRole('alert')).toHaveTextContent("Could not read the machine's agents: Tower answered 500");
    expect(screen.queryByRole('treegrid')).toBeNull();
    expect(screen.queryByText("Reading the machine's agents…")).toBeNull();
  });

  it('says when no workspace is running, pointing to the Machine Manager', () => {
    const report = agentsReport([workspace('gamma', { running: false })]);
    renderTree({ ide: report.ide, tree: buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW }) }, report);
    expect(screen.getByText(/No workspace is running\. To start one, use Add above or ask the Machine Manager, or use its Start button below\./)).toBeInTheDocument();
    expect(rowNamed('Stopped workspaces · 1')).toBeInTheDocument();
  });
});

describe('Issue #2060: a visit from the Overview', () => {
  const beta = '/Users/dev/beta';

  /** The tree row holding the focus, by the key of the row drawn in it. */
  function focusedRowKey(): string | null {
    const active = document.activeElement;
    if (active?.getAttribute('role') !== 'row') return null;
    return active.querySelector<HTMLElement>('[data-row-key]')?.dataset.rowKey ?? null;
  }

  it("opens an agent's ancestors for the visit, brings its row into view with the focus, and remembers nothing", async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const key = machineRowKey.architect(beta, 'main');
    const { storage, rerender, props } = renderTree({ reveal: { key, seq: 1 } });
    expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(focusedRowKey()).toBe(key));
    expect(scroll.mock.contexts).toContain(document.activeElement);
    expect(storage.data.has(MACHINE_EXPANSION_STORAGE_KEY)).toBe(false);
    // The visit ends when the person leaves the tab: beta is closed again, as it was.
    rerender(<MachineTreeSection {...props} reveal={null} />);
    expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'false');
    scroll.mockRestore();
  });

  it('opens a workspace for a visit to its row, and the stopped group for a visit to it', async () => {
    const { rerender, props } = renderTree({ reveal: { key: machineRowKey.workspace(beta), seq: 1 } });
    expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(focusedRowKey()).toBe(machineRowKey.workspace(beta)));
    rerender(<MachineTreeSection {...props} reveal={{ key: machineRowKey.stoppedGroup, seq: 2 }} />);
    expect(rowNamed('Stopped workspaces')).toHaveAttribute('aria-expanded', 'true');
    expect(rowNamed(/^gamma/)).toBeInTheDocument();
    await waitFor(() => expect(focusedRowKey()).toBe(machineRowKey.stoppedGroup));
  });

  it('clears a filter that would hide the row, and keeps one that shows it', async () => {
    const { rerender, props } = renderTree();
    const box = screen.getByRole('searchbox');
    act(() => { fireEvent.change(box, { target: { value: 'beta' } }); });
    rerender(<MachineTreeSection {...props} reveal={{ key: machineRowKey.architect(beta, 'main'), seq: 1 }} />);
    expect(box).toHaveValue('beta');
    await waitFor(() => expect(focusedRowKey()).toBe(machineRowKey.architect(beta, 'main')));
    rerender(<MachineTreeSection {...props} reveal={{ key: machineRowKey.workspace('/Users/dev/alpha'), seq: 2 }} />);
    expect(box).toHaveValue('');
    await waitFor(() => expect(focusedRowKey()).toBe(machineRowKey.workspace('/Users/dev/alpha')));
  });

  it('a row the visit opened, closed by the person, is theirs: it closes and is remembered closed', () => {
    const { storage } = renderTree({ reveal: { key: machineRowKey.workspace(beta), seq: 1 } });
    act(() => { fireEvent.click(within(rowNamed(/^beta/)).getAllByRole('button')[0]); });
    expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'false');
    expect(JSON.parse(storage.data.get(MACHINE_EXPANSION_STORAGE_KEY) ?? '{}')).toEqual({ [machineRowKey.workspace(beta)]: false });
  });

  it('shows the tab alone for a row the tree no longer has', async () => {
    renderTree({ reveal: { key: machineRowKey.workspace('/Users/dev/gone'), seq: 1 } });
    await act(async () => {});
    expect(focusedRowKey()).toBeNull();
    expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'false');
  });

  it("names the filter's placeholder with the page's noun", () => {
    renderTree();
    expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'workspace, agent or issue');
  });
});

describe('Issue #2061: Stop on a running workspace asks in its row first', () => {
  const alpha = '/Users/dev/alpha';
  const question = 'Stop alpha? Its 2 architects and 4 builders stop.';

  function ask() {
    const view = renderTree();
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })); });
    return view;
  }

  it("asks with the row's own counts, the focus on Cancel, and does nothing yet", () => {
    const { props } = ask();
    const group = within(rowNamed(/^alpha/)).getByRole('group', { name: question });
    expect(within(group).getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: 'Cancel' }));
    expect(within(rowNamed(/^alpha/)).queryByRole('button', { name: 'Stop alpha' })).toBeNull();
    expect(props.onStopWorkspace).not.toHaveBeenCalled();
  });

  it('Cancel and Escape put the row back, with the focus on its Stop; moving away puts it back too', async () => {
    const { props } = ask();
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Cancel' })); });
    expect(within(rowNamed(/^alpha/)).queryByRole('group')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })));

    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })); });
    await waitFor(() => expect(document.activeElement).toBe(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Cancel' })));
    press('Escape');
    expect(within(rowNamed(/^alpha/)).queryByRole('group')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })));

    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })); });
    act(() => { screen.getByRole('searchbox').focus(); });
    expect(within(rowNamed(/^alpha/)).queryByRole('group')).toBeNull();
    expect(props.onStopWorkspace).not.toHaveBeenCalled();
  });

  it('confirmed, it stops through the page: "Stopping…" with its buttons disabled, until the page settles it', async () => {
    let settle!: () => void;
    const onStopWorkspace = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
    renderTree({ onStopWorkspace });
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })); });
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop' })); });
    expect(onStopWorkspace).toHaveBeenCalledWith(alpha);
    const row = rowNamed(/^alpha/);
    const stop = within(row).getByRole('button', { name: 'Stop alpha' });
    expect(stop).toHaveTextContent('Stopping…');
    expect(stop).toBeDisabled();
    expect(within(row).getByRole('button', { name: /^Open alpha in the Codev IDE \(not available: The workspace is stopping\.\)$/ })).toBeDisabled();
    // The focus is on the row, not lost with the question.
    await waitFor(() => expect(document.activeElement).toBe(rowNamed(/^alpha/)));
    await act(async () => { settle(); });
    expect(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })).toHaveTextContent('Stop');
  });

  it("says on the row why a stop was not done, and Stop asks again", async () => {
    const onStopWorkspace = vi.fn(async () => { throw new Error('Could not stop it: Tower is still starting up. Try again shortly.'); });
    renderTree({ onStopWorkspace });
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })); });
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(within(rowNamed(/^alpha/)).getByRole('alert')).toHaveTextContent('Could not stop it: Tower is still starting up. Try again shortly.'));
    const stop = within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' });
    expect(stop).toBeEnabled();
    act(() => { fireEvent.click(stop); });
    expect(within(rowNamed(/^alpha/)).queryByRole('alert')).toBeNull();
    expect(within(rowNamed(/^alpha/)).getByRole('group', { name: question })).toBeInTheDocument();
  });

  it("a question or a refusal does not outlive its workspace's run: stopped some other way and started again, the row asks and says nothing", async () => {
    const treeOf = (alphaRunning: boolean) => {
      const report = machineReport();
      report.workspaces = report.workspaces.map((ws) => (ws.name === 'alpha' && !alphaRunning ? { ...ws, running: false, architects: [], builders: [] } : ws));
      return buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW });
    };
    const onStopWorkspace = vi.fn(async () => { throw new Error('Could not stop it: busy'); });
    const { rerender, props } = renderTree({ onStopWorkspace });
    // alpha's stop was refused; beta asks.
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop alpha' })); });
    act(() => { fireEvent.click(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(within(rowNamed(/^alpha/)).getByRole('alert')).toHaveTextContent('Could not stop it: busy'));
    act(() => { fireEvent.click(within(rowNamed(/^beta/)).getByRole('button', { name: 'Stop beta' })); });
    expect(within(rowNamed(/^beta/)).getByRole('group', { name: /^Stop beta\?/ })).toBeInTheDocument();

    const withoutBoth = treeOf(false);
    withoutBoth.running = withoutBoth.running.filter((ws) => ws.name !== 'beta');
    rerender(<MachineTreeSection {...props} tree={withoutBoth} />);
    rerender(<MachineTreeSection {...props} tree={treeOf(true)} />);
    expect(within(rowNamed(/^alpha/)).queryByRole('alert')).toBeNull();
    expect(within(rowNamed(/^beta/)).queryByRole('group')).toBeNull();
    expect(within(rowNamed(/^beta/)).getByRole('button', { name: 'Stop beta' })).toBeInTheDocument();
  });
});

describe("Issue #2061: Add in the Workspaces tab's header", () => {
  const addButton = () => screen.getByRole('button', { name: 'Add a workspace' });
  const form = () => screen.getByRole('form', { name: 'Add a workspace' });
  const field = () => screen.getByRole('textbox', { name: "Directory on Tower's machine" });

  it('opens a form in place, the focus in its field, with the two lines under it; Escape closes it and the focus returns to Add', () => {
    renderTree();
    act(() => { fireEvent.click(addButton()); });
    expect(document.activeElement).toBe(field());
    expect(field()).toHaveAccessibleDescription("A directory without codev/ is adopted: Codev's files are added to it. To clone a repository first, ask the Machine Manager.");
    expect(within(form()).getByRole('button', { name: 'Add' })).toBeDisabled();
    press('Escape');
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.activeElement).toBe(addButton());
  });

  it('Cancel closes it, the focus back on Add', () => {
    renderTree();
    act(() => { fireEvent.click(addButton()); });
    act(() => { fireEvent.click(within(form()).getByRole('button', { name: 'Cancel' })); });
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.activeElement).toBe(addButton());
  });

  it("a refusal keeps the form and the path, and says Tower's reason", async () => {
    // The view words the refusal ("Could not add it: …"); the form says what it was given.
    const onAddWorkspace = vi.fn(async () => { throw new Error('Could not add it: Path does not exist: /nowhere'); });
    renderTree({ onAddWorkspace });
    act(() => { fireEvent.click(addButton()); });
    act(() => { fireEvent.change(field(), { target: { value: '  /nowhere ' } }); });
    act(() => { fireEvent.submit(form()); });
    expect(onAddWorkspace).toHaveBeenCalledWith('/nowhere');
    await waitFor(() => expect(within(form()).getByRole('alert')).toHaveTextContent('Could not add it: Path does not exist: /nowhere'));
    expect(field()).toHaveValue('  /nowhere ');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(field());
  });

  it('while adding, says so and cannot be closed; added, the form closes and the focus returns to Add', async () => {
    let settle!: () => void;
    const onAddWorkspace = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
    renderTree({ onAddWorkspace });
    act(() => { fireEvent.click(addButton()); });
    act(() => { fireEvent.change(field(), { target: { value: '/Users/dev/new' } }); });
    act(() => { fireEvent.submit(form()); });
    expect(within(form()).getByRole('button', { name: /Adding…/ })).toBeInTheDocument();
    expect(within(form()).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    press('Escape');
    expect(screen.getByRole('form')).toBeInTheDocument();
    await act(async () => { settle(); });
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.activeElement).toBe(addButton());
  });

  it("notes on the added row, for the visit, that its directory was adopted", () => {
    renderTree({ adoptedKey: machineRowKey.workspace('/Users/dev/beta') });
    expect(rowNamed(/^beta/)).toHaveTextContent("Adopted: Codev's files were added to it.");
    expect(rowNamed(/^alpha/)).not.toHaveTextContent('Adopted');
  });
});

describe("Issue #2376: the Machine Manager's row, first in the tree, where the host gives it", () => {
  const HREF = 'https://tower.example/t/tower-a/?pane=manager';

  function manager(state: MachineManagerStateName): MachineManagerState {
    const live = state === 'starting' || state === 'running' || state === 'not-ready';
    return {
      state,
      harness: 'claude',
      reason: live ? null : 'a reason',
      readinessKnown: true,
      address: 'manager',
      since: '2026-12-02T00:00:00.000Z',
      terminalId: live ? 'term-1' : null,
    };
  }

  const managerRow = () => screen.queryAllByRole('row').find((row) => row.querySelector('.codev-machine-row--machine-manager') !== null) ?? null;

  it('is the first row, above every workspace: its name and the terminal icon, each opening its page in another tab', () => {
    renderTree({ machineManager: { state: manager('running'), href: HREF } });
    const row = managerRow()!;
    expect(screen.getAllByRole('row')[0]).toBe(row);
    expect(rowTexts()[0]).toBe('Machine Manager');
    expect(rowTexts()[1]).toMatch(/^alpha/);
    const links = within(row).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('aria-label') ?? link.textContent)).toEqual(['Machine Manager', "Open the Machine Manager's terminal"]);
    for (const link of links) {
      expect(link).toHaveAttribute('href', HREF);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener');
    }
  });

  it('has no Start, Stop or editor icon, in any state', () => {
    for (const state of ['running', 'stopped', 'failed', 'off'] as const) {
      renderTree({ machineManager: { state: manager(state), href: HREF } });
      expect(within(managerRow()!).queryAllByRole('button')).toEqual([]);
      cleanup();
    }
  });

  it.each([
    ['starting', 'Machine ManagerStarting'],
    ['not-ready', 'Machine ManagerNot ready'],
    ['not-signed-in', 'Machine ManagerNot started'],
    ['stopped', 'Machine ManagerStopped'],
    ['off', 'Machine ManagerOff'],
    ['failed', 'Machine ManagerFailed'],
    ['running', 'Machine Manager'],
  ] as const)('%s: says "%s", in the words its pane uses', (state, text) => {
    renderTree({ machineManager: { state: manager(state), href: HREF } });
    expect(managerRow()!.textContent).toBe(text);
  });

  it('before its state is read, is its name alone', () => {
    renderTree({ machineManager: { state: null, href: HREF } });
    expect(managerRow()!.textContent).toBe('Machine Manager');
  });

  it('absent or null, there is no row, and the texts name the Machine Manager with no link', () => {
    const report = agentsReport([workspace('gamma', { running: false })]);
    for (const machineManager of [undefined, null]) {
      renderTree({ machineManager, ide: report.ide, tree: buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW }) }, report);
      expect(managerRow()).toBeNull();
      expect(screen.queryByText('Machine Manager')).toBeNull();
      expect(screen.getByText(/No workspace is running\./).querySelector('a')).toBeNull();
      act(() => { fireEvent.click(screen.getByRole('button', { name: 'Add a workspace' })); });
      expect(screen.getByText(/To clone a repository first/)).toHaveTextContent('To clone a repository first, ask the Machine Manager.');
      expect(screen.getByText(/To clone a repository first/).querySelector('a')).toBeNull();
      cleanup();
    }
  });

  it('given, the line when no workspace is running and the Add form\'s hint link to its page', () => {
    const report = agentsReport([workspace('gamma', { running: false })]);
    renderTree({ machineManager: { state: manager('running'), href: HREF }, ide: report.ide, tree: buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW }) }, report);
    const empty = screen.getByText(/No workspace is running\./);
    expect(empty).toHaveTextContent('No workspace is running. To start one, use Add above or ask the Machine Manager, or use its Start button below.');
    expect(within(empty).getByRole('link', { name: 'the Machine Manager' })).toHaveAttribute('href', HREF);
    expect(rowTexts()).toEqual(['Machine Manager', 'Stopped workspaces · 1']);
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Add a workspace' })); });
    const hint = screen.getByText(/To clone a repository first/);
    expect(within(hint).getByRole('link', { name: 'the Machine Manager' })).toHaveAttribute('target', '_blank');
    expect(within(hint).getByRole('link', { name: 'the Machine Manager' })).toHaveAttribute('href', HREF);
  });

  it('is there before the agents are read, and when their first read failed: the way to the Machine Manager', () => {
    renderTree({ tree: null, machineManager: { state: manager('failed'), href: HREF } });
    expect(screen.getByText("Reading the machine's agents…")).toBeInTheDocument();
    expect(rowTexts()).toEqual(['Machine ManagerFailed']);
    cleanup();
    renderTree({ tree: null, problemText: "Could not read the machine's agents: Tower answered 500", firstReadFailed: true, machineManager: { state: null, href: HREF } });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(rowTexts()).toEqual(['Machine Manager']);
  });

  describe('the filter finds it by name', () => {
    const type = (value: string) => act(() => { fireEvent.change(screen.getByRole('searchbox'), { target: { value } }); });

    it('kept by its name, alone or with the workspaces that match too, case-blind', () => {
      renderTree({ machineManager: { state: manager('running'), href: HREF } });
      type('  MANAGER ');
      expect(rowTexts()).toEqual(['Machine Manager']);
      expect(screen.queryByText(/Nothing matches/)).toBeNull();
      type('a');
      expect(rowTexts()[0]).toBe('Machine Manager');
      expect(rowTexts()[1]).toMatch(/^alpha/);
    });

    it('dropped by a query that is not in its name; with nothing else matching, one line says so', () => {
      renderTree({ machineManager: { state: manager('running'), href: HREF } });
      type('beta');
      expect(managerRow()).toBeNull();
      expect(rowNamed(/^beta/)).toBeInTheDocument();
      type('nothing-like-it');
      expect(screen.getByText('Nothing matches “nothing-like-it”.')).toBeInTheDocument();
      expect(screen.queryByRole('treegrid')).toBeNull();
      type('');
      expect(rowTexts()[0]).toBe('Machine Manager');
    });
  });

  it('Home and the arrows reach it as any row', () => {
    renderTree({ machineManager: { state: manager('running'), href: HREF } });
    focusRow(rowNamed(/^alpha/));
    press('ArrowUp');
    expect(document.activeElement).toBe(managerRow());
    press('ArrowDown');
    expect(document.activeElement).toBe(rowNamed(/^alpha/));
    press('Home');
    expect(document.activeElement).toBe(managerRow());
  });
});

describe('Issue #2344: for a host that embeds these views', () => {
  const ALPHA = '/Users/dev/alpha';
  const BETA = '/Users/dev/beta';
  const ELSEWHERE = 'https://elsewhere.example/w/alpha/';
  const buttonNames = () => screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '');
  const openStopped = () => act(() => { fireEvent.click(within(rowNamed('Stopped workspaces')).getByRole('button')); });
  const hrefs = () => [...document.querySelectorAll('.codev-machine-tree a[href]')].map((a) => a.getAttribute('href') ?? '');
  /** Only gamma, stopped: the line that says no workspace is running. */
  function noneRunning(overrides: Partial<MachineTreeSectionProps>) {
    const report = agentsReport([workspace('gamma', { running: false })]);
    renderTree({ ...overrides, ide: report.ide, tree: buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW }) }, report);
    return screen.getByText(/No workspace is running\./);
  }

  describe('Start, Stop and Add are each optional alone', () => {
    it('without onStartWorkspace, a stopped row has no Start, and the line does not point to one; Stop and Add stay', () => {
      renderTree({ onStartWorkspace: undefined });
      openStopped();
      expect(within(rowNamed(/^gamma/)).queryByRole('button')).toBeNull();
      expect(buttonNames().filter((n) => /^Start/.test(n))).toEqual([]);
      expect(buttonNames().filter((n) => /^Stop /.test(n))).toEqual(['Stop alpha', 'Stop beta']);
      expect(screen.getByRole('button', { name: 'Add a workspace' })).toBeInTheDocument();
      cleanup();
      expect(noneRunning({ onStartWorkspace: undefined })).toHaveTextContent('No workspace is running. To start one, use Add above or ask the Machine Manager.');
    });

    it('without onStopWorkspace, a running row has no Stop and asks nothing, keeping its icons; Start and Add stay', () => {
      renderTree({ onStopWorkspace: undefined });
      openStopped();
      expect(buttonNames().filter((n) => /^Stop/.test(n))).toEqual([]);
      expect(document.querySelector('.codev-machine-stop')).toBeNull();
      expect(within(rowNamed(/^alpha/)).getByRole('link', { name: "Open alpha's dashboard" })).toBeInTheDocument();
      expect(within(rowNamed(/^alpha/)).getByRole('button', { name: 'Open alpha in the Codev IDE' })).toBeInTheDocument();
      expect(buttonNames().filter((n) => /^Start/.test(n)).sort()).toEqual(['Start delta', 'Start gamma']);
      expect(screen.getByRole('button', { name: 'Add a workspace' })).toBeInTheDocument();
    });

    it('without onAddWorkspace, no Add button and no Add form, and the line does not point to Add; Start and Stop stay', () => {
      renderTree({ onAddWorkspace: undefined });
      openStopped();
      expect(screen.queryByRole('button', { name: 'Add a workspace' })).toBeNull();
      expect(screen.queryByRole('form', { name: 'Add a workspace' })).toBeNull();
      expect(buttonNames().filter((n) => /^Stop /.test(n))).toEqual(['Stop alpha', 'Stop beta']);
      expect(buttonNames().filter((n) => /^Start/.test(n)).sort()).toEqual(['Start delta', 'Start gamma']);
      cleanup();
      expect(noneRunning({ onAddWorkspace: undefined })).toHaveTextContent('No workspace is running. To start one, ask the Machine Manager, or use its Start button below.');
    });

    it('with none of the three, the tree only shows: no act anywhere, and the line names the Machine Manager alone', () => {
      renderTree({ onStartWorkspace: undefined, onStopWorkspace: undefined, onAddWorkspace: undefined });
      openStopped();
      expect(buttonNames().filter((n) => /^(Start|Stop|Add)/.test(n))).toEqual([]);
      cleanup();
      expect(noneRunning({ onStartWorkspace: undefined, onStopWorkspace: undefined, onAddWorkspace: undefined }))
        .toHaveTextContent('No workspace is running. To start one, ask the Machine Manager.');
    });
  });

  it('workspaceBase moves every dashboard link of that workspace, and only of it: its name, architects, builders and terminal icons', () => {
    renderTree();
    const before = hrefs();
    // Absent, every link is on the workspace's default base.
    expect(before.every((href) => href.startsWith(dashboardBase(ALPHA)) || href.startsWith(dashboardBase(BETA)))).toBe(true);
    expect(before.filter((href) => href.startsWith(dashboardBase(BETA)))).toHaveLength(2);
    cleanup();

    const workspaceBase = vi.fn((path: string) => (path === ALPHA ? ELSEWHERE : dashboardBase(path)));
    renderTree({ workspaceBase });
    const moved = before.map((href) => (href.startsWith(dashboardBase(ALPHA)) ? ELSEWHERE + href.slice(dashboardBase(ALPHA).length) : href));
    expect(hrefs()).toEqual(moved);
    expect(within(rowNamed(/^alpha/)).getByRole('link', { name: "Open alpha's dashboard" })).toHaveAttribute('href', ELSEWHERE);
    expect(screen.getByRole('link', { name: "Open aspir-2045's terminal in the dashboard" })).toHaveAttribute('href', `${ELSEWHERE}?tab=builder-aspir-2045`);
    expect(screen.getByRole('link', { name: 'aspir-2045' })).toHaveAttribute('href', `${ELSEWHERE}?tab=builder-aspir-2045`);
    expect(within(rowNamed(/^beta/)).getByRole('link', { name: "Open beta's dashboard" })).toHaveAttribute('href', dashboardBase(BETA));
    expect(new Set(workspaceBase.mock.calls.map(([path]) => path))).toEqual(new Set([ALPHA, BETA]));
  });

  it("ideFor gives each workspace its own IDE availability, its architects and builders following it, over the view's one ide", () => {
    const ideFor = vi.fn((path: string) => (path === ALPHA ? { available: false, reason: 'Not on this host.' } : null));
    const { onOpenIde } = renderTree({ ide: { available: true, reason: null }, ideFor });
    const off = (target: string) => `${target} (not available: Not on this host.)`;
    expect(within(rowNamed(/^alpha/)).getByRole('button', { name: off('Open alpha in the Codev IDE') })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: off('Open alpha in the Codev IDE') })).toHaveLength(3);
    expect(screen.getByRole('button', { name: off("Open aspir-2045's worktree in the Codev IDE") })).toBeDisabled();
    // beta: the host knows nothing of it yet.
    const beta = within(rowNamed(/^beta/)).getByRole('button', { name: /^Open beta in the Codev IDE/ });
    expect(beta).toBeDisabled();
    expect(beta.closest('[title]')).toHaveAttribute('title', 'Not available: Whether the Codev IDE is available is not known yet.');
    act(() => { fireEvent.click(beta); });
    expect(onOpenIde).not.toHaveBeenCalled();
    cleanup();

    // A workspace the host says has it opens there.
    const opened = renderTree({ ide: null, ideFor: (path) => (path === BETA ? { available: true, reason: null } : null) });
    act(() => { fireEvent.click(within(rowNamed(/^beta/)).getByRole('button', { name: 'Open beta in the Codev IDE' })); });
    expect(opened.onOpenIde).toHaveBeenCalledWith(BETA);
  });
});

describe("Spec 2458: the builder's estimate in its row", () => {
  function reportWith(estimates: Record<string, number | null>): MachineAgentsReport {
    const planPhases = [{ id: 'phase_1', title: 'One', status: 'complete' }, { id: 'phase_2', title: 'Two', status: 'in_progress' }, { id: 'phase_3', title: 'Three', status: 'pending' }];
    return agentsReport([
      workspace('alpha', {
        architects: [architect('main', { agentState: served('working'), lastDataAt: ago(5_000) })],
        builders: Object.entries(estimates).map(([id, estimate]) => builder(id, { protocolPhase: 'implement', phase: 'phase_2', planPhases, estimate, progress: 55 })),
      }),
    ]);
  }

  /** The phase's own span: the muted, unbreakable one that holds the phase text. */
  function phaseSpan(row: HTMLElement): HTMLElement {
    const span = Array.from(row.querySelectorAll<HTMLElement>('.codev-machine-row__facts > .codev-machine-nowrap'))
      .find((el) => (el.textContent ?? '').startsWith('implement 2 of 3'));
    if (!span) throw new Error('no phase span');
    return span;
  }

  it('shows the figure after the phase, inside the phase\'s own unbreakable span, read as the builder\'s estimate', () => {
    renderTree({}, reportWith({ 'aspir-1': 40 }));
    const span = phaseSpan(rowNamed('aspir-1'));
    expect(span).toHaveClass('codev-machine-muted', 'codev-machine-nowrap');
    expect(span.textContent).toBe("implement 2 of 3 · builder's estimate 40%");
    const hidden = span.querySelector('.codev-machine-visually-hidden');
    expect(hidden?.textContent).toBe("builder's estimate ");
    // What is drawn: the phase, the row's separator and the figure.
    expect((span.textContent ?? '').replace(hidden?.textContent ?? '', '')).toBe('implement 2 of 3 · 40%');
  });

  it('shows 100% at 100, and 0% when the builder said 0', () => {
    renderTree({}, reportWith({ 'aspir-1': 100, 'aspir-2': 0 }));
    expect(phaseSpan(rowNamed('aspir-1')).textContent).toBe("implement 2 of 3 · builder's estimate 100%");
    expect(phaseSpan(rowNamed('aspir-2')).textContent).toBe("implement 2 of 3 · builder's estimate 0%");
  });

  it('shows nothing after the phase when the builder has said none, and never the computed progress', () => {
    renderTree({}, reportWith({ 'aspir-1': null }));
    const row = rowNamed('aspir-1');
    expect(phaseSpan(row).textContent).toBe('implement 2 of 3');
    expect(row.querySelector('.codev-machine-visually-hidden')).toBeNull();
    expect(row.textContent).not.toMatch(/\d+%/);
  });
});

describe("Issue #2492: a host's action and content on agent rows", () => {
  const ALPHA = { path: '/Users/dev/alpha', name: 'alpha' };
  const keys = {
    main: machineRowKey.architect(ALPHA.path, 'main'),
    review: machineRowKey.architect(ALPHA.path, 'review'),
    gated: machineRowKey.builder(ALPHA.path, 'aspir-2045'),
    finished: machineRowKey.builder(ALPHA.path, 'bugfix-7'),
    betaMain: machineRowKey.architect('/Users/dev/beta', 'main'),
  };

  /** The agent rows drawn now, by the key each carries. */
  function drawnAgentKeys(): string[] {
    return [...document.querySelectorAll<HTMLElement>('[data-row-key]')]
      .map((el) => el.dataset.rowKey ?? '')
      .filter((key) => key.startsWith('arch:') || key.startsWith('builder:'));
  }

  function rowByKey(key: string): HTMLElement {
    const marker = [...document.querySelectorAll<HTMLElement>('[data-row-key]')].find((el) => el.dataset.rowKey === key);
    const row = marker?.closest<HTMLElement>('[role="row"]');
    if (!row) throw new Error(`No row ${key}`);
    return row;
  }

  /** Content that counts its mounts and unmounts, with an input and a button to take keys and focus. */
  function probe() {
    const counts = { mounted: 0, unmounted: 0 };
    function Probe({ name }: { name: string }) {
      useEffect(() => {
        counts.mounted += 1;
        return () => { counts.unmounted += 1; };
      }, []);
      return (
        <div>
          <span>{`${name} session`}</span>
          <input aria-label={`${name} input`} />
          <button type="button">{`${name} button`}</button>
        </div>
      );
    }
    return { counts, Probe };
  }

  describe('the hooks', () => {
    it('are asked for every architect and builder row drawn, with its kind, key, workspace and read row, and for no other row', () => {
      const report = machineReport();
      const action = vi.fn((_agent: MachineAgentRowRef) => null);
      const content = vi.fn((_agent: MachineAgentRowRef) => null);
      renderTree({
        agentAction: action,
        agentContent: content,
        machineManager: { state: null, href: 'https://tower.example/manager' },
      }, report);
      const drawn = drawnAgentKeys();
      expect(drawn).toContain(keys.main);
      expect(drawn).toContain(keys.gated);
      expect(drawn).not.toContain(keys.finished); // under the closed fold
      expect(drawn).not.toContain(keys.betaMain); // under a closed workspace
      for (const spy of [action, content]) {
        const asked = new Set(spy.mock.calls.map(([agent]) => agent.key));
        expect(asked).toEqual(new Set(drawn));
      }
      const main = action.mock.calls.map(([agent]) => agent).find((agent) => agent.key === keys.main)!;
      expect(main.kind).toBe('architect');
      expect(main.workspace).toEqual(ALPHA);
      expect(main.row).toBe(report.workspaces[0].architects[0]);
      expect(main.kind === 'architect' && main.node.name).toBe('main');
      const gated = action.mock.calls.map(([agent]) => agent).find((agent) => agent.key === keys.gated)!;
      expect(gated.kind).toBe('builder');
      expect(gated.workspace).toEqual(ALPHA);
      expect(gated.row).toBe(report.workspaces[0].builders[0]);
      expect(gated.kind === 'builder' && gated.node.id).toBe('aspir-2045');
    });

    it('are asked for a finished builder once its fold is open, and for a closed workspace\'s architect once it opens', () => {
      const action = vi.fn((_agent: MachineAgentRowRef) => null);
      renderTree({ agentAction: action });
      act(() => { fireEvent.click(within(rowNamed('1 finished builder')).getByRole('button')); });
      expect(action.mock.calls.some(([agent]) => agent.key === keys.finished)).toBe(true);
      expect(action.mock.calls.some(([agent]) => agent.key === keys.betaMain)).toBe(false);
      focusRow(rowNamed(/^beta/));
      press('ArrowRight');
      expect(action.mock.calls.some(([agent]) => agent.key === keys.betaMain)).toBe(true);
    });

    it('render nothing extra when both return null', () => {
      renderTree({ agentAction: () => null, agentContent: () => null });
      expect(document.querySelector('.codev-machine-agent-action')).toBeNull();
      expect(document.querySelector('.codev-machine-agent-slot')).toBeNull();
    });
  });

  describe('the action', () => {
    function withAction(make: (agent: MachineAgentRowRef) => MachineAgentAction | null, content: ((agent: MachineAgentRowRef) => ReactNode) | undefined = undefined) {
      return renderTree({ agentAction: make, ...(content ? { agentContent: content } : {}) });
    }

    it('is a button named by its label, before the row\'s open icons, and pressing it calls the host', () => {
      const onPress = vi.fn();
      withAction((agent) => (agent.key === keys.gated ? { label: 'Open the session of aspir-2045', content: 'Session', onPress } : null));
      const row = rowByKey(keys.gated);
      const button = within(row).getByRole('button', { name: 'Open the session of aspir-2045' });
      expect(button.textContent).toBe('Session');
      const order = [...row.querySelectorAll('a, button')].map((el) => el.getAttribute('aria-label') ?? el.textContent);
      expect(order).toEqual(['aspir-2045', 'Open the session of aspir-2045', "Open aspir-2045's terminal in the dashboard", "Open aspir-2045's worktree in the Codev IDE"]);
      act(() => { fireEvent.click(button); });
      expect(onPress).toHaveBeenCalledTimes(1);
      // Only that row has one.
      expect(document.querySelectorAll('.codev-machine-agent-action')).toHaveLength(1);
    });

    it('shows its label when it gives no content of its own', () => {
      withAction((agent) => (agent.key === keys.main ? { label: 'Open', onPress: () => {} } : null));
      expect(within(rowByKey(keys.main)).getByRole('button', { name: 'Open' }).textContent).toBe('Open');
    });

    it('says aria-expanded only when given, and names the content in aria-controls only while it is open and drawn', () => {
      const states: Record<string, boolean | undefined> = { [keys.main]: undefined, [keys.review]: false, [keys.gated]: true };
      withAction(
        (agent) => (agent.key in states ? { label: `Open ${agent.key}`, onPress: () => {}, expanded: states[agent.key] } : null),
        (agent) => (agent.key === keys.gated ? <p>open content</p> : null),
      );
      const main = within(rowByKey(keys.main)).getByRole('button', { name: `Open ${keys.main}` });
      expect(main).not.toHaveAttribute('aria-expanded');
      expect(main).not.toHaveAttribute('aria-controls');
      const review = within(rowByKey(keys.review)).getByRole('button', { name: `Open ${keys.review}` });
      expect(review).toHaveAttribute('aria-expanded', 'false');
      expect(review).not.toHaveAttribute('aria-controls');
      const gated = within(rowByKey(keys.gated)).getByRole('button', { name: `Open ${keys.gated}` });
      expect(gated).toHaveAttribute('aria-expanded', 'true');
      const slot = screen.getByText('open content').closest('.codev-machine-agent-slot');
      expect(slot).not.toBeNull();
      expect(gated.getAttribute('aria-controls')).toBe(slot!.id);
      expect(rowByKey(keys.gated).contains(slot)).toBe(true);
    });

    it('names nothing in aria-controls when the host says open but gives no content', () => {
      withAction((agent) => (agent.key === keys.gated ? { label: 'Open', onPress: () => {}, expanded: true } : null));
      const button = within(rowByKey(keys.gated)).getByRole('button', { name: 'Open' });
      expect(button).toHaveAttribute('aria-expanded', 'true');
      expect(button).not.toHaveAttribute('aria-controls');
    });

    it('can be disabled', () => {
      const onPress = vi.fn();
      withAction((agent) => (agent.key === keys.gated ? { label: 'Open', onPress, isDisabled: true } : null));
      const button = within(rowByKey(keys.gated)).getByRole('button', { name: 'Open' });
      expect(button).toBeDisabled();
      act(() => { fireEvent.click(button); });
      expect(onPress).not.toHaveBeenCalled();
    });

    it('is not drawn with an empty label, and the row is named in one console.error', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        withAction((agent) => (agent.key === keys.gated ? { label: '  ', onPress: () => {} } : null));
        expect(document.querySelector('.codev-machine-agent-action')).toBeNull();
        const named = error.mock.calls.filter((args) => String(args[0]).includes(keys.gated));
        expect(named).toHaveLength(1);
        expect(error).toHaveBeenCalledTimes(1);
      } finally {
        error.mockRestore();
      }
    });
  });

  describe('the content', () => {
    function withContent(Probe: (props: { name: string }) => ReactNode, at: string = keys.main, overrides: Partial<MachineTreeSectionProps> = {}) {
      return renderTree({ agentContent: (agent) => (agent.key === at ? <Probe name="main" /> : null), ...overrides });
    }

    it('is drawn under the row\'s line, inside its own cell, adding no row or cell', () => {
      const { Probe } = probe();
      const before = (() => { const v = renderTree(); const n = [screen.getAllByRole('row').length, screen.getAllByRole('gridcell').length]; v.unmount(); return n; })();
      withContent(Probe);
      expect([screen.getAllByRole('row').length, screen.getAllByRole('gridcell').length]).toEqual(before);
      const slot = screen.getByText('main session').closest<HTMLElement>('.codev-machine-agent-slot')!;
      const line = rowByKey(keys.main).querySelector('[data-row-key]')!;
      expect(slot.parentElement).toBe(line.parentElement);
      expect(slot.previousElementSibling).toBe(line);
      expect(slot.closest('[role="gridcell"]')).toBe(line.closest('[role="gridcell"]'));
    });

    it('keeps every key typed in it: the tree neither moves, opens, closes nor jumps', () => {
      const { Probe } = probe();
      withContent(Probe);
      const input = screen.getByRole('textbox', { name: 'main input' });
      const main = rowByKey(keys.main);
      const expandedBefore = main.getAttribute('aria-expanded');
      expect(expandedBefore).toBe('true');
      act(() => { input.focus(); });
      for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' ', 'Escape', 'a', 'b']) {
        press(key);
        expect(document.activeElement).toBe(input);
        expect(rowByKey(keys.main).getAttribute('aria-expanded')).toBe(expandedBefore);
        expect(rowNamed(/^alpha/)).toHaveAttribute('aria-expanded', 'true');
      }
    });

    it("keeps the focus on a button in it when a landing after Add or Stop arrives (focusIfFree)", async () => {
      const { Probe } = probe();
      const { rerender, props } = withContent(Probe);
      const button = screen.getByRole('button', { name: 'main button' });
      act(() => { button.focus(); });
      rerender(<MachineTreeSection {...props} reveal={{ key: machineRowKey.workspace('/Users/dev/beta'), seq: 1, focusIfFree: true }} />);
      await waitFor(() => expect(rowNamed(/^beta/)).toHaveAttribute('aria-expanded', 'true'));
      expect(document.activeElement).toBe(button);
    });

    it('takes presses in it without moving the focus to the row or toggling it', () => {
      const { Probe } = probe();
      withContent(Probe);
      const text = screen.getByText('main session');
      for (const fire of [
        () => fireEvent.pointerDown(text, { pointerType: 'mouse', button: 0, pointerId: 1 }),
        () => fireEvent.mouseDown(text, { button: 0 }),
        () => fireEvent.pointerUp(text, { pointerType: 'mouse', button: 0, pointerId: 1 }),
        () => fireEvent.mouseUp(text, { button: 0 }),
        () => fireEvent.click(text, { button: 0, detail: 1 }),
        () => fireEvent.click(text, { button: 0, detail: 0 }),
      ]) act(() => { fire(); });
      expect(document.activeElement?.getAttribute('role')).not.toBe('row');
      expect(rowByKey(keys.main)).toHaveAttribute('aria-expanded', 'true');
    });

    it('keeps the focus where it lands in it, even when the tree had none', async () => {
      const { Probe } = probe();
      withContent(Probe);
      const button = screen.getByRole('button', { name: 'main button' });
      act(() => { button.focus(); });
      await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });
      expect(document.activeElement).toBe(button);
    });

    it('is not remounted by a live update that keeps the row', () => {
      const { Probe, counts } = probe();
      const { rerender, props } = withContent(Probe);
      expect(counts).toEqual({ mounted: 1, unmounted: 0 });
      for (let i = 0; i < 3; i += 1) {
        const tree = buildMachineTree({ agents: machineReport(), openDecisions: new Map(), now: NOW + i * 1000 });
        rerender(<MachineTreeSection {...props} agentContent={(agent) => (agent.key === keys.main ? <Probe name="main" /> : null)} tree={tree} />);
      }
      expect(counts).toEqual({ mounted: 1, unmounted: 0 });
    });

    it('goes when the filter hides its row, and returns when the filter is cleared', () => {
      const { Probe, counts } = probe();
      withContent(Probe, keys.gated);
      expect(counts.mounted).toBe(1);
      const search = screen.getByRole('searchbox');
      act(() => { fireEvent.change(search, { target: { value: 'air-2044' } }); });
      expect(screen.queryByText('main session')).toBeNull();
      expect(counts.unmounted).toBe(1);
      act(() => { fireEvent.change(search, { target: { value: '' } }); });
      expect(screen.getByText('main session')).toBeInTheDocument();
      expect(counts.mounted).toBe(2);
    });

    it('goes when its row\'s parent closes, and returns when it opens', () => {
      const { Probe, counts } = probe();
      withContent(Probe, keys.gated);
      const mainChevron = within(rowByKey(keys.main)).getAllByRole('button').find((b) => b.classList.contains('codev-machine-chevron'))!;
      act(() => { fireEvent.click(mainChevron); });
      expect(rowByKey(keys.main)).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText('main session')).toBeNull();
      expect(counts.unmounted).toBe(1);
      act(() => { fireEvent.click(within(rowByKey(keys.main)).getAllByRole('button').find((b) => b.classList.contains('codev-machine-chevron'))!); });
      expect(screen.getByText('main session')).toBeInTheDocument();
      expect(counts.mounted).toBe(2);
    });

    it('may come without an action', () => {
      const { Probe } = probe();
      withContent(Probe);
      expect(screen.getByText('main session')).toBeInTheDocument();
      expect(document.querySelector('.codev-machine-agent-action')).toBeNull();
    });
  });
});
