/**
 * Spec 2104: Tower's half of `afx workspace import`, `POST /api/workspaces/import-records`.
 *
 * The CLI checks the archive and writes the files; Tower writes the rows. Tower validates
 * everything it is given again, for itself, with the same functions the CLI ran:
 *
 * - the workspace path (I3), the rows (I2a, C8), the source and export time;
 * - with `dryRun`, every row and address-name refusal (I4), writing nothing, and this Tower's
 *   state directory, so import can name the Tower it is about to write to;
 * - otherwise, against the files now in place: that the conversation folders are ones an
 *   import may record, that each architect session it keeps has its transcript, and that
 *   each trust-offer path is a known path of the workspace (F2).
 *
 * Then one transaction (I5), which re-checks what another writer could change before it:
 * no row for the path in any table it writes, and the explicit address name still free.
 * It inserts the rows with runtime columns reset and `imported_from` set, the import record,
 * and one held first message per architect (C3). A failure anywhere leaves no row.
 *
 * The same route records the answer to a copy's trust offer (F2): `{workspacePath, answerTrust}`.
 *
 * `POST /api/workspaces/cutover` (C6) declares a copy the live workspace: in one transaction it
 * sets `cutover_at` and queues one message for each architect of the workspace. It sends nothing
 * to any other Tower: Codev never touches the original.
 */

import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type Database from 'better-sqlite3';
import {
  IMPORT_RECORDS_MAX_BODY_BYTES,
  type CutoverRefusalCode,
  type CutoverResponse,
  type CutoverStartup,
  type ImportRecordsResponse,
  type ImportRefusal,
  type ImportWritten,
  type SourceTower,
  type WorkspaceRows,
} from '@cluesmith/codev-types';
import { getGlobalDb, getGlobalDbPath } from '../db/index.js';
import { insertImportedItems } from '../db/attention-log.js';
import { importFollowups } from '../db/attention-followups.js';
import { insertImportedThreads } from '../db/attention-thread.js';
import { enqueue as enqueueMailbox, type EnqueueInput } from '../db/mailbox.js';
import { importedFromJson, readSourceTower, type DbMailbox } from '../db/types.js';
import { CUTOVER_SENDER, cutoverMessageText, firstMessageText, IMPORT_SENDER } from '../lib/workspace-import/first-message.js';
import {
  conversationFolderNameRefusal,
  sourceRefusal,
  transcriptSessionId,
  validateRows,
  workspacePathRefusal,
} from '../lib/workspace-import/validate.js';
import { attentionCounts } from '../lib/workspace-export/attention.js';
import { conversationsRoot, knownConversationPaths } from '../lib/workspace-export/conversations.js';
import { notSupportedOnWindows } from '../lib/workspace-import/not-on-windows.js';
import { isOverTunnel, notOverTunnelMessage } from '../lib/tunnel-client.js';
import { isWindows } from '../../lib/platform.js';
import { printable } from '../lib/unprintable.js';
import { getRegisteredWorkspaces, getWorkspaceImport, insertWorkspaceImport, setCutover, setTrustAnswered } from '../state.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { formatBuilderMessage } from '../utils/message-format.js';
import { parseJsonBody, BodyTooLargeError, refuseOversizedBody } from '../utils/server-utils.js';
import { validateProposedName } from '../utils/workspace-address.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { getTaskId, runStartupTasksAtCutover } from './tower-cron.js';
import { runningWorkspacePaths } from './tower-messages.js';
import { whenStartupReconcileSettled } from './tower-terminals.js';

export { CUTOVER_ROUTE, IMPORT_RECORDS_ROUTE } from '@cluesmith/codev-types';

