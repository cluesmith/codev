/**
 * The Site view's two reads (Spec 2045), beside the machine report `SiteStatus`. Both are machine
 * scope, answered by Tower, and read by the landing page's Site view:
 *
 * - `GET /api/site/agents` → `SiteAgentsReport`: every known workspace and, for each running one,
 *   its architects and builders with exactly the facts the Site view's tree shows. Built from the
 *   same functions the workspace overview uses, so a builder's phase, gate, owner, served state and
 *   PR are the same facts everywhere. It never waits on the forge: what only the forge knows (an
 *   issue's title, a PR's draft flag) comes from what Tower already holds, or is reported unknown.
 * - `GET /api/site/decisions` → `SiteDecisionsReport`: each running workspace's Decisions file, as
 *   the dashboard's Decisions tab parses it. Tower caches each file's parse by modification time,
 *   size and inode, so a read with nothing changed costs a path resolution and a `stat` per file.
 *
 * A figure that cannot be read is `null` with its reason beside it, never omitted. One workspace that
 * cannot be read never fails the whole read: its own `error` or `reason` says why.
 */

import type { DecisionsDocument, PlanPhase } from './api.js';
import type { ServedAgentState } from './agent-state.js';

// ---------------------------------------------------------------------------
// GET /api/site/agents
// ---------------------------------------------------------------------------

export interface SiteAgentsReport {
  /** When Tower built this answer (ISO 8601). */
  generatedAt: string;
  /**
   * Whether the Codev IDE can be opened from this page now. Through Codev Cloud this needs the IDE
   * server to be answering on its port, and that check's answer is held for about 10 s.
   */
  ide: SiteIdeAvailability;
  /** Every workspace Tower knows, running or not. */
  workspaces: SiteAgentsWorkspace[];
}

export interface SiteIdeAvailability {
  available: boolean;
  /** Why it is not available, for a person; null when it is. */
  reason: string | null;
}

export interface SiteAgentsWorkspace {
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
  architects: SiteArchitectRow[];
  /** Its live builders. Empty for a stopped workspace. */
  builders: SiteBuilderRow[];
}

export interface SiteArchitectRow {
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
}

export interface SiteBuilderRow {
  /** The builder's id, as its worktree is named (`aspir-2045`). */
  id: string;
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
  /** Porch's progress, 0–100. */
  progress: number;
  /** The human gate it waits at (`pr`, `plan-approval`, …); null when none. */
  blockedGate: string | null;
  /** When that gate was requested (ISO 8601); null when none or unknown. */
  blockedSince: string | null;
  /** The architect recorded as its spawner; null when none is recorded. */
  spawnedByArchitect: string | null;
  worktreePath: string;
  /** Its latest PR, from `status.yaml`'s `pr_history`; null when it has none. */
  pr: SiteBuilderPr | null;
  /** Its served attention state (Spec 1595); null when Tower serves none. */
  agentState: ServedAgentState | null;
  /** Its session's last PTY output (ISO 8601); null when unknown. */
  lastDataAt: string | null;
}

export interface SiteBuilderPr {
  number: number;
  /** Whether porch recorded it merged. */
  merged: boolean;
  /** Whether it is a draft, from the PR list Tower already holds; null when that is not known. */
  draft: boolean | null;
}

// ---------------------------------------------------------------------------
// GET /api/site/decisions
// ---------------------------------------------------------------------------

export interface SiteDecisionsReport {
  /** When Tower built this answer (ISO 8601). */
  generatedAt: string;
  /** Each running workspace. */
  workspaces: SiteDecisionsWorkspace[];
}

/**
 * A Decisions file's `## Open` section, as the Decisions tab's parser gives it: every item, ruled
 * ones included, so a held draft can be worded as the tab words it. The `## Ruled` history is left
 * out: the Site view never shows it, and it is the bulk of a long-lived file.
 */
export type SiteDecisionsOpen = Omit<DecisionsDocument, 'ruledMarkdown'>;

export interface SiteDecisionsWorkspace {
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
  open: SiteDecisionsOpen | null;
  /** Why `hasFile` or `open` is null other than for a missing file, for a person; null otherwise. */
  reason: string | null;
}
