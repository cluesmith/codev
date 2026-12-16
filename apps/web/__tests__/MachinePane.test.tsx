/**
 * Spec 2225: the machine page's left pane with machine shells. No shell: the Machine Manager's pane as
 * before plus + Shell in its line. The strip with the first shell, gone with the last; its order, its
 * marks and its keys; opening, closing and their refusals; a shell that ends while chosen, here or
 * elsewhere; an unreachable shell; the Machine Manager off or failed; the read's failures; the
 * remembered entry; relative URLs under a prefix; what `mount`'s callback is told. Spec 2294: the page
 * asking for the Machine Manager.
 *
 * The shared Terminal is stubbed to record its props: its own behaviour has its own tests. The shells'
 * store is a stand-in the test drives, except where the pane is mounted through its `window` API, which
 * uses the real store over a stubbed fetch.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor, within } from '@testing-library/react';
import type { MachineManagerState, MachineManagerStateName, MachineShell } from '@cluesmith/codev-types';

const terminalProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('../src/components/Terminal.js', () => ({
  Terminal: (props: Record<string, unknown>) => {
    terminalProps.push(props);
    // Its input, as xterm draws it: what takes the cursor.
    return <div data-testid="terminal" data-ws-path={String(props.wsPath)}><textarea className="xterm-helper-textarea" /></div>;
  },
}));

import { MachinePane, NEW_SHELL_TITLE, type ChoiceStorage } from '../src/pane/MachinePane.js';
import { createMachineManagerStore, type MachineManagerStore } from '../src/pane/machineManagerStore.js';
import type { MachineShellsSnapshot, MachineShellsStore, ShellActionResult } from '../src/pane/machineShellsStore.js';
import { createManagerRequests } from '../src/pane/managerRequests.js';
import { createMachineManagerPaneApi } from '../src/pane/paneApi.js';
import { PANE_CHOICE_KEY } from '../src/pane/paneChoice.js';
import { ConversationSettingStore } from '../src/conversation/useConversationSetting.js';

/** Spec 2245: a setting store whose read never answers, so the Machine Manager's line offers no Conversation control. */
const unreadSetting = () => new ConversationSettingStore({ read: () => new Promise(() => {}), write: async (value) => value });

function machineManager(state: MachineManagerStateName, overrides: Partial<MachineManagerState> = {}): MachineManagerState {
  const live = state === 'starting' || state === 'running' || state === 'not-ready';
  return {
    state,
    harness: state === 'off' ? null : 'claude',
    reason: state === 'running' ? null : 'a reason',
    readinessKnown: true,
    address: 'manager',
    since: '2026-12-02T00:00:00.000Z',
    terminalId: live ? 'mm-term' : null,
    ...overrides,
  };
}

function shell(n: number, overrides: Partial<MachineShell> = {}): MachineShell {
  return { id: `id-${n}`, name: `Shell ${n}`, state: 'running', ...overrides };
}

interface FakeShellsStore extends MachineShellsStore {
  set(next: Partial<MachineShellsSnapshot>): void;
  open: ReturnType<typeof vi.fn> & MachineShellsStore['open'];
  close: ReturnType<typeof vi.fn> & MachineShellsStore['close'];
  read: ReturnType<typeof vi.fn> & MachineShellsStore['read'];
}

/** A shells store the test drives. By default open and close succeed as the real one does. */
function fakeShellsStore(initial: Partial<MachineShellsSnapshot> = {}): FakeShellsStore {
  let snapshot: MachineShellsSnapshot = { shells: null, error: null, ...initial };
  const listeners = new Set<() => void>();
  const store = {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(),
    stop: vi.fn(),
    read: vi.fn(),
    set(next: Partial<MachineShellsSnapshot>) {
      snapshot = { ...snapshot, ...next };
      for (const listener of listeners) listener();
    },
    open: vi.fn(),
    close: vi.fn(),
  } as unknown as FakeShellsStore;
  store.open.mockImplementation(async (): Promise<ShellActionResult<MachineShell>> => {
    const shells = snapshot.shells ?? [];
    const opened = shell(shells.length + 1);
    store.set({ shells: [...shells, opened] });
    return { ok: true, value: opened };
  });
  store.close.mockImplementation(async (id: string, _name: string, onClosed?: () => void): Promise<ShellActionResult<null>> => {
    onClosed?.();
    store.set({ shells: (snapshot.shells ?? []).filter((s) => s.id !== id) });
    return { ok: true, value: null };
  });
  return store;
}

