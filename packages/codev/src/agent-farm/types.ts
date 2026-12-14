/**
 * Core types for Agent Farm
 */

import type { ImportedFrom, LaunchChoiceRequest, SourceTower } from '@cluesmith/codev-types';
import type { StoredLaunch } from './utils/launch-profiles.js';

export type BuilderType = 'spec' | 'task' | 'protocol' | 'shell' | 'worktree' | 'bugfix' | 'pir';

export interface Builder {
  id: string;
  name: string;
  status: 'spawning' | 'implementing' | 'blocked' | 'pr' | 'complete';
  phase: string;
  worktree: string;
  branch: string;
  type: BuilderType;
  taskText?: string;      // For task mode (display in dashboard)
  protocolName?: string;  // For protocol mode
  issueNumber?: number | string;   // For bugfix mode
  terminalId?: string;    // Terminal session ID
  spawnedByArchitect?: string;   // Name of the architect that spawned this builder (Spec 755)
  importedFrom?: ImportedFrom;   // Spec 2104: the Tower this row was imported from; absent for a local row
}

export interface UtilTerminal {
  id: string;
  name: string;
  worktreePath?: string;  // For worktree shells - used for cleanup on tab close
  terminalId?: string;    // Terminal session ID
}

export interface Annotation {
  id: string;
  file: string;
  parent: {
    type: 'architect' | 'builder' | 'util';
    id?: string;
  };
}

export interface ArchitectState {
  name: string;          // Architect name; defaults to 'main' for the singleton case (Spec 755).
  cmd: string;
  startedAt: string;
  terminalId?: string;
  // Issue #832: the agent's conversation session id, persisted so the architect
  // resumes its prior conversation on restart. Agent-neutral (Claude uses a UUID;
  // other agents may use their own scheme). Undefined until first stored.
  sessionId?: string;
  // Spec 2104: the Tower this row was imported from; absent for a local row.
  importedFrom?: ImportedFrom;
  // Spec 2178: the launch record every relaunch runs; absent for an unrecorded row (R6), and
  // `{ unreadable }` for a recorded one that cannot be read. Server-side only. A write without it,
  // or with an unreadable one, leaves the stored record as it is.
  launch?: StoredLaunch;
}

/**
 * Spec 2104: this Tower's record of a workspace it imported (`workspace_imports`). The
 * workspace is a copy while `cutoverAt` is null.
 */
export interface WorkspaceImportRecord {
  workspacePath: string;
  source: SourceTower;
  exportedAt: string;
  importedAt: string;
  archiveSha256: string;
  /** Absolute paths of the conversation folders the import created. */
  conversationFolders: string[];
  /** The paths the source had trusted, offered at import (spec F2); null when there were none. */
  trustOffer: string[] | null;
  trustAnsweredAt: string | null;
  cutoverAt: string | null;
}

export interface DashboardState {
  architect: ArchitectState | null;
  /**
   * Spec 786 Phase 5: full collection of registered architects, sorted with
   * `main` first (then by `started_at` ASC). The `architect` field above is
   * a scalar shim pointing at `architects[0]` for backward-compat with legacy
   * callers; new callers should iterate `architects` directly.
   */
  architects: ArchitectState[];
  builders: Builder[];
  utils: UtilTerminal[];
  annotations: Annotation[];
}

export interface Config {
  workspaceRoot: string;
  codevDir: string;
  buildersDir: string;
  stateDir: string;
  templatesDir: string;
  serversDir: string;
  bundledRolesDir: string;
  terminalBackend: 'node-pty';
}

export interface StartOptions {
  noBrowser?: boolean;  // Skip opening browser after start
  /** Spec 2178 (R2): what to start `main` on (`--profile`, or `--cmd` with `--harness`). */
  mainLaunch?: LaunchChoiceRequest;
}

export interface SpawnOptions {
  // Primary input: issue identifier as positional arg
  issueNumber?: number | string;   // Positional arg: `afx spawn 315` or `afx spawn ENG-123`

