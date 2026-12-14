/**
 * Spec 2104 (I2a, I3, F2, C8): everything import decides about an archive's rows and trust
 * list without touching the filesystem.
 *
 * `rows.json` and the manifest's trust list are untrusted. The CLI runs these checks before it
 * writes anything, and Tower's import route runs them again on what the CLI sends: both call
 * the same functions, so the two cannot disagree. Every check reports all it finds (a dry run
 * lists every refusal at once), each naming the table, the row and the rule.
 */

import path from 'node:path';
import { isBuilderWorktreePath } from '@cluesmith/codev-sdk/builder-worktree';
import type {
  RowRefusal,
  RowRule,
  SourceTower,
  WorkspaceRowArchitect,
  WorkspaceRowBuilder,
  WorkspaceRowCronTask,
  WorkspaceRowKnown,
  WorkspaceRowLaunch,
  WorkspaceRows,
  WorkspaceRowsTable,
} from '@cluesmith/codev-types';
import { isCanonicalUuid } from '../../peer/contract.js';
import { DEFAULT_ARCHITECT_NAME, validateArchitectName } from '../../utils/architect-name.js';
import { agentIdReservationError, parseAddress } from '../../utils/agent-names.js';
import { encodeClaudeProjectDir } from '../../utils/claude-session-discovery.js';
import { validateProposedName } from '../../utils/workspace-address.js';
import { printable, UNPRINTABLE_CHAR } from '../unprintable.js';
import {
  architectHarnessOf, carriedLaunchRecord, EXPORT_COLUMNS, harnessFromCommand, LAUNCH_COLUMNS, type ArchitectHarness,
} from '../workspace-export/rows.js';
import { isLaunchRecord, isProfileName, storedLaunchOf } from '../../utils/launch-profiles.js';
import { isPlainPosixPath, worktreeInsideWorkspace } from './containment.js';
import { checkAttention } from './validate-attention.js';

/** The parts that are tables of columns; the Attention history is checked on its own (Spec 2303). */
type RowsPart = Exclude<keyof WorkspaceRows, 'attention'>;

/** No TEXT value may exceed this many bytes (UTF-8)... */
export const MAX_TEXT_BYTES = 64 * 1024;
/** ...except `builders.task_text`, which may reach this. */
export const MAX_TASK_TEXT_BYTES = 1024 * 1024;

/** `builders.status` values the schema's CHECK allows. */
export const BUILDER_STATUSES = ['spawning', 'implementing', 'blocked', 'pr', 'complete'] as const;
/** `builders.type` values the schema's CHECK allows. */
export const BUILDER_TYPES = ['spec', 'task', 'protocol', 'shell', 'worktree', 'bugfix', 'pir'] as const;

type ColumnType = 'text' | 'nullable-text' | 'flag';

/**
 * Each carried column's type, per the schema. Keyed by the row types, so a column added to one
 * without the other does not compile; a test holds these keys to {@link EXPORT_COLUMNS}. An
 * architect's launch record columns (Spec 2178) are optional and checked on their own.
 */
export const COLUMN_TYPES: {
  known_workspaces: Record<keyof WorkspaceRowKnown, ColumnType>;
  architect: Record<Exclude<keyof WorkspaceRowArchitect, keyof WorkspaceRowLaunch>, ColumnType>;
  builders: Record<keyof WorkspaceRowBuilder, ColumnType>;
  cron_tasks: Record<keyof WorkspaceRowCronTask, ColumnType>;
} = {
  known_workspaces: { workspace_path: 'text', name: 'text', address_name: 'nullable-text' },
  architect: { id: 'text', session_id: 'nullable-text', cmd: 'text', started_at: 'text' },
  builders: {
    workspace_path: 'text', id: 'text', name: 'text', status: 'text', phase: 'text', worktree: 'text',
    branch: 'text', type: 'text', task_text: 'nullable-text', protocol_name: 'nullable-text',
    issue_number: 'nullable-text', spawned_by_architect: 'nullable-text', started_at: 'text', updated_at: 'text',
  },
  // `enabled` is the person's choice, stored 1 or 0; nothing reads any other value.
  cron_tasks: { task_name: 'text', enabled: 'flag' },
};

