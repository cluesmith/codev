/**
 * The conversation streams of one page (Spec 2136, R3.2, R3.5–R3.8, R12.2).
 *
 * A **feed** is what the page holds of one terminal's conversation: its entries (phase 5's `EntryLog`,
 * which drops an entry it already holds, by `uuid`), the cursor a reconnect resumes after, where "Show
 * earlier" pages back from, the session, and what `hello` said. A feed outlives its stream, so a tab
 * shown again resumes by cursor rather than reading the window again.
 *
 * The **manager** holds at most one stream per pane (Amendment B: the desktop's left and right panes, or
 * the phone's one), so ten Conversation tabs hold at most two streams:
 *
 * - a feed shown in a pane opens its stream; another feed taking the pane closes the previous one at once;
 * - a feed no longer in view, or every feed while the document is hidden, keeps its stream 30 s and
 *   then closes it;
 * - a stream that drops reconnects after 1 s, doubling to 15 s, with `after=` the last cursor; the delay
 *   starts afresh once a stream has stayed open `STEADY_MS` after its `hello`;
 * - `hello { supported: false }` and `misfit` stop the stream: the tab hands the person its terminal.
 *
 * The feed also holds the **live cards** (R6): the reply in progress, one card per text block, from
 * `live` events. `live-end recorded` removes a card in favour of the formatted reply (Tower sends it
 * after the entry that replaces the card, R6.8); `not-recorded` freezes and marks it, kept in its place
 * until the session changes (R6.9), unless the card only ever showed the fallback, which held no reply
 * and goes. A stream that (re)connects is sent the session's frozen cards (each
 * `live`, then its end) and every open card whole, after its window and before its `state` (`stream.ts`'s
 * start), so an open card not sent again by that `state` was recorded while the page was away: its reply
 * is in the entries the reconnect brought, and it goes.
 *
 * One card is open at a time, and none outlives its turn (issue #2340). Tower ends each card itself;
 * should it not, the page still never draws two: any card still open when a newer card begins goes,
 * and so does any card still open `STALE_CARD_MS` after the agent went idle. Either is said on the
 * console, so this guard never hides a fault in Tower. A reply block whose record is slower than the
 * next block's start goes too, and its text is back as an entry when the record comes.
 *
 * A frame the page cannot read (issue #2508: its data is not one event's JSON, as when the road between
 * Tower and the page cuts a large frame short or joins two answers) ends its connection at once: nothing
 * after it is handled, so a `state` never goes in past an `entries` that was lost, and the page rejoins
 * by cursor with the usual backoff. It is said on the console, with sizes and the event's type only.
 * After `UNREADABLE_AFTER` such connections in a row with no entries read, the feed is `unreadable`, and
 * the view says the conversation is behind; the next entries read take that back.
 *
 * Streams are read with `fetch`, the key in a header, from URLs relative to the page (R12.1, R12.2), or
 * to the workspace's base the feed was first asked for with (Spec 2294).
 */

import type {
  ConversationAgent,
  ConversationEntriesEvent,
  ConversationEntry,
  ConversationLiveEndEvent,
  ConversationLiveEvent,
  ConversationReporterCase,
  ConversationSessionEvent,
  ConversationStateEvent,
  ConversationStreamEvent,
  ConversationUnsupportedReason,
} from '@cluesmith/codev-types';
import { getAuthHeaders } from '../lib/api.js';
import { conversationStreamUrl, fetchEarlier, type EarlierPage } from './api.js';
import { EntryLog } from './model/items.js';

/** How long a stream no longer in view (or in a hidden document) stays open (R3.8). */
export const LINGER_MS = 30_000;
/** The first reconnect's delay; each next one doubles, up to `BACKOFF_MAX_MS` (R3.7). */
export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_MAX_MS = 15_000;
/**
 * A stream open this long after its `hello` was steady: its drop starts the delay afresh. One that drops
 * sooner keeps doubling it, so a Tower that says `hello` and drops at once is not asked every second.
 */
export const STEADY_MS = BACKOFF_MAX_MS;
/**
 * Connections in a row that ended on a frame the page could not read, with no entries read, before the
 * view says it is behind (issue #2508). Each is rejoined with the usual backoff.
 */
export const UNREADABLE_AFTER = 3;
/** Tower pings every 15 s: a stream silent for three pings is taken as dropped. */
export const SILENCE_MS = 45_000;
/**
 * Tower ends every card within 5 s of its turn's end (R6.9). A card still open this long after the agent
 * went idle it never will: the page drops it, and says so (issue #2340).
 */
