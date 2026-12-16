/**
 * Spec 2041: Tower's half of `afx workspace remove`.
 *
 * The command deletes the workspace's directory; Tower decides what it alone can know, and keeps
 * its records until the directory is gone:
 *
 * - **Is the workspace running?** Anything Tower holds for it counts: a live terminal (its own
 *   or one of its builder worktrees'), a terminal-session row, or a shellper of this Tower whose
 *   working directory is in its tree. Removal never assumes a stop left nothing behind, so each
 *   is listed for the person to see.
 * - **The purge.** `POST /api/workspaces/remove-records` checks for itself that the directory no
 *   longer exists and that nothing runs, whatever the caller did before, and refuses otherwise.
 *   Then, in one transaction, it removes the registry entry (the workspace is no longer listed), the
 *   architect and builder records, terminal-session rows, file tabs, cron state and peer grants,
 *   and dismisses the mail still held for its agents (kept as history, never delivered). Its Attention
 *   history is kept, under a key no workspace can have (Spec 2303): `afx attention history` still lists it.
 * - **Unsent mail** (architect's ruling, 2 Dec 2026): what its agents sent that has not left yet
 *   is cancelled, since no sender is left to answer: messages waiting here for another Tower
 *   (dismissed through the outbox, which leaves one whose relay call is in flight to its answer)
 *   and delayed sends not yet due. Each is dismissed, an existing end state, kept as history and
 *   never sent. Cron needs nothing more: it reads its tasks from the registered workspaces'
 *   directories on every tick.
 *
 * With `dryRun` the route only reports the check (known, what remains running, the other known
 * workspaces), so the command's refusals and the purge's are one computation.
 *
 * With `recordsOnly` (Issue #2362, `afx workspace remove --records-only`) the purge is the same, but
 * its directory stays: Tower forgets only an entry at a protected place (`lib/workspace-places.ts`),
 * which it can neither start nor delete, and checks that for itself in place of the directory being
 * gone. What runs is the same check, counting only what is of the workspace itself: such a place
 * may hold other workspaces and the Machine Manager's home, and what runs of them is theirs.
 */

import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type Database from 'better-sqlite3';
import { isBuilderWorktreePath } from '@cluesmith/codev-sdk/builder-worktree';
import { countLogged, keepForRemovedWorkspace } from '../db/attention-log.js';
import { getGlobalDb } from '../db/index.js';
import { dismiss as dismissMail, dismissHeldForWorkspace, listUndueSends } from '../db/mailbox.js';
import { peerOutbox } from '../peer/cloud-wiring.js';
import { removeGrantsForWorkspace } from '../peer/store.js';
import { heldOutboxForWorkspace } from '../peer/surfaces.js';
import { readJsonStringField } from '../../terminal/shellper-config-field.js';
import { isUnreadShellperInScope, shellperConfigOf } from '../../terminal/shellper-cmdline.js';
import { normalizeWorkspacePath, workspaceKey } from '../utils/workspace-path.js';
import { parseJsonBody, BodyTooLargeError, refuseOversizedBody } from '../utils/server-utils.js';
import { loggedWorkspaceName } from './attention-history.js';
import { forgetAttentionLogOf } from './machine-decisions.js';
import { listProcessCensus } from './process-census.js';
import { isTowerShellper } from './machine-status.js';
import { defaultProtectedPlaces, protectedRefusals, type ProtectedPlaces } from '../lib/workspace-places.js';
import { getRecordedWorkspacePaths } from './tower-instances.js';
import { getRegisteredWorkspaces, getWorkspaceImport } from '../state.js';
import { findRegisteredWorkspace, type WorkspaceLookup } from '../utils/workspace-address.js';
import { getTerminalManager, getWorkspaceTerminals } from './tower-terminals.js';
import {
  isWithin,
  type AttentionKept,
  type CancelledMail,
  type ImportRecordForRemoval,
  type PurgeCounts,
  type RemoveRecordsRefusal,
  type RemoveRecordsResponse,
  type UnsentMail,
  type WorkspaceRemovalCheck,
} from '../lib/workspace-removal-contract.js';

export { REMOVE_RECORDS_ROUTE } from '../lib/workspace-removal-contract.js';

/** A live terminal Tower holds, with the directory its records are kept under. */
export interface LiveTerminal {
  workspacePath: string;
  kind: 'architect' | 'builder' | 'shell';
  name: string;
  terminalId: string;
  pid: number | null;
}

/** A terminal-session row. */
export interface SessionRow {
  id: string;
  workspacePath: string;
  type: string;
  roleId: string | null;
}

