/**
 * The Conversation control in a Claude Code tab's floating terminal controls (Spec 2136, R2.4): a button
 * beside Refresh and Scroll to bottom that opens a small panel. With the setting off the panel offers
 * "Turn on the conversation view (every agent, every device)"; with it on, the Conversation | Terminal
 * switch and "Turn off …". A setting that could not be read, or a change Tower did not take, is said
 * there, with a way to try again.
 */

import { useEffect, useId, useRef, useState } from 'react';
import type { HandedBack } from '../conversation/ConversationView.js';
import type { TabMode } from '../conversation/storage.js';
import type { ConversationSetting } from '../conversation/useConversationSetting.js';

export const TURN_ON = 'Turn on the conversation view (every agent, every device)';
export const TURN_OFF = 'Turn off the conversation view (every agent, every device)';

export interface ConversationControlProps {
  setting: ConversationSetting;
  mode: TabMode;
  onSwitch(mode: TabMode): void;
  /** Why the view gave this tab back to its terminal, if it did. */
  handedBack: HandedBack | null;
  onTryAgain(): void;
}

const HANDED_BACK_WORDS: Record<HandedBack, string> = {
  unsupported: 'The conversation view is not available for this agent now.',
  misfit: "The conversation view can't read this session. Showing the terminal.",
};

export function ConversationControl({ setting, mode, onSwitch, handedBack, onTryAgain }: ConversationControlProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Where the keys went before the panel opened (the terminal, usually): they go back there after it.
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (wrapper.current !== null && !wrapper.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  // The open panel takes the keys, so Escape closes it rather than reaching the terminal's program.
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
  }, [open]);

  if (setting.status === 'loading') return null;

  const toggle = () => {
    if (!open) {
      const active = document.activeElement;
      returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    setOpen(value => !value);
  };
  const close = () => {
    setOpen(false);
    const back = returnTo.current;
    returnTo.current = null;
    if (back !== null && back.isConnected && back.closest('[inert]') === null) back.focus();
    else button.current?.focus();
  };
  const change = async (value: 'on' | 'off') => {
    if (await setting.set(value)) close();
  };

  return (
    <div
      className="conversation-control"
      ref={wrapper}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="terminal-control-btn"
        aria-label="Conversation view"
        title="Conversation view"
        aria-expanded={open}
        aria-controls={panelId}
        onPointerDown={event => event.preventDefault()}
        onClick={toggle}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
          <line x1="5" y1="6" x2="11" y2="6" />
          <line x1="5" y1="8.2" x2="9" y2="8.2" />
        </svg>
      </button>
      {open && (
        <div className="conversation-control-panel" id={panelId} ref={panel} role="group" aria-label="Conversation view">
          {setting.status === 'unreadable' ? (
            <>
              <p>The conversation view setting could not be read{setting.error === null ? '' : `: ${setting.error}`}.</p>
              <button type="button" className="conversation-control-action" onClick={setting.retry}>Try again</button>
            </>
          ) : setting.value === 'on' ? (
            <>
              {handedBack === null ? (
                <div className="conversation-control-switch" role="group" aria-label="Show this agent as">
                  <button type="button" aria-pressed={mode === 'conversation'} onClick={() => { onSwitch('conversation'); close(); }}>
                    Conversation
                  </button>
                  <button type="button" aria-pressed={mode === 'terminal'} onClick={() => { onSwitch('terminal'); close(); }}>
                    Terminal
                  </button>
                </div>
              ) : (
                <>
                  <p>{HANDED_BACK_WORDS[handedBack]}</p>
                  <button type="button" className="conversation-control-action" onClick={() => { onTryAgain(); close(); }}>
                    Try the conversation view again
                  </button>
                </>
              )}
              <button type="button" className="conversation-control-action" disabled={setting.writing} onClick={() => void change('off')}>
                {TURN_OFF}
              </button>
            </>
          ) : (
            <button type="button" className="conversation-control-action" disabled={setting.writing} onClick={() => void change('on')}>
              {TURN_ON}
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
