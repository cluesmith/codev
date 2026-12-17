/**
 * Spec 2136, plan phase 7: an agent's tab (R2.1, R2.4–R2.7). The Conversation control only on a Claude
 * Code tab, one icon over both views that a click flips (Issue #2226); the view laid over the terminal, which stays mounted, blurred and keyless under it; the
 * per-tab choice remembered under its key; the view never loaded while the setting is off; and a tab
 * handed back to its terminal, with plan phase 8's banner over the terminal for a session the view
 * cannot read (R10.6, R11.2). Spec 2141: the terminal's connection lent to the view's box, through one
 * link per terminal, only while the view is mounted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConversationSetting } from '../src/conversation/useConversationSetting.js';

const terminalMounts = vi.fn();
/** The link the terminal was given at each render (Spec 2141). */
const terminalLinks = vi.fn();
/** Every prop the terminal was given at each render (Spec 2245). */
const terminalProps = vi.fn();
vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: (props: { wsPath: string; covered?: boolean; link?: unknown }) => {
      const { wsPath, covered, link } = props;
      terminalProps(props);
      terminalLinks(link);
      useEffect(() => {
        terminalMounts(wsPath);
      }, [wsPath]);
      return (
        <div data-testid="terminal" data-covered={String(covered === true)}>
          Terminal {wsPath}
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
      link?: unknown;
      shown: boolean;
      onSwitch(mode: string): void;
      onHandedBack(reason: string, misfit: { reason: string; version: string } | null): void;
    }) => {
      viewProps(props);
      return (
        <div data-testid="conversation-view" data-shown={String(props.shown)}>
          <button type="button" onClick={() => props.onSwitch('terminal')}>Open terminal</button>
          <button type="button" onClick={() => props.onHandedBack('misfit', { reason: 'message-content-not-text', version: '2.1.341' })}>misfit</button>
          <button type="button" onClick={() => props.onHandedBack('misfit', { reason: 'record-unreadable', version: 'unknown' })}>unreadable</button>
          <button type="button" onClick={() => props.onHandedBack('unsupported', null)}>unsupported</button>
        </div>
      );
    },
  };
});

const { AgentPane } = await import('../src/components/AgentPane.js');
const { TerminalLink } = await import('../src/components/terminalLink.js');
const { SHOW_CONVERSATION, SHOW_TERMINAL, TURN_OFF } = await import('../src/components/ConversationControl.js');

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
  terminalLinks.mockClear();
  terminalProps.mockClear();
  viewProps.mockClear();
});

function icon(): HTMLElement {
  return screen.getByRole('button', { name: 'Conversation view' });
}

/** The control's panel, which a click does not open. */
function openPanel(): void {
  fireEvent.contextMenu(icon());
}