const ROWS_KEYS: readonly RowsPart[] = ['known_workspaces', 'architect', 'builders', 'cron_tasks'];

// ============================================================================
// The workspace path (spec I3, and "One workspace")
// ============================================================================

/** A drive-letter path (`C:\x`, `C:/x`, `C:`) or a UNC path (`\\server\share`). */
const WINDOWS_PATH = /^(?:[A-Za-z]:(?:[\\/]|$)|\\\\)/;

/**
 * Why `workspacePath` cannot be the path of an imported workspace on this machine, or null when
 * it can. It must be absolute in POSIX form (import refuses on Windows, so the target is always
 * POSIX), written the one way (no `.`, `..`, doubled or trailing `/`), and not a builder
 * worktree, which Tower never treats as a workspace.
 */
export function workspacePathRefusal(workspacePath: unknown): string | null {
  if (typeof workspacePath !== 'string' || workspacePath === '') return 'the workspace path is missing';
  const shown = printable(workspacePath);
  if (WINDOWS_PATH.test(workspacePath)) {
    return `${shown} is a Windows path, which cannot exist on this machine; import the archive on the platform it came from`;
  }
  if (workspacePath.includes('\0')) return `${shown} contains a NUL character`;
  if (!workspacePath.startsWith('/')) return `${shown} is not an absolute path`;
  if (workspacePath === '/') return 'the workspace path cannot be the root directory';
  if (!isPlainPosixPath(workspacePath)) {
    return `${shown} is not written in its plain form (no ".", "..", doubled or trailing "/")`;
  }
  if (isBuilderWorktreePath(workspacePath)) {
    return `${shown} is a builder worktree (under a .builders folder), which Tower never treats as a workspace`;
  }
  return null;
}

// ============================================================================
// The source and export time (they are printed, and written into a first message)
// ============================================================================

const MAX_SOURCE_FIELD_LENGTH = 255;

/**
 * Why the manifest's `source` and `exportedAt` cannot be recorded, or null when they can. Both
 * are printed on terminals and written into each architect's first message, so no control or
 * formatting character is accepted, and each field is at most 255 characters. `exportedAt` is
 * an ISO 8601 time exactly as export writes it (`Date.toISOString()`).
 */
export function sourceRefusal(source: SourceTower, exportedAt: string): string | null {
  for (const [field, value] of [['towerId', source.towerId], ['towerSlug', source.towerSlug], ['hostname', source.hostname]] as const) {
    if (value === null) continue;
    if (value === '' || value.length > MAX_SOURCE_FIELD_LENGTH || UNPRINTABLE_CHAR.test(value)) {
      return `source.${field} must be 1 to ${MAX_SOURCE_FIELD_LENGTH} printable characters`;
    }
  }
  const time = Date.parse(exportedAt);
  if (Number.isNaN(time) || new Date(time).toISOString() !== exportedAt) {
    return `exportedAt ${shown(exportedAt, 64)} is not an ISO 8601 time as export writes it`;
  }
  return null;
}

// ============================================================================
// Rows (spec I2a, "Row validation")
// ============================================================================

/** The architect sessions an archive carries for the workspace path (its `encode(path)` folder). */
export interface CarriedConversations {
  workspaceSessions: ReadonlySet<string>;
}

/** A change row validation made to make the rows agree with the carried conversations (C8). */
export interface RowAdjustment {
  table: 'architect' | 'builders';
  row: string;
  change: 'session-cleared' | 'left-out' | 'spawner-cleared';
  /** One sentence for the output: what happened and what the person can do. */
  reason: string;
}

export type RowsValidation =
  | {
    ok: true;
    /** The rows to write: C8 applied. */
    rows: WorkspaceRows;
    /** What C8 changed, in row order. Empty when the rows already agree with the conversations. */
    adjustments: RowAdjustment[];
    /** The architects that will start fresh (no session to resume), by name. */
    startsFresh: string[];
  }
  | { ok: false; refusals: RowRefusal[] };

export interface ValidateRowsOptions {
  /** The harness of an architect row, from its command; defaults to export's detection. */
  harnessOf?: (cmd: string) => ArchitectHarness;
}