export const STALE_CARD_MS = 15_000;

/** A live card as the page holds it (R6). */
export interface LiveCardState {
  id: string;
  /** The card's last `live` event: its whole text so far, or the fallback's facts. */
  event: ConversationLiveEvent;
  /** The page's clock when that event arrived: the fallback's elapsed time ticks on from here. */
  receivedAt: number;
  /** `live-end not-recorded`: frozen and marked "Claude Code did not record this reply" (R6.9). */
  frozen: boolean;
  /**
   * The page's clock when the agent went idle with the card open: its turn is over, so its elapsed time
   * stops there (issue #2340: the state wins). Null while its turn goes on.
   */
  stoppedAt: number | null;
  /**
   * For a frozen card: the newest entry Tower had read when it froze (`live-end`'s `after`), so the
   * card keeps its place as the conversation goes on (null: before every entry).
   */
  after: string | null;
}

/** The panes a stream belongs to: the desktop's two, or the phone's one. */
export type PaneId = 'left' | 'right' | 'phone';

export type FeedStatus =
  /** No stream: never opened, or closed after lingering. */
  | 'idle'
  | 'connecting'
  | 'live'
  /** The stream dropped; it reconnects at `retryAt`. */
  | 'reconnecting'
  /** `hello { supported: false }`: the view is not offered for this terminal (`unsupported` says why). */
  | 'unsupported'
  /** Tower could not fit or read the record: the tab hands the person its terminal (R11.2). */
  | 'misfit';

export interface FeedSnapshot {
  status: FeedStatus;
  unsupported: ConversationUnsupportedReason | null;
  agent: ConversationAgent | null;
  /** Whether the release contract check has passed for `version` (R11.5). */
  verified: boolean;
  /** Claude Code's version, from the record, when Tower has read one. */
  version: string | null;
  sessionId: string | null;
  /** Whether the session's record has been found (R3.9); null before the first `session` event. */
  recordFound: boolean | null;
  /** Issue #2252: with no record found, whether Tower cannot tell which session the agent is in. */
  sessionUndetermined: boolean;
  /** Spec 2410 (R7.6): the start-up case Tower gives for a Codex agent with no record; null otherwise. */
  reporter: ConversationReporterCase | null;
  /** The session that replaced an earlier one while this page held the feed (R3.2's divider). */
  newSession: string | null;
  entries: readonly ConversationEntry[];
  /** Bumped whenever `entries` changes. */
  entriesRevision: number;
  /** Whether there is more before the first entry held ("Show earlier"). */
  hasEarlier: boolean;
  earlier: 'idle' | 'loading' | 'failed';
  earlierError: string | null;
  /** The agent's turn state (R7.1), as last sent. */
  agentState: ConversationStateEvent | null;
  /** The live cards, in the order they began (R6.8: one per text block). */
  live: readonly LiveCardState[];
  /**
   * The cards the formatted reply has just replaced (`live-end recorded`), and a count bumped with
   * each such swap, so the view can keep the reader's place across it (R6.8).
   */
  swapped: { ids: readonly string[]; revision: number };
  misfit: { reason: string; version: string } | null;
  /** When the next reconnect is due (epoch ms), while `reconnecting`. */
  retryAt: number | null;
  /**
   * Issue #2508: the last `UNREADABLE_AFTER` connections each ended on a frame the page could not read,
   * with no entries read: what the page holds may be behind the record.
   */
  unreadable: boolean;
}

/** What the streams use from the page; tests give their own. */
export interface StreamDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  fetchEarlier(terminalId: string, before: string, signal: AbortSignal, base?: string): Promise<EarlierPage>;
  /** Whether the document is hidden, and a way to hear it change. */
  hidden(): boolean;
  onVisibilityChange(listener: () => void): () => void;
  now(): number;
}

const browserDeps: StreamDeps = {
  fetch: (url, init) => fetch(url, init),
  fetchEarlier,
  hidden: () => typeof document !== 'undefined' && document.hidden,
  onVisibilityChange: listener => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
  now: () => Date.now(),
};

/** What an event tells the stream to do next. */
type Next = 'continue' | 'stop';

const INITIAL: FeedSnapshot = {
  status: 'idle',
  unsupported: null,
  agent: null,
  verified: false,
  version: null,
  sessionId: null,
  recordFound: null,
  sessionUndetermined: false,
  reporter: null,
  newSession: null,
  entries: [],
  entriesRevision: 0,
  hasEarlier: false,
  earlier: 'idle',
  earlierError: null,
  agentState: null,
  live: [],
  swapped: { ids: [], revision: 0 },
  misfit: null,
  retryAt: null,
  unreadable: false,
};

