/**
 * State management for Agent Farm
 *
 * Uses SQLite for ACID-compliant state persistence with proper concurrency handling.
 * All operations are synchronous and atomic.
 */

import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ImportedFrom, WorkspaceCopyOf } from '@cluesmith/codev-types';
import type { DashboardState, ArchitectState, Builder, UtilTerminal, Annotation, WorkspaceImportRecord } from './types.js';
import { getDb, closeDb } from './db/index.js';
import type { DbArchitect, DbBuilder, DbUtil, DbAnnotation, DbWorkspaceImport } from './db/types.js';
import {
  dbArchitectToArchitectState,
  dbBuilderToBuilder,
  dbUtilToUtilTerminal,
  dbAnnotationToAnnotation,
  dbWorkspaceImportToRecord,
  parseImportedFrom,
  sourceTowerJson,
} from './db/types.js';
import { isPortConflictError } from './db/errors.js';
// Issue #1118: shared workspace-path canonicalization (single source of truth).
// The architect/builders tables key on `workspace_path`; writers and readers
// must agree on its exact form, so both layers normalize through this one leaf
// helper (Bugfix #826 iter-6). Aliased to `canonicalize` for the local callsites.
import { normalizeWorkspacePath as canonicalize, workspaceKey } from './utils/workspace-path.js';
import { hostPaths } from '../lib/platform/host-paths.js';
import type { RegisteredWorkspace } from './utils/workspace-address.js';
import { agentIdReservationError } from './utils/agent-names.js';
import { isLaunchRecord, launchColumnsOf } from './utils/launch-profiles.js';

/**
 * Derive a builder's owning workspace from its worktree path (Issue #1118).
 *
 * Builder worktrees are always `<workspace>/.builders/<id>`, so the workspace is
 * the path prefix before `/.builders/`. Falls back to two-levels-up if the
 * marker is absent (defensive — e.g. an ad-hoc worktree). The result is
 * canonicalized to match the workspace_path normalization used everywhere else,
 * so a builder's row is keyed by the same canonical workspace its architect is.
 */
function deriveWorkspaceFromWorktree(worktree: string): string {
  // lastIndexOf, not indexOf: the workspace is the prefix before the FINAL
  // `/.builders/` — robust when the path itself contains an earlier `.builders`
  // segment (e.g. a builder worktree nested under another).
  // On Windows either separator (or a mix) counts; the slice keeps the path as
  // it was spelled.
  const idx = hostPaths().lastBuildersMarkerIndex(worktree);
  let root: string;
  if (idx >= 0) {
    root = worktree.slice(0, idx);
  } else {
    root = path.dirname(path.dirname(worktree));
  }
  return canonicalize(root);
}

/**
 * Load complete state from database
 *
 * Spec 755: `DashboardState.architect` retains its scalar shape for
 * backward-compat — it's a shim pointing at `architects[0]` for legacy callers.
 * Spec 786 Phase 5: `DashboardState.architects` is now populated as a
 * main-first sorted collection so callers like `afx status` (Tower-down mode)
 * can enumerate ALL architects without re-querying. Main is always
 * `architects[0]` when present.
 *
 * Bugfix #826: takes a `workspacePath` and scopes the architect read by
 * `workspace_path`. Issue #1118: `builders` is now workspace-scoped too (composite
 * PK), so its read is scoped by the same `workspace_path`. `utils` and
 * `annotations` remain global (UUID-keyed, runtime-ephemeral).
 */
