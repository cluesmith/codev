/**
 * Tower's in-memory agent activity store (Spec 1595).
 *
 * Holds, per agent, the latest activity its harness reported through the
 * lifecycle route: the harness session id, the activity and when it began, the
 * hook time of the latest accepted report, whether background work is pending,
 * and the needs-input detail while (and only while) the agent needs input.
 *
 * Memory only, by owner ruling (2026-10-21): nothing here is ever written to
 * `global.db` or any other store, so no served state can outlive the Tower
 * process that received its report. A fresh store holds nothing.
 *
 * Keys are `(normalized workspace path, canonical agent id)`; callers resolve
 * both through `resolveAgentIdentity` before touching the store.
 *
 * Ordering (SC17): a report older than the stored hook time is ignored; a report
 * from a different harness session supersedes the stored one only with a newer
 * hook time; a hook time more than `MAX_FUTURE_SKEW_MS` ahead of Tower's clock is
 * rejected.
 *
 * Background work (Issue #2336, the owner's ruling, over Spec 1595's SC5): a turn
 * that ended is over, so an agent whose background task still runs is `idle`, with
 * `backgroundWork` held beside it as a detail. The detail lasts until a new turn or
 * session starts, or a turn end says there is none. A turn end that does not say,
 * and what a background subagent reports (its tool calls, what it asks), leave it
 * as it is: none of them starts a turn.
 *
 * Interrupts (Spec 2141 R7.5, #2128): Claude Code reports nothing when a turn is
 * interrupted, so the interrupt watch (`interrupt-watch.ts`) ends the turn here,
 * from what Claude Code's screen shows (`interrupted`). That closes the turn: the
 * same session's later reports of it change nothing until a new turn starts.
 *
 * Answered asks (Spec 2294, #1851): Claude Code reports nothing either when a person answers its prompt,
 * so a reported ask would outlive it until the next report. The judgment of stuck terminals tells the
 * store what it reads of the agent's input box (`inputBoxRead`), and once that proves the ask past, the
 * agent is served working or idle in its place ({@link servedActivity}). The report itself stays as it
 * is, so a prompt seen again is served again.
 */

import { EventEmitter } from 'node:events';
import type { AgentActivity, AgentLifecycleEvent, NeedsInputDetail } from '@cluesmith/codev-types';

/** How far ahead of Tower's clock a report's hook time may be. */
export const MAX_FUTURE_SKEW_MS = 60_000;

/** Raised on every accepted report that changes a served field. */
export const AGENT_STATE_CHANGED = 'agent-state-changed';

/**
 * Raised on every report the store applies (`changed` or `unchanged`; never `stale` or
 * `future`), with the report's event name: the conversation view (Spec 2136) follows sessions
 * and marks a turn's start by it, whether or not a served field moved.
 */
export const AGENT_LIFECYCLE_EVENT = 'agent-lifecycle-event';

/** Readings of the input box in this time after an ask's report do not count: the report comes before its prompt is drawn. */
export const ASK_DRAWN_MS = 5_000;

/** How far apart two readings that find the input box back must be, with none against it between them. */
export const BOX_BACK_READINGS_APART_MS = 1_000;

/**
 * What one settled reading of an agent's screen says of an ask it reported (Spec 2294): its input box is
 * not back, or it is, and whether the agent is idle at it (null when the screen does not say).
 */
export type InputBoxSeen = { back: true; idle: boolean | null } | { back: false };

/** The readings in a row that found the input box back while an ask is reported (Spec 2294). */
export interface PastAsk {
  /** When the first of them was (epoch ms). */
  backSince: number;
  /** When the first was that also found the agent idle, with none since that did not; null for none. */
  idleSince: number | null;
  /** What is served in place of the ask; null until the readings prove it past. */
  served: { activity: 'working' | 'idle'; since: number } | null;
}

