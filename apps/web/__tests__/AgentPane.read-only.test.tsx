/**
 * Issue #2404: a pane on a setting that can be read and not changed, from a store made without a write.
 * Each state of the setting as the Conversation control shows it there; the store is the real one, so a
 * write tried anywhere fails the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ConversationViewSettingValue } from '@cluesmith/codev-types';

// jsdom has no PointerEvent here, without which a pointer event carries no button or place.
if (window.PointerEvent === undefined) {
  Object.defineProperty(window, 'PointerEvent', { value: class extends MouseEvent {}, configurable: true });
}

// The terminal takes the keys in its own box, as xterm's does.
vi.mock('../src/components/Terminal.js', () => ({
  Terminal: () => <div data-testid="terminal"><textarea aria-label="Terminal input" /></div>,
}));

vi.mock('../src/conversation/ConversationView.js', () => ({
  default: (props: { onHandedBack(reason: string, misfit: null): void }) => (
    <div data-testid="conversation-view">
      <button type="button" onClick={() => props.onHandedBack('unsupported', null)}>unsupported</button>
    </div>
  ),
}));

const { AgentPane } = await import('../src/components/AgentPane.js');
const { LONG_PRESS_MS, SHOW_CONVERSATION, SHOW_TERMINAL, TURN_OFF } = await import('../src/components/ConversationControl.js');
const { ConversationSettingStore, useConversationSettingFrom } = await import('../src/conversation/useConversationSetting.js');

type Store = InstanceType<typeof ConversationSettingStore>;

function Pane({ store }: { store: Store }) {
  const setting = useConversationSettingFrom(store);
  return <AgentPane tabId="builder-spir-7" terminalId="term-7" harness="claude" pane="right" active setting={setting} wsPath="/ws/term-7" />;
}

/** A store made without a write, whose reads answer `answers` in turn (an Error rejects). */
function readOnly(...answers: Array<ConversationViewSettingValue | Error>) {
  const read = vi.fn(async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const store = new ConversationSettingStore({ read });
  return { store, read, set: vi.spyOn(store, 'set') };
}

const KEY = 'codev.conversationView.v1.tab:/t/mbp|L1dz|builder-spir-7';
const broadcast = (value: string) => ({ type: 'conversation-view-setting', title: 'Conversation view', body: JSON.stringify({ conversationView: value }), id: 9 });

const icon = () => screen.getByRole('button', { name: 'Conversation view' });
const panel = () => screen.queryByRole('group', { name: 'Conversation view' });

function expectNoPanelAnnounced(): void {
  for (const attribute of ['aria-expanded', 'aria-controls', 'aria-keyshortcuts']) expect(icon()).not.toHaveAttribute(attribute);
}

beforeEach(() => {
  window.history.replaceState(null, '', '/t/mbp/workspace/L1dz/');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('on', () => {
  it('the icon flips the tab there and back; it announces no panel, and nothing opens one', async () => {
    const { store, read, set } = readOnly('on');
    render(<Pane store={store} />);
    await screen.findByRole('button', { name: 'Conversation view' });
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expectNoPanelAnnounced();

    fireEvent.click(icon());
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
    expect(icon()).toHaveAttribute('title', SHOW_TERMINAL);
    fireEvent.click(icon());
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);

    // A long press opens nothing, and the click it ends in flips nothing.
    vi.useFakeTimers();
    fireEvent.pointerDown(icon(), { button: 0 });
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS); });
    fireEvent.pointerUp(icon());
    fireEvent.click(icon());
    vi.useRealTimers();
    expect(panel()).toBeNull();
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);

    fireEvent.contextMenu(icon());
    fireEvent.keyDown(icon(), { key: 'F10', shiftKey: true });
    fireEvent.keyDown(icon(), { key: 'ArrowDown' });
    fireEvent.keyDown(icon(), { key: 'ContextMenu' });
    expect(panel()).toBeNull();
    expect(screen.queryByRole('button', { name: TURN_OFF })).toBeNull();
    expectNoPanelAnnounced();
    expect(read).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
  });

  it('after the view gave the tab back, the panel offers to try it again, and no turning off', async () => {
    window.localStorage.setItem(KEY, 'conversation');
    const { store, set } = readOnly('on');
    render(<Pane store={store} />);
    fireEvent.click(await screen.findByRole('button', { name: 'unsupported' }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(icon()).toHaveAttribute('aria-expanded', 'false');

    fireEvent.contextMenu(icon());
    const open = panel()!;
    expect(open).not.toBeNull();
    expect(within(open).getByText('The conversation view is not available for this agent now.')).toBeInTheDocument();
    expect(within(open).queryByRole('button', { name: TURN_OFF })).toBeNull();
    fireEvent.click(within(open).getByRole('button', { name: 'Try the conversation view again' }));
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
    expect(panel()).toBeNull();

    // Shown again, the panel has nothing to offer.
    fireEvent.contextMenu(icon());
    expect(panel()).toBeNull();
    expectNoPanelAnnounced();
    expect(set).not.toHaveBeenCalled();
  });
});

