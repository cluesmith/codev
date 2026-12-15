/**
 * Spec 2045 (R4, R8d, R13a), Spec 2093 (R10): the Machine view's three reads, `GET api/machine/agents`,
 * `GET api/machine/decisions` and `GET api/machine/usage`. Each is coalesced (a read asked for while one
 * runs becomes one more read after it), generation-guarded (an answer that started before a stop, or
 * before a ruling, is dropped) and never overlapping.
 *
 * - **Agents**: read at start; then on a nudge (an event on the page's one stream), at most once
 *   per second however many nudges arrive: a nudge after a quiet second reads at once, those
 *   within the second read once on its trailing edge; and every 15 s as a backstop.
 * - **Decisions**: only while the page is visible; at once when it becomes so again, and at once after a
 *   ruling. Every 2 s (the Decisions tab's cadence) while Overview or Decisions is shown, and at once when
 *   one is. On the page's other tabs (Spec 2294), for the number the Attention label carries there: every
 *   15 s, and every 5 s while the last answer held a stuck terminal, so that its number does not stay
 *   once it has cleared (some causes take Tower two reads to clear).
 * - **Usage** (Spec 2093): every 60 s, only while Overview is shown and the page is visible; at once
 *   when both become true again. Never otherwise.
 * - **Failures** (R13a): a failed read keeps the last good data, with its time and the reason; the
 *   first read failing leaves no data and the reason. Tower being unreachable (the latest read of
 *   any kind could not reach it) is reported once, not per read. A read Tower does not have (404:
 *   the usage read, on a Tower older than the page) is `absent`.
 *
 * Requests carry the pane's own key header (`getAuthHeaders` from the pane's `lib/api.ts`). Fetch,
 * timers, the clock and the page's visibility are injected, so this is tested without a browser.
 */

import type { MachineAgentsReport, MachineDecisionsReport, MachineUsageReport } from '@cluesmith/codev-types';
import { DECISIONS_POLL_MS } from '@cluesmith/codev-workspace-views';
import { isMachineAgentsReport, isMachineDecisionsReport, isMachineUsageReport } from './reportShapes.js';

/** At most one agents read per this long, however many nudges arrive. */
export const AGENTS_MIN_INTERVAL_MS = 1000;
/** The agents read's backstop: a read this long after the last, whatever the stream says. */
export const AGENTS_BACKSTOP_MS = 15_000;
/** The decisions read's cadence while shown: the Decisions tab's own. */
export { DECISIONS_POLL_MS };
/** Spec 2294: its cadence on the page's other tabs, where only the Attention label's number is seen. */
export const DECISIONS_ELSEWHERE_MS = 15_000;
/** Spec 2294: and there while something is stuck. */
export const DECISIONS_ELSEWHERE_STUCK_MS = 5_000;

function anyStuck(report: MachineDecisionsReport | null): boolean {
  return report !== null && (!!report.machineManagerStuck || report.workspaces.some((ws) => (ws.stuck?.length ?? 0) > 0));
}
/** The usage read's cadence while the Overview is shown: Tower samples the machine once a minute. */
export const USAGE_POLL_MS = 60_000;
/**
 * The usage read's next read while a quota is still `reading` (#2098): the quota readers answer at
 * once with their last result and start an attempt that usually ends in about a second, so the
 * first answer after Tower starts says "reading…". Their own floors keep this from adding calls:
 * the re-read returns the finished attempt's result.
 */
export const USAGE_REREAD_WHILE_READING_MS = 5_000;

/** When the usage read reads next, from its answer: soon while a quota is still being read. */
export function usageNextReadMs(report: MachineUsageReport): number {
  return report.usage?.quota.some((q) => q.state === 'reading') ? USAGE_REREAD_WHILE_READING_MS : USAGE_POLL_MS;
}
/** A read with no complete answer by then has failed. */
export const READ_TIMEOUT_MS = 10_000;

/**
 * `unreachable`: no answer (a network failure, a timeout); `refused`: Tower answered an error;
 * `malformed`: not the contract; `absent`: Tower has no such read (a 404 to the usage read: a Tower
 * older than the page, as when a page is left open across a downgrade).
 */
export type ReadFailureKind = 'unreachable' | 'refused' | 'malformed' | 'absent';

/** What an `absent` read says. */
export const ABSENT_READ_REASON = "not available on this Tower's version";

export interface ReadFailure {
  kind: ReadFailureKind;
  /** For a person. */
  reason: string;
  /** When it failed (epoch ms). */
  at: number;
}

