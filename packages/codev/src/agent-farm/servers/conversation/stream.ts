/**
 * The conversation stream (Spec 2136, R3, R13.1): `GET api/conversation/{terminalId}/stream`, for an
 * agent on any harness the view reads, by that harness's definition (Spec 2410, R2).
 *
 * Server-sent events, each `data` one `ConversationStreamEvent`:
 *
 * - With the setting off: `hello { supported: false, reason: 'setting-off' }`, and the response
 *   ends, with nothing else done (R2.7). A terminal that is no agent's, or whose agent is on a harness
 *   or of a kind no definition reads: `hello` with that reason (`not-an-agent`, `not-claude-code`), and
 *   the end. A terminal that is not this workspace's: 404.
 * - Otherwise `hello` (the agent, and the harness version its record names and whether the harness's
 *   format check has passed it), `session`, then the latest window as an initial
 *   `entries` (or `session { recordFound: false }` while there is no record, looked for every
 *   second, R3.9), then entries as the record grows, `state` at connect and on every change of the
 *   agent's stored activity, and `ping` every 15 s.
 * - `?after=`: the page's cursor. When it names the current session and file, the entries after it,
 *   then the tail; otherwise `reset { reason: 'cursor-stale' }` and a window (R3.7).
 * - A record that shrank or was replaced: `reset` with that reason and a new window (R3.5).
 * - A new session (a lifecycle report with another session id, or a changed launch session):
 *   `session`, and the new session's window (R3.2).
 * - An entry that does not fit: `misfit` (R11.2; the registry logs it once per version and reason).
 *   A record that cannot be read: `misfit { reason: 'record-unreadable' }`, a warning in the log
 *   (without text), and the end of the stream: it is never shown as an empty conversation.
 * - The setting turned off: every open stream gets `hello { supported: false, reason: 'setting-off' }`
 *   and ends.
 * - The live card (R6, `live/tracker.ts`): `live` while a reply streams into the terminal and the
 *   record holds nothing of it, and `live-end` when the recorded reply takes its place (sent after the
 *   entry that does) or never comes. A stream that (re)connects is sent, after its window, the
 *   session's frozen cards (`live`, then their `live-end not-recorded`) and every open card whole.
 *   Every entry a stream sends is shown to the cards, for the swap.
 *
 * Streams are held in their own set, at most `CONVERSATION_STREAM_CAP`, apart from `api/events`'
 * clients. Each shares its record's reader (`RecordReaderRegistry`) with every other stream of the
 * same agent and holds a lease on it while it is open.
 */

import type http from 'node:http';
import {
  CONVERSATION_PROTOCOL,
  CONVERSATION_RECORD_UNREADABLE,
  conversationHarness,
  type ConversationAgent,
  type ConversationEntry,
  type ConversationHelloEvent,
  type ConversationLiveEvent,
  type ConversationReporterCase,
  type ConversationStreamEvent,
  type ConversationUnsupportedReason,
} from '@cluesmith/codev-types';
import {
  AGENT_LIFECYCLE_EVENT,
  AGENT_STATE_CHANGED,
  servedActivity,
  type AgentLifecycleNotice,
  type AgentStateChange,
  type AgentStateStore,
} from '../agent-state/store.js';
import { codexHome } from '../../utils/codex-home.js';
import type { ConversationAgentInfo, TerminalLookup } from './agents.js';
import { isClaudeVersionVerified } from './claude-contract-versions.js';
import type { ConversationCounters } from './counters.js';
import { createClaudeHarness, createCodexHarness, HarnessRegistry, type HarnessDefinition } from './harnesses/index.js';
import type { LiveAttachment, LiveCards } from './live/tracker.js';
import type { RecordLease, RecordListener, RecordMisfit, RecordReader, RecordReaderRegistry } from './record-reader.js';
import type { RememberedSession } from './remembered-record.js';
import {
  currentSessionId, findRecord, rememberedSession, sessionUndetermined, type FollowSession, type RememberedSessions,
} from './session-record.js';
import { EVENT_STREAM_HEADERS } from '../event-stream-headers.js';
import {
  CONVERSATION_VIEW_SETTING_CHANGED,
  isConversationViewOn,
  type ConversationViewSettingStore,
} from './setting.js';

/** The most conversation streams Tower holds open at once. */
export const CONVERSATION_STREAM_CAP = 64;