export function loadState(workspacePath: string): DashboardState {
  const db = getDb();
  const ws = canonicalize(workspacePath);

  // Spec 786 Phase 5: load ALL architects, ordered `main` first then by
  // started_at (so siblings appear in spawn order).
  //
  // The ORDER BY uses `id != 'main'` so that 'main' sorts first
  // (0 < 1 with this expression), then started_at ASC for siblings.
  //
  // Bugfix #826 / Issue #1118: scoped by workspace_path so the single shared
  // global.db (which holds every workspace's architect rows) returns only the
  // architects belonging to the requested workspace.
  const architectRows = db.prepare(
    "SELECT * FROM architect WHERE workspace_path = ? ORDER BY (id != 'main'), started_at"
  ).all(ws) as DbArchitect[];
  const architects = architectRows.map(dbArchitectToArchitectState);
  // The scalar shim points at architects[0] (which is `main` when present,
  // else the first-registered architect by started_at). Preserves the legacy
  // /api/state contract.
  const architect = architects[0] ?? null;

  // Load builders. Issue #1118: builders are now workspace-scoped (composite PK
  // with workspace_path), so scope the read to this workspace — consistent with
  // the architect read above, and correct now that one shared DB holds every
  // workspace's builders.
  const builderRows = db.prepare(
    'SELECT * FROM builders WHERE workspace_path = ? ORDER BY started_at'
  ).all(ws) as DbBuilder[];
  const builders = builderRows.map(dbBuilderToBuilder);

  // Load utils
  const utilRows = db.prepare('SELECT * FROM utils ORDER BY started_at').all() as DbUtil[];
  const utils = utilRows.map(dbUtilToUtilTerminal);

  // Load annotations
  const annotationRows = db.prepare('SELECT * FROM annotations ORDER BY started_at').all() as DbAnnotation[];
  const annotations = annotationRows.map(dbAnnotationToAnnotation);

  return {
    architect,
    architects,
    builders,
    utils,
    annotations,
  };
}

/**
 * Update architect state (main-only setter — preserved for backward-compat with
 * existing callers like `workspace start` / `stop`). Spec 755 added per-name
 * setters/getters below.
 *
 * If `architect` is provided with a non-default `name`, callers should use
 * `setArchitectByName(workspacePath, name, architect)` instead — this function
 * always writes the row with id = 'main'.
 *
 * Bugfix #826: scoped by workspace_path.
 */
export function setArchitect(workspacePath: string, architect: ArchitectState | null): void {
  const db = getDb();
  const ws = canonicalize(workspacePath);

  if (architect === null) {
    db.prepare("DELETE FROM architect WHERE workspace_path = ? AND id = 'main'").run(ws);
  } else {
    upsertArchitectRow(db, ws, 'main', architect);
  }
}

/**
 * Update architect state by name (Spec 755). Used by the Phase 2 CLI for
 * registering additional named architects. When `architect` is null, removes
 * just that named architect; non-null upserts it.
 *
 * Bugfix #826: scoped by workspace_path so siblings in workspace A are
 * isolated from workspace B.
 */
export function setArchitectByName(workspacePath: string, name: string, architect: ArchitectState | null): void {
  const db = getDb();
  const ws = canonicalize(workspacePath);

  if (architect === null) {
    db.prepare('DELETE FROM architect WHERE workspace_path = ? AND id = ?').run(ws, name);
    return;
  }

  upsertArchitectRow(db, ws, name, architect);
}

/**
 * The one architect-row writer behind {@link setArchitect} and {@link setArchitectByName}.
 * Every column the caller owns is overwritten, as the `INSERT OR REPLACE` it replaced did,
 * but the row is updated in place rather than deleted and re-inserted, so a column the caller
 * does not own survives: Spec 2104's `imported_from`, which a REPLACE would have wiped on every
 * session-id write.
 *
 * Spec 2178: the launch record is written only when `architect.launch` is a record, and then in
 * this same statement, so a row and its record are written together or not at all. Without one,
 * or with an unreadable one read back from the row, the stored record is left as it is.
 */