  // Protocol selection (required for issue-based spawns)
  protocol?: string;      // --protocol spir|aspir|air|bugfix|maintain|experiment

  // Alternative modes (no issue number needed)
  task?: string;          // Task mode: --task
  shell?: boolean;        // Shell mode: --shell (no worktree, no prompt)
  worktree?: boolean;     // Worktree mode: --worktree (worktree, no prompt)

  // Legacy (TICK removed in spec 653)
  amends?: number;        // --amends (deprecated, errors if used)

  // Task mode options
  files?: string[];       // Context files for task mode: --files

  // Issue-based options
  noComment?: boolean;    // Skip "On it" comment on issue: --no-comment
  force?: boolean;        // Override collision detection: --force

  // Mode control
  soft?: boolean;         // Soft mode: AI follows protocol, architect verifies: --soft
  strict?: boolean;       // Strict mode: porch orchestrates: --strict

  // Resume mode
  resume?: boolean;       // Resume existing worktree: --resume

  // Branch mode (Spec 609): use an existing remote branch
  branch?: string;        // --branch <name>: checkout existing remote branch instead of creating new one
  remote?: string;        // --remote <name>: specify which remote to fetch the branch from (for fork PRs)

  // Launch choice (Spec 2178): what this builder runs, recorded in its worktree
  profile?: string;       // --profile <name>: a profile's name, or `default`
  cmd?: string;           // --cmd <command>: a one-off command (with --harness)
  harness?: string;       // --harness <name>: the harness that drives --cmd
  approved?: boolean;     // --a-human-explicitly-approved-this: a person named this choice (R3)
  builderCmd?: string;    // the global --builder-cmd, a default run on another command

  // General options
  noRole?: boolean;
  instruction?: string;
}

// =============================================================================
// Protocol Definition Types (for protocol.json)
// =============================================================================

/**
 * Protocol input configuration - defines what input types a protocol accepts
 */
export interface ProtocolInput {
  type: 'spec' | 'github-issue' | 'task' | 'protocol' | 'shell' | 'worktree';
  required: boolean;
  default_for?: string[];  // CLI flags this protocol is default for, e.g., ["--issue", "-i"]
}

/**
 * Protocol hooks - actions triggered at various points in the spawn lifecycle
 */
export interface ProtocolHooks {
  'pre-spawn'?: {
    'collision-check'?: boolean;      // Check for worktree/PR collisions
    'comment-on-issue'?: string;      // Comment to post on GitHub issue
  };
}

/**
 * Protocol default settings
 */
export interface ProtocolDefaults {
  mode?: 'strict' | 'soft';  // Default orchestration mode
}

/**
 * Full protocol definition as loaded from protocol.json
 */
export interface ProtocolDefinition {
  name: string;
  version: string;
  description: string;
  input?: ProtocolInput;
  hooks?: ProtocolHooks;
  defaults?: ProtocolDefaults;
  phases: unknown[];  // Phase structure varies by protocol
}

export interface SendOptions {
  builder?: string;     // Builder ID (required unless --all)
  message?: string;     // Message to send
  all?: boolean;        // Send to all builders
  file?: string;        // File to include in message
  interrupt?: boolean;  // Send Ctrl+C first to ensure prompt is ready
  force?: boolean;      // With interrupt: write it even into a dialog only a person answers (Issue #2146)
  raw?: boolean;        // Skip structured formatting
  noEnter?: boolean;    // Don't send Enter after message
  /**
   * Spec 1307: hold in Tower and deliver after this many seconds. Resolution
   * and authorization still happen at request time; only delivery is deferred.
   *
   * Persisted, and deliberately so: the body is written to the durable mailbox
   * with a `not_before` timestamp, so Tower holds no timer and a restart inside
   * the window does not drop the send (see `servers/delayed-send.ts`). Only the
   * Ctrl+C nudge of a delayed `--interrupt` is lost to a restart, because that
   * one genuinely is an in-memory timer.
   *
   * Named `delay` here to match the user-facing `--delay` flag; it becomes
   * `deliverAfter` at the client and wire layers, where the question is *when
   * to deliver* rather than *how long the caller asked to wait*. The two names
   * are deliberate, not drift.
   */
  delay?: number;
  /** #1950: read the message body from this file; it never passes through a shell. */
  messageFile?: string;
  /**
   * #1950: retries, in total, for a request that provably never reached Tower (connection
   * refused, Tower not running). Never applied after a request that may have arrived.
   */
  retry?: number;
  /**
   * Issue #2263: print one JSON object on stdout (`SendJsonResult`, or `SendAllJson` with `--all`)
   * and nothing else there. A send that could not be made prints `{ "error": … }` instead.
   */
  json?: boolean;
}