/** A shellper of this Tower, with the working directory from its config. */
export interface TowerShellper {
  pid: number;
  cwd: string | null;
}

export interface WorkspaceRemovalDeps {
  db: () => Database.Database;
  /**
   * Every workspace Tower knows, builder worktrees excluded: those it has recorded or holds a
   * terminal for, never a path a reader only asked about.
   */
  knownWorkspaces: () => string[];
  /** The registered workspace a name refers to, running or not, as `afx send` looks one up. */
  lookupName: (written: string) => WorkspaceLookup;
  liveTerminals: () => LiveTerminal[];
  /** This Tower's shellpers. Throws when the process table cannot be read. */
  towerShellpers: () => Promise<TowerShellper[]>;
  /** Whether anything is at the path, without following a link. */
  exists: (p: string) => boolean;
  now: () => number;
  /** This Tower's outbox: what the workspace's agents sent that waits for another Tower. */
  peerOutbox: PeerOutboxPort;
  /** Told once a workspace's records are purged: every window's overview refetches, and Tower forgets what it had logged of it. */
  onPurged?: (workspacePath: string) => void;
  /** Issue #2362: the places whose entry `recordsOnly` forgets. Default: this machine's ({@link defaultProtectedPlaces}). */
  protectedPlaces?: ProtectedPlaces;
}

/** The outbox as the purge uses it: the held messages a workspace sent, and their dismissal. */
export interface PeerOutboxPort {
  /** The ids of the held messages sent from the workspace, oldest first. */
  heldFrom: (workspacePath: string) => string[];
  /** Dismiss one through the outbox, so its queue sees it; refused while its relay call is in flight. */
  dismiss: (messageId: string) => 'dismissed' | 'in-flight' | 'not-held';
}

/** The delayed sends from the workspace not yet due, compared in canonical form as the outbox's are. */
function undueSendsFrom(db: Database.Database, workspacePath: string, now: number): string[] {
  const target = normalizeWorkspacePath(workspacePath);
  return listUndueSends(db, now)
    .filter((row) => normalizeWorkspacePath(row.fromWorkspace) === target)
    .map((row) => row.id);
}

function unsentMail(workspacePath: string, deps: WorkspaceRemovalDeps): UnsentMail {
  return {
    peerMessages: deps.peerOutbox.heldFrom(workspacePath).length,
    delayedSends: undueSendsFrom(deps.db(), workspacePath, deps.now()).length,
  };
}

/** Whether a path that a record or process carries belongs to the workspace's tree. */
function inTree(workspacePath: string, candidate: string): boolean {
  return isWithin(workspaceKey(workspacePath), workspaceKey(candidate));
}

function sessionRowsIn(db: Database.Database, workspacePath: string): SessionRow[] {
  const rows = db
    .prepare('SELECT id, workspace_path, type, role_id FROM terminal_sessions WHERE workspace_path IS NOT NULL')
    .all() as Array<{ id: string; workspace_path: string; type: string; role_id: string | null }>;
  return rows
    .filter((row) => inTree(workspacePath, row.workspace_path))
    .map((row) => ({ id: row.id, workspacePath: row.workspace_path, type: row.type, roleId: row.role_id }));
}

/**
 * Issue #2362: what is not of the workspace itself, though it lies in its tree. Another recorded
 * workspace inside the tree keeps what runs in its own; a machine-scope session (the Machine Manager,
 * a machine shell) is no workspace's, and its shellper is known by its session row's pid. A stale
 * machine-scope row whose pid a shellper in the tree has since reused would set that one aside too;
 * the row is deleted once its shellper is gone, so that window is narrow.
 */
export interface NotItsOwn {
  /** The recorded workspaces inside the tree, the workspace itself excluded. */
  nestedWorkspaces: readonly string[];
  /** The shellper pids of the machine-scope session rows. */
  machineShellperPids: ReadonlySet<number>;
}

function machineShellperPids(db: Database.Database): Set<number> {
  const rows = db
    .prepare('SELECT shellper_pid FROM terminal_sessions WHERE workspace_path IS NULL AND shellper_pid IS NOT NULL')
    .all() as Array<{ shellper_pid: number }>;
  return new Set(rows.map((row) => row.shellper_pid));
}

/**
 * What still runs for the workspace, one line each. Reads every source; hides none, but what
 * `notItsOwn` names: given, only what is of the workspace itself counts (Issue #2362).
 */
