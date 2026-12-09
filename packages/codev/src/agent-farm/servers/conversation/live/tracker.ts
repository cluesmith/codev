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
 *   ends (the reporter's turn end, or an interrupt in the record).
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
import { REPLY_INDENT, isReplyBullet, isWholeFrame, type StatusFacts } from './contract.js';
import { replyAt, replyBullets, replyFromTop, statusOf } from './extract.js';
import { HeldReply } from './hold.js';
import { markTurn, mirrorRows, turnRows, type TurnMark, type TurnRows } from './mark.js';
import { matchesCard, normalizeForSwap, swapKey } from './normalize.js';

/** How often an agent's mirror is read while a page streams it (R6.1). */
export const LIVE_READ_MS = 500;

/** How long after a turn's end a card waits for its recorded reply (R6.9). */
export const LIVE_NOT_RECORDED_MS = 5_000;

/** After a recorded reply took its card's place, how long before an empty card is shown. */
export const FALLBACK_GRACE_MS = 2_000;

/** How soon a reading that landed inside a frame is tried again, and how many times. */
const PART_FRAME_RETRY_MS = 40;
const PART_FRAME_RETRIES = 3;

/** How soon a turn's mark is tried again when its reading landed inside a frame, and how many times. */
const MARK_RETRY_MS = 50;
const MARK_RETRIES = 20;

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

/** A stream's hold on its agent's live card. */
export interface LiveAttachment {
  /** Entries the stream has just sent (a window, a page of the tail): the swap reads them. */
  recorded(entries: readonly ConversationEntry[]): void;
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
  /** The swap's key: the card's first 200 normalised characters; '' for the fallback. */
  key: string;
  /** A newer card has started, or its turn has: it no longer changes. */
  frozen: boolean;
  /** Frozen since it was last sent: sent once more as it stands. */
  flush: boolean;
  /** Given up on (`not-recorded`) when this fires: set when its turn ends. */
  giveUp: NodeJS.Timeout | null;
  last: ConversationLiveEvent | null;
  lastShown: string | null;
}

interface Turn {
  /** Tower's clock at the turn's start: elapsed time counts from here. */
  startedAt: number;
  /** The report's own time: this turn's entries are written at or after it. */
  reportedAt: number;
  ended: boolean;
  /** Tower's clock when a recorded reply last took a card's place, and that entry's record time. */
  swappedAt: number | null;
  swappedEntryAt: number | null;
  /** Normalised texts of this turn's recorded replies. */
  recorded: string[];
}

const NO_STATUS: StatusFacts = { thinking: false };

function agentKey(workspacePath: string, agentId: string): string {
  return `${workspacePath}\0${agentId}`;
}

/** Tower's live cards, one tracker per agent. */
export class LiveCards {
  private readonly trackers = new Map<string, AgentTracker>();

  private readonly onLifecycle = (notice: AgentLifecycleNotice): void => {
    if (notice.event !== 'turn-started' && notice.event !== 'turn-ended' && notice.event !== 'session-started') return;
    const key = agentKey(notice.workspacePath, notice.agentId);
    let tracker = this.trackers.get(key);
    if (notice.event === 'turn-started') {
      if (!this.on()) return;
      const agent = this.deps.agents.findByStateKey(notice.workspacePath, notice.agentId);
      if (agent === null || agent.harness !== 'claude') return;
      tracker ??= this.track(key, notice.workspacePath, notice.agentId, agent.terminalId);
      tracker.turnStarted(agent.terminalId);
      return;
    }
    if (tracker === undefined) return;
    if (notice.event === 'turn-ended') tracker.turnEnded();
    else tracker.sessionStarted();
  };

  private readonly onStateChange = (change: AgentStateChange): void => {
    this.trackers.get(agentKey(change.workspacePath, change.agentId))?.stateChanged();
  };

  private readonly onSetting = (value: string): void => {
    if (value !== 'off') return;
    for (const tracker of [...this.trackers.values()]) tracker.dispose();
    this.trackers.clear();
  };

  constructor(private readonly deps: LiveDeps) {
    deps.store.on(AGENT_LIFECYCLE_EVENT, this.onLifecycle);
    deps.store.on(AGENT_STATE_CHANGED, this.onStateChange);
    deps.setting.on(CONVERSATION_VIEW_SETTING_CHANGED, this.onSetting);
  }

  /** A stream of `agent` opens: it is sent every open card, then every change. */
  attach(agent: ConversationAgentInfo, sink: LiveSink): LiveAttachment {
    const { workspacePath, agentId } = agent.stateKey;
    const key = agentKey(workspacePath, agentId);
    const tracker = this.trackers.get(key) ?? this.track(key, workspacePath, agentId, agent.terminalId);
    tracker.attach(sink);
    let detached = false;
    return {
      recorded: entries => {
        if (!detached) tracker.recorded(sink, entries);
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
  private readonly sinks = new Set<LiveSink>();
  /** Ends a stream has not been sent yet: it has not sent the entry that replaces the card. */
  private readonly pendingEnds = new Map<LiveSink, Array<{ uuid: string; event: ConversationLiveEndEvent }>>();
  private seen = new Set<string>();
  private mark: TurnMark | null = null;
  private turn: Turn | null = null;
  private cards: Card[] = [];
  /** Bullets of this turn's replies already recorded: never a new card. */
  private done: IMarker[] = [];
  /** The next reading, at least `readMs` after the last one used. */
  private next: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private lastReadAt: number | null = null;
  private markTimer: NodeJS.Timeout | null = null;
  private reading = false;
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
    this.sinks.add(sink);
    for (const card of this.cards) if (card.last !== null) sink(card.last);
    this.schedule();
  }

  detach(sink: LiveSink): void {
    this.sinks.delete(sink);
    this.pendingEnds.delete(sink);
    this.schedule();
    this.forgetIfIdle();
  }

  /** The reporter reported a turn's start: a new turn, and its mark. */
  turnStarted(terminalId: string): void {
    if (this.disposed) return;
    this.terminalId = terminalId;
    const reportedAt = this.deps.store.get(this.workspacePath, this.agentId)?.reportedAt ?? this.now();
    this.closeTurn(reportedAt);
    this.turn = { startedAt: this.now(), reportedAt, ended: false, swappedAt: null, swappedEntryAt: null, recorded: [] };
    if (this.deps.extraction) this.setMark(0);
    this.schedule();
  }

  /** The reporter reported the turn's end: open cards wait for their recorded reply, then give up. */
  turnEnded(): void {
    const turn = this.turn;
    if (turn === null || turn.ended) return;
    turn.ended = true;
    this.schedule();
    for (const card of this.cards) this.startGivingUp(card);
    this.forgetIfIdle();
  }

  /** A new session: nothing of the old one's cards carries over (the page resets on `session`). */
  sessionStarted(): void {
    this.closeTurn(Number.POSITIVE_INFINITY);
    for (const card of this.cards) if (card.giveUp !== null) clearTimeout(card.giveUp);
    this.cards = [];
    this.pendingEnds.clear();
    this.seen = new Set();
    this.forgetIfIdle();
  }

  stateChanged(): void {
    this.schedule();
  }

  /** The setting turned off, or Tower is stopping: no mark, no timer, nothing sent. */
  dispose(): void {
    if (this.disposed) return;
    this.closeTurn(Number.POSITIVE_INFINITY);
    for (const card of this.cards) if (card.giveUp !== null) clearTimeout(card.giveUp);
    this.disposed = true;
    this.cards = [];
    this.sinks.clear();
    this.pendingEnds.clear();
    this.stopReading();
  }

  /** Entries a stream has sent: replies that replace cards, and an interrupt that ends the turn. */
  recorded(sink: LiveSink, entries: readonly ConversationEntry[]): void {
    if (this.disposed) return;
    const uuids = new Set<string>();
    for (const entry of entries) {
      uuids.add(entry.uuid);
      if (this.seen.has(entry.uuid)) continue;
      this.seen.add(entry.uuid);
      const at = Date.parse(entry.timestamp);
      if (!Number.isFinite(at)) continue;
      if (entry.type === 'user') {
        const interrupted = entry.message.content.some(block => block.type === 'text' && INTERRUPT_MARKER.test(block.text));
        if (interrupted && this.turn !== null && at >= this.turn.reportedAt) this.turnEnded();
        continue;
      }
      if (entry.type !== 'assistant' || entry.isSidechain === true) continue;
      for (const block of entry.message.content) {
        if (block.type === 'text') this.recordedText(block.text, at, entry.uuid);
      }
    }
    // This stream has now sent these entries: the ends that waited on them follow them.
    const pending = this.pendingEnds.get(sink);
    if (pending !== undefined) {
      const ready = pending.filter(item => uuids.has(item.uuid));
      const rest = pending.filter(item => !uuids.has(item.uuid));
      if (rest.length === 0) this.pendingEnds.delete(sink);
      else this.pendingEnds.set(sink, rest);
      for (const item of ready) sink(item.event);
    }
    this.forgetIfIdle();
  }

  /**
   * One recorded text block: the card it replaces, if any. A block of this turn is remembered either
   * way, so a reading that finds its rows later (a short reply recorded before any reading anchored it,
   * having replaced the fallback) never starts a card for it.
   */
  private recordedText(text: string, at: number, uuid: string): void {
    const turn = this.turn !== null && at >= this.turn.reportedAt ? this.turn : null;
    turn?.recorded.push(normalizeForSwap(text));
    const card = this.cards.find(open => at >= open.since && at < open.until && (open.key === '' || matchesCard(text, open.key)));
    if (card === undefined) return;
    this.endCard(card, 'recorded', uuid);
    if (turn !== null) {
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
    const event: ConversationLiveEndEvent = { type: 'live-end', id: card.id, reason };
    for (const sink of this.sinks) {
      if (uuid === null) {
        sink(event);
        continue;
      }
      const pending = this.pendingEnds.get(sink) ?? [];
      pending.push({ uuid, event });
      this.pendingEnds.set(sink, pending);
    }
  }

  private startGivingUp(card: Card): void {
    if (card.giveUp !== null) return;
    card.giveUp = setTimeout(() => {
      card.giveUp = null;
      if (!this.cards.includes(card)) return;
      this.endCard(card, 'not-recorded', null);
      this.forgetIfIdle();
    }, this.deps.notRecordedMs ?? LIVE_NOT_RECORDED_MS);
    card.giveUp.unref?.();
  }

  // --- the mark ---

  private setMark(attempt: number): void {
    this.markTimer = null;
    const screen = this.deps.screenOf(this.terminalId);
    if (screen === null) return;
    this.deps.counters.mirrorReads += 1;
    const turn = this.turn;
    void screen.read().then(view => {
      if (this.disposed || this.turn !== turn || turn === null || turn.ended) return;
      const result = markTurn(screen, view);
      if (typeof result !== 'string') {
        this.mark = result;
        return;
      }
      if ((result === 'part-frame' || result === 'no-input-box') && attempt < MARK_RETRIES) {
        this.markTimer = setTimeout(() => this.setMark(attempt + 1), MARK_RETRY_MS);
        this.markTimer.unref?.();
      }
    });
  }

  // --- reading ---

  /** Whether the mirror is to be read now (R6.1). */
  private active(): boolean {
    if (this.disposed || this.sinks.size === 0 || this.turn === null || this.turn.ended) return false;
    return this.deps.store.get(this.workspacePath, this.agentId)?.activity === 'working';
  }

  /** Read when due: at once the first time, then each reading at least `readMs` after the last used. */
  private schedule(): void {
    if (!this.active()) {
      this.stopReading();
      return;
    }
    if (this.next !== null || this.retry !== null || this.reading) return;
    const readMs = this.deps.readMs ?? LIVE_READ_MS;
    const delay = this.lastReadAt === null ? 0 : Math.max(0, this.lastReadAt + readMs - this.now());
    this.next = setTimeout(() => {
      this.next = null;
      this.tick(0);
    }, delay);
    this.next.unref?.();
  }

  private stopReading(): void {
    if (this.next !== null) clearTimeout(this.next);
    if (this.retry !== null) clearTimeout(this.retry);
    this.next = null;
    this.retry = null;
  }

  /** One reading; one inside a frame is tried again a few times, then the slot is spent. */
  private tick(attempt: number): void {
    if (this.reading || !this.active()) return;
    const screen = this.deps.screenOf(this.terminalId);
    if (screen === null) {
      this.lastReadAt = this.now();
      this.update(null, null);
      this.schedule();
      return;
    }
    this.reading = true;
    this.deps.counters.mirrorReads += 1;
    void screen.read().then(view => {
      this.reading = false;
      if (!this.active()) return;
      if (!isWholeFrame(screen.cursorHidden)) {
        if (attempt < PART_FRAME_RETRIES) {
          this.retry = setTimeout(() => {
            this.retry = null;
            this.tick(attempt + 1);
          }, PART_FRAME_RETRY_MS);
          this.retry.unref?.();
          return;
        }
        this.lastReadAt = this.now();
        this.schedule();
        return;
      }
      this.lastReadAt = this.now();
      this.update(screen, view);
      this.schedule();
    }, () => {
      this.reading = false;
      this.lastReadAt = this.now();
      this.schedule();
    });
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
      this.readReply(rows, view, this.deps.extraction ? turnRows(this.mark, screen, view) : null);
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
    if (current?.held != null && current.bullet !== null) {
      if (!current.bullet.isDisposed && current.bullet.line >= 0) {
        const line = current.bullet.line;
        current.held.apply(isReplyBullet(rows[line] ?? '') ? replyAt(rows, line).rows : [], true);
      } else {
        // The bullet has left the scrollback: the reply's rows from the top of the turn's rows.
        current.held.apply(turn.markGone ? replyFromTop(rows, 0).rows : [], false);
      }
    }
    const bullets = replyBullets(rows, turn.start);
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
    const held = new HeldReply(replyAt(rows, newest).rows, view.cols - REPLY_INDENT);
    const key = swapKey(held.value);
    if (this.turn !== null && key !== '' && this.turn.recorded.some(text => text.startsWith(key))) {
      // Recorded before any reading found it: never a card.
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
    this.cards.push(this.newCard(turnNow, held, bullet, key, turnNow.reportedAt));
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
    this.cards.push(this.newCard(turn, null, null, '', turn.swappedEntryAt ?? turn.reportedAt));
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
      last: null,
      lastShown: null,
    };
  }

  /** Send every card whose shown content changed. */
  private send(status: StatusFacts): void {
    for (const card of this.cards) {
      if (card.frozen && !card.flush) continue;
      card.flush = false;
      if (card.held !== null && card.key === '') card.key = swapKey(card.held.value);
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
      for (const sink of this.sinks) sink(event);
    }
  }

  /**
   * The turn is over (another starts at `nextAt`, record time, or the session or the tracker ends):
   * its mark and its bullets go; its open cards stop changing and keep waiting for their reply, which
   * must have been written before `nextAt`; a turn whose end was never reported is ended now.
   */
  private closeTurn(nextAt: number): void {
    if (this.markTimer !== null) clearTimeout(this.markTimer);
    this.markTimer = null;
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
      if (!ended) this.startGivingUp(card);
    }
    this.turn = null;
  }

  /** A tracker with no stream, no open turn and no card is dropped. */
  private forgetIfIdle(): void {
    if (this.disposed || this.sinks.size > 0 || this.cards.length > 0) return;
    if (this.turn !== null && !this.turn.ended) return;
    this.dispose();
    this.onIdle();
  }
}