/** One terminal's conversation, as the page holds it. */
export class ConversationFeed {
  private state: FeedSnapshot = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly log = new EntryLog();
  /** Where a reconnect resumes (`after=`): the position after the last entry held. */
  private cursor: string | null = null;
  /** Where "Show earlier" pages back from: the position of the first entry held. */
  private earliest: string | null = null;
  /** Bumped when the entries are dropped, so a page back asked for before is not added after. */
  private generation = 0;
  private earlierRequest: AbortController | null = null;
  /** The last session this page held, so a later one is drawn under a divider. */
  private lastSession: string | null = null;
  /**
   * After a (re)connect's `hello`: the open cards Tower has not sent again yet. Those still here at its
   * first `state` ended while the page was away (Tower sends the open cards before `state`).
   */
  private unconfirmed: Set<string> | null = null;
  /** Whether the (re)connect has brought an entry the page did not hold, before its first `state`. */
  private arrived = false;
  /** The check for cards still open `STALE_CARD_MS` after the agent went idle; a newer `state` replaces it. */
  private staleCheck: ReturnType<typeof setTimeout> | null = null;
  /**
   * The cards this page's guard dropped (issue #2340), until Tower ends them: one whose reply is then
   * recorded still counts as a swap, so "Reply complete" is said when its entry comes.
   */
  private readonly guardDropped = new Set<string>();
  /** Connections in a row that ended on a frame the page could not read, since entries were last read. */
  private damagedInARow = 0;
  /** Set by the manager: read the window again (a page back found the cursor stale, R3.6). */
  onStale: (() => void) | null = null;

  constructor(
    readonly terminalId: string,
    private readonly deps: Pick<StreamDeps, 'fetchEarlier' | 'now'> = browserDeps,
    /** The workspace's base, for a page that is not its own (Spec 2294); absent, the page's. */
    readonly base?: string,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): FeedSnapshot => this.state;

  /** The cursor a stream opening now resumes after; null reads the window. */
  resumeAfter(): string | null {
    return this.cursor;
  }

  /** Read the window afresh on the next connect. */
  forgetCursor(): void {
    this.cursor = null;
  }

  /**
   * A connection ended on a frame the page could not read (issue #2508); the manager rejoins by cursor.
   * Past `UNREADABLE_AFTER` in a row with no entries read, the view says it is behind.
   */
  streamDamaged(): void {
    this.damagedInARow += 1;
    if (this.damagedInARow >= UNREADABLE_AFTER && !this.state.unreadable) this.update({ unreadable: true });
  }

  /** The stream's state changes (the manager's). */
  setStatus(status: FeedStatus, retryAt: number | null = null): void {
    if (this.state.status === status && this.state.retryAt === retryAt) return;
    this.update({ status, retryAt });
  }

  /** Let a feed the view handed back to the terminal stream again (the person asked, or the setting came back). */
  retry(): void {
    if (this.state.status === 'misfit') this.cursor = null;
    this.update({ status: 'idle', unsupported: null, misfit: null, retryAt: null });
  }

  /** Whether the stream may open: not while the view is handed back. */
  get handedBack(): boolean {
    return this.state.status === 'unsupported' || this.state.status === 'misfit';
  }

  /** One event from the stream. */
  handle(event: ConversationStreamEvent): Next {
    switch (event.type) {
      case 'hello':
        if (!event.supported) {
          this.update({ status: 'unsupported', unsupported: event.reason ?? null, agent: event.agent ?? null, retryAt: null });
          return 'stop';
        }
        this.unconfirmed = new Set(this.state.live.filter(card => !card.frozen).map(card => card.id));
        this.arrived = false;
        this.update({
          status: 'live',
          retryAt: null,
          agent: event.agent ?? null,
          verified: event.verified,
          ...(event.version === undefined ? {} : { version: event.version }),
        });
        return 'continue';
      case 'session':
        this.session(event);
        return 'continue';
      case 'entries':
        this.entries(event);
        return 'continue';
      case 'state':
        this.update({ agentState: event, ...this.confirmCards() });
        this.stopStaleCheck();
        if (event.activity === 'idle') this.turnOver();
        return 'continue';
      case 'live':
        this.liveCard(event);
        return 'continue';
      case 'live-end':
        this.liveEnd(event);
        return 'continue';
      case 'misfit':
        this.update({ status: 'misfit', misfit: { reason: event.reason, version: event.version }, retryAt: null });
        return 'stop';
      default:
        // `reset` is followed by the window that replaces every entry; `ping` only keeps the stream
        // open; asks are step 2's.
        return 'continue';
    }
  }