export async function workspaceRemains(workspacePath: string, deps: WorkspaceRemovalDeps, notItsOwn?: NotItsOwn): Promise<string[]> {
  const ofIt = (candidate: string) =>
    inTree(workspacePath, candidate) && !(notItsOwn?.nestedWorkspaces.some((nested) => inTree(nested, candidate)) ?? false);
  const remains: string[] = [];
  for (const terminal of deps.liveTerminals()) {
    if (!ofIt(terminal.workspacePath)) continue;
    const pid = terminal.pid === null ? '' : `, pid ${terminal.pid}`;
    remains.push(`live ${terminal.kind} terminal ${terminal.name} (terminal ${terminal.terminalId}${pid})`);
  }
  for (const row of sessionRowsIn(deps.db(), workspacePath)) {
    if (!ofIt(row.workspacePath)) continue;
    const role = row.roleId === null ? '' : ` ${row.roleId}`;
    remains.push(`terminal-session record for ${row.type}${role} (terminal ${row.id}, under ${row.workspacePath})`);
  }
  try {
    for (const shellper of await deps.towerShellpers()) {
      if (notItsOwn?.machineShellperPids.has(shellper.pid)) continue;
      if (shellper.cwd !== null && ofIt(shellper.cwd)) {
        remains.push(`shellper process ${shellper.pid} running in ${shellper.cwd}`);
      }
    }
  } catch (err) {
    // A process that cannot be ruled out counts as running.
    remains.push(`Tower could not read the process table to look for its shellpers (${(err as Error).message})`);
  }
  return remains;
}

/** Spec 2104 C7: whether the workspace is a copy, and the conversation folders its import created. */
function importRecordFor(workspacePath: string, deps: WorkspaceRemovalDeps): ImportRecordForRemoval | null {
  const record = getWorkspaceImport(workspacePath, deps.db());
  return record === null ? null : { copy: record.cutoverAt === null, conversationFolders: record.conversationFolders };
}

/** Spec 2303: the name a workspace's Attention history is found by once it is removed: the one it has now. */
function historyName(db: Database.Database, workspacePath: string): string {
  const row = db.prepare('SELECT address_name FROM known_workspaces WHERE workspace_path = ?').get(workspacePath) as { address_name: string | null } | undefined;
  return loggedWorkspaceName(workspacePath, row?.address_name ?? null);
}

/** Spec 2303: the Attention history removal would keep; null when there is none. */
function attentionToKeep(workspacePath: string, db: Database.Database): AttentionKept | null {
  const counts = countLogged(db, workspacePath);
  return counts === null ? null : { name: historyName(db, workspacePath), ...counts };
}

/**
 * The workspace's check: whether Tower knows it, what still runs, the other workspaces, and, for
 * one that came by import, its import record. `recordsOnly` (Issue #2362): what runs counts only
 * what is of the workspace itself ({@link NotItsOwn}), since its directory stays.
 */
export async function checkWorkspaceForRemoval(target: string, deps: WorkspaceRemovalDeps, recordsOnly = false): Promise<WorkspaceRemovalCheck> {
  const key = workspaceKey(target);
  const known = deps.knownWorkspaces();
  const match = isBuilderWorktreePath(key) ? undefined : known.find((p) => workspaceKey(p) === key);
  const workspacePath = match ?? null;
  const importRecord = workspacePath === null ? null : importRecordFor(workspacePath, deps);
  const attentionKept = workspacePath === null ? null : attentionToKeep(workspacePath, deps.db());
  const otherWorkspaces = known.filter((p) => workspaceKey(p) !== key);
  const tree = workspacePath ?? key;
  const notItsOwn: NotItsOwn | undefined = recordsOnly
    ? { nestedWorkspaces: otherWorkspaces.filter((p) => inTree(tree, p)), machineShellperPids: machineShellperPids(deps.db()) }
    : undefined;
  return {
    workspacePath,
    remains: await workspaceRemains(tree, deps, notItsOwn),
    otherWorkspaces,
    // Only a known workspace is purged, so only its unsent mail would be cancelled.
    ...(workspacePath !== null ? { unsent: unsentMail(workspacePath, deps) } : {}),
    ...(importRecord !== null ? { importRecord } : {}),
    ...(attentionKept !== null ? { attentionKept } : {}),
  };
}

/** Spec 2296: the notifications about the workspace's items, each with what its browsers made of it. */
function removeNotificationsForWorkspace(db: Database.Database, workspacePath: string): number {
  db.prepare('DELETE FROM notification_shows WHERE notification_id IN (SELECT id FROM notifications WHERE workspace_path = ?)').run(workspacePath);
  return db.prepare('DELETE FROM notifications WHERE workspace_path = ?').run(workspacePath).changes;
}