export interface WorkspaceImportDeps {
  db: () => Database.Database;
  /** The home directory whose `.claude/projects` holds the conversation folders. */
  homeDir: () => string;
  /** This Tower's state directory, named in every dry-run answer. */
  stateDir: () => string;
  /** The workspaces running now, for the address-name rules (Spec 1940). */
  activeWorkspaces: () => Promise<string[]>;
  now: () => number;
  /** Persist one held mailbox row; the mailbox's own `enqueue` in Tower. */
  enqueue?: (db: Database.Database, input: EnqueueInput, now: number) => DbMailbox;
  /** Told once the route has changed Tower's records (an import written, a cutover recorded), so every window's overview refetches. */
  onImported?: () => void;
  /**
   * Start, once each, the workspace's `@startup` cron tasks when its cutover is recorded, and
   * name them; throws when they cannot be started. Only the cutover calls it; Tower's is
   * `runStartupTasksAtCutover`.
   */
  startStartupTasks?: (workspacePath: string) => string[];
}

interface ImportRequestFields {
  workspacePath: string;
  rows: unknown;
  source: SourceTower;
  exportedAt: string;
  archiveSha256: string;
  conversationFolders: string[];
  trustOffer: string[] | null;
  dryRun: boolean;
}

type Answer = { status: number; body: ImportRecordsResponse };

const IMPORT_KEYS = [
  'workspacePath', 'rows', 'source', 'exportedAt', 'archiveSha256', 'conversationFolders', 'trustOffer', 'dryRun',
];
const SHA256_HEX = /^[0-9a-f]{64}$/;

function refused(status: number, refusals: ImportRefusal[]): Answer {
  return { status, body: { ok: false, refusals } };
}

function badRequest(message: string): Answer {
  return refused(400, [{ code: 'BAD_REQUEST', item: 'request', message }]);
}