/** One agent's reported activity, as held in memory. */
export interface StoredAgentActivity {
  /** The harness session the activity belongs to. */
  sessionId: string;
  activity: AgentActivity;
  /** Hook time (epoch ms) at which `activity` began. */
  activitySince: number;
  /** Hook time (epoch ms) of the latest report that set the served state; the served `at`. */
  reportedAt: number;
  /**
   * Hook time (epoch ms) of the latest accepted report, including one that
   * changed nothing served. The ordering watermark (SC17): never behind `reportedAt`.
   */
  latestHookAt: number;
  /** True when the agent ended its turn with its own background work running; never while `working`. */
  backgroundWork: boolean;
  /** Present only while `activity` is `needs-input`. */
  needsInput?: NeedsInputDetail;
  /**
   * Spec 2136: where the session's record is, as the harness reported it (not yet checked: the
   * conversation view checks it before reading). Kept for the session; a report from another
   * session without one clears it. Not served.
   */
  record: string | null;
  /**
   * Spec 2136 (R7.1): hook time (epoch ms) of the current turn's start, the session's latest
   * `turn-started`, kept while the agent has not gone idle (a needs-input episode is part of the
   * turn). Null when idle, or when no turn start has been seen (Tower started mid-turn). Served only
   * to the conversation view, where it chooses the turn's teamwork word.
   */
  turnStartedAt: number | null;
  /**
   * Issue #2340: hook time (epoch ms) at which the turn under way began, what the conversation view's
   * state line counts from (served as `turnBegan`). As `turnStartedAt`, except that a `turn-started`
   * reported while the turn is still under way (a line typed while Claude Code works, or a notification
   * taken into the turn: Claude Code reports a prompt's submission for each) leaves it, as the live
   * card's tracker keeps its turn. `turnStartedAt` follows that report: the interrupt watch reads it to
   * tell a prompt sent after Esc, and the page (served as `turnStart`) to tell a typed line went in.
   */
  turnBeganAt: number | null;
  /**
   * Spec 2141 (R7.5): the interrupt's time (epoch ms) when Tower ended this session's turn on an
   * interrupt (`interrupted`). Until a `turn-started` with a later hook time, the same session's
   * `tool-activity`, `needs-input` and `turn-ended` reports change nothing: they are the interrupted
   * turn's, however late they arrive. Null otherwise; any report the store takes clears it. Not served.
   */
  closedTurnAt: number | null;
  /**
   * Spec 2294: what its screen has shown of the reported ask being over. Only while `activity` is
   * `needs-input`, and only for this report: the next one starts without it.
   */
  pastAsk?: PastAsk;
}

/**
 * The activity to serve of what is stored: the report's own, or, for an ask its screen shows to be past,
 * working or idle, without the ask's detail. An ask made while background work is held came after the
 * turn ended, so once it is past the agent is idle, whatever the screen shows, from when the ask was
 * first seen past (Issue #2336).
 */
export function servedActivity(
  stored: StoredAgentActivity,
): Pick<StoredAgentActivity, 'activity' | 'activitySince' | 'turnStartedAt' | 'turnBeganAt' | 'needsInput'> {
  const past = stored.pastAsk?.served;
  if (!past) return stored;
  if (stored.backgroundWork) return { activity: 'idle', activitySince: stored.pastAsk!.backSince, turnStartedAt: null, turnBeganAt: null };
  // As for a reported one: no turn is under way once the agent is idle. `turnBeganAt` goes with
  // `turnStartedAt` (issue #2340).
  const idle = past.activity === 'idle';
  return {
    activity: past.activity,
    activitySince: past.since,
    turnStartedAt: idle ? null : stored.turnStartedAt,
    turnBeganAt: idle ? null : stored.turnBeganAt,
  };
}

/** The payload of `AGENT_STATE_CHANGED`. */
export interface AgentStateChange {
  workspacePath: string;
  agentId: string;
  /**
   * True when the only served field that moved is the report time (`activityAt`): a tool call
   * while the agent is already `working`, about one per tool call. Such a change is broadcast on a
   * slow lane (`AGENT_STATE_TIMESTAMP_BROADCAST_MS`); every other change, and any change without
   * this flag (liveness flips), is a transition and is broadcast promptly (Issue #2036).
   */
  timestampOnly?: boolean;
}

/** The payload of `AGENT_LIFECYCLE_EVENT`. */
export interface AgentLifecycleNotice {
  workspacePath: string;
  agentId: string;
  event: AgentLifecycleEvent['event'];
  sessionId: string;
  outcome: 'changed' | 'unchanged';
}

/**
 * What `apply` did with a report: `changed` (accepted, a served field moved),
 * `unchanged` (accepted, nothing served moved), `stale` (ignored by ordering, or
 * as a report of a turn Tower closed on an interrupt), or `future` (rejected: hook
 * time implausibly far ahead).
 */
export type ApplyOutcome = 'changed' | 'unchanged' | 'stale' | 'future';

function storeKey(workspacePath: string, agentId: string): string {
  return `${workspacePath}\0${agentId}`;
}

function sameDetail(a: NeedsInputDetail | undefined, b: NeedsInputDetail | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.kind === b.kind && a.tool === b.tool && a.summary === b.summary;
}

