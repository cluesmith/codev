/**
 * Agent attention state (Spec 1595): wire shapes only.
 *
 * Each spawned agent whose harness supports lifecycle signals reports its own
 * activity to Tower; Tower fuses that with porch's `blocked` and its own
 * process-liveness knowledge and serves one `ServedAgentState` per agent on the
 * overview. Nothing here computes anything: the projection is codev-core
 * (`@cluesmith/codev-core/agent-state`), the `working` staleness rule and the
 * waiting predicate are codev-sdk (`builder-helpers`).
 */

/** The served state of an agent. */
export type AgentState = 'working' | 'needs-input' | 'idle' | 'blocked' | 'dead';

/** The subset of `AgentState` an agent can report about itself. */
export type AgentActivity = 'working' | 'needs-input' | 'idle';

/**
 * What a `needs-input` agent is waiting on.
 *
 * Limits: `tool` at most 64 characters; `summary` at most 200 characters, one
 * line, control characters removed. `summary` is plain text built by the
 * reporter from the tool's primary argument (a command or a file path). Every
 * surface renders it as text, never as markup. It is held only for the current
 * needs-input episode and cleared when the activity changes.
 */
export interface NeedsInputDetail {
  /**
   * `dialog` is Tower's own, never reported by an agent (Issue #2146): the agent's screen shows a
   * dialog or first-run screen only a person answers, and `summary` is its words. With the `screen`
   * `no-input-box` it claims no dialog (Issue #2214).
   */
  kind: 'permission' | 'question' | 'other' | 'dialog';
  tool?: string;
  summary?: string;
  /**
   * Issue #2191: for a `dialog`, the id of the screen Tower recognised. The id is a gate detail
   * from the fixed set the sdk words (`dialog:account`, `dialog`, `first-run:folder-trust`, …,
   * `sign-in`), or `no-input-box` (Issue #2214): a screen Tower has found no input box on for a
   * while. Tower's own, like `dialog`, and never reported by an agent. It is what a read from
   * another Tower carries in place of the words.
   */
  screen?: string;
}

/**
 * The served state row, carried as `agentState` on `OverviewBuilder` and
 * `ArchitectState`. Optional and nullable there: absent and `null` both mean
 * unknown, and consumers fall back to the PTY-silence rule.
 */
export interface ServedAgentState {
  state: AgentState;
  /** ISO time the served `state` began. */
  since: string;
  /** `harness`: `state` came from a lifecycle report. `tower`: from porch or liveness. */
  source: 'harness' | 'tower';
  /** Whether the agent process is alive; `null` when Tower could not determine it. */
  alive: boolean | null;
  /** The latest accepted reported activity, or `null` when none has been reported. */
  activity: AgentActivity | null;
  /**
   * ISO hook time of the latest report applied to the served fields, or `null`. A claim-less turn end repeated while `backgroundWork` is held, or a background subagent's tool call (Issue #2336), advances ordering only and does not move it.
   *
   * Freshness (Issue #2036): a report that moves only this field (a tool call while already `working`)
   * is broadcast on a slow lane, so a client that refetches on `overview-changed` sees it refreshed
   * within about 30 s (Tower's `AGENT_STATE_TIMESTAMP_BROADCAST_MS`); every change of state is
   * broadcast within about half a second. Read it as "last seen active", not as a live clock.
   */
  activityAt: string | null;
  /**
   * True when the agent ended its turn with its own background work still running. A detail beside the
   * state, never the state (Issue #2336): the turn is over, so `state` is `idle`, or `needs-input` when
   * that work asks something. Tower before #2336 served `working` for it.
   */
  backgroundWork: boolean;
  /**
   * Present while `activity` is `needs-input`, and while Tower reads a dialog on the agent's screen
   * (Issue #2146: `state` is then `needs-input` and the detail's `kind` is `dialog`, whatever was reported).
   */
  needsInput?: NeedsInputDetail;
}

/** The five harness-neutral lifecycle event names. No harness hook name crosses the wire. */
export type AgentLifecycleEventName =
  | 'session-started'
  | 'turn-started'
  | 'tool-activity'
  | 'needs-input'
  | 'turn-ended';

/**
 * A workspace agent's launch identity: a builder by its worktree, an architect by its workspace and
 * name. Tower resolves these through the workspace registry.
 */
export type WorkspaceLaunchIdentity =
  | { kind: 'builder'; worktreePath: string }
  | { kind: 'architect'; workspacePath: string; name: string };

/**
 * Who the reporting agent is: copied verbatim from the launch environment
 * (`CODEV_BUILDER_WORKTREE`; or `CODEV_ARCHITECT_WORKSPACE` and
 * `CODEV_ARCHITECT_NAME`; or `CODEV_MACHINE_MANAGER=1`), never derived from the
 * reporter's working directory. Tower normalizes the paths and resolves the
 * identity to its own canonical agent id; the raw identity is never served.
 *
 * `machine-manager` (Spec 2245) names the machine's one Machine Manager, which
 * belongs to no workspace: it carries no other key, and Tower applies its reports
 * to a machine-scope store of their own, never to a workspace's.
 *
 * Limits: paths at most 4096 characters, `name` at most 128.
 */
export type AgentLaunchIdentity =
  | WorkspaceLaunchIdentity
  | { kind: 'machine-manager' };

/**
 * A lifecycle report, posted by an agent's reporter to Tower's ingestion route.
 *
 * Limits: `sessionId` at most 128 characters; the request body at most 8 KB.
 */
export interface AgentLifecycleEvent {
  agent: AgentLaunchIdentity;
  /** The harness's own session id, used to order reports across context resets. */
  sessionId: string;
  event: AgentLifecycleEventName;
  /** Epoch milliseconds when the hook ran. */
  at: number;
  needsInput?: NeedsInputDetail;
  backgroundWork?: boolean;
  /**
   * Issue #2336: true on a `tool-activity` that is a subagent's tool call, not the agent's own; never on
   * another event. A subagent left running in the background goes on calling tools after the turn
   * ended, and none of those calls starts a turn.
   */
  subagent?: true;
  /**
   * Spec 2136 (R3.1): where the harness writes the session's record (Claude Code's
   * `transcript_path`), on any event (Issue #2274: Tower refuses a report whose session it shows is
   * not the named agent's). An absolute path of at most 4096 characters; Tower uses it only after
   * checking it lies inside the harness's own directory.
   */
  record?: string;
}