/** A value from the archive, safe to print and short enough for one line. */
function shown(value: string, max = 80): string {
  const text = printable(value);
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function rowLabel(row: unknown, key: string, index: number): string {
  if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
    const value = (row as Record<string, unknown>)[key];
    if (typeof value === 'string' && value !== '') return shown(value, 64);
  }
  return `#${index + 1}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class Refusals {
  readonly list: RowRefusal[] = [];

  add(table: WorkspaceRowsTable, row: string | null, rule: RowRule, sentence: string): void {
    const where = row === null ? table : `${table} row ${row}`;
    this.list.push({ table, row, rule, message: `rows.json ${where}: ${sentence}` });
  }
}

/**
 * Check one row's columns: exactly the carried ones, each of its type and size. Returns false
 * when the row is not usable for the checks that follow.
 */
function checkColumns(
  part: RowsPart,
  row: unknown,
  label: string,
  refusals: Refusals,
): row is Record<string, unknown> {
  if (!isPlainObject(row)) {
    refusals.add(part, label, 'shape', 'is not an object');
    return false;
  }
  const columns: readonly string[] = EXPORT_COLUMNS[part];
  const types = COLUMN_TYPES[part] as Record<string, ColumnType>;
  // Spec 2178: an architect row may carry its launch record's columns, each text when present.
  const optional: readonly string[] = part === 'architect' ? LAUNCH_COLUMNS : [];
  let usable = true;
  for (const key of Object.keys(row)) {
    if (!columns.includes(key) && !optional.includes(key)) {
      refusals.add(part, label, 'unknown-column', `has the column "${shown(key, 64)}", which import does not carry`);
      usable = false;
    }
  }
  for (const column of columns) {
    if (!Object.prototype.hasOwnProperty.call(row, column)) {
      refusals.add(part, label, 'missing-column', `has no "${column}" column`);
      usable = false;
      continue;
    }
    const value = row[column];
    const type = types[column];
    if (type === 'flag') {
      if (value !== 0 && value !== 1) {
        refusals.add(part, label, 'type', `"${column}" must be the integer 1 or 0`);
        usable = false;
      }
      continue;
    }
    if (value === null && type === 'nullable-text') continue;
    if (typeof value !== 'string') {
      refusals.add(part, label, 'type', `"${column}" must be text${type === 'nullable-text' ? ' or null' : ''}`);
      usable = false;
      continue;
    }
    const limit = part === 'builders' && column === 'task_text' ? MAX_TASK_TEXT_BYTES : MAX_TEXT_BYTES;
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes > limit) {
      refusals.add(part, label, 'size', `"${column}" is ${bytes} bytes; the most allowed is ${limit}`);
      usable = false;
    }
  }
  for (const column of optional) {
    if (!Object.prototype.hasOwnProperty.call(row, column)) continue;
    const value = row[column];
    if (typeof value !== 'string') {
      refusals.add(part, label, 'type', `"${column}" must be text`);
      usable = false;
      continue;
    }
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes > MAX_TEXT_BYTES) {
      refusals.add(part, label, 'size', `"${column}" is ${bytes} bytes; the most allowed is ${MAX_TEXT_BYTES}`);
      usable = false;
    }
  }
  return usable;
}

/**
 * Why an architect row's launch record (Spec 2178) cannot be imported, or null when it can, or
 * when the row carries none. The three columns travel together; the record is one Codev writes
 * (`command` the JSON of its words); and it is a profile's or a one-off's, never a default's,
 * which export never carries (a default means the new machine's default). Its profile and harness
 * names are printed, so each is held to a printable rule.
 */
function launchRecordRefusal(row: Record<string, unknown>): string | null {
  const present = LAUNCH_COLUMNS.filter((c) => Object.prototype.hasOwnProperty.call(row, c));
  if (present.length === 0) return null;
  if (present.length !== LAUNCH_COLUMNS.length) {
    return `carries ${present.map((c) => `"${c}"`).join(', ')} without the rest of the launch record (${LAUNCH_COLUMNS.join(', ')} travel together)`;
  }
  const profile = row.profile as string;
  if (profile === 'default') {
    return 'carries a default launch record, which export never writes: a default architect starts on this machine\'s default';
  }
  if (profile !== 'one-off' && !isProfileName(profile)) {
    return `"profile" ${shown(profile, 64)} is neither one-off nor a profile name (lowercase letters, digits and hyphens, at most 32)`;
  }
  const harness = row.harness as string;
  if (harness !== harness.trim() || UNPRINTABLE_CHAR.test(harness)) {
    return `"harness" ${shown(harness, 64)} has spaces at its ends or control characters`;
  }
  const stored = storedLaunchOf(
    { profile, harness, command: row.command as string },
    'the launch record',
  );
  return stored !== undefined && !isLaunchRecord(stored) ? stored.unreadable : null;
}



/** The address grammar's reading of a builder id: alone, it must read back as itself. */
function builderIdRefusal(id: string): string | null {
  const reserved = agentIdReservationError(id);
  if (reserved !== null) return reserved;
  if (id !== id.trim() || UNPRINTABLE_CHAR.test(id)) {
    return `'${shown(id, 64)}' is not a valid builder id: it has spaces at its ends or control characters`;
  }
  const parsed = parseAddress(id);
  if (!parsed.ok || parsed.address.kind !== 'id' || parsed.address.workspace !== undefined
    || parsed.address.name !== id.toLowerCase()) {
    return `'${shown(id, 64)}' is not a valid builder id: an address naming it would not read back as it`;
  }
  return null;
}

/** An architect's name: `main`, or a sibling name by the architect-name rule. */
function architectIdRefusal(id: string): string | null {
  if (id === DEFAULT_ARCHITECT_NAME) return null;
  return validateArchitectName(id);
}

/** A stored explicit address name: lower-cased, and allowed by the address-name rules (Spec 1940). */
function addressNameRefusal(name: string, workspacePath: string): string | null {
  const checked = validateProposedName(name, workspacePath, [], []);
  if (!checked.ok) return checked.message;
  if (checked.name !== name) return `'${shown(name, 64)}' is not stored lower-cased, as Tower stores every address name`;
  return null;
}

/**
 * Validate `rows` (the parsed `rows.json`) for the workspace at `workspacePath` (the manifest's).
 *
 * Refuses, naming the table, row and rule: a shape other than the four parts, and the Attention
 * history where there is one (validate-attention.ts); an unknown or
 * missing column; a value of the wrong type or over its size; a `workspace_path` other than the
 * manifest's; a status or type the schema does not allow; an agent name the address grammar does
 * not read; an address name the naming rules refuse; a session id that is not a UUID; a worktree
 * outside the workspace; a spawning architect not in the archive; a repeated key.
 *
 * Then, when `carried` is given, applies C8: an architect session with no carried transcript is
 * cleared for `main` and for a harness without session capability, and a session-capable sibling
 * with no conversation is left out (and a builder it spawned is handed to `main`). With
 * `carried` null the files are not in place yet and only the rows are checked.
 */
export function validateRows(
  rows: unknown,
  workspacePath: string,
  carried: CarriedConversations | null,
  opts: ValidateRowsOptions = {},
): RowsValidation {
  const refusals = new Refusals();
  const pathRefusal = workspacePathRefusal(workspacePath);
  if (pathRefusal !== null) {
    refusals.add('rows.json', null, 'workspace-path', pathRefusal);
    return { ok: false, refusals: refusals.list };
  }
  if (!isPlainObject(rows)) {
    refusals.add('rows.json', null, 'shape', 'is not a JSON object');
    return { ok: false, refusals: refusals.list };
  }
  const keys = Object.keys(rows);
  const unknownKeys = keys.filter((k) => !(ROWS_KEYS as readonly string[]).includes(k) && k !== 'attention');
  const missingKeys = ROWS_KEYS.filter((k) => !keys.includes(k));
  if (unknownKeys.length > 0 || missingKeys.length > 0) {
    const parts = [
      ...unknownKeys.map((k) => `an unknown part "${shown(k, 64)}"`),
      ...missingKeys.map((k) => `no "${k}" part`),
    ];
    refusals.add('rows.json', null, 'shape', `must hold known_workspaces, architect, builders and cron_tasks, and may hold attention; it has ${parts.join(', ')}`);
    return { ok: false, refusals: refusals.list };
  }
  for (const part of ['architect', 'builders', 'cron_tasks'] as const) {
    if (!Array.isArray(rows[part])) refusals.add(part, null, 'shape', 'must be a list');
  }
  if (refusals.list.length > 0) return { ok: false, refusals: refusals.list };

  const samePath = (part: RowsPart, label: string, value: unknown): void => {
    if (value !== workspacePath) {
      refusals.add(part, label, 'workspace-path', `"workspace_path" is ${shown(String(value))}, not the archive's workspace path ${shown(workspacePath)}`);
    }
  };

  // known_workspaces: one row, for the workspace.
  const known = rows.known_workspaces;
  const knownLabel = rowLabel(known, 'workspace_path', 0);
  if (checkColumns('known_workspaces', known, knownLabel, refusals)) {
    samePath('known_workspaces', knownLabel, known.workspace_path);
    if (known.address_name !== null) {
      const why = addressNameRefusal(known.address_name as string, workspacePath);
      if (why !== null) refusals.add('known_workspaces', knownLabel, 'address-name', why);
    }
  }

  // architect
  const architects = rows.architect as unknown[];
  const architectIds = new Set<string>();
  // A builder's spawning architect is looked up among every architect row that names itself,
  // so a row refused for another column does not also refuse the builders it spawned.
  const namedArchitects = new Set(architects.flatMap((row) => {
    const id = isPlainObject(row) ? row.id : undefined;
    return typeof id === 'string' ? [id] : [];
  }));
  architects.forEach((row, i) => {
    const label = rowLabel(row, 'id', i);
    if (!checkColumns('architect', row, label, refusals)) return;
    const id = row.id as string;
    const nameWhy = architectIdRefusal(id);
    if (nameWhy !== null) refusals.add('architect', label, 'agent-name', nameWhy);
    if (row.session_id !== null && !isCanonicalUuid(row.session_id)) {
      refusals.add('architect', label, 'session-id', `"session_id" ${shown(row.session_id as string, 64)} is not a UUID`);
    }
    const launchWhy = launchRecordRefusal(row);
    if (launchWhy !== null) refusals.add('architect', label, 'launch-record', launchWhy);
    if (architectIds.has(id)) refusals.add('architect', label, 'duplicate', `another architect row has the id ${shown(id, 64)}`);
    architectIds.add(id);
  });

  // builders
  const builders = rows.builders as unknown[];
  const builderIds = new Set<string>();
  builders.forEach((row, i) => {
    const label = rowLabel(row, 'id', i);
    if (!checkColumns('builders', row, label, refusals)) return;
    samePath('builders', label, row.workspace_path);
    const id = row.id as string;
    const idWhy = builderIdRefusal(id);
    if (idWhy !== null) refusals.add('builders', label, 'agent-name', idWhy);
    if (!(BUILDER_STATUSES as readonly string[]).includes(row.status as string)) {
      refusals.add('builders', label, 'enum', `"status" ${shown(row.status as string, 64)} is not one of ${BUILDER_STATUSES.join(', ')}`);
    }
    if (!(BUILDER_TYPES as readonly string[]).includes(row.type as string)) {
      refusals.add('builders', label, 'enum', `"type" ${shown(row.type as string, 64)} is not one of ${BUILDER_TYPES.join(', ')}`);
    }
    const worktree = row.worktree as string;
    if (!worktreeInsideWorkspace(worktree, workspacePath)) {
      refusals.add('builders', label, 'containment', `"worktree" ${shown(worktree)} does not lie under the workspace path ${shown(workspacePath)}`);
    }
    const spawner = row.spawned_by_architect;
    if (spawner !== null && !namedArchitects.has(spawner as string)) {
      refusals.add('builders', label, 'reference', `"spawned_by_architect" names ${shown(spawner as string, 64)}, which is not an architect row in the archive`);
    }
    if (builderIds.has(id)) refusals.add('builders', label, 'duplicate', `another builder row has the id ${shown(id, 64)}`);
    builderIds.add(id);
  });

  // cron_tasks
  const taskNames = new Set<string>();
  (rows.cron_tasks as unknown[]).forEach((row, i) => {
    const label = rowLabel(row, 'task_name', i);
    if (!checkColumns('cron_tasks', row, label, refusals)) return;
    const name = row.task_name as string;
    if (taskNames.has(name)) refusals.add('cron_tasks', label, 'duplicate', `another cron task row has the name ${shown(name, 64)}`);
    taskNames.add(name);
  });

  // attention (Spec 2303): present only when the source had something logged.
  if (rows.attention !== undefined) {
    checkAttention(rows.attention, (row, rule, sentence) => refusals.add('attention', row, rule, sentence), (text) => shown(text, 64));
  }

  if (refusals.list.length > 0) return { ok: false, refusals: refusals.list };
  return applyCarried(rows as unknown as WorkspaceRows, carried, opts.harnessOf ?? harnessFromCommand);
}

