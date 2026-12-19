/**
 * Database Type Definitions
 *
 * TypeScript interfaces matching the SQLite schema.
 * These types represent the database row format.
 */

import type { Builder, ArchitectState, UtilTerminal, Annotation, BuilderType, WorkspaceImportRecord } from '../types.js';
import type { ImportedFrom, NotificationChannel, NotificationSender, NotificationShowState, PeerWireSender, SourceTower } from '@cluesmith/codev-types';
import type { RecognisedScreenDetail, TOWER_FRAME_DETAIL } from '@cluesmith/codev-sdk/hold-verdict';
import { storedLaunchOf } from '../utils/launch-profiles.js';

/**
 * Database row type for architect table.
 *
 * Spec 755: `id` is now the architect name (TEXT PRIMARY KEY). Pre-v9 schemas
 * had `id INTEGER PRIMARY KEY CHECK (id = 1)`; the v9 migration rebuilds the
 * table and rekeys the existing row's id to 'main'.
 */
export interface DbArchitect {
  workspace_path: string;
  id: string;
  pid: number;
  port: number;
  cmd: string;
  started_at: string;
  terminal_id: string | null;
  session_id: string | null;   // Issue #832: persisted agent conversation session id (agent-neutral)
  imported_from: string | null;   // Spec 2104: JSON ImportedFrom; null for a row that did not come by import
  // Spec 2178 (v29): the launch record. `profile` NULL means unrecorded; `command` is JSON.
  profile: string | null;
  harness: string | null;
  command: string | null;
}

/**
 * Database row type for builders table
 */
export interface DbBuilder {
  workspace_path: string;   // Issue #1118: builders are workspace-scoped (composite PK with id)
  id: string;
  name: string;
  port: number;
  pid: number;
  status: string;
  phase: string;
  worktree: string;
  branch: string;
  type: string;
  task_text: string | null;
  protocol_name: string | null;
  issue_number: string | null;
  terminal_id: string | null;
  spawned_by_architect: string | null;   // Spec 755: spawning architect's name; null for legacy rows
  started_at: string;
  updated_at: string;
  imported_from: string | null;   // Spec 2104: JSON ImportedFrom; null for a row that did not come by import
}

/**
 * Database row type for workspace_imports (Spec 2104). `source`, `conversation_folders`
 * and `trust_offer` are JSON; see WORKSPACE_IMPORTS_SCHEMA.
 */
export interface DbWorkspaceImport {
  workspace_path: string;
  source: string;
  exported_at: string;
  imported_at: string;
  archive_sha256: string;
  conversation_folders: string;
  trust_offer: string | null;
  trust_answered_at: string | null;
  cutover_at: string | null;
}

/**
 * Database row type for utils table
 */
export interface DbUtil {
  id: string;
  name: string;
  port: number;
  pid: number;
  terminal_id: string | null;
  started_at: string;
}

/**
 * Database row type for annotations table
 */
export interface DbAnnotation {
  id: string;
  file: string;
  port: number;
  pid: number;
  parent_type: string;
  parent_id: string | null;
  started_at: string;
}

/**
 * Mailbox lifecycle status (Spec 1313).
 *
 * A row is born `held` and moves to exactly one terminal state:
 *   - `delivered`  — written to the recipient's PTY after a clean render-gate pass
 *   - `superseded` — replaced by a newer row sharing its supersede_key (cron only)
 *   - `dismissed`  — cleared by an operator via `afx inbox dismiss`
 * Terminal states are final; the repository enforces `held → *` only.
 */
export type MailboxStatus = 'held' | 'delivered' | 'superseded' | 'dismissed';

/**
 * Why a mailbox row is currently held (Spec 1313). Null once delivered.
 *   - `busy`        — the target PTY's prompt is not a clean, empty prompt (draft/menu/etc.)
 *   - `no-profile`  — the target app has no render-gate classifier profile (unknown app)
 *   - `no-live-pty` — the recipient agent has no live terminal right now
 */
export type MailboxReason = 'busy' | 'no-profile' | 'no-live-pty';

/**
 * The reason the mailbox REPORTS for a row (Spec 1967): the stored {@link MailboxReason}, or
 * `held-for-release` while a held row carries `release_hold = 1`. Such a row keeps its own
 * `reason` column underneath (NULL or the last gate verdict), which is reported again once it
 * is released. `held-for-release` is never stored in `reason`, whose CHECK does not allow it;
 * `reportedReason` in `db/mailbox.ts` is the one mapping.
 */
