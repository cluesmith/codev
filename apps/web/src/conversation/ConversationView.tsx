/**
 * The conversation view of one agent's tab (Spec 2136, R2.4–R2.6, R3, R5.6, R5.11, R6, R7.1, R11.5,
 * R14.1), loaded lazily: a page with the setting off never fetches this chunk.
 *
 * The header holds what the stream is doing when it is not live, and "View options": the fold control,
 * Hide messages, and "Not yet checked against Claude Code <version>" when the release check has not
 * passed that version. Its right end is left for the tab's one switch, the Conversation control, which
 * the pane draws over both views and which also turns the view off (Issue #2226). Below it the list,
 * with "Show earlier" above the first item, the live cards, the start-up and "waiting in the terminal"
 * cards, and "New below ↓" when items arrive below a reader who is not at the bottom; under the list,
 * the state line (where step 2's box will be).
 *
 * Announced politely: new items (the list is a polite log) and "Reply complete" when a formatted reply
 * replaces its live card; the live card's own updates are not (R14.1).
 *
 * Given its terminal's link (Spec 2141), the view keeps a line channel on it for the box: it asks the
 * terminal's Tower whether it takes lines, and `data-lines` on the view says what it answered.
 */

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TerminalLink } from '../components/terminalLink.js';
import { LineChannel, type LineChannelSnapshot } from './input/lineChannel.js';
import { ConversationControls, ConversationList } from './ConversationList.js';
import { buildConversation } from './model/items.js';
import { ScrollKeeper } from './ScrollKeeper.js';
import { StateLine } from './StateLine.js';
import { useNow } from './useNow.js';
import { conversationStreams, type ConversationFeed, type FeedSnapshot, type PaneId } from './streams.js';
import type { TabMode } from './storage.js';
import { useConversationPrefs } from './usePrefs.js';
import './conversation.css';

/** Why the view gave the tab back to its terminal. */
export type HandedBack = 'unsupported' | 'misfit';

/** What Tower said of a session it could not read (R11.2), for the tab's banner. */
export interface MisfitDetail {
  reason: string;
  version: string;
}

/** How long "Reply complete" stays in its region before it is cleared, so the next one is heard again. */
export const ANNOUNCE_CLEAR_MS = 3_000;

export interface ConversationViewProps {
  terminalId: string;
  pane: PaneId;
  /** The tab is in view in its pane, in Conversation mode: its stream is wanted. */
  shown: boolean;
  onSwitch(mode: TabMode): void;
  /** Tower said the view is not offered for this terminal, or could not read its record (R11.2). */
  onHandedBack(reason: HandedBack, misfit: MisfitDetail | null): void;
  /** The terminal's connection, lent for the box's lines (Spec 2141). */
  link?: TerminalLink;
}

const NO_FEED = (): (() => void) => () => {};
const EMPTY: FeedSnapshot | null = null;
const NO_LINES: LineChannelSnapshot | null = null;

/** The header's few words for a stream that is not live. */
function streamWords(snapshot: FeedSnapshot, now: number): string {
  switch (snapshot.status) {
    case 'idle':
    case 'connecting':
      return 'Connecting…';
    case 'reconnecting': {
      const seconds = snapshot.retryAt === null ? 0 : Math.max(0, Math.ceil((snapshot.retryAt - now) / 1000));
      return seconds > 0 ? `Reconnecting in ${seconds} s…` : 'Reconnecting…';
    }
    case 'live':
      // No record yet is said by the start-up card in the list (R10.3).
      return '';
    default:
      return '';
  }
}

/** The menu's note about Claude Code's version (R11.5), or null when there is nothing to say. */
export function versionNote(snapshot: Pick<FeedSnapshot, 'version' | 'verified'>): string | null {
  if (snapshot.verified || snapshot.version === null) return null;
  return `Not yet checked against Claude Code ${snapshot.version}`;
}

export default function ConversationView({ terminalId, pane, shown, onSwitch, onHandedBack, link }: ConversationViewProps) {
  const streams = conversationStreams();
  const [feed, setFeed] = useState<ConversationFeed | null>(null);
  const lines = useLineChannel(link);

  useEffect(() => {
    const held = streams.acquire(terminalId);
    setFeed(held);
    return () => streams.release(held);
  }, [streams, terminalId]);

  useEffect(() => {
    if (feed === null || !shown) return;
    streams.show(pane, feed);
    return () => streams.hide(pane, feed);
  }, [streams, feed, pane, shown]);

  const snapshot = useSyncExternalStore(feed?.subscribe ?? NO_FEED, feed?.snapshot ?? (() => EMPTY));

  const misfit = snapshot?.misfit ?? null;
  useEffect(() => {
    if (snapshot?.status === 'unsupported') onHandedBack('unsupported', null);
    else if (snapshot?.status === 'misfit') onHandedBack('misfit', misfit);
  }, [snapshot?.status, misfit, onHandedBack]);

  if (feed === null || snapshot === null) return <div className="cv-view" />;
  return (
    <FeedView
      key={feed.terminalId}
      feed={feed}
      snapshot={snapshot}
      shown={shown}
      onSwitch={onSwitch}
      lines={lines}
    />
  );
}

