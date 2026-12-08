/**
 * Experiment 2122: the chat view's input box. EXPERIMENT CODE.
 *
 * The typing experiment's candidate A (#2116, `LocalInputLine.tsx` on builder/experiment-2116),
 * cut down for a page that owns the conversation: typing happens on the device (each key paints
 * at once), Enter sends on the TYPED-INPUT path (the terminal's own socket, framed by
 * `sendLine.ts`), the draft and history are kept on the device (`inputStore.ts`), and nothing is
 * ever sent without a fresh Enter: text typed while disconnected stays in the box.
 *
 * Keys: Enter sends · Shift+Enter new line · Up/Down history (from the first/last line) ·
 * with an empty box, Esc goes to the agent (interrupt) and Enter goes to the agent (confirm).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InputStore } from './inputStore.js';
import { frameLine, sendFrames, PASTE_ENTER_DELAY_MS, type LineFrames, type Send } from './sendLine.js';
import { uploadPasteImage } from '../../lib/api.js';

export interface TerminalApi {
  send: Send;
  isConnected: () => boolean;
  bracketedPaste: () => boolean;
  focus: () => void;
  visibleRows: () => string[];
}

interface ChatInputProps {
  storageKey: string;
  api: TerminalApi | null;
  busy: boolean;
  connected: boolean;
  onInterrupt: () => void;
  /** How many lines Claude Code has taken so far (its UserPromptSubmit hook, via Tower). */
  submits: number;
  /** A prompt Claude Code handed back after an early interrupt: put it in the box if empty. */
  restore: { text: string; n: number } | null;
}

/** How long a sent line may go without Claude Code taking it before the box says so. */
const SUBMIT_CONFIRM_MS = 3000;

/**
 * A line holding uploaded image paths: each path goes in a paste of its own (Claude Code attaches
 * an image only when a paste holds nothing but its path), the text around it typed as usual.
 */
function frameWithImages(value: string, paths: string[], bracketed: boolean): LineFrames | null {
  const present = paths.filter((p) => value.includes(p));
  if (!present.length || !bracketed) return null;
  const pieces: string[] = [];
  let rest = value;
  for (const p of present) {
    const at = rest.indexOf(p);
    if (at > 0) pieces.push(rest.slice(0, at).replace(/\r?\n/g, '\r'));
    pieces.push(`\x1b[200~${p}\x1b[201~`);
    rest = rest.slice(at + p.length);
  }
  if (rest.trim()) pieces.push(rest.replace(/\r?\n/g, '\r'));
  return { pieces, enterDelayMs: PASTE_ENTER_DELAY_MS };
}

const NOT_CONNECTED = 'Not connected, so nothing was sent. Your text is still here: press Enter again once reconnected.';

