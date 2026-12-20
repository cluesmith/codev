/**
 * The conversation view of one agent's tab (Spec 2136, R2.4–R2.6, R3, R5.6, R5.11, R6, R7.1, R11.5,
 * R14.1), loaded lazily: a page with the setting off never fetches this chunk.
 *
 * The header holds what the stream is doing when it is not live, and "View options": the fold control,
 * "Also show" (Issue #2258), and "Not yet checked against Claude Code <version>" when the release check
 * has not passed that version. Its right end is left for the tab's one switch, the Conversation control, which
 * the pane draws over both views and which also turns the view off (Issue #2226). Below it the list,
 * with "Show earlier" above the first item, the live cards, the start-up and "waiting in the terminal"
 * cards, and "New below ↓" when items arrive below a reader who is not at the bottom; under the list,
 * the state line (where step 2's box will be).
 *
 * Announced politely: new items (the list is a polite log) and "Reply complete" when a formatted reply
 * replaces its live card; the live card's own updates are not (R14.1).
 *
 * Given its terminal's link (Spec 2141), the view keeps a line channel on it, and under the state line
 * the box that sends on it (`input/InputBox.tsx`). Each line sent is drawn as the person's prompt until
 * the record shows it (`input/pending.ts`, D3), with the images it carried (Spec 2337 R5, R6).
 * `data-lines` on the view says whether its Tower takes lines. The page ends above the on-screen
 * keyboard (`lib/visibleArea.ts`, Issue #2253), so the box does too.
 * The box's history and draft are kept per tab on the device (`input/history.ts`); "View options" holds
 * the two clear actions and says what is never kept (R8.4), so the header gains no control (D2).
 *
 * Spec 2410: the view names its tab's program (`program.ts`, R7.8). For a harness whose agents take
 * typing only in their terminal (the table's `input` false), there is no box, no Stop and no line
 * channel; in the box's place one line says so, with Open terminal (R7.4). Spec 2414 gave Codex the box,
 * so no harness the table lists draws that line today. The box's words and the sent lines' matching follow
 * the tab's program; sending and stopping never change which tab is shown (Spec 2414, R2.4). A Codex line
 * whose turn was stopped before Codex recorded it comes back into the box of the page that sent it, as the
 * record and the served state show (Spec 2414, R5.4).
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { withAttached } from '@cluesmith/codev-types';
import type { TerminalLink } from '../components/terminalLink.js';
import { BoxPromptsContext, type BoxPrompt } from './input/boxPrompts.js';
import { TypingHistory, inputKey } from './input/history.js';
import { InputBox, type ClearScope, type InputBoxHandle } from './input/InputBox.js';
import { LineChannel, imageCount, type LineChannelSnapshot, type LineImage, type PageLine } from './input/lineChannel.js';
import {
  NOT_TAKEN_AFTER_MS,
  cannotTellWord,
  lineDoubt,
  lineWord,
  notTakenWord,
  seeLines,
  stoppedLines,
  turnStartedSince,
  type LineSeen,
  type SentLine,
  type StoppedCandidate,
  type TurnSeen,
} from './input/pending.js';
import type { DrawnLine } from './input/SentLine.js';
import { ConversationControls, ConversationList } from './ConversationList.js';
import { buildConversation } from './model/items.js';
import { ScrollKeeper } from './ScrollKeeper.js';
import { StateLine } from './StateLine.js';
import { useNow } from './useNow.js';
import { conversationStreams, type ConversationFeed, type FeedSnapshot, type PaneId } from './streams.js';
import { workspacePlace, type TabMode } from './storage.js';
import { useConversationPrefs } from './usePrefs.js';
import { OpenTerminalContext, TerminalNote } from './OpenTerminal.js';
import { ProgramContext, programWords, type ProgramWords } from './program.js';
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
  /** The dashboard's id for the tab: the box's history and draft are kept under it (R8.3). */
  tabId: string;
  pane: PaneId;
  /** The tab is in view in its pane, in Conversation mode: its stream is wanted. */
  shown: boolean;
  /** The tab is in view in its pane, showing this agent's terminal (Issue #2260: the draft goes there). */
  terminalShown: boolean;
  onSwitch(mode: TabMode): void;
  /** Tower said the view is not offered for this terminal, or could not read its record (R11.2). */
  onHandedBack(reason: HandedBack, misfit: MisfitDetail | null): void;
  /** The terminal's connection, lent for the box's lines (Spec 2141). */
  link?: TerminalLink;
  /** The agent's workspace, relative to a page that is not its own (Spec 2294): the conversation is read there. */
  workspaceBase?: string;
  /** The tab's harness, by the types package's table (Spec 2410); absent, the view is Claude Code's. */
  harness?: string;
}

