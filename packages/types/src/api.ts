import type { ServedAgentState } from './agent-state.js';
import type { PeerCloudLimits, PeerListedSwitchState, PeerOutcome, PeerQueryWhat, PeerReadName, PeerRequestKind } from './peer-wire.js';
import type { PeerReadResult } from './peer-reads.js';
import type { MachineManagerState } from './machine-manager.js';
import type { StuckTerminal } from './stuck.js';
import type { WorkspaceCopyOf } from './workspace-copy.js';

/**
 * Tower API response shapes.
 *
 * These types are shared between the server (packages/codev),
 * the browser dashboard (packages/codev/dashboard), and the
 * VS Code extension (packages/codev-vscode).
 */

/**
 * The largest request body Tower reads, in bytes: past it, the request is dropped
 * unanswered. A literal, so the SDK's mirror of it is checked against this.
 */
export const MAX_REQUEST_BODY_BYTES = 1_048_576;

// --- Dashboard State (GET /workspace/:path/api/state) ---

/**
 * Spec 2178 (R7): what an agent was started on, as Tower serves it with each architect and builder.
 * Only the profile's name and its harness, never its command (R9).
 *
 * | Agent | `profile` | `harness` | `launchUnreadable` |
 * |---|---|---|---|
 * | Unrecorded (an older row or worktree, R6) | null | null | absent or null |
 * | `default` naming a harness | `default` | its name | absent or null |
 * | `default` naming none | `default` | null | absent or null |
 * | A profile or a one-off | its name, or `one-off` | its name | absent or null |
 * | A record that could not be read | null | null | why |
 *
 * All three absent: a Tower that predates them. A reader tells an unreadable record from an
 * unrecorded agent by `launchUnreadable`, never by `profile` alone.
 */
export interface AgentLaunchFields {
  /** The profile it was started on: `default`, `one-off` or a profile's name; null when unrecorded or unreadable. */
  profile?: string | null;
  /** The harness that drives it; null when unrecorded or unreadable, or for a `default` whose command names none. */
  harness?: string | null;
  /** Why its launch record could not be read; absent or null when it was read (or there is none). */
  launchUnreadable?: string | null;
}

export interface ArchitectState extends AgentLaunchFields {
  /**
   * The architect's stable name (Spec 755). For single-architect workspaces this is
   * `'main'`. For sibling-architect workspaces, additional architects are
   * `'architect-2'`, `'architect-3'`, or whatever custom name was supplied via
   * `afx workspace add-architect --name <name>`.
   */
  name: string;
  port: number;
  pid: number;
  terminalId?: string;
  persistent?: boolean;
  /**
   * Spec 1595: the architect's served attention state. Optional and nullable:
   * absent and `null` both mean unknown.
   */
  agentState?: ServedAgentState | null;
  /**
   * Spec 1595: wall-clock ISO time of the architect session's last PTY output,
   * for the sdk's `working` staleness rule. Optional and nullable like
   * `OverviewBuilder.lastDataAt`'s `null`.
   */
  lastDataAt?: string | null;
  /**
   * Spec 2136 (R2.1): the harness Tower identifies this agent as running (`claude`, `codex` or
   * `agy`; `null` when it identifies none or cannot identify it now), by the mailbox's own
   * identification. Served whether the conversation view's setting is on or off (R2.4: with it off,
   * "Turn on" is offered only on Claude Code tabs).
   *
   * That is `/api/state`'s. On the overview's architects it is `AgentLaunchFields.harness`, the one
   * the launch record names (Spec 2178, R7).
   */
  harness?: string | null;
  /**
   * Spec 2178 (R7): the harness the launch record names, on `/api/state` only, where `harness` is the
   * identified one. The two differ for a custom harness, which Tower cannot identify.
   */
  launchHarness?: string | null;
}

export interface Builder {
  id: string;
  name: string;
  port: number;
  pid: number;
  status: string;
  phase: string;
  worktree: string;
  branch: string;
  type: string;
  projectId?: string;
  terminalId?: string;
  persistent?: boolean;
  /**
   * Spec 755 / Spec 786: the architect that spawned this builder, if any.
   * `null` for builders spawned outside of an architect context; the
   * architect's name (`'main'` or a sibling name) otherwise. Surfaced to the
   * dashboard so the remove-architect confirmation modal (Phase 4) can show
   * users which builders are affected before they confirm the removal.
   */
  spawnedByArchitect?: string | null;
  /** Spec 2136 (R2.1): as `ArchitectState.harness`. */
  harness?: string | null;
}

export interface UtilTerminal {
  id: string;
  name: string;
  port: number;
  pid: number;
  terminalId?: string;
  persistent?: boolean;
  lastDataAt?: number;
}

export interface Annotation {
  id: string;
  file: string;
  port: number;
  pid: number;
  /**
   * Optional parent reference. The Tower `/api/state` handler does not populate
   * this; the field is reserved for richer client-driven annotation flows that
   * may emerge later. Treat as informational only.
   */
  parent?: { type: string; id?: string };
}

export interface DashboardState {
  /**
   * Backward-compatible scalar pointer to the dashboard's "default" architect.
   * Populated as the architect named `'main'` if present, else the first
   * registered architect. Consumers that only need one architect (e.g. older
   * VSCode-extension builds) should read this field.
   */
  architect: ArchitectState | null;
  /**
   * Full collection of registered architects (Spec 761). The entry whose
   * `name === 'main'` is always at index 0 when present; remaining entries
   * follow insertion order from Tower's internal map. Empty array means no
   * architect is registered. Consumers that need to surface all architects
   * (e.g. the dashboard tab strip) should read this field.
   */
  architects: ArchitectState[];
  builders: Builder[];
  utils: UtilTerminal[];
  annotations: Annotation[];
  workspaceName?: string;
  version?: string;
  /** #2322: the commit the running Tower was built from, in words (`MachineStatus.codevCommit`). */
  commit?: string;
  hostname?: string;
  /** Issue #2156: always false for a workspace that is not running; its files are not read. */
  teamEnabled?: boolean;
  /**
   * Spec 1819: true when the workspace's decisions file (config
   * `dashboard.decisionsFile`, default `codev/state/pending-decisions.md`)
   * exists inside the workspace. Controls the Decisions tab's visibility.
   * Issue #2156: always false for a workspace that is not running; its config is not loaded.
   */
  decisionsEnabled?: boolean;
  /**
   * #2155: the version of the decisions routes this Tower serves ({@link DECISIONS_API}). Absent
   * from a Tower that predates it.
   */
  decisionsApi?: number;
  /**
   * Spec 2104 (C1): the original this workspace is a copy of, until `afx workspace cutover`;
   * null for a workspace that is not a copy. Absent from a Tower that predates it.
   */
  copyOf?: WorkspaceCopyOf | null;
}

// --- Session process not seen to end (Issue #2176) ---

/**
 * A terminal Tower stopped whose session process (its shellper) was still running after the
 * kill: `afx workspace stop` (`sessionProcessesNotEnded` on the deactivate response) and
 * `DELETE /api/terminals/:id` (the 200 body; 204 when it ended) report it instead of success.
 */
export interface SessionProcessNotEnded {
  terminalId: string;
  /** The shellper's pid. */
  pid: number;
  /** Set by `afx workspace stop`, which knows each terminal's role. */
  kind?: 'architect' | 'builder' | 'shell';
  /** The architect's name, or the builder's or shell's id; set with `kind`. */
  name?: string;
}

// --- Terminal Entry (returned by tower routes) ---

/** Spec 2178 (R7): an `architect` entry also carries its launch fields (`AgentLaunchFields`). */
export interface TerminalEntry extends AgentLaunchFields {
  type: 'architect' | 'builder' | 'shell' | 'file';
  id: string;
  label: string;
  url: string;
  active: boolean;
  /**
   * Spec 786 Phase 5: when `type === 'architect'`, the architect's stable
   * name (`'main'` or a sibling). Allows consumers to enumerate architects
   * without parsing the tab id.
   */
  architectName?: string;
  /**
   * Spec 786 Phase 5: live PID from Tower's in-memory PtySession (architect
   * entries only; not persisted in `state.db`).
   */
  pid?: number;
  /**
   * Spec 786 Phase 5: port assigned to the terminal, if any.
   */
  port?: number;
  /**
   * Spec 786 Phase 5: the underlying PtySession id. For architects, the
   * `id` field carries the tab identifier (Spec 761 deep-link convention);
   * this field exposes the actual session id for terminal-attach correlation.
   */
  terminalId?: string;
}

// --- Overview (GET /api/overview) ---

/**
 * A single plan sub-phase as surfaced in the overview payload. `status` is a
 * free-form string (not the narrower porch `PlanPhaseStatus` union) because the
 * overview parser reads it verbatim out of `status.yaml`. Named shape so both
 * the server and `OverviewBuilder.planPhases` reference one declaration.
 */
export interface PlanPhase {
  id: string;
  title: string;
  status: string;
}

/** Spec 2178 (R7): each builder carries its launch fields (`AgentLaunchFields`), read from its worktree. */
export interface OverviewBuilder extends AgentLaunchFields {
  id: string;
  issueId: string | null;
  issueTitle: string | null;
  /**
   * Display phase. Collapsed: prefers the active plan sub-phase id
   * (`current_plan_phase`, e.g. `phase_5`) over the protocol phase, so the
   * dashboard can match it against `planPhases` to render sub-phase progress
   * (`(1/4)`). NOT the coarse protocol phase — read `protocolPhase` for that.
   */
  phase: string;
  /**
   * Coarse *protocol* phase — `plan` / `implement` / `review` (and `specify` /
   * `verify` for SPIR/ASPIR). The raw `phase:` from `status.yaml`, before the
   * `phase` field's sub-phase collapse. Surfaces the high-level phase for
   * at-a-glance UIs (the VSCode builders-tree row prefix, #810) without leaking
   * free-form plan sub-phase ids like `phase_0_rebase_onto_ci`. Empty string
   * when no live status exists.
   */
  protocolPhase: string;
  mode: 'strict' | 'soft';
  gates: Record<string, string>;
  worktreePath: string;
  /**
   * Canonical role identifier (e.g. `builder-pir-1423`) derived from the
   * worktree basename. Stable across requests for a given builder while
   * its worktree exists, and the key by which Tower's runtime terminal
   * registry indexes the live session. `null` for soft-mode builders
   * whose worktree name doesn't match a known protocol pattern.
   */
  roleId: string | null;
  protocol: string;
  planPhases: PlanPhase[];
  /**
   * A figure computed from the phase, 0–100. Kept for the wire formats older clients read; no
   * surface shows it to a person (Spec 2458). The builder's own figure is `estimate`.
   */
  progress: number;
  /**
   * Spec 2458: the builder's own estimate of how far along it is (0, 10, … 100), as it last set it
   * with `porch progress`; not the computed `progress`, and not a measurement. `null` when it has
   * said nothing, and for a builder with no porch project. Tower always sends it; a client treats
   * an absent field (an older Tower) as `null`.
   */
  estimate?: number | null;
  /** Human-readable label for the gate the builder is blocked on (e.g. "plan review"). */
  blocked: string | null;
  /**
   * Canonical gate name (e.g. "plan-approval") for the gate the builder is
   * blocked on. Use this when calling `porch approve` — `blocked` is a
   * display label and won't match porch's gate keys.
   *
   * Spec 1229 (contract 2): a pending, requested gate is not blocking when the forge says its PR
   * closed, or merged and the gate ended with the merge; `blocked`, `blockedGate`,
   * `blockedSince` and `prReady` all derive from that one read.
   */
  blockedGate: string | null;
  blockedSince: string | null;
  startedAt: string | null;
  idleMs: number;
  /**
   * Wall-clock ISO timestamp of the last DATA frame Tower received from
   * this builder's shellper, or `null` when no live session exists.
   * Clients use it to flag builders that have been silent for a threshold
   * — likely waiting for non-gate human input. Distinct from `idleMs`,
   * which sums time spent at formal porch gates.
   */
  lastDataAt: string | null;
  /**
   * Spec 1595: the builder's served attention state (working / needs-input /
   * idle / blocked / dead). Optional and nullable: absent and `null` both mean
   * unknown, and consumers fall back to the `lastDataAt` silence rule.
   */
  agentState?: ServedAgentState | null;
  /**
   * Name of the architect that spawned this builder (Spec 755 / 823). `null` for
   * legacy rows from before #755, for builders whose worktree doesn't have a
   * matching row in `state.db.builders`, or when state.db is unavailable. Used
   * by the dashboard to render an inline attribution tag when the workspace
   * hosts more than one architect.
   */
  spawnedByArchitect: string | null;
  /**
   * Single `area/*` value for this builder's issue, projected via
   * `parseArea` (first-alphabetical wins; `'Uncategorized'` when the
   * builder has no issue or the issue has no `area/*` labels).
   * Required-with-default — never `undefined`. Consumed by the
   * builders-tree grouping in #818 and the equivalent dashboard view.
   */
  area: string;
  /**
   * Canonical "PR is waiting on a human reviewer" signal. Gate-authoritative
   * (#927): true exactly when the builder's `pr` gate is genuinely pending
   * (`status: pending` + `requested_at`). Porch requests the `pr` gate after
   * the PR phase / CMAP for EVERY bundled PR-producing protocol (BUGFIX, AIR,
   * SPIR, ASPIR, PIR — #887 gave BUGFIX a `pr` gate), so the pending `pr` gate
   * is the uniform post-CMAP signal.
   *
   * Consumers gate on this single boolean instead of deriving from the
   * protocol-specific gate shape. (Earlier revisions read `pr_ready_for_human`
   * plus a `bugfix && phase === 'verified'` fallback; #927 dropped both in
   * favor of reading the `pr` gate directly — the field is coincident with the
   * gate, and the gate read avoids the sticky-`false` rollback hazard.)
   */
  prReady: boolean;
  /**
   * Spec 2045: the builder's latest PR, the LAST entry of `status.yaml`'s `pr_history`. Optional and
   * additive: absent or `null` when there is no PR history or its last entry has no number.
   *
   * Spec 1229 (contract 3): `merged` is what the forge says (`state === 'merged'`), read rather than
   * taken from `pr_history`. Only when the forge's state is not known (`state` absent or
   * `not checked`) does it fall back to an older porch's `--merged` record in that entry.
   */
  pr?: {
    number: number;
    merged: boolean;
    /**
     * Spec 1229: the PR's state as the forge reported it to Tower: from the open-PR or
     * recently-merged list Tower already holds, else one `pr-view`. `not checked` is a read that
     * failed or answered nothing usable, with `reason`. Absent when no read was consulted (a
     * reader that holds none, such as the machine read on a cold cache).
     */
    state?: 'open' | 'merged' | 'closed' | 'not checked';
    /** Spec 1229: why the state is `not checked`; present only then. */
    reason?: string;
  } | null;
  /**
   * Spec 1229: the PR-state words beside the builder's gate. With a gate still waiting: `PR state
   * not checked: <reason>` when its PR's read failed, else null. With no gate waiting because a
   * merge or close ended it: `PR #N merged` / `PR #N closed`. Absent (an older Tower, or a builder
   * with no porch file) and `null` both mean none.
   */
  gatePrNote?: string | null;
  /**
   * Spec 1229: the PR the builder's `pr` gate decides: the gate's recorded `pr`, else the last
   * `pr_history` entry (the PR that gate is, or will be, asked for); null when there is neither.
   * Absent from an older Tower, which does not judge gates by their PR.
   */
  prGatePr?: number | null;
  /**
   * Spec 1313: count of currently-held mailbox rows addressed to THIS builder (its
   * `roleId`). Optional — `undefined` (or absent) means none held, so existing
   * consumers/producers need no change. Count only, never message bodies.
   */
  heldCount?: number;
}