/**
 * Options for `afx interrupt` (Spec 1273).
 *
 * Sends a bare ESC keystroke into a builder's PTY — the only recovery that
 * reaches a builder mid-turn, ending the turn so queued messages process.
 */
export interface InterruptOptions {
  builder?: string;     // Builder ID / short id (required)
  noEnter?: boolean;    // Write ESC alone, without the trailing Enter
  force?: boolean;      // Write it even into a dialog only a person answers (Issue #2146); Tower refuses otherwise
}

/**
 * Options for `afx refresh` — save-state → /clear → re-orient (Spec 1273).
 *
 * The timing knobs exist because the safe failure of every gate is "abort
 * without clearing". A builder that legitimately needs longer than a default
 * should be given longer, not have the gate weakened.
 */
export interface ResetOptions {
  builder?: string;      // Builder ID / short id (required)
  note?: string;         // Inline addendum appended to the re-orientation
  file?: string;         // Addendum read from the CALLER's filesystem (48KB cap)
  dryRun?: boolean;      // Print the payloads; write nothing to the builder
  interruptFirst?: boolean;  // ESC before the save request, for a wedged builder
  force?: boolean;       // Write its ESCs even into a dialog only a person answers (Issue #2146)
  mode?: 'strict' | 'soft';  // Override when the builder prompt file is gone
  timeout?: number;      // Seconds to wait for the save-state receipt
  minBytes?: number;     // Minimum state-file size to count as substantive
  quietWindow?: number;  // ms of terminal silence that counts as turn-ended
}

/**
 * Options for `afx self-refresh` (Spec 1470).
 *
 * NOTE what is absent: there is no `builder` field. This command refreshes the
 * builder that RUNS it, and identity is derived from the worktree rather than
 * supplied — so "cannot target another session" is structural rather than a
 * validation rule a later edit could drop.
 */
export interface SelfRefreshOptions {
  /** Mode flag, not a target: mint a challenge and print the save request. */
  begin?: boolean;
  /** Boundary id from porch (e.g. `enter:review`), bound into the challenge. */
  boundary?: string;
  /** Inline addendum appended to the re-orientation. */
  note?: string;
  /** Report what would happen; send nothing, clear nothing, consume nothing. */
  dryRun?: boolean;
  /** Proceed despite uncommitted tracked changes. Off by default. */
  allowDirty?: boolean;
  /** Override when the builder prompt file is gone. */
  mode?: 'strict' | 'soft';
  // The four below arrive from commander as STRINGS when typed as flags, and as
  // numbers when called programmatically. Typed for both rather than `number`
  // alone: declaring a type the runtime does not honour is a lie the compiler
  // then helps enforce, and `boundedInt` parses either.
  /** Minimum state-file size to count as substantive. */
  minBytes?: string | number;
  /** Seconds Tower holds the re-entry before delivering it. */
  delay?: string | number;
  /** ms the state file must be unchanged across two observations. */
  stabilityWindow?: string | number;
  /** ms after which an unused challenge is refused. */
  challengeMaxAge?: string | number;
}

/**
 * User-facing config.json structure
 */
