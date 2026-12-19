/**
 * Spec 2104: the wire contract between `afx workspace import` (and later `afx workspace
 * cutover`) and Tower. The CLI and Tower both read these types (#1189), so the request one
 * sends is the request the other validates.
 *
 * Tower validates every request again for itself: it never trusts the CLI's checks.
 */

import type { DecisionKind } from './api.js';
import type { SourceTower } from './workspace-copy.js';

/** `POST`: write an imported workspace's rows, or record the answer to its trust offer. */
export const IMPORT_RECORDS_ROUTE = '/api/workspaces/import-records';

/** `POST`: declare a copy the live workspace (spec C6). */
export const CUTOVER_ROUTE = '/api/workspaces/cutover';

/**
 * The largest import request Tower reads. An archive's `rows.json` may be up to 64 MiB (the
 * archive reader's limit: a builder's `task_text` alone may reach 1 MiB), and the request
 * carries those rows with a few short lists beside them.
 */
export const IMPORT_RECORDS_MAX_BODY_BYTES = 72 * 1024 * 1024;

// ============================================================================
// The rows (`rows.json`), as the archive carries them
// ============================================================================

/** The workspace's `known_workspaces` row: the columns that travel. */
export interface WorkspaceRowKnown {
  workspace_path: string;
  name: string;
  address_name: string | null;
}

/**
 * Spec 2178: an architect's launch record as an archive carries it, only for a profile or one-off
 * (a default or unrecorded architect travels without these, and starts on the new machine's
 * default). `command` is the record's JSON, an array of words.
 */
export interface WorkspaceRowLaunch {
  profile: string;
  harness: string;
  command: string;
}

/**
 * An `architect` row: the columns that travel (import sets the workspace path), and its launch
 * record's three columns together or not at all (an archive from before Spec 2178 has none).
 */
export interface WorkspaceRowArchitect extends Partial<WorkspaceRowLaunch> {
  id: string;
  session_id: string | null;
  cmd: string;
  started_at: string;
}

/** A `builders` row: every column except the runtime ones and `imported_from`. */
export interface WorkspaceRowBuilder {
  workspace_path: string;
  id: string;
  name: string;
  status: string;
  phase: string;
  worktree: string;
  branch: string;
  type: string;
  task_text: string | null;
  protocol_name: string | null;
  issue_number: string | null;
  spawned_by_architect: string | null;
  started_at: string;
  updated_at: string;
}

/** A `cron_tasks` row: the task's name and the person's enabled choice (1 or 0). */
export interface WorkspaceRowCronTask {
  task_name: string;
  enabled: number;
}

/** One text an Attention item had (Spec 2303). Every time in this part is epoch ms. */
export interface WorkspaceRowAttentionText {
  at: number;
  kind: DecisionKind | 'unknown';
  title: string;
  text: string;
}

/** One ruling an Attention item had (Spec 2303). */
export interface WorkspaceRowAttentionRuling {
  at: number;
  route: 'tab' | 'file';
  word: string | null;
  text: string;
  lifted_at: number | null;
}

/** One entry of the Attention log (Spec 2303), with its texts and rulings, each oldest first. */
export interface WorkspaceRowAttentionItem {
  item_id: string;
  first_seen_at: number;
  left_at: number | null;
  closing_line: string | null;
  texts: WorkspaceRowAttentionText[];
  rulings: WorkspaceRowAttentionRuling[];
}

/**
 * A question or an answer on an Attention item, or a request's (Specs 2209, 2269), in the order they
 * were recorded. Its press and its message do not travel; import makes a question new ids.
 */
export interface WorkspaceRowAttentionThread {
  item_id: string;
  number: number;
  kind: 'question' | 'answer';
  agent: string;
  text: string;
  at: number;
}

/** A request the owner ended (Spec 2269). */
export interface WorkspaceRowAttentionRequestDone {
  item_id: string;
  at: number;
}

export interface WorkspaceRowAttentionFollowupPost {
  kind: 'news' | 'reply';
  text: string;
  at: number;
}