/** 409 when every refusal is about what Tower already holds, else 400. */
function statusFor(refusals: readonly ImportRefusal[]): number {
  return refusals.every((r) => r.code === 'ROW_EXISTS' || r.code === 'NAME_TAKEN') ? 409 : 400;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The import request's fields, each of its type; a refusal for anything else. */
function readImportRequest(body: Record<string, unknown>): { ok: true; fields: ImportRequestFields } | { ok: false; answer: Answer } {
  const unknown = Object.keys(body).filter((key) => !IMPORT_KEYS.includes(key));
  if (unknown.length > 0) return { ok: false, answer: badRequest(`unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.map((k) => printable(k)).join(', ')}`) };
  const pathWhy = workspacePathRefusal(body.workspacePath);
  if (pathWhy !== null) {
    return { ok: false, answer: refused(400, [{ code: 'WORKSPACE_PATH', item: 'workspacePath', message: pathWhy }]) };
  }
  let source: SourceTower;
  try {
    source = readSourceTower(body.source, 'source');
  } catch (err) {
    return { ok: false, answer: badRequest((err as Error).message) };
  }
  if (typeof body.exportedAt !== 'string') return { ok: false, answer: badRequest('exportedAt must be text') };
  const sourceWhy = sourceRefusal(source, body.exportedAt);
  if (sourceWhy !== null) return { ok: false, answer: badRequest(sourceWhy) };
  if (typeof body.archiveSha256 !== 'string' || !SHA256_HEX.test(body.archiveSha256)) {
    return { ok: false, answer: badRequest('archiveSha256 must be 64 lower-case hex digits') };
  }
  if (!isStringList(body.conversationFolders)) return { ok: false, answer: badRequest('conversationFolders must be a list of paths') };
  if (body.trustOffer !== null && !isStringList(body.trustOffer)) {
    return { ok: false, answer: badRequest('trustOffer must be a list of paths, or null') };
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return { ok: false, answer: badRequest('dryRun must be true or false') };
  return {
    ok: true,
    fields: {
      workspacePath: body.workspacePath as string,
      rows: body.rows,
      source,
      exportedAt: body.exportedAt,
      archiveSha256: body.archiveSha256,
      conversationFolders: body.conversationFolders,
      trustOffer: body.trustOffer as string[] | null,
      dryRun: body.dryRun === true,
    },
  };
}

// ============================================================================
// Checks against the files in place
// ============================================================================

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The conversation folders as the import record will keep them: `afx workspace remove` of a
 * copy deletes exactly these, so each must be a folder directly under `~/.claude/projects`, in
 * place (not a link), listed once, and named for this workspace: `encode(p)` for a known path,
 * or a name starting with `encode(workspace)` and `-` (Conversations, step 2).
 */
function conversationFolderRefusals(homeDir: string, workspacePath: string, knownPaths: readonly string[], folders: readonly string[]): ImportRefusal[] {
  const root = conversationsRoot(homeDir);
  const refusals: ImportRefusal[] = [];
  const seen = new Set<string>();
  for (const folder of folders) {
    const item = printable(folder);
    const refuse = (why: string): void => {
      refusals.push({ code: 'CONVERSATION_FOLDER', item, message: `conversation folder ${item} ${why}` });
    };
    if (seen.has(folder)) {
      refuse('is listed more than once');
      continue;
    }
    seen.add(folder);
    const name = path.basename(folder);
    if (folder !== path.join(root, name) || name === '' || name === '.' || name === '..') {
      refuse(`is not a folder directly under ${printable(root)}`);
      continue;
    }
    const nameWhy = conversationFolderNameRefusal(name, workspacePath, knownPaths);
    if (nameWhy !== null) {
      refuse(nameWhy);
      continue;
    }
    const stat = lstatOrNull(folder);
    if (stat === null || !stat.isDirectory()) refuse(stat === null ? 'does not exist' : 'is not a folder');
  }
  return refusals;
}

/**
 * The sessions whose transcripts are in place in the workspace path's own folder, which is
 * where an architect resumes from, counted only when this import created that folder: a folder
 * that was already there is not the archive's.
 */
function sessionsInPlace(homeDir: string, workspacePath: string, folders: readonly string[]): Set<string> {
  const folder = path.join(conversationsRoot(homeDir), encodeClaudeProjectDir(workspacePath));
  const sessions = new Set<string>();
  // A folder that is missing or not a folder holds no transcript; the folder check names it.
  if (!folders.includes(folder) || lstatOrNull(folder)?.isDirectory() !== true) return sessions;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const id = transcriptSessionId(entry.name);
    if (id !== null) sessions.add(id);
  }
  return sessions;
}

/** Each trust-offer path must be a known path of the workspace now in place, listed once (F2). */
function trustOfferRefusals(knownPaths: readonly string[], offer: readonly string[]): ImportRefusal[] {
  const known = new Set(knownPaths);
  const seen = new Set<string>();
  const refusals: ImportRefusal[] = [];
  for (const p of offer) {
    const item = printable(p);
    if (seen.has(p)) refusals.push({ code: 'TRUST_OFFER', item, message: `trust offer: ${item} is listed more than once` });
    else if (!known.has(p)) {
      refusals.push({ code: 'TRUST_OFFER', item, message: `trust offer: ${item} is not a known path of the workspace (it or one of its builder worktrees)` });
    }
    seen.add(p);
  }
  return refusals;
}

// ============================================================================
// Checks against what Tower holds (I4); run again inside the transaction
// ============================================================================

/** The tables an import writes; `named` is false where a row's name says nothing, or there may be thousands (Spec 2303). */
const ROW_TABLES = [
  { table: 'known_workspaces', name: 'workspace_path', named: false },
  { table: 'workspace_imports', name: 'workspace_path', named: false },
  { table: 'architect', name: 'id', named: true },
  { table: 'builders', name: 'id', named: true },
  { table: 'cron_tasks', name: 'task_name', named: true },
  { table: 'attention_item', name: 'item_id', named: false },
  { table: 'attention_thread', name: 'item_id', named: false },
  { table: 'attention_followup', name: 'item_id', named: false },
] as const;

/** One refusal per table that already holds a row for the path, naming each row that has a name. */
function existingRowRefusals(db: Database.Database, workspacePath: string): ImportRefusal[] {
  const key = workspaceKey(workspacePath);
  const refusals: ImportRefusal[] = [];
  for (const { table, name, named } of ROW_TABLES) {
    const rows = db.prepare(`SELECT ${name} AS name FROM ${table} WHERE workspace_path = ? ORDER BY ${name}`).all(key) as Array<{ name: string }>;
    if (rows.length === 0) continue;
    const names = named ? `: ${rows.map((r) => printable(r.name)).join(', ')}` : '';
    refusals.push({
      code: 'ROW_EXISTS',
      item: table,
      message: `Tower already has ${table} ${rows.length === 1 ? 'a row' : 'rows'} for ${printable(workspacePath)}${names}; import never overwrites what Tower holds`,
    });
  }
  return refusals;
}

/** The archive's explicit address name, if it has one, must not be another workspace's (Spec 1940). */
function addressNameRefusals(db: Database.Database, workspacePath: string, addressName: string | null, active: readonly string[]): ImportRefusal[] {
  if (addressName === null) return [];
  const checked = validateProposedName(addressName, workspacePath, getRegisteredWorkspaces(db), active);
  if (checked.ok) return [];
  return [{ code: checked.code === 'NAME_TAKEN' ? 'NAME_TAKEN' : 'INVALID_ROW', item: addressName, message: checked.message }];
}

// ============================================================================
// The write (I5)
// ============================================================================

interface WriteInput {
  workspacePath: string;
  rows: WorkspaceRows;
  carriedSessions: ReadonlySet<string>;
  source: SourceTower;
  exportedAt: string;
  archiveSha256: string;
  conversationFolders: string[];
  trustOffer: string[];
  active: readonly string[];
}

class Refused extends Error {
  constructor(readonly refusals: ImportRefusal[]) {
    super('import refused');
  }
}

/** The rows, the import record and the first messages, in one transaction; refuses or writes all. */
function writeImport(db: Database.Database, input: WriteInput, deps: WorkspaceImportDeps): ImportWritten {
  const ws = workspaceKey(input.workspacePath);
  const now = deps.now();
  const enqueue = deps.enqueue ?? enqueueMailbox;
  const importedFrom = importedFromJson({ ...input.source, exportedAt: input.exportedAt });
  const { known_workspaces: known, architect, builders, cron_tasks: cronTasks, attention } = input.rows;

  const write = db.transaction((): ImportWritten => {
    const refusals = [
      ...existingRowRefusals(db, ws),
      ...addressNameRefusals(db, ws, known.address_name, input.active),
    ];
    if (refusals.length > 0) throw new Refused(refusals);

    db.prepare(`
      INSERT INTO known_workspaces (workspace_path, name, last_launched_at, address_name)
      VALUES (?, ?, datetime('now'), ?)
    `).run(ws, known.name, known.address_name);

    // Spec 2178: an architect on a profile or one-off carries its launch record; one from an older
    // archive, or a default one, carries none and is written unrecorded (R6 on its first start).
    const insertArchitect = db.prepare(`
      INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, terminal_id, session_id, imported_from, profile, harness, command)
      VALUES (@ws, @id, 0, 0, @cmd, @startedAt, NULL, @sessionId, @importedFrom, @profile, @harness, @command)
    `);
    let architects = 0;
    for (const row of architect) {
      architects += insertArchitect.run({
        ws, id: row.id, cmd: row.cmd, startedAt: row.started_at, sessionId: row.session_id, importedFrom,
        profile: row.profile ?? null, harness: row.harness ?? null, command: row.command ?? null,
      }).changes;
    }

    const insertBuilder = db.prepare(`
      INSERT INTO builders (
        workspace_path, id, name, port, pid, status, phase, worktree, branch, type, task_text,
        protocol_name, issue_number, terminal_id, spawned_by_architect, started_at, updated_at, imported_from
      )
      VALUES (
        @ws, @id, @name, 0, 0, @status, @phase, @worktree, @branch, @type, @taskText,
        @protocolName, @issueNumber, NULL, @spawnedByArchitect, @startedAt, @updatedAt, @importedFrom
      )
    `);
    let builderCount = 0;
    for (const row of builders) {
      builderCount += insertBuilder.run({
        ws, id: row.id, name: row.name, status: row.status, phase: row.phase, worktree: workspaceKey(row.worktree),
        branch: row.branch, type: row.type, taskText: row.task_text, protocolName: row.protocol_name,
        issueNumber: row.issue_number, spawnedByArchitect: row.spawned_by_architect, startedAt: row.started_at,
        updatedAt: row.updated_at, importedFrom,
      }).changes;
    }

    const insertTask = db.prepare(`
      INSERT INTO cron_tasks (id, workspace_path, task_name, last_run, last_result, last_output, enabled)
      VALUES (?, ?, ?, NULL, NULL, NULL, ?)
    `);
    let tasks = 0;
    for (const row of cronTasks) tasks += insertTask.run(getTaskId(ws, row.task_name), ws, row.task_name, row.enabled).changes;

    if (attention !== undefined) {
      insertImportedItems(db, ws, attention.items);
      insertImportedThreads(db, ws, attention);
      importFollowups(db, ws, attention.followups ?? []);
    }

    insertWorkspaceImport(db, {
      workspacePath: ws,
      source: input.source,
      exportedAt: input.exportedAt,
      importedAt: new Date(now).toISOString(),
      archiveSha256: input.archiveSha256,
      conversationFolders: input.conversationFolders,
      trustOffer: input.trustOffer.length > 0 ? input.trustOffer : null,
      trustAnsweredAt: null,
      cutoverAt: null,
    });

    let firstMessages = 0;
    for (const row of architect) {
      const body = firstMessageText({
        architect: row.id,
        source: input.source,
        exportedAt: input.exportedAt,
        carried: row.session_id !== null && input.carriedSessions.has(row.session_id),
      });
      enqueue(db, {
        workspacePath: ws,
        toAgent: row.id,
        body,
        formattedMessage: formatBuilderMessage(IMPORT_SENDER, row.id, body),
        fromAgent: IMPORT_SENDER,
        fromWorkspace: ws,
        reason: 'no-live-pty',
      }, now);
      firstMessages += 1;
    }

    return {
      architects, builders: builderCount, cronTasks: tasks, firstMessages,
      ...(attention !== undefined && { attention: attentionCounts(attention) }),
    };
  });
  return write.immediate();
}

// ============================================================================
// The route
// ============================================================================

/**
 * Answer one request to the import route: an import (or its dry run), or the answer to a
 * copy's trust offer. Every refusal is listed, each naming its item.
 */
export async function answerImportRecords(body: unknown, deps: WorkspaceImportDeps): Promise<Answer> {
  // E2: no import can be made here (the command refuses), so no request is taken either.
  if (isWindows()) return badRequest(notSupportedOnWindows('Importing a workspace'));
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return badRequest('the request must be a JSON object');
  const fields = body as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(fields, 'answerTrust')) return answerTrustOffer(fields, deps);

  const read = readImportRequest(fields);
  if (!read.ok) return read.answer;
  const request = read.fields;
  const ws = request.workspacePath;
  const homeDir = deps.homeDir();

  // With the files in place, the architect sessions kept must be the ones whose transcripts
  // this import put there. Before (a dry run), only the rows themselves are checked.
  const carriedSessions = request.dryRun ? null : sessionsInPlace(homeDir, ws, request.conversationFolders);
  const validated = validateRows(request.rows, ws, carriedSessions === null ? null : { workspaceSessions: carriedSessions });
  const refusals: ImportRefusal[] = [];
  if (!validated.ok) {
    for (const r of validated.refusals) {
      refusals.push({ code: 'INVALID_ROW', item: r.row === null ? r.table : `${r.table} row ${r.row}`, message: r.message });
    }
  } else {
    // The CLI sends rows already in agreement with the conversations; any change C8 would make
    // here means the rows and the files disagree.
    for (const a of validated.adjustments) {
      refusals.push({ code: 'SESSION_NOT_CARRIED', item: `${a.table} row ${a.row}`, message: `rows and conversation files disagree: ${a.reason}` });
    }
  }
  if (!request.dryRun && validated.ok) {
    const knownPaths = knownConversationPaths(ws, validated.rows.builders.map((b) => b.worktree));
    refusals.push(...conversationFolderRefusals(homeDir, ws, knownPaths, request.conversationFolders));
    refusals.push(...trustOfferRefusals(knownPaths, request.trustOffer ?? []));
  }

  const active = await deps.activeWorkspaces();
  const db = deps.db();
  if (request.dryRun) {
    refusals.push(...existingRowRefusals(db, ws));
    if (validated.ok) refusals.push(...addressNameRefusals(db, ws, validated.rows.known_workspaces.address_name, active));
    const tower = { stateDir: deps.stateDir() };
    const held = getWorkspaceImport(ws, db);
    const imported = held === null ? null : { archiveSha256: held.archiveSha256 };
    if (refusals.length > 0) return { status: statusFor(refusals), body: { ok: false, refusals, tower, imported } };
    return { status: 200, body: { ok: true, dryRun: true, tower, imported } };
  }
  if (refusals.length > 0 || !validated.ok) return refused(statusFor(refusals), refusals);

  let written: ImportWritten;
  try {
    written = writeImport(db, {
      workspacePath: ws,
      rows: validated.rows,
      carriedSessions: carriedSessions ?? new Set(),
      source: request.source,
      exportedAt: request.exportedAt,
      archiveSha256: request.archiveSha256,
      conversationFolders: request.conversationFolders,
      trustOffer: request.trustOffer ?? [],
      active,
    }, deps);
  } catch (err) {
    if (err instanceof Refused) return refused(statusFor(err.refusals), err.refusals);
    const code = (err as { code?: string }).code;
    if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
      // The checks inside the transaction are the rule; the keys and the address-name index are
      // the backstop, and nothing was written.
      const message = (err as Error).message;
      return refused(409, [message.includes('address_name')
        ? { code: 'NAME_TAKEN', item: printable(ws), message: `another workspace took the archive's address name during the import: ${message}` }
        : { code: 'ROW_EXISTS', item: printable(ws), message: `Tower refused a row for ${printable(ws)} that already exists: ${message}` }]);
    }
    throw err;
  }
  try {
    deps.onImported?.();
  } catch (err) {
    // The import is written; a refresh not sent only leaves open windows' overviews behind.
    console.error(`[workspace-import] overview refresh after importing ${printable(ws)} failed: ${(err as Error).message}`);
  }
  return { status: 200, body: { ok: true, dryRun: false, workspacePath: workspaceKey(ws), written } };
}

