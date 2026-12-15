/**
 * The live card (Spec 2136, R6): Tower's side. While a reply streams into an agent's terminal and the
 * record holds nothing of it, the agent's conversation streams carry `live` events built from Tower's
 * screen mirror, and `live-end` when the recorded reply replaces the card or never comes.
 *
 * - **The mark** (`mark.ts`): set when the reporter reports a turn's start, for a Claude Code agent,
 *   while the setting is on and extraction is not switched off, whether or not a page is open, so a
 *   page opened mid-turn can still anchor. Reading for it counts as a mirror read.
 * - **Reading**: only while the setting is on, at least one stream of the agent is open, its turn is
 *   open and its served state is `working`: each reading used at least 500 ms after the last. A reading that lands inside a frame
 *   (`isWholeFrame`) is tried again shortly, never used.
 * - **Cards**: one per reply block, in order (R6.8). The newest card grows by overlap only (`hold.ts`);
 *   a card whose rows cannot be continued keeps what it holds and closes (`more`). With nothing to
 *   show, the card is the fallback: at the turn's first reading, and after a recorded reply took its
 *   card's place only once `FALLBACK_GRACE_MS` has passed with no new reply (a turn about to end does
 *   not flash an empty card).
 * - **Events**: a card's `live` is sent only when what it shows changed (its text, `more`, the activity,
 *   the token count, and for the fallback the elapsed whole seconds), so at most two a second. A
 *   stream that (re)connects is sent every open card's last `live` whole.
 * - **The swap** (R6.8): a recorded assistant text block of the card's turn whose normalised text starts
 *   with the card's first 200 normalised characters, or any such block for a card showing the
 *   fallback, ends the card (`live-end recorded`). The end reaches each stream after that stream has
 *   sent the entry that replaces it, never before, so a page never loses the card before it has the
 *   formatted reply. A reply recorded before any reading found it is remembered, so a later reading of
 *   its rows does not start a card for it.
 * - **Never recorded** (R6.9): `live-end not-recorded` for every card still open 5 s after the turn
 *   ends (the reporter's turn end, or an interrupt in the record), with `after`, the newest entry read
 *   that was recorded by the turn's end: a prompt recorded in those 5 s (the person answering at once,
 *   or a queued line going in) comes after the card, as it did on the screen. The page keeps such a
 *   card, frozen, until the session changes, so Tower keeps it too: every
 *   stream that joins is sent each of the session's frozen cards again (`live`, then the `live-end`),
 *   and the tracker is not forgotten while it holds one. A card that never held text (the fallback
 *   only) showed no reply, so there is nothing to keep: the streams open now are sent its end, and the
 *   page drops it; a stream that joins is not sent it. Such a card ends this way after a turn whose
 *   last work was tools, or one interrupted before any text, where everything was recorded.
 * - **Undecided** (R6.9): only a stream reads the record for the swap, so a card whose 5 s run out with
 *   no stream open was read against nothing: the page that left it may come back to its recorded reply.
 *   Tower says nothing then. The card waits, undecided, for the next stream that joins, whose first
 *   entries settle it once the window has been through the swap: if they reach back to the card, its
 *   reply is not in the record, and it ends `not-recorded` as above, then true; if they do not (a window
 *   that starts after the card, or no record to read), Tower still cannot tell, and the card goes,
 *   sent to no one. Tower reads the screen only while a stream is open, so no card starts while none is:
 *   what waits is at most the cards open when the last page left, and a new session forgets them.
 * - **Extraction off** (`CODEV_CONVERSATION_LIVE_EXTRACTION=off`, read at Tower start; SC1.12): no mark,
 *   and every card the fallback; the mirror is still read for the status line's facts.
 *
 * Privacy (R6.7): what leaves through an event is reply rows found by `extract.ts` and kept by
 * `hold.ts`, and the fallback's three facts. Nothing else of the screen.
 */

import { randomUUID } from 'node:crypto';
import type {
  ConversationEntry,
  ConversationLiveEndEvent,
  ConversationLiveEvent,
} from '@cluesmith/codev-types';
import type { IMarker } from '@xterm/headless';
import {
  AGENT_LIFECYCLE_EVENT,
  AGENT_STATE_CHANGED,
  type AgentLifecycleNotice,
  type AgentStateChange,
  type AgentStateStore,
} from '../../agent-state/store.js';
import type { ScreenView, SessionScreen } from '../../../../terminal/session-screen.js';
import type { ConversationAgentInfo } from '../agents.js';
import type { ConversationCounters } from '../counters.js';
import {
  CONVERSATION_VIEW_SETTING_CHANGED,
  isConversationViewOn,
  type ConversationViewSettingStore,
} from '../setting.js';
import { REPLY_INDENT, isWholeFrame, type StatusFacts } from './contract.js';
import { replyAt, replyBullets, replyFromTop, startsReply, statusOf } from './extract.js';
import { HeldReply } from './hold.js';
import { markTurn, mirrorBold, mirrorRows, turnRows, type TurnMark, type TurnRows } from './mark.js';
import { matchesCard, normalizeForSwap, SWAP_PREFIX_CHARS, swapKey } from './normalize.js';

/** How often an agent's mirror is read while a page streams it (R6.1). */
export const LIVE_READ_MS = 500;

/** How long after a turn's end a card waits for its recorded reply (R6.9). */
export const LIVE_NOT_RECORDED_MS = 5_000;

/** After a recorded reply took its card's place, how long before an empty card is shown. */
export const FALLBACK_GRACE_MS = 2_000;