/** A follow-up and its posts. The once-only due mark travels; the inbox entry and press ids do not. */
export interface WorkspaceRowAttentionFollowup {
  item_id: string;
  architect: string;
  title: string;
  owes: string;
  opened_at: number;
  due_at: number | null;
  ended_at: number | null;
  due_noticed_at: number | null;
  posts: WorkspaceRowAttentionFollowupPost[];
}

/** The workspace's Attention history (Spec 2303). */
export interface WorkspaceRowsAttention {
  items: WorkspaceRowAttentionItem[];
  thread: WorkspaceRowAttentionThread[];
  requestsDone: WorkspaceRowAttentionRequestDone[];
  followups?: WorkspaceRowAttentionFollowup[];
}

/** The content of an archive's `rows.json`. */
export interface WorkspaceRows {
  known_workspaces: WorkspaceRowKnown;
  architect: WorkspaceRowArchitect[];
  builders: WorkspaceRowBuilder[];
  cron_tasks: WorkspaceRowCronTask[];
  /** Present only when the workspace has something logged. A Codev of before Spec 2303 refuses an archive with it. */
  attention?: WorkspaceRowsAttention;
}

/** The parts of `rows.json`, or the file as a whole. */
export type WorkspaceRowsTable = keyof WorkspaceRows | 'rows.json';

/** The rule a row broke (spec, "Row validation"). */
export type RowRule =
  | 'shape'
  | 'unknown-column'
  | 'missing-column'
  | 'type'
  | 'size'
  | 'workspace-path'
  | 'enum'
  | 'agent-name'
  | 'address-name'
  | 'session-id'
  | 'containment'
  | 'reference'
  | 'duplicate'
  | 'session-not-carried'
  | 'launch-record';

/** A row that failed validation: the table, the row and the rule, and the sentence saying so. */
export interface RowRefusal {
  table: WorkspaceRowsTable;
  /** The row as a person finds it (`main`, `spir-12`, `nightly`, `#3`); null for the file or a whole table. */
  row: string | null;
  rule: RowRule;
  message: string;
}

// ============================================================================
// The import request and its answer
// ============================================================================

/**
 * Write an imported workspace's rows. The CLI sends it once with `dryRun` before writing any
 * file, then again, without it, once the folder and the conversation files are in place.
 */
export interface ImportRecordsRequest {
  /** The manifest's `workspacePath`, where the folder was created. */
  workspacePath: string;
  /** The rows, after the CLI's row validation (spec C8 applied). */
  rows: WorkspaceRows;
  /** The manifest's `source`. */
  source: SourceTower;
  /** The manifest's `exportedAt`. */
  exportedAt: string;
  /** sha256 (hex) of the archive file's bytes as extracted. */
  archiveSha256: string;
  /** The absolute paths of the conversation folders this import created. */
  conversationFolders: string[];
  /** The paths the source's Claude Code had trusted, after validation (spec F2); null when none. */
  trustOffer: string[] | null;
  /** Report every refusal; write nothing. */
  dryRun?: boolean;
}

/** Record the person's answer to a copy's trust offer (spec F2), yes or no. */
export interface AnswerTrustRequest {
  workspacePath: string;
  answerTrust: { at: string };
}

export type ImportRefusalCode =
  /** The request is not the shape this route reads. */
  | 'BAD_REQUEST'
  /** The workspace path cannot be used here (spec I3). */
  | 'WORKSPACE_PATH'
  /** A row failed validation (spec I2a). */
  | 'INVALID_ROW'
  /** The rows disagree with the conversation files in place. */
  | 'SESSION_NOT_CARRIED'
  /** A conversation folder is not one this import may record. */
  | 'CONVERSATION_FOLDER'
  /** A trust-offer path is not a known path of the workspace (spec F2). */
  | 'TRUST_OFFER'
  /** Tower already has a row for the path (spec I4). */
  | 'ROW_EXISTS'
  /** Another workspace already uses the archive's explicit address name (spec I4). */
  | 'NAME_TAKEN'
  /** An answer to a trust offer for a workspace that has no import record. */
  | 'NOT_IMPORTED'
  /** The request reached Tower through Codev Cloud's tunnel; import is done at this machine. */
  | 'NOT_OVER_TUNNEL'
  /** Tower failed while writing; the transaction was rolled back, so nothing was written. */
  | 'WRITE_FAILED';

