/**
 * Spec 2104 (X4, "Table-by-table", C8): the `global.db` rows an export carries.
 *
 * Four tables travel, each with only its listed columns: runtime columns (pid, port,
 * terminal_id), derived ones (cron_tasks.id, imported_from) and captured command output
 * (cron_tasks.last_output, last_result) never leave the machine. Export also reads, without
 * carrying, the workspace's import record (to refuse an uncut copy) and its held mail count.
 */

import type Database from 'better-sqlite3';
import type {
  WorkspaceCopyOf, WorkspaceRowArchitect, WorkspaceRowBuilder, WorkspaceRowCronTask, WorkspaceRowKnown, WorkspaceRows,
} from '@cluesmith/codev-types';
import { countHeld } from '../../db/mailbox.js';
import { workspaceCopyOf } from '../../state.js';
import { DEFAULT_ARCHITECT_NAME } from '../../utils/architect-name.js';
import { detectHarnessFromCommand, getBuiltinHarness } from '../../utils/harness.js';
import type { ManifestAgent } from '../workspace-archive/manifest.js';
import { worktreeInsideWorkspace } from '../workspace-import/containment.js';

/**
 * The columns `rows.json` carries, per table, in order. Import's row validation reads the
 * same lists: a row with any other column, or without one of these, is refused.
 */
export const EXPORT_COLUMNS = {
  known_workspaces: ['workspace_path', 'name', 'address_name'],
  architect: ['id', 'session_id', 'cmd', 'started_at'],
  builders: [
    'workspace_path', 'id', 'name', 'status', 'phase', 'worktree', 'branch', 'type', 'task_text',
    'protocol_name', 'issue_number', 'spawned_by_architect', 'started_at', 'updated_at',
  ],
  cron_tasks: ['task_name', 'enabled'],
} as const;

/**
 * The rows `rows.json` carries. One definition, in codev-types, shared with the import
 * request that carries the same rows to Tower.
 */
export type ExportKnownWorkspace = WorkspaceRowKnown;
export type ExportArchitect = WorkspaceRowArchitect;
export type ExportBuilder = WorkspaceRowBuilder;
export type ExportCronTask = WorkspaceRowCronTask;
export type ExportRows = WorkspaceRows;

/** Which harness an architect ran under, and whether Codev resumes its sessions by id. */
export interface ArchitectHarness {
  name: string;
  sessionCapable: boolean;
}

/**
 * The harness of an architect row, from its `cmd` by Codev's detection. A command it does not
 * recognise is Claude Code, as `resolveHarness` treats it; a retired name (gemini) has no
 * session capability, so its row is kept and starts fresh, as Tower keeps it.
 */
export function harnessFromCommand(cmd: string): ArchitectHarness {
  const name = detectHarnessFromCommand(cmd) ?? 'claude';
  return { name, sessionCapable: getBuiltinHarness(name)?.session !== undefined };
}

export interface ReadExportRowsOptions {
  /** cwd → carried session id → bytes, from the conversation selection. */
  carriedSessions: ReadonlyMap<string, ReadonlyMap<string, number>>;
  harnessOf?: (cmd: string) => ArchitectHarness;
}

export interface ExportRowsRead {
  rows: ExportRows;
  /** One line per agent row, for the manifest and the output, architects first. */
  agents: ManifestAgent[];
  /** C8: session-capable sibling architects with no carried conversation, left out. */
  leftOut: { id: string; reason: string }[];
  /**
   * Builders whose spawning architect does not travel (left out, or gone already). Their
   * `spawned_by_architect` is written as NULL, which import accepts and Tower routes to main.
   */
  reassigned: { builder: string; architect: string }[];
  /**
   * Builders whose worktree does not lie under the workspace. They are written as they are,
   * but import refuses an archive holding one (Row validation, Containment), so export warns.
   */
  outsideWorktrees: { builder: string; worktree: string }[];
  /** The workspace's held mail, which stays on this machine. */
  heldMail: number;
  /** Non-null when the workspace is itself a copy not yet cut over (export refuses it). */
  copyOf: WorkspaceCopyOf | null;
}

export class NotKnownWorkspaceError extends Error {
  constructor(readonly workspacePath: string) {
    super(`${workspacePath} is not a workspace this Tower knows. See: afx workspace list`);
    this.name = 'NotKnownWorkspaceError';
  }
}

/** The workspace's rows as stored, read in one transaction, before any conversation is chosen. */
export interface RawExportRows {
  known: ExportKnownWorkspace;
  architects: ExportArchitect[];
  builders: ExportBuilder[];
  cronTasks: ExportCronTask[];
  heldMail: number;
  copyOf: WorkspaceCopyOf | null;
}

/**
 * Read the workspace's rows for export, in one read transaction. `db` must be read-only
 * (`openDatabase(path, { readonly: true })`): export never writes to `global.db`.
 * `workspacePath` is the path as `known_workspaces` stores it.
 *
 * The command reads once, chooses conversations from the builder rows' worktrees, then
 * classifies with {@link classifyExportRows}, so both steps see the same rows.
 */