export interface ReadSnapshot<T> {
  /** The last good answer; null before the first. */
  data: T | null;
  /** When `data` was read (epoch ms); null with no data. */
  readAt: number | null;
  /** The latest read's failure; null when it succeeded (or none has finished). */
  failure: ReadFailure | null;
}

export interface MachineReadsState {
  agents: ReadSnapshot<MachineAgentsReport>;
  decisions: ReadSnapshot<MachineDecisionsReport>;
  /** Spec 2093: the machine's load over 24 h and the owner's usage. */
  usage: ReadSnapshot<MachineUsageReport>;
  /** Set when the latest read of any kind could not reach Tower: said once, not per read. */
  unreachable: ReadFailure | null;
}

export interface PageVisibility {
  visible(): boolean;
  subscribe(listener: () => void): () => void;
}

export interface MachineTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface MachineReadsDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The pane's key header. */
  authHeaders: () => Record<string, string>;
  /** The Tower page's base, ending in `/`; default `./`. */
  baseUrl?: string;
  now?: () => number;
  timers?: MachineTimers;
  /** Default: `document.visibilityState`. */
  visibility?: PageVisibility;
}

export interface MachineReads {
  getState(): MachineReadsState;
  subscribe(listener: () => void): () => void;
  /** Read the agents now and keep both reads current; again after a `stop`. */
  start(): void;
  /** Stop every timer, and abort the reads on their way: their answers are dropped. */
  stop(): void;
  /** An event arrived on the page's stream: the agents may have changed. */
  nudge(): void;
  /**
   * Issue #2061: read the agents as soon as the once-a-second limit allows, and resolve with the
   * agents' snapshot once a read that began after this call has answered or failed (a read already
   * on its way may predate what the caller just did). Rejects if the reads stop first.
   */
  readAgentsAgain(): Promise<ReadSnapshot<MachineAgentsReport>>;
  /** Whether a tab showing the open decisions (Overview or Decisions) is shown: the decisions are read more often while one is. */
  setMachineShown(shown: boolean): void;
  /** Spec 2093: whether the Overview is shown: the usage read runs only while it is and the page is visible. */
  setOverviewShown(shown: boolean): void;
  /** A ruling was written: read the decisions at once, dropping any answer that started before it. */
  decisionsChanged(): void;
}

const EMPTY: ReadSnapshot<never> = { data: null, readAt: null, failure: null };