/** C8, on rows that passed every check. */
function applyCarried(
  rows: WorkspaceRows,
  carried: CarriedConversations | null,
  harnessOf: (cmd: string) => ArchitectHarness,
): RowsValidation {
  const adjustments: RowAdjustment[] = [];
  const architects: WorkspaceRowArchitect[] = [];
  const leftOut = new Set<string>();

  for (const row of rows.architect) {
    const sessionCarried = row.session_id !== null && (carried === null || carried.workspaceSessions.has(row.session_id));
    if (sessionCarried) {
      architects.push(row);
      continue;
    }
    const harness = architectHarnessOf({ cmd: row.cmd, launch: carriedLaunchRecord(row) }, harnessOf);
    const isMain = row.id === DEFAULT_ARCHITECT_NAME;
    const why = row.session_id === null
      ? 'it has no stored session'
      : `its session ${row.session_id} has no transcript in the archive`;
    if (!isMain && harness.sessionCapable) {
      leftOut.add(row.id);
      adjustments.push({
        table: 'architect',
        row: row.id,
        change: 'left-out',
        reason: `architect ${row.id} is not imported: ${why}, and Tower removes a sibling architect with no conversation to resume. Add it again on this machine with: afx workspace add-architect --name ${row.id}`,
      });
      continue;
    }
    if (row.session_id !== null) {
      adjustments.push({
        table: 'architect',
        row: row.id,
        change: 'session-cleared',
        reason: `architect ${row.id} starts fresh: ${why}`,
      });
    }
    architects.push({ ...row, session_id: null });
  }

  const builders = rows.builders.map((row) => {
    if (row.spawned_by_architect === null || !leftOut.has(row.spawned_by_architect)) return row;
    adjustments.push({
      table: 'builders',
      row: row.id,
      change: 'spawner-cleared',
      reason: `builder ${row.id} was spawned by ${row.spawned_by_architect}, which is not imported; its messages go to ${DEFAULT_ARCHITECT_NAME}`,
    });
    return { ...row, spawned_by_architect: null };
  });

  return {
    ok: true,
    rows: { ...rows, architect: architects, builders },
    adjustments,
    startsFresh: architects.filter((a) => a.session_id === null).map((a) => a.id),
  };
}

