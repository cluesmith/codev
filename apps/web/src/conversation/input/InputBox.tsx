/**
 * The conversation view's box (Spec 2136 R8.1, R8.2, R8.8, R8.9; Spec 2141 C5, D1, details 1–3; plan
 * phase 5): type a line and press Send or Enter, whether or not the agent is working.
 *
 * - **One row that never changes with the agent's state** (D1): the box, growing to six rows and then
 *   scrolling; **Send** (C5); and Stop, always drawn, enabled only while the agent works (what it does
 *   comes with `onStop`). Notices and the paste note sit above the row, so the row keeps its place.
 * - **Keys** as `keys.ts` decides them: Enter sends, Shift+Enter is a new line, Enter on an empty box
 *   does nothing, a key that is part of an IME composition is the browser's.
 * - **Sending.** The box clears at once and the line is the view's to draw (D3). A line Tower does not
 *   write, or one whose fate the page cannot know (the connection dropped), comes back: into the box if
 *   it is empty, else as the newest history entry, with a notice saying why (R8.8, detail 1). Nothing
 *   is ever sent again by itself.
 * - **Not connected** (R8.9, detail 2): Send keeps the text, says so, and asks for a fresh connection;
 *   so do the page becoming visible again and the device coming back online. Sending nothing by itself.
 * - **Focus** (R8.1): a tab opened in Conversation mode on a device whose primary pointer is fine puts
 *   focus in the box, unless the focus is on a control of the tab's own (its switch, Issue #2226); on a
 *   touch device it does not (it would raise the keyboard on every tab switch).
 * - **History** (kept in memory here): Up and Down walk the lines sent, ending at the draft; Esc goes
 *   back to the draft.
 *
 * Text is 16 px: Safari zooms the page into a smaller box. `enterkeyhint="send"` labels the phone's
 * return key.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cleanLine, lineIsPasted } from '@cluesmith/codev-types';
import { boxKeyAction, caretLines } from './keys.js';
import type { LineChannel, LineChannelSnapshot } from './lineChannel.js';
import { cameBack, refusedNotice, returnedNotice, type BoxNotice, type ReturnedTo } from './notices.js';

/** The rows the box grows to before it scrolls (R8.1). */
export const BOX_MAX_ROWS = 6;

export interface InputBoxProps {
  channel: LineChannel;
  lines: LineChannelSnapshot;
  /** The agent is working: Stop is enabled, and Esc in an empty box stops it. */
  working: boolean;
  /** The tab is in view, in Conversation mode. */
  shown: boolean;
  /** A line was sent, under the channel's key: the view draws it as the person's prompt (D3). */
  onSent(key: number): void;
  /** The keys of lines the record has shown: a notice about them goes (detail 1). */
  seen: ReadonlySet<number>;
  openTerminal(): void;
  /** What Stop does; without it Stop is drawn but never enabled. */
  onStop?: () => void;
}

interface ShownNotice extends BoxNotice {
  /** The lines it is about whose fate is not known: it goes when the record shows them all. */
  unknownKeys: number[];
}

