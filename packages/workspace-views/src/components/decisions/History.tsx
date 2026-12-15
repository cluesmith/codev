import { useEffect, useId, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { DecisionHistoryTopic } from '@cluesmith/codev-types';
import { DECISIONS_HISTORY_QUERY_MAX } from '../../host.js';
import { useHistory } from '../../hooks/useHistory.js';
import type { HistoryCardState, HistoryHost, HistoryList } from '../../hooks/useHistory.js';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';
import { HistoryCard, HistoryTime } from './HistoryCard.js';

/** Spec 2338: the most titles the box suggests. */
export const HISTORY_SUGGESTIONS_MAX = 8;

export const HISTORY_PLACEHOLDER = 'Search all history';
export const HISTORY_EMPTY_TEXT = 'Nothing has ended here yet.';
export const HISTORY_LINE_NOTE = 'Kept only as their line in the decisions file: nothing more to open.';
export const HISTORY_MORE_TEXT = 'More match than these fifty: add a word to narrow them.';

export function historyNoMatchText(query: string): string {
  return `Nothing matches “${query}”.`;
}

/** A topic's name in a row or a suggestion: its title, or its id when the title is empty. */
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

/** How a kept topic ended: the owner's word in code type, "closed", or "done" for a request the owner ended. */
function HowEnded({ topic }: { topic: DecisionHistoryTopic }) {
  if (topic.outcome === 'ruled' && topic.word !== null) {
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

interface SearchBoxProps {
  text: string;
  onEdit: (text: string) => void;
  /** The titles to suggest, at most {@link HISTORY_SUGGESTIONS_MAX}. */
  suggestions: readonly DecisionHistoryTopic[];
  onChoose: (topic: DecisionHistoryTopic) => void;
}

/**
 * Spec 2338 (D10): the one box, a combobox. While it has focus and text, the titles that match drop under
 * it; arrow keys move through them, Enter or a press chooses one, Escape or a press elsewhere closes them.
 * An option keeps the box's focus when pressed, and is chosen on the click, which a tap fires too, so a
 * finger that starts a scroll on the list chooses nothing.
 */
function SearchBox({ text, onEdit, suggestions, onChoose }: SearchBoxProps) {
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const showing = focused && !dismissed && text.trim() !== '' && suggestions.length > 0;
  const optionId = (index: number) => `${listId}-option-${index}`;

  // A new set of suggestions starts with none chosen.
  const keys = suggestions.map(topic => topic.key).join('\n');
  useEffect(() => setActive(-1), [keys]);

  const choose = (topic: DecisionHistoryTopic) => {
    setDismissed(true);
    setActive(-1);
    onChoose(topic);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const count = suggestions.length;
    if (!showing) {
      // Escape's default in a search box is to clear it: only with nothing open to close.
      if (event.key === 'ArrowDown' && count > 0 && text.trim() !== '') {
        event.preventDefault();
        setDismissed(false);
        setActive(0);
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive(index => (index + 1) % count);
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActive(index => (index <= 0 ? count - 1 : index - 1));
        break;
      case 'Enter':
        if (active >= 0 && active < count) {
          event.preventDefault();
          choose(suggestions[active]);
        }
        break;
      case 'Escape':
        event.preventDefault();
        setDismissed(true);
        setActive(-1);
        break;
    }
  };

  return (
    <div className="decisions-history-search">
      <input
        type="search"
        role="combobox"
        className="decisions-history-box"
        aria-label={HISTORY_PLACEHOLDER}
        placeholder={HISTORY_PLACEHOLDER}
        maxLength={DECISIONS_HISTORY_QUERY_MAX}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={listId}
        aria-activedescendant={showing && active >= 0 ? optionId(active) : undefined}
        value={text}
        onChange={event => {
          setDismissed(false);
          setActive(-1);
          onEdit(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setActive(-1);
        }}
      />
      <ul id={listId} role="listbox" aria-label="Matching titles" className="decisions-history-suggestions" hidden={!showing}>
        {showing && suggestions.map((topic, index) => (
          <li
            key={topic.key}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            className="decisions-history-suggestion"
            onMouseDown={event => event.preventDefault()}
            onClick={() => choose(topic)}
          >
            <span className="decisions-history-suggestion-title">{nameOf(topic)}</span>
            {topic.at !== null && <HistoryTime at={topic.at} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The titles to suggest from the list last read: those whose title or id holds every word of a search. */
function suggestionsOf(list: HistoryList | null): DecisionHistoryTopic[] {
  if (list === null || list.query === '') return [];
  return list.topics.filter(topic => topic.inTitle === true).slice(0, HISTORY_SUGGESTIONS_MAX);
}

/** What the group shows under the box: a chosen topic alone, or the list, or what stands in for it. */
function Listing({ history }: { history: ReturnType<typeof useHistory> }) {
  const { chosen, list, error, openRows, cards, toggleRow } = history;
  const rows = { openRows, cards, onToggle: toggleRow };
  if (chosen !== null) return <Topics topics={[chosen]} {...rows} />;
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
  const { open, setOpen, text, edit, chosen, choose, list, error } = history;
  return (
    <details className="decisions-history" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>History</summary>
      {open && (
        <div className="decisions-history-content">
          <SearchBox text={text} onEdit={edit} suggestions={chosen === null ? suggestionsOf(list) : []} onChoose={choose} />
          {error !== null && <div className="decisions-error" role="alert">{error}</div>}
          <Listing history={history} />
        </div>
      )}
    </details>
  );
}