/** `{workspacePath, answerTrust: {at}}`: the person answered the copy's trust offer, yes or no. */
function answerTrustOffer(body: Record<string, unknown>, deps: WorkspaceImportDeps): Answer {
  const unknown = Object.keys(body).filter((key) => key !== 'workspacePath' && key !== 'answerTrust');
  if (unknown.length > 0) return badRequest(`unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.map((k) => printable(k)).join(', ')}`);
  const pathWhy = workspacePathRefusal(body.workspacePath);
  if (pathWhy !== null) return refused(400, [{ code: 'WORKSPACE_PATH', item: 'workspacePath', message: pathWhy }]);
  const answer = body.answerTrust;
  const at = typeof answer === 'object' && answer !== null && !Array.isArray(answer) && Object.keys(answer).join(',') === 'at'
    ? (answer as { at: unknown }).at
    : undefined;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at)) || new Date(Date.parse(at)).toISOString() !== at) {
    return badRequest('answerTrust must be { "at": <ISO 8601 time> }');
  }
  const ws = workspaceKey(body.workspacePath as string);
  const db = deps.db();
  if (getWorkspaceImport(ws, db) === null) {
    return refused(404, [{ code: 'NOT_IMPORTED', item: printable(ws), message: `${printable(ws)} has no import record on this Tower, so it has no trust offer` }]);
  }
  // The offer is made once: an answer already recorded is kept, and the caller is told.
  const changed = setTrustAnswered(db, ws, at);
  return { status: 200, body: { ok: true, trustAnswered: changed } };
}