const documentVisibility: PageVisibility = {
  visible: () => document.visibilityState === 'visible',
  subscribe(listener) {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

const globalTimers: MachineTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

type ReadResult<T> = { ok: true; data: T } | { ok: false; kind: ReadFailureKind; reason: string };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createMachineReads(deps: MachineReadsDeps): MachineReads {
  const base = deps.baseUrl ?? './';
  if (!base.endsWith('/')) throw new Error(`The Machine reads' base URL must end in "/": ${JSON.stringify(base)}`);
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? globalTimers;
  const visibility = deps.visibility ?? documentVisibility;

  let state: MachineReadsState = { agents: EMPTY, decisions: EMPTY, usage: EMPTY, unreachable: null };
  const listeners = new Set<() => void>();
  let running = false;
  let machineShown = false;
  let unsubscribeVisibility: (() => void) | null = null;

  function setState(next: MachineReadsState) {
    state = next;
    for (const listener of listeners) listener();
  }

  /** The reads on their way, aborted by `stop` (their answers would be dropped in any case). */
  const inFlight = new Set<AbortController>();

  async function read<T>(
    path: string,
    isValid: (body: unknown) => body is T,
    controller = new AbortController(),
    absentOn404 = false,
  ): Promise<ReadResult<T>> {
    inFlight.add(controller);
    const timeout = timers.setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await deps.fetch(`${base}${path}`, { headers: deps.authHeaders(), signal: controller.signal });
      } catch (err) {
        return {
          ok: false,
          kind: 'unreachable',
          reason: controller.signal.aborted ? `Tower did not answer within ${READ_TIMEOUT_MS / 1000} s` : `Tower could not be reached: ${errorMessage(err)}`,
        };
      }
      if (absentOn404 && response.status === 404) return { ok: false, kind: 'absent', reason: ABSENT_READ_REASON };
      if (!response.ok) return { ok: false, kind: 'refused', reason: `Tower answered ${response.status}` };
      let body: unknown;
      try {
        body = await response.json();
      } catch (err) {
        if (controller.signal.aborted) return { ok: false, kind: 'unreachable', reason: `Tower did not answer within ${READ_TIMEOUT_MS / 1000} s` };
        return { ok: false, kind: 'malformed', reason: `Tower's answer was not JSON: ${errorMessage(err)}` };
      }
      if (!isValid(body)) return { ok: false, kind: 'malformed', reason: "Tower's answer was not in the expected form" };
      return { ok: true, data: body };
    } finally {
      timers.clearTimeout(timeout);
      inFlight.delete(controller);
    }
  }

  function applyResult<K extends 'agents' | 'decisions' | 'usage'>(which: K, result: ReadResult<MachineReadsState[K]['data'] & object>) {
    const at = now();
    if (result.ok) {
      setState({ ...state, [which]: { data: result.data, readAt: at, failure: null }, unreachable: null });
      return;
    }
    const failure: ReadFailure = { kind: result.kind, reason: result.reason, at };
    setState({
      ...state,
      [which]: { ...state[which], failure },
      // Any answer at all shows Tower is there; only a read that reached nothing says it is not.
      unreachable: result.kind === 'unreachable' ? failure : null,
    });
  }

  // --- Agents ---------------------------------------------------------------

  let agentsGeneration = 0;
  let agentsInFlight = false;
  let agentsWanted = false;
  let agentsLastStart = -Infinity;
  let agentsTimer: unknown = null;
  let agentsBackstop: unknown = null;
  /** Agents reads begun so far: a waiter is answered by the first read numbered past its `after`. */
  let agentsBegun = 0;
  let agentsWaiters: Array<{ after: number; resolve: (snapshot: ReadSnapshot<MachineAgentsReport>) => void; reject: (err: Error) => void }> = [];

  /** Read now if a read is wanted and the last began a second ago or more; else on that second's trailing edge. */
  function pumpAgents() {
    if (!running || agentsInFlight || agentsTimer !== null || !agentsWanted) return;
    const delay = agentsLastStart + AGENTS_MIN_INTERVAL_MS - now();
    if (delay <= 0) {
      void readAgents();
      return;
    }
    agentsTimer = timers.setTimeout(() => {
      agentsTimer = null;
      pumpAgents();
    }, delay);
  }

  async function readAgents() {
    agentsWanted = false;
    agentsInFlight = true;
    agentsLastStart = now();
    if (agentsBackstop !== null) {
      timers.clearTimeout(agentsBackstop);
      agentsBackstop = null;
    }
    const generation = agentsGeneration;
    const number = ++agentsBegun;
    const result = await read('api/machine/agents', isMachineAgentsReport);
    agentsInFlight = false;
    if (generation === agentsGeneration) {
      applyResult('agents', result);
      const answered = agentsWaiters.filter((waiter) => waiter.after < number);
      agentsWaiters = agentsWaiters.filter((waiter) => waiter.after >= number);
      for (const waiter of answered) waiter.resolve(state.agents);
      agentsBackstop = timers.setTimeout(() => {
        agentsBackstop = null;
        agentsWanted = true;
        pumpAgents();
      }, AGENTS_BACKSTOP_MS);
    }
    pumpAgents();
  }

  // --- Decisions and usage: read while the page is visible ------------------

  /**
   * A read made at once when it is wanted on screen (`shown`, and the page visible), then again after
   * each answer by `nextReadMs` while both hold, one at a time; never otherwise. An answer on its way
   * when the tab is hidden still lands; one that began before a `changed()` or a stop is dropped.
   */
  function shownRead<K extends 'decisions' | 'usage'>(options: {
    which: K;
    path: string;
    isValid: (body: unknown) => body is NonNullable<MachineReadsState[K]['data']>;
    /** The next read's delay, after an answer; null after a read that failed. */
    nextReadMs: (data: NonNullable<MachineReadsState[K]['data']> | null) => number;
    shown: () => boolean;
    absentOn404?: boolean;
  }) {
    let generation = 0;
    /** The read on its way, if any: one at a time. */
    let current: AbortController | null = null;
    let wanted = false;
    let timer: unknown = null;

    const active = () => running && options.shown() && visibility.visible();

    function clearTimer() {
      if (timer === null) return;
      timers.clearTimeout(timer);
      timer = null;
    }

    function pump() {
      if (!active() || current !== null || timer !== null || !wanted) return;
      void readOnce();
    }

    async function readOnce() {
      wanted = false;
      const controller = new AbortController();
      current = controller;
      const started = generation;
      const result = await read(options.path, options.isValid, controller, options.absentOn404);
      if (current === controller) current = null;
      if (started === generation) {
        applyResult(options.which, result);
        if (active() && !wanted) readAfter(options.nextReadMs(result.ok ? result.data : null));
      }
      pump();
    }

    function readAfter(delay: number) {
      timer = timers.setTimeout(() => {
        timer = null;
        wanted = true;
        pump();
      }, delay);
    }

    return {
      /** Shown and visible again: read at once; hidden: stop polling (an answer on its way still lands). */
      activityChanged() {
        clearTimer();
        if (active()) {
          wanted = true;
          pump();
        }
      },
      /** The cadence changed and nothing need be read at once: a read that was waiting waits by the new one, from now. */
      paceChanged() {
        if (timer === null) return;
        clearTimer();
        readAfter(options.nextReadMs(state[options.which].data as NonNullable<MachineReadsState[K]['data']> | null));
      },
      /** Read at once, dropping any answer that started before now. */
      changed() {
        generation++;
        clearTimer();
        // A read on its way began before the change: abort it (its answer would be dropped anyway) so
        // the read after the change starts now, not when the old one answers or times out.
        current?.abort();
        current = null;
        wanted = true;
        pump();
      },
      stop() {
        generation++;
        clearTimer();
        wanted = false;
      },
    };
  }

  const decisions = shownRead({
    which: 'decisions',
    path: 'api/machine/decisions',
    isValid: isMachineDecisionsReport,
    nextReadMs: () => {
      if (machineShown) return DECISIONS_POLL_MS;
      // The last good answer, which a failed read leaves in place.
      return anyStuck(state.decisions.data) ? DECISIONS_ELSEWHERE_STUCK_MS : DECISIONS_ELSEWHERE_MS;
    },
    shown: () => true,
  });

  let overviewShown = false;
  const usage = shownRead({
    which: 'usage',
    path: 'api/machine/usage',
    isValid: isMachineUsageReport,
    nextReadMs: (report) => (report === null ? USAGE_POLL_MS : usageNextReadMs(report)),
    shown: () => overviewShown,
    absentOn404: true,
  });

  function visibilityChanged() {
    decisions.activityChanged();
    usage.activityChanged();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (running) return;
      running = true;
      unsubscribeVisibility = visibility.subscribe(visibilityChanged);
      agentsWanted = true;
      pumpAgents();
      visibilityChanged();
    },
    stop() {
      if (!running) return;
      running = false;
      agentsGeneration++;
      for (const handle of [agentsTimer, agentsBackstop]) {
        if (handle !== null) timers.clearTimeout(handle);
      }
      agentsTimer = null;
      agentsBackstop = null;
      agentsWanted = false;
      decisions.stop();
      usage.stop();
      unsubscribeVisibility?.();
      unsubscribeVisibility = null;
      for (const controller of inFlight) controller.abort();
      const waiters = agentsWaiters;
      agentsWaiters = [];
      for (const waiter of waiters) waiter.reject(new Error("The Machine view stopped reading the machine's agents"));
    },
    nudge() {
      agentsWanted = true;
      pumpAgents();
    },
    readAgentsAgain() {
      if (!running) return Promise.reject(new Error("The Machine view is not reading the machine's agents"));
      return new Promise((resolve, reject) => {
        agentsWaiters.push({ after: agentsBegun, resolve, reject });
        agentsWanted = true;
        pumpAgents();
      });
    },
    setMachineShown(shown) {
      if (shown === machineShown) return;
      machineShown = shown;
      if (shown) decisions.activityChanged();
      else decisions.paceChanged();
    },
    setOverviewShown(shown) {
      if (shown === overviewShown) return;
      overviewShown = shown;
      usage.activityChanged();
    },
    decisionsChanged() {
      decisions.changed();
    },
  };
}

/** What a read's line says (R13a), or null when there is nothing to say. */
export type ReadProblem =
  | { kind: 'first-failed'; reason: string }
  | { kind: 'stale'; readAt: number; reason: string };

export function readProblem(snapshot: ReadSnapshot<unknown>): ReadProblem | null {
  if (snapshot.failure === null) return null;
  if (snapshot.data === null || snapshot.readAt === null) return { kind: 'first-failed', reason: snapshot.failure.reason };
  return { kind: 'stale', readAt: snapshot.readAt, reason: snapshot.failure.reason };
}

/**
 * The line for a read's problem: "Could not read the machine's agents: <why>", or, over the last good
 * data, "As read at 14:02; the latest read failed: <why>". `subject` names what was read ("the
 * machine's agents", "the open decisions"); `formatTime` words the time (the page's locale).
 */
export function readProblemText(subject: string, problem: ReadProblem, formatTime: (epochMs: number) => string): string {
  if (problem.kind === 'first-failed') return `Could not read ${subject}: ${problem.reason}`;
  return `As read at ${formatTime(problem.readAt)}; the latest read failed: ${problem.reason}`;
}
