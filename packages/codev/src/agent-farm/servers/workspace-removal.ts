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
 *   Then, in one transaction, it removes the registry entry (the workspace leaves Recent), the
 *   architect and builder records, terminal-session rows, file tabs, cron state and peer grants,
 *   and dismisses the mail still held for its agents (kept as history, never delivered).
 *
 * With `dryRun` the route only reports the check (known, what remains running, the other known
 * workspaces), so the command's refusals and the purge's are one computation.
 */

import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type Database from 'better-sqlite3';
import { isBuilderWorktreePath } from '@cluesmith/codev-sdk/builder-worktree';
import { getGlobalDb } from '../db/index.js';
import { dismissHeldForWorkspace } from '../db/mailbox.js';
import { removeGrantsForWorkspace } from '../peer/store.js';
import { readJsonStringField } from '../../terminal/shellper-config-field.js';
import { shellperArgvText } from '../../terminal/shellper-cmdline.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { parseJsonBody } from '../utils/server-utils.js';
import { listProcessCensus } from './process-census.js';
import { isTowerShellper } from './site-status.js';
import { getKnownWorkspacePaths } from './tower-instances.js';
import { getTerminalManager, getWorkspaceTerminals } from './tower-terminals.js';
import {
  isWithin,
  type PurgeCounts,
  type RemoveRecordsRefusal,
  type RemoveRecordsResponse,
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
  /** Every workspace Tower knows, builder worktrees excluded. */
  knownWorkspaces: () => string[];
  liveTerminals: () => LiveTerminal[];
  /** This Tower's shellpers. Throws when the process table cannot be read. */
  towerShellpers: () => Promise<TowerShellper[]>;
  /** Whether anything is at the path, without following a link. */
  exists: (p: string) => boolean;
  now: () => number;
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

/** What still runs for the workspace, one line each. Reads every source; hides none. */
export async function workspaceRemains(workspacePath: string, deps: WorkspaceRemovalDeps): Promise<string[]> {
  const remains: string[] = [];
  for (const terminal of deps.liveTerminals()) {
    if (!inTree(workspacePath, terminal.workspacePath)) continue;
    const pid = terminal.pid === null ? '' : `, pid ${terminal.pid}`;
    remains.push(`live ${terminal.kind} terminal ${terminal.name} (terminal ${terminal.terminalId}${pid})`);
  }
  for (const row of sessionRowsIn(deps.db(), workspacePath)) {
    const role = row.roleId === null ? '' : ` ${row.roleId}`;
    remains.push(`terminal-session record for ${row.type}${role} (terminal ${row.id}, under ${row.workspacePath})`);
  }
  try {
    for (const shellper of await deps.towerShellpers()) {
      if (shellper.cwd !== null && inTree(workspacePath, shellper.cwd)) {
        remains.push(`shellper process ${shellper.pid} running in ${shellper.cwd}`);
      }
    }
  } catch (err) {
    // A process that cannot be ruled out counts as running.
    remains.push(`Tower could not read the process table to look for its shellpers (${(err as Error).message})`);
  }
  return remains;
}

/** The workspace's check: whether Tower knows it, what still runs, and the other workspaces. */
export async function checkWorkspaceForRemoval(target: string, deps: WorkspaceRemovalDeps): Promise<WorkspaceRemovalCheck> {
  const key = workspaceKey(target);
  const known = deps.knownWorkspaces();
  const match = isBuilderWorktreePath(key) ? undefined : known.find((p) => workspaceKey(p) === key);
  const workspacePath = match ?? null;
  return {
    workspacePath,
    remains: await workspaceRemains(workspacePath ?? key, deps),
    otherWorkspaces: known.filter((p) => workspaceKey(p) !== key),
  };
}

/**
 * Remove every record Tower keeps for the workspace, in one transaction, and dismiss its held
 * mail. The caller has checked that the directory is gone and nothing runs.
 */
export function purgeWorkspaceRecords(db: Database.Database, workspacePath: string, now: number): PurgeCounts {
  return db.transaction((): PurgeCounts => {
    const remove = (table: string) => db.prepare(`DELETE FROM ${table} WHERE workspace_path = ?`).run(workspacePath).changes;
    return {
      registry: remove('known_workspaces'),
      architects: remove('architect'),
      builders: remove('builders'),
      terminalSessions: remove('terminal_sessions'),
      fileTabs: remove('file_tabs'),
      cronTasks: remove('cron_tasks'),
      peerGrants: removeGrantsForWorkspace(db, workspacePath),
      heldMailDismissed: dismissHeldForWorkspace(db, workspacePath, now),
    };
  })();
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
  const check = await checkWorkspaceForRemoval(target, deps);
  if (body.dryRun === true) return { status: 200, body: { ok: true, dryRun: true, check } };

  if (check.workspacePath === null) {
    return { status: 404, body: refusal('NOT_KNOWN', `Tower knows no workspace at ${target}`, check) };
  }
  if (deps.exists(check.workspacePath) || deps.exists(target)) {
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
  const purged = purgeWorkspaceRecords(deps.db(), check.workspacePath, deps.now());
  return { status: 200, body: { ok: true, dryRun: false, workspacePath: check.workspacePath, purged } };
}

// ============================================================================
// Production wiring
// ============================================================================

/** The live terminals Tower holds for workspaces (the Site Manager's is in none). */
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

/** This Tower's shellpers, read from the process census. */
async function towerShellpersIn(socketDir: string | null): Promise<TowerShellper[]> {
  if (socketDir === null) throw new Error("Tower's shellper manager is not running");
  const census = await listProcessCensus();
  return census
    .filter((entry) => isTowerShellper(entry.cmdline, socketDir))
    .map((entry) => ({ pid: entry.pid, cwd: readJsonStringField(shellperArgvText(entry.cmdline), 'cwd') }));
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
export function towerWorkspaceRemovalDeps(shellperSocketDir: () => string | null): WorkspaceRemovalDeps {
  return {
    db: getGlobalDb,
    knownWorkspaces: getKnownWorkspacePaths,
    liveTerminals: towerLiveTerminals,
    towerShellpers: () => towerShellpersIn(shellperSocketDir()),
    exists: existsNoFollow,
    now: Date.now,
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
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(refusal('BAD_REQUEST', (err as Error).message)));
    return;
  }
  const answer = await answerRemoveRecords(body, deps);
  res.writeHead(answer.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(answer.body));
}
