/**
 * Spec 2041: the contract between `afx workspace remove` and Tower's purge route,
 * `POST /api/workspaces/remove-records`. Kept apart from both so the command does not load
 * Tower's server modules to name the route.
 */

import path from 'node:path';
import type { WorkspaceLookup } from '../utils/workspace-address.js';

export const REMOVE_RECORDS_ROUTE = '/api/workspaces/remove-records';

/** The route's request body. */
export interface RemoveRecordsRequest {
  /** The workspace's directory: absolute, its real path while it still exists. */
  workspacePath: string;
  /** Report the check only; change nothing. */
  dryRun?: boolean;
  /**
   * With `dryRun`: the argument as the person wrote it, which Tower also looks up as a
   * workspace's name, as `afx send` looks up a workspace (`findRegisteredWorkspace`). The
   * answer is {@link WorkspaceRemovalCheck.named}.
   */
  name?: string;
  /**
   * Issue #2362: forget the workspace's records and leave its directory, for an entry at a protected
   * place only (`lib/workspace-places.ts`), which Tower checks for itself. With `dryRun`, the check
   * counts only what runs of the workspace itself (see `workspaceRemains`).
   */
  recordsOnly?: boolean;
}

/** What Tower knows about a workspace that is to be removed. */
export interface WorkspaceRemovalCheck {
  /** The workspace as Tower keys its records; null when Tower does not know it. */
  workspacePath: string | null;
  /** What still runs for it, one line each; empty when nothing does. */
  remains: string[];
  /** Every other workspace Tower knows (builder worktrees excluded), for the nesting checks. */
  otherWorkspaces: string[];
  /**
   * Mail its agents sent that has not left yet, which the purge cancels (architect's ruling,
   * 2 Dec 2026). Absent from a Tower older than this, which cancels none.
   */
  unsent?: UnsentMail;
  /** The workspace {@link RemoveRecordsRequest.name} names, or why none; present when a name was asked. */
  named?: WorkspaceLookup;
  /**
   * Spec 2104 C7: the workspace's import record, when it came by `afx workspace import`. Absent
   * for a workspace that did not, and from a Tower older than workspace import.
   */
  importRecord?: ImportRecordForRemoval;
  /**
   * Spec 2303: the Attention history that removal keeps. Absent when the workspace has none, and from
   * a Tower older than the history, which deletes its questions, answers and requests.
   */
  attentionKept?: AttentionKept;
}

/** The Attention history a removed workspace leaves (Spec 2303): it is never deleted. */
export interface AttentionKept {
  /** The name `afx attention history --workspace` finds it by. */
  name: string;
  items: number;
  requests: number;
  followups?: number;
}

/** What removal needs from a workspace's import record (Spec 2104 C7). */
export interface ImportRecordForRemoval {
  /** Still a copy (not cut over): removal deletes the folders below. Cut over: it keeps them. */
  copy: boolean;
  /** The conversation folders the import created, absolute, as the record lists them. */
  conversationFolders: string[];
}

/**
 * Mail a workspace's agents sent that has not left yet. Removal cancels it: each is dismissed,
 * kept as history and never sent, since its sender no longer exists to be answered.
 */
export interface UnsentMail {
  /** Messages waiting at this Tower for another Tower (`peer_outbox`, held). */
  peerMessages: number;
  /** Delayed sends (`afx send --delay`) not yet due. */
  delayedSends: number;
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
  /** Absent from a Tower older than the cancellation, as {@link WorkspaceRemovalCheck.unsent} is. */
  cancelled?: CancelledMail;
  /**
   * The workspace's import record (Spec 2104 `workspace_imports`), 0 or 1. Absent from a Tower
   * older than workspace import, which has no such records.
   */
  importRecords?: number;
  /** Spec 2303: the Attention history kept, as {@link WorkspaceRemovalCheck.attentionKept} says. */
  attentionKept?: AttentionKept;
  /**
   * The questions and answers on the workspace's Attention items (Spec 2209) that were deleted. Only
   * from a Tower older than the Attention history (Spec 2303), which keeps them.
   */
  threadEntries?: number;
  /**
   * The requests the owner ended on the workspace's Attention page (Spec 2269 `attention_request_done`);
   * the requests' own entries are counted in `threadEntries`. Only from a Tower of before Spec 2303, too.
   */
  requestsEnded?: number;
  /**
   * The owner's presses of Track on the workspace's requests (Spec 2299 `attention_request_tracked`):
   * one request may have several. Absent from a Tower older than Track.
   */
  trackRecords?: number;
  /**
   * Spec 2296: what Tower last compared of the workspace's Attention list (`attention_seen`), the changes
   * it found there, told to the Machine Manager or not, and the notifications about its items. Absent from
   * a Tower older than them.
   */
  attentionSeen?: number;
  attentionChanges?: number;
  notifications?: number;
}

/** The unsent mail the purge cancelled. */
export interface CancelledMail extends UnsentMail {
  /**
   * Messages for another Tower whose relay call was in flight at the purge: the peer may be
   * accepting one at that moment, so its answer decides it, as for `afx inbox dismiss`.
   */
  peerMessagesInFlight: string[];
}

export type RemoveRecordsRefusal = 'BAD_REQUEST' | 'NOT_KNOWN' | 'RUNNING' | 'DIRECTORY_EXISTS' | 'NOT_PROTECTED';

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