/**
 * The most bytes a stream may hold queued for a page that is not reading them. Checked before each
 * tick's first write (and each nudge): past it, Tower ends the stream, destroying the response so what
 * it held is freed (ending it would wait for the page to read it), and logs why. The page reconnects by
 * cursor (R3.7) and is sent its open cards whole. A stream that keeps stalling keeps being ended.
 *
 * Live cards are not what fills it (issue #2508). A card is whole by design, each `live` replacing the
 * last, so while the queue holds anything a card's newer versions replace the one held, and the newest
 * goes out once the queue is empty (looked at every `CONVERSATION_NUDGE_MS`), or just before that card's
 * `live-end`. (Not Node's `drain`: a response whose socket took a write whole can keep
 * `writableNeedDrain` set, with nothing queued, and never emit `drain` again.) Entries and state are
 * written as before. Before, every version was queued: cards come at up to about 130 KB/s (64 KiB twice
 * a second), behind a window of some 660 KB. With W the window, C the card bytes a second and R what the
 * road takes a second, the queue passed 1 MiB before the window was out whenever C·W/R > 1 MiB (R under
 * about 80 KB/s at full card rate). The stream was ended mid-window, the page kept its cursor, rejoined,
 * was sent the same window, and was ended again, for as long as the agent wrote cards.
 *
 * A window (the opening send, or a reset's) is allowed on top while it is still in the queue, and only
 * then: an entry is never split and prompt and reply text are not cut, so a window can pass any fixed
 * bound, and counting it would end a slow page's stream on every reconnect. The first check that finds
 * the queue at or under the bound drops the allowance, so a page that read its window and stalls later
 * is held to the bound alone.
 *
 * Why 1 MiB: the largest live card (64 KiB of text) is sent whole twice a second, so a page may stop
 * reading for about 8 s before it is ended, long enough for a tab switch, a collection pause or a
 * tunnel's brief stall. Worst case, every stream stalled at once: 64 × (1 MiB + one tick), and a
 * window on top for a stream still being sent one.
 */
export const CONVERSATION_STREAM_QUEUE_BYTES = 1024 * 1024;

/** How often a stream sends `ping`. */
export const CONVERSATION_PING_MS = 15_000;

/**
 * A stream whose queue has taken no byte at all for this long, with bytes waiting, is ended (issue #2508):
 * no road that still moves looks like that. Tower's tunnel pings its WebSocket every 30 s and closes it
 * when no pong comes within 10 s (`tunnel-client.ts`: 40 s), and the page takes a stream it has heard
 * nothing on for 45 s as dropped and opens another (`SILENCE_MS`, apps/web). By 60 s both ends of the
 * road have given it up. A slow road that moves any byte is never ended by this, only a stopped one:
 * since live cards no longer fill the queue, the 1 MiB bound alone no longer ends a page that reads
 * nothing, and this frees its place under `CONVERSATION_STREAM_CAP`.
 */
export const CONVERSATION_STREAM_STALL_MS = 60_000;

/**
 * How long after its last frame a stream sends an SSE comment (`:`), which the page ignores. WebKit holds
 * the newest bytes of a fetched stream until more arrive (seen holding a frame until the next ping, 15 s);
 * the comment is the "more" (Spec 2136 plan phase 8). Counted from the last frame, so each one restarts
 * it: a comment written right behind a frame can be held along with it, and frees nothing.
 */
export const CONVERSATION_NUDGE_MS = 50;

/** How often a stream checks its agent's session, and looks for a record it has not found (R3.9). */
export const CONVERSATION_SESSION_CHECK_MS = 1_000;

/** How many times a window is read again when the record changes between it and joining the tail. */
const ATTACH_ATTEMPTS = 3;

/** The misfit reason for a record Tower cannot read. */
export const RECORD_UNREADABLE = CONVERSATION_RECORD_UNREADABLE;

export type ConversationLog = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

/** What the conversation routes read and use. Tower's are wired in `tower.ts`. */
export interface ConversationDeps {
  setting: ConversationViewSettingStore;
  agents: { lookup(workspacePath: string, terminalId: string): TerminalLookup };
  store: AgentStateStore;
  registry: RecordReaderRegistry;
  /**
   * The harness definitions agents' conversations are read by (Spec 2410, R2). Absent, Claude Code's for
   * `claudeHome` and `isVerified`, and Codex's for `codexHome` (`conversationHarnesses`).
   */
  harnesses?: HarnessRegistry;
  /** Claude Code's own directory (`claudeHome()`), where every record read must be: only without `harnesses`. */
  claudeHome?: string;
  /** Codex's home, only without `harnesses`; `codexHome()` for Tower's environment when absent. */
  codexHome?: string;
  counters: ConversationCounters;
  log: ConversationLog;
  /** Whether the release contract check has passed a Claude Code version: only without `harnesses`. */
  isVerified?: (version: string | undefined) => boolean;
  pingMs?: number;
  sessionCheckMs?: number;
  /** `CONVERSATION_STREAM_STALL_MS` by default; checked a quarter of it apart. */
  stallMs?: number;
  /** `CONVERSATION_NUDGE_MS` by default. */
  nudgeMs?: number;
  /** The most streams held open at once; `CONVERSATION_STREAM_CAP` by default. */
  streamCap?: number;
  /** The live cards (R6); without them a stream carries no `live` events. */
  live?: Pick<LiveCards, 'attach'>;
  /** Issue #2275: follows a session's chain of derived records; without it the session is shown as served. */
  follow?: FollowSession;
  /** Spec 2410, R5.5: agents' last sessions remembered across Tower's restarts; without it none are. */
  remembered?: RememberedSessions;
  /**
   * Spec 2410, R7.6: which start-up case holds for an agent while its record is not found; undefined for
   * a harness the cases are not for (every one but Codex). Without it, `session` carries none.
   */
  reporterCase?(agent: ConversationAgentInfo): ConversationReporterCase | undefined;
}