function upsertArchitectRow(db: Database.Database, ws: string, name: string, architect: ArchitectState): void {
  const launch = architect.launch !== undefined && isLaunchRecord(architect.launch)
    ? launchColumnsOf(architect.launch)
    : null;
  const launchColumns = launch === null ? '' : ', profile, harness, command';
  const launchValues = launch === null ? '' : ', @profile, @harness, @command';
  const launchUpdates = launch === null
    ? ''
    : `,
      profile = excluded.profile,
      harness = excluded.harness,
      command = excluded.command`;
  db.prepare(`
    INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, terminal_id, session_id${launchColumns})
    VALUES (@workspacePath, @name, 0, 0, @cmd, @startedAt, @terminalId, @sessionId${launchValues})
    ON CONFLICT(workspace_path, id) DO UPDATE SET
      pid = excluded.pid,
      port = excluded.port,
      cmd = excluded.cmd,
      started_at = excluded.started_at,
      terminal_id = excluded.terminal_id,
      session_id = excluded.session_id${launchUpdates}
  `).run({
    workspacePath: ws,
    name,
    cmd: architect.cmd,
    startedAt: architect.startedAt,
    terminalId: architect.terminalId ?? null,
    sessionId: architect.sessionId ?? null,
    ...(launch ?? {}),
  });
}

/**
 * Issue #1149: repair the stored conversation id on an architect row after a
 * crash-loop fallback replaced an unresumable session. Targeted UPDATE so the
 * rest of the row (cmd, terminal id, timestamps) is untouched; a no-op when
 * the row does not exist.
 */
export function setArchitectSessionId(workspacePath: string, name: string, sessionId: string | null): void {
  const db = getDb();
  const ws = canonicalize(workspacePath);
  db.prepare('UPDATE architect SET session_id = ? WHERE workspace_path = ? AND id = ?')
    .run(sessionId, ws, name);
}

/** The Machine Manager's identity record (Spec 2041): the conversation it resumes, and its harness. */
export interface MachineManagerRecord {
  sessionId: string | null;
  harness: string | null;
}

/** The Machine Manager's identity record, or null before it has ever started. */
export function getMachineManagerRecord(): MachineManagerRecord | null {
  const row = getDb()
    .prepare('SELECT session_id, harness FROM machine_manager WHERE id = 1')
    .get() as { session_id: string | null; harness: string | null } | undefined;
  return row ? { sessionId: row.session_id, harness: row.harness } : null;
}

/**
 * Write the Machine Manager's identity record, creating it on first use. Stopping the Machine Manager
 * never deletes it, so turning it back on resumes its conversation where the harness can.
 */
export function setMachineManagerRecord(record: MachineManagerRecord): void {
  getDb().prepare(`
    INSERT INTO machine_manager (id, session_id, harness, updated_at) VALUES (1, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id, harness = excluded.harness, updated_at = excluded.updated_at
  `).run(record.sessionId, record.harness);
}

/**
 * Add or update a builder
 * Note: This is now synchronous
 *
 * Spec 2041: refuses the id `manager`, the Machine Manager's word, for a builder or a shell.
 */
export function upsertBuilder(builder: Builder): void {
  const reserved = agentIdReservationError(builder.id);
  if (reserved) throw new Error(reserved);
  const db = getDb();
  // Issue #1118: derive the owning workspace from the worktree so the row is
  // keyed by (workspace_path, id) — letting the same id exist in two workspaces.
  const ws = deriveWorkspaceFromWorktree(builder.worktree);

  db.prepare(`
    INSERT INTO builders (
      workspace_path, id, name, port, pid, status, phase, worktree, branch,
      type, task_text, protocol_name, issue_number, terminal_id, spawned_by_architect
    )
    VALUES (
      @workspacePath, @id, @name, 0, 0, @status, @phase, @worktree, @branch,
      @type, @taskText, @protocolName, @issueNumber, @terminalId, @spawnedByArchitect
    )
    ON CONFLICT(workspace_path, id) DO UPDATE SET
      name = excluded.name,
      status = excluded.status,
      phase = excluded.phase,
      worktree = excluded.worktree,
      branch = excluded.branch,
      type = excluded.type,
      task_text = excluded.task_text,
      protocol_name = excluded.protocol_name,
      issue_number = excluded.issue_number,
      terminal_id = excluded.terminal_id,
      spawned_by_architect = COALESCE(excluded.spawned_by_architect, builders.spawned_by_architect)
  `).run({
    workspacePath: ws,
    id: builder.id,
    name: builder.name,
    status: builder.status,
    phase: builder.phase,
    // Spec 1658 (M6): one spelling per directory on Windows, as given on POSIX.
    worktree: workspaceKey(builder.worktree),
    branch: builder.branch,
    type: builder.type,
    taskText: builder.taskText ?? null,
    protocolName: builder.protocolName ?? null,
    issueNumber: builder.issueNumber != null ? String(builder.issueNumber) : null,
    terminalId: builder.terminalId ?? null,
    spawnedByArchitect: builder.spawnedByArchitect ?? null,
  });
}

