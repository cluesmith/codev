/**
 * The Machine view's reads (Specs 2045 and 2093), beside the machine report `MachineStatus`. Each is
 * machine scope, answered by Tower, and read by the landing page's Machine view:
 *
 * - `GET /api/machine/agents` → `MachineAgentsReport`: every known workspace and, for each running one,
 *   its architects and builders with exactly the facts the Machine view's tree shows. Built from the
 *   same functions the workspace overview uses, so a builder's phase, gate, owner, served state and
 *   PR are the same facts everywhere. It never waits on the forge: what only the forge knows (an
 *   issue's title, a PR's draft flag) comes from what Tower already holds, or is reported unknown.
 * - `GET /api/machine/decisions` → `MachineDecisionsReport`: each running workspace's Decisions file, as
 *   the dashboard's Decisions tab parses it. Tower caches each file's parse by modification time,
 *   size and inode, so a read with nothing changed costs a path resolution and a `stat` per file.
 * - `GET /api/machine/usage` → `MachineUsageReport` (Spec 2093): the machine's load over 24 h, and the
 *   owner's tokens, time and quota. Everything in it is computed off the request path.
 *
 * A figure that cannot be read is `null` with its reason beside it, never omitted. One workspace that
 * cannot be read never fails the whole read: its own `error` or `reason` says why.
 */

import type { ArchitectNotStarted, DecisionFollowup, DecisionRequests, DecisionsDocument, PlanPhase } from './api.js';
import type { ServedAgentState } from './agent-state.js';
import type { MachineHarnessName } from './machine-status.js';
import type { StuckTerminal } from './stuck.js';

// ---------------------------------------------------------------------------
// GET /api/machine/agents
// ---------------------------------------------------------------------------

export interface MachineAgentsReport {
  /** When Tower built this answer (ISO 8601). */
  generatedAt: string;
  /**
   * Whether the Codev IDE can be opened from this page now. Through Codev Cloud this needs the IDE
   * server to be answering on its port, and that check's answer is held for about 10 s.
   */
  ide: MachineIdeAvailability;
  /** Every workspace Tower knows, running or not. */
  workspaces: MachineAgentsWorkspace[];
}

export interface MachineIdeAvailability {
  available: boolean;
  /** Why it is not available, for a person; null when it is. */
  reason: string | null;
}

export interface MachineAgentsWorkspace {
  path: string;
  name: string;
  /** Whether Tower holds any terminal for it now. */
  running: boolean;
  /** When it was last used (ISO 8601), as the landing page has always shown it; null when unknown. */
  lastUsed: string | null;
  /**
   * Why its agents could not be read (its builders could not be discovered, its terminals not
   * rehydrated); null when they were. When only its builders could not be discovered, its live
   * architects are still listed. The rest of the report is unaffected.
   */
  error: string | null;
  /** Its live architects, `main` first. Empty for a stopped workspace. */
  architects: MachineArchitectRow[];
  /** Spec 2178: its architects that have yet to start, none of them in `architects`. Absent when there are none. */
  architectsNotStarted?: ArchitectNotStarted[];
  /** Its live builders. Empty for a stopped workspace. */
  builders: MachineBuilderRow[];
}

export interface MachineArchitectRow {
  /** The architect's name (`main`, `review`, …). */
  name: string;
  /**
   * Its tab in the workspace's dashboard, as the dashboard names it: `architect` for the first
   * architect listed (`main` whenever it is running; another when it is not), `architect:<name>`
   * for the others. Use this id as given; do not derive it from the name.
   */
  tabId: string;
  /** Its served attention state (Spec 1595); null when Tower serves none. */
  agentState: ServedAgentState | null;
  /** Its session's last PTY output (ISO 8601), for the `working` staleness rule; null when unknown. */
  lastDataAt: string | null;
  /**
   * Issue #2492: the id of its live terminal, to open its session; absent when it has none. Given only
   * while its PTY session is live and writable (the Stuck items' rule), and only on a read path whose
   * caller may already open that terminal on this Tower: the local read with the Tower key, and the
   * read through Codev Cloud while the tunnel is connected to a registered server. Never on a peer
   * Tower's read. An identifier only: never anything read from the terminal.
   */
  terminalId?: string;
  /**
   * Issue #2492: the harness its session runs (`claude`, `codex`, …), as Tower identifies it in that
   * session; given only beside `terminalId`, and absent when Tower does not identify it.
   */
  harness?: string;
}

