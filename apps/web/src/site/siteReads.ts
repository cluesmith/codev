/**
 * Spec 2045 (R4, R8d, R13a): the Site view's two reads, `GET api/site/agents` and
 * `GET api/site/decisions`. Each is coalesced (a read asked for while one runs becomes one more
 * read after it), generation-guarded (an answer that started before a stop, or before a ruling, is
 * dropped) and never overlapping.
 *
 * - **Agents**: read at start; then on a nudge (an event on the page's one stream), at most once
 *   per second however many nudges arrive: a nudge after a quiet second reads at once, those
 *   within the second read once on its trailing edge; and every 15 s as a backstop.
 * - **Decisions**: every 2 s (the Decisions tab's cadence), only while Overview or Decisions is shown and the
 *   page is visible; at once when either becomes true again, and at once after a ruling.
 * - **Failures** (R13a): a failed read keeps the last good data, with its time and the reason; the
 *   first read failing leaves no data and the reason. Tower being unreachable (the latest read of
 *   either kind could not reach it) is reported once, not per read.
 *
 * Requests carry the pane's own key header (`getAuthHeaders` from the pane's `lib/api.ts`). Fetch,
 * timers, the clock and the page's visibility are injected, so this is tested without a browser.
 */

import type { SiteAgentsReport, SiteDecisionsReport } from '@cluesmith/codev-types';
import { DECISIONS_POLL_MS } from '@cluesmith/codev-workspace-views';
import { isSiteAgentsReport, isSiteDecisionsReport } from './reportShapes.js';

/** At most one agents read per this long, however many nudges arrive. */
export const AGENTS_MIN_INTERVAL_MS = 1000;
/** The agents read's backstop: a read this long after the last, whatever the stream says. */
export const AGENTS_BACKSTOP_MS = 15_000;
/** The decisions read's cadence while shown: the Decisions tab's own. */
export { DECISIONS_POLL_MS };
/** A read with no complete answer by then has failed. */
export const READ_TIMEOUT_MS = 10_000;

/** `unreachable`: no answer (a network failure, a timeout); `refused`: Tower answered an error; `malformed`: not the contract. */
export type ReadFailureKind = 'unreachable' | 'refused' | 'malformed';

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

export interface SiteReadsState {
  agents: ReadSnapshot<SiteAgentsReport>;
  decisions: ReadSnapshot<SiteDecisionsReport>;
  /** Set when the latest read of either kind could not reach Tower: said once, not per read. */
  unreachable: ReadFailure | null;
}

export interface PageVisibility {
  visible(): boolean;
  subscribe(listener: () => void): () => void;
}

export interface SiteTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SiteReadsDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The pane's key header. */
  authHeaders: () => Record<string, string>;
  /** The Tower page's base, ending in `/`; default `./`. */
  baseUrl?: string;
  now?: () => number;
  timers?: SiteTimers;
  /** Default: `document.visibilityState`. */
  visibility?: PageVisibility;
}