/**
 * Remove every record Tower keeps for the workspace but its Attention history (Spec 2303), in one
 * transaction, and dismiss its held mail and its agents' delayed sends not yet due. The caller has checked that the directory is
 * gone and nothing runs.
 */
export function purgeWorkspaceRecords(
  db: Database.Database,
  workspacePath: string,
  now: number,
): Omit<PurgeCounts, 'cancelled'> & { delayedSendsCancelled: number } {
  return db.transaction(() => {
    const remove = (table: string) => db.prepare(`DELETE FROM ${table} WHERE workspace_path = ?`).run(workspacePath).changes;
    // Its name is in the registry row deleted below.
    const name = historyName(db, workspacePath);
    const kept = keepForRemovedWorkspace(db, workspacePath, { name, now });
    return {
      registry: remove('known_workspaces'),
      architects: remove('architect'),
      builders: remove('builders'),
      terminalSessions: remove('terminal_sessions'),
      fileTabs: remove('file_tabs'),
      cronTasks: remove('cron_tasks'),
      importRecords: remove('workspace_imports'),
      // Spec 2299's Track marks go with the workspace; they are not the log (Spec 2303).
      trackRecords: remove('attention_request_tracked'),
      attentionSeen: remove('attention_seen'),
      attentionChanges: remove('attention_changes'),
      notifications: removeNotificationsForWorkspace(db, workspacePath),
      ...(kept !== null && { attentionKept: { name, ...kept } }),
      peerGrants: removeGrantsForWorkspace(db, workspacePath),
      heldMailDismissed: dismissHeldForWorkspace(db, workspacePath, now),
      delayedSendsCancelled: undueSendsFrom(db, workspacePath, now).filter((id) => dismissMail(db, id, now)).length,
    };
  })();
}

/**
 * Cancel what the workspace sent that waits here for another Tower, through the outbox so each
 * peer's queue sees it. One whose relay call is in flight is left to its answer and named.
 */
function cancelPeerMessages(workspacePath: string, outbox: PeerOutboxPort): Omit<CancelledMail, 'delayedSends'> {
  const cancelled: Omit<CancelledMail, 'delayedSends'> = { peerMessages: 0, peerMessagesInFlight: [] };
  for (const messageId of outbox.heldFrom(workspacePath)) {
    const result = outbox.dismiss(messageId);
    if (result === 'dismissed') cancelled.peerMessages += 1;
    else if (result === 'in-flight') cancelled.peerMessagesInFlight.push(messageId);
  }
  return cancelled;
}

function refusal(code: RemoveRecordsRefusal, error: string, check?: WorkspaceRemovalCheck): RemoveRecordsResponse {
  return check === undefined ? { ok: false, code, error } : { ok: false, code, error, check };
}

function isAbsoluteHostPath(p: string): boolean {
  return path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p);
}

/** The route's answer to a request, with its HTTP status. */
export async function answerRemoveRecords(
  body: Record<string, unknown>,
  deps: WorkspaceRemovalDeps,
): Promise<{ status: number; body: RemoveRecordsResponse }> {
  const target = body.workspacePath;
  if (typeof target !== 'string' || !isAbsoluteHostPath(target)) {
    return { status: 400, body: refusal('BAD_REQUEST', 'workspacePath must be an absolute path') };
  }
  if (body.recordsOnly !== undefined && typeof body.recordsOnly !== 'boolean') {
    return { status: 400, body: refusal('BAD_REQUEST', 'recordsOnly must be a boolean') };
  }
  // Issue #2362: Tower judges the place for itself, once, for both the check and the purge: what
  // runs is counted as only the workspace's own only for a protected place, even in a dry run.
  const recordsOnly = body.recordsOnly === true;
  const atProtectedPlace = recordsOnly && protectedRefusals(target, deps.protectedPlaces ?? defaultProtectedPlaces()).length > 0;
  const check = await checkWorkspaceForRemoval(target, deps, atProtectedPlace);
  if (body.dryRun === true) {
    if (body.name !== undefined && typeof body.name !== 'string') {
      return { status: 400, body: refusal('BAD_REQUEST', 'name must be a string') };
    }
    const named = typeof body.name === 'string' ? { named: deps.lookupName(body.name) } : {};
    return { status: 200, body: { ok: true, dryRun: true, check: { ...check, ...named } } };
  }

  if (check.workspacePath === null) {
    return { status: 404, body: refusal('NOT_KNOWN', `Tower knows no workspace at ${target}`, check) };
  }
  if (recordsOnly) {
    // Issue #2362: Tower checks the place for itself, as it checks the directory is gone below.
    if (!atProtectedPlace) {
      return {
        status: 409,
        body: refusal(
          'NOT_PROTECTED',
          `${check.workspacePath} is not at a protected place, and Tower forgets only an entry at one; \`afx workspace remove\` removes any other, its directory first`,
          check,
        ),
      };
    }
  } else if (deps.exists(check.workspacePath) || deps.exists(target)) {
    return {
      status: 409,
      body: refusal('DIRECTORY_EXISTS', `${check.workspacePath} still exists; Tower's records are removed only once its directory is gone`, check),
    };
  }
  if (check.remains.length > 0) {
    return {
      status: 409,
      body: refusal('RUNNING', `${check.workspacePath} is still running: ${check.remains.join('; ')}`, check),
    };
  }
  // The outbox first: should it fail, the records are kept and a second run finds it all again.
  const peer = cancelPeerMessages(check.workspacePath, deps.peerOutbox);
  const { delayedSendsCancelled, ...records } = purgeWorkspaceRecords(deps.db(), check.workspacePath, deps.now());
  deps.onPurged?.(check.workspacePath);
  const purged: PurgeCounts = { ...records, cancelled: { ...peer, delayedSends: delayedSendsCancelled } };
  return { status: 200, body: { ok: true, dryRun: false, workspacePath: check.workspacePath, purged } };
}