function memoryStorage(initial: Record<string, string> = {}): ChoiceStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

interface Rendered {
  manager: MachineManagerStore;
  shells: FakeShellsStore;
  storage: ReturnType<typeof memoryStorage>;
  onShellsPresent: ReturnType<typeof vi.fn>;
}

function renderPane(options: {
  state?: MachineManagerState | null;
  shells?: Partial<MachineShellsSnapshot>;
  remembered?: string;
} = {}): Rendered {
  const manager = createMachineManagerStore();
  manager.set(options.state === undefined ? machineManager('running') : options.state);
  const shells = fakeShellsStore(options.shells);
  const storage = memoryStorage(options.remembered === undefined ? {} : { [PANE_CHOICE_KEY]: options.remembered });
  const onShellsPresent = vi.fn();
  render(<MachinePane managerStore={manager} settingStore={unreadSetting()} shellsStore={shells} storage={storage} onShellsPresent={onShellsPresent} managerRequests={createManagerRequests()} />);
  return { manager, shells, storage, onShellsPresent };
}

const tabNames = () => screen.queryAllByRole('tab').map((tab) => tab.textContent);
const selectedTab = () => screen.queryAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent ?? null;
const buttonNames = () => screen.queryAllByRole('button').map((button) => button.textContent);
const newShell = () => screen.getByRole('button', { name: '+ Shell' });
const region = () => screen.getByRole('region');

