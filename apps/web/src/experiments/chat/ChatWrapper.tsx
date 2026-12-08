/**
 * Experiment 2122: the chat view over an architect's or builder's terminal (`?view=chat`).
 * EXPERIMENT CODE.
 *
 * The terminal stays mounted, connected and laid out underneath; the chat view is drawn over it.
 * Switching to the terminal hides the chat view and switching back shows it again, so nothing is
 * lost either way: the terminal's socket and screen never close, and the conversation is rebuilt
 * from the transcript, which Claude Code keeps whatever the page does. A terminal Tower cannot
 * tie to a Claude Code transcript (a shell, another harness) is shown as the plain terminal.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChatView } from './ChatView.js';
import { ChatInput, type TerminalApi } from './ChatInput.js';
import { useChatStream } from './useChatStream.js';
import { composerHolds } from './interrupt.js';
import './chat.css';

export function chatViewRequested(search: string = window.location.search): boolean {
  return new URLSearchParams(search).get('view') === 'chat';
}

interface ChatWrapperProps {
  terminalId: string;
  /** Stable per tab (`architect`, a builder's tab id): keys the draft and history on the device. */
  tabKey: string;
  renderTerminal: (onApi: (api: TerminalApi | null) => void) => ReactNode;
}

const MODE_KEY = 'codev.chat2122.mode:';

export function ChatWrapper({ terminalId, tabKey, renderTerminal }: ChatWrapperProps) {
  const stream = useChatStream(terminalId);
  const [api, setApi] = useState<TerminalApi | null>(null);
  const [connected, setConnected] = useState(false);
  const [mode, setModeState] = useState<'chat' | 'terminal'>(() => {
    try { return sessionStorage.getItem(MODE_KEY + tabKey) === 'terminal' ? 'terminal' : 'chat'; } catch { return 'chat'; }
  });
  const setMode = useCallback((m: 'chat' | 'terminal') => {
    setModeState(m);
    try { sessionStorage.setItem(MODE_KEY + tabKey, m); } catch { /* unavailable */ }
  }, [tabKey]);

  useEffect(() => {
    const t = setInterval(() => setConnected(!!api?.isConnected()), 500);
    setConnected(!!api?.isConnected());
    return () => clearInterval(t);
  }, [api]);

  useEffect(() => {
    if (mode === 'terminal') api?.focus();
  }, [mode, api]);

  // Interrupt (Esc). Two things Claude Code does that the page must make up for (measured):
  //  - it runs no Stop hook on an interrupt, so Tower's state says "working" until its 60 s idle
  //    notice: the page treats activity that began before its own Stop as over;
  //  - stopped before any output, it writes no marker and puts the prompt back in ITS OWN input
  //    box, hidden here, where the next line would be appended to it: the page clears that box
  //    (Ctrl+U and Backspace per line) and puts the text back in the page's own box. Whether that
  //    happened is read from the screen (interrupt.ts), every 250 ms for up to 4 s; the transcript
  //    only ends the wait early, when a reply or the interrupt marker arrives.
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [restore, setRestore] = useState<{ text: string; n: number } | null>(null);
  const modelRef = useRef(stream.model);
  modelRef.current = stream.model;
  const stopWatch = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (stopWatch.current) clearInterval(stopWatch.current); }, []);
  const interrupt = useCallback(() => {
    if (!api?.send('\x1b')) return;
    const at = Date.now();
    setStoppedAt(at);
    if (stopWatch.current) clearInterval(stopWatch.current);
    const done = () => { if (stopWatch.current) clearInterval(stopWatch.current); stopWatch.current = null; };
    stopWatch.current = setInterval(() => {
      const items = modelRef.current.items;
      let i = items.length - 1;
      while (i >= 0 && items[i].kind !== 'prompt') i--;
      if (i >= 0) {
        const text = (items[i] as { text: string }).text;
        if (composerHolds(api.visibleRows(), text)) {
          api.send('\x15\x7f'.repeat(text.split('\n').length) + '\x15');
          setRestore({ text, n: at });
          return done();
        }
        // A reply or the marker: nothing was handed back. (Thinking alone is not a reply.)
        if (items.slice(i + 1).some((x) => x.kind === 'text' || x.kind === 'tool' || x.kind === 'error')) return done();
      }
      if (Date.now() - at > 4000) done();
    }, 250);
  }, [api]);
  const since = stream.served.since ?? 0;
  const busy = stream.served.activity === 'working' && !(stoppedAt !== null && since <= stoppedAt);
  // For the experiment's harness only: read the terminal's rows (to mask account lines in screenshots).
  useEffect(() => {
    const w = window as unknown as { __c2122TermRows?: () => string[] };
    w.__c2122TermRows = () => api?.visibleRows() ?? [];
  }, [api]);
  const unsupported = stream.status === 'unsupported';
  const storageKey = `${window.location.pathname}|${tabKey}`;

  return (
    <div className="c2122-wrap">
      <div className="c2122-term">{renderTerminal(setApi)}</div>
      {!unsupported && mode === 'chat' && (
        <div className="c2122-overlay">
          <ChatView
            stream={stream}
            onOpenTerminal={() => setMode('terminal')}
            onKeys={(data) => { api?.send(data); }}
            busy={busy}
            input={<ChatInput storageKey={storageKey} api={api} busy={busy} connected={connected} onInterrupt={interrupt} submits={stream.submits} restore={restore} />}
          />
        </div>
      )}
      {!unsupported && mode === 'terminal' && (
        <button type="button" className="c2122-btn c2122-back" data-testid="chat-back" onClick={() => setMode('chat')}>
          {stream.asks.length ? 'Chat (waiting for you)' : 'Chat'}
        </button>
      )}
    </div>
  );
}