  /** "Show earlier": the next 300 entries back (R5.11). */
  async loadEarlier(): Promise<void> {
    const before = this.earliest;
    if (before === null || !this.state.hasEarlier || this.state.earlier === 'loading') return;
    const generation = this.generation;
    const request = new AbortController();
    this.earlierRequest = request;
    this.update({ earlier: 'loading', earlierError: null });
    let result: EarlierPage;
    try {
      result = await (this.base === undefined
        ? this.deps.fetchEarlier(this.terminalId, before, request.signal)
        : this.deps.fetchEarlier(this.terminalId, before, request.signal, this.base));
    } catch (err) {
      if (generation !== this.generation || request.signal.aborted) return;
      this.earlierRequest = null;
      this.update({ earlier: 'failed', earlierError: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (generation !== this.generation) return;
    this.earlierRequest = null;
    if (result.kind === 'stale') {
      // The record changed under the cursor: read the window again (R3.6).
      this.update({ earlier: 'idle' });
      this.cursor = null;
      this.onStale?.();
      return;
    }
    const { page } = result;
    this.log.prepend(page.entries);
    this.earliest = page.cursor;
    this.update({
      entries: this.log.entries,
      entriesRevision: this.state.entriesRevision + 1,
      hasEarlier: page.hasEarlier,
      earlier: 'idle',
      ...(page.misfit === undefined ? {} : { status: 'misfit' as const, misfit: page.misfit }),
    });
    if (page.misfit !== undefined) this.onMisfit?.();
  }

  /** Set by the manager: a page back carried a misfit, so the stream stops. */
  onMisfit: (() => void) | null = null;

  private session(event: ConversationSessionEvent): void {
    const change: Partial<FeedSnapshot> = {
      sessionId: event.sessionId,
      recordFound: event.recordFound,
      sessionUndetermined: event.undetermined === true,
      reporter: event.reporter ?? null,
    };
    if (event.sessionId !== this.state.sessionId && this.state.sessionId !== null) {
      // The session ended or another began: the previous session's items go (R3.2), and its cards,
      // frozen ones included (R6.9).
      this.dropEntries();
      this.unconfirmed = null;
      this.guardDropped.clear();
      Object.assign(change, {
        entries: this.log.entries,
        entriesRevision: this.state.entriesRevision + 1,
        hasEarlier: false,
        newSession: null,
        version: null,
        verified: false,
        live: [],
        // No revision: a session's end is not a swap.
        swapped: { ids: [], revision: this.state.swapped.revision },
      });
    }
    if (event.sessionId !== null) {
      // A session after an earlier one in this page is drawn under "New session".
      if (this.lastSession !== null && event.sessionId !== this.lastSession) change.newSession = event.sessionId;
      this.lastSession = event.sessionId;
    }
    if (event.version !== undefined) change.version = event.version;
    if (event.verified !== undefined) change.verified = event.verified;
    this.update(change);
  }

  /**
   * A card's `live`: the whole card as it stands, new or replacing what the page held. A new card ends
   * every card still open before it (issue #2340): a card Tower left open beside a newer one, or one
   * reading what is no reply, never goes on being written. A reply already complete whose record has
   * not come yet goes too; it is back, as its entry, when the record comes. One a reconnect has yet to
   * confirm is left to its first `state`.
   */
  private liveCard(event: ConversationLiveEvent): void {
    this.unconfirmed?.delete(event.id);
    // A frozen card never changes: Tower sends it again only to a stream that joins (R6.9).
    if (this.state.live.some(held => held.id === event.id && held.frozen)) return;
    const card: LiveCardState = { id: event.id, event, receivedAt: this.deps.now(), frozen: false, after: null, stoppedAt: null };
    if (this.state.live.some(held => held.id === event.id)) {
      this.update({ live: this.state.live.map(held => (held.id === event.id ? card : held)) });
      return;
    }
    const stale = this.state.live.filter(held => !held.frozen && this.unconfirmed?.has(held.id) !== true);
    for (const held of stale) {
      this.guardDropped.add(held.id);
      // A card with text may only be waiting for its record: said as that, not as a fault of Tower's.
      warnDropped(held.id, held.event.mode === 'text' ? `its reply was not recorded when card ${event.id} began` : `Tower had not ended it when card ${event.id} began`);
    }
    this.update({ live: [...this.state.live.filter(held => !stale.includes(held)), card] });
  }

  /**
   * The agent went idle: the turn is over, and so is every card still open (the state wins). Their
   * clocks stop now. One Tower has not ended `STALE_CARD_MS` later, with the agent still idle, it never
   * will: it goes.
   */
  private turnOver(): void {
    if (!this.state.live.some(card => !card.frozen)) return;
    const now = this.deps.now();
    this.update({ live: this.state.live.map(card => (card.frozen || card.stoppedAt !== null ? card : { ...card, stoppedAt: now })) });
    this.staleCheck = setTimeout(() => {
      this.staleCheck = null;
      // With no stream open the page cannot know: the next one settles its cards (`confirmCards`).
      if (this.state.status !== 'live') return;
      const stale = this.state.live.filter(card => !card.frozen);
      if (stale.length === 0) return;
      for (const card of stale) {
        this.guardDropped.add(card.id);
        warnDropped(card.id, `Tower had not ended it ${STALE_CARD_MS / 1000} s after the agent went idle`);
      }
      this.update({ live: this.state.live.filter(card => card.frozen) });
    }, STALE_CARD_MS);
  }

  private stopStaleCheck(): void {
    if (this.staleCheck !== null) clearTimeout(this.staleCheck);
    this.staleCheck = null;
  }

  /** The feed is forgotten (no view holds it), or the page goes away: its timer goes with it. */
  dispose(): void {
    this.stopStaleCheck();
  }

  /**
   * A card ends: replaced by the formatted reply, or frozen in its place when never recorded. A card
   * showing only the fallback held no reply, so `not-recorded` drops it, with no swap: its turn's last
   * work was tools, or it was interrupted before any text, and the record holds all of it (R6.9).
   */
  private liveEnd(event: ConversationLiveEndEvent): void {
    this.unconfirmed?.delete(event.id);
    if (!this.state.live.some(card => card.id === event.id)) {
      if (this.guardDropped.delete(event.id) && event.reason === 'recorded') this.update({ swapped: this.swappedAlso([event.id]) });
      return;
    }
    if (event.reason === 'recorded') {
      this.update({ live: this.state.live.filter(card => card.id !== event.id), swapped: this.swappedAlso([event.id]) });
      return;
    }
    if (this.state.live.some(card => card.id === event.id && card.frozen)) return;
    if (this.state.live.some(card => card.id === event.id && card.event.mode === 'fallback')) {
      this.update({ live: this.state.live.filter(card => card.id !== event.id) });
      return;
    }
    const { after } = event;
    this.update({ live: this.state.live.map(card => (card.id === event.id ? { ...card, frozen: true, after } : card)) });
  }

  /**
   * At a (re)connect's first `state`: the open cards Tower did not send again ended while the page was
   * away, recorded (Tower sends a frozen card again, R6.9). Their replies came with the entries since the
   * cursor, so their going is a swap: the reader inside one keeps their place, and "Reply complete" is
   * said (R6.8, R14.1). With no entry new to the page, no reply came: Tower lost its cards (it restarted),
   * and they go without a swap, the reader kept by the rows around them.
   */
  private confirmCards(): Partial<FeedSnapshot> {
    const gone = this.unconfirmed;
    this.unconfirmed = null;
    if (gone === null) return {};
    const ended = this.state.live.filter(card => gone.has(card.id)).map(card => card.id);
    if (ended.length === 0) return {};
    const live = this.state.live.filter(card => !gone.has(card.id));
    return this.arrived ? { live, swapped: this.swappedAlso(ended) } : { live };
  }

  /**
   * A swap of `ids`, added to every card swapped this session: any number can end before the page draws
   * again (Tower ends every card a window's entries replace in one tick), and the view anchors on
   * whichever the reader was in. Not capped, like the entries: one id per reply recorded while the page
   * is open, whose entry the page holds too; dropped with the session's items.
   */
  private swappedAlso(ids: readonly string[]): FeedSnapshot['swapped'] {
    return { ids: [...this.state.swapped.ids, ...ids], revision: this.state.swapped.revision + 1 };
  }

  private entries(event: ConversationEntriesEvent): void {
    // Entries read: the stream is readable again (issue #2508).
    this.damagedInARow = 0;
    if (this.state.unreadable) this.update({ unreadable: false });
    if (event.initial) {
      // A window (on connect, after a reset, or for a new session) replaces everything held (R3.5).
      this.dropEntries();
      this.earliest = event.earliest ?? null;
    }
    const added = this.log.append(event.entries);
    if (added > 0) this.arrived = true;
    this.cursor = event.cursor;
    if (!event.initial && added === 0) return;
    this.update({
      entries: this.log.entries,
      entriesRevision: this.state.entriesRevision + 1,
      ...(event.initial ? { hasEarlier: event.hasEarlier && this.earliest !== null } : {}),
    });
  }

  private dropEntries(): void {
    this.log.clear();
    this.cursor = null;
    this.earliest = null;
    this.generation += 1;
    this.earlierRequest?.abort();
    this.earlierRequest = null;
    if (this.state.earlier !== 'idle') this.state = { ...this.state, earlier: 'idle', earlierError: null };
  }

  private update(change: Partial<FeedSnapshot>): void {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) listener();
  }
}

/** One open stream of a feed: reads frames, hands each event to the feed. */
class StreamConnection {
  private readonly abort = new AbortController();
  private silence: ReturnType<typeof setTimeout> | null = null;
  private done = false;

  constructor(
    private readonly feed: ConversationFeed,
    private readonly deps: StreamDeps,
    private readonly ended: (outcome: Outcome) => void,
    private readonly heardHello: () => void,
  ) {}

  open(): void {
    const url = conversationStreamUrl(this.feed.terminalId, this.feed.resumeAfter(), this.feed.base);
    this.feed.setStatus('connecting');
    this.armSilence();
    void this.read(url);
  }

  /** Close without telling anyone: the manager closed it. */
  close(): void {
    this.done = true;
    this.disarmSilence();
    this.abort.abort();
  }

  private async read(url: string): Promise<void> {
    let outcome: Outcome = 'dropped';
    try {
      const response = await this.deps.fetch(url, {
        headers: { ...getAuthHeaders(), Accept: 'text/event-stream' },
        signal: this.abort.signal,
      });
      if (response.ok && response.body !== null) outcome = await this.frames(response.body);
    } catch {
      // A network error, or the abort of a close: both end this connection.
    }
    this.finish(outcome);
  }

  private async frames(body: ReadableStream<Uint8Array>): Promise<Outcome> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done || this.done) return 'dropped';
      this.armSilence();
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const read = readFrame(frame);
        if (read === null) continue;
        if ('damaged' in read) {
          // Issue #2508: never go on past a frame that could not be read; rejoin by cursor instead.
          warnDamaged(this.feed.terminalId, read.damaged);
          void reader.cancel().catch(() => {});
          return 'damaged';
        }
        const event = read.event;
        const next = this.feed.handle(event);
        if (event.type === 'hello' && event.supported) this.heardHello();
        if (next === 'stop') {
          void reader.cancel().catch(() => {});
          return 'stopped';
        }
      }
    }
  }

  private finish(outcome: Outcome): void {
    if (this.done) return;
    this.done = true;
    this.disarmSilence();
    this.abort.abort();
    this.ended(outcome);
  }

  private armSilence(): void {
    this.disarmSilence();
    this.silence = setTimeout(() => this.finish('dropped'), SILENCE_MS);
  }

  private disarmSilence(): void {
    if (this.silence !== null) clearTimeout(this.silence);
    this.silence = null;
  }
}