export function readRawExportRows(db: Database.Database, workspacePath: string): RawExportRows {
  if (!db.readonly) throw new Error('readRawExportRows needs a read-only database handle');
  const read = db.transaction((): RawExportRows => {
    const known = db
      .prepare('SELECT workspace_path, name, address_name FROM known_workspaces WHERE workspace_path = ?')
      .get(workspacePath) as ExportKnownWorkspace | undefined;
    if (known === undefined) throw new NotKnownWorkspaceError(workspacePath);
    const architects = db
      .prepare(`SELECT ${EXPORT_COLUMNS.architect.join(', ')} FROM architect WHERE workspace_path = ? ORDER BY id = ? DESC, id`)
      .all(workspacePath, DEFAULT_ARCHITECT_NAME) as ExportArchitect[];
    const builders = db
      .prepare(`SELECT ${EXPORT_COLUMNS.builders.join(', ')} FROM builders WHERE workspace_path = ? ORDER BY started_at, id`)
      .all(workspacePath) as ExportBuilder[];
    const cronTasks = db
      .prepare(`SELECT ${EXPORT_COLUMNS.cron_tasks.join(', ')} FROM cron_tasks WHERE workspace_path = ? ORDER BY task_name`)
      .all(workspacePath) as ExportCronTask[];
    return {
      known, architects, builders, cronTasks,
      heldMail: countHeld(db, workspacePath),
      copyOf: workspaceCopyOf(workspacePath, db),
    };
  });
  return read.deferred();
}

/**
 * What travels of the rows `raw` holds, given the carried conversations (C8): an architect
 * whose session travels keeps it; `main`, or a sibling without session capability, travels
 * with no session and starts fresh; a session-capable sibling with no conversation is left out.
 */
export function classifyExportRows(raw: RawExportRows, opts: ReadExportRowsOptions): ExportRowsRead {
  const harnessOf = opts.harnessOf ?? harnessFromCommand;
  const { known, architects, builders, cronTasks, heldMail, copyOf } = raw;

  const workspaceSessions = opts.carriedSessions.get(known.workspace_path);
  const agents: ManifestAgent[] = [];
  const leftOut: ExportRowsRead['leftOut'] = [];
  const carriedArchitects: ExportArchitect[] = [];

  for (const row of architects) {
    const harness = harnessOf(row.cmd);
    const isMain = row.id === DEFAULT_ARCHITECT_NAME;
    const carried = harness.name === 'claude'
      && row.session_id !== null
      && workspaceSessions?.has(row.session_id) === true;
    if (carried) {
      carriedArchitects.push(row);
      agents.push({ kind: 'architect', id: row.id, harness: harness.name, carried: true, sessions: 1, reason: null });
      continue;
    }

    const why = harness.name !== 'claude'
      ? `${harness.name} conversations are not carried`
      : row.session_id === null
        ? 'it has no stored session'
        : 'its session was not among the carried transcripts';
    if (!isMain && harness.sessionCapable) {
      const reason = `${why}; not imported, because Tower removes a sibling architect with no conversation to resume. Add it again on the new machine with: afx workspace add-architect --name ${row.id}`;
      leftOut.push({ id: row.id, reason });
      agents.push({ kind: 'architect', id: row.id, harness: harness.name, carried: false, sessions: 0, reason });
      continue;
    }
    carriedArchitects.push({ ...row, session_id: null });
    agents.push({ kind: 'architect', id: row.id, harness: harness.name, carried: false, sessions: 0, reason: `${why}; it starts fresh` });
  }

  // Import accepts a builder's spawning architect only when it names an architect row in the
  // archive (Row validation, Containment); one that does not travel is written as NULL.
  const travelling = new Set(carriedArchitects.map((a) => a.id));
  const reassigned: ExportRowsRead['reassigned'] = [];
  const exportedBuilders = builders.map((row) => {
    if (row.spawned_by_architect === null || travelling.has(row.spawned_by_architect)) return row;
    reassigned.push({ builder: row.id, architect: row.spawned_by_architect });
    return { ...row, spawned_by_architect: null };
  });

  const outsideWorktrees = builders
    .filter((row) => !worktreeInsideWorkspace(row.worktree, known.workspace_path))
    .map((row) => ({ builder: row.id, worktree: row.worktree }));

  for (const row of builders) {
    const sessions = opts.carriedSessions.get(row.worktree)?.size ?? 0;
    agents.push({
      kind: 'builder',
      id: row.id,
      harness: sessions > 0 ? 'claude' : 'unknown',
      carried: sessions > 0,
      sessions,
      reason: sessions > 0 ? null : 'no conversation found for this worktree',
    });
  }

  return {
    rows: { known_workspaces: known, architect: carriedArchitects, builders: exportedBuilders, cron_tasks: cronTasks },
    agents,
    leftOut,
    reassigned,
    outsideWorktrees,
    heldMail,
    copyOf,
  };
}

/** {@link readRawExportRows} then {@link classifyExportRows}. */
export function readExportRows(db: Database.Database, workspacePath: string, opts: ReadExportRowsOptions): ExportRowsRead {
  return classifyExportRows(readRawExportRows(db, workspacePath), opts);
}
