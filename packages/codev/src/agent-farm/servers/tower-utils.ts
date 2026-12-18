/**
 * Utility functions for tower server.
 * Spec 0105: Tower Server Decomposition — Phase 1
 *
 * Contains: rate limiting, path normalization, temp directory detection,
 * workspace name extraction, MIME types, and static file serving.
 */

import fs from 'node:fs';
import path from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import type { ServerResponse } from 'node:http';
import type { RateLimitEntry } from './tower-types.js';
import crypto from 'node:crypto';
import { loadRolePrompt, type RoleConfig } from '../utils/roles.js';
import { getArchitectHarness, getResolvedCommands, identifiedArchitectHarness } from '../utils/config.js';
import { architectKey, signInGate } from './sign-in-gate.js';
import { notSignedInWords } from '../../lib/harness-checks.js';
import { RetiredHarnessError, type HarnessProvider } from '../utils/harness.js';
import { LaunchHarnessGoneError } from '../utils/launch-profiles.js';
import type { ArchitectLaunchSpec } from './architect-launch.js';
import type { ReporterIdentity } from '../utils/lifecycle-reporter.js';
import { launchProgram, resolveReporterInjection } from '../utils/reporter-injection.js';
import { getArchitectByName, getArchitects, setArchitectSessionId } from '../state.js';
import type { CrashLoopFallback, CrashRelaunch, FreshLaunch, ReconnectRestartOptions } from '../../terminal/session-manager.js';
import { cmdlineHoldsSession, listProcessEntries, placeSessionHolders, readAgentRoots, type ProcessEntry, type SessionHolder } from './architect-session-holder.js';
import { claudeProjectDirNames } from '../utils/claude-session-discovery.js';
import { SessionLineage } from '../utils/session-lineage.js';
import { isWindows } from '../../lib/platform.js';
import { isHostPathUnder } from '../../lib/host-paths.js';

// ============================================================================
// Rate Limiting
// ============================================================================

const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX = 10;

const activationRateLimits = new Map<string, RateLimitEntry>();

/**
 * Check if a client has exceeded the rate limit for activations.
 * Returns true if rate limit exceeded, false if allowed.
 */
export function isRateLimited(clientIp: string): boolean {
  const now = Date.now();
  const entry = activationRateLimits.get(clientIp);

  if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    // New window
    activationRateLimits.set(clientIp, { count: 1, windowStart: now });
    return false;
  }

  if (entry.count >= RATE_LIMIT_MAX) {
    return true;
  }

  entry.count++;
  return false;
}

/**
 * Clean up old rate limit entries.
 */
export function cleanupRateLimits(): void {
  const now = Date.now();
  for (const [ip, entry] of activationRateLimits.entries()) {
    if (now - entry.windowStart >= RATE_LIMIT_WINDOW_MS * 2) {
      activationRateLimits.delete(ip);
    }
  }
}

/**
 * Start periodic cleanup of stale rate limit entries.
 * Returns the interval handle so the orchestrator can clear it on shutdown.
 */
export function startRateLimitCleanup(): ReturnType<typeof setInterval> {
  return setInterval(cleanupRateLimits, 5 * 60 * 1000);
}

// ============================================================================
// Path Utilities
// ============================================================================

// Issue #1118: normalizeWorkspacePath moved to the leaf module utils/workspace-path.ts
// so the data layer (state.ts, db/consolidate.ts) can share it without importing
// the server layer. Re-exported here so existing server-side importers are unchanged.
export { normalizeWorkspacePath } from '../utils/workspace-path.js';

/**
 * Get workspace name from path.
 */
export function getWorkspaceName(workspacePath: string): string {
  return path.basename(workspacePath);
}

// Resolve once at module load: both symlinked and real temp dir paths
const _tmpDir = tmpdir();
const _tmpDirResolved = (() => {
  try {
    return fs.realpathSync(_tmpDir);
  } catch {
    return _tmpDir;
  }
})();

/**
 * Check if a workspace path points to a temp directory. On Windows only the
 * host temp dir counts (Spec 1658): `/tmp` is a POSIX location.
 */
export function isTempDirectory(workspacePath: string): boolean {
  if (isHostPathUnder(workspacePath, _tmpDir) || isHostPathUnder(workspacePath, _tmpDirResolved)) {
    return true;
  }
  if (isWindows()) {
    return false;
  }
  // POSIX temp roots (macOS /tmp is a symlink to /private/tmp).
  return workspacePath.startsWith('/tmp/') || workspacePath.startsWith('/private/tmp/');
}

// ============================================================================
// Language & MIME Detection
// ============================================================================

/**
 * Get language identifier for syntax highlighting.
 */
export function getLanguageForExt(ext: string): string {
  const langMap: Record<string, string> = {
    js: 'javascript', ts: 'typescript', jsx: 'javascript', tsx: 'typescript',
    py: 'python', sh: 'bash', bash: 'bash', md: 'markdown',
    html: 'markup', css: 'css', json: 'json', yaml: 'yaml', yml: 'yaml',
    rs: 'rust', go: 'go', java: 'java', c: 'c', cpp: 'cpp', h: 'c',
  };
  return langMap[ext] || ext || 'plaintext';
}

/**
 * Get MIME type for a file path (by extension).
 */
export function getMimeTypeForFile(filePath: string): string {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mimeTypes: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    pdf: 'application/pdf', txt: 'text/plain',
  };
  return mimeTypes[ext] || 'application/octet-stream';
}

/**
 * The content policy every workspace file's bytes carry (#2084). A file opened as a document
 * (its address in a tab, a link, a frame) runs no script and loads nothing: an SVG holding a
 * `<script>` would otherwise run in Tower's origin, which reaches every agent's terminal.
 */
export const WORKSPACE_FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * The headers for a response carrying a workspace file's bytes: the type its name gives, its
 * length, `nosniff` so a browser never takes the bytes for another type, and
 * {@link WORKSPACE_FILE_CSP}. Every route that serves a workspace file with a type taken from the
 * file's name sends these, for every type.
 */
export function workspaceFileHeaders(filePath: string, length: number): Record<string, string | number> {
  return {
    'Content-Type': getMimeTypeForFile(filePath),
    'Content-Length': length,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': WORKSPACE_FILE_CSP,
  };
}

// ============================================================================
// Static File Serving
// ============================================================================

/** MIME types for static file serving */
export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

// ============================================================================
// Architect Role Prompt
// ============================================================================

/**
 * Build architect command args with role prompt injected via harness provider.
 * Writes the role to .architect-role.md in the workspace dir and uses the
 * configured harness to determine the correct CLI args and env vars.
 * Returns args and env for the caller to merge into session creation.
 */