export interface SiteReads {
  getState(): SiteReadsState;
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
  readAgentsAgain(): Promise<ReadSnapshot<SiteAgentsReport>>;
  /** Whether a tab showing the open decisions (Overview or Decisions) is shown: the decisions read runs only while one is and the page is visible. */
  setSiteShown(shown: boolean): void;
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

const globalTimers: SiteTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

type ReadResult<T> = { ok: true; data: T } | { ok: false; kind: ReadFailureKind; reason: string };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createSiteReads(deps: SiteReadsDeps): SiteReads {
  const base = deps.baseUrl ?? './';
  if (!base.endsWith('/')) throw new Error(`The Site reads' base URL must end in "/": ${JSON.stringify(base)}`);
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? globalTimers;
  const visibility = deps.visibility ?? documentVisibility;

  let state: SiteReadsState = { agents: EMPTY, decisions: EMPTY, unreachable: null };
  const listeners = new Set<() => void>();
  let running = false;
  let siteShown = false;
  let unsubscribeVisibility: (() => void) | null = null;

  function setState(next: SiteReadsState) {
    state = next;
    for (const listener of listeners) listener();
  }

  /** The reads on their way, aborted by `stop` (their answers would be dropped in any case). */
  const inFlight = new Set<AbortController>();

  async function read<T>(
    path: string,
    isValid: (body: unknown) => body is T,
    controller = new AbortController(),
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

  function applyResult<K extends 'agents' | 'decisions'>(which: K, result: ReadResult<SiteReadsState[K]['data'] & object>) {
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
  let agentsWaiters: Array<{ after: number; resolve: (snapshot: ReadSnapshot<SiteAgentsReport>) => void; reject: (err: Error) => void }> = [];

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
    const result = await read('api/site/agents', isSiteAgentsReport);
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

  // --- Decisions ------------------------------------------------------------

  let decisionsGeneration = 0;
  /** The decisions read on its way, if any: one at a time. */
  let decisionsRead: AbortController | null = null;
  let decisionsWanted = false;
  let decisionsTimer: unknown = null;

  const decisionsActive = () => running && siteShown && visibility.visible();

  function clearDecisionsTimer() {
    if (decisionsTimer === null) return;
    timers.clearTimeout(decisionsTimer);
    decisionsTimer = null;
  }

  function pumpDecisions() {
    if (!decisionsActive() || decisionsRead !== null || decisionsTimer !== null || !decisionsWanted) return;
    void readDecisions();
  }

  async function readDecisions() {
    decisionsWanted = false;
    const controller = new AbortController();
    decisionsRead = controller;
    const generation = decisionsGeneration;
    const result = await read('api/site/decisions', isSiteDecisionsReport, controller);
    if (decisionsRead === controller) decisionsRead = null;
    if (generation === decisionsGeneration) {
      applyResult('decisions', result);
      if (decisionsActive() && !decisionsWanted) {
        decisionsTimer = timers.setTimeout(() => {
          decisionsTimer = null;
          decisionsWanted = true;
          pumpDecisions();
        }, DECISIONS_POLL_MS);
      }
    }
    pumpDecisions();
  }

  /** Shown and visible again: read at once; hidden: stop polling (an answer on its way still lands). */
  function decisionsActivityChanged() {
    if (decisionsActive()) {
      clearDecisionsTimer();
      decisionsWanted = true;
      pumpDecisions();
    } else {
      clearDecisionsTimer();
    }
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
      unsubscribeVisibility = visibility.subscribe(decisionsActivityChanged);
      agentsWanted = true;
      pumpAgents();
      decisionsActivityChanged();
    },
    stop() {
      if (!running) return;
      running = false;
      agentsGeneration++;
      decisionsGeneration++;
      for (const handle of [agentsTimer, agentsBackstop, decisionsTimer]) {
        if (handle !== null) timers.clearTimeout(handle);
      }
      agentsTimer = null;
      agentsBackstop = null;
      decisionsTimer = null;
      agentsWanted = false;
      decisionsWanted = false;
      unsubscribeVisibility?.();
      unsubscribeVisibility = null;
      for (const controller of inFlight) controller.abort();
      const waiters = agentsWaiters;
      agentsWaiters = [];
      for (const waiter of waiters) waiter.reject(new Error("The Site view stopped reading the site's agents"));
    },
    nudge() {
      agentsWanted = true;
      pumpAgents();
    },
    readAgentsAgain() {
      if (!running) return Promise.reject(new Error("The Site view is not reading the site's agents"));
      return new Promise((resolve, reject) => {
        agentsWaiters.push({ after: agentsBegun, resolve, reject });
        agentsWanted = true;
        pumpAgents();
      });
    },
    setSiteShown(shown) {
      if (shown === siteShown) return;
      siteShown = shown;
      decisionsActivityChanged();
    },
    decisionsChanged() {
      decisionsGeneration++;
      clearDecisionsTimer();
      // A read on its way began before the ruling: abort it (its answer would be dropped anyway) so
      // the read after the ruling starts now, not when the old one answers or times out.
      decisionsRead?.abort();
      decisionsRead = null;
      decisionsWanted = true;
      pumpDecisions();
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
 * The line for a read's problem: "Could not read the site's agents: <why>", or, over the last good
 * data, "As read at 14:02; the latest read failed: <why>". `subject` names what was read ("the
 * site's agents", "the open decisions"); `formatTime` words the time (the page's locale).
 */
export function readProblemText(subject: string, problem: ReadProblem, formatTime: (epochMs: number) => string): string {
  if (problem.kind === 'first-failed') return `Could not read ${subject}: ${problem.reason}`;
  return `As read at ${formatTime(problem.readAt)}; the latest read failed: ${problem.reason}`;
}
