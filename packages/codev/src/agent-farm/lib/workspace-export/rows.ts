/**
 * Spec 2104 (X4, "Table-by-table", C8): the `global.db` rows an export carries.
 *
 * Four tables travel, and the workspace's Attention history (Spec 2303, `attention.ts`), each with only its listed columns: runtime columns (pid, port,
 * terminal_id), derived ones (cron_tasks.id, imported_from) and captured command output
 * (cron_tasks.last_output, last_result) never leave the machine. Export also reads, without
 * carrying, the workspace's import record (to refuse an uncut copy) and its held mail count.
 *
 * Export reads a database back to schema v17 (Codev 3.3.0), read-only, so a machine can be left
 * without restarting its Tower first. Checked column by column against the migration history:
 * every column read here exists at v17 and no migration from v17 to v33 changes its meaning,
 * except those that later versions add: `known_workspaces.address_name` (v20; absent means none),
 * the `workspace_imports` table (v26; absent means the workspace is not a copy), the
 * architect's launch record columns (v29, Spec 2178; absent means unrecorded) and the Attention
 * tables (v30, v32 and v33; absent means nothing of that kind was kept). The columns are
 * checked again at runtime, and a missing one stops export, naming it.
 */

import type Database from 'better-sqlite3';
import type {
  WorkspaceCopyOf, WorkspaceRowArchitect, WorkspaceRowBuilder, WorkspaceRowCronTask, WorkspaceRowKnown, WorkspaceRows, WorkspaceRowsAttention,
} from '@cluesmith/codev-types';
import { countHeld } from '../../db/mailbox.js';
import { workspaceCopyOf } from '../../state.js';
import type { RegisteredWorkspace } from '../../utils/workspace-address.js';
import { DEFAULT_ARCHITECT_NAME } from '../../utils/architect-name.js';
import { detectHarnessFromCommand, getBuiltinHarness } from '../../utils/harness.js';
import {
  isLaunchRecord, launchColumnsOf, storedLaunchOf, type LaunchRecord, type StoredLaunch,
} from '../../utils/launch-profiles.js';
import type { ManifestAgent } from '../workspace-archive/manifest.js';
import { worktreeInsideWorkspace } from '../workspace-import/containment.js';
import { readAttentionRows } from './attention.js';

/** The oldest schema export reads: Codev 3.3.0. Before it, agents lived in per-workspace files. */
export const MIN_EXPORT_SCHEMA_VERSION = 17;

/** What the source's schema holds beyond the v17 columns every read needs. */
export interface ExportSchema {
  /** `known_workspaces.address_name` (v20). */
  addressName: boolean;
  /** The `workspace_imports` table (v26). */
  workspaceImports: boolean;
  /** The architect's launch record columns, `profile`, `harness` and `command` (v29, Spec 2178). */
  launchRecords: boolean;
  /** The questions, answers and requests of the Attention page (`attention_thread`, v30). */
  attentionThread: boolean;
  /** The requests the owner ended (`attention_request_done`, v32). */
  attentionRequestDone: boolean;
  /** The kept log of Attention items (`attention_item` and its rows, v33, Spec 2303). */
  attentionLog: boolean;
  /** Architect follow-ups and their posts (v37). */
  attentionFollowups: boolean;
}

function columnsOf(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
}

/**
 * The source schema's optional parts, after checking that every column export reads is there.
 * A missing one throws, naming each: a database matching no release is not guessed at.
 */
export function readExportSchema(db: Database.Database): ExportSchema {
  const required: Record<string, readonly string[]> = {
    known_workspaces: ['workspace_path', 'name'],
    architect: ['workspace_path', ...EXPORT_COLUMNS.architect],
    builders: EXPORT_COLUMNS.builders,
    cron_tasks: ['workspace_path', ...EXPORT_COLUMNS.cron_tasks],
    mailbox: ['workspace_path', 'status'],
  };
  const missing: string[] = [];
  for (const [table, columns] of Object.entries(required)) {
    const present = new Set(columnsOf(db, table));
    for (const column of columns) if (!present.has(column)) missing.push(`${table}.${column}`);
  }
  if (missing.length > 0) {
    throw new Error(`global.db lacks ${missing.join(', ')}, which export reads: its schema matches no Codev release export knows.`);
  }
  const architectColumns = columnsOf(db, 'architect');
  return {
    addressName: columnsOf(db, 'known_workspaces').includes('address_name'),
    workspaceImports: columnsOf(db, 'workspace_imports').length > 0,
    launchRecords: LAUNCH_COLUMNS.every((c) => architectColumns.includes(c)),
    attentionThread: columnsOf(db, 'attention_thread').length > 0,
    attentionRequestDone: columnsOf(db, 'attention_request_done').length > 0,
    attentionLog: columnsOf(db, 'attention_item').length > 0,
    attentionFollowups: columnsOf(db, 'attention_followup').length > 0,
  };
}

