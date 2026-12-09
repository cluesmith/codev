/**
 * Experiment 2122: the page's side of `/api/experiments/chat/<terminalId>/stream`. EXPERIMENT CODE.
 *
 * Server-sent-event framing read over fetch (as `useSSE.ts` does, so the key travels as a header),
 * at the Tower root under the page's own prefix (paths.ts), so it also works through Codev Cloud. The transcript is the
 * source of truth: on every (re)connect the stream replays the file from the start, so a reload or
 * a dropped connection rebuilds exactly the same conversation; nothing of it is stored on the
 * device.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getAuthHeaders } from '../../lib/api.js';
import { buildModel, type Model } from './transcriptModel.js';
import { chatApiPath } from './paths.js';

const chatApi = (terminalId: string, action: 'stream' | 'answer') => chatApiPath(window.location.pathname, terminalId, action);

export interface Ask {
  id: string;
  kind: 'permission' | 'question';
  tool: string;
  input: any;
  suggestions: unknown;
  at: number;
}

export interface ServedState {
  activity: string | null;
  since: number | null;
  needsInput: { kind?: string; tool?: string; summary?: string } | null;
}

export interface ChatStream {
  status: 'connecting' | 'live' | 'reconnecting' | 'unsupported';
  model: Model;
  served: ServedState;
  asks: Ask[];
  /** The session whose transcript is shown, or null while Claude Code has written none yet. */
  session: string | null;
  /** Lines Claude Code has taken since this page connected (UserPromptSubmit). */
  submits: number;
  /** Ms between the transcript line being read by Tower and arriving here, last batch. */
  lastBatchAt: number | null;
  answer: (id: string, answer: Record<string, unknown>) => Promise<boolean>;
}

const EMPTY: Model = { items: [], skipped: {}, sidechainEntries: 0, mode: null };

export function useChatStream(terminalId: string | undefined): ChatStream {
  const [status, setStatus] = useState<ChatStream['status']>('connecting');
  const [entries, setEntries] = useState<any[]>([]);
  const [served, setServed] = useState<ServedState>({ activity: null, since: null, needsInput: null });
  const [asks, setAsks] = useState<Ask[]>([]);
  const [session, setSession] = useState<string | null>(null);
  const [submits, setSubmits] = useState(0);
  const [lastBatchAt, setLastBatchAt] = useState<number | null>(null);
  const entriesRef = useRef<any[]>([]);

  useEffect(() => {
    if (!terminalId) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let attempt = 0;
    const connect = async () => {
      controller = new AbortController();
      try {
        const res = await fetch(chatApi(terminalId, 'stream'), { headers: getAuthHeaders(), signal: controller.signal });
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let pendingEntries: any[] | null = null;
        let flushQueued = false;
        const flush = () => {
          flushQueued = false;
          if (!pendingEntries) return;
          entriesRef.current = pendingEntries;
          pendingEntries = null;
          setEntries(entriesRef.current);
        };
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            // Server-sent-event framing: one `data:` line per event; blank lines end events.
            if (!line.startsWith('data: ')) continue;
            const ev = JSON.parse(line.slice(6));
            if (ev.t === 'hello') {
              if (!ev.supported) { setStatus('unsupported'); return; }
              attempt = 0;
              setStatus('live');
              setAsks([]);
            } else if (ev.t === 'session') {
              pendingEntries = [];
              setSession(ev.sessionId ?? null);
            } else if (ev.t === 'entries') {
              pendingEntries = [...(pendingEntries ?? entriesRef.current), ...ev.entries];
              setLastBatchAt(Date.now());
            } else if (ev.t === 'state') {
              setServed({ activity: ev.activity, since: ev.since, needsInput: ev.needsInput });
            } else if (ev.t === 'ask') {
              setAsks((a) => [...a.filter((x) => x.id !== ev.ask.id), ev.ask]);
            } else if (ev.t === 'submitted') {
              setSubmits((n) => n + 1);
            } else if (ev.t === 'ask-done') {
              setAsks((a) => a.filter((x) => x.id !== ev.id));
            }
          }
          if (pendingEntries && !flushQueued) {
            flushQueued = true;
            requestAnimationFrame(flush);
          }
        }
      } catch {
        // dropped or refused: reconnect below
      }
      if (stopped) return;
      setStatus('reconnecting');
      attempt++;
      setTimeout(() => { if (!stopped) void connect(); }, Math.min(10_000, 500 * 2 ** Math.min(attempt, 5)));
    };
    void connect();
    return () => {
      stopped = true;
      controller?.abort();
    };
  }, [terminalId]);

  const model = useMemo(() => (entries.length ? buildModel(entries) : EMPTY), [entries]);

  const answer = async (id: string, body: Record<string, unknown>) => {
    if (!terminalId) return false;
    const res = await fetch(chatApi(terminalId, 'answer'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ id, answer: body }),
    });
    return res.ok;
  };

  return { status, model, served, asks, session, submits, lastBatchAt, answer };
}
