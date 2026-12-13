/**
 * The Machine Manager's reported turn state (Spec 2245), in machine scope.
 *
 * The Machine Manager belongs to no workspace (Spec 2041), so its lifecycle reports never go into
 * Tower's workspace store (`agentStateStore`). They go into an `AgentStateStore` instance of its
 * own, held here, which no workspace reader is given: the overview, the attention broadcast, the
 * liveness sweep and the workspace conversation view never see it. Only the Machine Manager's own
 * conversation pieces (its stream, its live cards, its interrupt watch) read it.
 *
 * Runs do not mix. Each launch of the Machine Manager (a start, a reconnect, a relaunch of its
 * harness by its shellper) begins a run with its start time, and its stop or end ends it. Both
 * empty the store. A report is applied only while there is a run, and only when its hook time is
 * not before the run's start, so a late report from an ended run cannot set the new run's state.
 * Within a run the store's own ordering holds: a new session (a `/clear`) with a newer hook time
 * supersedes.
 *
 * Memory only, as the workspace store is (Spec 1595 owner ruling).
 */

import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import { AGENT_STATE_CHANGED, AgentStateStore, type AgentStateChange, type ApplyOutcome } from './store.js';

/**
 * The Machine Manager's key in the machine-scope store, used for both parts of the store's key (its
 * workspace part and its agent id). It is not a path and names no workspace. It never leaves the
 * machine-scope instances: the store that holds it is given to no workspace reader, and nothing
 * serves it.
 */
export const MACHINE_SCOPE_KEY = 'machine-manager';

/**
 * What applying a Machine Manager report did: the store's own outcome, `no-run` (no Machine
 * Manager run is current, so Tower does not know the agent), or `previous-run` (its hook time is
 * before the current run's start; ignored).
 */
export type MachineApplyOutcome = ApplyOutcome | 'no-run' | 'previous-run';

export class MachineManagerAgentState {
  /** The machine-scope store: at most the Machine Manager, under {@link MACHINE_SCOPE_KEY}. */
  readonly store: AgentStateStore;
  private runStartedAt: number | null = null;

  /**
   * `now` is read at each report. Its default calls `Date.now()` each time rather than holding the
   * `Date.now` of the moment the holder is made: Tower makes it lazily, on first use.
   */
  constructor(now: () => number = () => Date.now()) {
    this.store = new AgentStateStore(now);
  }

  /** The current run's start (epoch ms), or null while there is no run. */
  get runStart(): number | null {
    return this.runStartedAt;
  }

  /** A launch of the Machine Manager begins a run at `at` (epoch ms): the store is emptied. */
  beginRun(at: number): void {
    this.runStartedAt = at;
    this.empty();
  }

  /** The Machine Manager stopped or ended: no run, and the store is emptied. */
  endRun(): void {
    this.runStartedAt = null;
    this.empty();
  }

  /** Apply one validated `machine-manager` report. */
  apply(event: AgentLifecycleEvent): MachineApplyOutcome {
    if (this.runStartedAt === null) return 'no-run';
    if (event.at < this.runStartedAt) return 'previous-run';
    return this.store.apply(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY, event);
  }

  /**
   * Forget the stored state and say so on the machine store. `drop` raises nothing itself; without
   * this change an open view of the Machine Manager would go on showing the ended run's state (its
   * terminal stays the same across a relaunch) until the new run's first report.
   */
  private empty(): void {
    this.store.drop(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY);
    const change: AgentStateChange = { workspacePath: MACHINE_SCOPE_KEY, agentId: MACHINE_SCOPE_KEY, timestampOnly: false };
    this.store.emit(AGENT_STATE_CHANGED, change);
  }
}

let instance: MachineManagerAgentState | null = null;

/** Tower's one machine-scope holder, made on first use. */
export function machineManagerAgentState(): MachineManagerAgentState {
  instance ??= new MachineManagerAgentState();
  return instance;
}