/** The definitions made for deps that name none, once per deps. */
const claudeOnly = new WeakMap<ConversationDeps, HarnessRegistry>();

/**
 * The harness definitions `deps` reads conversations by: its own, or for deps that name none, Claude Code's
 * for its `claudeHome` and `isVerified` and Codex's for its `codexHome`. Throws when deps name neither
 * definitions nor Claude Code's directory.
 */
export function conversationHarnesses(deps: ConversationDeps): HarnessRegistry {
  if (deps.harnesses !== undefined) return deps.harnesses;
  let made = claudeOnly.get(deps);
  if (made === undefined) {
    if (deps.claudeHome === undefined) throw new Error('the conversation view was given neither harness definitions nor Claude Code\'s directory');
    made = new HarnessRegistry([
      createClaudeHarness({
        home: deps.claudeHome,
        isVerified: version => (deps.isVerified ?? isClaudeVersionVerified)(version),
      }),
      createCodexHarness({ home: deps.codexHome ?? codexHome(process.env) }),
    ]);
    claudeOnly.set(deps, made);
  }
  return made;
}

function answerJson(res: http.ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function writeEventStreamHead(res: http.ServerResponse): void {
  res.writeHead(200, { ...EVENT_STREAM_HEADERS });
}

function eventFrame(event: ConversationStreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function unsupportedHello(reason: ConversationUnsupportedReason, agent?: ConversationAgent): ConversationHelloEvent {
  return { type: 'hello', protocol: CONVERSATION_PROTOCOL, supported: false, reason, ...(agent ? { agent } : {}), verified: false };
}

function isAbsent(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

/** Why a record could not be read, for the log: an error code or name, never record text. */
export function readFailure(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string') return code;
  return err instanceof Error ? err.name : 'unknown';
}

/** Tower's conversation streams. */
export class ConversationStreams {
  private readonly open = new Set<ConversationStream>();
  private readonly onSetting = (value: string): void => {
    if (value !== 'off') return;
    for (const stream of [...this.open]) stream.endSettingOff();
  };

  // One listener pair on the store for every stream (64 at most), not a pair per stream.
  private readonly onLifecycle = (notice: AgentLifecycleNotice): void => {
    for (const stream of [...this.open]) stream.lifecycleNotice(notice);
  };

  private readonly onStateChange = (change: AgentStateChange): void => {
    for (const stream of [...this.open]) stream.stateChanged(change);
  };

  constructor(private readonly deps: ConversationDeps) {
    deps.setting.on(CONVERSATION_VIEW_SETTING_CHANGED, this.onSetting);
    deps.store.on(AGENT_LIFECYCLE_EVENT, this.onLifecycle);
    deps.store.on(AGENT_STATE_CHANGED, this.onStateChange);
  }

  /** How many streams are open. */
  get size(): number {
    return this.open.size;
  }

  /** `GET api/conversation/{terminalId}/stream[?after=]` for `terminalId` under `workspacePath`. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, workspacePath: string, terminalId: string, url: URL): Promise<void> {
    if (req.method !== 'GET') {
      answerJson(res, 405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET' });
      return;
    }
    if (!isConversationViewOn(this.deps.log, this.deps.setting)) {
      writeEventStreamHead(res);
      res.end(eventFrame(unsupportedHello('setting-off')));
      return;
    }
    let lookup: TerminalLookup;
    try {
      lookup = this.deps.agents.lookup(workspacePath, terminalId);
    } catch (err) {
      this.deps.log('WARN', `conversation: cannot identify the agent of terminal ${terminalId} (${readFailure(err)})`);
      answerJson(res, 500, { error: 'AGENT_UNREADABLE' });
      return;
    }
    if (!lookup.found) {
      answerJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    if (lookup.agent === null) {
      writeEventStreamHead(res);
      res.end(eventFrame(unsupportedHello('not-an-agent')));
      return;
    }
    const agent = lookup.agent;
    const definition = conversationHarnesses(this.deps).forAgent(agent);
    if (definition === null) {
      writeEventStreamHead(res);
      res.end(eventFrame(unsupportedHello('not-claude-code', { kind: agent.kind, id: agent.id })));
      return;
    }
    if (this.open.size >= (this.deps.streamCap ?? CONVERSATION_STREAM_CAP)) {
      answerJson(res, 503, { error: 'STREAM_CAPACITY' }, { 'Retry-After': '5' });
      return;
    }
    const after = url.searchParams.get('after') ?? undefined;
    const stream = new ConversationStream(this.deps, workspacePath, agent, definition, res, () => this.open.delete(stream));
    this.open.add(stream);
    this.deps.counters.streamsOpened += 1;
    await stream.start(after);
  }

  /** End every stream and stop listening (Tower shutting down). */
  stop(): void {
    this.deps.setting.off(CONVERSATION_VIEW_SETTING_CHANGED, this.onSetting);
    this.deps.store.off(AGENT_LIFECYCLE_EVENT, this.onLifecycle);
    this.deps.store.off(AGENT_STATE_CHANGED, this.onStateChange);
    for (const stream of [...this.open]) stream.end();
  }
}

/** One page's stream of one agent's conversation. */
class ConversationStream {
  private closed = false;
  private helloSent = false;
  /** The harness version last told to the page, kept for a misfit after the reader forgot it. */
  private knownVersion: string | undefined;
  private sessionId: string | null = null;
  /** Issue #2252: whether the last `session` sent said Tower cannot tell the agent's session. */
  private undetermined = false;
  private lease: RecordLease | null = null;
  private leaveTail: (() => void) | null = null;
  /** While true, the tail's events wait in `held`: what is being sent must go out first. */
  private holding = true;
  private held: ConversationStreamEvent[] = [];
  private queue: Promise<void> = Promise.resolve();
  private refreshQueued = false;
  private lastState: string | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private checkTimer: NodeJS.Timeout | null = null;
  private nudgeTimer: NodeJS.Timeout | null = null;
  private live: LiveAttachment | null = null;
  /** While a window is written: its cards go with it, never held. */
  private inWindow = false;
  /** The newest version of each card not written while the queue had not drained, in the order they began. */
  private readonly heldCards = new Map<string, ConversationLiveEvent>();
  private cardCheck: NodeJS.Timeout | null = null;
  /** Bytes of frames and comments written; less what is queued, what the queue has taken. */
  private written = 0;
  /** The most the queue had taken at the last check, and since when it has taken nothing more. */
  private taken = 0;
  private stillSince = 0;
  private stallTimer: NodeJS.Timeout | null = null;
  /** Bytes of the stream's last window, while it may still be in the queue (`CONVERSATION_STREAM_QUEUE_BYTES`). */
  private windowBytes = 0;
  /** While a window is written: its bytes so far. */
  private windowing: number | null = null;

  /** Set once the first events are sent: from then on the store's notices are heard. */
  private listening = false;

  /** The record path the agent's report named for the session when its record was last looked for. */
  private attachedReport: string | null = null;

  /**
   * Spec 2410, R5.5: the session remembered for the agent when the stream started with nothing reported
   * for it (after a Tower restart); once the agent reports, its report is what counts.
   */
  private remembered: RememberedSession | null = null;

  private readonly listener: RecordListener = event => {
    if (this.sessionId === null) return;
    switch (event.type) {
      case 'entries':
        this.emit({ type: 'entries', sessionId: this.sessionId, entries: event.entries, initial: false, cursor: event.cursor, hasEarlier: false });
        return;
      case 'misfit':
        this.emit({ type: 'misfit', reason: event.misfit.reason, version: event.misfit.version });
        return;
      case 'reset': {
        // The reader has dropped this stream's place on its tail.
        this.leaveTail = null;
        const reason = event.reason;
        this.enqueue(() => this.rewindow(reason));
        return;
      }
      case 'failed': {
        // The reader could not check the record and has dropped this stream's place on its tail.
        this.leaveTail = null;
        const error = event.error;
        this.enqueue(async () => this.recordFailed(error));
        return;
      }
    }
  };

  constructor(
    private readonly deps: ConversationDeps,
    private readonly workspacePath: string,
    private agent: ConversationAgentInfo,
    /** The definition the agent's conversation is read by: its harness's. */
    private readonly definition: HarnessDefinition,
    private readonly res: http.ServerResponse,
    private readonly onClosed: () => void,
  ) {}

  async start(after: string | undefined): Promise<void> {
    writeEventStreamHead(this.res);
    const closed = (): void => this.close();
    this.res.on('close', closed);
    this.res.on('error', closed);
    // The first events are sent in order, ahead of anything a refresh would send.
    await this.enqueue(async () => {
      // Spec 2410, R5.5: after a Tower restart, the session remembered for an agent nothing has reported for.
      this.remembered = await rememberedSession(this.agent, this.deps.store, this.definition, this.deps.remembered);
      const sessionId = currentSessionId(this.agent, this.deps.store, this.deps.follow, this.definition, this.remembered);
      this.sessionId = sessionId;
      const attached = await this.attachSession(sessionId, after);
      if (this.closed) return;
      // Attached before the window is written, so the window's entries reach the cards' swap; sent the
      // open cards only once the window is out, so a card the window replaced is never sent. Only for a
      // harness the types package's table gives live cards (Spec 2410, R7.7: none for Codex).
      const live = conversationHarness(this.definition.id)?.capabilities.live === true;
      this.live = live ? this.deps.live?.attach(this.agent, event => this.emit(event)) ?? null : null;
      this.asWindow(() => {
        this.sendHello();
        this.announce(sessionId, attached);
        this.live?.ready();
        this.sendState();
      });
      this.listening = true;
      this.pingTimer = setInterval(() => this.write({ type: 'ping' }), this.deps.pingMs ?? CONVERSATION_PING_MS);
      this.pingTimer.unref();
      this.checkTimer = setInterval(() => this.queueRefresh(), this.deps.sessionCheckMs ?? CONVERSATION_SESSION_CHECK_MS);
      this.checkTimer.unref();
      this.stillSince = Date.now();
      const stallMs = this.deps.stallMs ?? CONVERSATION_STREAM_STALL_MS;
      this.stallTimer = setInterval(() => this.checkProgress(stallMs), stallMs / 4);
      this.stallTimer.unref();
    });
  }

  /** `hello` for a supported agent, with the version its record names when Tower has read one. */
  private sendHello(): void {
    const version = this.lease?.reader.version;
    this.helloSent = true;
    if (version !== undefined) this.knownVersion = version;
    this.write({
      type: 'hello',
      protocol: CONVERSATION_PROTOCOL,
      supported: true,
      agent: { kind: this.agent.kind, id: this.agent.id },
      verified: this.verified(version),
      ...(version === undefined ? {} : { version }),
    });
  }

  /** End the stream: the setting was turned off. */
  endSettingOff(): void {
    this.write(unsupportedHello('setting-off'));
    this.end();
  }

  /** End the stream. */
  end(): void {
    this.close();
    // Corked, Node would send the response's last chunk before the frames still held (Node 26).
    this.uncork();
    // Destroyed, it was ended for what its page left unread (`overQueued`).
    if (!this.res.writableEnded && !this.res.destroyed) this.res.end();
  }

  private uncork(): void {
    while (this.res.writableCorked > 0) this.res.uncork();
  }

  /** A lifecycle report from the store: this agent's may have started another session. */
  lifecycleNotice(notice: AgentLifecycleNotice): void {
    if (this.listening && this.isThisAgent(notice)) this.queueRefresh();
  }

  /** A change of activity in the store: this agent's is sent. */
  stateChanged(change: AgentStateChange): void {
    if (this.listening && this.isThisAgent(change)) this.sendState();
  }

  private isThisAgent(key: { workspacePath: string; agentId: string }): boolean {
    return key.workspacePath === this.agent.stateKey.workspacePath && key.agentId === this.agent.stateKey.agentId;
  }

  private verified(version: string | undefined): boolean {
    return this.definition.isVerified(version);
  }

  /** Run `step` after every step queued before it; a step that fails ends the stream, saying why. */
  private enqueue(step: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      try {
        await step();
      } catch (err) {
        this.fail(err);
      }
    });
    return this.queue;
  }

  private queueRefresh(): void {
    if (this.refreshQueued || this.closed) return;
    this.refreshQueued = true;
    void this.enqueue(async () => {
      this.refreshQueued = false;
      await this.refresh();
    });
  }

  /**
   * Follow the agent: a changed session is announced with its window (R3.2); a record not found
   * before is looked for again (R3.9). A terminal that is no longer this agent's, on this harness, ends it.
   */
  private async refresh(): Promise<void> {
    const lookup = this.deps.agents.lookup(this.workspacePath, this.agent.terminalId);
    if (!lookup.found || lookup.agent === null || lookup.agent.kind !== this.agent.kind
      || lookup.agent.id !== this.agent.id || conversationHarnesses(this.deps).forAgent(lookup.agent)?.id !== this.definition.id) {
      this.end();
      return;
    }
    this.agent = lookup.agent;
    const sessionId = currentSessionId(this.agent, this.deps.store, this.deps.follow, this.definition, this.remembered);
    const changed = sessionId !== this.sessionId;
    if (!changed && sessionId !== null && this.lease !== null && this.reportedRecord(sessionId) !== this.attachedReport) {
      await this.moveRecord(sessionId);
      return;
    }
    // Issue #2252: still without a record, the session may have become known, or stopped being.
    const undeterminedChanged = this.lease === null && sessionUndetermined(this.agent, this.deps.store) !== this.undetermined;
    if (!changed && !undeterminedChanged && (this.lease !== null || sessionId === null)) return;
    if (changed) {
      this.dropRecord();
      this.sessionId = sessionId;
      this.knownVersion = undefined;
      // The page drops the old session's cards (R6.9): none held for it goes out after.
      this.heldCards.clear();
    }
    this.holding = true;
    const attached = await this.attachSession(sessionId, undefined);
    if (this.closed) return;
    if (attached === null && !changed && !undeterminedChanged) {
      // Still no record for the session already announced without one: nothing to say.
      this.release();
      return;
    }
    this.asWindow(() => this.announce(sessionId, attached));
    // The stored activity is shown only for the session shown (see sendState).
    if (changed) this.sendState();
  }

  /** The record path the agent's latest report names for `sessionId`, or null when none does. */
  private reportedRecord(sessionId: string): string | null {
    const stored = this.deps.store.get(this.agent.stateKey.workspacePath, this.agent.stateKey.agentId);
    return stored !== undefined && stored.sessionId === sessionId ? stored.record : null;
  }

  /**
   * Spec 2410, R5.3: a report names another record for the session shown (Codex writes a new file after an
   * edit of an earlier message). The record it names, when accepted and another file, is read after
   * `reset { replaced }`; one not accepted leaves the session without a record, as the latest report says.
   */
  private async moveRecord(sessionId: string): Promise<void> {
    this.attachedReport = this.reportedRecord(sessionId);
    const path = findRecord(this.definition, this.agent, sessionId, this.deps.store, this.deps.counters, this.remembered);
    if (path !== null && path === this.lease?.reader.path) return;
    this.dropRecord();
    this.holding = true;
    const attached = path === null ? null : await this.attachSession(sessionId, undefined, path);
    if (this.closed) return;
    this.asWindow(() => {
      if (attached === null) {
        this.announce(sessionId, null);
        return;
      }
      this.write({ type: 'reset', sessionId, reason: 'replaced' });
      for (const event of attached) this.write(event);
      this.release();
    });
  }

  /** Send `session` and what joining its record gave, then the tail's held events. */
  private announce(sessionId: string | null, attached: ConversationStreamEvent[] | null): void {
    // `knownVersion` is cleared when the session changes, so it is this session's when set.
    const version = attached === null ? undefined : this.lease?.reader.version ?? this.knownVersion;
    if (version !== undefined) this.knownVersion = version;
    this.undetermined = attached === null && sessionUndetermined(this.agent, this.deps.store);
    const reporter = attached === null ? this.deps.reporterCase?.(this.agent) : undefined;
    this.write({
      type: 'session',
      sessionId,
      recordFound: attached !== null,
      ...(this.undetermined ? { undetermined: true } : {}),
      ...(reporter === undefined ? {} : { reporter }),
      ...(attached === null ? {} : { verified: this.verified(version) }),
      ...(version === undefined ? {} : { version }),
    });
    for (const event of attached ?? []) this.write(event);
    this.release();
  }

  /**
   * Find session `sessionId`'s record (or take `found`, already found) and join its tail: from `after`
   * when that cursor is usable, else from a new window (after `reset { cursor-stale }` when a cursor was
   * given). The events to send, or null while the session has no record.
   */
  private async attachSession(sessionId: string | null, after: string | undefined, found?: string): Promise<ConversationStreamEvent[] | null> {
    if (sessionId === null) return null;
    this.attachedReport = this.reportedRecord(sessionId);
    const path = found ?? findRecord(this.definition, this.agent, sessionId, this.deps.store, this.deps.counters, this.remembered);
    if (path === null) return null;
    const lease = this.deps.registry.acquire(path, sessionId, this.definition);
    this.lease = lease;
    try {
      const events: ConversationStreamEvent[] = [];
      if (after !== undefined) {
        const result = lease.reader.follow(after, this.listener);
        if ('joined' in result) {
          this.leaveTail = result.joined.leave;
          events.push(this.entries(sessionId, result.joined.entries, result.joined.cursor));
          if (result.joined.misfit !== undefined) events.push(misfitEvent(result.joined.misfit));
          return this.closed ? (this.dropRecord(), null) : events;
        }
        events.push({ type: 'reset', sessionId, reason: 'cursor-stale' });
      }
      events.push(...await this.windowAndJoin(sessionId, lease.reader));
      if (this.closed) {
        this.dropRecord();
        return null;
      }
      return events;
    } catch (err) {
      if (!isAbsent(err)) throw err;
      // The record went between finding it and reading it: there is none to show yet.
      this.dropRecord();
      return null;
    }
  }

  /** The latest window, and this stream joined to the tail right after it: nothing lost, nothing twice. */
  private async windowAndJoin(sessionId: string, reader: RecordReader): Promise<ConversationStreamEvent[]> {
    for (let attempt = 0; attempt < ATTACH_ATTEMPTS; attempt += 1) {
      const window = await reader.window();
      if (this.closed) return [];
      const result = reader.follow(window.cursor, this.listener);
      // Replaced, or grown past a window, while the window was read: read it again.
      if (!('joined' in result)) continue;
      this.leaveTail = result.joined.leave;
      const events: ConversationStreamEvent[] = [{
        type: 'entries',
        sessionId,
        entries: window.entries,
        initial: true,
        cursor: window.cursor,
        earliest: window.earliest,
        hasEarlier: window.hasEarlier,
      }];
      if (result.joined.cursor !== window.cursor) events.push(this.entries(sessionId, result.joined.entries, result.joined.cursor));
      const misfit = result.joined.misfit ?? window.misfit;
      if (misfit !== undefined) events.push(misfitEvent(misfit));
      return events;
    }
    throw new Error(`the record of session ${sessionId} kept changing while its window was read`);
  }

  /** After the record shrank or was replaced: `reset` and a new window (R3.5). */
  private async rewindow(reason: 'shrunk' | 'replaced'): Promise<void> {
    const sessionId = this.sessionId;
    const lease = this.lease;
    if (sessionId === null || lease === null || this.leaveTail !== null) return;
    this.holding = true;
    let events: ConversationStreamEvent[];
    try {
      events = await this.windowAndJoin(sessionId, lease.reader);
    } catch (err) {
      if (!isAbsent(err)) throw err;
      this.dropRecord();
      this.announce(sessionId, null);
      return;
    }
    if (this.closed) {
      this.dropRecord();
      return;
    }
    this.asWindow(() => {
      this.write({ type: 'reset', sessionId, reason });
      for (const event of events) this.write(event);
      this.release();
    });
  }

  /**
   * The reader could not check the record while this stream followed it. Gone: there is no record
   * to show, said with `session { recordFound: false }`, and the session check keeps looking (R3.9).
   * Unreadable: thrown, so the stream ends with `misfit { record-unreadable }`, never left following
   * a tail that no longer moves.
   */
  private recordFailed(error: unknown): void {
    if (!isAbsent(error)) throw error;
    const sessionId = this.sessionId;
    this.dropRecord();
    this.announce(sessionId, null);
  }

  private entries(sessionId: string, entries: ConversationEntry[], cursor: string): ConversationStreamEvent {
    return { type: 'entries', sessionId, entries, initial: false, cursor, hasEarlier: false };
  }

  /**
   * The agent's stored activity, sent at connect and whenever it or the session shown changes. Issue
   * #2275: activity stored for another session than the one shown (the view followed a moved
   * conversation that sends no reports) is not this conversation's: not known. Spec 2294: an ask its
   * screen shows to be past is not sent, as in every list of agents.
   */
  private sendState(): void {
    const served = this.deps.store.get(this.agent.stateKey.workspacePath, this.agent.stateKey.agentId);
    const stored = served === undefined || (this.sessionId !== null && served.sessionId !== this.sessionId) ? undefined : servedActivity(served);
    const event: ConversationStreamEvent = {
      type: 'state',
      activity: stored?.activity ?? null,
      since: stored?.activitySince ?? null,
      turnStart: stored?.turnStartedAt ?? null,
      turnBegan: stored?.turnBeganAt ?? null,
      needsInput: stored?.needsInput ?? null,
      ...(stored !== undefined && served?.backgroundWork ? { backgroundWork: true } : {}),
    };
    const text = JSON.stringify(event);
    if (text === this.lastState) return;
    this.lastState = text;
    this.write(event);
  }

  /** A tail event: sent now, or after what is being sent. */
  private emit(event: ConversationStreamEvent): void {
    if (this.holding) this.held.push(event);
    else this.write(event);
  }

  /**
   * Send the tail's held events and let the tail's events through. An event emitted while they are
   * written (a card's end, following the entry that replaced it) goes after them, in order.
   */
  private release(): void {
    while (this.held.length > 0) this.write(this.held.shift()!);
    this.holding = false;
  }

  /**
   * Every frame written in one tick leaves in one network write (Node joins them into one HTTP chunk
   * while the response is corked), so an entry and the end of the card it replaces reach the page
   * together; and a comment follows the last of them, for WebKit (`CONVERSATION_NUDGE_MS`).
   */
  private write(event: ConversationStreamEvent): void {
    if (this.closed || this.res.writableEnded || this.res.destroyed) return;
    if (event.type === 'live' && !this.inWindow) {
      // Issue #2508: a page whose queue holds anything is sent only a card's newest version, once it is empty.
      // Held first either way, so a stale version of this card is replaced, never written before it.
      this.heldCards.set(event.id, event);
      if (this.res.writableLength > 0) this.awaitEmptyQueue();
      else this.flushCards();
      return;
    } else if (event.type === 'live-end') {
      // A held card's newest version goes before its end, so a frozen card freezes what it last showed.
      const held = this.heldCards.get(event.id);
      if (held !== undefined) {
        this.heldCards.delete(event.id);
        this.writeFrame(held);
      }
    }
    this.writeFrame(event);
  }

  /** Write the cards held while the queue had not drained, in the order they began. */
  private flushCards(): void {
    const held = [...this.heldCards.values()];
    this.heldCards.clear();
    for (const card of held) this.writeFrame(card);
  }

  /** Look again every `CONVERSATION_NUDGE_MS` until the queue is empty, then write the held cards. */
  private awaitEmptyQueue(): void {
    if (this.cardCheck !== null) return;
    this.cardCheck = setTimeout(() => {
      this.cardCheck = null;
      if (this.closed || this.heldCards.size === 0) return;
      if (this.res.writableLength > 0) this.awaitEmptyQueue();
      else this.flushCards();
    }, this.deps.nudgeMs ?? CONVERSATION_NUDGE_MS);
    this.cardCheck.unref();
  }

  /**
   * Issue #2508: the queue has taken no byte for `stallMs`, with bytes waiting: the road has stopped,
   * not slowed. The stream is ended and its response destroyed, and the reason logged, without text.
   */
  private checkProgress(stallMs: number): void {
    if (this.closed || this.res.destroyed) return;
    const queued = this.res.writableLength;
    const taken = this.written - queued;
    const now = Date.now();
    if (queued === 0 || taken > this.taken) {
      this.taken = Math.max(this.taken, taken);
      this.stillSince = now;
      return;
    }
    if (now - this.stillSince < stallMs) return;
    this.deps.log('WARN', `conversation: ended a stream of ${this.agent.kind} ${this.agent.id}: its page took none of the ${queued} bytes queued for ${Math.round((now - this.stillSince) / 1000)} s; the page reconnects by cursor`);
    this.deps.counters.streamsEndedUnread += 1;
    this.close();
    this.res.destroy();
  }

  /** One frame to the response (see `write`). */
  private writeFrame(event: ConversationStreamEvent): void {
    if (this.closed || this.res.writableEnded || this.res.destroyed) return;
    if (this.res.writableCorked === 0) {
      // A tick's first write: what earlier ticks queued is checked; this tick's frames go together.
      if (this.overQueued()) return;
      this.res.cork();
      process.nextTick(() => this.uncork());
    }
    const frame = eventFrame(event);
    const bytes = Buffer.byteLength(frame);
    if (this.windowing !== null) this.windowing += bytes;
    this.written += bytes;
    this.res.write(frame);
    if (this.nudgeTimer !== null) {
      this.nudgeTimer.refresh();
    } else {
      this.nudgeTimer = setTimeout(() => {
        this.nudgeTimer = null;
        if (!this.closed && !this.res.writableEnded && !this.res.destroyed && !this.overQueued()) {
          this.written += 3;
          this.res.write(':\n\n');
        }
      }, this.deps.nudgeMs ?? CONVERSATION_NUDGE_MS);
      this.nudgeTimer.unref();
    }
    // Once the page has an entry, a card it replaces may end (R6.8).
    if (event.type === 'entries') this.live?.recorded(event.entries, event.initial, event.hasEarlier);
  }

  /** Write a window (`send`), and keep its size: the queue's bound does not count it. */
  private asWindow(send: () => void): void {
    this.windowing = 0;
    this.inWindow = true;
    try {
      send();
    } finally {
      this.inWindow = false;
      this.windowBytes = this.windowing;
      this.windowing = null;
    }
  }

  /**
   * Whether the page has left more than `CONVERSATION_STREAM_QUEUE_BYTES` unread (plus a window still
   * in the queue); if so the stream is ended, its response destroyed (freeing what it held) and the
   * reason logged, without text.
   */
  private overQueued(): boolean {
    const queued = this.res.writableLength;
    // The window has drained (what is left of it, if anything, is within the bound): no allowance now.
    if (queued <= CONVERSATION_STREAM_QUEUE_BYTES) this.windowBytes = 0;
    const bound = CONVERSATION_STREAM_QUEUE_BYTES + this.windowBytes;
    if (queued <= bound) return false;
    this.deps.log('WARN', `conversation: ended a stream of ${this.agent.kind} ${this.agent.id}: its page left ${queued} bytes unread, past ${bound} (1 MiB, plus ${this.windowBytes} for a window still queued); the page reconnects by cursor`);
    this.deps.counters.streamsEndedUnread += 1;
    this.close();
    this.res.destroy();
    return true;
  }

  /** Leave the record's tail and give up the lease on its reader. */
  private dropRecord(): void {
    this.leaveTail?.();
    this.leaveTail = null;
    this.lease?.release();
    this.lease = null;
    this.held = [];
  }

  /**
   * Following the conversation failed (the record, or the agent's launch session, could not be
   * read): say so with `misfit`, log why without text, and end. Never shown as an empty conversation.
   */
  private fail(err: unknown): void {
    const version = this.lease?.reader.version ?? this.knownVersion ?? 'unknown';
    this.deps.log('WARN', `conversation: cannot follow session ${this.sessionId ?? '(none)'} of ${this.agent.kind} ${this.agent.id} (${readFailure(err)})`);
    if (!this.helloSent) this.sendHello();
    this.write({ type: 'misfit', reason: RECORD_UNREADABLE, version });
    this.end();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listening = false;
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    if (this.checkTimer !== null) clearInterval(this.checkTimer);
    if (this.nudgeTimer !== null) clearTimeout(this.nudgeTimer);
    if (this.stallTimer !== null) clearInterval(this.stallTimer);
    if (this.cardCheck !== null) clearTimeout(this.cardCheck);
    this.cardCheck = null;
    this.pingTimer = null;
    this.checkTimer = null;
    this.stallTimer = null;
    this.heldCards.clear();
    this.nudgeTimer = null;
    this.live?.detach();
    this.live = null;
    this.dropRecord();
    this.onClosed();
  }
}

function misfitEvent(misfit: RecordMisfit): ConversationStreamEvent {
  return { type: 'misfit', reason: misfit.reason, version: misfit.version };
}