export interface MachineBuilderRow {
  /** The builder's id, as its worktree is named (`aspir-2045`). */
  id: string;
  /**
   * Issue #2449: its role id, lowercased, the key Tower's terminal registry and Stuck items name it by
   * (`builder-aspir-2045`); null for a builder that has none (a soft-mode worktree of no known pattern).
   */
  roleId: string | null;
  /** Its tab in the workspace's dashboard (its role id); null when it has none. */
  tabId: string | null;
  issueId: string | null;
  /** The issue's title from what Tower holds, else `status.yaml`'s title; null when neither is known. */
  issueTitle: string | null;
  protocol: string;
  /** Display phase: the active plan phase's id where porch has one, else the protocol phase. */
  phase: string;
  /** The coarse protocol phase (`specify`, `plan`, `implement`, `review`, `verify`, …). */
  protocolPhase: string;
  planPhases: PlanPhase[];
  /** Porch's progress, 0–100, computed from the phase. No surface shows it (Spec 2458). */
  progress: number;
  /**
   * Spec 2458: the builder's own estimate (0, 10, … 100); null when it has said nothing. Optional, as
   * the page's validator and reader take it: absent from a Tower older than it.
   */
  estimate?: number | null;
  /**
   * Spec 2492: when the builder last set its estimate (ISO 8601 UTC); null when it has set none.
   * Absent from a Tower older than Spec 2492. Given on every read path: it opens nothing.
   */
  estimateAt?: string | null;
  /**
   * Spec 2492: when the estimate's figure last changed (ISO 8601 UTC); setting the same figure again
   * does not move it. Null when it has set none; absent from a Tower older than Spec 2492.
   */
  estimateChangedAt?: string | null;
  /**
   * Spec 2492: when its current `phase` began (ISO 8601 UTC), from porch's `phase_since`; null when
   * porch has not recorded it (an older porch, soft mode, no porch state). Absent from an older Tower.
   */
  phaseSince?: string | null;
  /**
   * The human gate it waits at (`pr`, `plan-approval`, …); null when none. Spec 1229: a gate whose
   * PR the forge says merged or closed (contract 2) is not waiting, as far as the PR states Tower
   * already holds tell.
   */
  blockedGate: string | null;
  /** When that gate was requested (ISO 8601); null when none or unknown. */
  blockedSince: string | null;
  /** The architect recorded as its spawner; null when none is recorded. */
  spawnedByArchitect: string | null;
  worktreePath: string;
  /** Its latest PR, from `status.yaml`'s `pr_history`; null when it has none. */
  pr: MachineBuilderPr | null;
  /** Its served attention state (Spec 1595); null when Tower serves none. */
  agentState: ServedAgentState | null;
  /** Its session's last PTY output (ISO 8601); null when unknown. */
  lastDataAt: string | null;
  /**
   * Issue #2492: the id of its live terminal, to open its session; absent when it has none. Given only
   * while its PTY session is live and writable (the Stuck items' rule), and only on a read path whose
   * caller may already open that terminal on this Tower: the local read with the Tower key, and the
   * read through Codev Cloud while the tunnel is connected to a registered server. Never on a peer
   * Tower's read. An identifier only: never anything read from the terminal.
   */
  terminalId?: string;
  /**
   * Issue #2492: the harness its session runs (`claude`, `codex`, …), as Tower identifies it in that
   * session; given only beside `terminalId`, and absent when Tower does not identify it.
   */
  harness?: string;
}

export interface MachineBuilderPr {
  number: number;
  /**
   * Whether the forge says it merged (Spec 1229, contract 3), as far as the PR states Tower's
   * overview already holds tell; when they do not, whether an older porch recorded it merged.
   */
  merged: boolean;
  /** Whether it is a draft, from the PR list Tower already holds; null when that is not known. */
  draft: boolean | null;
}

// ---------------------------------------------------------------------------
// GET /api/machine/decisions
// ---------------------------------------------------------------------------

export interface MachineDecisionsReport {
  /** When Tower built this answer (ISO 8601). */
  generatedAt: string;
  /** #2155: the version of the decisions routes this Tower serves (`DECISIONS_API`). Absent from a Tower that predates it. */
  decisionsApi?: number;
  /** Each running workspace. */
  workspaces: MachineDecisionsWorkspace[];
  /**
   * Spec 2294: the Machine Manager's record while it is stuck, else null. Laid over this Tower's own
   * read for its page; absent from another Tower's read and from an older Tower.
   */
  machineManagerStuck?: StuckTerminal | null;
}

