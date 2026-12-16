/**
 * Spec 2041 (plan phase 9): the Machine Manager pane. Each state's view and controls; the terminal's
 * socket path from `/`, `/index.html` and `/t/<tower>/`; Start through `/api/machine-manager/start`;
 * the live region; and the `window` API the landing page uses.
 *
 * Spec 2045 R16 amends 2041's controls table: Start only while the Machine Manager is stopped, off or
 * failed; no Stop or Restart in any state (they are `afx manager stop|restart`).
 *
 * The shared Terminal is stubbed to record its props: its own behaviour has its own tests.
 *
 * Spec 2245: the terminal renders through the real `AgentPane`, which gives a Machine Manager on Claude
 * Code the Conversation control once the setting is read. The Spec 2041 cases below render with the
 * setting not yet read (`settingStore()`), so the control waits and they see the header alone, as
 * before; the Spec 2245 cases read it. The conversation view itself is stubbed: its own tests are
 * Spec 2136's and 2141's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor, within } from '@testing-library/react';
import type { ConversationViewSettingValue, MachineManagerState, MachineManagerStateName } from '@cluesmith/codev-types';

const terminalProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const viewProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('../src/components/Terminal.js', () => ({
  Terminal: (props: Record<string, unknown>) => {
    terminalProps.push(props);
    return <div data-testid="terminal" data-ws-path={String(props.wsPath)} />;
  },
}));

vi.mock('../src/conversation/ConversationView.js', () => ({
  default: (props: Record<string, unknown>) => {
    viewProps.push(props);
    return <div data-testid="conversation-view" data-shown={String(props.shown)} />;
  },
}));

import { MachineManagerPane, paneSocketPath, describeMachineManager, startLabel } from '../src/pane/MachineManagerPane.js';
import { machineManagerStateWord } from '../src/pane/machineManagerWord.js';
import { createMachineManagerStore, type MachineManagerStore } from '../src/pane/machineManagerStore.js';
import { createMachineManagerPaneApi } from '../src/pane/paneApi.js';
import { ConversationSettingStore, type SettingDeps } from '../src/conversation/useConversationSetting.js';
import { SHOW_CONVERSATION, SHOW_TERMINAL } from '../src/components/ConversationControl.js';

function machineManager(state: MachineManagerStateName, overrides: Partial<MachineManagerState> = {}): MachineManagerState {
  const live = state === 'starting' || state === 'running' || state === 'not-ready';
  const reasons: Partial<Record<MachineManagerStateName, string>> = {
    'not-ready': 'it has not reached its ready prompt within 45 s of starting; run `afx manager attach` to answer it',
    off: 'turned off in ~/.codev/config.json (machineManager.enabled: false); set it to true, or remove it, to start it with Tower',
    failed: 'its command "claude" was not found on PATH',
    stopped: 'stopped on request; `afx manager start` starts it again',
    'not-signed-in': 'not signed in: run `claude auth login` on this machine, and Tower starts it within a minute',
  };
  return {
    state,
    harness: state === 'off' ? null : 'claude',
    reason: reasons[state] ?? null,
    readinessKnown: true,
    address: 'manager',
    since: '2026-12-02T00:00:00.000Z',
    terminalId: live ? 'term-1' : null,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function buttonNames(): string[] {
  return screen.queryAllByRole('button').map((button) => button.textContent ?? '');
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  terminalProps.length = 0;
  viewProps.length = 0;
  window.localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  // The key Tower injects into the page it serves, which getWebKey reads first.
  (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'pane-test-key';
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

/** The pane's setting store, reading with `read`: by default a read that has not answered yet. */
function settingStore(read: SettingDeps['read'] = () => new Promise<ConversationViewSettingValue>(() => {})) {
  const deps = { read: vi.fn(read), write: vi.fn(async (value: ConversationViewSettingValue) => value) };
  return { store: new ConversationSettingStore(deps), deps };
}

function renderPane(state: MachineManagerState | null, setting = settingStore().store): MachineManagerStore {
  const store = createMachineManagerStore();
  store.set(state);
  render(<MachineManagerPane store={store} settingStore={setting} />);
  return store;
}