/** The line channel on the terminal's link while the view has one, and what it says. */
function useLineChannel(link: TerminalLink | undefined): LineChannelSnapshot | null {
  const [channel, setChannel] = useState<LineChannel | null>(null);
  useEffect(() => {
    if (link === undefined) return;
    const made = new LineChannel(link);
    setChannel(made);
    return () => {
      made.dispose();
      setChannel(null);
    };
  }, [link]);
  return useSyncExternalStore(channel?.subscribe ?? NO_FEED, channel?.snapshot ?? (() => NO_LINES));
}

interface FeedViewProps {
  feed: ConversationFeed;
  snapshot: FeedSnapshot;
  shown: boolean;
  onSwitch(mode: TabMode): void;
  lines: LineChannelSnapshot | null;
}

function FeedView({ feed, snapshot, shown, onSwitch, lines }: FeedViewProps) {
  const prefs = useConversationPrefs();
  const model = useMemo(() => buildConversation(snapshot.entries), [snapshot.entries]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newBelow, setNewBelow] = useState(false);
  const keeper = useRef<ScrollKeeper>(null);
  const menuId = useId();
  const now = useNow(snapshot.status === 'reconnecting');
  const words = streamWords(snapshot, now);
  const note = versionNote(snapshot);
  const announcement = useReplyComplete(snapshot.swapped.revision);
  const state = snapshot.agentState;
  const waiting = state?.activity === 'needs-input' ? state.needsInput ?? {} : null;
  const startup = snapshot.status === 'live' && snapshot.recordFound === false && snapshot.entries.length === 0;
  // Anything the list draws: entries, a live card's text or state, a card appearing or going.
  const contentRevision = `${snapshot.entriesRevision}:${liveKey(snapshot.live)}:${startup ? 's' : ''}:${waiting === null ? '' : 'w'}`;

  // `data-newest` (the newest entry the page holds) and `data-record-found` are what a browser suite on
  // a real Tower reads to know the page has what the record holds (Spec 2136, phase 9).
  const newest = snapshot.entries[snapshot.entries.length - 1]?.uuid;
  return (
    <div
      className="cv-view"
      data-entries={snapshot.entries.length}
      data-newest={newest}
      data-record-found={snapshot.recordFound === null ? undefined : String(snapshot.recordFound)}
      data-lines={lines?.readiness}
    >
      <div className="cv-header">
        <span className="cv-stream-status" role="status">{words}</span>
        <button
          type="button"
          className="cv-control cv-menu-button"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          onClick={() => setMenuOpen(open => !open)}
        >
          View options
        </button>
      </div>
      {menuOpen && (
        <div className="cv-menu" id={menuId} role="region" aria-label="View options">
          <ConversationControls prefs={prefs} />
          {note !== null && <p className="cv-menu-note">{note}</p>}
        </div>
      )}
      <div className="cv-view-body">
        <ScrollKeeper
          ref={keeper}
          contentRevision={contentRevision}
          swapRevision={snapshot.swapped.revision}
          swappedIds={snapshot.swapped.ids}
          shown={shown}
          onNewBelow={setNewBelow}
        >
          <Earlier feed={feed} snapshot={snapshot} />
          <ConversationList
            model={model}
            entries={snapshot.entries}
            live={snapshot.live}
            startup={startup}
            waiting={waiting}
            newSession={snapshot.newSession}
            prefs={prefs}
            openTerminal={() => onSwitch('terminal')}
          />
        </ScrollKeeper>
        {newBelow && (
          <button type="button" className="cv-control cv-new-below" onClick={() => keeper.current?.scrollToBottom()}>
            New below ↓
          </button>
        )}
      </div>
      <StateLine state={state} agentId={snapshot.agent?.id ?? null} />
      <div className="cv-sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
    </div>
  );
}

/** What the list draws of the live cards, as one string: changes whenever a card does. */
function liveKey(cards: FeedSnapshot['live']): string {
  return cards.map(card => `${card.id}|${card.event.text?.length ?? 0}|${card.event.more === true ? 1 : 0}|${card.frozen ? 1 : 0}|${card.event.mode}`).join(',');
}

/**
 * "Reply complete" while a swap is recent: said when the formatted reply replaces its live card, then
 * cleared, so the next swap is announced again (R14.1).
 */
function useReplyComplete(revision: number): string {
  const [text, setText] = useState('');
  const first = useRef(revision);
  useEffect(() => {
    if (revision === first.current) return;
    setText('Reply complete');
    const timer = setTimeout(() => setText(''), ANNOUNCE_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [revision]);
  return text;
}

/** "Show earlier", while there is more before the first item held (R5.11). */
function Earlier({ feed, snapshot }: { feed: ConversationFeed; snapshot: FeedSnapshot }) {
  if (!snapshot.hasEarlier) return null;
  const loading = snapshot.earlier === 'loading';
  return (
    <div className="cv-earlier">
      <button type="button" className="cv-control" disabled={loading} onClick={() => void feed.loadEarlier()}>
        {loading ? 'Loading earlier…' : 'Show earlier'}
      </button>
      {snapshot.earlier === 'failed' && (
        <span className="cv-menu-error" role="alert">Earlier items could not be read: {snapshot.earlierError}</span>
      )}
    </div>
  );
}