// ============================================================================
// Cutover (C6)
// ============================================================================

type CutoverAnswer = { status: number; body: CutoverResponse };

function cutoverRefused(status: number, code: CutoverRefusalCode, message: string): CutoverAnswer {
  return { status, body: { ok: false, code, message } };
}

/**
 * Answer one cutover request, `{workspacePath}`. Refuses a workspace with no import record and
 * one already cut over. Otherwise, in one transaction, sets `cutover_at` and queues one message
 * per architect of the workspace, each delivered through the mailbox and its gate. Then, the
 * hold released, starts each of its `@startup` cron tasks once (architect's ruling, 2026-12-08)
 * and names them in the answer, or says why they could not be started.
 */
export function answerCutover(body: unknown, deps: WorkspaceImportDeps): CutoverAnswer {
  // E2: a Tower on Windows holds no copy (import refuses there), so there is nothing to cut over.
  if (isWindows()) return cutoverRefused(400, 'BAD_REQUEST', notSupportedOnWindows('Cutover'));
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return cutoverRefused(400, 'BAD_REQUEST', 'the request must be a JSON object');
  }
  const fields = body as Record<string, unknown>;
  const unknown = Object.keys(fields).filter((key) => key !== 'workspacePath');
  if (unknown.length > 0) {
    return cutoverRefused(400, 'BAD_REQUEST', `unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.map((k) => printable(k)).join(', ')}`);
  }
  const pathWhy = workspacePathRefusal(fields.workspacePath);
  if (pathWhy !== null) return cutoverRefused(400, 'BAD_REQUEST', `workspacePath ${pathWhy}`);
  const ws = workspaceKey(fields.workspacePath as string);
  const db = deps.db();
  const now = deps.now();
  const enqueue = deps.enqueue ?? enqueueMailbox;

  type Recorded = { cutoverAt: string; source: SourceTower; messagesQueued: number };
  const cut = db.transaction((): CutoverAnswer | Recorded => {
    const record = getWorkspaceImport(ws, db);
    if (record === null) {
      return cutoverRefused(404, 'NOT_A_COPY', `${printable(ws)} is not a copy on this Tower: it did not come by afx workspace import, so there is nothing to cut over`);
    }
    if (record.cutoverAt !== null) {
      return cutoverRefused(409, 'ALREADY_CUT_OVER', `${printable(ws)} was already cut over at ${record.cutoverAt}: it is the live one here, not a copy`);
    }
    const cutoverAt = new Date(now).toISOString();
    if (!setCutover(db, ws, cutoverAt)) throw new Error(`the cutover of ${printable(ws)} changed no record`);

    const message = cutoverMessageText({ source: record.source, cutoverAt });
    const architects = db.prepare('SELECT id FROM architect WHERE workspace_path = ? ORDER BY id').all(ws) as Array<{ id: string }>;
    for (const { id } of architects) {
      enqueue(db, {
        workspacePath: ws,
        toAgent: id,
        body: message,
        formattedMessage: formatBuilderMessage(CUTOVER_SENDER, id, message),
        fromAgent: CUTOVER_SENDER,
        fromWorkspace: ws,
      }, now);
    }
    return { cutoverAt, source: record.source, messagesQueued: architects.length };
  });
  const result = cut.immediate();
  if ('status' in result) return result;
  try {
    deps.onImported?.();
  } catch (err) {
    // The cutover is recorded; a refresh not sent only leaves open windows' labels behind.
    console.error(`[workspace-import] overview refresh after the cutover of ${printable(ws)} failed: ${(err as Error).message}`);
  }
  return { status: 200, body: { ok: true, workspacePath: ws, ...result, startup: startupAtCutover(ws, deps) } };
}