beforeEach(() => {
  terminalProps.length = 0;
  (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'pane-test-key';
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

describe('Spec 2225 — with no machine shell', () => {
  it('is the Machine Manager pane, with no strip, plus + Shell in its line', () => {
    renderPane({ shells: { shells: [] } });
    expect(region().getAttribute('aria-label')).toBe('Machine Manager');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(buttonNames()).toEqual(['+ Shell']);
    const line = region().querySelector('header')!;
    expect(line.contains(newShell())).toBe(true);
    expect(line.className).toContain('codev-mm-pane__header--shell-button');
    // The Machine Manager's terminal, as before.
    expect(screen.getByTestId('terminal').dataset.wsPath).toBe('/ws/terminal/mm-term');
  });

  it("only + Shell is added: a stopped Machine Manager keeps its Start", () => {
    renderPane({ state: machineManager('stopped'), shells: { shells: [] } });
    expect(buttonNames()).toEqual(['+ Shell', 'Start']);
  });

  it('before the list is first read it is the same', () => {
    renderPane();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(buttonNames()).toEqual(['+ Shell']);
  });

  it("+ Shell: the dashboard's control, its accessible name what is seen, its title, and no aria-label", () => {
    renderPane({ shells: { shells: [] } });
    const button = newShell();
    expect(button.className.split(' ')).toContain('work-btn');
    expect(button.title).toBe(NEW_SHELL_TITLE);
    expect(NEW_SHELL_TITLE).toBe('Open a shell on this machine');
    expect(button.hasAttribute('aria-label')).toBe(false);
  });

  it('starts reading the shells on mounting, and stops on unmounting', () => {
    const { shells } = renderPane();
    expect(shells.start).toHaveBeenCalledTimes(1);
    cleanup();
    expect(shells.stop).toHaveBeenCalledTimes(1);
  });
});

describe('Spec 2225 — the strip', () => {
  it('comes with the first shell: Machine Manager, each shell by name, then + Shell', () => {
    const { shells } = renderPane({ shells: { shells: [] } });
    act(() => { shells.set({ shells: [shell(1), shell(2)] }); });

    expect(region().getAttribute('aria-label')).toBe('Machine Manager and shells');
    const strip = screen.getByRole('tablist').parentElement!;
    expect(tabNames()).toEqual(['Machine Manager', 'Shell 1', 'Shell 2']);
    expect(strip.lastElementChild).toBe(newShell());
    // + Shell has left the Machine Manager's line.
    expect(region().querySelector('header')!.contains(newShell())).toBe(false);
    expect(screen.getAllByRole('button', { name: '+ Shell' })).toHaveLength(1);
  });

  it('the Machine Manager stays chosen when a shell appears from elsewhere', () => {
    const { shells } = renderPane({ shells: { shells: [] } });
    act(() => { shells.set({ shells: [shell(1)] }); });
    expect(selectedTab()).toBe('Machine Manager');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(screen.getAllByRole('tab')[0].id);
  });

  it('goes with the last shell, wherever it was closed, and + Shell returns to the line', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] } });
    act(() => { shells.set({ shells: [] }); });
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(region().querySelector('header')!.contains(newShell())).toBe(true);
    expect(region().getAttribute('aria-label')).toBe('Machine Manager');
    // The Machine Manager was chosen: nothing ended under its line.
    expect(screen.queryByText(/has ended/)).toBeNull();
  });

  it("does not remount the Machine Manager's terminal as it comes and goes", () => {
    const { shells } = renderPane({ shells: { shells: [] } });
    const terminal = screen.getByTestId('terminal');
    act(() => { shells.set({ shells: [shell(1)] }); });
    expect(screen.getByTestId('terminal')).toBe(terminal);
    act(() => { shells.set({ shells: [] }); });
    expect(screen.getByTestId('terminal')).toBe(terminal);
  });

  it('tells the page whether there is a machine shell, at first and as it changes', () => {
    const { shells, onShellsPresent } = renderPane({ shells: { shells: [] } });
    expect(onShellsPresent.mock.calls).toEqual([[false]]);
    act(() => { shells.set({ shells: [shell(1)] }); });
    act(() => { shells.set({ shells: [shell(1), shell(2)] }); });
    act(() => { shells.set({ shells: [] }); });
    expect(onShellsPresent.mock.calls).toEqual([[false], [true], [false]]);
  });

  it("a long name is cut with an ellipsis: the name's own class, which the stylesheet cuts", () => {
    const long = 'a-very-long-shell-name-that-would-push-the-strip-wide';
    renderPane({ shells: { shells: [shell(1, { name: long })] } });
    const name = screen.getByText(long);
    expect(name.className).toBe('codev-mm-pane__tab-name');
    const css = readFileSync(resolve(__dirname, '../src/pane/pane.css'), 'utf8');
    const rule = css.match(/\.codev-mm-pane__tab-name\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/max-width:/);
  });

  it('the entries scroll sideways and + Shell stays outside them (the stylesheet)', () => {
    const css = readFileSync(resolve(__dirname, '../src/pane/pane.css'), 'utf8');
    expect(css.match(/\.codev-mm-pane__tabs\s*\{([^}]*)\}/)?.[1]).toMatch(/overflow-x:\s*auto/);
    renderPane({ shells: { shells: [shell(1)] } });
    expect(screen.getByRole('tablist').contains(newShell())).toBe(false);
  });

  it('only the chosen terminal is mounted', async () => {
    renderPane({ shells: { shells: [shell(1), shell(2)] } });
    expect(screen.getAllByTestId('terminal').map((t) => t.dataset.wsPath)).toEqual(['/ws/terminal/mm-term']);
    fireEvent.click(screen.getByRole('tab', { name: 'Shell 2' }));
    expect(screen.getAllByTestId('terminal').map((t) => t.dataset.wsPath)).toEqual(['/ws/terminal/id-2']);
  });
});