const NO_FEED = (): (() => void) => () => {};
const EMPTY: FeedSnapshot | null = null;
const NO_LINES: LineChannelSnapshot | null = null;
const NOT_SEEN: LineSeen = { seen: 'no' };
const NO_KEYS: readonly number[] = [];

/** Issue #2508: what the header says while the stream cannot be read, and what the person can do. */
export const UNREADABLE_WORDS = 'Behind: the conversation stream could not be read. Reload the page.';

/** The header's few words for a stream that is not live, or that cannot be read. */
export function streamWords(snapshot: Pick<FeedSnapshot, 'status' | 'retryAt' | 'unreadable'>, now: number): string {
  // Still trying, with backoff: said until entries are read again. Not over a view handed back.
  if (snapshot.unreadable && snapshot.status !== 'unsupported' && snapshot.status !== 'misfit') return UNREADABLE_WORDS;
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

/** The menu's note about the program's version (R11.5; Spec 2410, R9.4), or null when there is nothing to say. */
export function versionNote(snapshot: Pick<FeedSnapshot, 'version' | 'verified'>, program = 'Claude Code'): string | null {
  if (snapshot.verified || snapshot.version === null) return null;
  return `Not yet checked against ${program} ${snapshot.version}`;
}

/** R7.4: in the box's place, for a harness that takes typing only in its terminal. */
export function terminalTypingText(program: string): string {
  return `${program} takes typing in its terminal.`;
}

export default function ConversationView({ terminalId, tabId, pane, shown, terminalShown, onSwitch, onHandedBack, link, workspaceBase, harness }: ConversationViewProps) {
  const words = useMemo(() => programWords(harness), [harness]);
  const streams = conversationStreams();
  const [feed, setFeed] = useState<ConversationFeed | null>(null);
  const lines = useLineChannel(link);
  const history = useMemo(() => {
    const { towerPath, workspace } = workspacePlace(workspaceBase);
    return new TypingHistory(inputKey(towerPath, workspace, tabId));
  }, [tabId, workspaceBase]);

  useEffect(() => {
    const held = streams.acquire(terminalId, workspaceBase);
    setFeed(held);
    return () => streams.release(held);
  }, [streams, terminalId, workspaceBase]);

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
    <ProgramContext.Provider value={words}>
      <FeedView
        key={feed.terminalId}
        feed={feed}
        snapshot={snapshot}
        shown={shown}
        terminalShown={terminalShown}
        onSwitch={onSwitch}
        channel={lines.channel}
        lines={lines.snapshot}
        history={history}
        uploadBase={workspaceBase}
        program={words}
      />
    </ProgramContext.Provider>
  );
}

/** The line channel on the terminal's link while the view has one, and what it says. */
function useLineChannel(link: TerminalLink | undefined): { channel: LineChannel | null; snapshot: LineChannelSnapshot | null } {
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
  const snapshot = useSyncExternalStore(channel?.subscribe ?? NO_FEED, channel?.snapshot ?? (() => NO_LINES));
  return { channel, snapshot };
}

/** A line the page sent, with what it held when it sent it. */
interface Sent extends SentLine {
  /** The page's copies of its images, whose object URLs are the view's from the send on. */
  copies: readonly LineImage[];
  sentAt: number;
  /** The agent's turn when it was sent: a turn started since silences "not taken yet" (R8.11). */
  turn: TurnSeen;
  /**
   * The first turn start served since it was sent, kept when it comes: the served value goes null once the
   * agent is idle (Spec 2414, R5.4.4). Null while none has been served.
   */
  turnSeen: number | null;
}

/** The agent's turn as the served state shows it. */
function turnOf(state: FeedSnapshot['agentState']): TurnSeen {
  return { activity: state?.activity ?? null, turnStart: state?.turnStart ?? null };
}

const NO_IMAGES: readonly LineImage[] = [];

/** The view draws these images no more: their object URLs go. */
function release(images: readonly LineImage[]): void {
  for (const image of images) URL.revokeObjectURL(image.preview);
}

/** Lines the record may show (detail 4): written, or whose fate is not known (detail 1). */
function mayBeRecorded(line: PageLine): boolean {
  return line.progress === 'written' || line.progress === 'unknown';
}