/**
 * The workspace's `@startup` tasks at its cutover, run once now that it is live here: their names,
 * or why none could be started. The cutover is already recorded, so a failure here is reported,
 * never thrown: the tasks then run at Tower's next start.
 */
function startupAtCutover(workspacePath: string, deps: WorkspaceImportDeps): CutoverStartup {
  if (deps.startStartupTasks === undefined) return { notStarted: 'this Tower was given no cron scheduler to start them with' };
  try {
    return { started: deps.startStartupTasks(workspacePath) };
  } catch (err) {
    console.error(`[workspace-import] @startup tasks at the cutover of ${printable(workspacePath)} not started: ${(err as Error).message}`);
    return { notStarted: (err as Error).message };
  }
}

/**
 * `POST /api/workspaces/cutover`. Refused through Codev Cloud's tunnel: declaring the copy the
 * live one is the person's act at this machine, as releasing a message is.
 */
export async function handleCutover(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: WorkspaceImportDeps,
): Promise<void> {
  let answer: CutoverAnswer;
  try {
    answer = isOverTunnel(req)
      ? cutoverRefused(403, 'NOT_OVER_TUNNEL', notOverTunnelMessage('Cutting over a copy'))
      : answerCutover(await parseJsonBody(req), deps);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return refuseOversizedBody(req, res, cutoverRefused(413, 'BAD_REQUEST', err.message).body);
    const message = (err as Error).message;
    answer = message === 'Invalid JSON'
      ? cutoverRefused(400, 'BAD_REQUEST', message)
      : { status: 500, body: { ok: false, code: 'BAD_REQUEST', message: `Tower could not record the cutover, and changed nothing: ${message}` } };
  }
  res.writeHead(answer.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(answer.body));
}

