/**
 * The conversation view of one agent's tab (Spec 2136, R2.4–R2.6, R3, R5.6, R5.11, R11.5), loaded
 * lazily: a page with the setting off never fetches this chunk.
 *
 * The header holds the Conversation | Terminal switch, what the stream is doing when it is not live,
 * and "View options": the fold control, Hide messages, "Not yet checked against Claude Code <version>"
 * when the release check has not passed that version, and turning the view off. Below it the list,
 * with "Show earlier" above the first item and "New below ↓" when items arrive below a reader who is
 * not at the bottom.
 */

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ConversationControls, ConversationList } from './ConversationList.js';
import { buildConversation } from './model/items.js';
import { ScrollKeeper } from './ScrollKeeper.js';
import { conversationStreams, type ConversationFeed, type FeedSnapshot, type PaneId } from './streams.js';
import type { TabMode } from './storage.js';
import { useConversationPrefs } from './usePrefs.js';
import './conversation.css';

/** Why the view gave the tab back to its terminal. */
export type HandedBack = 'unsupported' | 'misfit';

export interface ConversationViewProps {
  terminalId: string;
  pane: PaneId;
  /** The tab is in view in its pane, in Conversation mode: its stream is wanted. */
  shown: boolean;
  mode: TabMode;
  onSwitch(mode: TabMode): void;
  /** Tower said the view is not offered for this terminal, or could not read its record (R11.2). */
  onHandedBack(reason: HandedBack): void;
  /** Turning the view off for every agent and every device, and how that is going. */
  turnOff: { run(): void; writing: boolean; error: string | null };
}

const NO_FEED = (): (() => void) => () => {};
const EMPTY: FeedSnapshot | null = null;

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
      return snapshot.recordFound === false ? 'No conversation record yet' : '';
    default:
      return '';
  }
}

/** The menu's note about Claude Code's version (R11.5), or null when there is nothing to say. */
export function versionNote(snapshot: Pick<FeedSnapshot, 'version' | 'verified'>): string | null {
  if (snapshot.verified || snapshot.version === null) return null;
  return `Not yet checked against Claude Code ${snapshot.version}`;
}

export default function ConversationView({ terminalId, pane, shown, mode, onSwitch, onHandedBack, turnOff }: ConversationViewProps) {
  const streams = conversationStreams();
  const [feed, setFeed] = useState<ConversationFeed | null>(null);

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

  useEffect(() => {
    if (snapshot?.status === 'unsupported') onHandedBack('unsupported');
    else if (snapshot?.status === 'misfit') onHandedBack('misfit');
  }, [snapshot?.status, onHandedBack]);

  if (feed === null || snapshot === null) return <div className="cv-view" />;
  return (
    <FeedView
      key={feed.terminalId}
      feed={feed}
      snapshot={snapshot}
      shown={shown}
      mode={mode}
      onSwitch={onSwitch}
      turnOff={turnOff}
    />
  );
}

interface FeedViewProps {
  feed: ConversationFeed;
  snapshot: FeedSnapshot;
  shown: boolean;
  mode: TabMode;
  onSwitch(mode: TabMode): void;
  turnOff: ConversationViewProps['turnOff'];
}

function FeedView({ feed, snapshot, shown, mode, onSwitch, turnOff }: FeedViewProps) {
  const prefs = useConversationPrefs();
  const model = useMemo(() => buildConversation(snapshot.entries), [snapshot.entries]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newBelow, setNewBelow] = useState(false);
  const keeper = useRef<ScrollKeeper>(null);
  const menuId = useId();
  const now = useTicker(snapshot.status === 'reconnecting');
  const words = streamWords(snapshot, now);
  const note = versionNote(snapshot);

  return (
    <div className="cv-view">
      <div className="cv-header">
        <div className="cv-switch" role="group" aria-label="Show this agent as">
          <button type="button" className="cv-control" aria-pressed={mode === 'conversation'} onClick={() => onSwitch('conversation')}>
            Conversation
          </button>
          <button type="button" className="cv-control" aria-pressed={mode === 'terminal'} onClick={() => onSwitch('terminal')}>
            Terminal
          </button>
        </div>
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
          <div className="cv-menu-row">
            <button type="button" className="cv-control" disabled={turnOff.writing} onClick={turnOff.run}>
              Turn off the conversation view (every agent, every device)
            </button>
            {turnOff.error !== null && <span className="cv-menu-error" role="alert">{turnOff.error}</span>}
          </div>
        </div>
      )}
      <div className="cv-view-body">
        <ScrollKeeper ref={keeper} entriesRevision={snapshot.entriesRevision} shown={shown} onNewBelow={setNewBelow}>
          <Earlier feed={feed} snapshot={snapshot} />
          <ConversationList
            model={model}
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
    </div>
  );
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

/** The time, once a second while `on`, for "Reconnecting in N s". */
function useTicker(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}