/**
 * A Decisions file's `## Open` section, as the Decisions tab's parser gives it: every item, ruled
 * ones included, so a held draft can be worded as the tab words it. The `## Ruled` history is left
 * out: the Machine view never shows it, and it is the bulk of a long-lived file.
 */
export type MachineDecisionsOpen = Omit<DecisionsDocument, 'ruledMarkdown' | 'requests' | 'stuck'>;

export interface MachineDecisionsWorkspace {
  path: string;
  name: string;
  /**
   * Whether it has a Decisions file at its configured path; null when that cannot be told (an
   * invalid configured path, an unreadable directory).
   */
  hasFile: boolean | null;
  /**
   * The configured path, relative to the workspace root, whenever it could be resolved: with a file,
   * without one, and when the file is there but cannot be read. Null when the configured path itself
   * is invalid (then `reason` says why). Whenever `open` is set, it equals `open.path`: both are the
   * configured path as the Decisions tab displays it.
   */
  filePath: string | null;
  /** The file's open section, its version included; null when there is no file or it could not be read. */
  open: MachineDecisionsOpen | null;
  /** Why `hasFile` or `open` is null other than for a missing file, for a person; null otherwise. */
  reason: string | null;
  /**
   * Spec 2269: the workspace's requests to its `main` architect, open and tracked, whether or not it has a
   * Decisions file (so with `open: null` too). Laid over this Tower's own read for its page; absent
   * from another Tower's read and from an older Tower.
   */
  requests?: DecisionRequests;
  /**
   * Spec 2462: full threads for this Tower's own page, not the peer or CLI projection.
   * In the machine report follow-ups live here at workspace level, never inside requests.
   */
  followups?: DecisionFollowup[];
  /**
   * Spec 2294: the workspace's stuck terminals, oldest first, whether or not it has a Decisions file
   * (its `open` does not repeat them). Laid over this Tower's own read for its page; absent from
   * another Tower's read and from an older Tower.
   */
  stuck?: StuckTerminal[];
  /**
   * Issue #2403: this Tower takes this workspace's terminal sockets through Codev Cloud's tunnel
   * without the key in the browser, from the page of the Codev Cloud server it is registered with.
   * Per workspace, so that it survives a host joining the reports of several Towers. Laid over this
   * Tower's own read; absent from another Tower's read and from an older Tower.
   */
  terminalOverTunnel?: true;
}

// ---------------------------------------------------------------------------
// GET /api/machine/usage (Spec 2093 R10)
// ---------------------------------------------------------------------------

/**
 * The machine's load over the last 24 hours and the owner's own usage: what the Tower page's
 * Overview charts and tabulates. Machine scope, behind the key like the other machine reads, and
 * answered through Codev Cloud's tunnel as they are. Its figures are the owner's own: they are on
 * this read only, never on `GET /api/machine` (so never on `afx machine` or the Machine Manager's tools).
 */
export interface MachineUsageReport {
  /** When Tower built this answer (ISO 8601). */
  generatedAt: string;
  load: MachineLoadHistory;
  /** The owner's tokens, time and quota; null only with `usageReason`. */
  usage: MachineUsage | null;
  /** Why `usage` is null, for a person ("not read: under a test"); null when it is set. */
  usageReason: string | null;
}

/**
 * Tower's samples of the machine (R6): the 1-minute load average and memory in use (total minus
 * the available figure `GET /api/machine` reports), taken every 60 s from Tower's start and kept in
 * memory for 24 h. A restart starts them again.
 */
export interface MachineLoadHistory {
  /** The first sample of this run (ISO 8601); null before it. */
  since: string | null;
  /** The width of each bucket: five minutes. */
  bucketMinutes: 5;
  /** Logical CPUs: the load's reference line. */
  cpus: number;
  /** Physical memory in bytes: the memory's reference line. */
  memoryTotal: number;
  /** Why the load is null in every sample (Windows keeps no load averages); null when it is kept. */
  loadReason: string | null;
  /**
   * Each 5-minute bucket of the last 24 h that holds a sample, oldest first, aligned to the epoch.
   * Each holds its samples' peak, so a spike is never averaged away; a figure no sample in the
   * bucket could read is null (a gap in the chart). A bucket with no sample is absent.
   */
  buckets: MachineLoadBucket[];
  /** The latest sample; null before the first. */
  latest: MachineLoadSample | null;
}

export interface MachineLoadBucket {
  /** The bucket's start (ISO 8601). */
  at: string;
  loadPeak: number | null;
  /** Bytes. */
  memoryUsedPeak: number | null;
}

