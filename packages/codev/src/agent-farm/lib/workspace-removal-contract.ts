/**
 * Spec 2041: the contract between `afx workspace remove` and Tower's purge route,
 * `POST /api/workspaces/remove-records`. Kept apart from both so the command does not load
 * Tower's server modules to name the route.
 */

import path from 'node:path';

export const REMOVE_RECORDS_ROUTE = '/api/workspaces/remove-records';

/** The route's request body. */
export interface RemoveRecordsRequest {
  /** The workspace's directory: absolute, its real path while it still exists. */
  workspacePath: string;
  /** Report the check only; change nothing. */
  dryRun?: boolean;
}

/** What Tower knows about a workspace that is to be removed. */
export interface WorkspaceRemovalCheck {
  /** The workspace as Tower keys its records; null when Tower does not know it. */
  workspacePath: string | null;
  /** What still runs for it, one line each; empty when nothing does. */
  remains: string[];
  /** Every other workspace Tower knows (builder worktrees excluded), for the nesting checks. */
  otherWorkspaces: string[];
}

/** How many records of each kind the purge removed, and how much held mail it dismissed. */
export interface PurgeCounts {
  registry: number;
  architects: number;
  builders: number;
  terminalSessions: number;
  fileTabs: number;
  cronTasks: number;
  peerGrants: number;
  heldMailDismissed: number;
}

export type RemoveRecordsRefusal = 'BAD_REQUEST' | 'NOT_KNOWN' | 'RUNNING' | 'DIRECTORY_EXISTS';

export type RemoveRecordsResponse =
  | { ok: true; dryRun: true; check: WorkspaceRemovalCheck }
  | { ok: true; dryRun: false; workspacePath: string; purged: PurgeCounts }
  | { ok: false; code: RemoveRecordsRefusal; error: string; check?: WorkspaceRemovalCheck };

/** True when `candidate` is `root` or inside it. Both must be in one spelling. */
export function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  if (relative === '') return true;
  // `..foo` is a name inside root; only `..` itself, or `..` then a separator, leaves it.
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