/** One reason an import is refused, naming the item. */
export interface ImportRefusal {
  code: ImportRefusalCode;
  /** What the refusal is about: a row, a table, a folder, a path, a name. */
  item: string;
  message: string;
}

/** What one import wrote, counted from the rows written. */
export interface ImportWritten {
  architects: number;
  builders: number;
  cronTasks: number;
  /** Held first messages queued, one per imported architect (spec C3). */
  firstMessages: number;
  /** Spec 2303: the Attention history, when the archive carried one. */
  attention?: { items: number; requests: number; followups?: number };
}

/** Which Tower answered a dry run, so import can name the Tower it is about to write to. */
export interface ImportTower {
  /** The answering Tower's state directory (the one holding its `global.db`). */
  stateDir: string;
}

/**
 * The import record a Tower holds for the path, as a dry run reports it (null for none). Rows and
 * record are written in one transaction, so a record carrying this import's archive hash is how
 * import tells, after a lost answer, that its own write landed, not some other row for the path.
 */
export interface ImportRecordHeld {
  archiveSha256: string;
}

export type ImportRecordsResponse =
  | { ok: true; dryRun: true; tower: ImportTower; imported?: ImportRecordHeld | null }
  | { ok: true; dryRun: false; workspacePath: string; written: ImportWritten }
  | { ok: true; trustAnswered: boolean }
  /** `tower` and `imported` are present when the refused request was a dry run. */
  | { ok: false; refusals: ImportRefusal[]; tower?: ImportTower; imported?: ImportRecordHeld | null };

// ============================================================================
// Cutover (spec C6)
// ============================================================================

export interface CutoverRequest {
  workspacePath: string;
}

/** `NOT_OVER_TUNNEL`: the request reached Tower through Codev Cloud's tunnel; cutover is the person's act at this machine. */
export type CutoverRefusalCode = 'BAD_REQUEST' | 'NOT_A_COPY' | 'ALREADY_CUT_OVER' | 'NOT_OVER_TUNNEL';

/**
 * The workspace's `@startup` cron tasks at cutover (architect's ruling, 2026-12-08): the names of
 * those started, once each, or why none could be started (they then run at Tower's next start).
 */
export type CutoverStartup = { started: string[] } | { notStarted: string };

export type CutoverResponse =
  | { ok: true; workspacePath: string; cutoverAt: string; source: SourceTower; messagesQueued: number; startup: CutoverStartup }
  | { ok: false; code: CutoverRefusalCode; message: string };

// ============================================================================
// Activation (#2102)
// ============================================================================

/**
 * An agent Tower held back instead of starting it, because its harness reports signed out (spec
 * S1). Tower starts it within a minute of the harness signing in, while it keeps running (S2).
 * `afx workspace start`, `afx workspace add-architect` and `afx status` print one line for each,
 * with the sign-in command.
 */
export interface HeldStart {
  /** The architect's name, or `manager` for the Machine Manager. */
  agent: string;
  harness: string;
  /**
   * The harness's sign-in command (`claude auth login`, `codex login`); null for a harness whose
   * command Codev does not know.
   */
  signInCommand: string | null;
  /** The same, for a person: `not signed in: run \`claude auth login\` on this machine, …`. */
  words: string;
}

/**
 * Spec 2104 S1: an agent Tower started without checking its sign-in, because its command names no
 * harness Codev knows (a `bash` architect, a wrapper script), so Tower cannot tell which sign-in it
 * needs. Not held: it starts as before. `afx workspace start`, `afx workspace add-architect` and
 * `afx status` print one line for each, naming the setting that tells Tower its harness.
 */
export interface SignInNotChecked {
  /** The architect's name, or `manager` for the Machine Manager. */
  agent: string;
  /** For a person: `sign-in not checked: its command \`bash\` names no harness Codev knows, …`. */
  words: string;
}