/**
 * How many readings may try to set a turn's mark when one lands inside a frame or before the input box
 * is drawn. Readings are `LIVE_READ_MS` apart, so this is about two seconds from the turn's start.
 */
const MARK_TRIES = 4;

/** The interrupt marker Claude Code records as a user entry (R6.9). */
const INTERRUPT_MARKER = /^\[Request interrupted by user/;

/** The environment switch that forces the fallback (SC1.12). */
export const LIVE_EXTRACTION_ENV = 'CODEV_CONVERSATION_LIVE_EXTRACTION';

/** Whether extraction is on in `env`: everything but `off`. */
export function liveExtractionOn(env: NodeJS.ProcessEnv): boolean {
  return env[LIVE_EXTRACTION_ENV] !== 'off';
}

export type LiveEvent = ConversationLiveEvent | ConversationLiveEndEvent;

/** Where an agent's live events go: one per open stream. */
export type LiveSink = (event: LiveEvent) => void;

/**
 * A stream's hold on its agent's live card. It is sent nothing until `ready`: by then the stream has
 * sent its window, so a card the window's entries replaced is never sent to it.
 */
export interface LiveAttachment {
  /**
   * Entries the stream has just sent: the swap reads them. `window` is true for a window (the first,
   * or a new one after `reset`): every end waiting for this stream then follows, since an entry it
   * waited for is either in the window or older than all of it. `hasEarlier` is the window's own: the
   * record holds entries older than it. A stream's first entries settle a card its turn left undecided
   * when they reach back to the card (R6.9): a window with nothing earlier, or one whose oldest entry is
   * no newer than the card, or a resume (whatever came before its cursor went through the swap).
   */
  recorded(entries: readonly ConversationEntry[], window: boolean, hasEarlier?: boolean): void;
  /** The stream has sent its first events and window: send it every open card, then every change. */
  ready(): void;
  detach(): void;
}

export type LiveLog = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

export interface LiveDeps {
  setting: ConversationViewSettingStore;
  store: AgentStateStore;
  agents: { findByStateKey(workspacePath: string, agentId: string): ConversationAgentInfo | null };
  /** The terminal's screen mirror, or null. */
  screenOf(terminalId: string): SessionScreen | null;
  counters: ConversationCounters;
  log: LiveLog;
  /** False forces the fallback (`CODEV_CONVERSATION_LIVE_EXTRACTION=off`). */
  extraction: boolean;
  /**
   * Spec 2141 R7.5: the record shows the agent's turn interrupted at `at` (record time) in `terminalId`.
   * Tower's interrupt watch confirms it on the screen before the served state leaves `working`: with a
   * line queued, Claude Code records the interrupt and runs that line at once. Never throws.
   */
  interrupted?: (terminalId: string, at: number) => void;
  readMs?: number;
  notRecordedMs?: number;
  fallbackGraceMs?: number;
  now?: () => number;
  newId?: () => string;
}

interface Card {
  id: string;
  /** Recorded entries written in [since, until) may be its reply (record times, epoch ms). */
  since: number;
  until: number;
  /** Tower's clock at its turn's start: the fallback's elapsed time counts from here. */
  turnStartedAt: number;
  held: HeldReply | null;
  /** The reply's bullet row, followed as the screen scrolls; null for the fallback. */
  bullet: IMarker | null;
  /** The swap's key: the card's first 200 normalised characters, growing with it until then; '' for the fallback. */
  key: string;
  /** A newer card has started, or its turn has: it no longer changes. */
  frozen: boolean;
  /** Frozen since it was last sent: sent once more as it stands. */
  flush: boolean;
  /** Given up on (`not-recorded`) when this fires: set when its turn ends. */
  giveUp: NodeJS.Timeout | null;
  /** Its 5 s ran out with no stream reading the record: the next stream that joins settles it (R6.9). */
  undecided: boolean;
  /** When its turn ended (the turn end's report time, or the interrupt's record time), once it has. */
  endedAt: number | null;
  /** The newest entry read that was recorded by its turn's end: its place once given up on (R6.9). */
  after: { uuid: string; at: number } | null;
  last: ConversationLiveEvent | null;
  lastShown: string | null;
}

interface Turn {
  /** Tower's clock at the turn's start: elapsed time counts from here. */
  startedAt: number;
  /** The report's own time: this turn's entries are written at or after it. */
  reportedAt: number;
  ended: boolean;
  /** Its start was reported (`turnStarted`), not inferred from the stored activity (`openUnseenTurn`). */
  reported: boolean;
  /** Tower's clock when a recorded reply last took a card's place, and that entry's record time. */
  swappedAt: number | null;
  swappedEntryAt: number | null;
  /** Normalised texts of this turn's recorded replies that no text card took. */
  recorded: string[];
  /**
   * This turn's text cards a recorded reply replaced: the card's key, and the reply's first 200
   * normalised characters (issue #2340). Their bullets are kept (`done`), but a frame can draw the reply
   * again on another row (a line queued while a tool runs), where no bullet marks it. Drawn again, the
   * reply is whole at once: rows whose key is either one are that reply, never a new card. A new reply
   * that merely begins like one (its key a prefix, or one longer) still gets its card. The key is the
   * swap's own identity: two replies of one turn alike for their first 200 characters are one reply to
   * the swap as well (`matchesCard`), so the later one is never shown live; its entry still comes.
   */
  taken: Array<{ key: string; reply: string }>;
}

const NO_STATUS: StatusFacts = { thinking: false };

function agentKey(workspacePath: string, agentId: string): string {
  return `${workspacePath}\0${agentId}`;
}

/** Tower's live cards, one tracker per agent. */
export class LiveCards {
  private readonly trackers = new Map<string, AgentTracker>();

  private readonly onLifecycle = (notice: AgentLifecycleNotice): void => {
    this.guarded('lifecycle', () => this.lifecycle(notice));
  };

  private readonly onStateChange = (change: AgentStateChange): void => {
    this.guarded('state', () => this.trackers.get(agentKey(change.workspacePath, change.agentId))?.stateChanged());
  };

  private readonly onSetting = (value: string): void => {
    if (value !== 'off') return;
    this.guarded('setting', () => {
      for (const tracker of [...this.trackers.values()]) tracker.dispose();
      this.trackers.clear();
    });
  };

  constructor(private readonly deps: LiveDeps) {
    deps.store.on(AGENT_LIFECYCLE_EVENT, this.onLifecycle);
    deps.store.on(AGENT_STATE_CHANGED, this.onStateChange);
    deps.setting.on(CONVERSATION_VIEW_SETTING_CHANGED, this.onSetting);
  }

  private lifecycle(notice: AgentLifecycleNotice): void {
    const key = agentKey(notice.workspacePath, notice.agentId);
    // Every report names its session, whatever its event (`reported`).
    this.trackers.get(key)?.reported(notice.sessionId);
    if (notice.event !== 'turn-started' && notice.event !== 'turn-ended' && notice.event !== 'session-started') return;
    let tracker = this.trackers.get(key);
    if (notice.event === 'turn-started') {
      if (!this.on()) return;
      const agent = this.deps.agents.findByStateKey(notice.workspacePath, notice.agentId);
      if (agent === null || agent.harness !== 'claude') return;
      if (tracker === undefined) {
        tracker = this.track(key, notice.workspacePath, notice.agentId, agent.terminalId);
        tracker.reported(notice.sessionId);
      }
      tracker.turnStarted(agent.terminalId);
      return;
    }
    if (tracker === undefined) return;
    if (notice.event === 'turn-ended') tracker.turnEnded();
    else tracker.sessionStarted();
  }

  /**
   * Run a listener's work so a failure in it is logged and goes no further: the store's and the
   * setting's other listeners (the streams', the mailbox's) still run, and Tower stays up.
   */
  private guarded(where: string, work: () => void): void {
    try {
      work();
    } catch (err) {
      this.deps.log('ERROR', `conversation: the live card's ${where} listener failed: ${describeError(err)}`);
    }
  }

  /** A stream of `agent` opens: once `ready`, it is sent every open card, then every change. */
  attach(agent: ConversationAgentInfo, sink: LiveSink): LiveAttachment {
    const { workspacePath, agentId } = agent.stateKey;
    const key = agentKey(workspacePath, agentId);
    const tracker = this.trackers.get(key) ?? this.track(key, workspacePath, agentId, agent.terminalId);
    tracker.attach(sink);
    let detached = false;
    return {
      recorded: (entries, window, hasEarlier) => {
        if (!detached) tracker.recorded(sink, entries, window, hasEarlier ?? false);
      },
      ready: () => {
        if (!detached) tracker.ready(sink);
      },
      detach: () => {
        if (detached) return;
        detached = true;
        tracker.detach(sink);
      },
    };
  }

  /** Stop listening and drop every tracker (Tower shutting down). */
  stop(): void {
    this.deps.store.off(AGENT_LIFECYCLE_EVENT, this.onLifecycle);
    this.deps.store.off(AGENT_STATE_CHANGED, this.onStateChange);
    this.deps.setting.off(CONVERSATION_VIEW_SETTING_CHANGED, this.onSetting);
    for (const tracker of [...this.trackers.values()]) tracker.dispose();
    this.trackers.clear();
  }

  /** How many agents have a tracker (tests). */
  get size(): number {
    return this.trackers.size;
  }

  private track(key: string, workspacePath: string, agentId: string, terminalId: string): AgentTracker {
    const tracker: AgentTracker = new AgentTracker(this.deps, workspacePath, agentId, terminalId, () => {
      if (this.trackers.get(key) === tracker) this.trackers.delete(key);
    });
    this.trackers.set(key, tracker);
    return tracker;
  }

  private on(): boolean {
    return isConversationViewOn(level => this.deps.log(level, 'conversation: the view setting cannot be read'), this.deps.setting);
  }
}

/** One agent's live cards. */
class AgentTracker {
  /** Streams sent every change. */
  private readonly sinks = new Set<LiveSink>();
  /** Streams still sending their window: sent nothing yet (`ready`). */
  private readonly joining = new Set<LiveSink>();
  /**
   * How far back each joining stream's first entries reach, by record time: `-Infinity` for the whole
   * record (a window with nothing earlier, or a resume), else its oldest entry's. None yet: no entries.
   */
  private readonly reach = new Map<LiveSink, number>();
  /** Ends a stream has not been sent yet: it has not sent the entry that replaces the card. */
  private readonly pendingEnds = new Map<LiveSink, Array<{ uuid: string; event: ConversationLiveEndEvent }>>();
  /** Entries already read, by uuid, with their record time; pruned at each turn's start. */
  private seen = new Map<string, number>();
  /** Record time of the latest assistant text read, in or out of a turn: an unseen turn's replies so far. */
  private lastReplyAt: number | null = null;
  private mark: TurnMark | null = null;
  /** Readings left to set this turn's mark. */
  private markTries = 0;
  private turn: Turn | null = null;
  private cards: Card[] = [];
  /** The session the cards belong to: the one the latest report named. */
  private sessionId: string | null = null;
  /** This session's cards never recorded (R6.9): sent again to every stream that joins. */
  private frozen: Array<{ last: ConversationLiveEvent; end: ConversationLiveEndEvent }> = [];
  /** The newest entry read, by record time: where a card that freezes now stays (R6.9). */
  private newest: { uuid: string; at: number } | null = null;
  /** Bullets of this turn's replies already recorded: never a new card. */
  private done: IMarker[] = [];
  /** The next reading of the mirror: at least `readMs` after the one before, whatever it was for. */
  private next: NodeJS.Timeout | null = null;
  private lastReadAt: number | null = null;
  private reading = false;
  /** Extraction failed once: this agent's cards show the fallback from then on (R6.6). */
  private failed = false;
  private readonly failures = new Set<string>();
  private disposed = false;

  constructor(
    private readonly deps: LiveDeps,
    private readonly workspacePath: string,
    private readonly agentId: string,
    private terminalId: string,
    private readonly onIdle: () => void,
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  attach(sink: LiveSink): void {
    if (this.disposed) return;
    this.joining.add(sink);
  }

  /** The stream has sent its window: the cards still open are sent to it, then every change. */
  ready(sink: LiveSink): void {
    if (this.disposed || !this.joining.delete(sink)) return;
    const reach = this.reach.get(sink);
    this.reach.delete(sink);
    // Before it is sent anything: a card it settles as never recorded is sent with the frozen ones.
    this.guard('settle', () => this.settle(reach));
    this.sinks.add(sink);
    for (const card of this.frozen) {
      this.deliver(sink, card.last);
      this.deliver(sink, card.end);
    }
    for (const card of this.cards) if (card.last !== null) this.deliver(sink, card.last);
    this.openUnseenTurn();
    this.schedule();
  }

  detach(sink: LiveSink): void {
    this.joining.delete(sink);
    this.reach.delete(sink);
    this.sinks.delete(sink);
    this.pendingEnds.delete(sink);
    this.schedule();
    this.forgetIfIdle();
  }

  /**
   * The reporter reported a prompt's submission: a new turn and its mark, unless a reported turn is
   * under way (a turn inferred from the stored activity gives way to it, as before).
   * Claude Code reports it for a line typed while it works too (queued, even one pulled back with Up,
   * found by the contract check on 2.1.341) and for a notification taken into the running turn: that
   * turn goes on, and its mark and cards with it, so its replies still take their cards' places.
   */
  turnStarted(terminalId: string): void {
    if (this.disposed) return;
    this.terminalId = terminalId;
    if (this.turn !== null && this.turn.reported && !this.turn.ended) return;
    const reportedAt = this.deps.store.get(this.workspacePath, this.agentId)?.reportedAt ?? this.now();
    this.closeTurn(reportedAt);
    this.turn = { startedAt: this.now(), reportedAt, ended: false, reported: true, swappedAt: null, swappedEntryAt: null, recorded: [], taken: [] };
    this.pruneSeen(reportedAt);
    this.markTries = this.extracting() ? MARK_TRIES : 0;
    this.schedule();
  }

  /**
   * Forget entries older than this turn and every open card: reading one again does nothing (a card
   * takes only entries written since it, and a turn only its own).
   */
  private pruneSeen(reportedAt: number): void {
    const floor = Math.min(reportedAt, ...this.cards.map(card => card.since));
    for (const [uuid, at] of this.seen) if (!(at >= floor)) this.seen.delete(uuid);
  }

  /**
   * The turn ended, at `endedAt` (by default the time the store holds for the reporter's turn end; an
   * interrupt passes its entry's record time): open cards wait for their recorded reply, then give up,
   * placed after the newest entry recorded by then.
   */
  turnEnded(endedAt: number = this.deps.store.get(this.workspacePath, this.agentId)?.reportedAt ?? this.now()): void {
    const turn = this.turn;
    if (turn === null || turn.ended) return;
    turn.ended = true;
    this.schedule();
    for (const card of this.cards) this.endsWithTurn(card, endedAt);
    this.forgetIfIdle();
  }

  /** `card`'s turn ended at `endedAt`: it waits for its recorded reply, its place the newest entry recorded by then. */
  private endsWithTurn(card: Card, endedAt: number): void {
    card.endedAt = endedAt;
    card.after = this.newest !== null && this.newest.at <= endedAt ? this.newest : null;
    this.startGivingUp(card);
  }

  /**
   * A report names its session. One other than the cards' is a new session, whether or not its start was
   * reported: the store follows any report's session, and so does every stream (its session check). So
   * the old session's cards go, frozen ones included, as the page drops them, and a stream that joins
   * later is never sent them.
   */
  reported(sessionId: string): void {
    if (this.disposed) return;
    const changed = this.sessionId !== null && sessionId !== this.sessionId;
    this.sessionId = sessionId;
    if (changed) this.newSession();
  }

  /**
   * Another session: nothing of the old one's cards carries over. Each still open is ended on every
   * stream, and each end still owed is sent now (that stream will not send the old session's entry it
   * waits for): the page drops the old session's cards once its stream says the session changed, but
   * Tower never leaves a card it forgets to the page alone (issue #2340).
   */
  private newSession(): void {
    this.closeTurn(Number.POSITIVE_INFINITY);
    for (const [sink, pending] of this.pendingEnds) for (const item of pending) this.deliver(sink, item.event);
    this.pendingEnds.clear();
    for (const card of [...this.cards]) this.endCard(card, 'not-recorded', null);
    this.frozen = [];
    this.newest = null;
    this.seen = new Map();
    this.lastReplyAt = null;
    this.forgetIfIdle();
  }

  /**
   * Claude Code started the cards' session again: after a compaction (`/compact`, or its own when the
   * context fills), or on a resume. Its turn is over, as at a turn's end: each card waits for its
   * recorded reply and then ends, on every stream that shows it, and the session's frozen cards stay. If
   * the turn goes on after a compaction, it goes on as a turn whose start Tower did not see, with a card
   * of its own (issue #2340: the cards were dropped here with nothing sent, and a page kept them,
   * counting, beside the next one). A new session's start has already ended them (`reported`).
   */
  sessionStarted(): void {
    if (this.disposed) return;
    this.closeTurn(this.deps.store.get(this.workspacePath, this.agentId)?.reportedAt ?? this.now());
    this.forgetIfIdle();
  }

  stateChanged(): void {
    this.openUnseenTurn();
    this.schedule();
  }

  /**
   * A turn under way whose start Tower did not see: the setting was turned on mid-turn, or Tower
   * restarted mid-turn and the agent's next report was not a turn's start. With no start seen there is
   * no mark (R6.3), so the turn's card is the fallback (R6.2) until the next turn starts. Its replies
   * are those recorded since the agent began working. A reply of it already read (a stream sends its
   * window before it is ready) counts as a swap, as if it had taken a card's place: the fallback
   * follows only after the grace, and only a later reply takes the fallback's place (R6.1).
   */
  private openUnseenTurn(): void {
    if (this.disposed || this.turn !== null || this.sinks.size === 0) return;
    const stored = this.deps.store.get(this.workspacePath, this.agentId);
    if (stored?.activity !== 'working') return;
    const replied = this.lastReplyAt !== null && this.lastReplyAt >= stored.activitySince ? this.lastReplyAt : null;
    this.turn = {
      startedAt: Math.min(this.now(), stored.activitySince),
      reportedAt: stored.activitySince,
      ended: false,
      reported: false,
      swappedAt: replied === null ? null : this.now(),
      swappedEntryAt: replied,
      recorded: [],
      taken: [],
    };
    this.markTries = 0;
  }

  /** The setting turned off, or Tower is stopping: no mark, no timer, nothing sent. */
  dispose(): void {
    if (this.disposed) return;
    this.closeTurn(Number.POSITIVE_INFINITY);
    for (const card of this.cards) if (card.giveUp !== null) clearTimeout(card.giveUp);
    this.disposed = true;
    this.cards = [];
    this.frozen = [];
    this.sinks.clear();
    this.joining.clear();
    this.reach.clear();
    this.pendingEnds.clear();
    this.stopReading();
  }

  /** Entries a stream has sent: replies that replace cards, and an interrupt that ends the turn. */
  recorded(sink: LiveSink, entries: readonly ConversationEntry[], window: boolean, hasEarlier = false): void {
    if (this.disposed) return;
    // A joining stream's first entries: how far back what it read reaches, for the cards left undecided.
    if (this.joining.has(sink) && !this.reach.has(sink)) this.reach.set(sink, reachOf(entries, window, hasEarlier));
    this.guard('swap', () => this.readEntries(sink, entries, window));
  }

  /**
   * A stream is about to be sent the cards, its first entries read by the swap (R6.9): each card left
   * undecided whose reply those entries would hold, had it been recorded, is not recorded, and ends so;
   * one they do not reach back to, or with no entries read, goes unsaid.
   */
  private settle(reach: number | undefined): void {
    for (const card of this.cards.filter(open => open.undecided)) {
      if (reach !== undefined && reach <= card.since) this.endCard(card, 'not-recorded', null);
      else this.dropCard(card);
    }
  }

  /** `card` goes with nothing sent: Tower cannot say whether its reply was recorded (R6.9). */
  private dropCard(card: Card): void {
    this.cards = this.cards.filter(open => open !== card);
    if (card.giveUp !== null) clearTimeout(card.giveUp);
    card.giveUp = null;
    card.bullet?.dispose();
    card.bullet = null;
  }

  private readEntries(sink: LiveSink, entries: readonly ConversationEntry[], window: boolean): void {
    const uuids = new Set<string>();
    for (const entry of entries) {
      uuids.add(entry.uuid);
      const at = Date.parse(entry.timestamp);
      if (Number.isFinite(at) && (this.newest === null || at >= this.newest.at)) this.newest = { uuid: entry.uuid, at };
      // A card whose turn has ended is placed after the newest entry recorded by then, even one read later.
      for (const card of this.cards) {
        if (card.endedAt !== null && at <= card.endedAt && (card.after === null || at >= card.after.at)) card.after = { uuid: entry.uuid, at };
      }
      if (this.seen.has(entry.uuid)) continue;
      this.seen.set(entry.uuid, at);
      if (!Number.isFinite(at)) continue;
      if (entry.type === 'user') {
        const interrupted = entry.message.content.some(block => block.type === 'text' && INTERRUPT_MARKER.test(block.text));
        if (interrupted && this.turn !== null && at >= this.turn.reportedAt) {
          this.turnEnded(at);
          // An Esc Tower never saw (`afx attach` writes to the shellper directly) ends the served turn too.
          this.deps.interrupted?.(this.terminalId, at);
        }
        continue;
      }
      if (entry.type !== 'assistant' || entry.isSidechain === true) continue;
      for (const block of entry.message.content) {
        if (block.type !== 'text') continue;
        this.lastReplyAt = Math.max(this.lastReplyAt ?? at, at);
        this.recordedText(block.text, at, entry.uuid);
      }
    }
    // This stream has now sent these entries: the ends that waited on them follow them (all of them,
    // after a window).
    const pending = this.pendingEnds.get(sink);
    if (pending !== undefined) {
      const ready = pending.filter(item => window || uuids.has(item.uuid));
      const rest = pending.filter(item => !window && !uuids.has(item.uuid));
      if (rest.length === 0) this.pendingEnds.delete(sink);
      else this.pendingEnds.set(sink, rest);
      for (const item of ready) this.deliver(sink, item.event);
    }
    this.forgetIfIdle();
  }

  /**
   * One recorded text block: the card it replaces, if any. A block of this turn that no text card took
   * is remembered, so a reading that finds its rows later (a short reply recorded before any reading
   * anchored it, having replaced the fallback) never starts a card for it.
   */
  private recordedText(text: string, at: number, uuid: string): void {
    const turn = this.turn !== null && at >= this.turn.reportedAt ? this.turn : null;
    // The fallback holds no text: any reply of its span takes its place. A card with text needs its key.
    const card = this.cards.find(open => at >= open.since && at < open.until && (open.held === null || matchesCard(text, open.key)));
    // A block a text card took was that card's reply; any other block of this turn may still be found on
    // the screen, and must not start a card there.
    if (turn !== null && (card === undefined || card.held === null)) turn.recorded.push(normalizeForSwap(text));
    if (card === undefined) return;
    this.endCard(card, 'recorded', uuid);
    if (turn !== null) {
      if (card.held !== null) turn.taken.push({ key: card.key, reply: swapKey(text) });
      turn.swappedAt = this.now();
      turn.swappedEntryAt = at;
    }
  }

  /** End `card`: sent to every stream now, or, for `recorded`, as each sends entry `uuid`. */
  private endCard(card: Card, reason: 'recorded' | 'not-recorded', uuid: string | null): void {
    this.cards = this.cards.filter(open => open !== card);
    if (card.giveUp !== null) clearTimeout(card.giveUp);
    card.giveUp = null;
    if (card.bullet !== null) {
      if (this.turn !== null && !card.frozen) this.done.push(card.bullet);
      else card.bullet.dispose();
    }
    if (card.last === null) return; // never shown: nothing to end
    const event: ConversationLiveEndEvent = reason === 'recorded'
      ? { type: 'live-end', id: card.id, reason }
      : { type: 'live-end', id: card.id, reason, after: (card.endedAt === null ? this.newest : card.after)?.uuid ?? null };
    // A card that never held text showed no reply: nothing to send a joining stream (R6.9).
    if (reason === 'not-recorded' && card.held !== null) this.frozen.push({ last: card.last, end: event });
    for (const sink of this.sinks) {
      if (uuid === null) {
        this.deliver(sink, event);
        continue;
      }
      const pending = this.pendingEnds.get(sink) ?? [];
      pending.push({ uuid, event });
      this.pendingEnds.set(sink, pending);
    }
  }

  private startGivingUp(card: Card): void {
    if (card.giveUp !== null) return;
    card.giveUp = setTimeout(() => this.guard('give-up', () => {
      card.giveUp = null;
      if (!this.cards.includes(card)) return;
      // No stream reads the record for the swap now, so whether the reply came is not known: the next
      // stream that joins decides, from what it reads.
      if (this.sinks.size === 0) {
        card.undecided = true;
        return;
      }
      this.endCard(card, 'not-recorded', null);
      this.forgetIfIdle();
    }), this.deps.notRecordedMs ?? LIVE_NOT_RECORDED_MS);
    card.giveUp.unref?.();
  }

  // --- failures ---

  /** Whether the screen is read for text: the switch is on and extraction has not failed here. */
  private extracting(): boolean {
    return this.deps.extraction && !this.failed;
  }

  /**
   * Send `event` to one stream. A stream that throws is logged (once) and the others are still sent it:
   * one page's failure is that page's, never a reason to show every page of the agent the fallback.
   */
  private deliver(sink: LiveSink, event: LiveEvent): void {
    try {
      sink(event);
    } catch (err) {
      if (this.failures.has('send')) return;
      this.failures.add('send');
      this.deps.log('ERROR', `conversation: sending the live card to a page failed: ${describeError(err)}`);
    }
  }

  /**
   * Run `work` so that a failure in it (the mark, the extraction, the held text, the swap: streams are
   * guarded by `deliver`) is logged, once for each place and never with screen text, and turns
   * extraction off for this agent: its cards show the fallback (R6.6), which is the floor a change in
   * Claude Code can bring the card to, and Tower stays up.
   */
  private guard(where: string, work: () => void): void {
    try {
      work();
    } catch (err) {
      this.failed = true;
      this.mark?.marker.dispose();
      this.mark = null;
      this.markTries = 0;
      if (this.failures.has(where)) return;
      this.failures.add(where);
      this.deps.log('ERROR', `conversation: the live card's ${where} failed, showing the fallback for this agent: ${describeError(err)}`);
    }
  }

  // --- reading ---

  /** Whether the turn still wants its mark (R6.3): read whether or not a page streams the agent. */
  private wantsMark(): boolean {
    return this.extracting() && this.turn !== null && !this.turn.ended && this.mark === null && this.markTries > 0;
  }

  /** Whether the card is to be read now (R6.1). */
  private active(): boolean {
    if (this.disposed || this.sinks.size === 0 || this.turn === null || this.turn.ended) return false;
    return this.deps.store.get(this.workspacePath, this.agentId)?.activity === 'working';
  }

  /**
   * Read when due: at once the first time, then each reading at least `readMs` after the one before,
   * whether it was for the mark or the card or landed inside a frame (R6.1: one reading per agent at most
   * every 500 ms).
   */
  private schedule(): void {
    if (this.disposed || (!this.wantsMark() && !this.active())) {
      this.stopReading();
      return;
    }
    if (this.next !== null || this.reading) return;
    const readMs = this.deps.readMs ?? LIVE_READ_MS;
    const delay = this.lastReadAt === null ? 0 : Math.max(0, this.lastReadAt + readMs - this.now());
    this.next = setTimeout(() => {
      this.next = null;
      this.guard('reading', () => this.tick());
      // A reading that failed before it scheduled the next still gets one (a no-op when it did).
      this.guard('reading', () => this.schedule());
    }, delay);
    this.next.unref?.();
  }

  private stopReading(): void {
    if (this.next !== null) clearTimeout(this.next);
    this.next = null;
  }

  /**
   * One reading of the mirror: it sets the turn's mark if the turn still wants one, and updates the
   * card if a page streams the agent. A reading inside a frame is not used for either; the next is due
   * `readMs` later.
   */
  private tick(): void {
    if (this.reading || (!this.wantsMark() && !this.active())) return;
    this.lastReadAt = this.now();
    const screen = this.deps.screenOf(this.terminalId);
    if (screen === null) {
      // Tower makes a terminal's mirror on its first output: nothing is drawn yet, as before the input
      // box is, and the turn's start can be reported before its prompt's first bytes arrive.
      this.markTries = Math.max(0, this.markTries - 1);
      if (this.active()) this.update(null, null);
      this.schedule();
      return;
    }
    this.reading = true;
    this.deps.counters.mirrorReads += 1;
    const turn = this.turn;
    void screen.read().then(view => {
      this.reading = false;
      this.guard('reading', () => {
        if (this.disposed) return;
        if (this.turn === turn && this.wantsMark()) this.setMark(screen, view);
        if (this.active() && isWholeFrame(screen.cursorHidden)) this.update(screen, view);
      });
      this.guard('reading', () => this.schedule());
    }, () => {
      this.reading = false;
      this.guard('reading', () => this.schedule());
    });
  }

  /**
   * Set the turn's mark from this reading. A reading inside a frame, before the input box is drawn, or
   * before the turn's prompt is, may try again (as may one before the terminal has drawn anything, with
   * no mirror yet: `tick`); any other result (the alternate screen, a disposed
   * mirror, a marker refused) ends the trying.
   */
  private setMark(screen: SessionScreen, view: ScreenView): void {
    const result = markTurn(screen, view);
    if (typeof result !== 'string') {
      this.mark = result;
      this.markTries = 0;
      return;
    }
    this.markTries = result === 'part-frame' || result === 'no-input-box' || result === 'no-prompt' ? this.markTries - 1 : 0;
  }

  /**
   * One reading of a whole frame (or none, when the terminal has no mirror): the newest card grows or
   * closes, a new reply starts a card, the fallback is shown when there is nothing to show, and what
   * changed is sent. Synchronous from the read: nothing is fed between.
   */
  private update(screen: SessionScreen | null, view: ScreenView | null): void {
    let status = NO_STATUS;
    if (screen !== null && view !== null) {
      const rows = mirrorRows(view);
      status = statusOf(rows.slice(Math.max(0, view.term.buffer.active.baseY))) ?? NO_STATUS;
      this.readReply(rows, view, this.extracting() ? turnRows(this.mark, screen, view) : null);
    } else {
      this.readReply([], null, null);
    }
    this.ensureCard();
    this.send(status);
  }

  private readReply(rows: string[], view: ScreenView | null, turn: TurnRows): void {
    const current = this.current();
    if (view === null || turn === null) {
      // No trusted turn rows (no mirror; seeded, erased, reset or resized; the alternate screen): a
      // card with text cannot be continued, so it keeps what it holds and closes.
      current?.held?.apply([], true);
      return;
    }
    const boldAt = mirrorBold(view);
    if (current?.held != null && current.bullet !== null) {
      if (!current.bullet.isDisposed && current.bullet.line >= 0) {
        const line = current.bullet.line;
        current.held.apply(startsReply(rows, line, boldAt) ? replyAt(rows, line, boldAt).rows : [], true);
      } else {
        // The bullet has left the scrollback: the reply's rows from the top of the turn's rows.
        current.held.apply(turn.markGone ? replyFromTop(rows, 0, boldAt).rows : [], false);
      }
    }
    const bullets = replyBullets(rows, turn.start, boldAt);
    const newest = bullets[bullets.length - 1];
    if (newest === undefined) return;
    const currentLine = current?.bullet != null && !current.bullet.isDisposed ? current.bullet.line : -1;
    if (newest <= currentLine) return;
    if (this.done.some(marker => !marker.isDisposed && marker.line === newest)) return;
    const buffer = view.term.buffer.active;
    const bullet = view.term.registerMarker(newest - (buffer.baseY + buffer.cursorY));
    if (bullet === undefined) return;
    if (bullet.line !== newest) {
      bullet.dispose();
      return;
    }
    const held = new HeldReply(replyAt(rows, newest, boldAt).rows, view.cols - REPLY_INDENT);
    const key = swapKey(held.value);
    if (this.turn !== null && key !== '' && (this.turn.recorded.some(text => text.startsWith(key)) || this.turn.taken.some(taken => key === taken.key || key === taken.reply))) {
      // Recorded before any reading found it, or drawn again where no bullet marks it: never a card.
      this.done.push(bullet);
      return;
    }
    // A card showing the fallback becomes this reply's; a card with another reply's text stops growing.
    if (current !== undefined && current.held === null) {
      current.held = held;
      current.bullet = bullet;
      current.key = key;
      return;
    }
    if (current !== undefined) {
      current.frozen = true;
      current.flush = true;
    }
    const turnNow = this.turn;
    if (turnNow === null) {
      bullet.dispose();
      return;
    }
    this.addCard(this.newCard(turnNow, held, bullet, key, turnNow.reportedAt));
  }

  /** The newest card, while it still changes. */
  private current(): Card | undefined {
    const last = this.cards[this.cards.length - 1];
    return last !== undefined && !last.frozen ? last : undefined;
  }

  /** With no card open, the fallback: at once in a turn with no swap yet, else after the grace. */
  private ensureCard(): void {
    const turn = this.turn;
    if (turn === null || turn.ended || this.current() !== undefined) return;
    if (turn.swappedAt !== null && this.now() - turn.swappedAt < (this.deps.fallbackGraceMs ?? FALLBACK_GRACE_MS)) return;
    // After a swap, only a reply recorded after the one that took the last card's place stands for it.
    this.addCard(this.newCard(turn, null, null, '', turn.swappedEntryAt ?? turn.reportedAt));
  }

  /**
   * Open `card`. A card an earlier turn left showing only the fallback ends now rather than when its 5 s
   * run out: it holds no reply to lose, and a page shows one card being written at a time (issue #2340).
   * One holding text still waits for its recorded reply.
   */
  private addCard(card: Card): void {
    for (const old of this.cards.filter(open => open.held === null && open.endedAt !== null)) this.endCard(old, 'not-recorded', null);
    this.cards.push(card);
  }

  private newCard(turn: Turn, held: HeldReply | null, bullet: IMarker | null, key: string, since: number): Card {
    return {
      id: (this.deps.newId ?? randomUUID)(),
      since,
      until: Number.POSITIVE_INFINITY,
      turnStartedAt: turn.startedAt,
      held,
      bullet,
      key,
      frozen: false,
      flush: false,
      giveUp: null,
      undecided: false,
      endedAt: null,
      after: null,
      last: null,
      lastShown: null,
    };
  }

  /** Send every card whose shown content changed. */
  private send(status: StatusFacts): void {
    for (const card of this.cards) {
      if (card.frozen && !card.flush) continue;
      card.flush = false;
      // The key is the card's first 200 normalised characters (R6.8): it grows with the card until then.
      if (card.held !== null && [...card.key].length < SWAP_PREFIX_CHARS) card.key = swapKey(card.held.value);
      const elapsedMs = Math.max(0, this.now() - card.turnStartedAt);
      const activity = status.thinking ? 'thinking' : 'writing';
      const tokens = status.tokens === undefined ? {} : { tokens: status.tokens };
      const event: ConversationLiveEvent = card.held === null
        ? { type: 'live', id: card.id, mode: 'fallback', activity, elapsedMs, ...tokens }
        : { type: 'live', id: card.id, mode: 'text', activity, elapsedMs, ...tokens, text: card.held.value, ...(card.held.more ? { more: true } : {}) };
      // The fallback shows elapsed time in whole seconds; a card with text does not change with time alone.
      const shown = JSON.stringify({ ...event, elapsedMs: card.held === null ? Math.floor(elapsedMs / 1000) : 0 });
      if (shown === card.lastShown) continue;
      card.lastShown = shown;
      card.last = event;
      for (const sink of this.sinks) this.deliver(sink, event);
    }
  }

  /**
   * The turn is over (another starts at `nextAt`, record time, or the session or the tracker ends):
   * its mark and its bullets go; its open cards stop changing and keep waiting for their reply, which
   * must have been written before `nextAt`; a turn whose end was never reported is ended now.
   */
  private closeTurn(nextAt: number): void {
    this.markTries = 0;
    this.mark?.marker.dispose();
    this.mark = null;
    for (const marker of this.done) marker.dispose();
    this.done = [];
    this.stopReading();
    const ended = this.turn?.ended ?? true;
    this.cards = this.cards.filter(card => {
      if (card.last !== null) return true;
      if (card.giveUp !== null) clearTimeout(card.giveUp);
      card.bullet?.dispose();
      return false;
    });
    for (const card of this.cards) {
      card.bullet?.dispose();
      card.bullet = null;
      card.frozen = true;
      card.flush = false;
      card.until = Math.min(card.until, nextAt);
      if (!ended) this.endsWithTurn(card, nextAt);
    }
    this.turn = null;
  }

  /** A tracker with no stream, no open turn and no card is dropped. */
  private forgetIfIdle(): void {
    if (this.disposed || this.sinks.size > 0 || this.joining.size > 0 || this.cards.length > 0 || this.frozen.length > 0) return;
    if (this.turn !== null && !this.turn.ended) return;
    this.dispose();
    this.onIdle();
  }
}

/**
 * How far back a joining stream's first entries reach, by record time (R6.9). A resume reaches its
 * cursor, and everything before the cursor this stream or an earlier one sent through the swap: the
 * whole record, for the swap. So does a window with nothing earlier. A window with more before it
 * reaches its oldest entry's time; one with no time read reaches nothing.
 */
function reachOf(entries: readonly ConversationEntry[], window: boolean, hasEarlier: boolean): number {
  if (!window || !hasEarlier) return Number.NEGATIVE_INFINITY;
  let oldest = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    const at = Date.parse(entry.timestamp);
    if (Number.isFinite(at)) oldest = Math.min(oldest, at);
  }
  return oldest;
}

/**
 * What a log line says of an error: its class, and its code when it is a plain identifier
 * (`ERR_STREAM_DESTROYED`). Never its message: an error thrown by a stream or a parser may carry the
 * text it was handling, and Tower never logs live-card or screen text (R4.6).
 */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return 'a non-error value';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? `${err.name} ${code}` : err.name;
}