export function buildArchitectArgs(
  baseArgs: string[],
  workspacePath: string,
  provider?: HarnessProvider,
  /** Issue #2274: the architect's name, for its own reporter settings file; without it, the shared one. */
  architectName?: string,
  /**
   * Spec 2410 (R4.5): the program the launch runs, whose probe says what Codex takes; without it, the
   * first word of the architect command config holds (what `getArchitectHarness` resolves from).
   */
  program?: string,
): { args: string[]; env: Record<string, string> } {
  const codevDir = path.join(workspacePath, 'codev');
  const bundledRolesDir = path.resolve(import.meta.dirname, '../../../skeleton/roles');
  const config: RoleConfig = { codevDir, bundledRolesDir, workspaceRoot: workspacePath };

  // Launch-boundary fail-closed (Issue #1338): this is the shared launch-injection
  // helper every architect launch funnels through (fresh/reconnect/add-architect/
  // no-Tower `afx architect`). A retired architect harness (e.g. gemini) makes
  // getArchitectHarness throw RetiredHarnessError — that throw IS the intended
  // behavior: a retired architect must not launch, and the error's message is the
  // full retirement explanation. Do NOT catch-and-swallow it here; the launch
  // entry points surface it cleanly (launchInstance → {success:false, error},
  // addArchitect → {success:false, error}, the `afx architect` CLI prints
  // .message). The non-launch liveness predicate is handled separately in
  // siblingRegistrationIsLive.
  //
  // Spec 2178: a launch from the architect's record passes its `provider`, resolved from the
  // record (R5), and current config is not read for it.
  const harness = provider ?? getArchitectHarness(workspacePath);
  // Spec 1595: the lifecycle reporter rides on every launch built here, with or
  // without a role. The resume primary in resolveArchitectLaunch bypasses this
  // funnel and applies it itself.
  const reporter = lifecycleReporterLaunch(
    harness,
    architectIdentity(workspacePath, architectName),
    () => program ?? launchProgram(getResolvedCommands(workspacePath).architect),
  );

  const role = loadRolePrompt(config, 'architect');
  if (!role) return { args: [...baseArgs, ...reporter.args], env: reporter.env };

  const roleFile = path.join(workspacePath, '.architect-role.md');
  fs.writeFileSync(roleFile, role.content);

  const injection = harness.buildRoleInjection(role.content, roleFile);

  return {
    args: [...baseArgs, ...injection.args, ...reporter.args],
    env: { ...injection.env, ...reporter.env },
  };
}

/** Spec 2410: the program an architect's launch from its record runs; undefined without a record. */
function programOf(launch: ArchitectLaunchSpec | undefined): string | undefined {
  return launch === undefined ? undefined : launchProgram(launch.record.command);
}

/** Issue #2274: the reporter identity of architect `name` of `workspacePath`, when its name is known. */
function architectIdentity(workspacePath: string, name: string | undefined): ReporterIdentity | undefined {
  return name === undefined ? undefined : { kind: 'architect', workspacePath, name };
}

/**
 * Spec 1595: the reporter's argv and env for an architect launch, empty when the harness has none.
 * `program` (Spec 2410) is asked only for a harness whose reporter depends on it (Codex's); the
 * resume and copy launches below are for a harness with sessions, which Codex's is not, and pass none.
 */
function lifecycleReporterLaunch(
  harness: HarnessProvider,
  identity: ReporterIdentity | undefined,
  program: () => string = () => '',
): { args: string[]; env: Record<string, string> } {
  const injection = resolveReporterInjection(harness, identity, harness.buildHookDeclarationInjection === undefined ? '' : program());
  if (!injection) return { args: [], env: {} };
  return { args: injection.args, env: injection.env };
}

/**
 * Issue #1145: true when the stored session may be resumed. Harnesses that
 * expose `session.verifyOwnership` get the final say; ones that don't are
 * trusted (their stored ids are minted by us and have no on-disk store to
 * cross-check). A throwing check counts as "not ours".
 */
function sessionIsOwned(
  harness: HarnessProvider,
  sessionId: string,
  workspacePath: string,
  homeDir?: string,
): boolean {
  const verify = harness.session?.verifyOwnership;
  if (!verify) return true;
  try {
    return verify(sessionId, workspacePath, { homeDir });
  } catch {
    return false;
  }
}

/**
 * Snapshot every running process's command line (argv joined). Used to detect a
 * live holder of a conversation session id (Issue #1224). `ps -A -o args=` is
 * accepted by both BSD (macOS) and coreutils (Linux) `ps`; the empty header
 * (`args=`) yields one command line per line. A missing/failing `ps` throws,
 * which the caller treats as "could not determine" (see `sessionHasLiveHolder`).
 */
