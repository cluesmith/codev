/**
 * The Conversation control of a Claude Code tab (Spec 2136, R2.4; Issue #2226): one icon over the tab's
 * top right corner, in the same place over the terminal and over the conversation. A click flips the
 * tab between the two at once, and no other tab; the icon and its title are of the view a click gives.
 * With the view's setting off, the click turns that on first, which no other tab shows.
 *
 * A long press, a right-click, or Shift+F10, the Menu key or the down arrow on the icon opens a small
 * panel with what a click does not do: turning the view off for every agent, and trying again. What
 * keeps a tab from the conversation it was asked for is marked on its icon and said in the panel.
 *
 * A setting that can be read and not changed here has no `set` (Issue #2404): its panel offers no turning
 * off, and opens only for what it does offer, trying the view or a read again; a click never writes it.
 */

import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { HandedBack } from '../conversation/ConversationView.js';
import type { TabMode } from '../conversation/storage.js';
import type { ConversationSetting } from '../conversation/useConversationSetting.js';

export const TURN_OFF = 'Turn off the conversation view (every agent, every device)';
export const SHOW_CONVERSATION = 'Show the conversation';
export const SHOW_TERMINAL = 'Show the terminal';

/** How long the icon is held for the panel to open, and how far a finger may drift meanwhile. */
export const LONG_PRESS_MS = 500;
const LONG_PRESS_DRIFT_PX = 10;

export interface ConversationControlProps {
  setting: ConversationSetting;
  /** The view the person has chosen for the tab. */
  mode: TabMode;
  /** The tab shows its conversation now. */
  showing: boolean;
  onSwitch(mode: TabMode): void;
  /** Why the view gave this tab back to its terminal, if it did; asking for the conversation clears it. */
  handedBack: HandedBack | null;
}

const HANDED_BACK_WORDS: Record<HandedBack, string> = {
  unsupported: 'The conversation view is not available for this agent now.',
  misfit: "The conversation view can't read this session. Showing the terminal.",
};

/** Gives the keys back to `back`, if it is still there to take them. */
function refocus(back: HTMLElement | null): boolean {
  if (back === null || !back.isConnected || back.closest('[inert]') !== null) return false;
  back.focus();
  return true;
}

function unreadableWords(setting: ConversationSetting): string {
  return `The conversation view setting could not be read${setting.error === null ? '' : `: ${setting.error}`}.`;
}

