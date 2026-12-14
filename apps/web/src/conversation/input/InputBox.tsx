/**
 * The conversation view's box (Spec 2136 R8.1, R8.2, R8.8, R8.9; Spec 2141 C5, D1, details 1–3; plan
 * phase 5): type a line and press Send or Enter, whether or not the agent is working.
 *
 * - **One row that never changes with the agent's state** (D1): the box, growing to six rows and then
 *   scrolling; **Send** (C5); and **Stop**, always drawn, enabled only while the agent works. Both are
 *   compact icon buttons (`StopButton.tsx`), so on a phone the box takes the rest of the row. Notices
 *   and the paste note sit above the row, so the row keeps its place.
 * - **Stop** (R7.2, C3; plan phase 6), and Esc in an empty box: a `key` frame, `escape`. Stop is then
 *   stopping, taking no press, until the agent's state changes or `STOP_WATCH_MS` passes; a refusal
 *   ends that at once and says why (detail 5). If Claude Code then hands a prompt back to its own box
 *   (R7.3), the page's line comes back to this box (or the history), and the notice says Claude Code's
 *   input box holds it, with **Clear it** (`clear-composer`, the person's own action) and **Open
 *   terminal**. Until that box is empty, lines are refused (`composer-busy`), with Clear it too.
 * - **Press Enter in the terminal** (R8.11, C4), offered on a line Claude Code has not taken: the list
 *   calls `pressEnter` on this box's handle, and the notice says what became of it.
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
 * - **History and draft** (R8.3, R8.4; plan phase 8), kept on the device by `history.ts`: Up and Down
 *   walk the lines sent, ending at the draft; Esc goes back to the draft. The draft is saved at each
 *   change typed (this tab's record alone), after any change (debounced, sweeping every tab's record),
 *   and when the page goes away, and is in the box when the tab opens again (Issue #2256).
 *   Storage that fails says so once ("This browser is not keeping your typing history").
 * - **What stays in the terminal** (R10.1, R10.2): `/` or `@` as the box's first character shows one
 *   line saying their menus open in the terminal, with Open terminal; a bare command that opens a menu
 *   (`CLAUDE_MENU_COMMANDS`) is not sent, and the notice offers Open terminal. With arguments it is sent.
 *
 * Text is 16 px: Safari zooms the page into a smaller box. `enterkeyhint="send"` labels the phone's
 * return key.
 */

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { STOP_WATCH_MS, cleanLine, lineIsPasted, menuCommand } from '@cluesmith/codev-types';
import type { TypingHistory } from './history.js';
import { InputNotice } from './InputNotice.js';
import { boxKeyAction, caretLines } from './keys.js';
import type { HandBack, LineChannel, LineChannelSnapshot } from './lineChannel.js';
import { cameBack, handBackNotice, keyNotice, refusedNotice, returnedNotice, type BoxNotice, type ReturnedTo } from './notices.js';
import { SendButton, StopButton } from './StopButton.js';

/** The rows the box grows to before it scrolls (R8.1). */
export const BOX_MAX_ROWS = 6;

/** How long the box's text must stand still before it is saved as the draft (R8.3). */
export const DRAFT_SAVE_MS = 400;

/** R8.3: what the box says, once, when storage fails. */
export const NOT_KEEPING_TEXT = 'This browser is not keeping your typing history.';

/** R10.1: the line under `/` or `@` as the box's first character. */
export const MENU_HINT_TEXT = 'Menus for / and @ open in the terminal. A command or path typed in full works here.';

/** R10.2: a bare command that opens a menu is not sent. */
const MENU_NOTICE: BoxNotice = { text: 'This opens a menu in the terminal.', openTerminal: true };

/** Which typing history a clear action empties (R8.4): this tab's, or every tab's on this device. */
export type ClearScope = 'tab' | 'all';

/**
 * What the view asks of the box: Press Enter for a line Claude Code has not taken (R8.11), and the
 * menu's clear actions (R8.4), which also empty the box's draft and history walk.
 */