function listProcessCommandLines(): string[] {
  // windows-console: posix-only (sessionHasLiveHolder never reaches this on Windows)
  const out = execFileSync('ps', ['-ww', '-A', '-o', 'args='], {
    encoding: 'utf-8',
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return out.split('\n').filter((line) => line.trim() !== '');
}

/**
 * Issue #1224: true when some live process is already running with `sessionId`
 * as a session-flag argument — a claude child (`--session-id <id>` / `--resume
 * <id>`, incl. the `=`-joined forms) OR a shellper parent whose JSON config
 * carries it (`"--session-id","<id>"`). The shellper-parent form matters because
 * a crash-looping remnant's claude child is dead most of the time; the parent's
 * argv is the durable evidence. Resuming a held id bakes `claude --resume <id>`,
 * which dies instantly with "Session ID is already in use" and crash-loops the
 * shellper forever.
 *
 * The match is anchored to the launch flags (see `sessionIdNeedles`) rather than
 * a bare substring: a session id is short in tests and could otherwise coincide
 * with an unrelated path in the process table.
 *
 * This is the simple boolean guard used on the restart-bake path (mint fresh on
 * any holder). The richer own-vs-foreign classification and mint-or-reclaim
 * policy lives in `architect-session-holder.ts` and is wired into the
 * add-architect / launch paths.
 *
 * On any scan failure (`ps` unavailable/timeout) it returns `false`: this guard
 * is purely additive — it diverts to fresh ONLY on positive evidence of a live
 * holder, and never makes an un-held resume worse than today's behavior. The
 * `list` seam exists for tests.
 *
 * Windows has no `ps` that prints native command lines (Git's MSYS `ps` does
 * not), and running one from console-less Tower flashes a window (Issue #1919),
 * so with no `list` given it answers "could not determine" (`false`). Every
 * production caller passes its own detector: the main-launch and add-architect
 * paths use the census-backed reconcile in `architect-session-holder.ts`, and
 * the restart-bake path opts out of the check entirely.
 */
export function sessionHasLiveHolder(
  sessionId: string,
  opts?: { list?: () => string[] },
): boolean {
  if (!opts?.list && isWindows()) return false;
  const list = opts?.list ?? listProcessCommandLines;
  try {
    return list().some((cmdline) => cmdlineHoldsSession(cmdline, sessionId));
  } catch {
    return false;
  }
}

/**
 * Issue #1150: decide whether a persisted sibling architect row still deserves
 * a respawn, absent any live-terminal evidence (the caller checks
 * `terminal_sessions` first; this covers the session-artifact half).
 *
 * A row is live when:
 *   1. The harness has no `session` capability (Codex/Gemini): such rows can
 *      never carry resumable-session evidence, and their respawn is always a
 *      fresh spawn, so pruning them would break Spec 786 stop/start
 *      persistence while preventing nothing (no conversation can resurrect).
 *   2. The row's stored session id passes the harness ownership check
 *      (`sessionIsOwned`, which also trusts harnesses lacking
 *      `verifyOwnership`: never prune without positive evidence of staleness).
 *
 * A session-capable harness row with no stored id, or an id whose session
 * artifact is gone, is a dead registration: the reconcile loop prunes it
 * instead of resurrecting a removed architect (the #1150 bug class).
 *
 * Issue #1338: a retired architect harness (e.g. gemini) makes getArchitectHarness
 * throw. This is a Tower-side liveness predicate, NOT a launch, so it must not let
 * that throw escape — an uncaught throw here aborts the whole sibling-reconcile
 * pass (tower-instances.ts) for every architect in the workspace. Catch the
 * retirement and return `true`: NOT because the registration can launch (it cannot;
 * addArchitect fails closed on the same retirement), but because returning `false`
 * makes the reconcile loop DELETE the user's sibling row (setArchitectByName null),
 * destroying a registration they can still repair (fix the harness, or wire a custom
 * "gemini"). Returning `true` routes to addArchitect, which fails closed with the
 * retirement message and leaves the row intact — same launch safety, non-destructive
 * to user config. Any other error is a real fault and is rethrown unchanged.
 */
export function siblingRegistrationIsLive(
  workspacePath: string,
  sessionId: string | null,
  opts?: {
    homeDir?: string;
    log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
    /**
     * Spec 2178 (R5): the sibling's own launch, from its record. Its liveness is judged by its
     * recorded harness, never the workspace's: an agy sibling (a custom harness, no session) is
     * live without a conversation id, so it is kept, not pruned.
     */
    launch?: ArchitectLaunchSpec;
  },
): boolean {
  let harness: HarnessProvider;
  try {
    harness = opts?.launch ? opts.launch.provider : getArchitectHarness(workspacePath);
  } catch (err) {
    if (err instanceof RetiredHarnessError) {
      // Don't prune: returning `true` keeps the user's sibling row so a later
      // harness fix can revive it. The reconcile loop then calls addArchitect,
      // which fails closed on the same retirement (no partial state created) and
      // logs that failure itself — so this INFO explains why the retired row is
      // KEPT rather than pruned. Callers that pass no `log` still get `true`.
      opts?.log?.(
        'INFO',
        `Sibling architect registration under '${workspacePath}' selects a retired harness; keeping the row (addArchitect fails closed) rather than pruning it, so it survives a harness fix (${err.message.split('\n')[0]})`,
      );
      return true;
    }
    throw err;
  }
  if (!harness.session) return true;
  if (!sessionId) return false;
  return sessionIsOwned(harness, sessionId, workspacePath, opts?.homeDir);
}

/**
 * Issue #832: resolve the args/env to launch (or revive) an architect, choosing
 * between resuming its persisted conversation and starting a fresh one. The
 * session mechanics are agent-neutral — they come from the resolved harness's
 * `session` capability, so no agent-specific flags appear here.
 *
 * Decision order:
 *   1. Harness has no `session` capability (e.g. Codex/Gemini today) → plain fresh
 *      spawn, `sessionId: null` (nothing to resume next time).
 *   2. `storedSessionId` present AND the harness confirms the session on disk
 *      belongs to this workspace (Issue #1145: harnesses without a
 *      `verifyOwnership` capability are trusted as-is) → resume it (no role
 *      injection — the saved conversation already holds the role/system
 *      prompt); echo the same id back.
 *   3. Else fresh → generate a new id, pin the session to it (with role injection),
 *      and return it for the caller to persist. A stored id that fails
 *      ownership verification (its jsonl no longer exists) lands here, and
 *      the fresh id the caller persists replaces it.
 *
 * The returned `sessionId` is the value the caller writes onto the architect row,
 * so the column is populated correctly on every spawn.
 *
 * Issue #1149: the resume branch also returns `fallback`, the precomputed
 * fresh-launch variant (role injection + newly minted pinned id). Callers hand
 * it to the shellper layer as the crash-loop escape: the #1145 ownership check
 * above validates existence at bake time only, so a session whose jsonl
 * vanishes after the bake (Claude's transcript GC) or is corrupt (existence
 * passes, resume fails) still fast-fails at runtime; the fallback is what the
 * restart loop degrades to. It cannot be "args minus the resume flag" because
 * the resume branch skips role injection.
 */
export interface ArchitectLaunchFallback {
  args: string[];
  env: Record<string, string>;
  sessionId: string;
}

/** Issue #1149's emergency hatch: `CODEV_SKIP_RESUME=1` forces every architect launch fresh. */
export type { SessionHolder };

/** Issue #2275: where an architect's stored conversation went on, and whether a live process holds it there. */
export interface ArchitectChain {
  end: string;
  holder: SessionHolder;
}

/** One reader for every restart, remembering each record's head as the view's does. */
const architectLineage = new SessionLineage();

/** The project folders an architect of `workspacePath` has its records in. */
function architectProjectDirs(workspacePath: string, homeDir: string | undefined): string[] {
  const projects = path.join(homeDir ?? homedir(), '.claude', 'projects');
  return claudeProjectDirNames(workspacePath).map(dir => path.join(projects, dir));
}

/**
 * Issue #2275: the end of the chain of records derived from the architect's stored session (see
 * `SessionLineage`): where its conversation went when Claude Code moved it on, as its background daemon
 * does. Read in the workspace's project folders under the home the #1145 ownership check reads, never
 * entering a session a sibling architect's row names. At a fork it is the record before it, logged.
 * A failed read keeps `sessionId`, logged: a chain read in part could stop anywhere.
 */
export function architectConversationEnd(
  workspacePath: string,
  name: string,
  sessionId: string,
  opts?: {
    homeDir?: string;
    log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
    /** Test seam: the sessions sibling architects' rows name. */
    siblings?: () => string[];
  },
): string {
  try {
    const dirs = architectProjectDirs(workspacePath, opts?.homeDir);
    let followed = architectLineage.follow(dirs, sessionId);
    // Siblings' rows are read only when the conversation went on (the walk again is from remembered heads).
    if (followed.end !== sessionId || followed.fork) {
      const siblings = opts?.siblings
        ? opts.siblings()
        : getArchitects(workspacePath).filter(row => row.name !== name && row.sessionId).map(row => row.sessionId as string);
      followed = architectLineage.follow(dirs, sessionId, new Set(siblings.filter(id => id !== sessionId)));
    }
    if (followed.fork) {
      opts?.log?.('INFO', `Architect '${name}': its conversation went on in ${followed.fork.children.length} records from session ${followed.fork.at.slice(0, 8)}…; not choosing between them, it resumes from session ${followed.fork.at.slice(0, 8)}… in ${workspacePath}`);
    }
    return followed.end;
  } catch (err) {
    opts?.log?.('WARN', `Architect '${name}': could not read where its conversation went on from session ${sessionId.slice(0, 8)}… (${err instanceof Error ? err.message : err}); resuming that session in ${workspacePath}`);
    return sessionId;
  }
}

/**
 * Issue #2314: the warning for a launch that resumes session `resumedFrom` although something was said
 * later in a record derived from it, or that could not tell; undefined when it resumes the latest. Read
 * from the records alone, whatever the launch decided and why, so no reason to resume an older record
 * stays silent. The caller logs it and puts it in the launch notice.
 */
export function olderResumeWarning(
  workspacePath: string,
  name: string,
  resumedFrom: string,
  opts?: { homeDir?: string },
): string | undefined {
  const resumed = `${resumedFrom.slice(0, 8)}…`;
  let later: ReturnType<SessionLineage['laterDerived']>;
  try {
    later = architectLineage.laterDerived(architectProjectDirs(workspacePath, opts?.homeDir), resumedFrom);
  } catch (err) {
    return `WARNING: architect '${name}' resumes session ${resumed}, and Codev could not read whether its conversation went on in another record (${err instanceof Error ? err.message : err}). What was said there, if it did, is missing from this one.`;
  }
  if (!later) return undefined;
  let owner: string | undefined;
  try {
    owner = getArchitects(workspacePath).find(row => row.name !== name && row.sessionId === later.id)?.name;
  } catch { /* rows unreadable: the rule is given in general */ }
  const why = owner
    ? `Architect '${owner}' has that record, so it is not followed.`
    : 'Codev follows a conversation only where exactly one later record goes on from it and no other agent has that record.';
  const time = (ms: number): string => (Number.isFinite(ms) ? `was last spoken in at ${new Date(ms).toISOString()}` : 'was never spoken in');
  return `WARNING: architect '${name}' resumes an older record of its conversation. Session ${resumed} ${time(later.fromSaid)}; session ${later.id}, derived from it, ${time(later.said)}, and what was said there is missing from this one. ${why} To read the later one: claude --resume ${later.id} --fork-session`;
}

/** POSIX: every process's pid, parent and command line, read synchronously. Throws when `ps` fails. */
function listProcessParents(): ProcessEntry[] {
  // windows-console: posix-only (sessionHolderNow never reaches this on Windows)
  const out = execFileSync('ps', ['-ww', '-A', '-o', 'pid=,ppid=,args='], {
    encoding: 'utf-8',
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const entries: ProcessEntry[] = [];
  for (const line of out.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (match) entries.push({ pid: Number(match[1]), ppid: Number(match[2]), cmdline: match[3] });
  }
  return entries;
}

/**
 * Issue #2274/#2275: where the holders of `sessionId` stand now (`SessionHolder`), read synchronously for
 * the crash relaunch: this architect's own terminal is left out, since its child just exited. Windows
 * has no synchronous read of command lines (see `sessionHasLiveHolder`), and a failed read tells
 * nothing: both are 'unknown'.
 */
export function sessionHolderNow(
  sessionId: string,
  own: { workspacePath: string; architectName: string },
  opts?: { list?: () => ProcessEntry[]; agents?: () => ReturnType<typeof readAgentRoots> },
): SessionHolder {
  if (!opts?.list && isWindows()) return 'unknown';
  try {
    const entries = (opts?.list ?? listProcessParents)();
    const agents = (opts?.agents ?? (() => readAgentRoots(own)))();
    return placeSessionHolders({ sessionId, entries, agents, skip: new Set([process.pid]), windows: false });
  } catch {
    return 'unknown';
  }
}

/**
 * Issue #2275: for a launch that can wait (a workspace's start, a sibling's respawn): where the stored
 * session's conversation went on, and where any process holding it there stands, read from the process
 * census on every platform (a census or terminal table that cannot be read is 'unknown'). Undefined
 * when it did not go on.
 */
export async function resolveArchitectChain(
  workspacePath: string,
  name: string,
  storedSessionId: string,
  opts?: {
    homeDir?: string;
    log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
    /** Test seam: the holder check. */
    holderOf?: (sessionId: string) => Promise<SessionHolder>;
  },
): Promise<ArchitectChain | undefined> {
  // A launch that resumes nothing (Issue #1149's hatch) has no use for the chain or its census.
  if (skipResumeRequested()) return undefined;
  const end = architectConversationEnd(workspacePath, name, storedSessionId, { homeDir: opts?.homeDir, log: opts?.log });
  if (end === storedSessionId) return undefined;
  const holderOf = opts?.holderOf ?? (async (sessionId: string): Promise<SessionHolder> => {
    try {
      const entries = await listProcessEntries({ fresh: true });
      return placeSessionHolders({ sessionId, entries, agents: readAgentRoots(), skip: new Set([process.pid]) });
    } catch {
      return 'unknown';
    }
  });
  return { end, holder: await holderOf(end) };
}

/** A launch that resumes session `from` as a copy under a new id (`forkResumeArgs`); null when the harness cannot. */
function sessionCopyLaunch(
  harness: HarnessProvider,
  session: NonNullable<HarnessProvider['session']>,
  baseArgs: string[],
  identity: ReporterIdentity | undefined,
  from: string,
): { args: string[]; env: Record<string, string>; sessionId: string } | null {
  if (!session.forkResumeArgs) return null;
  const sessionId = crypto.randomUUID();
  const reporter = lifecycleReporterLaunch(harness, identity);
  return { args: [...baseArgs, ...session.forkResumeArgs(from, sessionId), ...reporter.args], env: reporter.env, sessionId };
}

/**
 * Issue #2275: the launch that brings an architect back in its conversation where it went on
 * (`chain.end`), in its own process. A session no process holds is resumed. One a process outside
 * every agent holds, or may hold (not known), is resumed as a copy under a new id, since resuming a
 * held session collides; the holder keeps its session. Null when another agent's process holds it (the
 * conversation is not followed there), or when the harness cannot copy: the caller launches as before.
 * `notice` says what happened, for a person.
 */
function movedConversationLaunch(
  harness: HarnessProvider,
  session: NonNullable<HarnessProvider['session']>,
  baseArgs: string[],
  workspacePath: string,
  name: string,
  storedSessionId: string,
  chain: ArchitectChain,
): { args: string[]; env: Record<string, string>; sessionId: string; notice: string } | null {
  const end = chain.end.slice(0, 8);
  const identity = architectIdentity(workspacePath, name);
  if (chain.holder === 'free') {
    return {
      ...architectResumeLaunch(harness, session, baseArgs, chain.end, identity),
      sessionId: chain.end,
      notice: `Architect '${name}': its conversation had moved on from session ${storedSessionId.slice(0, 8)}… to session ${end}…; resuming it there.`,
    };
  }
  if (chain.holder === 'agent') return null;
  const copy = sessionCopyLaunch(harness, session, baseArgs, identity, chain.end);
  if (!copy) return null;
  const holder = chain.holder === 'outside'
    ? `another process still holds that session (such as Claude Code's background daemon). That process stays alive on session ${end}…, idle; Codev does not stop it or touch it.`
    : `Codev cannot tell whether another process still holds that session (such as Claude Code's background daemon). If one does, it stays alive on session ${end}…, idle; Codev does not stop it or touch it.`;
  return {
    ...copy,
    notice: `Architect '${name}': its conversation had moved on to session ${end}…. It continues in this architect's own terminal as a new session ${copy.sessionId.slice(0, 8)}…, with its history; ${holder}`,
  };
}

/**
 * Issue #2274: the launch for an architect whose own session a process outside every agent Tower
 * launched holds (Claude Code's background daemon took the conversation on): the conversation, resumed
 * as a copy under a new id, so it collides with nothing and keeps its history. This narrows #1224's
 * rule (a foreign holder means a fresh conversation), which came from two architects on one session
 * and the crash loops that followed: a copy collides with nothing either. Another agent's holder still
 * gets a fresh conversation. Null when the harness cannot copy.
 */
function heldConversationLaunch(
  harness: HarnessProvider,
  session: NonNullable<HarnessProvider['session']>,
  baseArgs: string[],
  workspacePath: string,
  name: string,
  sessionId: string,
): { args: string[]; env: Record<string, string>; sessionId: string; notice: string } | null {
  const copy = sessionCopyLaunch(harness, session, baseArgs, architectIdentity(workspacePath, name), sessionId);
  if (!copy) return null;
  const held = sessionId.slice(0, 8);
  return {
    ...copy,
    notice: `Architect '${name}': its session ${held}… is held by another process (such as Claude Code's background daemon). It continues in this architect's own terminal as a new session ${copy.sessionId.slice(0, 8)}…, with its history; that process stays alive on session ${held}…, idle; Codev does not stop it or touch it.`,
  };
}

function skipResumeRequested(): boolean {
  return process.env['CODEV_SKIP_RESUME'] === '1';
}

export function resolveArchitectLaunch(opts: {
  workspacePath: string;
  name: string;
  baseArgs: string[];
  storedSessionId?: string | null;
  /** Test seam: pins the home dir the ownership check resolves the session store under. */
  homeDir?: string;
  /**
   * Issue #1224 test seam: override the live-holder detector. Defaults to
   * scanning the real process table via `sessionHasLiveHolder`.
   */
  hasLiveHolder?: (sessionId: string) => boolean;
  /** Optional logger, so the divert-to-fresh decision (Issue #1224) is diagnosable. */
  log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
  /** Spec 2178 (R5): the architect's launch from its record; without it, current config is read as before. */
  launch?: ArchitectLaunchSpec;
  /**
   * Issue #2275: where the stored session's conversation went on (`resolveArchitectChain`). When its end
   * is another session of this workspace, that is what is resumed (see `movedConversationLaunch`).
   */
  chain?: ArchitectChain;
  /**
   * Issue #2274: where the stored session's live holder stands (`reconcileArchitectSessionHolder`'s
   * `foreignPlace`). 'outside' resumes it as a copy (`heldConversationLaunch`); otherwise a holder
   * means a fresh conversation, as before.
   */
  holderPlace?: Exclude<SessionHolder, 'free'>;
}): {
  args: string[];
  env: Record<string, string>;
  sessionId: string | null;
  resumed: boolean;
  fallback?: ArchitectLaunchFallback;
  /** Issue #2275: what the launch did with a conversation that had moved on, for a person. */
  notice?: string;
  /** Issue #2314: the session whose record is resumed, as it is or as a copy (see `olderResumeWarning`). */
  resumedFrom?: string;
} {
  const { workspacePath, baseArgs, storedSessionId, homeDir } = opts;
  const hasLiveHolder = opts.hasLiveHolder ?? sessionHasLiveHolder;
  const harness = opts.launch ? opts.launch.provider : getArchitectHarness(workspacePath);

  // 1. No resumable-session support → plain fresh, nothing to persist.
  if (!harness.session) {
    return { ...buildArchitectArgs(baseArgs, workspacePath, harness, opts.name, programOf(opts.launch)), sessionId: null, resumed: false };
  }

  // Issue #1149: emergency escape hatch. When the stored id passes the
  // existence check but is unresumable in practice (corrupted transcript),
  // restarting Tower with CODEV_SKIP_RESUME=1 forces every architect to a
  // fresh launch without waiting for the automatic crash-loop fallback.
  const skipResume = skipResumeRequested();

  // 2. Resume the persisted conversation (role injection skipped) — but only
  // when the session still exists on disk for this workspace (Issue #1145: a
  // stored id can outlive its jsonl) AND no live process is currently holding
  // it (Issue #1224). A held id — a stale pre-restart shellper's claude child or
  // an unrelated foreground claude — makes `claude --resume <id>` die with
  // "Session ID is already in use" and crash-loop the shellper forever; the
  // #1145 existence check can't catch it, because a held session's jsonl exists
  // precisely because the holder is writing it. Either failure mints fresh.
  const canResume = !skipResume && storedSessionId
    && sessionIsOwned(harness, storedSessionId, workspacePath, homeDir);
  // Issue #2275: the conversation went on in a session derived from the stored one. Its holder, if any,
  // is not this architect's: the stored session's holder check below does not concern it.
  const chain = opts.chain;
  if (canResume && chain && chain.end !== storedSessionId && sessionIsOwned(harness, chain.end, workspacePath, homeDir)) {
    const moved = movedConversationLaunch(harness, harness.session, baseArgs, workspacePath, opts.name, storedSessionId!, chain);
    if (moved) {
      opts.log?.('INFO', `${moved.notice} (${workspacePath})`);
      const fallbackSessionId = crypto.randomUUID();
      const fresh = buildArchitectArgs([...baseArgs, ...harness.session.newSessionArgs(fallbackSessionId)], workspacePath, harness, opts.name);
      return {
        args: moved.args,
        env: moved.env,
        sessionId: moved.sessionId,
        resumed: true,
        fallback: { args: fresh.args, env: fresh.env, sessionId: fallbackSessionId },
        notice: moved.notice,
        resumedFrom: chain.end,
      };
    }
  }
  if (canResume && hasLiveHolder(storedSessionId!)) {
    const held = opts.holderPlace === 'outside'
      ? heldConversationLaunch(harness, harness.session, baseArgs, workspacePath, opts.name, storedSessionId!)
      : null;
    if (held) {
      opts.log?.('INFO', `${held.notice} (${workspacePath})`);
      const fallbackSessionId = crypto.randomUUID();
      const fresh = buildArchitectArgs([...baseArgs, ...harness.session.newSessionArgs(fallbackSessionId)], workspacePath, harness, opts.name);
      return {
        args: held.args,
        env: held.env,
        sessionId: held.sessionId,
        resumed: true,
        fallback: { args: fresh.args, env: fresh.env, sessionId: fallbackSessionId },
        notice: held.notice,
        resumedFrom: storedSessionId!,
      };
    }
    opts.log?.('WARN', `Architect '${opts.name}' stored session ${storedSessionId!.slice(0, 8)}… is held by a live process; minting a fresh session to avoid a collision crash loop in ${workspacePath}`);
  } else if (canResume) {
    const fallbackSessionId = crypto.randomUUID();
    const fresh = buildArchitectArgs(
      [...baseArgs, ...harness.session.newSessionArgs(fallbackSessionId)],
      workspacePath,
      harness,
      opts.name,
    );
    return {
      ...architectResumeLaunch(harness, harness.session, baseArgs, storedSessionId, architectIdentity(workspacePath, opts.name)),
      sessionId: storedSessionId,
      resumed: true,
      fallback: { args: fresh.args, env: fresh.env, sessionId: fallbackSessionId },
      resumedFrom: storedSessionId,
    };
  }

  // 3. Fresh: mint an id, pin the session to it, persist it via the returned id.
  const sessionId = crypto.randomUUID();
  const built = buildArchitectArgs([...baseArgs, ...harness.session.newSessionArgs(sessionId)], workspacePath, harness, opts.name);
  return { ...built, sessionId, resumed: false };
}

/**
 * The args and env that resume conversation `sessionId`, for both the launch-time
 * resume above and the #2066 crash relaunch. No role injection: the conversation
 * already holds the role. Spec 1595's reporter is applied here, since this
 * bypasses `buildArchitectArgs`.
 */
function architectResumeLaunch(
  harness: HarnessProvider,
  session: NonNullable<HarnessProvider['session']>,
  baseArgs: string[],
  sessionId: string,
  identity?: ReporterIdentity,
): { args: string[]; env: Record<string, string> } {
  const reporter = lifecycleReporterLaunch(harness, identity);
  return { args: [...baseArgs, ...session.resumeArgs(sessionId), ...reporter.args], env: reporter.env };
}

/**
 * Issue #832: resolve launch args for an architect being auto-restarted by its
 * shellper (claude crash / reconnect). Reads the architect's stored conversation
 * `session_id` from its state.db row and hands it to `resolveArchitectLaunch`, so an
 * in-process crash revives the SAME conversation (the silent-context-loss path)
 * instead of spawning fresh. A legacy row with no stored id resolves to a fresh
 * session (then self-heals on its next cold revival via the spawn-path persist).
 *
 * Unlike the cold-spawn `main` path, there is **no** jsonl-discovery fallback here —
 * the restart sites rely solely on the stored id (matching #830, which never resumed
 * at restart). Both shellper restart-bake sites in `tower-terminals.ts` call this so
 * the read→resolve wiring lives in one tested place. Returns `resolveArchitectLaunch`'s
 * result plus the `storedSessionId` the caller uses for the "Resuming…" log line.
 *
 * Issue #2275: no chain is followed here. A bake decides args for a later exit and records nothing,
 * so a copy it named would be a session never written; the crash relaunch follows the chain at each
 * failing exit, where it records the session it launches.
 */
export function resolveArchitectRestart(
  workspacePath: string,
  architectName: string,
  baseArgs: string[],
  opts?: {
    homeDir?: string;
    log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
    /** Spec 2178 (R5): the architect's launch from its record. */
    launch?: ArchitectLaunchSpec;
  },
): {
  args: string[];
  env: Record<string, string>;
  sessionId: string | null;
  resumed: boolean;
  storedSessionId: string | null;
  fallback?: ArchitectLaunchFallback;
} {
  const storedSessionId = getArchitectByName(workspacePath, architectName)?.sessionId ?? null;
  const resolved = resolveArchitectLaunch({
    workspacePath, name: architectName, baseArgs, storedSessionId, homeDir: opts?.homeDir, log: opts?.log,
    ...(opts?.launch ? { launch: opts.launch } : {}),
    // Issue #1224: never run the live-holder check on the restart-bake path. The
    // holder of this session at bake time is THIS shellper's own child (its argv
    // carries --resume <id>), so a self-detection would bake fresh restart args
    // on every healthy reconnect and lose conversation continuity on the next
    // child crash. Collision-avoidance for a genuinely-held id belongs at the
    // add-architect / main-launch reconcile layer (mint-or-reclaim), and the
    // #1149 crash-loop fallback is the runtime backstop if a baked resume does
    // collide. So resume when owned; do not holder-check here.
    hasLiveHolder: () => false,
  });
  return { ...resolved, storedSessionId };
}

/**
 * Issue #1149: build the crash-loop fallback handed to the shellper layer when
 * an architect launch resumes a stored conversation. If the resumed session
 * fast-fails (the SessionManager detector), the restart loop swaps to this
 * fresh launch and `onApply` repairs the architect row so future bakes resume
 * the replacement conversation instead of relearning the unresumable id.
 *
 * The minted id is persisted rather than NULL: a NULL id would trip #1150's
 * dead-registration pruning for siblings, and #1145's ownership check already
 * defuses a minted id whose jsonl never materializes (next bake degrades to a
 * fresh spawn with zero crash cycles).
 */
export function buildArchitectCrashLoopFallback(opts: {
  workspacePath: string;
  architectName: string;
  storedSessionId: string;
  fallback: ArchitectLaunchFallback;
  baseEnv: Record<string, string>;
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
}): CrashLoopFallback {
  const { workspacePath, architectName, storedSessionId, fallback, baseEnv, log } = opts;
  return {
    args: fallback.args,
    env: { ...baseEnv, ...fallback.env },
    onApply: () => {
      log('WARN', `Architect '${architectName}' resume session ${storedSessionId.slice(0, 8)}… unrecoverable; falling back to a fresh session in ${workspacePath}`);
      try {
        setArchitectSessionId(workspacePath, architectName, fallback.sessionId);
      } catch (err) {
        log('WARN', `Failed to persist replacement session id for architect '${architectName}': ${err instanceof Error ? err.message : err}`);
      }
    },
  };
}

/**
 * Issue #1264: the fresh-launch factory a shellper session uses to rerun the
 * architect's harness after a *clean* exit (double Ctrl-C, `/quit`, `exit`).
 *
 * A clean exit means the user deliberately left that conversation, so the
 * rerun must NOT carry `--resume`: it mints a brand-new conversation, with the
 * role re-injected (which the resume path deliberately skips, since a resumed
 * transcript already contains it).
 *
 * The new id is **persisted to the architect row**, so it becomes the identity
 * a later crash recovers. Without that, an unnatural exit after a clean rerun
 * would resume the conversation the user just walked away from. A persist
 * failure is logged and tolerated rather than fatal — the launch itself is
 * still correct, and the next cold start self-heals.
 *
 * Called once per clean exit (never memoized): each rerun is a genuinely new
 * conversation and needs its own id.
 */
export function buildArchitectFreshLaunch(opts: {
  workspacePath: string;
  architectName: string;
  baseArgs: string[];
  baseEnv: Record<string, string>;
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
  /**
   * Spec 2178 (R5): the architect's launch from its record, captured when the session is built.
   * Each rerun runs that record; only a custom harness's block is looked up again, and a block that
   * is gone stops the rerun rather than running another harness.
   */
  launch?: ArchitectLaunchSpec;
}): FreshLaunch {
  const { workspacePath, architectName, baseArgs, baseEnv, log, launch } = opts;
  return {
    next: () => {
      let harness: HarnessProvider;
      try {
        harness = launch ? launch.currentProvider() : getArchitectHarness(workspacePath);
      } catch (err) {
        if (err instanceof LaunchHarnessGoneError) {
          log('WARN', `Architect '${architectName}' not relaunched on clean exit in ${workspacePath}: ${err.message}`);
          return { stop: true, reason: err.message };
        }
        // Issue #1338: the architect's configured harness was retired AFTER this
        // session launched (a custom `gemini` harness removed, or a config edit
        // before this clean exit). Two hazards, both handled by failing closed:
        //   1. SessionManager invokes next() with no try/catch (session-manager.ts),
        //      so a raw throw here becomes an uncaught Tower exception.
        //   2. next() can only change the args/env — the launch `command` is
        //      retained by SessionManager. The retained command may itself be the
        //      retired binary (a custom `gemini` command), so returning baseArgs
        //      would still relaunch it (fail-open).
        // Signal STOP: SessionManager ends the session and surfaces the retirement
        // in the pane instead of respawning. Non-retirement errors are real faults,
        // rethrown.
        if (err instanceof RetiredHarnessError) {
          log('WARN', `Architect '${architectName}' harness is retired; not relaunching on clean exit in ${workspacePath}: ${err.message}`);
          return { stop: true };
        }
        throw err;
      }
      // No resumable-session concept for this harness: there is no recovery to
      // disable, so a plain rebuild of the launch args is already "fresh".
      if (!harness.session) {
        const built = buildArchitectArgs(baseArgs, workspacePath, harness, architectName, programOf(launch));
        return { args: built.args, env: { ...baseEnv, ...built.env } };
      }
      const sessionId = crypto.randomUUID();
      const built = buildArchitectArgs(
        [...baseArgs, ...harness.session.newSessionArgs(sessionId)],
        workspacePath,
        harness,
        architectName,
      );
      try {
        setArchitectSessionId(workspacePath, architectName, sessionId);
      } catch (err) {
        log('WARN', `Failed to persist fresh session id for architect '${architectName}': ${err instanceof Error ? err.message : err}`);
      }
      log('INFO', `Architect '${architectName}' exited cleanly; rerunning with a fresh session ${sessionId.slice(0, 8)}… in ${workspacePath}`);
      return { args: built.args, env: { ...baseEnv, ...built.env } };
    },
  };
}

/**
 * Issue #2066: the relaunch factory a shellper session asks on every *failing*
 * exit (a crash or a kill) of an architect's harness.
 *
 * A launch that pins a new conversation (`--session-id <id>`) cannot be replayed
 * once that conversation has a message: Claude refuses the id as already in use,
 * and the restart loop spends its whole budget on the refusal. So each failing
 * exit resumes the architect's conversation when the harness confirms it exists
 * (the #1145 ownership check `resolveArchitectLaunch` uses), and otherwise keeps
 * the current args: a pinned id with no conversation yet is still accepted.
 *
 * The conversation is the one on the architect row, read at each exit rather
 * than fixed at launch: the #1264 clean-exit rerun and the #1149 crash-loop
 * fallback persist the id they start there, so the row names the conversation
 * the harness is running. A failed read is logged and keeps the current args.
 *
 * No #1224 live-holder check, deliberately, as in `resolveArchitectRestart`: the
 * holder of this conversation was the child that just exited. Issue #2274: except one, read with this
 * architect's own terminal left out: a session a process outside every agent holds (Claude Code's
 * background daemon) is resumed as a copy (`heldConversationLaunch`) and the row takes the copy. Any
 * other reading resumes it as before.
 *
 * Spec 2104 S1 (#2102): the relaunch is held back while the architect's harness reports
 * signed out (the sign-in gate's last reading), and runs once it signs in. A harness that cannot
 * be resolved, a command that names no harness Codev knows, or a reading that is not signed out,
 * relaunches as before.
 *
 * Spec 2178 (R5): with `launch`, the architect's record captured when the session is built, the
 * harness is the recorded one, for both the relaunch and the sign-in check. Its custom block is
 * looked up again at each exit; a block that is gone, or a retired harness, stops the relaunch
 * rather than running the recorded command on another harness.
 */
export function buildArchitectCrashRelaunch(opts: {
  workspacePath: string;
  architectName: string;
  baseArgs: string[];
  baseEnv: Record<string, string>;
  /** Test seam: pins the home dir the ownership check resolves the session store under. */
  homeDir?: string;
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
  /** Spec 2178 (R5): the architect's launch from its record. */
  launch?: ArchitectLaunchSpec;
  /** Issue #2275 test seams: the chain's end, and where a process holding a session stands. */
  chainEnd?: (sessionId: string) => string;
  holderOf?: (sessionId: string) => SessionHolder;
}): CrashRelaunch {
  const { workspacePath, architectName, baseArgs, baseEnv, homeDir, log, launch } = opts;
  const chainEnd = opts.chainEnd ?? (sessionId => architectConversationEnd(workspacePath, architectName, sessionId, { homeDir, log }));
  const holderOf = opts.holderOf ?? (sessionId => sessionHolderNow(sessionId, { workspacePath, architectName }));
  const warnIfOlder = (resumedFrom: string): void => {
    const warning = olderResumeWarning(workspacePath, architectName, resumedFrom, { homeDir });
    if (warning) log('WARN', `${warning} (after a failing exit in ${workspacePath})`);
  };
  /** The launch taken in place of the plain resume: the row takes its session, and it is logged. */
  const relaunchAs = (taken: { args: string[]; env: Record<string, string>; sessionId: string; notice: string }, resumedFrom: string) => {
    try {
      setArchitectSessionId(workspacePath, architectName, taken.sessionId);
    } catch (err) {
      log('WARN', `Failed to record session ${taken.sessionId.slice(0, 8)}… on architect '${architectName}': ${err instanceof Error ? err.message : err}`);
    }
    log('INFO', `${taken.notice} (after a failing exit in ${workspacePath})`);
    warnIfOlder(resumedFrom);
    return { args: taken.args, env: { ...baseEnv, ...taken.env } };
  };
  return {
    next: () => {
      let harness: HarnessProvider;
      let sessionId: string | null;
      try {
        harness = launch ? launch.currentProvider() : getArchitectHarness(workspacePath);
        sessionId = getArchitectByName(workspacePath, architectName)?.sessionId ?? null;
      } catch (err) {
        if (launch && (err instanceof LaunchHarnessGoneError || err instanceof RetiredHarnessError)) {
          const why = err.message.split('\n')[0];
          log('WARN', `Architect '${architectName}' not relaunched after a failing exit in ${workspacePath}: ${why}`);
          return { stop: true, reason: `Not relaunched: ${why}` };
        }
        log('WARN', `Architect '${architectName}' crash relaunch could not resolve its harness or conversation (${err instanceof Error ? err.message : err}); relaunching with the current args in ${workspacePath}`);
        return null;
      }
      if (!harness.session || !sessionId) return null;
      if (!sessionIsOwned(harness, sessionId, workspacePath, homeDir)) return null;
      // Issue #2275: a conversation that went on in a derived session is resumed there. The row takes
      // the session launched, so the next exit, the view and a restart start from it.
      const end = chainEnd(sessionId);
      if (end !== sessionId && sessionIsOwned(harness, end, workspacePath, homeDir)) {
        const moved = movedConversationLaunch(harness, harness.session, baseArgs, workspacePath, architectName, sessionId, { end, holder: holderOf(end) });
        if (moved) return relaunchAs(moved, end);
      }
      // Issue #2274: a session a process outside every agent holds would collide: a copy does not.
      if (holderOf(sessionId) === 'outside') {
        const held = heldConversationLaunch(harness, harness.session, baseArgs, workspacePath, architectName, sessionId);
        if (held) return relaunchAs(held, sessionId);
      }
      log('INFO', `Resuming architect '${architectName}' session ${sessionId.slice(0, 8)}… after a failing exit in ${workspacePath}`);
      warnIfOlder(sessionId);
      const resume = architectResumeLaunch(harness, harness.session, baseArgs, sessionId, architectIdentity(workspacePath, architectName));
      return { args: resume.args, env: { ...baseEnv, ...resume.env } };
    },
    holdBack: () => {
      const gate = signInGate();
      if (!gate) return null;
      let harnessName: string | null;
      try {
        harnessName = launch ? launch.record.harness : identifiedArchitectHarness(workspacePath).harness;
      } catch (err) {
        log('WARN', `Architect '${architectName}' crash relaunch could not resolve its harness for the sign-in check (${err instanceof Error ? err.message : err}); relaunching in ${workspacePath}`);
        return null;
      }
      // A command that names no harness Codev knows is never held: Tower cannot tell its sign-in.
      if (harnessName === null) return null;
      if (gate.mayStartNow(harnessName, `architect '${architectName}' after a failing exit in ${workspacePath}`) !== 'no') return null;
      return {
        reason: `Not relaunched: ${notSignedInWords(harnessName)}.`,
        hold: (relaunch) => {
          gate.holdBack({ key: architectKey(workspacePath, architectName), harness: harnessName, agents: [architectName], workspacePath, start: relaunch });
        },
      };
    },
  };
}

/**
 * Issue #832 / #1149 / #1264 / #1338: resolve the shellper auto-restart options for
 * an architect session being reconciled at startup or reconnected on the fly.
 * Consolidates the two previously-duplicated blocks in tower-terminals.ts;
 * `includeFreshLaunch` is the only behavioral difference between them (the startup
 * reconcile path also wires the #1264 clean-exit rerun; the on-the-fly reconnect
 * path does not).
 *
 * Fail-closed retirement (#1338): if the configured harness is retired,
 * `resolveArchitectRestart` throws and this returns `undefined` — the caller
 * reconnects to a live shellper if one exists, but NEVER configures an
 * auto-restart into the retired binary. This replaces the previous fail-OPEN
 * behavior, where the generic catch relaunched `cmdParts[0]` (the retired command
 * itself) with no role injection. Any OTHER harness-resolution error still
 * degrades to the plain configured command so a transient failure can reconnect
 * (identity preserved via `cleanEnv`, Spec 786).
 *
 * Spec 2178 (R5): with `launch`, the restart is re-baked from the architect's record, not from
 * config: `launch` resolves it (`architectLaunchFor` in `relaunch` mode), and every factory below
 * runs that record. A launch that cannot be resolved (an unreadable record or row, a harness that
 * is gone or retired, a config that cannot be loaded) configures no auto-restart, logged at WARN:
 * the live process is reconnected, and nothing re-arms the default over a recorded agent.
 * `cmdParts` is the command without a record; with `launch` it is not read.
 */
export function buildArchitectReconnectRestartOptions(opts: {
  workspacePath: string;
  architectName: string;
  cmdParts?: string[];
  launch?: () => { spec: ArchitectLaunchSpec; argv: string[] };
  cleanEnv: Record<string, string>;
  includeFreshLaunch: boolean;
  log: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
}): ReconnectRestartOptions | undefined {
  const { workspacePath, architectName, cleanEnv, includeFreshLaunch, log } = opts;
  let cmdParts: string[];
  let launch: ArchitectLaunchSpec | undefined;
  if (opts.launch) {
    try {
      const resolved = opts.launch();
      cmdParts = resolved.argv;
      launch = resolved.spec;
    } catch (err) {
      log('WARN', `Architect '${architectName}' auto-restart not configured in ${workspacePath}: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
      return undefined;
    }
  } else if (opts.cmdParts) {
    cmdParts = opts.cmdParts;
  } else {
    throw new Error('buildArchitectReconnectRestartOptions needs cmdParts or launch');
  }
  const command = cmdParts[0];
  const baseArgs = cmdParts.slice(1);
  try {
    // Issue #832: revive the same conversation on auto-restart via the stored id.
    const { args: architectArgs, env: harnessEnv, sessionId, resumed, storedSessionId, fallback } =
      resolveArchitectRestart(workspacePath, architectName, baseArgs, launch ? { launch } : undefined);
    if (resumed && storedSessionId) {
      log('INFO', `Resuming architect '${architectName}' session ${storedSessionId.slice(0, 8)}… on shellper restart in ${workspacePath}`);
    }
    // Issue #2066: the crash relaunch below resumes the conversation on the row. Under
    // the #1149 hatch the row must name the fresh id baked here, or the first crash
    // would resume the conversation the operator asked to skip. Without the hatch a
    // fresh bake means the stored conversation has no file yet, and the reconnected
    // harness may still be the one that writes it, so its id stays on the row.
    if (skipResumeRequested() && sessionId && sessionId !== storedSessionId) {
      try {
        setArchitectSessionId(workspacePath, architectName, sessionId);
      } catch (err) {
        log('WARN', `Failed to persist the fresh session id for architect '${architectName}' under CODEV_SKIP_RESUME: ${err instanceof Error ? err.message : err}`);
      }
    }
    const restartOptions: ReconnectRestartOptions = {
      command,
      args: architectArgs,
      cwd: workspacePath,
      env: { ...cleanEnv, ...harnessEnv },
      restartDelay: 2000,
      maxRestarts: 50,
    };
    // Issue #1264: a clean exit reruns the harness fresh (no --resume). Built from
    // the ORIGINAL baseArgs, never `architectArgs` — the latter may carry --resume.
    if (includeFreshLaunch) {
      restartOptions.freshLaunch = buildArchitectFreshLaunch({
        workspacePath, architectName, baseArgs, baseEnv: cleanEnv, log, ...(launch ? { launch } : {}),
      });
    }
    // Issue #2066: a failing exit resumes the row's conversation once it exists
    // (after a clean-exit rerun the harness runs a newly pinned id).
    restartOptions.crashRelaunch = buildArchitectCrashRelaunch({
      workspacePath, architectName, baseArgs, baseEnv: cleanEnv, log, ...(launch ? { launch } : {}),
    });
    // Issue #1149: degrade a fast-failing resume to a fresh launch.
    if (resumed && storedSessionId && fallback) {
      restartOptions.crashLoopFallback = buildArchitectCrashLoopFallback({
        workspacePath, architectName, storedSessionId, fallback, baseEnv: cleanEnv, log,
      });
    }
    return restartOptions;
  } catch (err) {
    if (err instanceof RetiredHarnessError) {
      // Fail closed: do NOT relaunch the retired command. The session reconnects
      // to its existing process if alive, but no auto-restart into the retired
      // harness is configured.
      log('WARN', `Architect '${architectName}' harness is retired; not configuring auto-restart into it in ${workspacePath}: ${err.message}`);
      return undefined;
    }
    // Fall back to the plain command without harness role-prompt args so the
    // session can still reconnect. `cleanEnv` carries CODEV_ARCHITECT_NAME
    // (Spec 786 Phase 2), so identity is preserved even on harness failure.
    log('WARN', `Harness resolution failed for workspace ${workspacePath}: ${err instanceof Error ? err.message : err}`);
    return { command, args: baseArgs, cwd: workspacePath, env: cleanEnv, restartDelay: 2000, maxRestarts: 50 };
  }
}

/**
 * Serve a static file from the React dashboard dist, with any `headers` beside its content type.
 * Returns true if the file was served, false otherwise.
 */
export function serveStaticFile(filePath: string, res: ServerResponse, headers: Record<string, string> = {}): boolean {
  if (!fs.existsSync(filePath)) {
    return false;
  }

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, { ...headers, 'Content-Type': contentType });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the launch command to PERSIST for a session (PIR #1475).
 *
 * `PtySession.command` prefers the identity the attached shellper reported (its
 * WELCOME frame) over the one Tower recorded, so writing that value back keeps
 * the fallback SSOT — `terminal_sessions.command`, Spec 1313 migration v16 —
 * converging on the truth instead of drifting from it.
 *
 * The `|| null` is load-bearing, not defensive style. `createSessionRaw` defaults
 * `command` to `''` for an unknown agent (`pty-manager.ts`), so a legacy row
 * (`command` NULL) adopted with a legacy shellper yields `''` here. The Spec 1313
 * self-heal is `dbSession.command ?? restartOptions?.command`, and `'' ?? x` is
 * `''` — `??` catches only null/undefined. Persisting `''` would therefore turn a
 * healable NULL row into one that can never resolve a profile again, breaking the
 * exact path Spec 1313 fixed. Normalizing back to NULL keeps the heal alive.
 *
 * Lives here rather than in `tower-terminals.ts` so `tower-instances.ts` can use
 * it without an import cycle (`tower-terminals` already imports `tower-instances`).
 */
export function persistableCommand(session: { command: string } | null | undefined): string | null {
  return session?.command || null;
}

/**
 * The identity a session resolved to, and where it came from (PIR #1475).
 *
 * Emitted at every site that attaches a shellper and records identity. This is
 * the line an operator wants when `afx send` holds `no-profile`: it says what the
 * gate thinks is running, whether that came from the process itself or from the
 * recorded fallback, and what the row held going in. Without it the difference
 * between "authoritative" and "fell back" is invisible in production.
 */
export function logSessionIdentity(
  log: (level: 'INFO' | 'WARN' | 'ERROR', msg: string) => void,
  where: string,
  terminalId: string,
  session: { command: string; identitySource: 'welcome' | 'config' } | null | undefined,
  rowCommand: string | null,
): void {
  if (!session) return;
  const source = session.identitySource;
  const origin = source === 'welcome' ? 'identity hydrated from WELCOME' : 'identity fell back to recorded command';
  log(
    'INFO',
    `[identity] ${where} ${terminalId}: ${origin} — command=${session.command || 'unknown'}, ` +
      `source=${source}, row=${rowCommand ?? 'null'}`,
  );
}

/**
 * The name a shell rename gives (Spec 468; machine shells too since Spec 2225): `requested`, or
 * when another shell of the same scope already has it, `requested-1`, `requested-2`, … the first
 * one free. `taken` is the other shells' names, the renamed one's own left out.
 */
export function uniqueShellLabel(requested: string, taken: ReadonlySet<string>): string {
  if (!taken.has(requested)) return requested;
  let suffix = 1;
  while (taken.has(`${requested}-${suffix}`)) suffix++;
  return `${requested}-${suffix}`;
}
