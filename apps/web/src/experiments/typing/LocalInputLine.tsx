/**
 * Experiment 2116, candidate A: a local input line under the terminal (`?typing=a`).
 * EXPERIMENT CODE — the write-up is the deliverable; this stays on the experiment branch.
 *
 * Typing and editing happen in a plain textarea on the device, so a character shows the frame it
 * is typed, whatever the link. Enter sends the line on the typed-input path (`sendLine.ts`).
 *
 * Keys:
 *   Enter            send the line (empty box: Enter to the terminal, e.g. to confirm a menu)
 *   Shift+Enter      new line in the box
 *   Tab              text: send it plus a Tab and move to the terminal, so the agent's own `/` or
 *                    `@` completion takes over (empty box: Tab to the terminal)
 *   Alt+Enter        put the text in the agent's box without Enter, and move to the terminal
 *   Esc              leave history browsing; empty box: Esc to the terminal
 *   Up / Down        history (from the first / last line of the box)
 *   Alt+Up / Down    arrow keys to the terminal (menus)
 *   Ctrl+C, Ctrl+D   to the terminal (empty box for Ctrl+D)
 * Clicking the terminal types into it directly, as today.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InputStore } from './inputStore.js';
import { frameLine, sendFrames, SIMPLE_ENTER_DELAY_MS, type Send } from './sendLine.js';

export interface TerminalModes {
  bracketedPaste: boolean;
  applicationCursorKeys: boolean;
}

interface LocalInputLineProps {
  storageKey: string;
  send: Send;
  isConnected: () => boolean;
  getModes: () => TerminalModes;
  focusTerminal: () => void;
}

const NOT_CONNECTED = 'Not connected, so nothing was sent. Your text is still here: press Enter again once reconnected.';

export function LocalInputLine({ storageKey, send, isConnected, getModes, focusTerminal }: LocalInputLineProps) {
  const store = useMemo(() => new InputStore(storageKey), [storageKey]);
  const [text, setText] = useState(() => store.draft());
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const browse = useRef<{ index: number; draft: string } | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);

  // The draft survives a reload: saved as it changes (not while showing a history entry).
  useEffect(() => {
    if (browse.current) return;
    const t = setTimeout(() => store.saveDraft(text), 150);
    return () => clearTimeout(t);
  }, [text, store]);

  useEffect(() => {
    boxRef.current?.focus();
  }, []);

  const arrow = (dir: 'A' | 'B' | 'C' | 'D') => (getModes().applicationCursorKeys ? `\x1bO${dir}` : `\x1b[${dir}`);

  const key = useCallback((data: string) => {
    if (!send(data)) setNotice(NOT_CONNECTED);
    else setNotice(null);
  }, [send]);

  const submit = useCallback(async (value: string, opts: { enter: boolean; then?: string; handOff?: boolean }) => {
    if (!isConnected()) {
      setNotice(NOT_CONNECTED);
      return;
    }
    setNotice(null);
    browse.current = null;
    setText('');
    store.recordSent(value);
    const frames = frameLine(value, { bracketed: getModes().bracketedPaste, submit: opts.enter });
    let ok = await sendFrames(send, frames);
    // The Tab goes as its own write after a settle: written in the same burst as the text,
    // Claude Code's async file completion (`@...`) ignores it (measured; `/` completion did not).
    if (ok && opts.then) {
      await new Promise((r) => setTimeout(r, SIMPLE_ENTER_DELAY_MS));
      ok = send(opts.then);
    }
    if (!ok) {
      setText((current) => current || value);
      store.saveDraft(value);
      setNotice('The connection dropped while sending. Your text is back in the box; part of it may have reached the terminal.');
      return;
    }
    if (opts.handOff) focusTerminal();
  }, [isConnected, store, getModes, send, focusTerminal]);

  const historyStep = (dir: -1 | 1) => {
    const list = store.history();
    if (list.length === 0) return;
    if (!browse.current) {
      if (dir === 1) return;
      browse.current = { index: list.length, draft: text };
    }
    const next = browse.current.index + dir;
    if (next < 0) return;
    if (next >= list.length) {
      const draft = browse.current.draft;
      browse.current = null;
      setText(draft);
      return;
    }
    browse.current.index = next;
    setText(list[next]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const box = e.currentTarget;
    const empty = text === '';
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;

    if (e.key === 'Enter' && e.altKey) {
      e.preventDefault();
      if (!empty) void submit(text, { enter: false, handOff: true });
      return;
    }
    if (e.key === 'Enter' && plain) {
      e.preventDefault();
      if (empty) key('\r');
      else void submit(text, { enter: true });
      return;
    }
    if (e.key === 'Tab' && plain) {
      e.preventDefault();
      if (empty) key('\t');
      else void submit(text, { enter: false, then: '\t', handOff: true });
      return;
    }
    if (e.key === 'Escape' && plain) {
      if (browse.current) {
        e.preventDefault();
        const draft = browse.current.draft;
        browse.current = null;
        setText(draft);
      } else if (empty) {
        e.preventDefault();
        key('\x1b');
      }
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
      e.preventDefault();
      key(arrow(e.key === 'ArrowUp' ? 'A' : 'B'));
      return;
    }
    if (e.key === 'ArrowUp' && plain && !box.value.slice(0, box.selectionStart).includes('\n')) {
      e.preventDefault();
      historyStep(-1);
      return;
    }
    if (e.key === 'ArrowDown' && plain && !box.value.slice(box.selectionEnd).includes('\n')) {
      e.preventDefault();
      historyStep(1);
      return;
    }
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'c' || e.key === 'C') && box.selectionStart === box.selectionEnd) {
      e.preventDefault();
      key('\x03');
      return;
    }
    if (e.ctrlKey && !e.metaKey && (e.key === 'd' || e.key === 'D') && empty) {
      e.preventDefault();
      key('\x04');
    }
  };

  const rows = Math.min(6, text.split('\n').length);

  return (
    <div className="typing-line" data-typing-line>
      <span className="typing-line-prompt" aria-hidden="true">›</span>
      <textarea
        ref={boxRef}
        className="typing-line-input"
        aria-label="Terminal input line"
        data-testid="typing-line-input"
        rows={rows}
        value={text}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        placeholder="Type here · Enter sends · Shift+Enter new line · Tab completes in the agent · ↑ history"
        onChange={(e) => {
          if (browse.current) browse.current = null;
          setText(e.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="typing-line-side">
        {notice && <span className="typing-line-notice" role="status">{notice}</span>}
        {confirmClear ? (
          <>
            <button type="button" className="typing-line-btn typing-line-btn-danger" onClick={() => { store.clear(); setConfirmClear(false); setNotice('History and draft cleared for this terminal.'); }}>Clear</button>
            <button type="button" className="typing-line-btn" onClick={() => setConfirmClear(false)}>Keep</button>
          </>
        ) : (
          <button type="button" className="typing-line-btn" title="Clear this terminal's input history and draft on this device" onClick={() => setConfirmClear(true)}>Clear history</button>
        )}
      </div>
    </div>
  );
}
