/**
 * The seam (Spec 2410, R2): what differs between the harnesses whose conversations the view reads,
 * and only that. One definition per harness carries it; the streams, the entries route, the record
 * reader and the session lookup are shared, once, and consume a definition for each agent.
 *
 * A definition is made for a home directory (its harness's, as Tower's environment names it), so every
 * check it makes is against that home. What the page may do for a harness's agents (its capabilities)
 * is not held here but in the types package's harness table (`conversationHarness`), which Tower and
 * the page both read.
 */

import type { InputProfile } from '../input/profiles.js';
import type { ConversationEntry } from '@cluesmith/codev-types';
import type { ConversationAgentKind } from '../agents.js';

/**
 * An accepted record's resolved path (the one the reader opens and keys itself by), or why the path was
 * not accepted: a reason the definition names, counted by it (`countRejectedRecord`). `not-found` is the
 * one reason every definition shares: nothing is there yet, which is not counted when looked for.
 */
export type HarnessRecordLocation = { path: string } | { rejected: string };

/**
 * What one record line gives the page: its entries (most lines give one; a line may give none, or more
 * than one, which are then never split between windows), or a drop (no fault: counted by its reason), or
 * a misfit (a shape the view relies on and did not find: the page hands the person the terminal). Drop
 * and misfit reasons are fixed strings, never record text.
 */
export type HarnessLineResult =
  | { entry: ConversationEntry }
  | { entries: readonly ConversationEntry[] }
  | { drop: string }
  | { misfit: string };

/**
 * What a record's first line (its head) tells of the whole record, for a harness whose lines are read in
 * its light; or a misfit, when the head does not fit (every line of that record is then one), with the
 * harness version the head names when it names one.
 */
export type HarnessHeadResult = { head: unknown } | { misfit: string; version?: string };

/** One harness's definition. Methods are pure unless named otherwise, and never throw for record text. */
export interface HarnessDefinition {
  /** The id Tower gives the harness (`claude`, `codex`): its row in the types package's table. */
  readonly id: string;
  /** The program's name, for the log ("Claude Code"). */
  readonly name: string;
  /** Where its records must be, for an error's message ("Claude Code's projects directory"). */
  readonly recordPlace: string;
  /** The kinds of agent it serves. Any other kind of agent on this harness is refused the view. */
  readonly kinds: ReadonlySet<ConversationAgentKind>;
  /** Its home directory, resolved from Tower's environment. */
  readonly home: string;
  /**
   * Whether an agent's launch session (the architect's row, a builder's `.builder-session-id`, the
   * Machine Manager's record) is its session while no report names one.
   */
  readonly launchSession: boolean;
  /** Whether the view follows a session's chain of derived records (Issue #2275, `ConversationDeps.follow`). */
  readonly followsDerived: boolean;
  /** Whether Tower's interrupt watch (Spec 2141 R7.5) acts on its agents. */
  readonly interruptWatch: boolean;
  /**
   * Whether an ask its agents report counts for `afx interrupt` (Issue #2300, `askReported`). Spec 2410,
   * R4.7: Claude Code's only.
   */
  readonly asksReported: boolean;
  /** Whether the session follow of Issue #2274 writes its agents' sessions where a restart reads them. */
  readonly sessionFollow: boolean;
  /**
   * Spec 2410, R5.5: whether Tower keeps an agent's last reported session and record across its restarts
   * (`remembered-record.ts`), for a harness with no launch session to fall back to.
   */
  readonly remembersRecord: boolean;
  /**
   * Spec 2414, R8.2: how the conversation view reads and writes its agents' input box (`input/profiles.ts`),
   * or null for a harness whose agents take no line from the page. Present exactly when the harness's row
   * in the types package's table says `input: true`.
   */
  readonly input: InputProfile | null;
  /**
   * Accept `path`, as an agent's report gave it, as session `sessionId`'s record: its resolved path, or why
   * not. Reads the filesystem (it resolves links) and writes nothing.
   */
  acceptRecord(path: string, sessionId: string): HarnessRecordLocation;
  /**
   * Find session `sessionId`'s record for an agent whose terminal started in `cwd`, under the same check,
   * for an agent whose reports have not named one. Absent for a harness where looking cannot be made safe.
   */
  discoverRecord?(cwd: string, sessionId: string): HarnessRecordLocation;
  /**
   * The record's head, from its first line parsed (undefined when it is not JSON), for a harness whose
   * lines need it; absent for one whose lines stand alone. Read once per file identity.
   */
  readHead?(first: unknown, sessionId: string): HarnessHeadResult;
  /**
   * One line of the record, parsed into a JSON object, as the page may get it. `offset` is the line's place
   * in the file (stable while the file's identity is), for ids the record does not give; `head` is
   * `readHead`'s answer, or undefined for a harness without one. A pure function of the line and the head:
   * nothing is kept between lines.
   */
  allowLine(raw: Record<string, unknown>, offset: number, head: unknown): HarnessLineResult;
  /** The harness version a line names (or its head, for a harness that writes it once), if any. */
  versionOf(raw: Record<string, unknown>, head: unknown): string | undefined;
  /** Whether the harness's format check has passed `version` (`hello.verified`). */
  isVerified(version: string | undefined): boolean;
}