export interface OverviewPR {
  id: string;
  title: string;
  url: string;
  reviewStatus: string;
  linkedIssue: string | null;
  createdAt: string;
  author?: string;
  /**
   * Logins of users requested as reviewers, flowed through from the `pr-list`
   * forge concept. Consumed by the VSCode PR sidebar to sort PRs awaiting the
   * current user's review above unrelated ones. Empty array when the forge
   * exposes no review-request list.
   */
  reviewRequests: string[];
  /** Whether the PR is a draft. Drives the draft badge in the VSCode PR sidebar. */
  isDraft: boolean;
}

export interface OverviewBacklogItem {
  id: string;
  title: string;
  url: string;
  type: string;
  priority: string;
  /**
   * Single `area/*` value for this issue, projected via `parseArea`
   * (first-alphabetical wins; `'Uncategorized'` when the issue has no
   * `area/*` labels). Required-with-default — never `undefined`. Consumed
   * by the backlog grouping in #811 and the equivalent vscode view.
   */
  area: string;
  hasSpec: boolean;
  hasPlan: boolean;
  hasReview: boolean;
  hasBuilder: boolean;
  /** ISO 8601 creation time; absent when the forge cannot supply it (Jira, #1740). */
  createdAt?: string;
  author?: string;
  assignees?: string[];
  specPath?: string;
  planPath?: string;
  reviewPath?: string;
}

export interface OverviewRecentlyClosed {
  id: string;
  title: string;
  url: string;
  type: string;
  closedAt: string;
  prUrl?: string;
  specPath?: string;
  planPath?: string;
  reviewPath?: string;
}

/**
 * Spec 2178: an architect on record that is not running because it has yet to start on the launch
 * it was given: it is held until its harness signs in, or waits for `afx workspace start`.
 */
export interface ArchitectNotStarted {
  /** The architect's name (`main`, `review`, …). */
  name: string;
  /** For a person: `held until codex is signed in, on profile codex`. */
  words: string;
}

/** The shape of a workspace's issue ids: bare numbers, or tracker keys like `ENG-123`. */
export type IssueIdKind = 'number' | 'key';

export interface OverviewData {
  builders: OverviewBuilder[];
  pendingPRs: OverviewPR[];
  backlog: OverviewBacklogItem[];
  recentlyClosed: OverviewRecentlyClosed[];
  /**
   * The workspace's architects with a live session (Issue 1104), main-first.
   * Carries the same `ArchitectState[]` shape `DashboardState.architects`
   * exposes, built by the shared `liveArchitects` helper from the live terminal
   * sessions, so the overview payload and the dashboard-state payload never
   * drift. Only architects with a live session are listed (stale registrations
   * are skipped). `[]` when the workspace has no architects or none are live —
   * never `undefined`, so consumers don't branch. Lets the VSCode Agents tree
   * render its architect tier and the architect-attribution badge straight off
   * the overview cache without a second fetch.
   */
  architects: ArchitectState[];
  /** Spec 2178: its architects that have yet to start, none of them in `architects`. Absent when there are none. */
  architectsNotStarted?: ArchitectNotStarted[];
  /**
   * Spec 1313: count of currently-*held* mailbox rows across this workspace (all
   * recipient agents — builders and architects). Drives the dashboard/VSCode
   * held-count indicator. Count only, never message bodies. 0 when nothing is held.
   *
   * Issue 1450: this counts ELIGIBLE held rows only — a pre-due `--delay` send is
   * excluded (`heldSummaryForWorkspace`). `GET /api/inbox` lists ALL held rows,
   * pre-due ones included, so this number is a LOWER BOUND on that list's length.
   * See `HeldMessage` for the full explanation; any surface showing both must
   * render the difference rather than assume they agree.
   */
  heldCount: number;
  /**
   * Spec 1313: true when at least one held row in this workspace has crossed the
   * escalation age — puts the indicator into its attention state. Visibility only;
   * escalation never triggers delivery.
   */
  mailboxEscalated: boolean;
  /**
   * Spec 2104 (F1): the render gate's detail on each agent's newest counted held row, keyed by
   * the agent's address name lowercased (a builder's `roleId`, an architect's name). Only agents
   * whose newest row carries a detail are listed. A detail naming a harness first-run screen
   * (`first-run:folder-trust`, …, `sign-in`) is worded by the sdk's `firstRunWords`. Metadata
   * only, never bodies. Absent from a Tower older than Spec 2104: read it as `{}`.
   */
  heldDetails?: Record<string, string>;
  /**
   * Issue #2189: why each agent's mail is held, keyed as `heldDetails` is. One entry per agent
   * with counted held mail. Metadata only, never bodies. Absent from a Tower older than #2189:
   * read it as unknown, not as `{}`.
   */
  heldReasons?: Record<string, HeldAgentReason>;
  /**
   * Spec 1967: mail from another Tower held for release for recipients in this workspace. It
   * waits for a human's `afx inbox release`, not for an agent, so it is not part of `heldCount`.
   * Count only, never bodies. Absent from a Tower older than Spec 1967: read it as 0.
   */
  heldForReleaseCount?: number;
  /**
   * Spec 1967: messages sent from this workspace to another Tower that wait on this Tower for
   * that Tower (the sending Tower's outbox, by sending workspace). They wait for a route, not for
   * an agent, so they are not part of `heldCount`. Absent from a Tower older than Spec 1967: read
   * it as 0.
   */
  waitingForPeerCount?: number;
  /**
   * Issue 1410: per-builder count of pending review-comments (the queued
   * feedback in each builder's `.codev/pending-comments.json`), keyed by
   * `OverviewBuilder.id`. A **map, never a scalar total** — the Stream Deck
   * badge reads its selected builder's count, and #1049's future Attention
   * rollup consumes the same field. A builder absent from the map has none
   * (read as 0); `{}` when nothing is queued anywhere — never `undefined`, so
   * consumers don't branch.
   */
  queuedFeedback: Record<string, number>;
  /**
   * Issue 1410: the workspace's current review-feedback delivery mode, projected
   * from the VSCode `codev.diffCodelensMode` setting (`forward` → `'forward'`,
   * `comment` → `'queue'`). `'forward'` = a review chunk is sent to the builder
   * immediately; `'queue'` = it accumulates in the pending-comments queue until
   * flushed. Lets the deck name the live semantic on the dial touchscreen
   * (`Files · send` vs `Files · queue`) instead of inferring it. Defaults to
   * `'forward'` (the setting's own default) when unreadable.
   */
  feedbackMode: 'forward' | 'queue';
  /** Auto-detected GitHub login of the current user (via the user-identity forge concept). */
  currentUser?: string;
  /**
   * Issue #1740: the shape of this workspace's issue ids, from its configured
   * forge provider: `'number'` (GitHub, GitLab, Gitea: `42`) or `'key'` (Linear,
   * Jira: `ENG-123`). Clients gate key-shaped input on it. Absent when Tower
   * cannot tell (the issue concepts are overridden by hand, or an older Tower);
   * clients then fall back to their own inference.
   */
  issueIdKind?: IssueIdKind;
  /**
   * Issue #1645: why forge-backed sections (PRs, backlog, recently closed/merged)
   * may be stale or empty. `rate-limited` = the backend's budget is exhausted and
   * Tower has suspended fetches until `forgeResetAt`; `unavailable` = at least one
   * section could not be fetched for another reason (CLI missing, offline).
   */
  forgeStatus?: 'ok' | 'rate-limited' | 'unavailable';
  /** ISO instant the rate-limit suspension lifts; present only when `forgeStatus` is `rate-limited`. */
  forgeResetAt?: string;
  errors?: { prs?: string; issues?: string };
  /**
   * Spec 2209: what waits on the owner in the workspace's Decisions file, the one count every tab
   * and the Cockpit give. Null when the file cannot be read, or whether there is one cannot be told.
   * Absent from a Tower older than Spec 2209, and for a workspace that is not running, whose file is
   * not read (Issue #2156).
   */
  attention?: OverviewAttention | null;
  /**
   * Spec 2294: how many of the workspace's terminals are stuck, the number its Attention tab lists. It
   * is no part of `attention.waiting`. Absent from an older Tower, and for a workspace that is not
   * running.
   */
  stuck?: number;
}

/** Spec 2209: a workspace's Decisions file, as the overview counts it. */
export interface OverviewAttention {
  /** Whether there is a Decisions file at the configured path. */
  hasFile: boolean;
  /**
   * What waits on the owner: its items under `## Open` with nothing written below their
   * `**Your word:**` line, of every kind, an item with a fault included, and (Spec 2269) its open
   * requests whose turn is the owner's (`waitingOn`); 0 with no file.
   */
  waiting: number;
  /**
   * Issue #2295: its open requests an architect is still answering (`waitingOn` is `architect`), which
   * `waiting` never counts: a request moves from here to `waiting` when its answer arrives. Absent with
   * no file, as the workspace then has no Attention tab, and from a Tower older than this field.
   */
  responding?: number;
}

// --- Worktree config (GET /api/worktree-config) ---

/** One row in the VSCode "Open Dev URL" workspace surface. */
export interface WorktreeDevUrl {
  label: string;
  url: string;
}

/**
 * Resolved view of the `worktree` config block with defaults applied
 * across the loadConfig layer chain (defaults / cache / global /
 * project / project-local). Always has populated fields — unset
 * scalars collapse to null, unset collections to empty arrays — so
 * consumers don't have to branch.
 */
export interface ResolvedWorktreeConfig {
  /** Glob patterns to symlink from workspace root into each worktree. `[]` when unset. */
  symlinks: string[];
  /** Shell commands to run in each worktree after creation. `[]` when unset. */
  postSpawn: string[];
  /** Command for `afx dev <builder-id>`. `null` when unset. */
  devCommand: string | null;
  /**
   * Canonical resolved list of dev URLs for the VSCode "Open Dev URL"
   * workspace surface. Always an array — `[]` when neither `devUrl`
   * nor `devUrls` is set in the user config.
   */
  devUrls: WorktreeDevUrl[];
}

// --- Activity hooks (GET /api/activity-hooks) ---

/** An abstract Codev activity the extension publishes to configured URL hooks. */
export type ActivityEvent = 'window-focus' | 'builder-active';

/**
 * One configured sink from the `activityHooks` config block: when one of `on`'s
 * events fires, the extension opens `url` (a template — `{workspace}`/`{builder}`
 * placeholders are replaced with the URL-encoded event data). `background: true`
 * delivers without foregrounding the handler app. The destination is the user's
 * (a deep link, a companion app, a webhook launcher); the extension is agnostic.
 */
export interface ActivityHook {
  on: ActivityEvent[];
  url: string;
  background?: boolean;
}

