/**
 * Spec 2136, plan phase 7: an agent's tab (R2.1, R2.4–R2.7). The Conversation control only on a Claude
 * Code tab; the view laid over the terminal, which stays mounted, blurred and keyless under it; the
 * per-tab choice remembered under its key; the view never loaded while the setting is off; and a tab
 * handed back to its terminal, with plan phase 8's banner over the terminal for a session the view
 * cannot read (R10.6, R11.2).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConversationSetting } from '../src/conversation/useConversationSetting.js';

const terminalMounts = vi.fn();
vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: ({ wsPath, conversationControl, covered }: { wsPath: string; conversationControl?: React.ReactNode; covered?: boolean }) => {
      useEffect(() => {
        terminalMounts(wsPath);
      }, [wsPath]);
      return (
        <div data-testid="terminal" data-covered={String(covered === true)}>
          Terminal {wsPath}
          <div data-testid="terminal-controls">{conversationControl}</div>
        </div>
      );
    },
  };
});

const viewLoads = vi.fn();
const viewProps = vi.fn();
vi.mock('../src/conversation/ConversationView.js', () => {
  viewLoads();
  return {
    default: (props: {
      terminalId: string;
      shown: boolean;
      onSwitch(mode: string): void;
      onHandedBack(reason: string, misfit: { reason: string; version: string } | null): void;
    }) => {
      viewProps(props);
      return (
        <div data-testid="conversation-view" data-shown={String(props.shown)}>
          <button type="button" onClick={() => props.onSwitch('terminal')}>Terminal</button>
          <button type="button" onClick={() => props.onHandedBack('misfit', { reason: 'message-content-not-text', version: '2.1.341' })}>misfit</button>
          <button type="button" onClick={() => props.onHandedBack('misfit', { reason: 'record-unreadable', version: 'unknown' })}>unreadable</button>
          <button type="button" onClick={() => props.onHandedBack('unsupported', null)}>unsupported</button>
        </div>
      );
    },
  };
});

const { AgentPane } = await import('../src/components/AgentPane.js');
const { TURN_OFF, TURN_ON } = await import('../src/components/ConversationControl.js');

function setting(overrides: Partial<ConversationSetting> = {}): ConversationSetting {
  return { value: 'on', status: 'ready', writing: false, error: null, set: vi.fn(async () => true), retry: vi.fn(), ...overrides };
}

function pane(props: Partial<React.ComponentProps<typeof AgentPane>> = {}) {
  return (
    <AgentPane
      tabId="builder-spir-7"
      terminalId="term-7"
      harness="claude"
      pane="right"
      active
      setting={setting()}
      wsPath="/ws/term-7"
      {...props}
    />
  );
}

// jsdom has no `inert` property: the attribute is read (the browser scenarios check that it takes keys).
const KEY = 'codev.conversationView.v1.tab:/t/mbp|L1dz|builder-spir-7';

beforeEach(() => {
  window.history.replaceState(null, '', '/t/mbp/workspace/L1dz/');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  terminalMounts.mockClear();
  viewProps.mockClear();
});

function openControl(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Conversation view' }));
}

describe('the setting off (R2.1, SC1.1)', () => {
  it('offers "Turn on" on a Claude Code tab and never loads the view', async () => {
    const turnOn = setting({ value: 'off' });
    render(pane({ setting: turnOn }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    openControl();
    fireEvent.click(screen.getByRole('button', { name: TURN_ON }));
    expect(turnOn.set).toHaveBeenCalledWith('on');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(viewLoads).not.toHaveBeenCalled();
  });

  it('a tab of another harness, or one Tower has not named, has no control at all', () => {
    const { rerender } = render(pane({ harness: 'codex' }));
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    rerender(pane({ harness: null }));
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
    expect(screen.queryByTestId('conversation-view')).toBeNull();
  });

  it('while the setting is being read there is no control yet', () => {
    render(pane({ setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
  });

  // R2.6 as amended at review (2026-12-10): a terminal under the view, or about to be, sizes nothing.
  it('a Claude Code terminal imposes no size while the setting is first read, unless its tab is remembered as Terminal', () => {
    const { rerender } = render(pane({ setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('true');
    rerender(pane({ setting: setting({ value: 'off', status: 'ready' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    cleanup();

    render(pane({ setting: setting({ value: null, status: 'unreadable', error: 'Tower answered 500' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    cleanup();

    window.localStorage.setItem(KEY, 'terminal');
    render(pane({ setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    cleanup();

    render(pane({ harness: 'codex', setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
  });

  it('a setting that could not be read says so, with Try again, and is never taken as off', () => {
    const unreadable = setting({ value: null, status: 'unreadable', error: 'Tower answered 500' });
    render(pane({ setting: unreadable }));
    openControl();
    expect(screen.getByText(/could not be read: Tower answered 500/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: TURN_ON })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(unreadable.retry).toHaveBeenCalled();
  });
});

describe('the setting on (R2.4–R2.6)', () => {
  it('lays the view over the terminal, which stays mounted, blurred and keyless', async () => {
    render(pane());
    const view = await screen.findByTestId('conversation-view');
    expect(view.dataset.shown).toBe('true');
    const terminalWrapper = screen.getByTestId('terminal').parentElement!;
    expect(terminalWrapper.className).toContain('agent-pane-terminal-covered');
    expect(terminalWrapper.hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('terminal').dataset.covered).toBe('true');
    expect(terminalMounts).toHaveBeenCalledTimes(1);
  });

  it('switching to the terminal keeps the terminal and the view mounted, and remembers the choice', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    expect(window.localStorage.getItem(KEY)).toBe('terminal');
    const view = screen.getByTestId('conversation-view');
    expect(view.dataset.shown).toBe('false');
    expect(view.parentElement!.className).toContain('agent-pane-view-hidden');
    expect(view.parentElement!.hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    expect(terminalMounts).toHaveBeenCalledTimes(1);

    // And back, from the control in the terminal's controls.
    openControl();
    fireEvent.click(screen.getByRole('button', { name: 'Conversation', pressed: false }));
    expect(window.localStorage.getItem(KEY)).toBe('conversation');
    expect(screen.getByTestId('conversation-view').dataset.shown).toBe('true');
    expect(terminalMounts).toHaveBeenCalledTimes(1);
  });

  it('a tab remembered as Terminal opens as its terminal and does not load the view until asked', async () => {
    window.localStorage.setItem(KEY, 'terminal');
    render(pane());
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    openControl();
    fireEvent.click(screen.getByRole('button', { name: 'Conversation', pressed: false }));
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
  });

  it('a tab out of view in its pane does not want its stream', async () => {
    const { rerender } = render(pane());
    await screen.findByTestId('conversation-view');
    rerender(pane({ active: false }));
    expect(screen.getByTestId('conversation-view').dataset.shown).toBe('false');
  });

  it('the setting turned off elsewhere takes the view away; the terminal stays', async () => {
    const { rerender } = render(pane());
    await screen.findByTestId('conversation-view');
    rerender(pane({ setting: setting({ value: 'off' }) }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    expect(terminalMounts).toHaveBeenCalledTimes(1);
  });

  it('"Turn off" from the control asks Tower to turn it off', async () => {
    const on = setting();
    render(pane({ setting: on }));
    await screen.findByTestId('conversation-view');
    openControl();
    fireEvent.click(screen.getByRole('button', { name: TURN_OFF }));
    expect(on.set).toHaveBeenCalledWith('off');
  });

  it('a change Tower did not take is said in the control', async () => {
    render(pane({ setting: setting({ error: 'Turning the conversation view off: Tower answered 500' }) }));
    await screen.findByTestId('conversation-view');
    openControl();
    expect(screen.getByRole('alert')).toHaveTextContent('Tower answered 500');
  });
});

describe('handed back to the terminal (R11.2)', () => {
  it('the view handing the tab back shows the terminal, says why in the control, and tries again when asked', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'misfit' }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    // The choice is not rewritten: the person still wants the conversation.
    expect(window.localStorage.getItem(KEY)).toBeNull();
    openControl();
    const panel = screen.getByRole('group', { name: 'Conversation view' });
    expect(within(panel).getByText(/can't read this session/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Try the conversation view again' }));
    });
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
  });

  it('a misfit lays a banner over the terminal naming the version, with Try again and Dismiss', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'misfit' }));
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent(
      "The conversation view can't read this session: Claude Code 2.1.341 writes something it doesn't recognise. Showing the terminal.",
    );
    // Over the terminal, not inside its box: the terminal keeps its size.
    expect(banner.closest('.agent-pane-terminal')).toBeNull();
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Try the conversation view again' }));
    });
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'misfit' }));
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('conversation-view')).toBeNull();
  });

  it('a record that could not be read is said as that, and a view not offered shows no banner', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'unreadable' }));
    expect(screen.getByRole('alert')).toHaveTextContent("The conversation view can't read this session's record. Showing the terminal.");
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try the conversation view again' }));
    });
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'unsupported' }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a new terminal for the tab asks again', async () => {
    const { rerender } = render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'misfit' }));
    rerender(pane({ terminalId: 'term-8' }));
    await waitFor(() => expect(screen.getByTestId('conversation-view')).toBeInTheDocument());
  });
});