export function ChatInput({ storageKey, api, busy, connected, onInterrupt, submits, restore }: ChatInputProps) {
  const store = useMemo(() => new InputStore(storageKey), [storageKey]);
  const [text, setText] = useState(() => store.draft());
  const textRef = useRef(text);
  textRef.current = text;
  const [notice, setNotice] = useState<string | null>(null);
  const browse = useRef<{ index: number; draft: string } | null>(null);
  const images = useRef<string[]>([]);
  const submitsRef = useRef(submits);
  submitsRef.current = submits;
  const [unconfirmed, setUnconfirmed] = useState(false);
  // "Disconnected" only after a connection has been seen; before that the page is connecting.
  const [wasConnected, setWasConnected] = useState(false);
  useEffect(() => { if (connected) setWasConnected(true); }, [connected]);
  useEffect(() => { setUnconfirmed(false); }, [submits]);
  useEffect(() => {
    if (!restore) return;
    // Never lose what was typed meanwhile: the returned message goes above it.
    const current = textRef.current;
    const typed = current.trim() !== '';
    setText(typed ? `${restore.text}\n${current}` : restore.text);
    setNotice(typed
      ? 'Stopped before Claude answered, so your message is back in the box, above what you typed since.'
      : 'Stopped before Claude answered, so your message is back in the box.');
  }, [restore]);

  useEffect(() => {
    if (browse.current) return;
    const t = setTimeout(() => store.saveDraft(text), 150);
    return () => clearTimeout(t);
  }, [text, store]);

  const submit = useCallback(async (value: string) => {
    if (!api || !api.isConnected()) {
      setNotice(NOT_CONNECTED);
      return;
    }
    setNotice(null);
    browse.current = null;
    setText('');
    store.recordSent(value);
    const before = submitsRef.current;
    const frames = frameWithImages(value, images.current, api.bracketedPaste()) ?? frameLine(value, { bracketed: api.bracketedPaste(), submit: true });
    const ok = await sendFrames(api.send, frames);
    // A prompt (not a slash command, not typed ahead while the agent works) must be taken by
    // Claude Code within a few seconds; an Enter typed into the PTY can be lost while it redraws.
    if (ok && !busy && !value.trimStart().startsWith('/')) {
      setTimeout(() => { if (submitsRef.current === before) setUnconfirmed(true); }, SUBMIT_CONFIRM_MS);
    }
    if (!ok) {
      setText((current) => current || value);
      store.saveDraft(value);
      setNotice('The connection dropped while sending. Your text is back in the box; part of it may have reached the agent.');
    }
  }, [api, store, busy]);

  const key = (data: string) => {
    if (!api?.send(data)) setNotice(NOT_CONNECTED);
  };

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
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (e.key === 'Enter' && plain) {
      e.preventDefault();
      if (text.trim() === '') key('\r');
      else void submit(text);
      return;
    }
    if (e.key === 'Escape' && plain) {
      e.preventDefault();
      if (browse.current) {
        const draft = browse.current.draft;
        browse.current = null;
        setText(draft);
      } else if (text === '') onInterrupt();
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
    }
  };

  const rows = Math.min(6, Math.max(1, text.split('\n').length));
  return (
    <div className="c2122-input">
      {notice && <div className="c2122-input-notice" role="status">{notice}</div>}
      {unconfirmed && (
        <div className="c2122-input-notice" role="status" data-testid="chat-unconfirmed">
          Claude Code has not taken that line yet; it may be waiting in its own input box.{' '}
          <button type="button" className="c2122-btn c2122-btn-quiet" onClick={() => { setUnconfirmed(false); key('\r'); }}>Press Enter</button>
        </div>
      )}
      <div className="c2122-input-row">
        <textarea
          className="c2122-input-box"
          data-testid="chat-input"
          aria-label="Message to the agent"
          rows={rows}
          value={text}
          spellCheck={false}
          autoComplete="off"
          placeholder={busy ? 'Type ahead: Enter queues it' : 'Message (Enter sends)'}
          title="Enter sends · Shift+Enter new line · ↑ history · Esc on an empty box interrupts"
          onChange={(e) => {
            if (browse.current) browse.current = null;
            setText(e.target.value);
            if (notice) setNotice(null);
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            // An image: uploaded to Tower as the terminal's paste does, and its path put in the box;
            // Claude Code attaches an image whose path arrives in a paste.
            const file = [...e.clipboardData.items].find((i) => i.type.startsWith('image/'))?.getAsFile();
            if (!file) return;
            e.preventDefault();
            const box = e.currentTarget;
            const at = box.selectionStart;
            uploadPasteImage(file).then(({ path }) => {
              images.current = [...images.current.slice(-9), path];
              setText(`${box.value.slice(0, at)}${path} ${box.value.slice(at)}`);
            }, () => setNotice('The image could not be uploaded.'));
          }}
        />
        {busy && (
          <button type="button" className="c2122-btn c2122-btn-stop" data-testid="chat-interrupt" onClick={onInterrupt} title="Interrupt (Esc)">Stop</button>
        )}
        <button type="button" className="c2122-btn c2122-btn-send" data-testid="chat-send" disabled={!text.trim()} onClick={() => void submit(text)}>
          Send
        </button>
      </div>
      {!connected && (wasConnected
        ? <div className="c2122-input-offline" data-testid="chat-offline">Disconnected: typing is kept here; nothing is sent until you press Enter again once reconnected.</div>
        : <div className="c2122-input-offline" data-testid="chat-connecting">Connecting to the terminal…</div>)}
    </div>
  );
}