/**
 * Resolved `activityHooks`. SECURITY: hooks resolve from the **personal config
 * layers only** — `~/.codev/config.json` (global) + `.codev/config.local.json`
 * (per-engineer) — and NEVER the committed `.codev/config.json` project layer.
 * Hooks open URLs (a deep link, a companion app, a scheme handler), so sourcing
 * them from repo-committed config would be a zero-click RCE (a cloned repo could
 * ship a hook url that fires on `window-focus`). Do NOT widen this to `loadConfig`.
 * Malformed entries are dropped; `hooks` is always an array (`[]` when unset).
 */
export interface ResolvedActivityHooks {
  hooks: ActivityHook[];
}

// --- Issue view (GET /api/issue) ---

/**
 * A single issue as returned by the `issue-view` forge concept and
 * surfaced verbatim by Tower's GET /api/issue. Mirrors the server-side
 * IssueViewResult (packages/codev/src/lib/forge-contracts.ts).
 */
export interface IssueView {
  title: string;
  body: string;
  state: string;
  /**
   * The issue's **browser/web** URL (NOT an API endpoint), when the forge
   * concept supplies it. Each forge maps its own web-URL field into this:
   * GitHub `url`, GitLab `web_url`, Gitea `html_url` (Gitea's `url` is the API
   * endpoint — do not use it), Linear `url`, Jira `<site>/browse/<key>` (never
   * the REST `self` link, which names an infrastructure host). Optional so the contract stays
   * forge-neutral; consumers that open the issue in a browser degrade
   * gracefully when it's absent (e.g. a forge script that doesn't emit it).
   */
  url?: string;
  /**
   * Login/handle of the user who opened the issue, when the forge concept
   * supplies it: GitHub `author.login`, GitLab `author.username`, Gitea
   * `user.login`, Linear `creator.displayName`, Jira the creator's email
   * (falling back to display name). Optional so the contract
   * stays forge-neutral — a forge/script that omits it degrades gracefully
   * (the consumer drops the "opened by" attribution).
   */
  author?: { login: string };
  /**
   * ISO 8601 creation timestamp, when the forge concept supplies it. Optional
   * for forge-neutral degradation, same as `url`.
   */
  createdAt?: string;
  /**
   * Assignee logins/handles, when the forge concept supplies them: absent when
   * the forge doesn't expose them, empty when the issue is unassigned. Optional
   * per the forge-neutral degradation contract.
   */
  assignees?: Array<{ login: string }>;
  /**
   * Issue labels, when the forge concept supplies them: absent when the forge
   * doesn't expose labels, empty when the issue has none. Optional per the
   * forge-neutral degradation contract.
   */
  labels?: Array<{ name: string }>;
  /**
   * The issue's milestone, when set. GitHub emits a literal `null` when the
   * issue has no milestone (hence `| null`, not merely optional); consumers
   * guard on `milestone?.title`, so both absent and null render nothing.
   * Optional/nullable per the forge-neutral degradation contract.
   */
  milestone?: { title: string } | null;
  comments: Array<{
    body: string;
    createdAt: string;
    author: { login: string };
  }>;
}

// --- PR view (GET /api/pr) ---

/**
 * A single PR as returned by the `pr-view` forge concept and surfaced
 * verbatim by Tower's GET /api/pr. Mirrors the server-side PrViewResult
 * (packages/codev/src/lib/forge-contracts.ts).
 */
export interface PRView {
  title: string;
  body: string;
  state: string;
  /**
   * The PR's **browser/web** URL (NOT an API endpoint), when the forge
   * concept supplies it. Each forge maps its own web-URL field into this:
   * GitHub `url`, GitLab `web_url`, Gitea `html_url` (Gitea's `url` is the
   * API endpoint — do not use it). Optional so the contract stays
   * forge-neutral; consumers that open the PR in a browser degrade
   * gracefully when it's absent (e.g. a forge script that doesn't emit it).
   */
  url?: string;
  author: { login: string };
  baseRefName: string;
  headRefName: string;
  additions: number;
  deletions: number;
  /**
   * Full SHA of the PR's head commit as the forge sees it: GitHub `headRefOid`, GitLab `sha`,
   * Gitea `head.sha`. A forge preset that cannot supply it omits it.
   */
  headRefOid?: string;
}

// --- Issue search (GET /api/issue-search) ---

/**
 * One searchable issue row returned by Tower's GET /api/issue-search.
 * Distinct from `OverviewBacklogItem`: it carries the issue `body` (so the
 * search panel can match against it host-side) and omits the spec/plan/
 * builder enrichment the sidebar tree needs. Body lives only on this
 * on-demand search path — `OverviewBacklogItem` and `/api/overview` stay
 * body-free so the always-on overview payload doesn't grow.
 */
export interface IssueSearchItem {
  id: string;
  title: string;
  url: string;
  /** Single `area/*` value (via `parseArea`); `'Uncategorized'` when unlabeled. */
  area: string;
  author?: string;
  assignees?: string[];
  /** ISO 8601 creation time; absent when the forge cannot supply it (Jira, #1740). */
  createdAt?: string;
  /** Issue body for substring matching. `''` when the forge can't supply it. */
  body: string;
}

/**
 * Response shape of GET /api/issue-search. `currentUser` powers the
 * panel's "Me"/"Unassigned" assignee scope. `error` is set (with an empty
 * `items`) when the forge is unavailable, so the panel can show a reason
 * rather than a silent empty table.
 */
export interface IssueSearchResponse {
  items: IssueSearchItem[];
  currentUser?: string;
  error?: string;
}

// --- Team (GET /workspace/:path/api/team) ---

export interface ReviewBlockingEntry {
  direction: 'authored' | 'reviewing';
  otherName: string;
  otherGithub: string;
  pr: {
    number: number;
    title: string;
    url: string;
    createdAt: string;
  };
}

export interface TeamMemberGitHubData {
  // node arrays are capped at GitHub search `first` (20) and feed lists /
  // review-blocking; the *Count fields are the true totals (search.issueCount)
  // and must be used for any "N assigned / N open" display.
  assignedIssues: { number: number; title: string; url: string }[];
  assignedIssuesCount: number;
  openPRs: { number: number; title: string; url: string }[];
  openPRsCount: number;
  recentActivity: {
    mergedPRs: { number: number; title: string; url: string; mergedAt: string }[];
    mergedPRsCount: number;
    closedIssues: { number: number; title: string; url: string; closedAt: string }[];
    closedIssuesCount: number;
  };
  reviewBlocking: ReviewBlockingEntry[];
}

export interface TeamApiMember {
  name: string;
  github: string;
  role: string;
  filePath: string;
  github_data: TeamMemberGitHubData | null;
}

export interface TeamApiMessage {
  author: string;
  timestamp: string;
  body: string;
  channel: string;
}

export interface TeamApiResponse {
  enabled: boolean;
  members?: TeamApiMember[];
  messages?: TeamApiMessage[];
  warnings?: string[];
  githubError?: string;
}

// --- Decisions (GET/POST /workspace/:path/api/decisions…, Spec 1819) ---

/**
 * #2155: the version of the decisions routes, for a page that shows the Decisions views against a
 * Tower: the routes under a workspace's base (`api/decisions` and those below it) and
 * `GET /api/machine/decisions`. Served as `decisionsApi` on the workspace
 * state (`DashboardState`) and on `MachineDecisionsReport`. Raised only by a change a host must know
 * about (a route or field removed, or its meaning changed); a new field, route or refusal code does
 * not raise it.
 */
export const DECISIONS_API = 1;

/**
 * Spec 2269: how every request id begins. Tower makes a request's id (`request.` and 8 hex
 * characters); a dot is never in an architect's name, so no `<architect>-<n>` item id takes it, and
 * the lint refuses it in the decisions file. The views keep a copy of the literal, held to this one by
 * a test, since they import this package as types only.
 */
export const REQUEST_ID_PREFIX = 'request.';

/** Spec 2269: whether an Attention id is a request's: one that begins {@link REQUEST_ID_PREFIX}. */
export function isRequestId(id: string): boolean {
  return id.startsWith(REQUEST_ID_PREFIX);
}

/** Spec 2462: reserved for architect-owned follow-ups, including malformed ids under this prefix. */
export const FOLLOWUP_ID_PREFIX = 'followup.';

export function isFollowupId(id: string): boolean {
  return id.startsWith(FOLLOWUP_ID_PREFIX);
}

export const FOLLOWUP_TITLE_MAX = 200;
export const FOLLOWUP_OWES_MAX = 500;

/** A normalized, bounded single line for the local UI, archive and peer read. */
export function isFollowupLine(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
    && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) && [...value].length <= max;
}

/** Fixed follow-up metadata. No posts; every time is ISO 8601 UTC. */
export interface FollowupSummary {
  id: string;
  architect: string;
  title: string;
  owes: string;
  dueAt: string | null;
  openedAt: string;
  latestNewsAt: string | null;
}

export interface FollowupPost {
  kind: 'news' | 'reply';
  markdown: string;
  at: string;
}

/** The full thread for a local Attention view. Posts are in the order they were recorded. */
export interface DecisionFollowup extends FollowupSummary {
  endedAt: string | null;
  posts: FollowupPost[];
}

/**
 * A heading timestamp, resolved to an instant only from the zone written in it or, failing
 * that, the file's `_Zone: …_` line.
 */
export interface DecisionStamp {
  /** The stamp exactly as written in the heading. */
  raw: string;
  /** ISO-8601 UTC instant, or null when the stamp could not be converted. */
  instant: string | null;
  /** The stamp gives a time but no date (it was read as today): show the time alone. */
  timeOnly?: true;
  /**
   * Why `instant` is null, when the stamp names a zone the tab cannot use or a time the
   * clocks skipped or repeated. Absent with a null instant: no zone is known, so the stamp
   * is shown as written.
   */
  unconvertedReason?: 'unknown-zone' | 'nonexistent-time' | 'ambiguous-time';
}

export interface DecisionOption {
  /** The backticked word the owner chooses (and the tab writes). */
  word: string;
  /**
   * The text after `=` on the `**Your word:**` line; failing that, the word's entry in the
   * item body's `**Options:**` (`(a) `word` = …`, `(a) `word`: …` or `- `word` = …`); else ''.
   */
  description: string;
  /** The first option on the `**Your word:**` line. */
  recommended: boolean;
}

/** When an entry of an item's questions and answers was written. */
export interface DecisionQaTime {
  /** As written in the file; for an entry Tower recorded, `2026-12-11 02:05 UTC`. */
  time: string;
  /** The instant (ISO-8601 UTC). Absent when `time` names none the file's zone can resolve. */
  instant?: string;
  /** `time` gives no date (it was read as today): show the time alone. */
  timeOnly?: true;
}

/**
 * One entry of an item's questions and answers: a `- **You asked (t):**` or
 * `- **<Name>'s answer (t):**` line of its body, or one Tower recorded (Spec 2209), which carries
 * the question's `number` as well.
 */
export type DecisionQaEntry =
  | (DecisionQaTime & {
      kind: 'asked';
      markdown: string;
      answered: boolean;
      /** The question's number on its item, from 1. Absent on an entry from the file. */
      number?: number;
      /** The architect it was sent to. */
      to?: string;
      /** What became of its message: `delivered` too once the inbox has forgotten it. */
      delivery?: 'delivered' | 'held' | 'dismissed';
      /** Why it is held, as the inbox words it; absent until the inbox has tried to deliver it. */
      deliveryReason?: string;
    })
  | (DecisionQaTime & {
      kind: 'answer';
      name: string;
      markdown: string;
      /** The number of the question it answers. Absent on an entry from the file. */
      number?: number;
      /** A later answer to the same question replaces this one (Issue #2248). Absent on the latest. */
      superseded?: true;
    });

export type DecisionItemProblem =
  | 'id-missing'
  | 'duplicate-id'
  | 'your-word-missing'
  | 'your-word-multiple';

/**
 * `items-outside-open` (Issue #2437): item headings (`### <id> · …`) outside every `## Open` and
 * `## Ruled` section, which the tab does not show; `DecisionsDocument.outsideOpen` names them.
 */
export type DecisionsFileProblem = 'open-missing' | 'open-multiple' | 'ruled-multiple' | 'items-outside-open';

/** Spec 2209: what an item asks of the owner, from its `**Kind:**` line. */
export type DecisionKind = 'decision' | 'task' | 'information' | 'operational';

/** Spec 2496: an item the owner put on ice: parked, not answered. Times are ISO-8601 UTC. */
export interface ItemOnIce {
  since: string;
  /** When it comes back by itself; null: until the owner says. */
  until: string | null;
}

/** Spec 2496: how a time on ice ended. */
export type IceEndedBy = 'owner' | 'date' | 'answered' | 'closed';

/** Spec 2496: one time on ice of an item, ended or not. Times are ISO-8601 UTC. */
export interface IcePeriod extends ItemOnIce {
  /** Null while it is on ice. */
  endedAt: string | null;
  endedBy: IceEndedBy | null;
}