/**
 * The page's own lines against the record (detail 4): which are drawn as sent and with what word, the
 * record's queued items they stand for, and the record's prompts that are lines the box sent. A line
 * the record shows, or that a new session left behind, leaves the channel's list. What a line may be
 * recorded as, and the words on it, are the tab's program's (`program`, Spec 2414 R3.7).
 *
 * A line's images (Spec 2337) are the view's from the send until it draws them no more: while the line is
 * in the channel's list, then as long as the record's prompt that is that line is drawn (this session, this
 * view). A line that comes back leaves the list, and the box has copies of its own (`InputBox.tsx`).
 *
 * For a program that hands a stopped line back to nothing (`program.returnsStopped`: Codex), a line written
 * and stopped before the program recorded it goes back to the box through `stoppedBack` (Spec 2414, R5.4),
 * once: whether from the page's Stop or the terminal's, the record and the served state say the same.
 */
function useSentLines(
  channel: LineChannel | null,
  lines: LineChannelSnapshot | null,
  snapshot: FeedSnapshot,
  model: ReturnType<typeof buildConversation>,
  program: ProgramWords,
  stoppedBack: (line: PageLine) => boolean,
) {
  const sent = useRef(new Map<number, Sent>());
  // What the page holds now, for `noteSent`.
  const turn = turnOf(snapshot.agentState);
  const held = useRef({ newest: null as string | null, sessionId: null as string | null, turn });
  held.current = { newest: snapshot.entries.at(-1)?.uuid ?? null, sessionId: snapshot.sessionId, turn };
  // R5.4.4: the first turn start served since each line went, kept, since the served one goes null at idle.
  for (const line of sent.current.values()) {
    if (line.turnSeen === null && turn.turnStart !== null && turn.turnStart !== line.turn.turnStart) line.turnSeen = turn.turnStart;
  }
  /** The keys of lines that came back (R5.4.6), while they are in the channel's list. */
  const returned = useRef(new Set<number>());

  const noteSent = useCallback((key: number) => {
    const line = channel?.snapshot().lines.find(candidate => candidate.key === key);
    if (line === undefined) return;
    // What Tower writes, and the record shows: the text, then its documents' paths (Issue #2460).
    const written = withAttached(line.text, (line.images ?? []).filter(file => file.kind === 'document').map(file => file.path));
    sent.current.set(key, {
      key,
      text: written,
      pasted: program.matchesAsPaste(written),
      images: imageCount(line.images),
      copies: line.images ?? NO_IMAGES,
      after: held.current.newest,
      sessionId: held.current.sessionId,
      sentAt: Date.now(),
      turn: held.current.turn,
      turnSeen: null,
    });
  }, [channel, program]);

  const all = lines?.lines ?? [];
  const seen = useMemo(() => {
    const matchable = all.filter(mayBeRecorded).flatMap(line => sent.current.get(line.key) ?? []);
    return seeLines(matchable, snapshot.entries, model, snapshot.sessionId);
  }, [all, snapshot.entries, model, snapshot.sessionId]);

  const [boxPrompts, setBoxPrompts] = useState<ReadonlyMap<string, BoxPrompt>>(() => new Map());
  /** The same map, as last set: read when its images are released. */
  const keptPrompts = useRef(boxPrompts);
  const keepPrompts = useCallback((prompts: ReadonlyMap<string, BoxPrompt>) => {
    keptPrompts.current = prompts;
    setBoxPrompts(prompts);
  }, []);
  // A new session's record holds none of these prompts, and a view that goes draws none.
  useEffect(() => () => {
    if (keptPrompts.current.size === 0) return;
    for (const prompt of keptPrompts.current.values()) release(prompt.images);
    keepPrompts(new Map());
  }, [snapshot.sessionId, keepPrompts]);
  useEffect(() => {
    const lines = sent.current;
    return () => {
      for (const line of lines.values()) release(line.copies);
      lines.clear();
    };
  }, []);
  useEffect(() => {
    const taken: Array<[string, BoxPrompt]> = [];
    for (const line of channel === null ? [] : all) {
      const what = seen.get(line.key);
      if (what?.seen !== 'taken' && what?.seen !== 'gone') continue;
      if (what.seen === 'taken' && what.uuid !== null) {
        taken.push([what.uuid, { removed: line.removed, images: line.images ?? NO_IMAGES }]);
        // Its images are the recorded prompt's now.
        sent.current.delete(line.key);
      }
      channel?.dismiss(line.key);
    }
    if (taken.length > 0) keepPrompts(new Map([...keptPrompts.current, ...taken]));
    // Lines that left the list otherwise (came back, or a new session): drawn no more. The list is the
    // channel's own now, not this render's: a line just sent is in it.
    const listed = new Set(channel?.snapshot().lines.map(line => line.key));
    for (const [key, line] of sent.current) {
      if (listed.has(key)) continue;
      release(line.copies);
      sent.current.delete(key);
    }
    for (const key of returned.current) if (!listed.has(key)) returned.current.delete(key);
  }, [channel, all, seen, keepPrompts]);

  // Spec 2414, R5.4: lines stopped before the program recorded them, back into the box, each once.
  const { activity, turnStart } = turn;
  const stopped = useMemo(() => {
    if (!program.returnsStopped) return NO_KEYS;
    const candidates = all.flatMap((line): StoppedCandidate[] => {
      const meta = sent.current.get(line.key);
      if (meta === undefined) return [];
      return [{ key: line.key, text: line.text, after: meta.after, progress: line.progress, sentWhile: meta.turn.activity, turnSeen: meta.turnSeen }];
    });
    return stoppedLines(candidates, seen, snapshot.entries, { activity, returned: returned.current });
    // `turnStart`: a line's `turnSeen` is kept from it, above.
  }, [program.returnsStopped, all, seen, snapshot.entries, activity, turnStart]);
  useEffect(() => {
    for (const key of stopped) {
      const line = channel?.snapshot().lines.find(candidate => candidate.key === key);
      if (line === undefined || returned.current.has(key)) continue;
      if (stoppedBack(line)) returned.current.add(key);
    }
  }, [channel, stopped, stoppedBack]);

  // R8.11: a line becomes "not taken yet" 3 s after `written`; look again when the next one is due.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const due = all.flatMap(line => (line.progress === 'written' && line.writtenAt !== null ? [line.writtenAt + NOT_TAKEN_AFTER_MS] : []))
      .filter(at => at > now);
    if (due.length === 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(...due) - Date.now());
    return () => clearTimeout(timer);
  }, [all, now]);

  const name = program.harness.name;
  const drawn = useMemo(() => all.flatMap((line): DrawnLine[] => {
    const meta = sent.current.get(line.key);
    const lineSeen = seen.get(line.key) ?? NOT_SEEN;
    const word = lineWord(line.progress, lineSeen);
    if (meta === undefined || word === null) return [];
    const doubt = lineDoubt(line.progress, lineSeen, line.writtenAt, now, {
      turnStarted: turnStartedSince(meta.turn, { activity, turnStart }),
      stateKnown: activity !== null,
      notInBox: line.notInBox === true,
    });
    const said = doubt === 'not-taken' ? notTakenWord(name) : doubt === 'cannot-tell' ? cannotTellWord(name) : word;
    return [{ key: line.key, text: line.text, images: meta.copies, removed: line.removed, sentAt: meta.sentAt, word: said, doubt }];
  }), [all, seen, now, activity, turnStart, name]);
  const hiddenQueued = useMemo(() => {
    const ids = new Set<string>();
    for (const what of seen.values()) if (what.seen === 'queued') ids.add(what.itemId);
    return ids;
  }, [seen]);
  const seenKeys = useMemo(() => {
    const keys = new Set<number>();
    for (const [key, what] of seen) if (what.seen === 'taken' || what.seen === 'gone') keys.add(key);
    return keys;
  }, [seen]);

  return { noteSent, drawn, hiddenQueued, boxPrompts, seenKeys };
}