describe("Spec 2225 — the Machine Manager's entry says its state while a shell is chosen", () => {
  it.each([
    ['starting', 'Starting'],
    ['not-ready', 'Not ready'],
    ['not-signed-in', 'Not started'],
    ['stopped', 'Stopped'],
    ['off', 'Off'],
    ['failed', 'Failed'],
  ] as const)('%s: "%s"', (state, word) => {
    renderPane({ state: machineManager(state), shells: { shells: [shell(1)] }, remembered: 'id-1' });
    expect(selectedTab()).toBe('Shell 1');
    expect(tabNames()[0]).toBe(`Machine Manager ${word}`);
  });

  it('running, or not read yet: nothing', () => {
    renderPane({ state: machineManager('running'), shells: { shells: [shell(1)] }, remembered: 'id-1' });
    expect(tabNames()[0]).toBe('Machine Manager');
    cleanup();
    renderPane({ state: null, shells: { shells: [shell(1)] }, remembered: 'id-1' });
    expect(tabNames()[0]).toBe('Machine Manager');
  });

  it('nothing while the Machine Manager is chosen: its own line says it', () => {
    renderPane({ state: machineManager('off'), shells: { shells: [shell(1)] } });
    expect(tabNames()[0]).toBe('Machine Manager');
  });

  it('machine shells work whatever state it is in: off, failed, waiting for a sign-in', async () => {
    for (const state of ['off', 'failed', 'not-signed-in'] as const) {
      const { shells } = renderPane({ state: machineManager(state), shells: { shells: [] } });
      fireEvent.click(newShell());
      await waitFor(() => expect(selectedTab()).toBe('Shell 1'));
      expect(shells.open).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('terminal').dataset.wsPath).toBe('/ws/terminal/id-1');
      cleanup();
    }
  });
});

describe('Spec 2225 — + Shell', () => {
  it('opens a shell, chooses it and puts the cursor in it', async () => {
    const { shells } = renderPane({ shells: { shells: [] } });
    fireEvent.click(newShell());

    await waitFor(() => expect(selectedTab()).toBe('Shell 1'));
    expect(shells.open).toHaveBeenCalledTimes(1);
    const props = terminalProps.at(-1)!;
    expect(props.wsPath).toBe('/ws/terminal/id-1');
    expect(props.autoFocus).toBe(true);
    // Issue #2395: image paste at the terminal's default, on, to Tower's root route.
    expect(props).not.toHaveProperty('allowImagePaste');
    expect(screen.getByRole('heading', { name: 'Shell 1' })).toBeTruthy();
    expect(buttonNames()).toContain('Close');
  });

  it('a shell chosen from the strip does not take the cursor', () => {
    renderPane({ shells: { shells: [shell(1)] } });
    fireEvent.click(screen.getByRole('tab', { name: 'Shell 1' }));
    expect(terminalProps.at(-1)!.autoFocus).toBe(false);
  });

  it('is off while a shell is being opened', async () => {
    const { shells } = renderPane({ shells: { shells: [] } });
    let answer!: (result: ShellActionResult<MachineShell>) => void;
    shells.open.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));

    fireEvent.click(newShell());
    expect((newShell() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      shells.set({ shells: [shell(1)] });
      answer({ ok: true, value: shell(1) });
    });
    expect((newShell() as HTMLButtonElement).disabled).toBe(false);
  });

  it("refused with no strip: the reason under the Machine Manager's line, and nothing listed", async () => {
    const { shells } = renderPane({ shells: { shells: [] } });
    const message = 'Tower has 100 terminals open, its limit. Close one and try again.';
    shells.open.mockResolvedValueOnce({ ok: false, message });

    fireEvent.click(newShell());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(region().querySelector('header')!.contains(alert)).toBe(true);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('refused with a strip: the reason under the strip', async () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] } });
    shells.open.mockResolvedValueOnce({ ok: false, message: 'Could not open a shell: no home directory' });

    fireEvent.click(newShell());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Could not open a shell: no home directory');
    expect(alert.parentElement).toBe(region());
    expect(alert.previousElementSibling).toBe(screen.getByRole('tablist').parentElement);
    expect(tabNames()).toEqual(['Machine Manager', 'Shell 1']);
  });
});