export interface MachineLoadSample {
  /** When it was taken (ISO 8601). */
  at: string;
  load: number | null;
  /** Bytes; null when the memory read failed. */
  memoryUsed: number | null;
}

/** The owner's usage over the window (R3–R5, R7). */
export interface MachineUsage {
  /** The window's start: a 6-minute block boundary (R4). */
  windowStart: string;
  windowEnd: string;
  /** Every workspace with tokens or minutes in the window; `path` null is "not in a workspace". */
  rows: MachineUsageRow[];
  tokens: {
    /** R3's cell states. */
    state: 'read' | 'reading' | 'partial' | 'unreadable';
    /** When the last refresh finished; null before the first. */
    asOf: string | null;
    sources: MachineTokenSource[];
  };
  time: {
    state: 'read' | 'unsaved' | 'unreadable';
    /** The record's oldest block, when it is younger than the window; null otherwise. */
    since: string | null;
    reason: string | null;
    /**
     * Issue #2113: this Tower's reporting of the counts to Codev Cloud, while `tower.reportTime` is
     * on; null while it is off. Absent from a Tower that predates it.
     */
    reporting?: TimeReporting | null;
  };
  quota: MachineHarnessQuota[];
}

/**
 * Issue #2113: how this Tower's reporting of the owner's time to Codev Cloud stands, while it is on.
 * Served by the usage read and by `GET /api/tunnel/status` (`afx tower status`).
 */
export interface TimeReporting {
  /** When the service last accepted rows (ISO 8601); null when it has not since the record's oldest row. */
  lastSentAt: string | null;
  /** Closed blocks with input still to be sent; null when the record could not be read (see `problem`). */
  owedBlocks: number | null;
  /** Why nothing is being sent now, for a person; null while sending works. */
  problem: string | null;
  /** When Tower will try again, when the service asked it to wait (ISO 8601); null otherwise. */
  nextTryAt: string | null;
}

export interface MachineUsageRow {
  path: string | null;
  /** The sources read only. */
  tokens: Array<{ harness: 'claude' | 'codex'; input: number; cachedInput: number; output: number }>;
  minutes: number;
}

export interface MachineTokenSource {
  harness: 'claude' | 'codex' | 'gemini' | 'opencode';
  /** `not-recorded`: the harness keeps no records Codev can read (Gemini, OpenCode). */
  state: 'read' | 'reading' | 'unreadable' | 'not-recorded';
  /** Why, for a person; on a read source also "2 files could not be read". */
  reason: string | null;
}

export interface MachineHarnessQuota {
  harness: MachineHarnessName;
  state: 'read' | 'reading' | 'stale' | 'refused' | 'changed' | 'signed-out' | 'unavailable' | 'unreadable' | 'off';
  /** For a person, for every state but `read` and `reading`. */
  reason: string | null;
  /** `refused`, `changed`: when Tower will try again (ISO 8601). */
  nextTryAt: string | null;
  /** The current account first; empty before a first reading. */
  accounts: MachineQuotaAccount[];
  /**
   * Gemini only (R8): when Tower's own latest `agy usage` answered (ISO 8601), which makes agy
   * signed in whatever the quota's state (a reading, an API-key sign-in, an answer of another
   * shape); null when none has, or the latest failed. Absent for the other harnesses.
   */
  signedInAt?: string | null;
}

export interface MachineQuotaAccount {
  /** An email (Claude), "…a1b2" (Codex); null when there is none (Gemini). */
  label: string | null;
  /** Signed in now (Claude, Gemini), or the current sign-in (Codex). */
  current: boolean;
  /**
   * Issue #2452: a short one-way digest of the provider's own identifier for the account (Claude's
   * `accountUuid`, Codex's account id), so a reader can tell that two machines are signed in to the
   * same account without learning which: 16 hex digits. Null where the provider gives none (Gemini, or
   * a Claude sign-in without an account id). Absent from a Tower older than #2452.
   */
  accountKey?: string | null;
  plan: string | null;
  /** When this reading was taken (ISO 8601). */
  asOf: string;
  groups: Array<{
    /** Gemini's model groups; null for Claude and Codex. */
    name: string | null;
    windows: MachineQuotaWindow[];
  }>;
}

/** One quota window: "5-hour", "weekly", "weekly · Opus". */
export interface MachineQuotaWindow {
  label: string;
  /** The share used, as a percentage; null when no window is open (Claude's null `five_hour`). */
  usedPercent: number | null;
  /** When it resets (ISO 8601); null when the answer gives no time. */
  resetsAt: string | null;
}