export type MailboxReportedReason = MailboxReason | 'held-for-release';

/**
 * The render gate's classification detail behind a `busy` hold (Issue #1482). Persisted
 * beside {@link MailboxReason} so every operator surface can tell the two apart:
 *   - `user-text`           — a draft or menu occupies the composer. A human is at the line;
 *                             this is the SAFE, intended hold and it clears when they finish.
 *   - `no-region-end`       — a composer marker with no rule/status line beneath it to bound
 *                             the region (a partial/mid-repaint frame, or a mirror rendered at
 *                             dims the real TUI never adopted).
 *   - `no-composer-marker`  — no input box: an open panel, also one under the echo of its
 *                             command (Issue #2310), or no marker (a wrapper/boot screen, a drifted
 *                             profile, or an unrenderable frame).
 *   - `recent-input`        — the terminal saw INPUT too recently to write onto (Issue #1473):
 *                             either it landed while the gate was classifying, or the
 *                             input-settle interval has not elapsed. "Input" is whatever
 *                             survives `stripTerminalReplies` on a write reaching the PTY
 *                             under `PtySession.write()`'s default `'external'` origin — a
 *                             human's keystrokes, and equally an ungated `--interrupt`/
 *                             `--escape`, which is why the operator wording says "input"
 *                             rather than "typing"; a chunk that is nothing but a terminal
 *                             REPLY moves neither signal. Like `user-text` this
 *                             is a SAFE hold that clears on its own — the same someone-else-is-
 *                             writing class, caught one beat earlier, before the TUI has echoed
 *                             anything for the classifier to see.
 *   - `composer-redraw`     — the composer is EMPTY but its rendered region changed within the
 *                             settle window (Issue #1664): a turn-end box redraw, a rotating
 *                             placeholder, a resize, or an interrupt clearing the line. The
 *                             recipient's own output ELSEWHERE on the screen — a spinner, a
 *                             streaming transcript — is deliberately NOT this: writing onto an
 *                             empty composer while the agent talks is safe and intended, since
 *                             claude/codex queue input received mid-turn. Self-clearing, like
 *                             `user-text` and `recent-input`; it resolves about a settle after
 *                             the composer stops moving.
 * The two can't-verify values are the DEFECT class: the classifier could not verify anything,
 * so the mail will not deliver on its own. `GateVerdict.detail`'s fourth value, `empty`, is
 * never persisted — a clean verdict delivers the row (and delivery nulls both columns).
 *
 * `recent-input` and `composer-redraw` are deliberately NOT part of {@link isUnverifiableVerdict}'s
 * set: escalating either would false-alarm on every ordinary typist and every ordinary repaint. That predicate is an allow-list, so the value is
 * correctly inert there by construction rather than by an edit.
 *
 * Null for every non-gate hold (`no-live-pty`, `no-profile`) and for the post-classify
 * token re-hold, so a stale detail can never outlive the verdict that produced it.
 *
 * Spec 2104 (F1, #2047) adds the harness first-run screens the gate positively identifies on a
 * not-clean Claude Code screen (`FirstRunGateDetail`: `first-run:folder-trust`,
 * `first-run:onboarding`, `first-run:bypass-permissions-warning`, `sign-in`). Self-clearing too,
 * once the person answers the screen, so they are outside {@link isUnverifiableVerdict}'s set.
 * Issue #2146 adds Claude Code's dialogs that wait for a choice (`dialog:account`, `dialog`), on
 * the same terms (`RecognisedScreenDetail` is both sets). Issue #2427 adds `tower-frame`: the input
 * line starts with a message Tower delivered to that agent, left there unsubmitted or put back by the
 * app. The gate read it as `user-text`; the delivery path names it, since no person typed it. It does
 * not clear by itself, but it is not a screen the classifier failed to read, so it too is outside
 * {@link isUnverifiableVerdict}'s set.
 *
 * The DB column carries NO CHECK constraint (see `GLOBAL_SCHEMA` / migration v18); this type
 * is the enforcement.
 */
export type MailboxGateDetail =
  | 'user-text'
  | 'no-region-end'
  | 'no-composer-marker'
  | 'recent-input'
  | 'composer-redraw'
  | typeof TOWER_FRAME_DETAIL
  | RecognisedScreenDetail;