export function ConversationControl({ setting, mode, showing, onSwitch, handedBack }: ConversationControlProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Where the keys went before the panel opened (the terminal, usually): they go back there after it.
  const returnTo = useRef<HTMLElement | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  // A click here, or a change from the panel, has asked Tower for something: how that went is said on
  // this icon, and not on those of tabs that asked for nothing.
  const [asked, setAsked] = useState(false);
  /** The press now ending opened the panel, so the click it ends in flips nothing. */
  const panelPress = useRef(false);
  const { set } = setting;
  // What the panel offers a setting that cannot be changed here: a read tried again, or the view tried
  // again after it gave the tab back. With nothing, the icon has no panel.
  const offers = set !== undefined || setting.status === 'unreadable' || (setting.value === 'on' && handedBack !== null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (wrapper.current === null || wrapper.current.contains(event.target as Node)) return;
      // Pressed elsewhere: the keys go where the person went, so none are held to give back.
      returnTo.current = null;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  // The open panel takes the keys, so Escape closes it rather than reaching the terminal's program.
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
  }, [open]);

  const endPress = () => {
    if (press.current !== null) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => endPress, []);

  const openPanel = () => {
    endPress();
    if (open || !offers) return;
    const active = document.activeElement;
    returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    const back = returnTo.current;
    returnTo.current = null;
    if (!refocus(back)) button.current?.focus();
  };
  // What it offered is gone (a read answered, the view tried again): the panel closes.
  useEffect(() => {
    if (open && !offers) close();
  }, [open, offers]);
  // Taken away with its panel open (a setting with no `set` that turns out off), the control gives the
  // keys back to where they were before the panel took them.
  useEffect(() => () => {
    refocus(returnTo.current);
  }, []);

  const startPress = (event: ReactPointerEvent) => {
    // The keys stay where they are: the icon does not take them from the terminal.
    event.preventDefault();
    panelPress.current = false;
    endPress();
    if (event.button !== 0) return;
    const timer = setTimeout(() => {
      panelPress.current = true;
      openPanel();
    }, LONG_PRESS_MS);
    press.current = { timer, x: event.clientX, y: event.clientY };
  };
  const movePress = (event: ReactPointerEvent) => {
    if (press.current === null) return;
    if (Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > LONG_PRESS_DRIFT_PX) endPress();
  };

  const flip = async () => {
    if (open) close();
    if (showing) return onSwitch('terminal');
    if (setting.value === 'on') return onSwitch('conversation');
    setAsked(true);
    // A setting that cannot be changed here is read again, never written.
    if (setting.value === null || set === undefined) return setting.retry();
    if (!setting.writing && await set('on')) onSwitch('conversation');
  };
  const click = () => {
    endPress();
    if (panelPress.current) panelPress.current = false;
    else void flip();
  };
  const turnOff = async (change: NonNullable<ConversationSetting['set']>) => {
    setAsked(true);
    if (await change('off')) close();
  };

  // What keeps the tab from the conversation it was asked for, or the last change from being taken.
  const failed = setting.status === 'unreadable' ? unreadableWords(setting) : setting.error;
  const problem = failed !== null && (asked || mode === 'conversation')
    ? failed
    : setting.value === 'on' && handedBack !== null ? HANDED_BACK_WORDS[handedBack] : null;
  const action = showing ? SHOW_TERMINAL : SHOW_CONVERSATION;

  return (
    <div
      className="conversation-control"
      ref={wrapper}
      onContextMenu={event => {
        event.preventDefault();
        // A press still down (a Mac's Ctrl-click, Android's own long press) may yet end in a click.
        if (press.current !== null) panelPress.current = true;
        openPanel();
      }}
      onKeyDown={event => {
        panelPress.current = false;
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="terminal-control-btn conversation-control-icon"
        aria-label="Conversation view"
        title={problem === null ? action : `${action}. ${problem}`}
        aria-pressed={showing}
        aria-busy={setting.writing}
        aria-expanded={offers ? open : undefined}
        aria-controls={offers ? panelId : undefined}
        aria-keyshortcuts={offers ? 'Shift+F10' : undefined}
        onPointerDown={startPress}
        onPointerMove={movePress}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onPointerLeave={endPress}
        onKeyDown={event => {
          if (offers && (event.key === 'ArrowDown' || event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
            event.preventDefault();
            openPanel();
          }
        }}
        onClick={click}
      >
        {showing ? <TerminalIcon /> : <ConversationIcon />}
      </button>
      <span className="conversation-control-problem" role="status">
        {problem !== null && (
          <>
            <span className="conversation-control-mark" aria-hidden="true">!</span>
            <span className="conversation-control-said">{problem}</span>
          </>
        )}
      </span>
      {open && offers && (
        <div className="conversation-control-panel" id={panelId} ref={panel} role="group" aria-label="Conversation view">
          {setting.status === 'unreadable' ? (
            <>
              <p>{unreadableWords(setting)}</p>
              <button type="button" className="conversation-control-action" onClick={setting.retry}>Try again</button>
            </>
          ) : setting.value === 'on' ? (
            <>
              {handedBack !== null && (
                <>
                  <p>{HANDED_BACK_WORDS[handedBack]}</p>
                  <button type="button" className="conversation-control-action" onClick={() => { onSwitch('conversation'); close(); }}>
                    Try the conversation view again
                  </button>
                </>
              )}
              {set !== undefined && (
                <button type="button" className="conversation-control-action" disabled={setting.writing} onClick={() => void turnOff(set)}>
                  {TURN_OFF}
                </button>
              )}
            </>
          ) : (
            <button type="button" className="conversation-control-action" disabled={setting.writing} onClick={() => void flip()}>
              {SHOW_CONVERSATION}
            </button>
          )}
          {setting.error !== null && setting.status !== 'unreadable' && (
            <p className="conversation-control-error" role="alert">{setting.error}</p>
          )}
        </div>
      )}
    </div>
  );
}

const ICON = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

function ConversationIcon() {
  return (
    <svg {...ICON} data-icon="conversation">
      <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
      <line x1="5" y1="6" x2="11" y2="6" />
      <line x1="5" y1="8.2" x2="9" y2="8.2" />
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg {...ICON} data-icon="terminal">
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <path d="M4.5 6l2 2-2 2" />
      <line x1="8.5" y1="10" x2="11.5" y2="10" />
    </svg>
  );
}
