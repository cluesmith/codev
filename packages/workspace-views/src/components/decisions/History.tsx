import { useId } from 'react';
import type { DecisionHistoryTopic } from '@cluesmith/codev-types';
import { DECISIONS_HISTORY_QUERY_MAX } from '../../host.js';
import { useHistory } from '../../hooks/useHistory.js';
import type { HistoryCardState, HistoryHost } from '../../hooks/useHistory.js';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';
import { HistoryCard, HistoryTime } from './HistoryCard.js';

export const HISTORY_PLACEHOLDER = 'Search all history';
export const HISTORY_EMPTY_TEXT = 'Nothing has ended here yet.';
export const HISTORY_LINE_NOTE = 'Kept only as their line in the decisions file: nothing more to open.';
export const HISTORY_MORE_TEXT = 'More match than these fifty: add a word to narrow them.';

export function historyNoMatchText(query: string): string {
  return `Nothing matches “${query}”.`;
}

/** A topic's name in its row: its title, or its id when the title is empty. */
function nameOf(topic: DecisionHistoryTopic): string {
  return topic.title || topic.id;
}

/** The chevron the machine-wide Attention view's rows turn (lucide's chevron-right, drawn here). */
function Chevron() {
  return (
    <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

/**
 * How a kept topic ended: the owner's word in code type, "closed", or "done" for a request the owner ended.
 * A ruling with no word whose comment begins with a blank line has an empty word: it says "ruled".
 */
function HowEnded({ topic }: { topic: DecisionHistoryTopic }) {
  if (topic.outcome === 'ruled' && topic.word) {
    return <code className="decisions-history-word" title={topic.word}>{topic.word}</code>;
  }
  return <span>{topic.outcome === 'ended' ? 'done' : topic.outcome ?? ''}</span>;
}

function CardBody({ state }: { state: HistoryCardState | undefined }) {
  if (state === undefined || state.status === 'loading') return <div className="decisions-loading">Loading…</div>;
  if (state.status === 'failed') return <div className="decisions-error" role="alert">{state.message}</div>;
  return <HistoryCard card={state.card} />;
}

interface RowProps {
  topic: DecisionHistoryTopic;
  expanded: boolean;
  card: HistoryCardState | undefined;
  onToggle: (key: string) => void;
}

/** A kept topic: its chevron and title open it in place, as a row of the machine-wide Attention view does. */
function KeptRow({ topic, expanded, card, onToggle }: RowProps) {
  const bodyId = useId();
  const name = nameOf(topic);
  const toggle = () => onToggle(topic.key);
  return (
    <li className="decisions-history-row" data-expanded={expanded ? 'true' : undefined}>
      <div className="decisions-history-head">
        <button
          type="button"
          className="decisions-history-chevron"
          aria-expanded={expanded}
          aria-controls={expanded ? bodyId : undefined}
          aria-label={`${expanded ? 'Hide' : 'Show'} ${name}`}
          onClick={toggle}
        >
          <Chevron />
        </button>
        <div className="decisions-history-main">
          {/* The title opens the row too, for a pointer; the button before it is the control. */}
          <span className="decisions-history-title" onClick={toggle}>{name}</span>
          <span className="decisions-history-meta">
            <HowEnded topic={topic} />
            {topic.at !== null && <HistoryTime at={topic.at} />}
          </span>
        </div>
      </div>
      {expanded && <div id={bodyId} className="decisions-history-body"><CardBody state={card} /></div>}
    </li>
  );
}

interface TopicsProps {
  topics: readonly DecisionHistoryTopic[];
  openRows: ReadonlySet<string>;
  cards: ReadonlyMap<string, HistoryCardState>;
  onToggle: (key: string) => void;
}

/**
 * The rows: kept topics, then (Tower answers them last) the lines of `## Ruled` the log does not hold, each
 * rendered as the Closed list rendered the section, under one note that there is nothing more to open.
 */
function Topics({ topics, openRows, cards, onToggle }: TopicsProps) {
  const kept = topics.filter(topic => topic.type !== 'line');
  const lines = topics.filter(topic => topic.type === 'line');
  return (
    <>
      {kept.length > 0 && (
        <ul className="decisions-history-list" aria-label="Topics">
          {kept.map(topic => (
            <KeptRow key={topic.key} topic={topic} expanded={openRows.has(topic.key)} card={cards.get(topic.key)} onToggle={onToggle} />
          ))}
        </ul>
      )}
      {lines.length > 0 && (
        <>
          <p className="decisions-history-note">{HISTORY_LINE_NOTE}</p>
          <ul className="decisions-history-list" aria-label="Lines of ## Ruled">
            {lines.map(topic => (
              <li key={topic.key} className="decisions-history-row decisions-history-line">
                <DecisionsMarkdown source={topic.line ?? topic.title} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/**
 * Spec 2338: the one box. As the owner types, the rows under it narrow to the topics that match, which
 * Tower finds among all of them; a tap on a row's title opens it in place. Its clear button (a search
 * box's own) brings back the last fifty. A drop-down of matching titles was built, judged at phone width
 * and removed by the architect: it repeated the narrowed rows over them.
 */
function SearchBox({ text, onEdit }: { text: string; onEdit: (text: string) => void }) {
  return (
    <input
      type="search"
      className="decisions-history-box"
      aria-label={HISTORY_PLACEHOLDER}
      placeholder={HISTORY_PLACEHOLDER}
      maxLength={DECISIONS_HISTORY_QUERY_MAX}
      autoComplete="off"
      spellCheck={false}
      enterKeyHint="search"
      value={text}
      onChange={event => onEdit(event.target.value)}
    />
  );
}

/** What the group shows under the box: the list, or what stands in for it. */
function Listing({ history }: { history: ReturnType<typeof useHistory> }) {
  const { list, error, openRows, cards, toggleRow } = history;
  const rows = { openRows, cards, onToggle: toggleRow };
  if (list === null) return error === null ? <div className="decisions-loading">Loading…</div> : null;
  if (list.topics.length === 0) {
    return <div className="decisions-history-empty">{list.query === '' ? HISTORY_EMPTY_TEXT : historyNoMatchText(list.query)}</div>;
  }
  return (
    <>
      <Topics topics={list.topics} {...rows} />
      {list.query !== '' && list.more && <p className="decisions-history-more">{HISTORY_MORE_TEXT}</p>}
    </>
  );
}

/**
 * Spec 2338: the Attention page's History: what has ended in this workspace, newest first, at most fifty,
 * and one box that searches all of it on Tower. Closed on every mount, with no count; nothing is read
 * while it is closed. It is shown for a host that offers History (D11), in place of the Closed list.
 */
export function History({ host, version }: { host: HistoryHost; version: string }) {
  const history = useHistory(host, version);
  const { open, setOpen, text, edit, error } = history;
  return (
    <details className="decisions-history" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>History</summary>
      {open && (
        <div className="decisions-history-content">
          <SearchBox text={text} onEdit={edit} />
          {error !== null && <div className="decisions-error" role="alert">{error}</div>}
          <Listing history={history} />
        </div>
      )}
    </details>
  );
}