// ============================================================================
// Carried transcripts
// ============================================================================

/** The session id a transcript file name carries (`<id>.jsonl`), or null for any other name. */
export function transcriptSessionId(fileName: string): string | null {
  if (!fileName.endsWith('.jsonl') || fileName.includes('/')) return null;
  const id = fileName.slice(0, -'.jsonl'.length);
  return id === '' ? null : id;
}

/** An entry of an archive's conversations part, as the reader lists it. */
export interface ConversationEntryLike {
  part: 'workspace' | 'conversations' | null;
  type: string;
  relPath: string;
}

/**
 * The sessions whose transcripts an archive carries in the workspace path's own folder, which
 * is where an architect resumes from: `conversations/claude/<encode(path)>/<id>.jsonl`, files only.
 */
export function carriedWorkspaceSessions(workspacePath: string, entries: Iterable<ConversationEntryLike>): Set<string> {
  const prefix = `${encodeClaudeProjectDir(workspacePath)}/`;
  const sessions = new Set<string>();
  for (const entry of entries) {
    if (entry.part !== 'conversations' || entry.type !== 'file' || !entry.relPath.startsWith(prefix)) continue;
    const id = transcriptSessionId(entry.relPath.slice(prefix.length));
    if (id !== null) sessions.add(id);
  }
  return sessions;
}