/** An architect's launch record columns (Spec 2178), carried only for a profile or one-off. */
export const LAUNCH_COLUMNS = ['profile', 'harness', 'command'] as const;

/** The registered workspaces, for resolving which one to export, on any schema export reads. */
export function readRegisteredWorkspaces(db: Database.Database): RegisteredWorkspace[] {
  const schema = readExportSchema(db);
  const rows = db
    .prepare(`SELECT workspace_path, ${schema.addressName ? 'address_name' : 'NULL AS address_name'} FROM known_workspaces`)
    .all() as Array<{ workspace_path: string; address_name: string | null }>;
  return rows.map((row) => ({ workspacePath: row.workspace_path, explicitName: row.address_name }));
}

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
  return harnessNamed(detectHarnessFromCommand(cmd) ?? 'claude');
}

/** A harness by name: a custom one (agy) has no session capability, as a retired one has none. */
function harnessNamed(name: string): ArchitectHarness {
  return { name, sessionCapable: getBuiltinHarness(name)?.session !== undefined };
}

/**
 * C8's harness for an architect row: its recorded harness first (Spec 2178), since a custom-harness
 * architect has no conversation and its `cmd` cannot say so; then `harnessOf(cmd)` as before, for
 * an unrecorded row or a default record naming no harness.
 */
export function architectHarnessOf(
  row: { cmd: string; launch?: LaunchRecord },
  harnessOf: (cmd: string) => ArchitectHarness,
): ArchitectHarness {
  return row.launch?.harness != null ? harnessNamed(row.launch.harness) : harnessOf(row.cmd);
}

/**
 * The launch columns an archive carries for `record`: all three for a profile or one-off, none
 * for a default (which means the new machine's default there) or an unrecorded row, so such an
 * archive is still importable by a Tower from before Spec 2178.
 */
export function carriedLaunchColumns(record: LaunchRecord | undefined): Pick<ExportArchitect, 'profile' | 'harness' | 'command'> {
  if (record === undefined || record.profile === 'default') return {};
  const columns = launchColumnsOf(record);
  // Only a default record has a null harness (checkedLaunchRecord), and a default is not carried.
  return { profile: columns.profile, harness: columns.harness as string, command: columns.command };
}

/**
 * The launch record an archive's architect row carries, if it carries one Codev can read. Import's
 * row validation refuses any other (`launch-record`), so on a validated row this is the record.
 */
export function carriedLaunchRecord(row: WorkspaceRowArchitect): LaunchRecord | undefined {
  const stored = storedLaunchOf(row, `the launch record of architect ${row.id}`);
  return stored !== undefined && isLaunchRecord(stored) ? stored : undefined;
}

/**
 * Export refuses a workspace whose architect has a launch record it cannot read: it carries no
 * record it would have to guess at, and leaving it out would start that architect on the default.
 */
export function launchRecordRefusals(raw: Pick<RawExportRows, 'architects'>): string[] {
  return raw.architects.flatMap((row) =>
    row.launch !== undefined && !isLaunchRecord(row.launch)
      ? [`The architect ${row.id} has a launch record that cannot be read (${row.launch.unreadable}); export does not carry a record it cannot read.`]
      : []);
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
  /** Spec 2303: whether the source keeps the items of the Attention page; one from before v33 does not. */
  keepsItems: boolean;
}

export class NotKnownWorkspaceError extends Error {
  constructor(readonly workspacePath: string) {
    super(`${workspacePath} is not a workspace this Tower knows. See: afx workspace list`);
    this.name = 'NotKnownWorkspaceError';
  }
}

