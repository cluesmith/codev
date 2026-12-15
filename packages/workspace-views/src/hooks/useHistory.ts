import { useCallback, useEffect, useRef, useState } from 'react';
import type { DecisionHistoryCard, DecisionHistoryTopic } from '@cluesmith/codev-types';
import { DECISIONS_HISTORY_QUERY_MAX } from '../host.js';
import type { DecisionsViewHost } from '../host.js';

/** Spec 2338: how long the box waits after the owner's last change before History reads (a quarter second). */
export const HISTORY_PAUSE_MS = 250;

/** Spec 2338: a host that offers History: both of its members. */
export type HistoryHost = DecisionsViewHost & Required<Pick<DecisionsViewHost, 'history' | 'historyTopic'>>;

/** Spec 2338 (D11): whether a host offers History. Only one that gives both members does. */
export function offersHistory(host: DecisionsViewHost): host is HistoryHost {
  return host.history !== undefined && host.historyTopic !== undefined;
}

/** What History lists: Tower's answer to the read of `query` (the box's text, trimmed; '' for the latest). */
export interface HistoryList {
  query: string;
  topics: readonly DecisionHistoryTopic[];
  more: boolean;
}

/** An open row's card: being read, read, or why it was not. */
export type HistoryCardState =
  | { status: 'loading' }
  | { status: 'card'; card: DecisionHistoryCard }
  | { status: 'failed'; message: string };

/**
 * What the box takes when a topic is chosen: its title, cut to the most the box sends. Never half of a
 * surrogate pair, which would match nothing; a cut word still matches, since a word may be part of a
 * longer one.
 */
export function boxText(title: string): string {
  if (title.length <= DECISIONS_HISTORY_QUERY_MAX) return title;
  const cut = title.slice(0, DECISIONS_HISTORY_QUERY_MAX);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * Spec 2338: the History group's state and reads.
 *
 * - The list is read when the group opens, a quarter second after the box's text last changed, and
 *   when the page's document `version` changes while the group is open. Never while it is closed, and
 *   never while a chosen topic is shown: that topic has ended and is shown by its key.
 * - Only the answer to the latest read is applied, and only while the box still holds what it
 *   answers. A refused or failed read keeps the list last shown, with its message.
 * - A row's card is read when the row is opened, and kept as read until the row is closed; opening it
 *   again reads it again.
 * - Closing the group keeps the box, the chosen topic and the open rows.
 *
 * `host` is called through itself, so a class instance keeps its `this`.
 */
export function useHistory(host: HistoryHost, version: string) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<DecisionHistoryTopic | null>(null);
  const [list, setList] = useState<HistoryList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
  const [cards, setCards] = useState<ReadonlyMap<string, HistoryCardState>>(() => new Map());

  const query = text.trim();
  /** The query of the last read started: a read for any other waits for the pause. */
  const asked = useRef('');
  /** Each read takes the next number; an answer is applied only to the latest. */
  const generation = useRef(0);
  /** What the box holds now, for an answer that lands later. */
  const current = useRef(query);
  current.current = query;
  /** Each open row's card read, by its key; a closed row has none, so a late card for it is dropped. */
  const cardReads = useRef(new Map<string, number>());
  const nextCardRead = useRef(0);

  /** Whether the group was open, and the document's version, when the reads were last considered. */
  const lastRun = useRef({ open: false, version });

  const showingChosen = chosen !== null;
  useEffect(() => {
    const before = lastRun.current;
    lastRun.current = { open, version };
    if (!open || showingChosen) return;
    const read = () => {
      asked.current = query;
      const mine = ++generation.current;
      void host.history(query).then(result => {
        if (mine !== generation.current || query !== current.current) return;
        if (result.kind === 'topics') {
          setList({ query, topics: result.topics, more: result.more });
          setError(null);
        } else {
          setError(result.message);
        }
      });
    };
    // At once on opening and when the document changed; after the pause when only the box did.
    if (query === asked.current || !before.open || before.version !== version) {
      read();
      return;
    }
    const timer = setTimeout(read, HISTORY_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [open, showingChosen, query, version, host]);

  const readCard = useCallback((key: string) => {
    const mine = ++nextCardRead.current;
    cardReads.current.set(key, mine);
    setCards(prev => new Map(prev).set(key, { status: 'loading' }));
    void host.historyTopic(key).then(result => {
      if (cardReads.current.get(key) !== mine) return;
      const state: HistoryCardState = result.kind === 'topic'
        ? { status: 'card', card: result.topic }
        : { status: 'failed', message: result.message };
      setCards(prev => new Map(prev).set(key, state));
    });
  }, [host]);

  const openRow = useCallback((key: string) => {
    if (openRows.has(key)) return;
    setOpenRows(new Set(openRows).add(key));
    readCard(key);
  }, [openRows, readCard]);

  const toggleRow = useCallback((key: string) => {
    if (!openRows.has(key)) {
      openRow(key);
      return;
    }
    const rows = new Set(openRows);
    rows.delete(key);
    setOpenRows(rows);
    cardReads.current.delete(key);
    setCards(prev => {
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, [openRows, openRow]);

  /** The owner typed, deleted or cleared: back to the list the box's text gives. */
  const edit = useCallback((next: string) => {
    setText(next);
    setChosen(null);
  }, []);

  /** A suggestion chosen: that topic alone, a kept one open, the box holding its title. */
  const choose = useCallback((topic: DecisionHistoryTopic) => {
    setText(boxText(topic.title || topic.id));
    setChosen(topic);
    if (topic.type !== 'line') openRow(topic.key);
  }, [openRow]);

  return { open, setOpen, text, edit, chosen, choose, list, error, openRows, cards, toggleRow };
}