describe('off', () => {
  it('no control, and the terminal alone, though the tab was flipped', async () => {
    window.localStorage.setItem(KEY, 'conversation');
    const { store, read } = readOnly('off');
    const { container } = render(<Pane store={store} />);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(store.snapshot()).toMatchObject({ value: 'off', status: 'ready' });
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(container.querySelector('.agent-pane')).not.toHaveClass('agent-pane-with-control');
    expect(screen.getByTestId('terminal')).toBeInTheDocument();
    expect(screen.queryByTestId('conversation-view')).toBeNull();
  });
});

describe('not read yet', () => {
  it('no control while it is read', () => {
    const store = new ConversationSettingStore({ read: () => new Promise<ConversationViewSettingValue>(() => {}) });
    render(<Pane store={store} />);
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
  });
});

describe('could not be read, no value known', () => {
  it('the icon with its mark and Try again; a click reads again and never writes', async () => {
    const { store, read, set } = readOnly(new Error('Tower answered 500'), new Error('Tower answered 500'), 'on');
    render(<Pane store={store} />);
    await screen.findByRole('button', { name: 'Conversation view' });
    expect(store.snapshot()).toMatchObject({ value: null, status: 'unreadable' });

    await act(async () => { fireEvent.click(icon()); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(icon()).toHaveAttribute('title', `${SHOW_CONVERSATION}. The conversation view setting could not be read: Tower answered 500.`);
    expect(screen.getByText('!')).toBeInTheDocument();
    expect(icon()).toHaveAttribute('aria-expanded', 'false');

    fireEvent.contextMenu(icon());
    await act(async () => { fireEvent.click(within(panel()!).getByRole('button', { name: 'Try again' })); });
    expect(read).toHaveBeenCalledTimes(3);
    // Read at last, and on: nothing is left to offer, so the panel closes.
    expect(store.snapshot()).toMatchObject({ value: 'on', status: 'ready' });
    expect(panel()).toBeNull();
    expectNoPanelAnnounced();
    expect(set).not.toHaveBeenCalled();
  });

  it('read at last and off, with the panel open: the control goes, and the keys go back to the terminal', async () => {
    const { store, set } = readOnly(new Error('Tower answered 500'), 'off');
    render(<Pane store={store} />);
    await screen.findByRole('button', { name: 'Conversation view' });
    const terminalInput = screen.getByRole('textbox', { name: 'Terminal input' });
    terminalInput.focus();

    fireEvent.contextMenu(icon());
    const tryAgain = within(panel()!).getByRole('button', { name: 'Try again' });
    expect(tryAgain).toHaveFocus();
    await act(async () => { fireEvent.click(tryAgain); });
    expect(store.snapshot()).toMatchObject({ value: 'off', status: 'ready' });
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(terminalInput).toHaveFocus();
    expect(set).not.toHaveBeenCalled();
  });
});

describe('the panel dismissed by a press elsewhere', () => {
  it('the control taken away later leaves the focus where the person went', async () => {
    const { store } = readOnly(new Error('Tower answered 500'), 'off');
    render(<><input aria-label="Elsewhere" /><Pane store={store} /></>);
    await screen.findByRole('button', { name: 'Conversation view' });
    const terminalInput = screen.getByRole('textbox', { name: 'Terminal input' });
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
    terminalInput.focus();
    fireEvent.contextMenu(icon());
    expect(panel()).not.toBeNull();
    fireEvent.pointerDown(elsewhere);
    elsewhere.focus();
    expect(panel()).toBeNull();

    await act(async () => { await store.load(); });
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(elsewhere).toHaveFocus();
  });
});

describe('changes made elsewhere', () => {
  it('on brings the control; off takes it away and puts the tab on its terminal', async () => {
    const { store, set } = readOnly('off');
    render(<Pane store={store} />);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();

    act(() => store.onEvent(broadcast('on'), undefined));
    fireEvent.click(icon());
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();

    act(() => store.onEvent(broadcast('off'), undefined));
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe('terminal');
    expect(set).not.toHaveBeenCalled();
  });
});