export interface DecisionItem {
  id: string;
  stamp: DecisionStamp | null;
  question: string;
  /** Item body markdown (heading → `**Your word:**` line), the file's Q&A entries removed. */
  bodyMarkdown: string;
  options: DecisionOption[];
  /** Text after the `**Your word:**` line, trimmed, verbatim; '' when unruled. */
  currentRuling: string;
  /** The file's own entries, in order; then each question Tower recorded, with its answers after it (Spec 2209). */
  qa: DecisionQaEntry[];
  /**
   * Spec 2209: the architect a question on this item goes to; null when there is none to send it
   * to, or the item has no id of its own. Absent from a Tower that takes no questions.
   */
  questionTo?: string | null;
  /**
   * Spec 2209: what the item asks of the owner, from its `**Kind:**` line; `decision` when it has
   * none. `unknown` for a kind that is not one of the four: the item then takes no word, and
   * `kindWritten` holds what was written. Absent from an older Tower: read it as `decision`.
   */
  kind?: DecisionKind | 'unknown';
  /** Spec 2209: the kind as written, on an item whose kind is `unknown` alone. */
  kindWritten?: string;
  /** SHA-256 of the item's exact text (trailing blank lines excluded); echoed back on a ruling request. */
  fingerprint: string;
  problems: DecisionItemProblem[];
  /** Whether the tab may write a ruling for this item. */
  writable: boolean;
  /**
   * Spec 2496: whether the owner put it on ice: null when not. An item on ice waits on nobody, and no
   * waiting count takes it in. Absent from a Tower that has no ice: read it as null, and offer no ice.
   */
  onIce?: ItemOnIce | null;
}

export interface DecisionsDocument {
  /** Workspace-relative path of the decisions file. */
  path: string;
  /**
   * A hash of the file and, from a Tower that keeps questions and answers (Spec 2209), of those on
   * its items: it changes whenever either does.
   */
  version: string;
  /** `## Open` items, in file order. */
  items: DecisionItem[];
  /** `## Ruled` section content (markdown), '' when absent. */
  ruledMarkdown: string;
  problems: DecisionsFileProblem[];
  /**
   * Issue #2437: the ids of the item headings outside `## Open` and `## Ruled`, in file order, which
   * the tab does not show; set, never empty, with the `items-outside-open` problem alone. Absent from
   * an older Tower.
   */
  outsideOpen?: string[];
  /**
   * Spec 2269: the workspace's open requests to its `main` architect, laid over the file by the
   * workspace's own Tower (its `version` covers them). Absent from an older Tower.
   */
  requests?: DecisionRequests;
  /**
   * Spec 2294: the workspace's stuck terminals, oldest first; empty when none is. Laid over the file by
   * the workspace's own Tower, whose `version` covers them, and never written to it. Absent from an
   * older Tower.
   */
  stuck?: StuckTerminal[];
}

export interface DecisionsRuleRequest {
  id: string;
  word?: string;
  comment?: string;
  fingerprint: string;
}

/** POST …/api/decisions/ask (Spec 2209): a question the owner asks on an item. */
export interface DecisionsAskRequest {
  id: string;
  question: string;
  /**
   * Made by the page for one press of Ask, and unique in the workspace: the same one sent again,
   * with the same item and text, records and sends nothing more.
   */
  requestId: string;
}

/** POST …/api/decisions/answer (Spec 2209): an architect's answer to one of an item's questions. */
export interface DecisionsAnswerRequest {
  id: string;
  /** The question's number on the item or request. */
  number: number;
  answer: string;
  /** The answering architect, one registered in the workspace. */
  from: string;
}

/** Independent news on a follow-up goes to the same answer route, with no question number. */
export type DecisionsFollowupNewsBody = Omit<DecisionsAnswerRequest, 'number'>;

export type DecisionsRefusalCode =
  | 'invalid-request'
  | 'empty-ruling'
  | 'comment-too-long'
  | 'comment-heading'
  | 'comment-fence'
  | 'comment-your-word'
  | 'open-multiple'
  | 'heading-missing'
  | 'heading-duplicate'
  | 'your-word-missing'
  | 'your-word-multiple'
  | 'already-ruled'
  | 'unknown-word'
  | 'item-changed'
  | 'structure-changed'
  | 'not-utf8'
  | 'write-failed'
  | 'not-found'
  | 'outside-workspace'
  | 'config-error'
  | 'not-an-image'
  | 'image-too-large'
  | 'empty-question'
  | 'empty-answer'
  | 'text-too-long'
  /** Spec 2209: no architect can be sent a question on this item. */
  | 'no-recipient'
  /** Spec 2209: the item has no question of that number. */
  | 'question-unknown'
  /** Spec 2209: the one answering is not an architect registered in the workspace. */
  | 'not-an-architect'
  /** Spec 2209: the item's kind is not one of the four, so it takes no word until it is fixed. */
  | 'unknown-kind'
  /** Issue #2156: the workspace is not running, so its decisions are not read (its config is not even loaded). */
  | 'workspace-stopped'
  /** Spec 2269: the workspace has no request of that id. */
  | 'request-unknown'
  /** Spec 2269: the owner ended the request, so nothing more is added to it. */
  | 'request-done'
  | 'followup-unknown'
  | 'followup-ended'
  | 'not-followup-opener'
  /**
   * Spec 2496: Tower has not yet recorded the item as open (it was written moments ago and its file has
   * not settled), so it cannot be put on ice yet; press again in a moment.
   */
  | 'item-unsettled';

/** Spec 2496: POST …/api/decisions/ice — put items on ice, all or none. */
export interface DecisionsIceBody {
  /** One or more distinct ids of open items. */
  ids: string[];
  /** ISO-8601 instant, in the future, when they come back by themselves; absent: until the owner says. */
  until?: string;
}

/** Spec 2496: POST …/api/decisions/unice — bring items back from ice. */
export interface DecisionsUniceBody {
  ids: string[];
}

/** GET …/api/decisions. */
export type DecisionsReadResponse =
  | { ok: true; document: DecisionsDocument }
  | { ok: false; code: DecisionsRefusalCode; message: string };

/** POST …/api/decisions/rule; on success, the document re-parsed from the bytes just written. */
export type DecisionsRuleResponse =
  | { ok: true; document: DecisionsDocument }
  | { ok: false; code: DecisionsRefusalCode; message: string };

/** POST …/api/decisions/ask; on success, the document re-read, with the new entry. */
export type DecisionsAskResponse = DecisionsReadResponse;

/**
 * POST …/api/decisions/answer; on success, for an item, the document re-read with the new entry,
 * and for a request (Spec 2269), which is not in the document, the request's thread.
 */
export type DecisionsAnswerResponse =
  | { ok: true; document: DecisionsDocument }
  | { ok: true; thread: DecisionThread }
  | { ok: false; code: DecisionsRefusalCode; message: string };

/** One item's questions and answers, whether or not the item is still open (Spec 2209). */
export interface DecisionThread {
  id: string;
  /** Whether the item is under `## Open`. */
  open: boolean;
  qa: DecisionQaEntry[];
  /** A follow-up's independent posts, not question/answer pairs. `qa` is empty on this thread. */
  followup?: DecisionFollowup;
  /** Spec 2496: the item's times on ice, oldest first; absent with none, and from an older Tower. */
  ice?: IcePeriod[];
}

/** GET …/api/decisions/thread?id=. */
export type DecisionsThreadResponse =
  | { ok: true; thread: DecisionThread }
  | { ok: false; code: DecisionsRefusalCode; message: string };

/**
 * Spec 2269: one of the owner's open requests to a workspace's `main` architect: a thread under a
 * Tower-made id beginning `request.` ({@link isRequestId}). The owner's words are its `asked`
 * entries, the architects' its answers.
 */
export interface DecisionRequest {
  id: string;
  qa: DecisionQaEntry[];
  /**
   * Whose turn it is: `owner` when its latest question has an answer, or (Issue #2295) when that
   * question's message was dismissed, so the owner must ask again; otherwise `architect`.
   */
  waitingOn: 'owner' | 'architect';
  /** Spec 2299: when the owner last pressed Track on it (ISO-8601 UTC); absent when never. */
  trackedAt?: string;
}

/**
 * Spec 2299: the line that names a request, from the owner's first words: the first that is not
 * blank, trimmed, or null when there is none. The views keep a copy, held to this one by a test.
 */
export function requestTitleLine(firstWords: string): string | null {
  return firstWords.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? null;
}

/** Spec 2269: a workspace's open requests, oldest first, and whom a new one goes to. */
export interface DecisionRequests {
  /** The architect a new request goes to: `main`, or null when the workspace has none registered. */
  to: string | null;
  /** The workspace's name, for "Ask <name>'s main architect". */
  workspaceName: string;
  /** The requests in the owner's open list, which every count reads. One set aside is not in it. */
  open: DecisionRequest[];
  /**
   * Spec 2299: the requests the owner tracked and no architect has answered since, oldest first as
   * `open` is: set aside, still taking answers and replies. A request is in `open` or here, never both.
   * `[]` when there are none; absent from a Tower older than Track.
   */
  tracked?: DecisionRequest[];
  /** Spec 2462: active architect follow-ups, independent of the request buckets. */
  followups?: DecisionFollowup[];
}

/** POST …/api/decisions/followups: open one from its architect's terminal. */
export interface DecisionsFollowupOpenBody {
  from: string;
  title: string;
  owes: string;
  due?: string;
  text?: string;
}

/** POST …/api/decisions/followups/done: the architect ends its own commitment. */
export interface DecisionsFollowupDoneBody {
  id: string;
  from: string;
}

export type DecisionsFollowupWriteResponse =
  | { ok: true; id: string }
  | { ok: false; code: DecisionsRefusalCode; message: string };

/**
 * POST …/api/decisions/requests (Spec 2269): the owner's new request to `main` when `id` is absent,
 * or a reply on request `id`.
 */
export interface DecisionsRequestBody {
  id?: string;
  text: string;
  /**
   * Made by the page for one press of Send, and unique in the workspace: the same one sent again,
   * with the same text (and request), records and sends nothing more.
   */
  requestId: string;
}

/** POST …/api/decisions/requests/done (Spec 2269): the owner ends request `id`. */
export interface DecisionsRequestDoneBody {
  id: string;
}

/** POST …/api/decisions/requests/track (Spec 2299): the owner tracks request `id`. */
export interface DecisionsRequestTrackBody {
  id: string;
  /**
   * How many of the request's answers the owner had been shown: the entries of kind `answer` its `qa`
   * held in the document the page was showing, superseded and folded ones included. The press covers
   * those, so an answer that arrived since keeps the request in the open list. Absent: all recorded so far.
   */
  answers?: number;
}

/**
 * GET and POST …/api/decisions/requests, POST …/requests/done (Spec 2269) and POST …/requests/track
 * (Spec 2299): the workspace's requests. A POST names the request it recorded, ended or tracked as `id`.
 */
export type DecisionsRequestsResponse =
  | { ok: true; id?: string; requests: DecisionRequests }
  | { ok: false; code: DecisionsRefusalCode; message: string };

// --- History (GET …/api/decisions/history, Spec 2338) ---

/** Spec 2338: the History route, under a workspace's base, beside the other decisions routes. */
export const DECISIONS_HISTORY_ROUTE = 'api/decisions/history';

/**
 * Spec 2338: the most topics one History answer holds. The views keep a copy of the number, held to
 * this one by a test, since they import this package as types only.
 */
export const DECISIONS_HISTORY_LIMIT = 50;

/** Spec 2338: the longest search History takes, in characters (UTF-16 code units, as a text box counts them). */
export const DECISIONS_HISTORY_QUERY_MAX = 200;

/**
 * Spec 2338: one row of a workspace's History: an item that left the open list, a request the owner
 * ended, or a line of `## Ruled` the kept log does not hold.
 */
export interface DecisionHistoryTopic {
  /**
   * `item:<n>` (the kept log's entry), `request:<id>`, or `line:<n>` (its place among `## Ruled`'s
   * blocks, 1 the first). Unique in an answer; only `item:` and `request:` keys can be opened.
   */
  key: string;
  type: 'item' | 'request' | 'line';
  /** The item's or request's id; a line's bold id, or '' when it has none. */
  id: string;
  /** An item's question (its id when it has none); a request's first line; a line's first line, its list marker removed. */
  title: string;
  /**
   * How it ended, in the words of `AttentionHistoryOutcome`: `ruled`, `closed` (it left with no ruling
   * Tower saw) or `ended` (the owner pressed Done). Null for a line.
   */
  outcome: 'ruled' | 'closed' | 'ended' | null;
  /** For `ruled`: the word, or the first line of the comment when it names none. Otherwise null. */
  word: string | null;
  /** ISO-8601 UTC: the ruling, the leaving, or Done. Null for a line. */
  at: string | null;
  /** For a line: the block as written in `## Ruled`, list marker and continuation lines included. Null otherwise. */
  line: string | null;
}

/** Spec 2338: one History topic opened: the card it had, read-only. */
export type DecisionHistoryCard =
  | {
      type: 'item';
      key: string;
      /**
       * The text it had when it left, parsed as an open item is (with the file's zone line as it is
       * now), its recorded questions and answers after its own. `writable` is false, which is true, but
       * the card is read-only because History draws it without actions.
       */
      item: DecisionItem;
      outcome: 'ruled' | 'closed';
      /** What stood under the word line when it left, or null. */
      ruling: { word: string | null; text: string; at: string; route: 'tab' | 'file' } | null;
      /** Its line in `## Ruled`: the file's, else the one the log keeps; null when it has none. */
      closingLine: string | null;
      /** ISO-8601 UTC. */
      leftAt: string;
    }
  | {
      type: 'request';
      key: string;
      request: DecisionRequest;
      /** ISO-8601 UTC. */
      doneAt: string;
    };

