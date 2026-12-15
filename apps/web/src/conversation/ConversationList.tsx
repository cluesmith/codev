/**
 * The conversation in one column (Spec 2136, R5.12, R5.13, R14.1): every item left-aligned in a `log`
 * region, and the controls the view's menu holds: the fold control (Default / Expand all / Collapse
 * all) and "Also show" (Issue #2258), a checkbox for each kind drawn only when the person chooses. A run
 * of items not shown is one "N steps hidden" line where it was, which shows the run in place.
 *
 * The cards are rows of the same column (R6, R9.9, R10.3): the live cards (open ones at the end, a
 * frozen one where it froze, `model/cards.ts`), then the start-up card while there is no record, then
 * "waiting in the terminal" while Claude Code asks there.
 *
 * The lines the page sent (Spec 2141 D3) follow the conversation's rows, each drawn as the person's
 * prompt; a queued item of the record that is one of them is drawn as that line, not twice.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { StartupCard } from './cards/StartupCard.js';
import { WaitingCard, type NeedsInput } from './cards/WaitingCard.js';
import { LiveCardView } from './LiveCard.js';
import { SHOW_GROUPS, type ShowGroup } from './model/alsoShow.js';
import { placeLiveCards } from './model/cards.js';
import { FOLD_POSITIONS, type FoldPosition } from './model/fold.js';
import { layoutConversation, type ConversationModel } from './model/items.js';
import type { LiveCardState } from './streams.js';
import { ExplainContext, type ExplainCommand } from './explain/Explain.js';
import { FoldContext } from './Foldable.js';
import { OpenTerminalContext } from './OpenTerminal.js';
import { ConversationRowView } from './items/Row.js';
import { OpenRunContext, ReturnedView } from './items/Other.js';
import { SentLineView, type DrawnLine } from './input/SentLine.js';
import type { ConversationPrefs } from './usePrefs.js';
import './conversation.css';

const POSITION_LABEL: Record<FoldPosition, string> = {
  default: 'Default',
  expanded: 'Expand all',
  collapsed: 'Collapse all',
};

const SHOW_LABEL: Record<ShowGroup, string> = {
  tools: 'Tool calls',
  thinking: 'Thinking',
  messages: 'Messages between agents',
  compaction: 'Compaction notes',
};

/** The fold control's three positions, and "Also show". */
export function ConversationControls({ prefs }: { prefs: ConversationPrefs }) {
  return (
    <div className="cv-controls">
      <div className="cv-fold-control" role="group" aria-label="Open or close items">
        {FOLD_POSITIONS.map(position => (
          <button
            key={position}
            type="button"
            className="cv-control"
            aria-pressed={prefs.fold.position === position}
            onClick={() => prefs.setFoldPosition(position)}
          >
            {POSITION_LABEL[position]}
          </button>
        ))}
      </div>
      <fieldset className="cv-also-show">
        <legend>Also show</legend>
        {SHOW_GROUPS.map(group => (
          <label key={group} className="cv-also-show-choice">
            <input type="checkbox" checked={prefs.alsoShow[group]} onChange={event => prefs.setAlsoShow(group, event.target.checked)} />
            {SHOW_LABEL[group]}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

export interface ConversationListProps {
  model: ConversationModel;
  /** The entries the model was built from: a frozen card's place is found among them. */
  entries?: readonly ConversationEntry[];
  live?: readonly LiveCardState[];
  /** The session has no record yet (R3.9): the start-up card. */
  startup?: boolean;
  /** With `startup`: Tower cannot tell which session it is (Issue #2252), so the card says not found. */
  sessionNotFound?: boolean;
  /** Claude Code is asking in the terminal (R9.9). */
  waiting?: NeedsInput | null;
  /** The session the items belong to, when it replaced an earlier one in this view (R3.2). */
  newSession: string | null;
  prefs: ConversationPrefs;
  /** Switches this tab to its terminal: Open terminal beside what only the terminal has (R4.3, R4.4). */
  openTerminal: () => void;
  /** Asks for a shell command's explanation (Spec 2289); null, the default, draws no Explain button. */
  explain?: ExplainCommand | null;
  /** The lines the page sent that the record does not show yet (Spec 2141 D3). */
  sent?: readonly DrawnLine[];
  /** Press Enter in the terminal, for a sent line Claude Code has not taken (R8.11). */
  pressEnter?: () => void;
  /** The record's queued items that are lines the page sent: drawn as those lines instead. */
  hiddenQueued?: ReadonlySet<string>;
}

const NO_ENTRIES: readonly ConversationEntry[] = [];
const NO_CARDS: readonly LiveCardState[] = [];
const NO_LINES: readonly DrawnLine[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

export function ConversationList({
  model,
  entries = NO_ENTRIES,
  live = NO_CARDS,
  startup = false,
  sessionNotFound = false,
  waiting = null,
  newSession,
  prefs,
  openTerminal,
  explain = null,
  sent = NO_LINES,
  pressEnter,
  hiddenQueued = NO_IDS,
}: ConversationListProps) {
  const { rows } = useMemo(
    () => layoutConversation(
      hiddenQueued.size === 0 ? model.items : model.items.filter(item => !(item.kind === 'queued' && hiddenQueued.has(item.id))),
      { alsoShow: prefs.alsoShow, opened: prefs.opened, newSession },
    ),
    [model.items, hiddenQueued, prefs.alsoShow, prefs.opened, newSession],
  );
  const placed = useMemo(() => placeLiveCards(rows, entries, live), [rows, entries, live]);
  const newestOpen = live.filter(card => !card.frozen).at(-1)?.id ?? null;
  const fold = useMemo(() => ({ fold: prefs.fold, toggleItem: prefs.toggleItem }), [prefs.fold, prefs.toggleItem]);
  const openRun = useOpenRun(prefs.openRun);
  return (
    <OpenTerminalContext.Provider value={openTerminal}>
      <ExplainContext.Provider value={explain}>
        <OpenRunContext.Provider value={openRun.open}>
          <FoldContext.Provider value={fold}>
            <div ref={openRun.list} className="cv-list" role="log" aria-live="polite" aria-label="Conversation">
              {placed.map(item => item.type === 'row'
                ? <ConversationRowView key={item.row.id} row={item.row} />
                : <LiveCardView key={`live:${item.card.id}`} card={item.card} newest={item.card.id === newestOpen} />)}
              {sent.map(line => <SentLineView key={`sent:${line.key}`} line={line} pressEnter={pressEnter} />)}
              {model.returnedToTerminal !== null && <ReturnedView returned={model.returnedToTerminal} />}
              {startup && <StartupCard notFound={sessionNotFound} />}
              {waiting !== null && <WaitingCard needs={waiting} />}
            </div>
          </FoldContext.Provider>
        </OpenRunContext.Provider>
      </ExplainContext.Provider>
    </OpenTerminalContext.Provider>
  );
}

/**
 * A hidden run opened in place: once it is drawn, its first item is brought into view and the focus,
 * which was on the line that went, moves to the first control of the items shown, or to the first item
 * when they have none. Run after the scroller has placed the reader, so a reader kept at the bottom
 * still sees where the run starts.
 */
function useOpenRun(openRun: ConversationPrefs['openRun']) {
  const list = useRef<HTMLDivElement>(null);
  const opened = useRef<readonly string[] | null>(null);
  const open = useCallback((itemIds: readonly string[]) => {
    opened.current = itemIds;
    openRun(itemIds);
  }, [openRun]);
  useEffect(() => {
    const ids = opened.current;
    if (ids === null || list.current === null) return;
    opened.current = null;
    const articles = ids.flatMap(id => list.current?.querySelector<HTMLElement>(`:scope > article[data-item-id="${CSS.escape(id)}"]`) ?? []);
    const first = articles[0];
    if (first === undefined) return;
    first.scrollIntoView({ block: 'nearest' });
    const control = articles.flatMap(article => article.querySelector<HTMLElement>('button') ?? [])[0];
    if (control !== undefined) control.focus({ preventScroll: true });
    else {
      // A run with no control of its own (a queued message): its first item takes the focus.
      first.tabIndex = -1;
      first.focus({ preventScroll: true });
    }
  });
  return { list, open };
}