describe('Spec 2041 — the terminal socket path, from the page directory', () => {
  it.each([
    ['/', '/ws/terminal/term-1'],
    ['/index.html', '/ws/terminal/term-1'],
    ['/t/tower-a/', '/t/tower-a/ws/terminal/term-1'],
    ['/t/tower-a/index.html', '/t/tower-a/ws/terminal/term-1'],
  ])('from %s it is %s', (pagePath, expected) => {
    expect(paneSocketPath(pagePath, 'term-1')).toBe(expected);
  });

  it('encodes the terminal id as one path segment', () => {
    expect(paneSocketPath('/', 'a/b c')).toBe('/ws/terminal/a%2Fb%20c');
  });

  it.each(['/', '/index.html', '/t/tower-a/', '/t/tower-a/index.html'])('the pane at %s gives its terminal that path', (pagePath) => {
    window.history.replaceState({}, '', pagePath);
    renderPane(machineManager('running'));
    expect(terminalProps.at(-1)?.wsPath).toBe(paneSocketPath(pagePath, 'term-1'));
  });
});

describe("Spec 2041 — each state's view and controls", () => {
  it.each([
    ['starting', /^Starting \(claude\)\.$/],
    ['running', /^Running \(claude\)\.$/],
    ['not-ready', /^Not ready \(claude\): it has not reached its ready prompt in the time Tower allows\. Its terminal, below, may be showing a folder-trust or sign-in prompt to answer there, or it may still be starting\.$/],
  ] as const)('%s shows the terminal and no button (Spec 2045 R16)', (state, line) => {
    renderPane(machineManager(state));
    expect(screen.getByRole('status').textContent).toMatch(line);
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(buttonNames()).toEqual([]);
  });

  it("the terminal it shows uploads a pasted image as any terminal does (Issue #2395), and needs no file opener", () => {
    renderPane(machineManager('running'));
    const props = terminalProps.at(-1)!;
    // Not passed: the terminal's default, image paste on, to Tower's root route.
    expect(props).not.toHaveProperty('allowImagePaste');
    expect(props.onFileOpen).toBeUndefined();
  });

  // Spec 2104 (F1): a first-run screen the render gate named reads as the sdk's words, with the
  // way to answer it here (its terminal, below); an unnamed one keeps the wording above.
  it.each([
    ['folder-trust', 'Not ready (claude): waiting for your answer in its terminal: Claude Code asks whether to trust this folder. Answer it in its terminal, below.'],
    ['onboarding', "Not ready (claude): waiting for your answer in its terminal: Claude Code's first-run setup asks you to choose its theme. Answer it in its terminal, below."],
    ['bypass-permissions-warning', 'Not ready (claude): waiting for your answer in its terminal: Claude Code asks you to accept its bypass-permissions warning. Answer it in its terminal, below.'],
    ['sign-in', 'Not ready (claude): waiting for you to sign in. Sign in in its terminal, below.'],
  ] as const)('not ready at the %s screen names it, with its terminal shown (Spec 2104 F1)', (firstRunScreen, line) => {
    renderPane(machineManager('not-ready', { firstRunScreen }));
    expect(screen.getByRole('status').textContent).toBe(line);
    expect(screen.getByTestId('terminal')).toBeTruthy();
  });

  it('a first-run screen this page does not know keeps the unnamed wording (Spec 2104 F1)', () => {
    renderPane(machineManager('not-ready', { firstRunScreen: 'a-screen-from-a-newer-tower' }));
    expect(screen.getByRole('status').textContent).toMatch(/^Not ready \(claude\): it has not reached its ready prompt/);
  });

  it('running whose readiness cannot be read says so, with the reason', () => {
    renderPane(machineManager('running', { readinessKnown: false, reason: 'opencode has no screen profile' }));
    expect(screen.getByRole('status').textContent).toBe('Running (claude); whether it is ready is not known: opencode has no screen profile.');
  });

  it('stopped says so, with Start, and no terminal', () => {
    renderPane(machineManager('stopped'));
    expect(screen.getByRole('status').textContent).toBe('Stopped: stopped on request; `afx manager start` starts it again.');
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(buttonNames()).toEqual(['Start']);
  });

  it('not signed in names the sign-in command, with no button: Tower starts it itself (Spec 2104 S1)', () => {
    renderPane(machineManager('not-signed-in'));
    expect(screen.getByRole('status').textContent).toBe(
      'Not started (claude): not signed in: run `claude auth login` on this machine, and Tower starts it within a minute.',
    );
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(buttonNames()).toEqual([]);
  });

  it('a Machine Manager started without a sign-in check says so and names the setting (Spec 2104 S1)', () => {
    renderPane(machineManager('running', {
      signInNotChecked: 'sign-in not checked: its command `bash` names no harness Codev knows, so Tower cannot tell '
        + 'which sign-in it needs; set `shell.machineManagerHarness` in ~/.codev/config.json to name its harness',
    }));
    expect(screen.getByText(/^Sign-in not checked:/).textContent).toBe(
      'Sign-in not checked: its command `bash` names no harness Codev knows, so Tower cannot tell which sign-in it '
        + 'needs; set `shell.machineManagerHarness` in ~/.codev/config.json to name its harness.',
    );
  });

  it('a Machine Manager whose sign-in was checked shows no such note', () => {
    renderPane(machineManager('running'));
    expect(screen.queryByText(/Sign-in not checked/)).toBeNull();
  });

  it('off says so and how to turn it on, with Start for this session', () => {
    renderPane(machineManager('off'));
    expect(screen.getByRole('status').textContent).toBe(
      'Off: turned off in ~/.codev/config.json (machineManager.enabled: false); set it to true, or remove it, to start it with Tower.',
    );
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(buttonNames()).toEqual(['Start for this session']);
  });

  it('failed gives the reason, with Start', () => {
    renderPane(machineManager('failed'));
    expect(screen.getByRole('status').textContent).toBe('Failed (claude): its command "claude" was not found on PATH.');
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(buttonNames()).toEqual(['Start']);
  });

  it('a live state with no terminal yet says it is waiting for one, with no button', () => {
    renderPane(machineManager('starting', { terminalId: null }));
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.getByText('Waiting for its terminal…')).toBeTruthy();
    expect(buttonNames()).toEqual([]);
  });

  it('Spec 2045 R16: the controls table — Start only while not running, never Stop or Restart', () => {
    const table: Record<MachineManagerStateName, string | null> = {
      starting: null,
      running: null,
      'not-ready': null,
      'not-signed-in': null,
      stopped: 'Start',
      off: 'Start for this session',
      failed: 'Start',
    };
    for (const [state, label] of Object.entries(table) as [MachineManagerStateName, string | null][]) {
      expect(startLabel(machineManager(state)), state).toBe(label);
      renderPane(machineManager(state));
      expect(buttonNames(), state).toEqual(label === null ? [] : [label]);
      cleanup();
    }
    expect(startLabel(null)).toBeNull();
  });

  it('before the first state arrives it says it is reading it, with no controls', () => {
    renderPane(null);
    expect(screen.getByRole('status').textContent).toBe("Reading the Machine Manager's state…");
    expect(buttonNames()).toEqual([]);
    expect(screen.queryByTestId('terminal')).toBeNull();
  });

  it('a reason that already ends a sentence gets no second full stop', () => {
    expect(describeMachineManager(machineManager('failed', { reason: 'it exited.' }))).toBe('Failed (claude): it exited.');
  });
});