/**
 * The page dropped a live card Tower had not ended (issue #2340). Said, with why, so the page's guard
 * never hides a fault in Tower.
 */
function warnDropped(id: string, why: string): void {
  console.warn(`[conversation] live card ${id} dropped: ${why}`);
}

/** How a connection ended: the stream dropped, the view was handed back, or a frame could not be read. */
type Outcome = 'dropped' | 'stopped' | 'damaged';

/** What is said of a frame that could not be read: never its text. */
export interface DamagedFrame {
  /** The frame's length, in characters. */
  chars: number;
  /** Its event's type, when the start of its data names one; else null. */
  type: string | null;
}

/**
 * One SSE frame: its event; null when it holds no `data` (a comment); `damaged` when its data is not one
 * event's JSON (issue #2508).
 */
export function readFrame(frame: string): { event: ConversationStreamEvent } | { damaged: DamagedFrame } | null {
  const data = frame
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(line.startsWith('data: ') ? 6 : 5))
    .join('\n');
  if (data === '') return null;
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    event = undefined;
  }
  if (typeof event === 'object' && event !== null && typeof (event as { type?: unknown }).type === 'string') {
    return { event: event as ConversationStreamEvent };
  }
  return { damaged: { chars: frame.length, type: /^\s*\{\s*"type"\s*:\s*"([a-z-]{1,32})"/.exec(data)?.[1] ?? null } };
}