// ============================================================================
// Production wiring
// ============================================================================

/** The live terminals Tower holds for workspaces (the Machine Manager's is in none). */
function towerLiveTerminals(): LiveTerminal[] {
  const manager = getTerminalManager();
  const live: LiveTerminal[] = [];
  for (const [workspacePath, entry] of getWorkspaceTerminals()) {
    const kinds = [['architect', entry.architects], ['builder', entry.builders], ['shell', entry.shells]] as const;
    for (const [kind, terminals] of kinds) {
      for (const [name, terminalId] of terminals) {
        const session = manager.getSession(terminalId);
        if (!session) continue;
        live.push({ workspacePath, kind, name, terminalId, pid: session.pid ?? null });
      }
    }
  }
  return live;
}

/**
 * This Tower's shellpers, read from the process census. A process with this Tower's shellper
 * command line whose program the census could not read cannot be ruled out (#2201): the read is
 * reported as failed, naming it, which counts as running. Another user's or another Tower's is not
 * this Tower's (its socket is elsewhere) and is not asked about.
 */
async function towerShellpersIn(socketDir: string | null): Promise<TowerShellper[]> {
  if (socketDir === null) throw new Error("Tower's shellper manager is not running");
  const census = await listProcessCensus();
  const unread = census.filter((entry) => isUnreadShellperInScope(entry, socketDir)).map((entry) => entry.pid);
  if (unread.length > 0) throw new Error(`what process(es) ${unread.join(', ')} run, each with a shellper's command line, could not be read`);
  return census
    .filter((entry) => isTowerShellper(entry, socketDir))
    .map((entry) => {
      const config = shellperConfigOf(entry);
      return { pid: entry.pid, cwd: config === null ? null : readJsonStringField(config, 'cwd') };
    });
}

function existsNoFollow(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    // Anything but "not there" is not proof of absence.
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** The deps the route runs with in Tower. */
export function towerWorkspaceRemovalDeps(shellperSocketDir: () => string | null, onPurged: () => void): WorkspaceRemovalDeps {
  return {
    db: getGlobalDb,
    knownWorkspaces: getRecordedWorkspacePaths,
    lookupName: (written) => findRegisteredWorkspace(written, getRegisteredWorkspaces(getGlobalDb())),
    liveTerminals: towerLiveTerminals,
    towerShellpers: () => towerShellpersIn(shellperSocketDir()),
    exists: existsNoFollow,
    now: Date.now,
    peerOutbox: {
      heldFrom: (workspacePath) => heldOutboxForWorkspace(getGlobalDb(), workspacePath).map((row) => row.messageId),
      // The outbox is reached only when the workspace sent something that waits for a peer.
      dismiss: (messageId) => peerOutbox().dismiss(messageId).result,
    },
    onPurged: (workspacePath) => {
      forgetAttentionLogOf(workspacePath);
      onPurged();
    },
  };
}

/** `POST /api/workspaces/remove-records`. */
export async function handleRemoveRecords(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: WorkspaceRemovalDeps,
): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await parseJsonBody(req);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return refuseOversizedBody(req, res, refusal('BAD_REQUEST', err.message));
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(refusal('BAD_REQUEST', (err as Error).message)));
    return;
  }
  const answer = await answerRemoveRecords(body, deps);
  res.writeHead(answer.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(answer.body));
}