/**
 * Database row type for the attention_thread table (Spec 2209): one question the owner asked on an
 * item, or one answer to it. See ATTENTION_THREAD_SCHEMA.
 */
export interface DbAttentionThread {
  id: number;
  workspace_path: string;
  item_id: string;
  number: number;
  kind: 'question' | 'answer';
  /** The architect the question went to, or who answered. */
  agent: string;
  text: string;
  /** Epoch ms. */
  at: number;
  /** A question's press of Ask; null for an answer. */
  request_id: string | null;
  /** The inbox message a question was sent as; null for an answer. */
  message_id: string | null;
}

/** Spec 2296: what an `attention_seen` or `attention_changes` row is about. `workspace` is the list itself. */
export type AttentionKind = 'item' | 'request' | 'stuck' | 'workspace';

/**
 * Spec 2296: what happened to an Attention item (`filed` to `closed`; `worded` for a ruling in the owner's own
 * words, alone or beside a listed word, Issue #2448), a request (`sent`, `answered`,
 * `replied`, `tracked` (Spec 2299's Track pressed), `ended`), a Stuck item (Spec 2294: `appeared`, `cause`
 * for another cause since the same start or an earlier one, `cleared`), an item put on ice by the owner and
 * back from it (Spec 2496: `iced`, `thawed`), a workspace's Decisions file
 * (`unreadable`, `readable`), or that a workspace's list was compared for the first time (`first`).
 */
export type AttentionWhat =
  | 'filed' | 'edited' | 'asked' | 'answered' | 'ruled' | 'worded' | 'closed'
  | 'iced' | 'thawed'
  | 'sent' | 'replied' | 'tracked' | 'ended'
  | 'appeared' | 'cause' | 'cleared'
  | 'unreadable' | 'readable'
  | 'first';

/** Database row type for the attention_seen table (Spec 2296). See ATTENTION_CHANGES_SCHEMA. */
export interface DbAttentionSeen {
  workspace_path: string;
  kind: AttentionKind;
  /** '' for the workspace's own row. */
  item_id: string;
  title: string;
  /** JSON, written and read by `servers/attention/compare.ts`. */
  state: string;
}

/** Database row type for the attention_changes table (Spec 2296). See ATTENTION_CHANGES_SCHEMA. */
export interface DbAttentionChange {
  id: number;
  /** Epoch ms: when Tower found it. */
  at: number;
  workspace_path: string;
  kind: AttentionKind;
  item_id: string;
  /** What an item asks of the owner; null for anything but an item. */
  item_kind: string | null;
  what: AttentionWhat;
  /**
   * A ruling's word, who answered, why a file cannot be read, or a first comparison's counts as JSON; on
   * `ended`, `tracked` when the request was tracked until then (Spec 2299); a Stuck item's start, and why
   * when it appeared or its cause changed, as JSON (`StuckDetail`); on `iced` (Spec 2496), the instant it comes
   * back by itself as ISO-8601, or null until the owner says.
   */
  detail: string | null;
  title: string;
  /** The last inbox message that named it. */
  message_id: string | null;
  /** Epoch ms: when a message naming it was seen delivered or dismissed; null while it is untold. */
  told_at: number | null;
}

/** Database row type for the notifications table (Spec 2296). See NOTIFICATIONS_SCHEMA. Times are epoch ms. */
export interface DbNotification {
  id: string;
  at: number;
  sender: NotificationSender;
  /** The item it is about, with its workspace; both null for one about no item. */
  workspace_path: string | null;
  item_id: string | null;
  title: string;
  text: string;
  /** When Tower's own one stopped being true. */
  ended_at: number | null;
}

/** Database row type for the notification_targets table (Spec 2296): a browser with notifications on. */
export interface DbNotificationTarget {
  browser: string;
  name: string;
  channel: NotificationChannel;
  added_at: number;
  last_seen_at: number;
}

/** Database row type for the notification_shows table (Spec 2296): one notification in one browser. */
export interface DbNotificationShow {
  notification_id: string;
  browser: string;
  name: string;
  channel: NotificationChannel;
  state: NotificationShowState;
  /** When it came to this state. */
  at: number;
  /** Why the browser could not show it itself; kept once the page has shown it instead. */
  reason: string | null;
}

/**
 * Database row type for the attention_request_done table (Spec 2269): one request the owner ended.
 * See ATTENTION_REQUEST_DONE_SCHEMA.
 */