/** A frame the page could not read (issue #2508): said with its size and type, never its text. */
function warnDamaged(terminalId: string, frame: DamagedFrame): void {
  console.warn(`[conversation] ${terminalId}: a stream frame of ${frame.chars} characters could not be read (event ${frame.type ?? 'not named'}); rejoining by cursor`);
}

/** A feed's stream as the manager keeps it. */
interface Link {
  connection: StreamConnection | null;
  retry: ReturnType<typeof setTimeout> | null;
  linger: ReturnType<typeof setTimeout> | null;
  /** The next reconnect's delay. */
  backoff: number;
  /** When the open stream said `hello`; null before it has. */
  helloAt: number | null;
}

export class ConversationStreams {
  private readonly feeds = new Map<string, ConversationFeed>();
  private readonly holders = new Map<ConversationFeed, number>();
  /** The feed each pane holds a stream for: the one in view, or the last one, lingering. */
  private readonly slots = new Map<PaneId, ConversationFeed>();
  /** The panes each feed is in view in. */
  private readonly shown = new Map<ConversationFeed, Set<PaneId>>();
  private readonly links = new Map<ConversationFeed, Link>();
  private readonly stopVisibility: () => void;

  constructor(private readonly deps: StreamDeps = browserDeps) {
    this.stopVisibility = deps.onVisibilityChange(() => this.visibilityChanged());
  }