/** The activity a lifecycle event moves the agent into, given {@link backgroundWorkAfter} it. */
function activityFor(event: AgentLifecycleEvent, backgroundWork: boolean): AgentActivity {
  switch (event.event) {
    case 'session-started':
      return 'idle';
    case 'turn-started':
      return 'working';
    case 'tool-activity':
      // With background work held the turn is over: the call is a background subagent's.
      return backgroundWork ? 'idle' : 'working';
    case 'needs-input':
      return 'needs-input';
    case 'turn-ended':
      return 'idle';
  }
}

/**
 * Whether the session's turn is over with its own background work still running, once `event` is
 * applied. Claude Code's Stop says so. Two reports after it say nothing of it and leave it as it was:
 * its 60 s `idle_prompt` (a turn end with no claim: the second chance for a lost one, which fires while
 * the task still runs; Spec 1595's real-session finding), and what a background subagent causes. An ask
 * leaves it too, whoever asked: a turn's own ask follows its `turn-started`, which cleared it.
 */
function backgroundWorkAfter(event: AgentLifecycleEvent, previous: StoredAgentActivity | undefined): boolean {
  const held = previous !== undefined && previous.sessionId === event.sessionId && previous.backgroundWork;
  switch (event.event) {
    case 'session-started':
    case 'turn-started':
      return false;
    case 'tool-activity':
      return held && event.subagent === true;
    case 'needs-input':
      return held;
    case 'turn-ended':
      return event.backgroundWork ?? held;
  }
}

/**
 * True when `event` carries nothing new about a session already idle: a turn end that does not say whether
 * background work runs, while some is held, or a subagent's tool call. No subagent's call starts a turn,
 * even when the turn end listed no background work.
 */
function repeatsIdle(event: AgentLifecycleEvent, previous: StoredAgentActivity): boolean {
  return previous.activity === 'idle'
    && previous.sessionId === event.sessionId
    && ((event.event === 'turn-ended' && event.backgroundWork === undefined && previous.backgroundWork)
      || (event.event === 'tool-activity' && event.subagent === true));
}

/**
 * The needs-input detail for an accepted `needs-input` report. A report without
 * a tool (the redundant permission notification names none) keeps the detail
 * already held for the same episode.
 */
function detailFor(event: AgentLifecycleEvent, previous: StoredAgentActivity | undefined): NeedsInputDetail | undefined {
  const continuesEpisode = previous !== undefined
    && previous.sessionId === event.sessionId
    && previous.activity === 'needs-input';
  if (continuesEpisode && previous.needsInput !== undefined && event.needsInput?.tool === undefined) {
    return previous.needsInput;
  }
  return event.needsInput;
}

/** The turn a report leaves open: one it starts, else the same session's while not idle, else none. */
function turnStartFor(event: AgentLifecycleEvent, activity: AgentActivity, previous: StoredAgentActivity | undefined): number | null {
  if (event.event === 'turn-started') return event.at;
  if (activity === 'idle' || previous === undefined || previous.sessionId !== event.sessionId) return null;
  return previous.turnStartedAt;
}

/**
 * When the turn a report leaves open began (issue #2340): as {@link turnStartFor}, except that a
 * `turn-started` while the same session's reported turn is still under way (working, or asking, with no
 * background-work hold: that turn has ended) is a line or a notification taken into it, not a new turn.
 */
function turnBeganFor(event: AgentLifecycleEvent, activity: AgentActivity, previous: StoredAgentActivity | undefined): number | null {
  const start = turnStartFor(event, activity, previous);
  if (start === null || previous === undefined || previous.sessionId !== event.sessionId) return start;
  if (event.event !== 'turn-started') return previous.turnBeganAt;
  const underWay = (previous.activity === 'working' || previous.activity === 'needs-input')
    && !previous.backgroundWork
    && previous.turnBeganAt !== null;
  return underWay ? previous.turnBeganAt : start;
}

/**
 * True when `event` belongs to a turn Tower closed on an interrupt (`interrupted`): the same session's
 * `tool-activity`, `needs-input` or `turn-ended`, or a `turn-started` no later than the interrupt.
 * A later `turn-started` (a new prompt) and any `session-started` open it again.
 */
function reportsClosedTurn(event: AgentLifecycleEvent, previous: StoredAgentActivity | undefined): boolean {
  if (previous === undefined || previous.closedTurnAt === null || previous.sessionId !== event.sessionId) return false;
  if (event.event === 'session-started') return false;
  return event.event !== 'turn-started' || event.at <= previous.closedTurnAt;
}