/**
 * Remove a builder
 * Note: This is now synchronous
 */
export function removeBuilder(id: string, workspacePath?: string): void {
  const db = getDb();
  // Issue #1118: when a workspace is in scope, delete the workspace-scoped row
  // (the same id can exist in another workspace). Without one, fall back to
  // delete-by-id (legacy callers; ids were unique within the old per-file DB).
  if (workspacePath) {
    db.prepare('DELETE FROM builders WHERE workspace_path = ? AND id = ?').run(canonicalize(workspacePath), id);
  } else {
    db.prepare('DELETE FROM builders WHERE id = ?').run(id);
  }
}

/**
 * Get a single builder by ID.
 * Issue #1118: pass `workspacePath` to disambiguate when the same id may exist
 * in multiple workspaces; without it, returns the first matching row.
 */
export function getBuilder(id: string, workspacePath?: string): Builder | null {
  const db = getDb();
  let row: DbBuilder | undefined;
  if (workspacePath) {
    row = db.prepare('SELECT * FROM builders WHERE workspace_path = ? AND id = ?')
      .get(canonicalize(workspacePath), id) as DbBuilder | undefined;
  } else {
    row = db.prepare('SELECT * FROM builders WHERE id = ?').get(id) as DbBuilder | undefined;
  }
  if (!row) return null;
  return dbBuilderToBuilder(row);
}

/**
 * Get all builders. Issue #1118: pass `workspacePath` to scope to one workspace;
 * omit it for a deliberate cross-workspace read (e.g. Tower global views).
 */
export function getBuilders(workspacePath?: string): Builder[] {
  const db = getDb();
  let rows: DbBuilder[];
  if (workspacePath) {
    rows = db.prepare('SELECT * FROM builders WHERE workspace_path = ? ORDER BY started_at')
      .all(canonicalize(workspacePath)) as DbBuilder[];
  } else {
    rows = db.prepare('SELECT * FROM builders ORDER BY started_at').all() as DbBuilder[];
  }
  return rows.map(dbBuilderToBuilder);
}

/**
 * Get builders by status. Issue #1118: optional `workspacePath` scopes the read.
 */
export function getBuildersByStatus(status: Builder['status'], workspacePath?: string): Builder[] {
  const db = getDb();
  let rows: DbBuilder[];
  if (workspacePath) {
    rows = db.prepare('SELECT * FROM builders WHERE workspace_path = ? AND status = ? ORDER BY started_at')
      .all(canonicalize(workspacePath), status) as DbBuilder[];
  } else {
    rows = db.prepare('SELECT * FROM builders WHERE status = ? ORDER BY started_at').all(status) as DbBuilder[];
  }
  return rows.map(dbBuilderToBuilder);
}

/**
 * Add a utility terminal
 * Note: This is now synchronous
 */
export function addUtil(util: UtilTerminal): void {
  const db = getDb();

  db.prepare(`
    INSERT INTO utils (id, name, port, pid, terminal_id)
    VALUES (@id, @name, 0, 0, @terminalId)
  `).run({
    id: util.id,
    name: util.name,
    terminalId: util.terminalId ?? null,
  });
}

/**
 * Try to add a utility terminal, returning false on ID conflict
 * Used to handle concurrent insertion race conditions
 */
export function tryAddUtil(util: UtilTerminal): boolean {
  try {
    addUtil(util);
    return true;
  } catch (err) {
    if (isPortConflictError(err)) {
      return false;
    }
    throw err;
  }
}

