/**
 * Experiment 2122: the conversation drawn by the page. EXPERIMENT CODE.
 *
 * Draws the items `transcriptModel.ts` builds from Claude Code's transcript, collapses
 * inter-agent mail and notices to one closed line each, and shows the pending asks (permission
 * prompts, questions) that the experiment's hook relays, with an "answer in terminal" way out on
 * each. Anything the wrapper cannot answer sends the person to the terminal.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Ask, ChatStream } from './useChatStream.js';
import { toolSummary, type Item } from './transcriptModel.js';
import { mailLine } from './mail.js';

function time(at: string | null): string {
  if (!at) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Plain text with fenced code blocks and inline code; no other markdown. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/```[^\n]*\n?/);
  return (
    <div className="c2122-rich">
      {parts.map((part, i) => (i % 2 === 1
        ? <pre key={i} className="c2122-code">{part.replace(/\n$/, '')}</pre>
        : <span key={i}>{part.split(/(`[^`\n]+`)/).map((s, j) => (s.startsWith('`') && s.endsWith('`') && s.length > 2 ? <code key={j}>{s.slice(1, -1)}</code> : s))}</span>))}
    </div>
  );
}

function Collapsible({ className, head, children, testid }: { className: string; head: ReactNode; children: ReactNode; testid?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`c2122-card ${className}${open ? ' open' : ''}`} data-testid={testid}>
      <button type="button" className="c2122-card-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="c2122-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        {head}
      </button>
      {open && <div className="c2122-card-body">{children}</div>}
    </div>
  );
}

/** An `afx send` the agent ran itself: `afx send <to> "<message>"`, or null. */
export function outgoingMail(item: Extract<Item, { kind: 'tool' }>): { to: string; message: string; outcome: string | null } | null {
  const cmd = item.name === 'Bash' ? String(item.input.command ?? '') : '';
  const m = /^\s*afx send\s+(\S+)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(.+))/s.exec(cmd);
  if (!m) return null;
  const out = item.result?.text ?? '';
  // Tower's reply to the sender (send.ts): "Message held for <to> (<reason>) …" or a delivery line.
  const held = /Message held for \S+ \(([^)]+)\)/.exec(out);
  const outcome = item.result === null ? null : held ? `held (${held[1]}), delivers when the prompt is clear` : item.result.isError ? 'failed' : 'sent';
  return { to: m[1], message: (m[2] ?? m[3] ?? m[4] ?? '').replace(/\\"/g, '"'), outcome };
}

function ToolItem({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
  const mail = outgoingMail(item);
  if (mail) {
    return (
      <Collapsible className="c2122-mail c2122-mail-out" testid="chat-mail-out" head={<><span className="c2122-mail-icon" aria-hidden="true">↗</span><span className="c2122-line">To {mail.to}: {mail.message.split('\n')[0]}</span><span className="c2122-time">{mail.outcome ?? 'sending…'}</span></>}>
        <RichText text={mail.message} />
        {item.result && <pre className="c2122-code">{item.result.text}</pre>}
      </Collapsible>
    );
  }
  const summary = toolSummary(item.name, item.input);
  const state = item.result === null ? 'running' : item.result.isError ? 'error' : 'done';
  const label = item.name === 'Task' || item.name === 'Agent' ? `Sub-agent${item.input.subagent_type ? ` (${String(item.input.subagent_type)})` : ''}` : item.name;
  return (
    <Collapsible
      className={`c2122-tool c2122-tool-${state}`}
      testid="chat-tool"
      head={<>
        <span className="c2122-tool-dot" aria-label={state}>{state === 'running' ? '◌' : state === 'error' ? '✗' : '●'}</span>
        <span className="c2122-tool-name">{label}</span>
        <span className="c2122-tool-arg">{summary}</span>
      </>}
    >
      {item.name === 'ExitPlanMode' && typeof item.input.plan === 'string'
        ? <RichText text={item.input.plan} />
        : <pre className="c2122-code">{JSON.stringify(item.input, null, 2)}</pre>}
      {item.result && <pre className={`c2122-code c2122-result${item.result.isError ? ' error' : ''}`}>{item.result.text || '(no output)'}</pre>}
    </Collapsible>
  );
}

function ItemView({ item }: { item: Item }) {
  switch (item.kind) {
    case 'prompt':
      return <div className="c2122-prompt" data-testid="chat-prompt"><RichText text={item.text} /><span className="c2122-time">{time(item.at)}</span></div>;
    case 'mail':
      return (
        <Collapsible className="c2122-mail" testid="chat-mail" head={<><span className="c2122-mail-icon" aria-hidden="true">✉</span><span className="c2122-line">{mailLine(item)}</span><span className="c2122-time">{time(item.at)}</span></>}>
          <div className="c2122-mail-meta">{item.from} · {item.verb.toLowerCase()} → {item.to} · {item.time}</div>
          <RichText text={item.body} />
          {item.reply && <div className="c2122-mail-meta">{item.reply}</div>}
        </Collapsible>
      );
    case 'notice':
      return (
        <Collapsible className="c2122-notice" testid="chat-notice" head={<><span className="c2122-notice-label">{item.label}</span><span className="c2122-line">{item.summary}</span></>}>
          <pre className="c2122-code">{item.body}</pre>
        </Collapsible>
      );
    case 'command':
      return (
        <Collapsible className="c2122-notice" testid="chat-command" head={<><span className="c2122-notice-label">{item.name}</span><span className="c2122-line">{item.args || item.output?.split('\n')[0] || ''}</span></>}>
          <pre className="c2122-code">{item.output ?? '(no output)'}</pre>
        </Collapsible>
      );
    case 'text':
      return <div className="c2122-text" data-testid="chat-text"><RichText text={item.text} /></div>;
    case 'thinking':
      return item.text
        ? <Collapsible className="c2122-thinking" testid="chat-thinking" head={<><span className="c2122-notice-label">Thinking</span><span className="c2122-line">{item.text.split('\n')[0]}</span></>}><RichText text={item.text} /></Collapsible>
        : <div className="c2122-thinking-empty">Thought{item.durationMs !== null ? ` for ${(item.durationMs / 1000).toFixed(1)} s` : ''} (the text is not recorded)</div>;
    case 'tool':
      return <ToolItem item={item} />;
    case 'compact':
      return <Collapsible className="c2122-notice" head={<><span className="c2122-notice-label">Compacted</span><span className="c2122-line">The conversation above was summarised</span></>}><RichText text={item.text} /></Collapsible>;
    case 'error':
      return <div className="c2122-error">{item.text}</div>;
    case 'image':
      return <div className="c2122-notice-inline">[image]</div>;
  }
}

function PermissionCard({ ask, onAnswer }: { ask: Ask; onAnswer: (a: Record<string, unknown>) => void }) {
  const plan = ask.tool === 'ExitPlanMode';
  const summary = toolSummary(ask.tool, ask.input ?? {});
  const canRemember = Array.isArray(ask.suggestions) && ask.suggestions.length > 0;
  return (
    <div className="c2122-ask" data-testid="chat-ask-permission" role="group" aria-label="Permission request">
      <div className="c2122-ask-title">{plan ? 'Claude has a plan and asks to start' : <>Claude wants to use <b>{ask.tool}</b></>}</div>
      {plan ? <div className="c2122-ask-plan"><RichText text={String(ask.input?.plan ?? '')} /></div> : summary && <pre className="c2122-code">{summary}</pre>}
      <div className="c2122-ask-actions">
        <button type="button" className="c2122-btn c2122-btn-primary" data-testid="chat-allow" onClick={() => onAnswer({ behavior: 'allow' })}>{plan ? 'Approve plan' : 'Allow'}</button>
        {canRemember && !plan && <button type="button" className="c2122-btn" onClick={() => onAnswer({ behavior: 'allow', always: true })}>Allow, don&apos;t ask again</button>}
        <button type="button" className="c2122-btn" data-testid="chat-deny" onClick={() => onAnswer({ behavior: 'deny' })}>{plan ? 'Keep planning' : 'Deny'}</button>
        <button type="button" className="c2122-btn c2122-btn-quiet" data-testid="chat-ask-terminal" onClick={() => onAnswer({ fallback: true })}>Answer in terminal</button>
      </div>
    </div>
  );
}

function QuestionCard({ ask, onAnswer }: { ask: Ask; onAnswer: (a: Record<string, unknown>) => void }) {
  const questions: Array<{ question: string; header?: string; multiSelect?: boolean; options: Array<{ label: string; description?: string }> }> = ask.input?.questions ?? [];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const single = questions.length === 1 && !questions[0].multiSelect;
  const choose = (q: string, label: string, multi: boolean) => {
    const next = { ...picked, [q]: multi ? (picked[q]?.includes(label) ? picked[q].filter((l) => l !== label) : [...(picked[q] ?? []), label]) : [label] };
    setPicked(next);
    if (single) onAnswer({ answers: { [q]: label } });
  };
  const complete = questions.every((q) => (picked[q.question] ?? []).length > 0);
  return (
    <div className="c2122-ask" data-testid="chat-ask-question" role="group" aria-label="Question">
      {questions.map((q) => (
        <div key={q.question} className="c2122-question">
          {q.header && <div className="c2122-ask-header">{q.header}</div>}
          <div className="c2122-ask-title">{q.question}</div>
          <div className="c2122-ask-options">
            {q.options.map((o) => (
              <button type="button" key={o.label} data-testid="chat-option" className={`c2122-option${picked[q.question]?.includes(o.label) ? ' picked' : ''}`} onClick={() => choose(q.question, o.label, !!q.multiSelect)}>
                <span className="c2122-option-label">{o.label}</span>
                {o.description && <span className="c2122-option-desc">{o.description}</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="c2122-ask-actions">
        {!single && <button type="button" className="c2122-btn c2122-btn-primary" disabled={!complete} onClick={() => onAnswer({ answers: Object.fromEntries(Object.entries(picked).map(([q, l]) => [q, l.join(', ')])) })}>Submit</button>}
        <button type="button" className="c2122-btn c2122-btn-quiet" data-testid="chat-ask-terminal" onClick={() => onAnswer({ fallback: true })}>Answer in terminal</button>
      </div>
    </div>
  );
}

interface ChatViewProps {
  stream: ChatStream;
  input: ReactNode;
  onOpenTerminal: () => void;
  /** Send raw keys to the agent's terminal (the mode switch is Shift+Tab). */
  onKeys: (data: string) => void;
  /** Working, as the wrapper judges it (Tower's state, corrected after an interrupt). */
  busy: boolean;
}

export function ChatView({ stream, input, onOpenTerminal, onKeys, busy }: ChatViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { model, served, asks } = stream;
  const [hideMail, setHideMail] = useState(false);
  const isMail = (i: Item) => i.kind === 'mail' || i.kind === 'notice' || (i.kind === 'tool' && outgoingMail(i) !== null);
  const mailCount = model.items.filter(isMail).length;
  const items = hideMail ? model.items.filter((i) => !isMail(i)) : model.items;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, asks.length, items[items.length - 1]]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => { stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  const working = busy;
  // Waiting on something the wrapper cannot see or answer: send the person to the terminal.
  const waitingInTerminal = served.activity === 'needs-input' && asks.length === 0;
  const answer = (ask: Ask) => (a: Record<string, unknown>) => {
    void stream.answer(ask.id, a);
    if (a.fallback) onOpenTerminal();
  };

  return (
    <div className="c2122-chat" data-testid="chat-view">
      <div className="c2122-bar">
        <span className={`c2122-status c2122-status-${served.activity ?? 'unknown'}`} data-testid="chat-status">
          {stream.status !== 'live' ? (stream.status === 'reconnecting' ? 'Reconnecting…' : 'Connecting…')
            : working ? 'Working…' : served.activity === 'needs-input' ? 'Needs you' : served.activity === 'idle' || served.activity === 'working' ? 'Idle' : '—'}
        </span>
        {mailCount > 0 && (
          <button type="button" className="c2122-btn c2122-btn-quiet" data-testid="chat-hide-mail" onClick={() => setHideMail(!hideMail)}>
            {hideMail ? `Show ${mailCount} mail and notices` : `Hide mail (${mailCount})`}
          </button>
        )}
        <span className="c2122-bar-spacer" />
        <button type="button" className="c2122-btn c2122-btn-quiet" data-testid="chat-mode" title="Switch mode (Shift+Tab in the terminal). The label is the mode of the latest turn." onClick={() => onKeys('\x1b[Z')}>
          Mode{model.mode ? `: ${model.mode}` : ''} ⇄
        </button>
        <button type="button" className="c2122-btn" data-testid="chat-open-terminal" onClick={onOpenTerminal}>Terminal</button>
      </div>
      <div className="c2122-scroll" ref={scrollRef} data-testid="chat-scroll">
        {items.length === 0 && <div className="c2122-empty">No conversation yet. It appears here as Claude Code records it.</div>}
        {items.map((item) => <ItemView key={item.key} item={item} />)}
        {working && <div className="c2122-working" aria-live="polite">Working…</div>}
      </div>
      {asks.map((ask) => (ask.kind === 'question'
        ? <QuestionCard key={ask.id} ask={ask} onAnswer={answer(ask)} />
        : <PermissionCard key={ask.id} ask={ask} onAnswer={answer(ask)} />))}
      {stream.status === 'live' && stream.session === null && model.items.length === 0 && (
        // Folder trust and sign-in come before any session file or hook: the page cannot see them.
        <div className="c2122-ask c2122-ask-fallback" data-testid="chat-no-session">
          <div className="c2122-ask-title">No conversation yet. If Claude Code is asking something at start (folder trust, sign-in), answer it in the terminal.</div>
          <div className="c2122-ask-actions"><button type="button" className="c2122-btn c2122-btn-primary" onClick={onOpenTerminal}>Open terminal</button></div>
        </div>
      )}
      {waitingInTerminal && (
        <div className="c2122-ask c2122-ask-fallback" data-testid="chat-waiting-terminal">
          <div className="c2122-ask-title">Claude is waiting for an answer in the terminal{served.needsInput?.tool ? `: ${served.needsInput.tool}` : ''}</div>
          {served.needsInput?.summary && <pre className="c2122-code">{served.needsInput.summary}</pre>}
          <div className="c2122-ask-actions"><button type="button" className="c2122-btn c2122-btn-primary" onClick={onOpenTerminal}>Open terminal</button></div>
        </div>
      )}
      {input}
    </div>
  );
}