  /**
   * The feed of a terminal, held until `release`; read from `base`, its workspace's, when given (Spec 2294).
   * One feed per terminal reads from one address: a second holder asking for another throws, rather than
   * being handed a feed that reads from the first's.
   */
  acquire(terminalId: string, base?: string): ConversationFeed {
    let feed = this.feeds.get(terminalId);
    if (feed !== undefined && feed.base !== base) {
      throw new Error(`conversation feed ${terminalId}: held from ${feed.base ?? "the page's own address"}, asked for from ${base ?? "the page's own address"}`);
    }
    if (feed === undefined) {
      feed = new ConversationFeed(terminalId, this.deps, base);
      feed.onStale = () => this.reopen(feed!);
      feed.onMisfit = () => this.stopStream(feed!);
      this.feeds.set(terminalId, feed);
    }
    this.holders.set(feed, (this.holders.get(feed) ?? 0) + 1);
    return feed;
  }

  /**
   * A holder lets go. A feed nobody holds is no view's any more (the view was turned off, handed back,
   * or its tab closed): its stream closes at once, not after the linger, and the feed is forgotten.
   */
  release(feed: ConversationFeed): void {
    const count = (this.holders.get(feed) ?? 1) - 1;
    if (count > 0) {
      this.holders.set(feed, count);
      return;
    }
    this.holders.delete(feed);
    if (!this.isShown(feed)) this.close(feed);
    else this.forgetIfUnused(feed);
  }

  /** The feed is in view in `pane`: its stream opens, and the pane's previous one closes at once. */
  show(pane: PaneId, feed: ConversationFeed): void {
    if (feed.handedBack) feed.retry();
    const previous = this.slots.get(pane);
    if (previous !== undefined && previous !== feed) {
      this.shown.get(previous)?.delete(pane);
      this.slots.delete(pane);
      if (!this.isShown(previous)) this.close(previous);
    }
    // A feed moving to this pane leaves the slot it held elsewhere, so a pane never holds two.
    for (const [other, held] of [...this.slots]) {
      if (other !== pane && held === feed && !this.shown.get(feed)?.has(other)) this.slots.delete(other);
    }
    this.slots.set(pane, feed);
    const panes = this.shown.get(feed) ?? new Set<PaneId>();
    panes.add(pane);
    this.shown.set(feed, panes);
    const link = this.links.get(feed);
    if (link?.linger) {
      clearTimeout(link.linger);
      link.linger = null;
    }
    if (!this.deps.hidden()) this.ensureOpen(feed);
  }

  /**
   * The feed is no longer in view in `pane`: its stream closes in 30 s unless shown again; at once when
   * nobody holds the feed any more.
   */
  hide(pane: PaneId, feed: ConversationFeed): void {
    this.shown.get(feed)?.delete(pane);
    if (this.isShown(feed)) return;
    if (this.holders.has(feed)) this.linger(feed);
    else this.close(feed);
  }

  /** How many streams are open or reconnecting (tests, and the fixture's count). */
  get openStreams(): number {
    let count = 0;
    for (const link of this.links.values()) if (link.connection !== null || link.retry !== null) count += 1;
    return count;
  }

  /** Close every stream (the page going away; tests). */
  dispose(): void {
    this.stopVisibility();
    for (const feed of [...this.links.keys()]) this.close(feed);
    for (const feed of this.feeds.values()) feed.dispose();
  }