/**
 * Update a utility terminal
 */
export function updateUtil(id: string, updates: Partial<UtilTerminal>): void {
  const db = getDb();
  const fields: string[] = [];
  const values: Record<string, unknown> = { id };

  if ('terminalId' in updates) {
    fields.push('terminal_id = @terminalId');
    values.terminalId = updates.terminalId ?? null;
  }
  if ('name' in updates) {
    fields.push('name = @name');
    values.name = updates.name;
  }

  if (fields.length > 0) {
    db.prepare(`UPDATE utils SET ${fields.join(', ')} WHERE id = @id`).run(values);
  }
}

/**
 * Remove a utility terminal
 * Note: This is now synchronous
 */
export function removeUtil(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM utils WHERE id = ?').run(id);
}

/**
 * Get all utility terminals
 */
export function getUtils(): UtilTerminal[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM utils ORDER BY started_at').all() as DbUtil[];
  return rows.map(dbUtilToUtilTerminal);
}

/**
 * Get a single utility terminal by ID
 */
export function getUtil(id: string): UtilTerminal | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM utils WHERE id = ?').get(id) as DbUtil | undefined;
  return row ? dbUtilToUtilTerminal(row) : null;
}

/**
 * Add an annotation
 * Note: This is now synchronous
 */
export function addAnnotation(annotation: Annotation): void {
  const db = getDb();

  db.prepare(`
    INSERT INTO annotations (id, file, port, pid, parent_type, parent_id)
    VALUES (@id, @file, 0, 0, @parentType, @parentId)
  `).run({
    id: annotation.id,
    file: annotation.file,
    parentType: annotation.parent.type,
    parentId: annotation.parent.id ?? null,
  });
}

/**
 * Remove an annotation
 * Note: This is now synchronous
 */
export function removeAnnotation(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM annotations WHERE id = ?').run(id);
}

/**
 * Get all annotations
 */
export function getAnnotations(): Annotation[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM annotations ORDER BY started_at').all() as DbAnnotation[];
  return rows.map(dbAnnotationToAnnotation);
}

/**
 * Clear all state
 * Note: This is now synchronous
 */
export function clearState(): void {
  const db = getDb();

  const clear = db.transaction(() => {
    db.prepare('DELETE FROM architect').run();
    db.prepare('DELETE FROM builders').run();
    db.prepare('DELETE FROM utils').run();
    db.prepare('DELETE FROM annotations').run();
  });

  clear();
}

/**
 * Spec 786: clear runtime state but preserve the architect registry.
 *
 * Used by `afx workspace stop` so sibling architects survive a graceful stop/
 * start cycle. The `architect` table is the durable registration; `builders`
 * are the runtime concern and get wiped.
 *
 * Issue #1118: now that all workspaces share one `global.db`, this MUST be
 * scoped by `workspace_path` — an unscoped `DELETE FROM builders` would wipe
 * every other workspace's builders when one workspace stops. `builders` is
 * workspace-scoped (composite PK), so the delete filters by `workspace_path`.
 * `utils`/`annotations` are global (UUID-keyed, no workspace column) and
 * vestigial (no producers), so they are intentionally left untouched here to
 * avoid a cross-workspace wipe; the full-wipe `clearState()` still clears them.
 *
 * `clearState()` (the full-wipe variant) is preserved for callers that genuinely
 * want everything gone (uninstall / nuke flows).
 */
export function clearRuntime(workspacePath: string): void {
  const db = getDb();
  const ws = canonicalize(workspacePath);
  db.prepare('DELETE FROM builders WHERE workspace_path = ?').run(ws);
}

/**
 * Spec 786: remove a single architect by name from the `architect` table.
 *
 * Idempotent — no-op if the named row is absent. Used by `remove-architect`
 * (Phase 4) and the permanent-exit handler (Phase 3 / OQ-B).
 *
 * For callsite clarity this is spelled as its own function rather than
 * relying on `setArchitectByName(workspacePath, name, null)`. The two are
 * functionally equivalent today; this function exists so that "remove" reads
 * as "remove" at the call site.
 *
 * Bugfix #826: scoped by workspace_path.
 */