describe('Spec 2041 — the controls', () => {
  it('Start posts to the relative action route with the key, and shows the state it answers with', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { action: 'start', changed: true, machineManager: machineManager('starting') }));
    renderPane(machineManager('stopped'));

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Starting (claude).'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('./api/machine-manager/start');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'codev-tower-key': 'pane-test-key' });
    expect(screen.getByTestId('terminal')).toBeTruthy();
  });

  it('while Start is in flight it is disabled, and the state it answers with replaces it', async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { answer = resolve; }));
    renderPane(machineManager('failed'));

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Start…' })).toBeTruthy());
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { answer(jsonResponse(200, { action: 'start', changed: true, machineManager: machineManager('starting') })); });
    expect(buttonNames()).toEqual([]);
  });

  it('a refused Start says why, and the state stays as it was', async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: 'the Machine Manager is being restarted' }));
    renderPane(machineManager('stopped'));

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Start failed: the Machine Manager is being restarted'));
    expect(screen.getByRole('status').textContent).toBe('Stopped: stopped on request; `afx manager start` starts it again.');
    expect(buttonNames()).toEqual(['Start']);
  });

  it("a failed Start's message goes when the state changes, and stays while it does not", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: 'the Machine Manager is being restarted' }));
    const store = renderPane(machineManager('stopped'));

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());

    // The same state again, from the page's poll: the failure still applies.
    act(() => { store.set(machineManager('stopped')); });
    expect(screen.getByRole('alert').textContent).toBe('Start failed: the Machine Manager is being restarted');

    act(() => { store.set(machineManager('starting', { since: '2026-12-02T00:01:00.000Z' })); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a request that fails says so', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderPane(machineManager('stopped'));

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Start failed: Failed to fetch'));
  });

  it("when the terminal's session is gone, it reads the state once and follows the new terminal", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, machineManager('running', { terminalId: 'term-2' })));
    renderPane(machineManager('running'));
    const onPermanentClose = terminalProps.at(-1)!.onPermanentClose as () => void;

    act(() => { onPermanentClose(); });

    await waitFor(() => expect(screen.getByTestId('terminal').dataset.wsPath).toBe('/ws/terminal/term-2'));
    expect(fetchMock).toHaveBeenCalledWith('./api/machine-manager', { headers: { 'codev-tower-key': 'pane-test-key' } });
  });
});