export interface UserConfig {
  shell?: {
    architect?: string | string[];
    architectHarness?: string;
    builder?: string | string[];
    builderHarness?: string;
    shell?: string | string[];
  };
  /** Custom harness provider definitions. Keys are harness names, values define role injection. */
  harness?: Record<string, {
    roleArgs: string[];
    roleEnv?: Record<string, string>;
    roleScriptFragment: string;
    roleScriptEnv?: Record<string, string>;
  }>;
  templates?: {
    dir?: string;
  };
  roles?: {
    dir?: string;
  };
  terminal?: {
    backend?: 'node-pty';
  };
  dashboard?: {
    frontend?: 'react' | 'legacy';
  };
  /** Forge concept command overrides. Keys are concept names, values are command strings or null (disabled). */
  forge?: Record<string, string | null>;
  /**
   * Runnable worktree setup. Opt-in — when omitted, builders spawn with only
   * the existing root `.env` + `.codev/config.json` symlinks (zero behavior change).
   */
  worktree?: {
    /**
     * Patterns to symlink from the workspace root into each new worktree,
     * resolved at spawn time relative to the workspace root.
     *
     * - File entries are glob patterns expanded with `nodir: true`, so a match
     *   that is a directory is silently skipped. This guards against a pattern
     *   like 'apps/auth' masking the worktree's own source with the parent
     *   checkout. Example values: '.env.local', 'packages/<any>/.env', 'turbo.json'.
     * - A trailing slash opts a directory in explicitly: '.local-user-data/' is
     *   treated as a literal path and symlinked whole. The source need not exist
     *   at spawn time (a dangling link is fine — runtime tooling may create it).
     *   Directory entries are literal, not globbed (no wildcard expansion), and
     *   are intentionally NOT branch-isolated (the link is shared with the parent).
     *
     * Note: root `.env` and `.codev/config.json` are always symlinked regardless.
     */
    symlinks?: string[];
    /**
     * Shell commands to run inside each new worktree after `createWorktree`
     * completes. Executed sequentially with cwd = worktree path. A non-zero
     * exit aborts the spawn.
     * Example: ['pnpm install --frozen-lockfile'].
     */
    postSpawn?: string[];
    /**
     * Command consumed by `afx dev <builder-id>` to start the worktree's dev
     * server. Required for `afx dev` to work.
     * Example: 'pnpm dev'.
     */
    devCommand?: string;
    /**
     * Dev URLs the running app(s) listen on — surfaced as one
     * workspace-view row per entry in VSCode (`label` = row text,
     * `url` = what opens in the default browser). The palette command
     * `Codev: Open Dev URL` shows a QuickPick when invoked without a
     * specific target. Both fields are required; entries missing
     * either are silently filtered out.
     * Example:
     *   [{ "label": "App",   "url": "http://localhost:3000" },
     *    { "label": "API",   "url": "http://localhost:3001" },
     *    { "label": "Admin", "url": "http://localhost:8080/admin" }]
     */
    devUrls?: Array<{ label: string; url: string }>;
  };
  /**
   * Activity hooks: URL sinks the VSCode extension fires when an abstract event
   * occurs (`window-focus`, `builder-active`). Integration-agnostic — the
   * destination url (a deep link, a companion app, a webhook launcher) is yours.
   * Like other array settings, a higher config layer REPLACES a lower one's list,
   * so define them in a single layer: `~/.codev/config.json` for a personal hook
   * across all repos, or `.codev/config.local.json` for a per-repo personal one.
   */
  activityHooks?: Array<{
    on?: Array<'window-focus' | 'builder-active'>;
    url?: string;
    background?: boolean;
  }>;
}

/**
 * Resolved shell commands (after processing config hierarchy)
 */
export interface ResolvedCommands {
  architect: string;
  builder: string;
  shell: string;
}

/**
 * Tutorial state for interactive onboarding
 */
export interface TutorialState {
  workspacePath: string;
  currentStep: string;
  completedSteps: string[];
  userResponses: Record<string, string>;
  startedAt: string;
  lastActiveAt: string;
}

export interface TutorialOptions {
  reset?: boolean;
  skip?: boolean;
  status?: boolean;
}