export function removeArchitect(workspacePath: string, name: string): void {
  const db = getDb();
  const ws = canonicalize(workspacePath);
  db.prepare('DELETE FROM architect WHERE workspace_path = ? AND id = ?').run(ws, name);
}

/**
 * Get architect state (main-only — Spec 755 scalar shim).
 * Returns the architect named 'main' if present, otherwise the first
 * registered architect by name. For multi-architect access, use
 * `getArchitects(workspacePath)` or `getArchitectByName(workspacePath, name)`
 * below.
 *
 * Bugfix #826: scoped by workspace_path.
 */
export function getArchitect(workspacePath: string): ArchitectState | null {
  const db = getDb();
  const ws = canonicalize(workspacePath);
  let row = db
    .prepare("SELECT * FROM architect WHERE workspace_path = ? AND id = 'main'")
    .get(ws) as DbArchitect | undefined;
  if (!row) {
    // Spec 755: when 'main' is absent, fall back to the first-registered
    // architect (started_at ordering), not the lexicographically-first name.
    row = db
      .prepare('SELECT * FROM architect WHERE workspace_path = ? ORDER BY started_at LIMIT 1')
      .get(ws) as DbArchitect | undefined;
  }
  return row ? dbArchitectToArchitectState(row) : null;
}

/**
 * Get all architects belonging to a workspace (Spec 755 + Bugfix #826).
 *
 * The architect table is scoped by `workspace_path` (Bugfix #826 migration v11),
 * eliminating the cross-workspace leak by construction: a workspace's
 * `launchInstance` only sees its own architect rows, regardless of which other
 * workspaces this Tower process is serving.
 *
 * Order: `main` first, then the others in registration order (`started_at`), as `loadState`
 * and `getArchitect` have it. Callers read "the first registered" off this list, so it must
 * not be name order (Issue #1633): sorted by id, an offline hold named the alphabetically
 * first architect where a live send reached the first registered.
 */
export function getArchitects(workspacePath: string): ArchitectState[] {
  const db = getDb();
  const ws = canonicalize(workspacePath);
  const rows = db
    .prepare("SELECT * FROM architect WHERE workspace_path = ? ORDER BY (id != 'main'), started_at")
    .all(ws) as DbArchitect[];
  return rows.map(dbArchitectToArchitectState);
}

/**
 * Get a single architect by name within a workspace (Spec 755 + Bugfix #826).
 */
export function getArchitectByName(workspacePath: string, name: string): ArchitectState | null {
  const db = getDb();
  const ws = canonicalize(workspacePath);
  const row = db
    .prepare('SELECT * FROM architect WHERE workspace_path = ? AND id = ?')
    .get(ws, name) as DbArchitect | undefined;
  return row ? dbArchitectToArchitectState(row) : null;
}

/**
 * Look up a builder's spawning-architect name (Spec 755).
 *
 * Returns:
 *   - `string` — the recorded `spawned_by_architect` (builder context with explicit name)
 *   - `null`   — a row exists for that builder ID but `spawned_by_architect` is NULL (legacy row)
 *   - `undefined` — no row exists for that ID (not a builder)
 *
 * This three-valued return cleanly distinguishes "legacy builder" from
 * "non-builder sender." Used by the Phase 3 affinity-aware resolver.
 *
 * Issue #1118: builders now live in the single shared global.db, scoped by
 * `workspace_path`. When `workspacePath` is supplied (Tower, serving multiple
 * workspaces), the lookup is scoped `WHERE workspace_path = ? AND id = ?` — this
 * is load-bearing, since the same builder id can exist in two workspaces and the
 * spoofing check must resolve to the *correct* workspace's spawning architect.
 * When omitted (a CLI caller already inside one workspace), it falls back to
 * match by id alone.
 *
 * Spec 1134: `db` lets a caller supply its own connection — `afx whoami` passes
 * a read-only handle so it never opens global.db read-write (its spec
 * requirement). Defaults to the shared `getDb()` singleton.
 */