describe('Spec 2041 — the live region', () => {
  it('the state line is a status region, and it changes as the state does', () => {
    const store = renderPane(machineManager('running'));
    const region = screen.getByRole('status');

    act(() => { store.set(machineManager('not-ready')); });
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toMatch(/^Not ready/);

    act(() => { store.set(machineManager('failed')); });
    expect(region.textContent).toMatch(/^Failed/);

    act(() => { store.set(machineManager('off')); });
    expect(region.textContent).toMatch(/^Off/);
  });
});

describe('Spec 2041 — window.codevMachineManagerPane', () => {
  it('update before mount: the pane shows that state once mounted', () => {
    const api = createMachineManagerPaneApi();
    api.update(machineManager('failed'));
    const host = document.createElement('div');
    document.body.appendChild(host);

    act(() => { api.mount(host); });

    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/^Failed/);
    act(() => { api.update(machineManager('running')); });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Running (claude).');
    host.remove();
  });

  it('mounting twice is an error', () => {
    const api = createMachineManagerPaneApi();
    const host = document.createElement('div');
    act(() => { api.mount(host); });
    expect(() => api.mount(document.createElement('div'))).toThrow('already mounted');
  });

  it('Issue #2376: unmount takes the pane down, its terminal with it; before mounting it does nothing', () => {
    const api = createMachineManagerPaneApi();
    expect(() => api.unmount()).not.toThrow();
    api.update(machineManager('running'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    act(() => { api.mount(host); });
    expect(host.querySelector('.codev-mm-pane')).not.toBeNull();
    expect(host.querySelector('[data-testid="terminal"]')).not.toBeNull();

    act(() => { api.unmount(); });
    expect(host.childElementCount).toBe(0);
    // Its state still reaches the store, and nothing is drawn.
    act(() => { api.update(machineManager('failed')); });
    expect(host.childElementCount).toBe(0);
    host.remove();
  });
});

describe('Spec 2245 — the conversation view on the Machine Manager pane', () => {
  /** The pane's own state line (the Conversation control has a status region of its own). */
  function stateLine(): HTMLElement {
    return document.querySelector('.codev-mm-pane__status') as HTMLElement;
  }

  function icon(): HTMLElement {
    return screen.getByRole('button', { name: 'Conversation view' });
  }

  function headerButtons(): string[] {
    const header = document.querySelector('.codev-mm-pane__header') as HTMLElement;
    return within(header).queryAllByRole('button').map((button) => button.textContent ?? '');
  }

  const settingEvent = (value: ConversationViewSettingValue) => ({
    type: 'conversation-view-setting',
    title: 'Conversation view',
    body: JSON.stringify({ conversationView: value }),
    id: 7,
  });

  it.each(['on', 'off'] as const)('on Claude Code with the setting read as %s, the control is over its terminal, which is shown (SC4, SC10)', async (value) => {
    renderPane(machineManager('running'), settingStore(async () => value).store);
    await waitFor(() => expect(icon()).toBeTruthy());
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(icon()).toHaveAttribute('aria-pressed', 'false');
    // The terminal is the default, and the header is as it was: its state line, and no button of its own.
    expect(document.querySelector('.agent-pane')).toHaveAttribute('data-mode', 'terminal');
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(stateLine().textContent).toBe('Running (claude).');
    expect(headerButtons()).toEqual([]);
  });

  it('a click shows its conversation, for its terminal under the tab id machine-manager, and a second shows the terminal (SC1)', async () => {
    renderPane(machineManager('running'), settingStore(async () => 'on').store);
    await waitFor(() => expect(icon()).toBeTruthy());

    fireEvent.click(icon());

    const view = await screen.findByTestId('conversation-view');
    expect(view.dataset.shown).toBe('true');
    expect(document.querySelector('.agent-pane')).toHaveAttribute('data-mode', 'conversation');
    expect(viewProps.at(-1)).toMatchObject({ terminalId: 'term-1', tabId: 'machine-manager', pane: 'left', shown: true });
    // The terminal stays mounted under the view, with the pane's own props.
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(terminalProps.at(-1)).toMatchObject({ wsPath: '/ws/terminal/term-1' });
    expect(terminalProps.at(-1)).not.toHaveProperty('allowImagePaste');
    // Remembered on this device under the tab key machine-manager (SC10).
    expect(window.localStorage.getItem('codev.conversationView.v1.tab:||machine-manager')).toBe('conversation');

    fireEvent.click(icon());
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(document.querySelector('.agent-pane')).toHaveAttribute('data-mode', 'terminal');
    expect(window.localStorage.getItem('codev.conversationView.v1.tab:||machine-manager')).toBe('terminal');
  });

  it('with the setting off, a click turns it on and shows the conversation, as an agent tab does (SC4)', async () => {
    const { store, deps } = settingStore(async () => 'off');
    renderPane(machineManager('running'), store);
    await waitFor(() => expect(icon()).toBeTruthy());

    fireEvent.click(icon());

    await screen.findByTestId('conversation-view');
    expect(deps.write).toHaveBeenCalledWith('on');
    expect(icon()).toHaveAttribute('title', SHOW_TERMINAL);
  });

  it('opens on its conversation when this device last turned it there, under the Tower path from /t/<tower>/ (SC10)', async () => {
    window.history.replaceState({}, '', '/t/tower-a/');
    window.localStorage.setItem('codev.conversationView.v1.tab:/t/tower-a||machine-manager', 'conversation');
    renderPane(machineManager('running'), settingStore(async () => 'on').store);
    expect((await screen.findByTestId('conversation-view')).dataset.shown).toBe('true');
    expect(terminalProps.at(-1)?.wsPath).toBe('/t/tower-a/ws/terminal/term-1');
  });

  it.each([['codex'], [null]] as const)('with the harness %s, there is no control, whatever the setting (SC5, SC12)', async (harness) => {
    const { deps, store } = settingStore(async () => 'on');
    renderPane(machineManager('running', { harness }), store);
    await waitFor(() => expect(deps.read).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(terminalProps.at(-1)).not.toHaveProperty('allowImagePaste');
  });

  it('with no terminal, the body is the idle text alone (SC12)', async () => {
    renderPane(machineManager('stopped'), settingStore(async () => 'on').store);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.getByText('The Machine Manager has no terminal while it is not running.')).toBeTruthy();
    expect(headerButtons()).toEqual(['Start']);
  });

  it('a setting that cannot be read shows the control in its unreadable state, with Try again, never nothing (SC15)', async () => {
    const { store, deps } = settingStore(async () => { throw new Error('Reading the conversation view setting: Tower answered 500'); });
    renderPane(machineManager('running'), store);
    await waitFor(() => expect(icon()).toBeTruthy());

    fireEvent.contextMenu(icon());
    const panel = screen.getByRole('group', { name: 'Conversation view' });
    expect(within(panel).getByText(/could not be read: Reading the conversation view setting: Tower answered 500/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(deps.read).toHaveBeenCalledTimes(2));
  });

  it('turned off from another page, the pane turns back to its terminal (SC4, through the store the page feeds)', async () => {
    window.localStorage.setItem('codev.conversationView.v1.tab:||machine-manager', 'conversation');
    const { store } = settingStore(async () => 'on');
    renderPane(machineManager('running'), store);
    await screen.findByTestId('conversation-view');

    act(() => { store.onEvent(settingEvent('off'), { afterGap: false }); });

    expect(document.querySelector('.agent-pane')).toHaveAttribute('data-mode', 'terminal');
    expect(screen.queryByTestId('conversation-view')).toBeNull();
  });

  describe('through window.codevMachineManagerPane', () => {
    function mountApi(state: MachineManagerState) {
      const api = createMachineManagerPaneApi();
      api.update(state);
      const host = document.createElement('div');
      document.body.appendChild(host);
      act(() => { api.mount(host); });
      return { api, host };
    }

    function settingReads(): Array<[string, RequestInit]> {
      return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(([url]) => url.includes('conversation-view/setting'));
    }

    it('reads the setting once when it mounts, with a plain GET relative to the page and the key (SC15)', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { conversationView: 'on' }));
      const { host } = mountApi(machineManager('running'));

      await waitFor(() => expect(within(host).getByRole('button', { name: 'Conversation view' })).toBeTruthy());
      expect(settingReads()).toEqual([['./api/conversation-view/setting', { headers: { 'codev-tower-key': 'pane-test-key' } }]]);
      // Nothing else but the shells' list (Spec 2225): the pane opens no event stream of its own.
      const others = (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url]) => url)
        .filter((url) => !url.includes('conversation-view/setting') && url !== './api/machine-shells');
      expect(others).toEqual([]);
      host.remove();
    });

    it('a setting broadcast the page hands it changes the control, before the read has answered too (SC11)', async () => {
      fetchMock.mockReturnValue(new Promise<Response>(() => {}));
      const { api, host } = mountApi(machineManager('running'));
      expect(within(host).queryByRole('button', { name: 'Conversation view' })).toBeNull();

      act(() => { api.towerEvent(settingEvent('on'), false); });
      expect(within(host).getByRole('button', { name: 'Conversation view' })).toBeTruthy();

      fireEvent.click(within(host).getByRole('button', { name: 'Conversation view' }));
      expect((await within(host).findByTestId('conversation-view')).dataset.shown).toBe('true');
      act(() => { api.towerEvent(settingEvent('off'), false); });
      expect(within(host).queryByTestId('conversation-view')).toBeNull();
      expect(host.querySelector('.agent-pane')).toHaveAttribute('data-mode', 'terminal');
      host.remove();
    });

    it("reads the setting again when the page's stream comes back after a gap, and not on its first connect (SC15)", async () => {
      fetchMock.mockImplementation(async () => jsonResponse(200, { conversationView: 'off' }));
      const { api, host } = mountApi(machineManager('running'));
      await waitFor(() => expect(settingReads()).toHaveLength(1));
      await waitFor(() => expect(within(host).getByRole('button', { name: 'Conversation view' })).toBeTruthy());

      act(() => { api.towerEvent({ type: 'connected' }, false); });
      await act(async () => {});
      expect(settingReads()).toHaveLength(1);

      fetchMock.mockImplementation(async () => jsonResponse(200, { conversationView: 'on' }));
      act(() => { api.towerEvent({ type: 'connected' }, true); });
      await waitFor(() => expect(settingReads()).toHaveLength(2));
      host.remove();
    });

    it('takes no other payload, and never throws on one', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { conversationView: 'on' }));
      const { api, host } = mountApi(machineManager('running'));
      await waitFor(() => expect(settingReads()).toHaveLength(1));

      for (const payload of [null, undefined, 'connected', 42, { type: 'info', title: 'x', body: 'y' }, { type: 'conversation-view-setting', body: 'not json' }]) {
        expect(() => api.towerEvent(payload, true)).not.toThrow();
      }
      await act(async () => {});
      expect(settingReads()).toHaveLength(1);
      expect(within(host).getByRole('button', { name: 'Conversation view' })).toBeTruthy();
      host.remove();
    });
  });
});