export interface DbAttentionRequestDone {
  workspace_path: string;
  /** The request's id, beginning `request.`. */
  item_id: string;
  /** Epoch ms. */
  at: number;
}

/** Spec 2303: one stay of an item on a workspace's open list. See ATTENTION_LOG_SCHEMA. */
export interface DbAttentionItem {
  id: number;
  /** The workspace as Tower keys it, or `removed:<id>` for a removed workspace's kept rows. */
  workspace_path: string;
  item_id: string;
  /** Epoch ms. */
  first_seen_at: number;
  /** Epoch ms; null while the item is on the open list. */
  left_at: number | null;
  /** The hub's line for it in `## Ruled`; null when there is none, and always while it is open. */
  closing_line: string | null;
}

/** Spec 2303: one text an item had. */
export interface DbAttentionItemText {
  id: number;
  item: number;
  /** Epoch ms: when Tower first saw this text. */
  at: number;
  /** SHA-256 (hex) of `text`. */
  digest: string;
  kind: 'decision' | 'task' | 'information' | 'operational' | 'unknown';
  title: string;
  text: string;
}

/** Spec 2303: one ruling found under an item's word line. */
export interface DbAttentionItemRuling {
  id: number;
  item: number;
  /** Epoch ms. */
  at: number;
  /** `tab`: written by the Attention page's ruling route; `file`: found in the file. */
  route: 'tab' | 'file';
  /** The option its first line names; null when it names none. */
  word: string | null;
  text: string;
  /** Epoch ms when it was no longer under the word line; null while it stands. */
  lifted_at: number | null;
}

/** Spec 2496: how a time on ice ended. */
export type IceEndedBy = 'owner' | 'date' | 'answered' | 'closed';

/** Spec 2496: one time on ice of one stay of an item. See ATTENTION_ICE_SCHEMA. */
export interface DbAttentionItemIce {
  id: number;
  /** The stay: `attention_item.id`. */
  item: number;
  /** Epoch ms. */
  since: number;
  /** Epoch ms when it comes back by itself; null: until the owner says. */
  until: number | null;
  ended_at: number | null;
  ended_by: IceEndedBy | null;
}

/** Spec 2303: a removed workspace whose Attention log was kept. */
export interface DbAttentionRemovedWorkspace {
  /** The kept rows' key is `removed:<id>`. */
  id: string;
  workspace_path: string;
  name: string;
  /** Epoch ms. */
  removed_at: number;
}

/**
 * Database row type for the attention_request_tracked table (Spec 2299): one press of Track on a
 * request. See ATTENTION_REQUEST_TRACKED_SCHEMA.
 */
export interface DbAttentionRequestTracked {
  workspace_path: string;
  /** The request's id, beginning `request.`. */
  item_id: string;
  /** How many of the request's recorded answers the press covers, superseded ones included. */
  answers: number;
  /** Epoch ms. */
  at: number;
}

/**
 * Database row type for the mailbox table (Spec 1313).
 *
 * Rows address AGENTS (`to_agent` within `workspace_path`), not PTYs, so a
 * respawned terminal drains its predecessor's mail. Timestamps are epoch-ms
 * integers set by the repository at the call site (not SQLite `datetime`), so
 * ordering and age math are trivial and test-injectable. `body` is the raw
 * message (never logged); `formatted_message` is what gets written to the PTY.
 */
export interface DbMailbox {
  id: string;
  /** NULL is machine scope: mail to the Machine Manager (Spec 2041). */
  workspace_path: string | null;
  to_agent: string;
  terminal_id: string | null;
  from_agent: string | null;
  from_workspace: string | null;
  body: string;
  formatted_message: string;
  no_enter: number;        // 0 | 1 (SQLite has no boolean)
  status: MailboxStatus;
  reason: MailboxReason | null;
  detail: MailboxGateDetail | null;  // Issue #1482: the gate verdict behind a `busy` hold; null for non-gate holds and once delivered
  supersede_key: string | null;
  escalated: number;       // 0 | 1 — set once escalation age crossed (visibility only)
  not_before: number | null; // epoch ms; delayed-send due time (Spec 1313 round 3). null = deliver-ASAP; row is deliverable only when not_before IS NULL OR not_before <= now
  created_at: number;      // epoch ms; per-agent enqueue order
  updated_at: number;      // epoch ms
  resolved_at: number | null;  // delivered/superseded/dismissed timestamp; null while held
  // Spec 1967: provenance of mail that arrived from another Tower; all null for local mail.
  remote_tower_id: string | null;     // the sending Tower's id, from the verified statement
  remote_message_id: string | null;   // the message id (the statement's requestId)
  remote_sender: string | null;       // JSON MailboxRemoteSender; read it with readRemoteSender
  remote_owner_email: string | null;  // the sending Tower's owner, from the statement
  release_hold: number;               // 0 | 1 — held for release; only ever 1 with status 'held'
  /**
   * When the owner released it from held for release (`afx inbox release`), or null. A released
   * row is the owner's decision: the switch and the grants no longer govern it (spec 1940,
   * Withdrawal: "what I do with a message already there is my own decision").
   */
  released_at: number | null;
}