export function lookupBuilderSpawningArchitect(
  builderId: string,
  workspacePath?: string,
  db: Database.Database = getDb(),
): string | null | undefined {
  let row: { spawned_by_architect: string | null } | undefined;
  if (workspacePath) {
    row = db
      .prepare('SELECT spawned_by_architect FROM builders WHERE workspace_path = ? AND id = ?')
      .get(canonicalize(workspacePath), builderId) as { spawned_by_architect: string | null } | undefined;
  } else {
    row = db
      .prepare('SELECT spawned_by_architect FROM builders WHERE id = ?')
      .get(builderId) as { spawned_by_architect: string | null } | undefined;
  }
  if (!row) return undefined;
  return row.spawned_by_architect;
}

/**
 * Every workspace Tower has registered, running or not, with its explicit address name
 * (Spec 1940). The rules that read these rows are in `utils/workspace-address.ts`.
 *
 * `db` lets a caller supply its own connection, as {@link lookupBuilderSpawningArchitect}
 * does, so a read-only caller never opens global.db read-write.
 */
export function getRegisteredWorkspaces(db: Database.Database = getDb()): RegisteredWorkspace[] {
  const rows = db.prepare('SELECT workspace_path, address_name FROM known_workspaces').all() as Array<{
    workspace_path: string;
    address_name: string | null;
  }>;
  return rows.map((row) => ({ workspacePath: row.workspace_path, explicitName: row.address_name }));
}

/**
 * Store a workspace's explicit address name, or clear it with `null` (Spec 1940). The
 * caller has already checked the name against the naming rules. Returns false when Tower
 * has no row for the workspace: only a registered workspace can be named.
 */
export function setWorkspaceAddressName(workspacePath: string, name: string | null): boolean {
  const result = getDb()
    .prepare('UPDATE known_workspaces SET address_name = ? WHERE workspace_path = ?')
    .run(name, workspaceKey(workspacePath));
  return result.changes > 0;
}

/**
 * This Tower's record of importing a workspace (Spec 2104), or null when it never imported it.
 * Keyed as `known_workspaces` is ({@link workspaceKey}).
 *
 * `db` lets a caller supply its own connection, as {@link getRegisteredWorkspaces} does:
 * `afx workspace export` passes a read-only handle, so it never opens global.db read-write.
 */
export function getWorkspaceImport(workspacePath: string, db: Database.Database = getDb()): WorkspaceImportRecord | null {
  const row = db
    .prepare('SELECT * FROM workspace_imports WHERE workspace_path = ?')
    .get(workspaceKey(workspacePath)) as DbWorkspaceImport | undefined;
  return row ? dbWorkspaceImportToRecord(row) : null;
}

/**
 * The one answer to "is this workspace a copy, and of what?" (Spec 2104): the original's Tower
 * and export time while the workspace is an import not yet cut over, otherwise null (never
 * imported, or cut over). Every copy label, the cron hold and the send refusal read it.
 */
export function workspaceCopyOf(workspacePath: string, db: Database.Database = getDb()): WorkspaceCopyOf | null {
  const record = getWorkspaceImport(workspacePath, db);
  if (record === null || record.cutoverAt !== null) return null;
  return { ...record.source, exportedAt: record.exportedAt };
}

/**
 * The one answer to "does this workspace have a trust offer waiting for the person?" (Spec 2104
 * F2): the paths the source had trusted while the offer is unanswered, otherwise null (never
 * imported, nothing trusted travelled, or already answered yes or no). Independent of cutover.
 * Tower carries it on the activation answer; only `afx workspace start` acts on it.
 */
export function pendingTrustOffer(workspacePath: string, db: Database.Database = getDb()): string[] | null {
  const record = getWorkspaceImport(workspacePath, db);
  if (record === null || record.trustOffer === null || record.trustOffer.length === 0 || record.trustAnsweredAt !== null) return null;
  return record.trustOffer;
}