/**
 * GET …/api/decisions/history and …/history?q= (Spec 2338): the latest topics, or those matching the
 * search, at most {@link DECISIONS_HISTORY_LIMIT}. `more`: there were more than these.
 */
export type DecisionsHistoryResponse =
  | { ok: true; topics: DecisionHistoryTopic[]; more: boolean }
  | { ok: false; code: DecisionsRefusalCode; message: string };

/** GET …/api/decisions/history?topic= (Spec 2338): one topic's card. */
export type DecisionsHistoryTopicResponse =
  | { ok: true; topic: DecisionHistoryCard }
  | { ok: false; code: DecisionsRefusalCode; message: string };

// --- Workspace address name (PUT /api/workspaces/:encodedPath/address-name) ---

/**
 * Body of `PUT /api/workspaces/:encodedPath/address-name` (Spec 1940): the explicit name
 * other workspaces address this one by. `null` clears it, and the workspace is addressed
 * by its directory basename again.
 */
export interface SetWorkspaceAddressNameRequest {
  name: string | null;
}

/**
 * The 200 response: what the workspace is addressed by now. A refusal is the usual Tower
 * error body, `{ error, message }`, with `error` one of `INVALID_NAME` or `RESERVED_NAME`
 * (400), `NAME_TAKEN` (409), or `NOT_FOUND` (404, a workspace Tower has not registered).
 */
export interface SetWorkspaceAddressNameResponse {
  /** The explicit name now stored, lower-cased; `null` after a clear. */
  explicitName: string | null;
  /**
   * The name that reaches this workspace now: the explicit name, else its basename.
   * `null` when it has none, which can only follow a clear (its basename is another
   * workspace's name, or is shared with another running workspace).
   */
  addressName: string | null;
  /** Why it has no address name. Present exactly when `addressName` is `null`. */
  unaddressableReason?: string;
}

// --- Address book (GET /api/address-book) ---

/**
 * One agent in the address book (Spec 1940, Decision 6): an architect, a builder or a
 * shell, with the address the caller would type to reach it.
 */
export interface AddressBookAgent {
  kind: 'architect' | 'builder' | 'shell';
  /** An architect's name, or a builder's or a shell's id. */
  name: string;
  /**
   * The address of this agent as the caller writes it: `<workspace>:architect:<name>` or
   * `<workspace>:<id>`, and the form with no workspace for an agent in the caller's own
   * workspace when that workspace has no usable name. `null` when there is no address to
   * give: the workspace has no usable name and is not the caller's, or the agent's own
   * name cannot be written in an address.
   */
  address: string | null;
  /** Does it have a live terminal now? Mail to one that does not is held for it. */
  live: boolean;
  /** Spec 2178: for an architect that has yet to start, what it waits for (`ArchitectNotStarted.words`). */
  notStarted?: string;
  /**
   * Does `afx send <address>`, run by this caller now, reach this agent? Tower answers by
   * resolving the address as the caller, the way the send route does. Always `false` when
   * `address` is `null`.
   */
  sendable: boolean;
  /**
   * When the caller is not allowed to name this agent (a builder and an architect that did
   * not spawn it): the address that is the way in. Absent when the caller may name it, and
   * when that address reaches nobody either.
   */
  reachThrough?: string;
}

/** One workspace in the address book: every workspace Tower has registered is listed. */
export interface AddressBookWorkspace {
  path: string;
  /**
   * Whether it is running: Tower holds at least one open terminal for it (Issue #1978). A
   * workspace that is not has no agents listed, and an address that names it is refused.
   */
  running: boolean;
  /** The name other workspaces write before the colon; `null` when it has none it can be written by. */
  addressName: string | null;
  /** Why it has no address name, with the remedy. Present exactly when `addressName` is `null`. */
  unaddressableReason?: string;
  /** Architects, then builders, then shells. Empty for a workspace that is not running. */
  agents: AddressBookAgent[];
  /**
   * Spec 2104 (C1): the original this workspace is a copy of, until `afx workspace cutover`;
   * null for a workspace that is not a copy. Absent from a Tower that predates it.
   */
  copyOf?: WorkspaceCopyOf | null;
}

/**
 * The Machine Manager in the address book (Spec 2041): the one agent that belongs to no
 * workspace, so it is listed beside the workspaces and never as one of them.
 */
export interface AddressBookMachineManager {
  /** Its address as the caller writes it: `manager`. */
  address: string;
  /** Does it have a live terminal now? Mail to one that does not is held for it. */
  live: boolean;
  /**
   * Does `afx send manager`, run by this caller now, reach it: delivered, or held for it? False
   * while it is off, when mail to it is refused.
   */
  sendable: boolean;
  /** Its lifecycle state, as `GET /api/machine-manager` reports it. */
  state: MachineManagerState;
}

/**
 * The 200 response of `GET /api/address-book?workspace=<path>&from=<id>`: every workspace
 * on this Tower and its agents, as addresses for the caller the query names. `workspace`
 * and `from` are the caller's, as `POST /api/send` takes them; both are optional, and a
 * caller that gives neither is treated as a sender outside every workspace.
 */
export interface AddressBookResponse {
  workspaces: AddressBookWorkspace[];
  /**
   * The machine-scope slot (Spec 2041). Additive: absent from a Tower that has no Machine
   * Manager to list, and a client that does not know it reads the workspaces as before.
   */
  machineManager?: AddressBookMachineManager;
}

// --- Peers: the remote-messaging switch, grants and the peer list (Spec 1967; /api/peer/…) ---
//
// The local routes behind `afx peer on|off|list|grants|grant|revoke|limits`. A refusal is the
// usual Tower error body, `{ error, message }`. The codes: `INVALID_PARAMS` (400),
// `HUMAN_APPROVAL_REQUIRED` (403: turning the switch on and adding a grant are a human's
// acts), `NOT_OVER_TUNNEL` (403: neither is accepted from Codev Cloud's tunnel),
// `NOT_AVAILABLE` (400: another owner's Tower, stage 3), `NOT_A_PEER` (400: this Tower
// itself), `UNKNOWN_TOWER` (404), `NOT_GRANTABLE` (400: an address no grant can name),
// `NOT_FOUND` (404: no such workspace or architect, or no grant to remove), `AMBIGUOUS`
// (409), `CONFIG_INVALID` (500).

/** The remote-messaging switch (`GET /api/peer/switch`, `PUT /api/peer/switch`). */
export interface PeerSwitchResponse {
  state: 'on' | 'off';
  /** Did this request change it? Always `false` for a GET and for a request that asked for the state it was in. */
  changed: boolean;
  /** When a human last turned it on or off, epoch ms; `null` if never. */
  changedAt: number | null;
  /** This Tower's own name, the slug Codev Cloud gave it; `null` if it has never been registered. */
  towerName: string | null;
  /** How many grants this Tower holds. */
  grantCount: number;
  /**
   * What this Tower did to tell Codev Cloud of the change (contract section 2); `null` when
   * nothing changed. `reporting`: the report is under way, retried if it fails. `tunnel-down`:
   * not reported now, and the next connection states it. `not-connected`: this Tower has no
   * registration, or the cloud removed it. `no-relay`: the cloud has no relay, so there is
   * nothing to tell. `failed`: the report could not be started (see the Tower log); the next
   * connection states the switch.
   */
  cloudReport: PeerSwitchReport | null;
  /**
   * Messages from other Towers that a human released and that still wait to be delivered here.
   * A release is the owner's decision about that message, so turning the switch off does not
   * take it back; `afx inbox dismiss <id>` stops one.
   */
  releasedWaiting: number;
}

/** See {@link PeerSwitchResponse.cloudReport}. */
export type PeerSwitchReport = 'reporting' | 'tunnel-down' | 'not-connected' | 'no-relay' | 'failed';

/** Body of `PUT /api/peer/switch`. `on` is refused unless `humanApproved` is `true`. */
export interface PeerSwitchRequest {
  state: 'on' | 'off';
  humanApproved?: boolean;
}

/**
 * What a mail grant covers (Spec 1940, Decision 4; Spec 2125 section 3; Issue #2105): a workspace's
 * front door, resolved when mail arrives; one architect by name; every architect of a workspace;
 * every architect of every workspace here (`every-architect`); everything here (`all`, every
 * architect and builder); or this Tower's Machine Manager (`manager`), which no other scope covers.
 */
export type PeerGrantScopeName = 'front-door' | 'architect' | 'architects' | 'every-architect' | 'all' | 'manager';
/** What happens to mail a grant admits: delivered, or held for release by a human. */
export type PeerGrantModeName = 'deliver' | 'hold';
/** Who a grant is for (Spec 2125 section 3): a peer Tower, or the account's coordinator role. */
export type PeerGrantSubjectName = 'tower' | 'coordinator';
/**
 * What a grant lets its subject do (Spec 2125 section 3): send mail to its recipients (`mail`),
 * make the `machine` and `agents` reads (`read`), or make the `decisions` read (`read-decisions`).
 */
export type PeerGrantCapabilityName = 'mail' | 'read' | 'read-decisions';

/** The recipients of a grant request, as `afx peer grant` names them: at most one of the four. */
export interface PeerGrantRecipients {
  /** Local addresses: `<workspace>:architect:<name>` for one architect, `<workspace>:architect` for its front door. */
  addresses?: string[];
  /** `--workspace <name>`: every architect in that workspace. */
  workspace?: string;
  /** `--architects`: every architect of every workspace on this Tower (Spec 2125). */
  architects?: boolean;
  /** `--all`: everything on this Tower, architects and builders. */
  all?: boolean;
}

/** The subject of a grant request: exactly one of a peer Tower and the account's coordinator role. */
export interface PeerGrantSubjectRequest {
  /** The peer, as a tower-ref (`devvm`). */
  tower?: string;
  /** The account's coordinator role (Spec 2125), whichever Tower holds it when a request arrives. */
  coordinator?: boolean;
}

/** The read capabilities a request names (Spec 2125). */
export interface PeerGrantReads {
  /** `--read`: the `machine` and `agents` reads. */
  read?: boolean;
  /** `--read-decisions`: the `decisions` read. */
  readDecisions?: boolean;
}

/**
 * Body of `POST /api/peer/grants`. Refused unless `humanApproved` is `true`. Names recipients
 * (mail grants), reads, or both.
 */
export interface PeerGrantRequest extends PeerGrantSubjectRequest, PeerGrantRecipients, PeerGrantReads {
  /** For mail grants only; default `deliver`. */
  mode?: PeerGrantModeName;
  humanApproved?: boolean;
}

/**
 * Body of `POST /api/peer/grants/revoke`. With no recipients and no read it removes every grant
 * of the subject; with reads only, those capabilities only. Narrowing access needs no approval.
 */
export interface PeerRevokeRequest extends PeerGrantSubjectRequest, PeerGrantRecipients, PeerGrantReads {}