// ============================================================================
// Production wiring
// ============================================================================

/** The deps the route runs with in Tower. */
export function towerWorkspaceImportDeps(homeDir: () => string, onImported: () => void): WorkspaceImportDeps {
  return {
    db: getGlobalDb,
    homeDir,
    stateDir: () => path.dirname(getGlobalDbPath()),
    // Which workspaces run is incomplete until the startup reconcile settles (Issue #1978).
    activeWorkspaces: async () => {
      await whenStartupReconcileSettled();
      return runningWorkspacePaths();
    },
    now: Date.now,
    onImported,
    startStartupTasks: runStartupTasksAtCutover,
  };
}

/**
 * `POST /api/workspaces/import-records`. Refused through Codev Cloud's tunnel: it writes rows the
 * local command has just checked against files on this machine, so its caller is at this machine.
 */
export async function handleImportRecords(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: WorkspaceImportDeps,
): Promise<void> {
  let answer: Answer;
  try {
    answer = isOverTunnel(req)
      ? refused(403, [{ code: 'NOT_OVER_TUNNEL', item: 'request', message: notOverTunnelMessage('Importing a workspace') }])
      : await answerImportRecords(await parseJsonBody(req, IMPORT_RECORDS_MAX_BODY_BYTES), deps);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return refuseOversizedBody(req, res, badRequest(err.message).body);
    const message = (err as Error).message;
    answer = message === 'Invalid JSON'
      ? badRequest(message)
      : refused(500, [{ code: 'WRITE_FAILED', item: 'request', message: `Tower could not write the import, and wrote nothing: ${message}` }]);
  }
  res.writeHead(answer.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(answer.body));
}