/**
 * Who sent a remote mailbox row (Spec 1967), stored as JSON in `mailbox.remote_sender`: the
 * sending Tower as the verified statement names it, and the sending address as the payload
 * states it (`null` when the sender has no agent identity). Validated on write and on read in
 * `db/mailbox.ts`.
 */
export interface MailboxRemoteSender {
  towerId: string;
  towerSlug: string;
  /** The stated sender: an agent, or the sending Tower's Machine Manager (Issue #2105); null without an agent identity. */
  address: PeerWireSender | null;
  /**
   * The roles the statement vouched for the sending Tower at arrival (Spec 2125, C-4), kept so
   * held mail is re-checked against the grants as it arrived. Absent means none, which is every
   * row stored before this; stored only when there is one, and only with `registration`.
   */
  roles?: string[];
  /**
   * The registration this Tower held when those roles were vouched (`listingScope`: the cloud's
   * server URL and this Tower's id). A role is the account's, as that registration's cloud named
   * it: the stored roles count only while this Tower holds the same registration, so mail from one
   * account's coordinator is never covered by a role grant made under another. Present exactly
   * when `roles` is.
   */
  registration?: string;
}

/**
 * Convert database architect row to application type
 */
export function dbArchitectToArchitectState(row: DbArchitect): ArchitectState {
  return {
    name: row.id,
    cmd: row.cmd,
    startedAt: row.started_at,
    terminalId: row.terminal_id ?? undefined,
    sessionId: row.session_id ?? undefined,
    ...(row.imported_from != null
      ? { importedFrom: parseImportedFrom(row.imported_from, `architect.imported_from of ${row.id} in ${row.workspace_path}`) }
      : {}),
    ...launchOfRow(row),
  };
}

/**
 * An architect row's launch record (Spec 2178), kept apart three ways: `profile` NULL is no record
 * (unrecorded, R6); a record Codev writes is `launch`; and a recorded row whose command or harness
 * cannot be read is `launch: { unreadable }`, which a start refuses rather than reading as unrecorded.
 * A row read from a table without the columns (a database before v29) is unrecorded.
 */
function launchOfRow(row: DbArchitect): Pick<ArchitectState, 'launch'> {
  const launch = storedLaunchOf(row, `architect launch record of ${row.id} in ${row.workspace_path}`);
  return launch === undefined ? {} : { launch };
}

/**
 * Convert database builder row to application type
 */
export function dbBuilderToBuilder(row: DbBuilder): Builder {
  return {
    id: row.id,
    name: row.name,
    status: row.status as Builder['status'],
    phase: row.phase,
    worktree: row.worktree,
    branch: row.branch,
    type: row.type as BuilderType,
    taskText: row.task_text ?? undefined,
    protocolName: row.protocol_name ?? undefined,
    issueNumber: row.issue_number ?? undefined,
    terminalId: row.terminal_id ?? undefined,
    spawnedByArchitect: row.spawned_by_architect ?? undefined,
    ...(row.imported_from != null
      ? { importedFrom: parseImportedFrom(row.imported_from, `builders.imported_from of ${row.id} in ${row.workspace_path}`) }
      : {}),
  };
}

/**
 * Convert a workspace_imports row to the application type (Spec 2104).
 * @throws naming the column when a JSON column does not hold the shape Codev writes.
 */