/** One grant as the routes report it. */
export interface PeerGrantView {
  subject: PeerGrantSubjectName;
  /** The peer Tower's id; `null` exactly when the subject is the coordinator role. */
  peerTowerId: string | null;
  /** The peer's current name, as this Tower last listed it; `null` if it has not been listed, and for the role. */
  peerName: string | null;
  /** For the role: the name of the Tower this Tower last saw holding it; `null` until it has seen one, and for a Tower. */
  coordinatorNow: string | null;
  capability: PeerGrantCapabilityName;
  /** For mail; `null` for a read capability. */
  scope: PeerGrantScopeName | null;
  /** For mail; `null` for a read capability. */
  mode: PeerGrantModeName | null;
  /** The workspace's key; `null` for `all`, `every-architect`, `manager` and a read capability. */
  workspacePath: string | null;
  /** The name the workspace is addressed by now; `null` when the grant names no workspace, or it has none. */
  workspaceName: string | null;
  /** The architect's name; set exactly when the scope is `architect`. */
  architect: string | null;
  /**
   * What it covers, for a person: `codev:architect:local`, `codev:architect`, `every architect in
   * codev`, `every architect on this Tower`, `everything`; for a read, what may be read
   * (`machine, agents and quota shares`, `decisions`).
   */
  recipient: string;
  /** For a front-door grant, the architect the front door reaches now; otherwise `null`. */
  reaches: string | null;
  /**
   * Why the grant matches nothing now (its workspace or architect is gone, or a role grant was made
   * under an earlier registration of this Tower); `null` when it applies.
   */
  matchesNothing: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Who a grant request was for, as the routes name it back. */
export type PeerGrantSubjectView =
  | { kind: 'tower'; towerId: string; name: string }
  /** `now`: the Tower this Tower last saw holding the role, or `null`. */
  | { kind: 'coordinator'; now: string | null };

/** `GET /api/peer/grants[?tower=<tower-ref>]`. */
export interface PeerGrantsResponse {
  remoteMessaging: 'on' | 'off';
  grants: PeerGrantView[];
  /**
   * The account's coordinator here, as `GET /api/peer/coordinator` gives it (Spec 2402): what the
   * rule gives it and why, and the sentence `afx peer grants` prints first. The bundle the role has
   * by default is not in `grants`, which are stored grants only. Absent from an older Tower.
   */
  coordinator: PeerCoordinatorResponse;
}

/** A peer as a grant route resolved it. */
export interface PeerTowerNamed {
  towerId: string;
  name: string;
}

/** What one requested grant did. */
export interface PeerGrantChange {
  grant: PeerGrantView;
  /**
   * `added`; `mode-changed` (it existed with the other mode); `rebound` (a role grant made under an
   * earlier registration of this Tower, now bound to the one it holds); `unchanged` (it existed as asked).
   */
  change: 'added' | 'mode-changed' | 'rebound' | 'unchanged';
}

/** The 200 response of `POST /api/peer/grants`. */
export interface PeerGrantResponse {
  subject: PeerGrantSubjectView;
  /** The peer, for a Tower's grants; `null` for the role's. */
  tower: PeerTowerNamed | null;
  changes: PeerGrantChange[];
  remoteMessaging: 'on' | 'off';
}

/** The 200 response of `POST /api/peer/grants/revoke`. */
export interface PeerRevokeResponse {
  subject: PeerGrantSubjectView;
  /** The peer, for a Tower's grants; `null` for the role's. */
  tower: PeerTowerNamed | null;
  removed: PeerGrantView[];
  /**
   * Messages from this peer that a human released and that still wait to be delivered here.
   * Removing a grant does not take a release back; `afx inbox dismiss <id>` stops one.
   */
  releasedWaiting: number;
}

/** The limits this Tower enforces itself, from the user's Codev config (`peer.limits`). */
export interface PeerTowerLimits {
  /** Remote messages accepted from one peer in a minute. */
  acceptedPerPeerPerMinute: number;
  /** Remote messages from one peer accepted here and not yet delivered. */
  undeliveredPerPeer: number;
  /** Messages waiting on this Tower for one peer. */
  waitingPerPeer: number;
}

/** `GET /api/peer/limits`. */
export interface PeerLimitsResponse {
  tower: PeerTowerLimits;
  /** Days this Tower keeps its record of cross-Tower attempts: the configured value, raised to 30. */
  recordRetentionDays: number;
  /** Codev Cloud's own limits, as its last peer list gave them; `null` if this Tower has never listed its peers. */
  cloud: { limits: PeerCloudLimits; listedAt: number } | null;
}

/**
 * Why `GET /api/peer/towers` answered from this Tower's cached list rather than a fresh one:
 * - `not-connected`: no registration with Codev Cloud (`afx tower connect`);
 * - `not-registered`: the registration was removed from Codev Cloud (`afx tower connect --reauth`);
 * - `no-relay`: the cloud has no relay, so it was not asked;
 * - `cloud-unreachable`: no answer, or an answer that was not the cloud's;
 * - `unauthenticated`: the cloud refused this Tower's key;
 * - `rate-limited`: the cloud is limiting this Tower's calls (`retryAfterSec` with it);
 * - `bad-listing`: the cloud's list did not fit the contract, and was not used;
 * - `registration-changed`: this Tower registered again while the list was being fetched, so the
 *   answer was the previous registration's, and was not used;
 * - `recent`: the list was fetched moments ago, within the call budget (contract section 3).
 */
export type PeerListProblem =
  | 'registration-changed'
  | 'not-connected'
  | 'not-registered'
  | 'no-relay'
  | 'cloud-unreachable'
  | 'unauthenticated'
  | 'rate-limited'
  | 'bad-listing'
  | 'recent';

/**
 * Whether Codev Cloud has a relay, as this Tower knows it: `available`; `none`, with why;
 * or `unknown` when the cloud has never said either way.
 */
export interface PeerCloudRelay {
  state: 'available' | 'none' | 'unknown';
  /**
   * With `none`: `insecure` (the server URL is plain HTTP and not loopback), `stated-none`
   * (the cloud said it has none), `old-cloud` (it predates the relay), `unsupported` (its
   * relay speaks no version this Tower speaks), `malformed` (its handshake's relay did not fit).
   */
  why: 'insecure' | 'stated-none' | 'old-cloud' | 'unsupported' | 'malformed' | null;
}

/** One of my other Towers, as `GET /api/peer/towers` lists it. */
export interface PeerListedTowerView {
  towerId: string;
  /** Its current name. */
  name: string;
  /** A live session at Codev Cloud when it was listed: a hint, never a promise. */
  online: boolean;
  /** The protocol versions its session stated. */
  protocols: number[];
  /** Its own switch, as the cloud last heard it. */
  remoteMessaging: PeerListedSwitchState;
  /**
   * What it may message on this Tower: its own mail grants here. Read grants, and grants to the
   * account's coordinator (which this Tower may hold only for a time), are not in it. Empty when nothing.
   */
  mayMessage: PeerGrantView[];
  /** What it may read on this Tower by its own grants (Spec 2125). Empty when nothing. Absent from an older Tower. */
  mayRead: PeerGrantView[];
  /**
   * Whether this Tower's latest listing names it as the account's coordinator (Spec 2125). Absent
   * from an older Tower.
   */
  coordinator: boolean;
  /**
   * When it is the account's coordinator: what the role may do here now, as a sentence that
   * follows the role's words ("may message every architect here and read this Tower; may not read
   * decisions"); `null` for every other Tower. Absent from an older Tower.
   */
  asCoordinator: string | null;
  /** The marks set on it now, from the answers this Tower's messages to it got. Empty when none. */
  marks: PeerMarkView[];
}

/**
 * A mark on a peer, from the answers this Tower's messages to it got (Spec 1967, gaps G10, G12
 * and G15). Each lasts until a message to that peer gets any other answer:
 * - `not-verifying`: five answers in a row were `not-verified`, so the two Towers may disagree
 *   about the contract;
 * - `cloud-error`: five in a row were the cloud's `cloud-error`;
 * - `clock-out-of-range`: the last answer was `clock-skew`, so one of the two clocks is off.
 */
export type PeerMarkName = 'not-verifying' | 'cloud-error' | 'clock-out-of-range';

export interface PeerMarkView {
  mark: PeerMarkName;
  /** How many answers in a row set it. */
  run: number;
  /** When the first of them came, and the latest, epoch ms. */
  since: number;
  lastAt: number;
}

/** One address a peer answered a discovery query with, as this Tower writes it: `afx://<tower>/<address>`. */
export interface PeerShownAddress {
  address: string;
  /** Whether the agent has a live terminal there. */
  live: boolean;
}

/**
 * `GET /api/peer/show?tower=<tower-ref>` (Spec 1967, Decision 6): what runs on one of my other
 * Towers that this Tower may message, as that Tower answered. Only an answer is a 200; every
 * other outcome, an offline peer included, is a refusal (`REMOTE_REFUSED`), and nothing is held.
 */
export interface PeerShowResponse {
  tower: PeerTowerNamed;
  /** In the order the peer gave them. */
  addresses: PeerShownAddress[];
  /** The peer trimmed its list to fit the answer cap: some addresses are not shown. */
  truncated: boolean;
  /**
   * What this Tower may read there (Spec 2125), as the peer answered; `null` when the peer did not
   * say, which is a Tower whose Codev predates reads. Absent from a Tower older than this field.
   */
  reads: PeerReadName[] | null;
  /**
   * The Machine Manager there (Issue #2105), as this Tower read the answer: `yes` with whether it
   * has a live terminal now (its address is then the last of {@link addresses}); `no` with why:
   * `no-grant` and `no-such-agent` as the peer answered them, `peer-too-old` when its answer did
   * not say, which a Tower too old to carry the Machine Manager's address is. Absent from a Tower
   * older than this field.
   */
  manager?: PeerShownManager;
}

/** Whether this Tower may message another Tower's Machine Manager, as `GET /api/peer/show` says it (Issue #2105). */
export type PeerShownManager =
  | { reach: 'yes'; live: boolean }
  | { reach: 'no'; reason: 'no-grant' | 'no-such-agent' | 'peer-too-old' };

/**
 * `GET /api/peer/read?read=machine|agents|decisions|quota[&tower=<tower>][&workspace=<name>]` (Spec 2125
 * section 7): one read, from the projection that answers a peer, so the local and remote shapes are
 * one. Without `tower`, or with this Tower's own name, it is this Tower's read, whole. With another
 * Tower's name it is that Tower's answer, checked against the read's rules, with `remote`; a refusal
 * of the first page is `403 REMOTE_REFUSED`, as `afx peer show`'s is. `workspace` narrows the read to
 * the workspace that answers to that name on the Tower read; `quota` (Issue #2452) takes none.
 */
export type PeerReadResponse = PeerReadResult & {
  /** Set when another Tower was read. */
  remote?: PeerReadRemote;
  /** Set when `remote.complete` is false: why the read stopped short, as a reason and in words for a person. */
  incomplete?: PeerReadIncomplete;
  /**
   * Set when another Tower was read: when each page's answer arrived (ISO 8601), in page order. A
   * person is shown them when they differ by more than a minute. Not part of the read's `--json`.
   */
  pageTimes?: string[];
};

/** A read of another Tower: which, when, and whether every page of it arrived (Spec 2125 section 7). */
export interface PeerReadRemote {
  /** The Tower read, by the name it has now. */
  tower: string;
  /** When its answer arrived (ISO 8601): the first page's, for a read of more than one. */
  readAt: string;
  /** How many pages were read. */
  pages: number;
  /** Whether every page of the read was read. */
  complete: boolean;
}

export interface PeerReadIncomplete {
  reason: string;
  message: string;
}

/** `GET /api/peer/towers`: my other Towers, fetched from Codev Cloud within the call budget, else cached. */
export interface PeerTowersResponse {
  remoteMessaging: 'on' | 'off';
  /** This Tower's own name; `null` if it has never been registered. */
  towerName: string | null;
  /** This Tower's own tunnel. While it is down this Tower can send but not receive. */
  tunnel: 'up' | 'down';
  relay: PeerCloudRelay;
  /** Whether the towers below were fetched now, and if not, why. */
  listing: {
    fresh: boolean;
    /** When the list below was fetched; `null` if this Tower has never listed its peers. */
    refreshedAt: number | null;
    problem: PeerListProblem | null;
    retryAfterSec: number | null;
  };
  towers: PeerListedTowerView[];
  /**
   * The last time, within the last 10 minutes, that this Tower refused a relayed request as
   * `clock-skew`, epoch ms; `null` when none was. While it is set, this Tower's own clock may be
   * out of range (Spec 1967, G12).
   */
  clockSkewSince: number | null;
  /**
   * The account's coordinator here, as `GET /api/peer/coordinator` gives it (Spec 2402): what the
   * rule gives it and why, and the sentence the displays print. Absent from an older Tower.
   */
  coordinator: PeerCoordinatorResponse;
}

/**
 * `GET /api/peer/panel`: what the Peers panel on Tower's home page shows (Spec 1967, Decision 9):
 * the towers, grants and marks of `GET /api/peer/towers`, the account's coordinator, and whether
 * this request came through Codev Cloud. Turning remote messaging on and adding a grant are refused
 * through the cloud, so there the panel says they are done at this Tower's own machine. Its one
 * control, turning the account's coordinator off for this machine (Spec 2402), works there too.
 */
export interface PeerPanelResponse extends PeerTowersResponse {
  /** This request came through Codev Cloud's tunnel, by the test the refusals use. */
  viaTunnel: boolean;
}

/**
 * `GET /api/peer/status`: remote messaging at a glance, from what this Tower already knows. It
 * makes no call to Codev Cloud, so it backs `afx status` and `afx tower status`.
 */
export interface PeerStatusResponse {
  remoteMessaging: 'on' | 'off';
  /** This Tower's own name: the slug Codev Cloud gave it; `null` if it has never been registered. */
  towerName: string | null;
  /** This Tower's own tunnel to Codev Cloud. */
  tunnel: 'up' | 'down';
  /** My other Towers in this Tower's last peer list: how many, how many were online then, and when it was fetched. */
  peers: { listed: number; online: number; listedAt: number | null };
  /**
   * The account's coordinator here, from what this Tower knows, as `GET /api/peer/coordinator`
   * gives it (Spec 2402): `afx tower status` prints its sentence. Absent from an older Tower.
   */
  coordinator: PeerCoordinatorResponse;
}

// ---------------------------------------------------------------------------
// The account's coordinator on this Tower (Spec 2125 sections 4 and 5, Spec 2402)
// ---------------------------------------------------------------------------

/**
 * The account's coordinator as this Tower last learned it from its peer listing (no call is made
 * to learn it): another of the account's Towers (`named`), none (`none`: the listing speaks of
 * roles and names no coordinator), this Tower itself (`self`), or `not-said`: the listing does not
 * speak of roles (a cloud that predates the designation), or this Tower has not listed its peers
 * under its current registration.
 */
export type PeerCoordinatorNamed =
  | { state: 'named'; towerId: string; name: string }
  | { state: 'none' }
  | { state: 'self' }
  | { state: 'not-said' };

/** A Codev Cloud registration: the server and this Tower's id there. */
export interface PeerRegistrationView {
  serverUrl: string;
  towerId: string;
}

/**
 * What the account's coordinator may do on this Tower now, from the role grants the rule gives it
 * under the registration Tower holds (Spec 2402): the bundle by default, else what is stored
 * (grants that match nothing now do not count).
 */
export interface PeerCoordinatorMay {
  /** Whom it may message, as a person reads it (`every architect here`, `codev:architect`); `null` when nobody. */
  message: string | null;
  /** The `machine` and `agents` reads (`read`). */
  read: boolean;
  /** The `decisions` read (`read-decisions`). */
  readDecisions: boolean;
}

/**
 * Which row of the rule applies to the account's coordinator here (Spec 2402, "The rule"), first
 * that applies: `not-connected` (this Tower holds no registration), `denied` (a no is recorded
 * under it), `this-machine` (another answer is recorded under it, or a role grant is stored under
 * it: exactly what is stored), `connecting` (neither: the bundle, not stored).
 */
export type PeerCoordinatorAccessWhy = 'not-connected' | 'denied' | 'this-machine' | 'connecting';

/** The rule's case for the account's coordinator here, and since when. */
export interface PeerCoordinatorAccess {
  /**
   * `denied` is a recorded no for the role. It says nothing of the remote-messaging switch, which
   * `remoteMessaging` reports.
   */
  why: PeerCoordinatorAccessWhy;
  /**
   * Epoch ms: the recorded answer's time when one is recorded under this registration; with stored
   * grants and no answer, the latest time one of them was written. `null` for `not-connected` and
   * `connecting`.
   */
  since: number | null;
}

/** `GET /api/peer/coordinator`: the account's coordinator here, from what this Tower knows (no cloud call). */
export interface PeerCoordinatorResponse {
  coordinator: PeerCoordinatorNamed;
  /** When the listing it was learned from was fetched; `null` when this Tower has not listed its peers. */
  listedAt: number | null;
  /** The registration Tower holds now; `null` when it has none, or Codev Cloud removed it. */
  registration: PeerRegistrationView | null;
  towerName: string | null;
  remoteMessaging: 'on' | 'off';
  /** Which row of the rule applies, and since when (Spec 2402). */
  access: PeerCoordinatorAccess;
  /** What the rule gives the role here. */
  may: PeerCoordinatorMay;
  /** {@link may} as a sentence that follows the role's words: "may read this Tower; may not message it or read decisions". */
  maySentence: string;
  /**
   * The line every display prints (Spec 2402, "What every display says"): who, what the role may
   * do here and why, then the command that turns it off for this machine (or, when it is denied,
   * the one that turns it back on), and the switch note when remote messaging is off. Tower
   * composes it from the shared words, so the CLI, `afx tower status` and the Peers panel print the
   * same text. `This Tower is your account's coordinator.` when it is; `null` when this Tower holds
   * no registration.
   */
  sentence: string | null;
}

/**
 * Body of `POST /api/peer/coordinator` (Spec 2402, "The route"), declared `application/json`: any
 * other media type is refused `415 UNSUPPORTED_MEDIA_TYPE`, and a browser request not from the same
 * origin `403 CROSS_SITE`, before the body is read. `deny` is accepted from anyone, locally and
 * through Codev Cloud's tunnel, and always records the no. `allow` needs `humanApproved` and is
 * refused through the tunnel. `registration` is the one the answer was given under: Tower refuses
 * it (`REGISTRATION_CHANGED`) unless it holds that registration now.
 */
export interface PeerCoordinatorRequest {
  answer: 'allow' | 'deny';
  registration: PeerRegistrationView;
  humanApproved?: boolean;
}

/** What `POST /api/peer/coordinator` did. Either answer is recorded; neither touches the switch. */
export interface PeerCoordinatorAnswerResponse {
  answer: 'allow' | 'deny';
  /** `allow`: the yes bundle's grants and what each did. Empty for `deny`. */
  changes: PeerGrantChange[];
  /** `deny`: the role's grants removed. Empty for `allow`. */
  removed: PeerGrantView[];
  /** `deny`: released messages from the account's coordinator that still wait to be delivered. */
  releasedWaiting: number;
  /** The coordinator here, as `GET /api/peer/coordinator` reports it after the answer. */
  coordinator: PeerCoordinatorResponse;
}

/**
 * Why no mail leaves this Tower for any peer now: what a fresh send would be refused for.
 * `remote-off` (this Tower's switch), `not-connected` (no registration with Codev Cloud),
 * `not-registered` (Codev Cloud removed the registration), `no-relay` (the cloud has none).
 */
export type PeerQueuePause = 'remote-off' | 'not-connected' | 'not-registered' | 'no-relay';

/** The states of a message on this Tower for another Tower. `held` is waiting; the rest are ends. */
export type PeerOutboxStateName = 'held' | 'accepted' | 'refused' | 'dismissed' | 'expired';

/** A message on this Tower for another Tower (Spec 1967), as `afx inbox` and `afx inbox show` report it. */
export interface PeerOutboxMessage {
  /** The message id: the id the send printed, and the handle `afx inbox show|dismiss <id>` takes. */
  id: string;
  /** The recipient's full address, `afx://<tower>/<address>`. */
  to: string;
  peerTowerId: string;
  /** The peer's current name, as this Tower last listed it; `null` if it has not been listed. */
  peerName: string | null;
  /** The sending agent; `null` when it had none. */
  fromAgent: string | null;
  /** The sending workspace, as the send gave it. */
  workspacePath: string;
  /** The send time, fixed across retries; the 30-day lifetime runs from it. */
  sentAt: number;
  /** When its lifetime ends, epoch ms. */
  expiresAt: number;
  state: PeerOutboxStateName;
  /**
   * While held: why it waits, the last answer's reason (`tower-offline`, `rate-limited`, …),
   * `not-verified`, or `queued` before its first attempt. Once ended: the last answer's reason,
   * or the state.
   */
  reason: string;
  /** The last answer's outcome; `null` before any answer. */
  lastOutcome: PeerOutcome | null;
  /** Relay calls made for it. */
  attempts: number;
  /** For the next message its peer's queue sends: when it is tried next, epoch ms. `null` for the rest. */
  nextAttemptAt: number | null;
  /** Its relay call is in flight now, so it cannot be dismissed until the answer comes. */
  inFlight: boolean;
  resolvedAt: number | null;
}

/** `GET /api/peer/outbox?workspace=<path>`: the messages from that workspace waiting on this Tower for a peer, oldest first. */
export interface PeerOutboxResponse {
  /** Why none of them leaves now; `null` when the queues run. */
  paused: PeerQueuePause | null;
  messages: PeerOutboxMessage[];
}

/** One row of this Tower's record of cross-Tower attempts (`GET /api/peer/log`). It never carries a body. */
export interface PeerLogEntry {
  direction: 'outbound' | 'inbound';
  /** When it happened; for a counted row, the first attempt of its minute. */
  at: number;
  /** For a counted row, the last attempt of its minute; otherwise `at`. */
  lastAt: number;
  /** How many attempts the row stands for. More than one only for a counted row. */
  count: number;
  /** A flood, counted rather than recorded one by one: requests that did not verify, and rate-limited ones. */
  aggregate: boolean;
  /** `null` for a counted row. */
  kind: PeerRequestKind | null;
  /** The other Tower, as this Tower names it now (its current name, else the name recorded, else its id); `null` when unknown. */
  peer: string | null;
  peerTowerId: string | null;
  /** For a request that did not verify before its sender was known: the tunnel session it came on. */
  tunnelSession: string | null;
  messageId: string | null;
  from: string | null;
  to: string | null;
  payloadSize: number | null;
  outcome: PeerOutcome;
  reason: string | null;
  /**
   * A query's read (Spec 2125 section 8): `addresses` for discovery, else the read's name; `null`
   * for a message, and for a query recorded before this or refused before its payload was read.
   * A counted row keeps it, so a minute of one read is counted apart from discovery's. Absent from
   * a Tower older than this field.
   */
  read: PeerQueryWhat | null;
  /** An answered query's size in bytes, never its content; `null` otherwise. Absent from a Tower older than this field. */
  answerSize: number | null;
  /**
   * Inbound: which grant subject admitted it (Spec 2125), `coordinator` only when the role was
   * needed, i.e. no grant to the sending Tower itself admitted it; `null` for a request no grant
   * admitted, an outbound one, and a row recorded before this. Absent from a Tower older than this field.
   */
  admittedBy: PeerGrantSubjectName | null;
  /**
   * For an outbound message, the message's own state here now, beside what this call got: an
   * answer received under a registration since replaced is recorded as the call got it, while
   * the message stays held (`registration-changed`). `null` for the rest, and once the message
   * has been pruned.
   */
  message: { state: PeerOutboxStateName; reason: string } | null;
}

/**
 * A change of the account's coordinator this Tower observed (Spec 2125 section 2), as `afx peer log`
 * shows it: "the account's coordinator is now devvm, was mbp".
 */
export interface PeerCoordinatorChangeView {
  /** When it was observed: a statement's issue time, or when a listing arrived here. */
  at: number;
  /** The Tower that held the role before, as this Tower names it now; `null` when none was remembered. */
  from: string | null;
  fromTowerId: string | null;
  /** The Tower that holds it now, as this Tower names it now; `null` when a listing named no coordinator. */
  to: string | null;
  toTowerId: string | null;
  /** What it was observed in: a verified statement, or a peer listing. */
  source: 'statement' | 'listing';
}

/** `GET /api/peer/log[?tower=<tower-ref>][&limit=<n>]`: the record, newest first, with the marks set now. */
export interface PeerLogResponse {
  entries: PeerLogEntry[];
  /**
   * The changes of the account's coordinator in the window the entries cover (all of them when no
   * older entry exists), newest first; with `tower`, those that Tower was part of. Absent from a
   * Tower older than this field.
   */
  coordinatorChanges: PeerCoordinatorChangeView[];
  /** There are older rows than those returned. */
  truncated: boolean;
  /** The marks set now on the peers in the log's scope, with the peer each is on. */
  marks: Array<PeerMarkView & { peerTowerId: string; peer: string }>;
  /** See {@link PeerTowersResponse.clockSkewSince}. */
  clockSkewSince: number | null;
}

// --- Tunnel (GET /api/tunnel/status) ---

/**
 * The `lastFailure` a Tower reports while the service refuses its sign-ins as rate limited (issue
 * #2180). Rate limited is not a state of its own: the Tower is `disconnected` with this failure.
 * The tunnel client sets it; the status route's notice and the Overview's machine line (issue
 * #2193) read it.
 */
export const RATE_LIMITED_FAILURE = 'auth rejected: rate_limited';

export interface TunnelStatus {
  /** False for a deregistered registration, whose credentials stay on disk (Issue #1871). */
  registered: boolean;
  /**
   * `displaced` (issue #2180): another Tower signed in with this registration; this one waits and
   * tries again on a slow curve (15 min, 30 min, then every 60), not the normal back-off.
   */
  state: 'disconnected' | 'connecting' | 'connected' | 'auth_failed' | 'deregistered' | 'displaced' | 'error';
  uptime: number | null;
  /**
   * Why the connection is down, while it is: the client's last failure (sanitized), e.g.
   * {@link RATE_LIMITED_FAILURE}; null once connected. Absent from a Tower that predates it.
   */
  lastFailure?: string | null;
  /**
   * Issue #2180: connections in a row the service closed within a minute of sign-in, and when the
   * first signed in (ISO); null while the link is not flapping. Absent from a Tower that predates it.
   */
  flapping?: { closes: number; since: string } | null;
  /**
   * Issue #2180: since when another Tower's sign-in displaced this one (ISO), and the slow
   * retries it has made since; null once a connection lasts, or never displaced.
   */
  displaced?: { since: string; tries: number } | null;
  /** When the client tries to connect next (ISO), while it waits to; null otherwise. */
  nextAttemptAt?: string | null;
  /**
   * Issue #2180: what is wrong with the cloud connection, in words and with the remedy (displaced,
   * rate limited, flapping); null when nothing is. Absent from a Tower that predates it.
   */
  notice?: string | null;
  towerId: string | null;
  /** The cloud's slug: the routing identity in `/t/<slug>/` (Issue #1871). */
  towerName: string | null;
  /** The cloud's display name, when known (Issue #1871). */
  displayName?: string | null;
  serverUrl: string | null;
  accessUrl: string | null;
  /** When the cloud rejected the key after it had connected (Issue #1871). */
  deregisteredAt?: string;
}

// --- Tower version (GET /api/version) ---

/**
 * Response of `GET /api/version` — the version of the *currently running*
 * Tower process, read from its in-memory `package.json` at boot (#983).
 *
 * Distinct from the installed CLI version (`codev --version`, which inspects
 * the on-disk binary): after an `npm install -g` upgrade without a Tower
 * restart, the two diverge. The VS Code preflight probes this endpoint to
 * detect that divergence and prompt a restart.
 */
export interface TowerVersionInfo {
  /** Semver of the in-memory Tower process. */
  version: string;
  /** ISO-8601 timestamp of when this Tower process started. */
  startedAt: string;
  /** #2322: what the running Tower was built from, read when it started. Absent from an older Tower. */
  build?: CodevBuild;
  /**
   * #2322: one line when the build installed now is not the one this Tower started with (a restart
   * makes it live), or when the installed files could not be read to tell; null when they match.
   * Read from disk per request, so `GET /api/version` carries it and the liveness route does not.
   */
  notLive?: string | null;
}

/** What a Codev build was made from (#2322), as its build stamp records it. */
export interface CodevBuild {
  /** The package version. */
  version: string;
  /** The full commit; null when not recorded: no stamp, or one whose source tree is unknown. */
  commit: string | null;
  /** Whether the sources held changes `commit` does not; null when not recorded. */
  uncommitted: boolean | null;
  /** When it was built (ISO-8601); null when not recorded. */
  builtAt: string | null;
  /** Why the stamp could not be read; null when it was read, or when there is none. */
  unreadable: string | null;
}

// --- Launch profiles (Spec 2178) ---

/**
 * One entry of `afx profiles --json`: what a workspace can start a builder or an architect on.
 * `default` (the workspace's `shell.*` command) comes first, once per role; then each profile.
 */
export interface LaunchProfileListing {
  /** The profile's name, or `default`. */
  name: string;
  /** The roles it can start. */
  for: Array<'builder' | 'architect'>;
  /** The harness it names; null for a `default` whose command names none. */
  harness: string | null;
  /** `person` when starting on it needs `--a-human-explicitly-approved-this`. */
  choose: 'anyone' | 'person';
  /** The config file it came from; for `default`, the `shell.*` settings and their files. */
  definedIn: string;
  /** Whether a start on it would pass Codev's checks here (on this CLI's PATH). */
  startsHere: boolean;
  /** The refusal when it would not start; for `default`, a held-mail notice it would print, else null. */
  why: string | null;
}

/**
 * What a start asks Tower to run an architect on (Spec 2178 R2): a profile by name (`default` for
 * the workspace's `shell.*` command), or a one-off command with the harness that drives it. Sent as
 * `launch` to `POST /api/workspaces/:path/architects` and as `mainLaunch` to `POST
 * /api/workspaces/:path/activate`. Tower checks it (R3, R4) before anything is created.
 */
export interface LaunchChoiceRequest {
  /** A profile's name, or `default`. Not with `command`. */
  profile?: string;
  /** A one-off's program and its arguments, as argv. Needs `harness`. */
  command?: string[];
  /** The harness that drives a one-off. Only with `command`. */
  harness?: string;
  /** R3: `--a-human-explicitly-approved-this` was given (a person named this choice). */
  approved?: boolean;
}

// --- Tower liveness (GET /health/live) ---

/** The route CLI commands probe to tell a busy Tower from one that is not running (#1977). */
export const TOWER_LIVENESS_ROUTE = '/health/live';

/**
 * Response of `GET /health/live` (#1977): built from what the Tower process already holds, with
 * no instance list, no process census and no database read, so a probe adds no load to a Tower
 * whose event loop is already starved. `GET /health` keeps the census for the callers that want
 * it. A Tower from before this route answers it with its catch-all 404.
 */
export interface TowerLiveness extends Omit<TowerVersionInfo, 'notLive'> {
  status: 'healthy';
  /**
   * The global.db schema version this Tower's code migrates to at boot: a constant of the
   * running code, not a value read from the database.
   */
  schemaVersion: number;
}

// --- Analytics (GET /api/analytics) ---

export interface ProtocolStats {
  count: number;
  avgWallClockHours: number | null;
  avgAgentTimeHours: number | null;
}

/**
 * Why a mailbox row is held, as every surface reports it (Spec 1313):
 * - `busy`, `no-profile`, `no-live-pty`: the render gate's verdict (see `HeldMessage.reason`);
 * - `held-for-release` (Spec 1967): mail from another Tower that a hold-for-release grant
 *   admitted, or whose grant or switch no longer allowed delivery. Nothing delivers it until a
 *   human releases it with `afx inbox release`.
 */
export type HeldMailReason = 'busy' | 'no-profile' | 'no-live-pty' | 'held-for-release';

/**
 * What Tower knows about a recipient whose mail is held `no-live-pty` (Issue #2182). It comes
 * from the registry lookup that delivery used. The sdk's `noSessionHold` turns it into words.
 */
export interface NoSessionFacts {
  /**
   * What the recipient is, from Tower's registry: a `builder` has a builder row or a builder
   * terminal; a `shell` is a shell terminal (a shell exists only as one); `other` is neither, such
   * as a shell whose terminal is gone. Only a builder has a resume command.
   */
  kind: 'builder' | 'shell' | 'other';
  /**
   * Tower's workspace registry still lists a terminal for it, though no live session is behind
   * it: the session ended without being stopped. False when none is listed: a builder is then
   * stopped (its terminal closed, or not resumed since a Tower restart).
   */
  listed: boolean;
  /** A builder's command to start it again, `afx spawn <issue|id> --resume`; null for any other. */
  resume: string | null;
}

/** Issue #2189: why one agent's counted held mail is held, as `OverviewData.heldReasons` serves it. */
export interface HeldAgentReason {
  /** The agent's address name as its mail is addressed (the map's key is this, lowercased). */
  agent: string;
  /** The gate's reason on its newest counted held row; null when that row has none. */
  reason: HeldMailReason | null;
  /** True when any of its counted held rows has crossed the escalation age. */
  escalated: boolean;
  /** For a `no-live-pty` hold: what Tower's registry says about the recipient. Absent otherwise. */
  session?: NoSessionFacts;
  /**
   * For a `no-profile` hold: the recipient's kind, whose harness setting is one of the two fixes;
   * null when it is neither an architect nor a builder. Absent otherwise. The configured kinds, as
   * Tower's own lookup types them; an overview is a workspace's, so it never holds the Machine
   * Manager's mail, which is machine scope.
   */
  agentKind?: 'architect' | 'builder' | 'machine-manager' | null;
  /**
   * Issue #2214: true when Tower has found no input box on the recipient's screen for the liveness
   * threshold, and finds none now (the sdk's `NO_INPUT_BOX_WORDS`). Read live per request; absent
   * otherwise, and from an older Tower.
   */
  noInputBox?: true;
  /**
   * Issue #1897: beside `noInputBox`, true when the recipient's session process is older than Issue
   * #2234's fix and can drop the end of a redraw on its way to Tower (the sdk's
   * `OLD_SESSION_PROCESS_WORDS`, which a surface shows in place of `NO_INPUT_BOX_WORDS`). Absent
   * otherwise, and from an older Tower.
   */
  predatesOutputFix?: true;
}

/**
 * Issue 1450: one currently-*held* mailbox row as `GET /api/inbox` projects it —
 * the payload behind `afx inbox` and the dashboard's held-mail popover.
 *
 * **Metadata only, never the body** (Spec 1313 redaction rule). The message body
 * travels only over the live terminal stream on delivery, or through the separate
 * single-row `GET /api/inbox/:id` that backs `afx inbox show <id>`. Nothing that
 * consumes this type can leak a body, because no body is here to leak.
 *
 * **Held vs scheduled — these rows do NOT all count toward `OverviewData.heldCount`.**
 * The list comes from `listHeld`, which returns every `status = 'held'` row. The count
 * comes from `heldSummaryForWorkspace`, which additionally requires
 * `not_before IS NULL OR not_before <= now` — a pre-due `--delay` send is "scheduled,
 * not stuck" and deliberately does not inflate the attention count. So
 * `heldCount <= inbox.length`, always, by design. A UI showing both must group them
 * (`afx inbox` labels pre-due rows `scheduled`) rather than pretend the numbers match.
 */
export interface HeldMessage {
  /** Mailbox row id — the handle `afx inbox show|dismiss <id>` takes. */
  id: string;
  /**
   * Normalized (realpath) workspace root the row was enqueued under; null for machine-scope
   * mail, addressed to the Machine Manager (Spec 2041).
   */
  workspacePath: string | null;
  /** Recipient agent (builder roleId or architect name). */
  toAgent: string;
  /** Sending agent; `null` for rows with no recorded sender (rendered as `?`). */
  fromAgent: string | null;
  /**
   * Why it is held: the render gate's `'busy' | 'no-profile' | 'no-live-pty'`, or
   * `'held-for-release'` for remote mail held for a human's release (Spec 1967); `null` if unset.
   */
  reason: HeldMailReason | null;
  /**
   * The gate's detail behind a `busy` reason (Issue #1482):
   * `'user-text'` — a draft or menu occupies the composer; a human is at the line and the hold
   * clears by itself. `'tower-frame'` (Issue #2427) — the line starts with a message Tower itself
   * delivered to that agent, left there unsubmitted or put back by the app; no person typed it,
   * it does NOT clear by itself, and Tower sends no key there: a person submits or clears it.
   * `'recent-input'` (Issue #1473) — the composer is EMPTY but input landed
   * within the input-settle window (a keystroke, a click, or an ungated `--interrupt`/
   * `--escape` write); also self-clearing, and distinct from `user-text` in that no draft
   * exists to be corrupted. `'composer-redraw'` (Issue #1664) — the composer is EMPTY but its
   * rendered region moved within the settle window (a turn-end redraw, a rotating placeholder,
   * a resize); also self-clearing, and NOT raised for the recipient merely producing output
   * elsewhere on the screen, which is safe to write onto. `'no-region-end'` /
   * `'no-composer-marker'` — the classifier could not verify the composer at all (a drifted
   * profile, a torn frame, or Tower's dimensions diverging from the real PTY); this hold does
   * NOT clear on its own. Spec 2104 (F1): `'first-run:folder-trust'`, `'first-run:onboarding'`,
   * `'first-run:bypass-permissions-warning'`, `'sign-in'` — a harness first-run screen the gate
   * positively identified; it clears once a person answers it (worded by the sdk's
   * `firstRunWords`).
   * `null` for a non-gate hold (`no-live-pty`, `no-profile`) and once delivered.
   */
  detail: string | null;
  /** True once the row has crossed the escalation age. A pre-due row never escalates. */
  escalated: boolean;
  /** Enqueue time, epoch ms — the basis for the displayed age. */
  createdAt: number;
  /**
   * Due time of a pre-due delayed (`--delay`) send, epoch ms; `null` = deliver ASAP.
   * `notBefore > now` marks the row SCHEDULED: excluded from `heldCount`, rendered
   * with a countdown rather than an age.
   */
  notBefore: number | null;
  /**
   * Spec 1967: for mail from another Tower, its sender as the message's header names it
   * (`afx://mbp/codev:architect:main`); `null` for local mail, whose sender is `fromAgent`.
   * Absent from a Tower older than Spec 1967.
   */
  remoteSender?: string | null;
  /** Spec 1967: for mail from another Tower, the sending Tower's owner, when its statement named one. */
  remoteOwnerEmail?: string | null;
  /**
   * Issue #2214: true when Tower has found no input box on the recipient's screen for a while (as
   * `HeldAgentReason.noInputBox`); `detail` still reads `no-composer-marker` or `no-region-end`.
   * Absent otherwise, and from an older Tower.
   */
  noInputBox?: true;
  /**
   * Issue #1897: beside `noInputBox`, true when the recipient's session process is older than Issue
   * #2234's fix (the sdk's `OLD_SESSION_PROCESS_WORDS`, shown in place of `NO_INPUT_BOX_WORDS`).
   * Absent otherwise, and from an older Tower.
   */
  predatesOutputFix?: true;
}

/** Body of `POST /api/inbox/:id/release` (Spec 1967): refused unless `humanApproved` is `true`. */
export interface InboxReleaseRequest {
  humanApproved?: boolean;
}

/** The 200 response of `POST /api/inbox/:id/release`: the message is now ordinary held mail, delivered through the gate. */
export interface InboxReleaseResponse {
  id: string;
  /** The recipient's workspace; null for the Machine Manager's mail, machine scope (Issue #2105). */
  workspacePath: string | null;
  toAgent: string;
}

/**
 * The 200 response of `POST /api/inbox/:id/dismiss`. `kind` says what was dismissed: a mailbox
 * row (mail for an agent here, held for release included), or a message waiting here for a
 * peer (`outbox`, Spec 1967), which is then never sent.
 */
export interface InboxDismissResponse {
  ok: true;
  kind: 'mailbox' | 'outbox';
  /** For a message waiting for a peer, the peer's name as this Tower last listed it. */
  peer?: string | null;
}

export interface AnalyticsResponse {
  timeRange: '24h' | '7d' | '30d' | 'all';
  activity: {
    prsMerged: number;
    medianTimeToMergeHours: number | null;
    issuesClosed: number;
    medianTimeToCloseBugsHours: number | null;
    projectsByProtocol: Record<string, ProtocolStats>;
  };
  consultation: {
    totalCount: number;
    totalCostUsd: number | null;
    costByModel: Record<string, number>;
    avgLatencySeconds: number | null;
    successRate: number | null;
    byModel: Array<{
      model: string;
      count: number;
      avgLatency: number;
      totalCost: number | null;
      successRate: number;
    }>;
    byReviewType: Record<string, number>;
    byProtocol: Record<string, number>;
  };
  errors?: {
    github?: string;
    consultation?: string;
  };
}