interface FeedViewProps {
  feed: ConversationFeed;
  snapshot: FeedSnapshot;
  shown: boolean;
  terminalShown: boolean;
  onSwitch(mode: TabMode): void;
  channel: LineChannel | null;
  lines: LineChannelSnapshot | null;
  history: TypingHistory;
  /** Where the box's images upload: the agent's workspace on a page that is not its own (Issue #2401). */
  uploadBase: string | undefined;
  program: ProgramWords;
}

function FeedView({ feed, snapshot, shown, terminalShown, onSwitch, channel, lines, history, uploadBase, program }: FeedViewProps) {
  const prefs = useConversationPrefs();
  const model = useMemo(() => buildConversation(snapshot.entries), [snapshot.entries]);
  const box = useRef<InputBoxHandle>(null);
  // Spec 2414, R5.4: a stopped line goes to the box, when there is one to take it.
  const stoppedBack = useCallback((line: PageLine) => {
    const handle = box.current;
    if (handle === null) return false;
    handle.stoppedBack(line);
    return true;
  }, []);
  const own = useSentLines(channel, lines, snapshot, model, program, stoppedBack);
  const pressEnter = useCallback(() => box.current?.pressEnter(), []);
  const openTerminal = useCallback(() => onSwitch('terminal'), [onSwitch]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newBelow, setNewBelow] = useState(false);
  const keeper = useRef<ScrollKeeper>(null);
  const menuId = useId();
  const now = useNow(snapshot.status === 'reconnecting');
  const words = streamWords(snapshot, now);
  const note = versionNote(snapshot, program.harness.name);
  const announcement = useReplyComplete(snapshot.swapped.revision);
  const state = snapshot.agentState;
  const waiting = state?.activity === 'needs-input' ? state.needsInput ?? {} : null;
  const startup = snapshot.status === 'live' && snapshot.recordFound === false && snapshot.entries.length === 0;
  // Anything the list draws: entries, a live card's text or state, a card appearing or going.
  // The page's own sent lines are content too: a reader at the bottom follows them (D3).
  const sentKey = own.drawn.map(line => line.key).join(',');
  const contentRevision = `${snapshot.entriesRevision}:${liveKey(snapshot.live)}:${startup ? (snapshot.sessionUndetermined ? 'n' : `s${snapshot.reporter ?? ''}`) : ''}:${waiting === null ? '' : 'w'}:${sentKey}`;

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
          {channel !== null && lines !== null && <TypingControls clear={scope => box.current?.clearTyping(scope)} />}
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
          <BoxPromptsContext.Provider value={own.boxPrompts}>
            <ConversationList
              model={model}
              entries={snapshot.entries}
              live={snapshot.live}
              startup={startup}
              sessionNotFound={snapshot.sessionUndetermined}
              reporter={snapshot.reporter}
              waiting={waiting}
              newSession={snapshot.newSession}
              prefs={prefs}
              openTerminal={openTerminal}
              sent={own.drawn}
              pressEnter={pressEnter}
              hiddenQueued={own.hiddenQueued}
            />
          </BoxPromptsContext.Provider>
        </ScrollKeeper>
        {newBelow && (
          <button type="button" className="cv-control cv-new-below" onClick={() => keeper.current?.scrollToBottom()}>
            New below ↓
          </button>
        )}
      </div>
      <StateLine state={state} agentId={snapshot.agent?.id ?? null} />
      {!program.harness.capabilities.input && <TerminalTyping program={program.harness.name} openTerminal={openTerminal} />}
      {channel !== null && lines !== null && (
        <InputBox
          ref={box}
          channel={channel}
          lines={lines}
          working={state?.activity === 'working'}
          shown={shown}
          terminalShown={terminalShown}
          onSent={own.noteSent}
          seen={own.seenKeys}
          openTerminal={openTerminal}
          history={history}
          uploadBase={uploadBase}
        />
      )}
      <div className="cv-sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
    </div>
  );
}