  private isShown(feed: ConversationFeed): boolean {
    return (this.shown.get(feed)?.size ?? 0) > 0;
  }

  private linkOf(feed: ConversationFeed): Link {
    let link = this.links.get(feed);
    if (link === undefined) {
      link = { connection: null, retry: null, linger: null, backoff: BACKOFF_FIRST_MS, helloAt: null };
      this.links.set(feed, link);
    }
    return link;
  }

  private ensureOpen(feed: ConversationFeed): void {
    if (feed.handedBack) return;
    const link = this.linkOf(feed);
    if (link.connection !== null || link.retry !== null) return;
    this.connect(feed, link);
  }

  private connect(feed: ConversationFeed, link: Link): void {
    const connection = new StreamConnection(
      feed,
      this.deps,
      outcome => this.ended(feed, connection, outcome),
      () => {
        if (link.connection === connection) link.helloAt = this.deps.now();
      },
    );
    link.connection = connection;
    link.helloAt = null;
    connection.open();
  }

  private ended(feed: ConversationFeed, connection: StreamConnection, outcome: Outcome): void {
    const link = this.links.get(feed);
    if (link === undefined || link.connection !== connection) return;
    link.connection = null;
    if (outcome === 'stopped') {
      // Handed back to the terminal: no stream until the person or the setting asks again.
      this.discard(feed);
      return;
    }
    if (outcome === 'damaged') feed.streamDamaged();
    // A steady stream's drop starts the delay afresh; one that dropped soon after `hello` does not.
    if (link.helloAt !== null && this.deps.now() - link.helloAt >= STEADY_MS) link.backoff = BACKOFF_FIRST_MS;
    link.helloAt = null;
    const delay = link.backoff;
    link.backoff = Math.min(delay * 2, BACKOFF_MAX_MS);
    feed.setStatus('reconnecting', this.deps.now() + delay);
    link.retry = setTimeout(() => {
      link.retry = null;
      this.connect(feed, link);
    }, delay);
  }

  /** Read the window again now (a stale cursor). */
  private reopen(feed: ConversationFeed): void {
    const link = this.links.get(feed);
    if (link === undefined) return;
    link.connection?.close();
    link.connection = null;
    if (link.retry !== null) clearTimeout(link.retry);
    link.retry = null;
    if (this.isShown(feed) || link.linger !== null) this.connect(feed, link);
  }

  private stopStream(feed: ConversationFeed): void {
    this.discard(feed);
  }

  private linger(feed: ConversationFeed): void {
    const link = this.links.get(feed);
    if (link === undefined) {
      this.forgetIfUnused(feed);
      return;
    }
    if (link.linger !== null) return;
    link.linger = setTimeout(() => {
      link.linger = null;
      if (!this.isShown(feed) || this.deps.hidden()) this.close(feed);
    }, LINGER_MS);
  }

  private visibilityChanged(): void {
    if (this.deps.hidden()) {
      for (const feed of [...this.links.keys()]) this.linger(feed);
      return;
    }
    for (const [feed, panes] of this.shown) {
      if (panes.size === 0) continue;
      const link = this.links.get(feed);
      if (link?.linger) {
        clearTimeout(link.linger);
        link.linger = null;
      }
      this.ensureOpen(feed);
    }
  }

  /** Close the feed's stream, and let its panes go. */
  private close(feed: ConversationFeed): void {
    this.discard(feed);
    for (const [pane, held] of [...this.slots]) {
      if (held === feed && !this.shown.get(feed)?.has(pane)) this.slots.delete(pane);
    }
    if (!feed.handedBack) feed.setStatus('idle');
    this.forgetIfUnused(feed);
  }

  /** Stop the feed's stream and timers. */
  private discard(feed: ConversationFeed): void {
    const link = this.links.get(feed);
    if (link === undefined) return;
    link.connection?.close();
    if (link.retry !== null) clearTimeout(link.retry);
    if (link.linger !== null) clearTimeout(link.linger);
    this.links.delete(feed);
  }

  private forgetIfUnused(feed: ConversationFeed): void {
    if (this.holders.has(feed) || this.links.has(feed) || this.isShown(feed)) return;
    feed.dispose();
    if (this.feeds.get(feed.terminalId) === feed) this.feeds.delete(feed.terminalId);
    this.shown.delete(feed);
  }
}

let pageStreams: ConversationStreams | null = null;

/** The page's one manager. */
export function conversationStreams(): ConversationStreams {
  pageStreams ??= new ConversationStreams();
  return pageStreams;
}