export interface InputBoxHandle {
  pressEnter(): void;
  clearTyping(scope: ClearScope): void;
}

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
  /** This tab's history and draft (R8.3). */
  history: TypingHistory;
  ref?: Ref<InputBoxHandle>;
}

interface ShownNotice extends BoxNotice {
  /** The lines it is about whose fate is not known: it goes when the record shows them all. */
  unknownKeys: number[];
}

export function InputBox({ channel, lines, working, shown, onSent, seen, openTerminal, history, ref }: InputBoxProps) {
  // The tab's draft, when it is opened again (R8.3).
  const [value, setValueState] = useState(() => history.draft());
  const [notice, setNotice] = useState<ShownNotice | null>(null);
  /** Storage failed: the box works from memory, and says so (once: `TypingHistory` tells it once). */
  const [notKeeping, setNotKeeping] = useState(false);
  const [stopping, setStopping] = useState(false);
  /** Clear it or Press Enter is in flight: the notice's buttons take no press. */
  const [pressing, setPressing] = useState(false);
  const stoppingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** False once unmounted: a key's late answer changes nothing. */
  const live = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);
  // Read by handlers and effects between renders.
  const valueNow = useRef(value);
  /** The entries being walked, read when the walk began (two windows may add to them meanwhile). */
  const walked = useRef<string[]>([]);
  /** The entry of `walked` in the box, or null for the draft. */
  const walk = useRef<number | null>(null);
  /** The draft, while an entry of the history is in the box. */
  const draft = useRef('');
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handled = useRef(new Set<number>());

  const setValue = useCallback((next: string) => {
    valueNow.current = next;
    setValueState(next);
  }, []);

  /** A line into the history: kept on the device unless R8.4 forbids it, walked in memory either way. */
  const remember = useCallback((text: string) => {
    if (history.add(text) && live.current) setNotKeeping(true);
  }, [history]);

  useEffect(() => history.attach(), [history]);

  /**
   * Save the draft now: the box's text, or the draft set aside while walking the history. `alone`: write
   * this tab's record alone, without sweeping the others (Issue #2256).
   */
  const saveDraft = useCallback((alone = false) => {
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = null;
    const text = walk.current === null ? valueNow.current : draft.current;
    if (history.saveDraft(text, alone) && live.current) setNotKeeping(true);
  }, [history]);

  // Issue #2256: Firefox, on a reload, mostly drops what `pagehide` writes to storage, without an error
  // (SC2.2 lost the draft 20 times in 20, though the handler ran with the box's text). So each change the
  // person types is saved at once, this tab's record alone (at most 64 KiB); the debounced save, after
  // any change, sweeps the others too; and the page going away still tries.
  const typed = useCallback((text: string) => {
    valueNow.current = text;
    setValueState(text);
    saveDraft(true);
  }, [saveDraft]);
  useEffect(() => {
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => saveDraft(), DRAFT_SAVE_MS);
  }, [value, saveDraft]);
  useEffect(() => {
    const flush = () => {
      if (draftTimer.current !== null) saveDraft(true);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [saveDraft]);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (stoppingTimer.current !== null) clearTimeout(stoppingTimer.current);
    };
  }, []);

  const show = useCallback((next: BoxNotice | null) => {
    setNotice(next === null ? null : { ...next, unknownKeys: [] });
  }, []);

  const endStopping = useCallback(() => {
    if (stoppingTimer.current !== null) clearTimeout(stoppingTimer.current);
    stoppingTimer.current = null;
    setStopping(false);
  }, []);

  // C3: stopping ends when the agent's state changes (it is no longer working), or after STOP_WATCH_MS.
  useEffect(() => {
    if (!working) endStopping();
  }, [working, endStopping]);

  // R7.3: Claude Code's box holds text after a Stop. The page's line it holds comes back here.
  const handedBack = useCallback((handBack: HandBack) => {
    if (!live.current) return;
    let to: ReturnedTo | null = null;
    if (handBack.line !== null) {
      if (valueNow.current.trim() === '' && walk.current === null) {
        setValue(handBack.line.text);
        to = 'box';
      } else {
        remember(handBack.line.text);
        to = 'history';
      }
      // It was stopped before Claude Code recorded it: no longer the view's to draw as sent.
      channel.dismiss(handBack.line.key);
    }
    show(handBackNotice(handBack, to));
  }, [channel, remember, setValue, show]);

  const stop = useCallback(() => {
    if (!working || stopping) return;
    setStopping(true);
    stoppingTimer.current = setTimeout(endStopping, STOP_WATCH_MS);
    void channel.press('escape', handedBack).then(answer => {
      if (!live.current) return;
      const said = keyNotice('escape', answer);
      if (said !== null) show(said);
      // Nothing was written: Stop takes a press again at once. Written, or not known: it waits (C3).
      if (answer.status !== 'written' && answer.status !== 'unknown') endStopping();
    });
  }, [working, stopping, channel, handedBack, endStopping, show]);

  /** Clear it and Press Enter: one key, its answer said in the notice. */
  const pressFromNotice = useCallback((key: 'clear-composer' | 'enter') => {
    if (pressing) return;
    setPressing(true);
    void channel.press(key).then(answer => {
      if (!live.current) return;
      setPressing(false);
      show(keyNotice(key, answer));
    });
  }, [channel, pressing, show]);

  const clearTyping = useCallback((scope: ClearScope) => {
    if (scope === 'all') history.clearAllTabs();
    else history.clear();
    walk.current = null;
    walked.current = [];
    draft.current = '';
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = null;
    setValue('');
  }, [history, setValue]);

  useImperativeHandle(ref, () => ({ pressEnter: () => pressFromNotice('enter'), clearTyping }), [pressFromNotice, clearTyping]);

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
    // R10.2: the menu would open in the terminal, where the page cannot see it. The text stays.
    if (menuCommand(text) !== null) {
      show(MENU_NOTICE);
      return;
    }
    const result = channel.send(text);
    if (!result.sent) {
      show(refusedNotice(result.reason));
      return;
    }
    onSent(result.key);
    walk.current = null;
    draft.current = '';
    setValue('');
    setNotice(null);
    remember(text);
    saveDraft();
  }, [channel, onSent, remember, saveDraft, setValue, show]);

  const walkHistory = useCallback((step: -1 | 1): boolean => {
    if (step === -1) {
      if (walk.current === 0) return false;
      if (walk.current === null) {
        const entries = history.entries();
        if (entries.length === 0) return false;
        walked.current = entries;
        draft.current = valueNow.current;
        walk.current = entries.length - 1;
      } else {
        walk.current -= 1;
      }
      setValue(walked.current[walk.current]!);
      return true;
    }
    if (walk.current === null) return false;
    walk.current += 1;
    if (walk.current >= walked.current.length) {
      walk.current = null;
      setValue(draft.current);
    } else {
      setValue(walked.current[walk.current]!);
    }
    return true;
  }, [history, setValue]);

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
        agentWorking: working && !stopping,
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
        stop();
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
  const menuHint = value.startsWith('/') || value.startsWith('@');

  return (
    <div className="cv-input">
      {notice !== null && (
        <InputNotice
          notice={notice}
          openTerminal={openTerminal}
          clearIt={() => pressFromNotice('clear-composer')}
          pressing={pressing}
          dismiss={() => setNotice(null)}
        />
      )}
      {notKeeping && (
        <p className="cv-input-note cv-input-note-with-action" role="status">
          <span>{NOT_KEEPING_TEXT}</span>
          <button type="button" className="cv-control" aria-label="Dismiss" onClick={() => setNotKeeping(false)}>×</button>
        </p>
      )}
      {menuHint && (
        <p className="cv-input-note cv-input-note-with-action cv-input-hint">
          <span>{MENU_HINT_TEXT}</span>
          <button type="button" className="cv-control" onClick={openTerminal}>Open terminal</button>
        </p>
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
          onChange={event => typed(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <SendButton disabled={empty} onSend={send} />
        <StopButton enabled={working} stopping={stopping} onStop={stop} />
      </div>
      <span className="cv-sr-only" role="status">{stopping ? 'Stopping…' : ''}</span>
    </div>
  );
}