/**
 * Why a conversation folder named `name` (directly under `~/.claude/projects`) is not one an
 * import of `workspacePath` may create, or null when it may: it must be `encode(p)` for a
 * known path, or start with `encode(workspace)` and `-` (Conversations, step 2). The CLI checks
 * the archive's folders with this before writing; Tower's route checks the folders in place.
 */
export function conversationFolderNameRefusal(name: string, workspacePath: string, knownPaths: readonly string[]): string | null {
  if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) return 'is not a folder name';
  if (knownPaths.some((p) => encodeClaudeProjectDir(p) === name)) return null;
  if (name.startsWith(`${encodeClaudeProjectDir(workspacePath)}-`)) return null;
  return `is not named for ${printable(workspacePath)} or one of its worktrees`;
}

// ============================================================================
// Trust list (spec F2)
// ============================================================================

export type TrustListValidation =
  | {
    ok: true;
    /** The paths the source's Claude Code had trusted, in list order: what import offers. */
    offer: string[];
  }
  | { ok: false; refusals: string[] };

/**
 * Validate the manifest's trust list against the archive's known paths: each entry names
 * Claude Code, a known path of this archive, once, with a boolean. Any other entry refuses the
 * whole import.
 */
export function validateTrustList(trust: unknown, knownPaths: readonly string[]): TrustListValidation {
  if (!Array.isArray(trust)) return { ok: false, refusals: ['manifest.json trust: must be a list'] };
  const known = new Set(knownPaths);
  const seen = new Set<string>();
  const refusals: string[] = [];
  const offer: string[] = [];
  trust.forEach((entry, i) => {
    const where = `manifest.json trust[${i}]`;
    if (!isPlainObject(entry)) {
      refusals.push(`${where}: is not an object`);
      return;
    }
    const keys = Object.keys(entry).sort();
    if (keys.join(',') !== 'harness,path,trusted') {
      refusals.push(`${where}: must hold exactly harness, path and trusted`);
      return;
    }
    if (entry.harness !== 'claude') {
      refusals.push(`${where}: names the harness ${shown(String(entry.harness), 64)}; only Claude Code trust travels`);
    }
    if (typeof entry.trusted !== 'boolean') refusals.push(`${where}: "trusted" must be true or false`);
    if (typeof entry.path !== 'string') {
      refusals.push(`${where}: "path" must be text`);
      return;
    }
    if (!known.has(entry.path)) {
      refusals.push(`${where}: ${shown(entry.path)} is not a known path of this archive (the workspace path or one of its builder worktrees)`);
    }
    if (seen.has(entry.path)) refusals.push(`${where}: ${shown(entry.path)} appears more than once`);
    seen.add(entry.path);
    if (entry.trusted === true) offer.push(entry.path);
  });
  return refusals.length > 0 ? { ok: false, refusals } : { ok: true, offer };
}

/** An entry of an archive's workspace part, as the reader lists it. */
export interface WorkspaceEntryLike {
  part: 'workspace' | 'conversations' | null;
  relPath: string;
}

/**
 * The known paths of an archive (Conversations, step 1), as import sees them: the workspace
 * path, each builder row's worktree, and each directory under `<workspace>/.builders/` that the
 * archive's folder holds as a git worktree (it has a `.git` entry). Export records trust for
 * exactly these paths (`knownConversationPaths`), read from the source's disk.
 */
export function knownPathsInArchive(
  workspacePath: string,
  builderWorktrees: readonly string[],
  entries: Iterable<WorkspaceEntryLike>,
): string[] {
  const paths = new Set<string>([workspacePath, ...builderWorktrees]);
  const worktrees = new Set<string>();
  for (const entry of entries) {
    if (entry.part !== 'workspace') continue;
    const segments = entry.relPath.split('/');
    if (segments.length === 3 && segments[0] === '.builders' && segments[2] === '.git') worktrees.add(segments[1]);
  }
  for (const name of [...worktrees].sort()) paths.add(path.posix.join(workspacePath, '.builders', name));
  return [...paths];
}