/**
 * Whether `stored` is `sessionId` still in a turn begun no later than `at`: what an interrupt at `at`
 * ends (Spec 2141 R7.5). In a turn is `working`, or `needs-input` (an ask is part of its turn: Esc on
 * Claude Code's dialog declines it, which ends the turn with no hook either, Spec 1595's measurement).
 * Not after a newer turn started (its prompt came after the interrupt), and not once the turn ended,
 * which an ask of its background work's is after too. A turn whose start Tower did not see counts.
 */
export function inTurnAtInterrupt(stored: StoredAgentActivity | undefined, sessionId: string, at: number): boolean {
  return stored !== undefined
    && stored.sessionId === sessionId
    && (stored.activity === 'working' || stored.activity === 'needs-input')
    && !stored.backgroundWork
    && !(stored.turnStartedAt !== null && stored.turnStartedAt > at);
}

/** The record a report leaves held: its own, else the same session's, else none. */
function recordFor(event: AgentLifecycleEvent, previous: StoredAgentActivity | undefined): string | null {
  if (event.record !== undefined) return event.record;
  if (previous !== undefined && previous.sessionId === event.sessionId) return previous.record;
  return null;
}

/** The readings with one more that finds the box back, at `now`. */
function withBoxBack(before: PastAsk | undefined, idle: boolean | null, now: number): PastAsk {
  const backSince = before?.backSince ?? now;
  const idleSince = idle === false ? null : (before?.idleSince ?? (idle ? now : null));
  if (now - backSince < BOX_BACK_READINGS_APART_MS) return { backSince, idleSince, served: null };
  const was = before?.served ?? null;
  // Idle takes the same proof as the box: one frame between two steps of a turn can look idle. A reading
  // that does not say leaves what was served, and is no proof of idle.
  const provenIdle = idle === true && now - idleSince! >= BOX_BACK_READINGS_APART_MS;
  const activity = idle === null ? (was?.activity ?? 'working') : provenIdle ? 'idle' : 'working';
  if (was?.activity === activity) return { backSince, idleSince, served: was };
  const since = activity === 'idle' ? idleSince! : was === null ? backSince : now;
  return { backSince, idleSince, served: { activity, since } };
}

export class AgentStateStore extends EventEmitter {
  private readonly entries = new Map<string, StoredAgentActivity>();

  constructor(private readonly now: () => number = Date.now) {
    super();
  }

  /** The stored activity for an agent, or `undefined` when it has reported nothing. */
  get(workspacePath: string, agentId: string): StoredAgentActivity | undefined {
    return this.entries.get(storeKey(workspacePath, agentId));
  }

  /** Apply one validated report for a resolved agent. */
  apply(workspacePath: string, agentId: string, event: AgentLifecycleEvent): ApplyOutcome {
    if (event.at > this.now() + MAX_FUTURE_SKEW_MS) return 'future';

    const key = storeKey(workspacePath, agentId);
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      if (event.at < previous.latestHookAt) return 'stale';
      if (event.sessionId !== previous.sessionId && event.at === previous.latestHookAt) return 'stale';
      if (reportsClosedTurn(event, previous)) return 'stale';
    }
    if (previous !== undefined && repeatsIdle(event, previous)) {
      // What is served stays, its time included; only the ordering watermark moves, so a
      // delayed report older than this one is still ignored.
      this.entries.set(key, { ...previous, latestHookAt: event.at });
      return this.applied(workspacePath, agentId, event, 'unchanged');
    }

    const backgroundWork = backgroundWorkAfter(event, previous);
    const activity = activityFor(event, backgroundWork);
    let activitySince = event.at;
    if (previous !== undefined && previous.sessionId === event.sessionId && previous.activity === activity) {
      activitySince = previous.activitySince;
    }
    const next: StoredAgentActivity = {
      sessionId: event.sessionId,
      activity,
      activitySince,
      reportedAt: event.at,
      latestHookAt: event.at,
      backgroundWork,
      record: recordFor(event, previous),
      turnStartedAt: turnStartFor(event, activity, previous),
      turnBeganAt: turnBeganFor(event, activity, previous),
      closedTurnAt: null,
    };
    if (activity === 'needs-input') {
      const detail = detailFor(event, previous);
      if (detail !== undefined) next.needsInput = detail;
    }
    this.entries.set(key, next);