export function dbWorkspaceImportToRecord(row: DbWorkspaceImport): WorkspaceImportRecord {
  const where = `of ${row.workspace_path}`;
  return {
    workspacePath: row.workspace_path,
    source: parseSourceTower(row.source, `workspace_imports.source ${where}`),
    exportedAt: row.exported_at,
    importedAt: row.imported_at,
    archiveSha256: row.archive_sha256,
    conversationFolders: parseStringArray(row.conversation_folders, `workspace_imports.conversation_folders ${where}`),
    trustOffer: row.trust_offer === null ? null : parseStringArray(row.trust_offer, `workspace_imports.trust_offer ${where}`),
    trustAnsweredAt: row.trust_answered_at,
    cutoverAt: row.cutover_at,
  };
}

/** The JSON stored in `workspace_imports.source` (Spec 2104); {@link parseSourceTower} reads it. */
export function sourceTowerJson(source: SourceTower): string {
  return JSON.stringify({ towerId: source.towerId, towerSlug: source.towerSlug, hostname: source.hostname });
}

/** The JSON stored in an `imported_from` column (Spec 2104); {@link parseImportedFrom} reads it. */
export function importedFromJson(from: ImportedFrom): string {
  return JSON.stringify({ towerId: from.towerId, towerSlug: from.towerSlug, hostname: from.hostname, exportedAt: from.exportedAt });
}

const SOURCE_TOWER_KEYS = ['towerId', 'towerSlug', 'hostname'] as const;
const IMPORTED_FROM_KEYS = [...SOURCE_TOWER_KEYS, 'exportedAt'] as const;

/**
 * Read a `workspace_imports.source` value: exactly `{towerId, towerSlug, hostname}`.
 * @throws naming `column` for anything else.
 */
export function parseSourceTower(text: string, column: string): SourceTower {
  const value = parseJsonObject(text, column, SOURCE_TOWER_KEYS);
  return checkedSourceTower(value, column);
}

/**
 * Read an `imported_from` value: exactly `{towerId, towerSlug, hostname, exportedAt}`.
 * @throws naming `column` for anything else.
 */
export function parseImportedFrom(text: string, column: string): ImportedFrom {
  const value = parseJsonObject(text, column, IMPORTED_FROM_KEYS);
  if (typeof value.exportedAt !== 'string' || value.exportedAt === '') {
    throw new Error(`${column}: exportedAt is not a non-empty string`);
  }
  return { ...checkedSourceTower(value, column), exportedAt: value.exportedAt };
}

function checkedSourceTower(value: Record<string, unknown>, column: string): SourceTower {
  const { towerId, towerSlug, hostname } = value;
  if (towerId !== null && typeof towerId !== 'string') throw new Error(`${column}: towerId is neither a string nor null`);
  if (towerSlug !== null && typeof towerSlug !== 'string') throw new Error(`${column}: towerSlug is neither a string nor null`);
  if (typeof hostname !== 'string' || hostname === '') throw new Error(`${column}: hostname is not a non-empty string`);
  return { towerId, towerSlug, hostname };
}

/**
 * A {@link SourceTower} given as a value already parsed (the import request's `source`): exactly
 * `{towerId, towerSlug, hostname}`, as {@link parseSourceTower} reads the stored column.
 * @throws naming `where` for anything else.
 */
export function readSourceTower(value: unknown, where: string): SourceTower {
  return checkedSourceTower(exactObject(value, where, SOURCE_TOWER_KEYS), where);
}

function parseJsonObject(text: string, column: string, keys: readonly string[]): Record<string, unknown> {
  return exactObject(parseJson(text, column), column, keys);
}

function exactObject(value: unknown, column: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${column} is not a JSON object`);
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
    throw new Error(`${column} has the keys [${actual.join(', ')}], not [${expected.join(', ')}]`);
  }
  return value as Record<string, unknown>;
}

function parseStringArray(text: string, column: string): string[] {
  const value = parseJson(text, column);
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${column} is not a JSON array of strings`);
  }
  return value as string[];
}

function parseJson(text: string, column: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${column} is not valid JSON: ${(err as Error).message}`);
  }
}

/**
 * Convert database util row to application type
 */
export function dbUtilToUtilTerminal(row: DbUtil): UtilTerminal {
  return {
    id: row.id,
    name: row.name,
    terminalId: row.terminal_id ?? undefined,
  };
}

/**
 * Convert database annotation row to application type
 */
export function dbAnnotationToAnnotation(row: DbAnnotation): Annotation {
  return {
    id: row.id,
    file: row.file,
    parent: {
      type: row.parent_type as Annotation['parent']['type'],
      id: row.parent_id ?? undefined,
    },
  };
}