export function InputBox({ channel, lines, working, shown, onSent, seen, openTerminal, onStop }: InputBoxProps) {
  const [value, setValueState] = useState('');
  const [notice, setNotice] = useState<ShownNotice | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // Read by handlers and effects between renders.
  const valueNow = useRef('');
  const history = useRef<string[]>([]);
  /** The history entry in the box, or null for the draft. */
  const walk = useRef<number | null>(null);
  const draft = useRef('');
  const handled = useRef(new Set<number>());

  const setValue = useCallback((next: string) => {
    valueNow.current = next;
    setValueState(next);
  }, []);

  const remember = useCallback((text: string) => {
    if (history.current.at(-1) !== text) history.current.push(text);
  }, []);

  // Grow to six rows, then scroll.
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const style = window.getComputedStyle(element);
    const lineHeight = parseFloat(style.lineHeight) || 22;
    const frame = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0), lineHeight * BOX_MAX_ROWS + frame)}px`;
  }, [value]);

  // Lines that came back: into the box if it is empty, else the history; one notice for them.
  useEffect(() => {
    const back = lines.lines.filter(line => cameBack(line.progress) && !handled.current.has(line.key));
    if (back.length === 0) return;
    let to: ReturnedTo | null = null;
    for (const line of back) {
      handled.current.add(line.key);
      let where: ReturnedTo;
      if (valueNow.current.trim() === '' && walk.current === null) {
        setValue(line.text);
        where = 'box';
      } else {
        remember(line.text);
        where = 'history';
      }
      to ??= where;
      // A line whose fate is not known stays for the record to show it (detail 1).
      if (line.progress !== 'unknown') channel.dismiss(line.key);
    }
    const first = back[0]!;
    setNotice({
      ...returnedNotice(first.progress, to ?? 'history', back.length - 1),
      unknownKeys: back.filter(line => line.progress === 'unknown').map(line => line.key),
    });
  }, [lines, channel, setValue, remember]);

  // The record showed every line the notice could not vouch for: it was sent after all.
  useEffect(() => {
    if (notice === null || notice.unknownKeys.length === 0) return;
    if (notice.unknownKeys.every(key => seen.has(key))) setNotice(null);
  }, [notice, seen]);

  // Try again when the page is visible again or the device back online (detail 2).
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) channel.wake();
    };
    const onOnline = () => channel.wake();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [channel]);

  // R8.1: focus on a fine pointer when the tab is opened in Conversation mode; never on touch. A tab
  // flipped by its own control keeps the focus there (Issue #2226: the icon keeps it, its arrow opens
  // its panel): the box does not take focus from anything in its own tab.
  useEffect(() => {
    const element = box.current;
    if (!shown || element === null) return;
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    const focused = document.activeElement;
    const ownTab = element.closest('.agent-pane');
    if (focused !== null && focused !== document.body && ownTab?.contains(focused)) return;
    element.focus({ preventScroll: true });
  }, [shown]);

  const send = useCallback(() => {
    const text = valueNow.current;
    if (text.trim() === '') return;
    const result = channel.send(text);
    if (!result.sent) {
      const refused = refusedNotice(result.reason);
      setNotice(refused === null ? null : { ...refused, unknownKeys: [] });
      return;
    }
    onSent(result.key);
    remember(text);
    walk.current = null;
    draft.current = '';
    setValue('');
    setNotice(null);
  }, [channel, onSent, remember, setValue]);

  const walkHistory = useCallback((step: -1 | 1): boolean => {
    const entries = history.current;
    if (step === -1) {
      if (entries.length === 0 || walk.current === 0) return false;
      if (walk.current === null) {
        draft.current = valueNow.current;
        walk.current = entries.length - 1;
      } else {
        walk.current -= 1;
      }
      setValue(entries[walk.current]!);
      return true;
    }
    if (walk.current === null) return false;
    walk.current += 1;
    if (walk.current >= entries.length) {
      walk.current = null;
      setValue(draft.current);
    } else {
      setValue(entries[walk.current]!);
    }
    return true;
  }, [setValue]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    const caret = caretLines(element.value, element.selectionStart, element.selectionEnd);
    const action = boxKeyAction(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        isComposing: event.nativeEvent.isComposing,
        keyCode: event.keyCode,
      },
      {
        empty: element.value.trim() === '',
        caretOnFirstLine: caret.first,
        caretOnLastLine: caret.last,
        walkingHistory: walk.current !== null,
        agentWorking: working,
      },
    );
    switch (action) {
      case 'native':
        return;
      case 'nothing':
        event.preventDefault();
        return;
      case 'send':
        event.preventDefault();
        send();
        return;
      case 'stop':
        event.preventDefault();
        onStop?.();
        return;
      case 'back-to-draft':
        event.preventDefault();
        walk.current = null;
        setValue(draft.current);
        return;
      case 'history-previous':
      case 'history-next':
        if (walkHistory(action === 'history-previous' ? -1 : 1)) event.preventDefault();
        return;
    }
  };

  const pasted = useMemo(() => {
    const cleaned = cleanLine(value);
    return cleaned !== null && lineIsPasted(cleaned.text);
  }, [value]);
  const empty = value.trim() === '';

  return (
    <div className="cv-input">
      {notice !== null && (
        <div className="cv-input-notice" role="status">
          <span className="cv-input-notice-text">{notice.text}</span>
          {notice.openTerminal && (
            <button type="button" className="cv-control" onClick={openTerminal}>Open terminal</button>
          )}
          <button type="button" className="cv-control" aria-label="Dismiss" onClick={() => setNotice(null)}>×</button>
        </div>
      )}
      {pasted && <p className="cv-input-note">Reaches Claude Code as pasted text</p>}
      <div className="cv-input-row">
        <textarea
          ref={box}
          className="cv-input-box"
          rows={1}
          value={value}
          aria-label="Type to the agent"
          placeholder="Type to the agent"
          enterKeyHint="send"
          autoComplete="off"
          spellCheck
          onChange={event => setValue(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="cv-control cv-input-send" disabled={empty} onClick={send}>
          Send
        </button>
        <button
          type="button"
          className="cv-control cv-input-stop"
          disabled={!working || onStop === undefined}
          onClick={() => onStop?.()}
        >
          Stop
        </button>
      </div>
    </div>
  );
}