describe("Spec 2225 — the Machine Manager's state in a word, and the pane's additions to its line", () => {
  it.each([
    ['starting', 'Starting'],
    ['not-ready', 'Not ready'],
    ['not-signed-in', 'Not started'],
    ['stopped', 'Stopped'],
    ['off', 'Off'],
    ['failed', 'Failed'],
  ] as const)('%s is "%s", the words its own line begins with', (state, word) => {
    const value = machineManager(state);
    expect(machineManagerStateWord(value)).toBe(word);
    expect(describeMachineManager(value).startsWith(word)).toBe(true);
  });

  it('running, or not read yet: none', () => {
    expect(machineManagerStateWord(machineManager('running'))).toBeNull();
    expect(machineManagerStateWord(null)).toBeNull();
  });

  it('the line holds the pane\'s button after its title, and its notes last', () => {
    const store = createMachineManagerStore();
    store.set(machineManager('stopped'));
    render(<MachineManagerPane store={store} settingStore={settingStore().store} shellButton={<button type="button">+ Shell</button>} notes={<p>a note</p>} />);
    const line = document.querySelector('header')!;
    expect(Array.from(line.children).map((child) => child.textContent)).toEqual([
      'Machine Manager',
      '+ Shell',
      'Stopped: stopped on request; `afx manager start` starts it again.',
      'Start',
      'a note',
    ]);
  });
});