describe('the setting off (R2.1, SC1.1)', () => {
  it('has the icon on a Claude Code tab, no machine-wide switch in its panel, and never loads the view', async () => {
    const turnOn = setting({ value: 'off' });
    render(pane({ setting: turnOn }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(icon()).toHaveAttribute('aria-pressed', 'false');
    openPanel();
    const panel = screen.getByRole('group', { name: 'Conversation view' });
    expect(within(panel).getAllByRole('button').map(each => each.textContent)).toEqual([SHOW_CONVERSATION]);
    fireEvent.click(within(panel).getByRole('button'));
    expect(turnOn.set).toHaveBeenCalledWith('on');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(viewLoads).not.toHaveBeenCalled();
  });

  it('one click turns it on and shows the conversation (#2226)', async () => {
    // As the page's store: the new value is drawn, then the change resolves.
    const off = setting({ value: 'off', set: vi.fn(async () => {
      rerender(pane({ setting: setting() }));
      return true;
    }) });
    const { rerender } = render(pane({ setting: off }));
    fireEvent.click(icon());
    expect(screen.queryByRole('group', { name: 'Conversation view' })).toBeNull();
    expect(off.set).toHaveBeenCalledWith('on');
    expect((await screen.findByTestId('conversation-view')).dataset.shown).toBe('true');
    expect(window.localStorage.getItem(KEY)).toBe('conversation');
  });

  it('a change on another tab that Tower does not take marks nothing on this one (#2226)', () => {
    render(pane({ setting: setting({ value: 'off', error: 'Turning the conversation view on: Tower answered 500' }) }));
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(screen.queryByText('!')).toBeNull();
  });

  it('a click Tower does not take changes nothing, and says so on the icon (#2226)', async () => {
    const refused = setting({ value: 'off', set: vi.fn(async () => false) });
    const { rerender } = render(pane({ setting: refused }));
    fireEvent.click(icon());
    await act(async () => {});
    expect(window.localStorage.getItem(KEY)).toBeNull();
    rerender(pane({ setting: setting({ value: 'off', error: 'Turning the conversation view on: Tower answered 500' }) }));
    expect(icon()).toHaveAttribute('title', `${SHOW_CONVERSATION}. Turning the conversation view on: Tower answered 500`);
    expect(screen.getByText('!')).toHaveClass('conversation-control-mark');
    expect(screen.getByRole('status')).toHaveTextContent('Turning the conversation view on: Tower answered 500');
  });

  it('a tab of a harness the view does not read, or one Tower has not named, has no control at all', () => {
    // Spec 2410: Codex is read now (`codex-tab.test.tsx`); a harness outside the table still has none.
    const { rerender } = render(pane({ harness: 'agy' }));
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
  it('a Claude Code terminal imposes no size while the setting is first read, if its tab is remembered as Conversation', () => {
    window.localStorage.setItem(KEY, 'conversation');
    const { rerender } = render(pane({ setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('true');
    rerender(pane({ setting: setting({ value: 'off', status: 'ready' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    cleanup();

    render(pane({ setting: setting({ value: null, status: 'unreadable', error: 'Tower answered 500' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    cleanup();

    for (const remembered of ['terminal', null]) {
      if (remembered === null) window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, remembered);
      render(pane({ setting: setting({ value: null, status: 'loading' }) }));
      expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
      cleanup();
    }
    window.localStorage.setItem(KEY, 'conversation');

    render(pane({ harness: 'agy', setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    cleanup();
    // Spec 2410: a Codex tab is one the view reads, so it is held as a Claude Code tab is.
    render(pane({ harness: 'codex', setting: setting({ value: null, status: 'loading' }) }));
    expect(screen.getByTestId('terminal').dataset.covered).toBe('true');
  });

  it('a setting that could not be read says so, with Try again, and is never taken as off', () => {
    const unreadable = setting({ value: null, status: 'unreadable', error: 'Tower answered 500' });
    render(pane({ setting: unreadable }));
    // A tab that asked for nothing is as it was; asked, its icon says so.
    expect(screen.queryByText('!')).toBeNull();
    fireEvent.click(icon());
    expect(unreadable.retry).toHaveBeenCalledTimes(1);
    expect(unreadable.set).not.toHaveBeenCalled();
    expect(screen.getByText('!')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('could not be read: Tower answered 500');
    openPanel();
    const panel = screen.getByRole('group', { name: 'Conversation view' });
    expect(within(panel).getByText(/could not be read: Tower answered 500/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SHOW_CONVERSATION })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(unreadable.retry).toHaveBeenCalledTimes(2);
  });

  it('a setting that could not be read is said at once on a tab flipped before', () => {
    window.localStorage.setItem(KEY, 'conversation');
    render(pane({ setting: setting({ value: null, status: 'unreadable', error: 'Tower answered 500' }) }));
    expect(screen.getByText('!')).toBeInTheDocument();
    expect(icon()).toHaveAttribute('title', `${SHOW_CONVERSATION}. The conversation view setting could not be read: Tower answered 500.`);
  });
});

describe('the setting on, the tab not flipped (#2226)', () => {
  it('shows the terminal, uncovered and taking keys, with the one icon, and loads no view', async () => {
    render(pane());
    await act(async () => {});
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(screen.getAllByRole('button')).toEqual([icon()]);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('flipping one tab leaves another on its terminal, and the choice is that tab\'s alone', async () => {
    render(<>{pane()}{pane({ tabId: 'architect', terminalId: 'term-8', wsPath: '/ws/term-8' })}</>);
    fireEvent.click(screen.getAllByRole('button', { name: 'Conversation view' })[0]);
    expect(await screen.findAllByTestId('conversation-view')).toHaveLength(1);
    expect(screen.getAllByTestId('terminal').map(each => each.dataset.covered)).toEqual(['true', 'false']);
    expect({ ...window.localStorage }).toEqual({ [KEY]: 'conversation' });
  });

  it('turned off for every agent, then on again from another tab, a tab flipped before stays on its terminal', async () => {
    window.localStorage.setItem(KEY, 'conversation');
    const { rerender } = render(pane());
    await screen.findByTestId('conversation-view');
    rerender(pane({ setting: setting({ value: 'off' }) }));
    expect(window.localStorage.getItem(KEY)).toBe('terminal');
    rerender(pane());
    await act(async () => {});
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
  });

  it('the panel dismissed by a press elsewhere, closing the pane leaves the focus where the person went (#2404)', () => {
    const page = (shown: boolean) => (
      <>
        <input aria-label="Before" />
        <input aria-label="Elsewhere" />
        {shown && pane()}
      </>
    );
    const { rerender } = render(page(true));
    const before = screen.getByRole('textbox', { name: 'Before' });
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
    before.focus();
    openPanel();
    expect(screen.getByRole('group', { name: 'Conversation view' })).toBeInTheDocument();
    fireEvent.pointerDown(elsewhere);
    elsewhere.focus();
    expect(screen.queryByRole('group', { name: 'Conversation view' })).toBeNull();
    rerender(page(false));
    expect(elsewhere).toHaveFocus();
  });
});

describe('the setting on, the tab flipped (R2.4–R2.6)', () => {
  beforeEach(() => window.localStorage.setItem(KEY, 'conversation'));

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

  it('one click on the one icon flips the tab each way; the terminal and the view stay mounted, and the choice is remembered', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    const before = icon();
    expect(before).toHaveAttribute('title', SHOW_TERMINAL);
    expect(before).toHaveAttribute('aria-pressed', 'true');
    expect(before.querySelector('[data-icon="terminal"]')).not.toBeNull();
    // Outside both views, so neither covers it or makes it inert.
    expect(before.closest('.agent-pane-terminal, .agent-pane-view')).toBeNull();
    fireEvent.click(before);
    expect(icon()).toBe(before);
    expect(before).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(before).toHaveAttribute('aria-pressed', 'false');
    expect(before.querySelector('[data-icon="conversation"]')).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Conversation view' })).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBe('terminal');
    const view = screen.getByTestId('conversation-view');
    expect(view.dataset.shown).toBe('false');
    expect(view.parentElement!.className).toContain('agent-pane-view-hidden');
    expect(view.parentElement!.hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('terminal').dataset.covered).toBe('false');
    expect(terminalMounts).toHaveBeenCalledTimes(1);

    // And back.
    fireEvent.click(icon());
    expect(icon()).toBe(before);
    expect(before).toHaveAttribute('title', SHOW_TERMINAL);
    expect(window.localStorage.getItem(KEY)).toBe('conversation');
    expect(screen.getByTestId('conversation-view').dataset.shown).toBe('true');
    expect(terminalMounts).toHaveBeenCalledTimes(1);
  });

  it('a tab remembered as Terminal opens as its terminal and does not load the view until asked', async () => {
    window.localStorage.setItem(KEY, 'terminal');
    render(pane());
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    fireEvent.click(icon());
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
  });

  it('"Open terminal" inside the conversation flips the tab as the icon does', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }));
    expect(screen.getByTestId('conversation-view').dataset.shown).toBe('false');
    expect(icon()).toHaveAttribute('title', SHOW_CONVERSATION);
    expect(window.localStorage.getItem(KEY)).toBe('terminal');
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

  it('"Turn off" from the control\'s panel asks Tower to turn it off', async () => {
    const on = setting();
    render(pane({ setting: on }));
    await screen.findByTestId('conversation-view');
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: TURN_OFF }));
    expect(on.set).toHaveBeenCalledWith('off');
  });

  it('a change Tower did not take is marked on the icon and said in its panel', async () => {
    render(pane({ setting: setting({ error: 'Turning the conversation view off: Tower answered 500' }) }));
    await screen.findByTestId('conversation-view');
    expect(icon()).toHaveAttribute('title', `${SHOW_TERMINAL}. Turning the conversation view off: Tower answered 500`);
    expect(screen.getByText('!')).toBeInTheDocument();
    openPanel();
    expect(screen.getByRole('alert')).toHaveTextContent('Tower answered 500');
  });
});

describe('handed back to the terminal (R11.2)', () => {
  beforeEach(() => window.localStorage.setItem(KEY, 'conversation'));

  it('the view handing the tab back shows the terminal, says why in the control, and tries again when asked', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'misfit' }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(screen.getByTestId('terminal').parentElement!.hasAttribute('inert')).toBe(false);
    // The choice is not rewritten: the person still wants the conversation.
    expect(window.localStorage.getItem(KEY)).toBe('conversation');
    expect(icon()).toHaveAttribute('title', expect.stringContaining("can't read this session"));
    openPanel();
    const panel = screen.getByRole('group', { name: 'Conversation view' });
    expect(within(panel).getByText(/can't read this session/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Try the conversation view again' }));
    });
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
  });

  it('one click on the icon asks the view handed back for the conversation again (#2226)', async () => {
    render(pane());
    await screen.findByTestId('conversation-view');
    fireEvent.click(screen.getByRole('button', { name: 'unsupported' }));
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(icon()).toHaveAttribute('title', `${SHOW_CONVERSATION}. The conversation view is not available for this agent now.`);
    fireEvent.click(icon());
    expect(await screen.findByTestId('conversation-view')).toBeInTheDocument();
    expect(icon()).toHaveAttribute('title', SHOW_TERMINAL);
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

describe('the terminal\'s connection lent to the box (Spec 2141)', () => {
  const lastLink = () => terminalLinks.mock.calls.at(-1)?.[0];

  it('a tab turned to its conversation lends it through one link, the view\'s', async () => {
    window.localStorage.setItem(KEY, 'conversation');
    render(pane());
    await screen.findByTestId('conversation-view');
    const link = lastLink();
    expect(link).toBeInstanceOf(TerminalLink);
    expect(viewProps.mock.calls.at(-1)?.[0].link).toBe(link);
  });

  it('nothing is lent on a tab showing its terminal, with the setting off, on a codex tab, or on one Tower has not named', () => {
    render(pane());
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    expect(lastLink()).toBeUndefined();
    cleanup();
    window.localStorage.setItem(KEY, 'conversation');
    render(pane({ setting: setting({ value: 'off' }) }));
    expect(lastLink()).toBeUndefined();
    cleanup();
    render(pane({ harness: 'codex' }));
    expect(lastLink()).toBeUndefined();
    cleanup();
    render(pane({ harness: null }));
    expect(lastLink()).toBeUndefined();
  });

  it('flipped, the mounted terminal gets its link without remounting; flipped back it keeps it while the view stays; turned off, gives it back', async () => {
    const { rerender } = render(pane());
    fireEvent.click(icon());
    await screen.findByTestId('conversation-view');
    const link = lastLink();
    expect(link).toBeInstanceOf(TerminalLink);
    fireEvent.click(icon());
    expect(screen.getByTestId('conversation-view')).toHaveAttribute('data-shown', 'false');
    expect(lastLink()).toBe(link);
    rerender(pane({ setting: setting({ value: 'off' }) }));
    await waitFor(() => expect(lastLink()).toBeUndefined());
    expect(terminalMounts).toHaveBeenCalledTimes(1);
  });

  it('a new terminal gets a new link', async () => {
    window.localStorage.setItem(KEY, 'conversation');
    const { rerender } = render(pane());
    await screen.findByTestId('conversation-view');
    const first = lastLink();
    rerender(pane({ terminalId: 'term-8', wsPath: '/ws/term-8' }));
    expect(lastLink()).toBeInstanceOf(TerminalLink);
    expect(lastLink()).not.toBe(first);
    expect(viewProps.mock.calls.at(-1)?.[0].link).toBe(lastLink());
  });
});

describe("the terminal's image paste (Spec 2245)", () => {
  function lastProps(): Record<string, unknown> {
    return terminalProps.mock.calls.at(-1)?.[0] as Record<string, unknown>;
  }

  it('an agent tab passes no allowImagePaste at all, so its terminal gets the props it got before', () => {
    render(pane());
    expect(Object.keys(lastProps())).not.toContain('allowImagePaste');
  });

  it.each([false, true])('set to %s, it is passed to the terminal', (allowImagePaste) => {
    render(pane({ allowImagePaste }));
    expect(lastProps().allowImagePaste).toBe(allowImagePaste);
  });
});

describe("an agent of another workspace than the page's (Spec 2294)", () => {
  const base = './workspace/L1dz/';

  beforeEach(() => window.history.replaceState(null, '', '/t/mbp/'));

  it('starts on its terminal with a conversation remembered, and remembers no choice made here', async () => {
    window.localStorage.setItem(KEY, 'conversation');
    const held = { ...window.localStorage };
    render(pane({ workspaceBase: base }));
    expect(icon()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('conversation-view')).toBeNull();
    fireEvent.click(icon());
    await waitFor(() => expect(screen.getByTestId('conversation-view')).toHaveAttribute('data-shown', 'true'));
    fireEvent.click(icon());
    expect({ ...window.localStorage }).toEqual(held);
  });

  it("gives the view the workspace's base, and a tab of the page's own none", async () => {
    const { unmount } = render(pane({ workspaceBase: base }));
    fireEvent.click(icon());
    await waitFor(() => expect(viewProps).toHaveBeenCalled());
    expect(viewProps.mock.calls.at(-1)?.[0].workspaceBase).toBe(base);
    unmount();
    window.history.replaceState(null, '', '/t/mbp/workspace/L1dz/');
    render(pane());
    fireEvent.click(icon());
    await waitFor(() => expect(screen.getByTestId('conversation-view')).toHaveAttribute('data-shown', 'true'));
    expect(viewProps.mock.calls.at(-1)?.[0].workspaceBase).toBeUndefined();
  });

  it('its terminal takes the cursor only when asked', () => {
    const { rerender } = render(pane({ workspaceBase: base }));
    expect(terminalProps.mock.calls.at(-1)?.[0]).not.toHaveProperty('autoFocus');
    rerender(pane({ workspaceBase: base, autoFocus: true }));
    expect(terminalProps.mock.calls.at(-1)?.[0]).toMatchObject({ autoFocus: true });
  });
});