/** A builder that came by import into a workspace that is still a copy: see {@link importedBuilderOfCopy}. */
export interface ImportedBuilderOfCopy {
  /** Where the builder's row came from: the original's Tower and the export time. */
  importedFrom: ImportedFrom;
  /** The builder's issue, which `afx spawn <issue> --resume` takes; null for a builder with none. */
  issueNumber: string | null;
}

/**
 * The one answer to "is this builder an imported builder of a copy?" (Spec 2104 C4, C5): its
 * row came by import (`imported_from` is set) and its workspace is not cut over. Null for a
 * builder that did not come by import, for any builder once its workspace is cut over, and for
 * no such row. The send refusal (C5) and the resume warning (C4) both read it. A record or
 * column that cannot be read throws: it is never taken for "not imported".
 */
export function importedBuilderOfCopy(
  workspacePath: string,
  builderId: string,
  db: Database.Database = getDb(),
): ImportedBuilderOfCopy | null {
  if (workspaceCopyOf(workspacePath, db) === null) return null;
  const row = db
    .prepare('SELECT imported_from, issue_number FROM builders WHERE workspace_path = ? AND id = ?')
    .get(workspaceKey(workspacePath), builderId) as Pick<DbBuilder, 'imported_from' | 'issue_number'> | undefined;
  if (row === undefined || row.imported_from === null) return null;
  return {
    importedFrom: parseImportedFrom(row.imported_from, `builders.imported_from of ${builderId} in ${workspaceKey(workspacePath)}`),
    issueNumber: row.issue_number,
  };
}

/**
 * Write a workspace's import record (Spec 2104). Takes the handle explicitly so the import
 * route can write it inside the transaction that writes the workspace's rows. A plain INSERT:
 * an existing record for the path is a primary-key failure, never an overwrite.
 */
export function insertWorkspaceImport(db: Database.Database, record: WorkspaceImportRecord): void {
  db.prepare(`
    INSERT INTO workspace_imports (
      workspace_path, source, exported_at, imported_at, archive_sha256,
      conversation_folders, trust_offer, trust_answered_at, cutover_at
    )
    VALUES (
      @workspacePath, @source, @exportedAt, @importedAt, @archiveSha256,
      @conversationFolders, @trustOffer, @trustAnsweredAt, @cutoverAt
    )
  `).run({
    workspacePath: workspaceKey(record.workspacePath),
    source: sourceTowerJson(record.source),
    exportedAt: record.exportedAt,
    importedAt: record.importedAt,
    archiveSha256: record.archiveSha256,
    conversationFolders: JSON.stringify(record.conversationFolders),
    trustOffer: record.trustOffer === null ? null : JSON.stringify(record.trustOffer),
    trustAnsweredAt: record.trustAnsweredAt,
    cutoverAt: record.cutoverAt,
  });
}

/**
 * Record a copy's cutover (Spec 2104 C6) at `at` (ISO 8601). Cutover is one-way, so only a
 * record not yet cut over changes. Returns whether it did: false when the workspace has no
 * import record or was already cut over.
 */
export function setCutover(db: Database.Database, workspacePath: string, at: string): boolean {
  return db
    .prepare('UPDATE workspace_imports SET cutover_at = ? WHERE workspace_path = ? AND cutover_at IS NULL')
    .run(at, workspaceKey(workspacePath)).changes > 0;
}

/**
 * Record when the person answered the trust offer (Spec 2104 F2), yes or no, at `at`
 * (ISO 8601). The offer is made once, so only an unanswered record changes. Returns whether it
 * did: false when the workspace has no import record or the offer was already answered.
 */
export function setTrustAnswered(db: Database.Database, workspacePath: string, at: string): boolean {
  return db
    .prepare('UPDATE workspace_imports SET trust_answered_at = ? WHERE workspace_path = ? AND trust_answered_at IS NULL')
    .run(at, workspaceKey(workspacePath)).changes > 0;
}

// Re-export closeDb for cleanup
export { closeDb };