describe('Spec 2225 — Close', () => {
  async function chooseShell(n: number) {
    fireEvent.click(screen.getByRole('tab', { name: `Shell ${n}` }));
  }

  it('asks in the line first, the focus on Cancel', async () => {
    renderPane({ shells: { shells: [shell(1)] } });
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    const question = screen.getByRole('group', { name: 'Close Shell 1? Anything running in it ends.' });
    expect(within(question).getAllByRole('button').map((b) => b.textContent)).toEqual(['Close', 'Cancel']);
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Cancel' }));
  });

  it('Cancel puts the line back and the focus on Close', async () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] } });
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    expect(shells.close).not.toHaveBeenCalled();
  });

  it('Escape puts the line back', async () => {
    renderPane({ shells: { shells: [shell(1)] } });
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('the focus leaving the question puts the line back', async () => {
    renderPane({ shells: { shells: [shell(1)] } });
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    act(() => { screen.getByRole('tab', { name: 'Shell 1' }).focus(); });
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('Close closes it, and the entry to the left is chosen, with the focus', async () => {
    const { shells } = renderPane({ shells: { shells: [shell(1), shell(2)] } });
    await chooseShell(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(within(screen.getByRole('group')).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(tabNames()).toEqual(['Machine Manager', 'Shell 1']));
    expect(shells.close).toHaveBeenCalledWith('id-2', 'Shell 2', expect.any(Function));
    expect(selectedTab()).toBe('Shell 1');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Shell 1' }));
    expect(screen.queryByText(/has ended/)).toBeNull();
  });

  it('closing the only shell chooses the Machine Manager, with no ended line, the focus on + Shell', async () => {
    renderPane({ shells: { shells: [shell(1)] } });
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(within(screen.getByRole('group')).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
    expect(screen.queryByText(/has ended/)).toBeNull();
    expect(document.activeElement).toBe(newShell());
    expect(screen.getByTestId('terminal').dataset.wsPath).toBe('/ws/terminal/mm-term');
  });

  it('a refused close says why in the line, and the shell stays listed and chosen', async () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] } });
    shells.close.mockResolvedValueOnce({ ok: false, message: 'Could not close Shell 1: EPERM' });
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(within(screen.getByRole('group')).getByRole('button', { name: 'Close' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Could not close Shell 1: EPERM');
    expect(tabNames()).toEqual(['Machine Manager', 'Shell 1']);
    expect(selectedTab()).toBe('Shell 1');
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('while closing, Close is off', async () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] } });
    shells.close.mockReturnValueOnce(new Promise(() => {}));
    await chooseShell(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(within(screen.getByRole('group')).getByRole('button', { name: 'Close' }));
    const closing = await screen.findByRole('button', { name: 'Closing…' });
    expect((closing as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Spec 2225 — a shell that ends, or cannot be reached', () => {
  it('gone while chosen, others listed: "Shell 2 has ended." until another entry is chosen', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1), shell(2)] }, remembered: 'id-2' });
    act(() => { shells.set({ shells: [shell(1)] }); });

    expect(screen.getByText('Shell 2 has ended.')).toBeTruthy();
    expect(selectedTab()).toBeNull();
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    // The strip's one stop for Tab is the Machine Manager's entry.
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([0, -1]);

    fireEvent.click(screen.getByRole('tab', { name: 'Shell 1' }));
    expect(screen.queryByText('Shell 2 has ended.')).toBeNull();
    expect(selectedTab()).toBe('Shell 1');
  });

  it('the ended line also goes when a shell is opened', async () => {
    const { shells } = renderPane({ shells: { shells: [shell(1), shell(2)] }, remembered: 'id-2' });
    act(() => { shells.set({ shells: [shell(1)] }); });
    fireEvent.click(newShell());
    await waitFor(() => expect(screen.queryByText('Shell 2 has ended.')).toBeNull());
  });

  it('the last shell ending while chosen: the Machine Manager at once, "Shell 1 has ended." under its line', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] }, remembered: 'id-1' });
    act(() => { shells.set({ shells: [] }); });

    expect(screen.queryByRole('tablist')).toBeNull();
    const note = screen.getByText('Shell 1 has ended.');
    expect(region().querySelector('header')!.contains(note)).toBe(true);
    expect(screen.getByTestId('terminal').dataset.wsPath).toBe('/ws/terminal/mm-term');
  });

  it('…gone at a click in the pane', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] }, remembered: 'id-1' });
    act(() => { shells.set({ shells: [] }); });
    fireEvent.pointerDown(screen.getByTestId('terminal'));
    expect(screen.queryByText('Shell 1 has ended.')).toBeNull();
  });

  it('…gone at a key in the pane', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] }, remembered: 'id-1' });
    act(() => { shells.set({ shells: [] }); });
    fireEvent.keyDown(screen.getByTestId('terminal'), { key: 'a' });
    expect(screen.queryByText('Shell 1 has ended.')).toBeNull();
  });

  it('a shell whose terminal says its session is gone has the list read', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] }, remembered: 'id-1' });
    const onPermanentClose = terminalProps.at(-1)!.onPermanentClose as () => void;
    act(() => { onPermanentClose(); });
    expect(shells.read).toHaveBeenCalledTimes(1);
  });

  it('unreachable: "Shell 1: " and the reason, no control, nothing below', () => {
    const reason = 'Tower cannot reach its session process (pid 4321); end it from another shell';
    renderPane({ shells: { shells: [shell(1, { state: 'unreachable', reason })] }, remembered: 'id-1' });
    expect(screen.getByText(`Shell 1: ${reason}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.queryByTestId('terminal')).toBeNull();
  });

  it('an unreachable shell that comes back running gets its terminal', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1, { state: 'unreachable', reason: 'r' })] }, remembered: 'id-1' });
    act(() => { shells.set({ shells: [shell(1)] }); });
    expect(screen.getByTestId('terminal').dataset.wsPath).toBe('/ws/terminal/id-1');
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('a renamed shell shows its new name in the strip and its line', () => {
    const { shells } = renderPane({ shells: { shells: [shell(1)] }, remembered: 'id-1' });
    act(() => { shells.set({ shells: [shell(1, { name: 'build' })] }); });
    expect(tabNames()).toEqual(['Machine Manager', 'build']);
    expect(screen.getByRole('heading', { name: 'build' })).toBeTruthy();
  });
});

describe('Spec 2225 — the list cannot be read', () => {
  it('with a strip: "Could not read the shells: " and the reason, under it, the list kept', () => {
    renderPane({ shells: { shells: [shell(1)], error: 'Failed to fetch' } });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Could not read the shells: Failed to fetch');
    expect(alert.parentElement).toBe(region());
    expect(tabNames()).toEqual(['Machine Manager', 'Shell 1']);
  });

  it("before the first read: said under the Machine Manager's line", () => {
    renderPane({ shells: { shells: null, error: 'Failed to fetch' } });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Could not read the shells: Failed to fetch');
    expect(region().querySelector('header')!.contains(alert)).toBe(true);
  });

  it('known to have no shell: nothing more than before', () => {
    renderPane({ shells: { shells: [], error: 'Failed to fetch' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Could not read the shells/)).toBeNull();
  });
});

describe('Spec 2225 — the remembered entry', () => {
  it('a remembered shell is chosen once listed', () => {
    const { shells } = renderPane({ shells: { shells: null }, remembered: 'id-2' });
    expect(screen.queryByRole('tablist')).toBeNull();
    act(() => { shells.set({ shells: [shell(1), shell(2)] }); });
    expect(selectedTab()).toBe('Shell 2');
  });

  it('before the first list, the Machine Manager\'s line with no terminal: only the chosen one is connected', () => {
    const { shells } = renderPane({ shells: { shells: null }, remembered: 'id-2' });
    expect(screen.getByRole('status').textContent).toBe('Running (claude).');
    expect(screen.queryByTestId('terminal')).toBeNull();
    act(() => { shells.set({ shells: [shell(1), shell(2)] }); });
    expect(terminalProps.map((props) => props.wsPath)).toEqual(['/ws/terminal/id-2']);
  });

  it('remembered but not listed: the Machine Manager\'s terminal once the list says so', () => {
    const { shells } = renderPane({ shells: { shells: null }, remembered: 'id-9' });
    act(() => { shells.set({ shells: [shell(1)] }); });
    expect(screen.getByTestId('terminal').getAttribute('data-ws-path')).toBe('/ws/terminal/mm-term');
  });

  it('remembered, and the first read fails: the Machine Manager\'s terminal at once', () => {
    const { shells } = renderPane({ shells: { shells: null }, remembered: 'id-2' });
    act(() => { shells.set({ error: 'Tower is not answering' }); });
    expect(screen.getByTestId('terminal').getAttribute('data-ws-path')).toBe('/ws/terminal/mm-term');
  });

  it('one no longer listed: the Machine Manager, without a word', () => {
    const { shells } = renderPane({ shells: { shells: null }, remembered: 'id-9' });
    act(() => { shells.set({ shells: [shell(1)] }); });
    expect(selectedTab()).toBe('Machine Manager');
    expect(screen.queryByText(/has ended/)).toBeNull();
  });

  it('choosing an entry remembers it', () => {
    const { storage } = renderPane({ shells: { shells: [shell(1)] } });
    fireEvent.click(screen.getByRole('tab', { name: 'Shell 1' }));
    expect(storage.values.get(PANE_CHOICE_KEY)).toBe('id-1');
    fireEvent.click(screen.getByRole('tab', { name: 'Machine Manager' }));
    expect(storage.values.get(PANE_CHOICE_KEY)).toBe('machine-manager');
  });

  it('a remembered shell is not forgotten before the first list', () => {
    const { storage } = renderPane({ shells: { shells: null }, remembered: 'id-2' });
    expect(storage.values.get(PANE_CHOICE_KEY)).toBe('id-2');
  });

  it('a browser that refuses storage: the choice lasts for the page', () => {
    const manager = createMachineManagerStore();
    manager.set(machineManager('running'));
    const shells = fakeShellsStore({ shells: [shell(1)] });
    const refusing: ChoiceStorage = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('SecurityError'); },
    };
    render(<MachinePane managerStore={manager} settingStore={unreadSetting()} shellsStore={shells} storage={refusing} managerRequests={createManagerRequests()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Shell 1' }));
    expect(selectedTab()).toBe('Shell 1');
  });
});

describe('Spec 2225 — the strip by keyboard', () => {
  it('the arrow keys move between entries, wrapping; Home and End to the ends', () => {
    renderPane({ shells: { shells: [shell(1), shell(2)] } });
    const [manager, one, two] = screen.getAllByRole('tab');
    act(() => { manager.focus(); });

    fireEvent.keyDown(manager, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(one);
    fireEvent.keyDown(one, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(two);
    fireEvent.keyDown(two, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(manager);
    fireEvent.keyDown(manager, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(two);
    fireEvent.keyDown(two, { key: 'Home' });
    expect(document.activeElement).toBe(manager);
    fireEvent.keyDown(manager, { key: 'End' });
    expect(document.activeElement).toBe(two);
    // Moving chooses nothing: Enter or Space does, each entry being a button.
    expect(selectedTab()).toBe('Machine Manager');
    expect(two.tagName).toBe('BUTTON');
  });

  it('the chosen entry is the strip’s one stop for Tab', () => {
    renderPane({ shells: { shells: [shell(1), shell(2)] }, remembered: 'id-2' });
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([-1, -1, 0]);
  });
});

describe("Spec 2225 — window.codevMachineManagerPane, with the real shells' store", () => {
  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  it.each(['/', '/t/tower-a/'])('at %s every request is relative to the page', async (pagePath) => {
    window.history.replaceState({}, '', pagePath);
    // A fresh response per request: the pane also reads the conversation view's setting (Spec 2245).
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse(200, { shells: [shell(1)] }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createMachineManagerPaneApi();
    api.update(machineManager('running'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onShellsPresent = vi.fn();

    act(() => { api.mount(host, onShellsPresent); });

    await waitFor(() => expect(onShellsPresent).toHaveBeenLastCalledWith(true));
    expect(fetchMock).toHaveBeenCalledWith('./api/machine-shells', expect.objectContaining({ headers: { 'codev-tower-key': 'pane-test-key' } }));
    act(() => { (host.querySelectorAll('[role="tab"]')[1] as HTMLElement).click(); });
    expect(host.querySelector('[data-testid="terminal"]')?.getAttribute('data-ws-path')).toBe(`${pagePath}ws/terminal/id-1`);
    host.remove();
  });

  describe('showMachineManager (Spec 2294)', () => {
    const pointer = (fine: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: fine && query === '(pointer: fine)', addEventListener: () => {}, removeEventListener: () => {} }));

    async function mounted() {
      // jsdom lays nothing out, so it gives no element an offset parent: each is shown here.
      vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.parentElement; });
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => jsonResponse(200, { shells: [shell(1)] })));
      const api = createMachineManagerPaneApi();
      api.update(machineManager('running'));
      const host = document.createElement('div');
      document.body.appendChild(host);
      const onShellsPresent = vi.fn();
      act(() => { api.mount(host, onShellsPresent); });
      await waitFor(() => expect(onShellsPresent).toHaveBeenLastCalledWith(true));
      return { api, host };
    }

    it('chooses the Machine Manager where a shell was chosen, and puts the cursor in its terminal', async () => {
      pointer(true);
      const { api, host } = await mounted();
      const tab = (index: number) => host.querySelectorAll<HTMLElement>('[role="tab"]')[index];
      act(() => { tab(1).click(); });
      expect(host.querySelector('[data-testid="terminal"]')?.getAttribute('data-ws-path')).toContain('id-1');
      act(() => { api.showMachineManager(); });
      expect(tab(0)).toHaveAttribute('aria-selected', 'true');
      const terminal = host.querySelector('[data-testid="terminal"]')!;
      expect(terminal.getAttribute('data-ws-path')).toContain('mm-term');
      expect(document.activeElement).toBe(terminal.querySelector('textarea'));
      // Once: a shell chosen later stays chosen.
      act(() => { tab(1).click(); });
      expect(tab(1)).toHaveAttribute('aria-selected', 'true');
      // And again when asked again, the Machine Manager chosen already or not.
      act(() => { api.showMachineManager(); });
      expect(tab(0)).toHaveAttribute('aria-selected', 'true');
      (document.activeElement as HTMLElement).blur();
      act(() => { api.showMachineManager(); });
      expect(document.activeElement).toBe(host.querySelector('textarea'));
      host.remove();
    });

    it('on a touch screen the terminal does not take the cursor, which would raise the keyboard over it', async () => {
      pointer(false);
      const { api, host } = await mounted();
      act(() => { api.showMachineManager(); });
      expect(host.querySelector('textarea')).not.toBe(document.activeElement);
      host.remove();
    });
  });

  it('mount refuses a callback that is not a function', () => {
    const api = createMachineManagerPaneApi();
    expect(() => api.mount(document.createElement('div'), 'yes' as unknown as () => void)).toThrow(TypeError);
  });
});