/**
 * An architect row as stored: the columns that travel, and its launch record (Spec 2178), absent
 * for an unrecorded row or a database before v29.
 */
export type RawExportArchitect = Pick<ExportArchitect, 'id' | 'session_id' | 'cmd' | 'started_at'> & { launch?: StoredLaunch };

/** The workspace's rows as stored, read in one transaction, before any conversation is chosen. */
export interface RawExportRows {
  known: ExportKnownWorkspace;
  architects: RawExportArchitect[];
  builders: ExportBuilder[];
  cronTasks: ExportCronTask[];
  /** Spec 2303: null when nothing is logged. */
  attention: WorkspaceRowsAttention | null;
  keepsItems: boolean;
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
    const schema = readExportSchema(db);
    const known = db
      .prepare(`SELECT workspace_path, name, ${schema.addressName ? 'address_name' : 'NULL AS address_name'} FROM known_workspaces WHERE workspace_path = ?`)
      .get(workspacePath) as ExportKnownWorkspace | undefined;
    if (known === undefined) throw new NotKnownWorkspaceError(workspacePath);
    const launchSelect = schema.launchRecords
      ? LAUNCH_COLUMNS.join(', ')
      : LAUNCH_COLUMNS.map((c) => `NULL AS ${c}`).join(', ');
    const architectRows = db
      .prepare(`SELECT ${EXPORT_COLUMNS.architect.join(', ')}, ${launchSelect} FROM architect WHERE workspace_path = ? ORDER BY id = ? DESC, id`)
      .all(workspacePath, DEFAULT_ARCHITECT_NAME) as Array<RawExportArchitect & Record<(typeof LAUNCH_COLUMNS)[number], string | null>>;
    const architects = architectRows.map(({ profile, harness, command, ...row }): RawExportArchitect => {
      const launch = storedLaunchOf({ profile, harness, command }, `the launch record of architect ${row.id}`);
      return launch === undefined ? row : { ...row, launch };
    });
    const builders = db
      .prepare(`SELECT ${EXPORT_COLUMNS.builders.join(', ')} FROM builders WHERE workspace_path = ? ORDER BY started_at, id`)
      .all(workspacePath) as ExportBuilder[];
    const cronTasks = db
      .prepare(`SELECT ${EXPORT_COLUMNS.cron_tasks.join(', ')} FROM cron_tasks WHERE workspace_path = ? ORDER BY task_name`)
      .all(workspacePath) as ExportCronTask[];
    return {
      known, architects, builders, cronTasks,
      attention: readAttentionRows(db, workspacePath, schema),
      keepsItems: schema.attentionLog,
      heldMail: countHeld(db, workspacePath),
      copyOf: schema.workspaceImports ? workspaceCopyOf(workspacePath, db) : null,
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
  const { known, architects, builders, cronTasks, attention, keepsItems, heldMail, copyOf } = raw;

  const workspaceSessions = opts.carriedSessions.get(known.workspace_path);
  const agents: ManifestAgent[] = [];
  const leftOut: ExportRowsRead['leftOut'] = [];
  const carriedArchitects: ExportArchitect[] = [];

  const unreadable = launchRecordRefusals(raw);
  if (unreadable.length > 0) throw new Error(unreadable.join(' '));

  for (const { launch, ...stored } of architects) {
    const record = launch !== undefined && isLaunchRecord(launch) ? launch : undefined;
    const row: ExportArchitect = { ...stored, ...carriedLaunchColumns(record) };
    const harness = architectHarnessOf({ cmd: row.cmd, launch: record }, harnessOf);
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
    rows: {
      known_workspaces: known,
      architect: carriedArchitects,
      builders: exportedBuilders,
      cron_tasks: cronTasks,
      ...(attention !== null && { attention }),
    },
    agents,
    leftOut,
    reassigned,
    outsideWorktrees,
    heldMail,
    copyOf,
    keepsItems,
  };
}

/** {@link readRawExportRows} then {@link classifyExportRows}. */
export function readExportRows(db: Database.Database, workspacePath: string, opts: ReadExportRowsOptions): ExportRowsRead {
  return classifyExportRows(readRawExportRows(db, workspacePath), opts);
}