/**
 * R7.4's line, with Open terminal (given here: it lies outside the list, which gives the others theirs).
 * Kept for a harness the table lists without input; since Spec 2414 none is.
 */
function TerminalTyping({ program, openTerminal }: { program: string; openTerminal(): void }) {
  return (
    <OpenTerminalContext.Provider value={openTerminal}>
      <div className="cv-terminal-typing">
        <TerminalNote text={terminalTypingText(program)} className="cv-quiet-line" />
      </div>
    </OpenTerminalContext.Provider>
  );
}

/** What the clear actions say once done. */
const CLEARED: Record<ClearScope, string> = {
  tab: "This tab's typing history and draft are cleared.",
  all: 'All typing history on this device is cleared.',
};

/**
 * The menu's typing history (R8.4): what is never kept, and the two clear actions, which touch only
 * this feature's keys on this device.
 */
function TypingControls({ clear }: { clear(scope: ClearScope): void }) {
  const [cleared, setCleared] = useState<ClearScope | null>(null);
  const press = (scope: ClearScope) => {
    clear(scope);
    setCleared(scope);
  };
  return (
    <div className="cv-menu-typing" role="group" aria-label="Typing history">
      <p className="cv-menu-note">
        Lines you send, and your draft, are kept on this device for ↑ and ↓. Text starting with a space,
        or shaped like a password, key or token, is not kept: a guard against common shapes, not a
        guarantee.
      </p>
      <button type="button" className="cv-control" onClick={() => press('tab')}>Clear this tab's history and draft</button>
      <button type="button" className="cv-control" onClick={() => press('all')}>Clear all typing history on this device</button>
      <span className="cv-menu-note" role="status">{cleared === null ? '' : CLEARED[cleared]}</span>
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