    const transition = previous === undefined
      || previous.activity !== next.activity
      || previous.activitySince !== next.activitySince
      || previous.backgroundWork !== next.backgroundWork
      || !sameDetail(previous.needsInput, next.needsInput);
    const timestampMoved = previous !== undefined && previous.reportedAt !== next.reportedAt;
    if (!transition && !timestampMoved) return this.applied(workspacePath, agentId, event, 'unchanged');
    const change: AgentStateChange = { workspacePath, agentId, timestampOnly: !transition };
    this.emit(AGENT_STATE_CHANGED, change);
    return this.applied(workspacePath, agentId, event, 'changed');
  }

  /**
   * Spec 2141 R7.5 (#2128): `sessionId`'s turn was interrupted at `at` (the interrupt's time, epoch ms:
   * when Tower wrote the key, or when Claude Code recorded the interrupt). Claude Code fires no hook for
   * it, so only the interrupt watch, from a sign on Claude Code's screen, calls this.
   *
   * Idle, with a `turn-ended` notice, only while that session is still in a turn (`working`, or
   * `needs-input` on an ask the interrupt declined) begun no later than `at` ({@link inTurnAtInterrupt}).
   * Otherwise nothing changes.
   *
   * It closes the turn ({@link StoredAgentActivity.closedTurnAt}): until a `turn-started` with a hook
   * time later than `at`, the same session's `tool-activity`, `needs-input` and `turn-ended` change
   * nothing, so the interrupted turn's own stragglers cannot set the agent working again. A new session,
   * or a new prompt, opens it again.
   */
  interrupted(workspacePath: string, agentId: string, sessionId: string, at: number): 'changed' | 'unchanged' {
    const key = storeKey(workspacePath, agentId);
    const previous = this.entries.get(key);
    if (previous === undefined || !inTurnAtInterrupt(previous, sessionId, at)) return 'unchanged';
    this.entries.set(key, {
      sessionId,
      activity: 'idle',
      activitySince: at,
      reportedAt: at,
      // The ordering watermark never moves back.
      latestHookAt: Math.max(previous.latestHookAt, at),
      backgroundWork: false,
      record: previous.record,
      turnStartedAt: null,
      turnBeganAt: null,
      closedTurnAt: at,
    });
    const change: AgentStateChange = { workspacePath, agentId, timestampOnly: false };
    this.emit(AGENT_STATE_CHANGED, change);
    const notice: AgentLifecycleNotice = { workspacePath, agentId, event: 'turn-ended', sessionId, outcome: 'changed' };
    this.emit(AGENT_LIFECYCLE_EVENT, notice);
    return 'changed';
  }

  /**
   * Spec 2294 (#1851): what a settled reading of the agent's screen at `now` says of its input box while
   * an ask is the latest report. The ask is past once two readings at least
   * {@link BOX_BACK_READINGS_APART_MS} apart find the box back, with none against it between them and
   * none from the first {@link ASK_DRAWN_MS} after the report. One reading without the box brings the ask
   * back. Nothing else is changed: not the report, nor the order of reports.
   */
  inputBoxRead(workspacePath: string, agentId: string, box: InputBoxSeen, now: number): 'changed' | 'unchanged' {
    const key = storeKey(workspacePath, agentId);
    const stored = this.entries.get(key);
    if (stored?.activity !== 'needs-input' || now - stored.latestHookAt < ASK_DRAWN_MS) return 'unchanged';
    const pastAsk = box.back ? withBoxBack(stored.pastAsk, box.idle, now) : undefined;
    this.entries.set(key, { ...stored, pastAsk });
    if (pastAsk?.served?.activity === stored.pastAsk?.served?.activity) return 'unchanged';
    const change: AgentStateChange = { workspacePath, agentId, timestampOnly: false };
    this.emit(AGENT_STATE_CHANGED, change);
    return 'changed';
  }

  private applied(
    workspacePath: string,
    agentId: string,
    event: AgentLifecycleEvent,
    outcome: 'changed' | 'unchanged',
  ): 'changed' | 'unchanged' {
    const notice: AgentLifecycleNotice = { workspacePath, agentId, event: event.event, sessionId: event.sessionId, outcome };
    this.emit(AGENT_LIFECYCLE_EVENT, notice);
    return outcome;
  }

  /** Every agent the store holds state for. */
  agents(): AgentStateChange[] {
    const agents: AgentStateChange[] = [];
    for (const key of this.entries.keys()) {
      const separator = key.indexOf('\0');
      agents.push({ workspacePath: key.slice(0, separator), agentId: key.slice(separator + 1) });
    }
    return agents;
  }

  /** Forget an agent's reported state (it was removed). */
  drop(workspacePath: string, agentId: string): void {
    this.entries.delete(storeKey(workspacePath, agentId));
  }
}

/**
 * Tower's one store. Nothing subscribes to its change event except the broadcaster and, while
 * the setting is on, the conversation view's streams (Spec 2136).
 */
export const agentStateStore = new AgentStateStore();
