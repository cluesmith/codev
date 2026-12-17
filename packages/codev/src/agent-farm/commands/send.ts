/**
 * Send command - send messages to agents via Tower POST /api/send endpoint.
 * Spec 0110: Messaging Infrastructure — Phase 4
 *
 * Delegates address resolution, message formatting, and terminal writing
 * to the Tower server. The CLI handles file reading, workspace detection,
 * and argument parsing.
 */

import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { openDatabase } from '../../lib/sqlite.js';
import { rethrowIfNativeLoadFailure } from '../../lib/native-deps.js';
import type { SendOptions } from '../types.js';
import { logger, fatal } from '../utils/logger.js';
import { loadState } from '../state.js';
import { getGlobalDbPath } from '../db/index.js';
import { normalizeWorkspacePath, workspaceKey } from '../utils/workspace-path.js';
import { matchBuilderRow, parseBuilderWorktreePath, type BuilderWorktreeRow } from '../utils/builder-worktree-identity.js';
import { BUILDER_WORKTREE_ENV } from '../../lib/agent-env.js';
import { hostPaths } from '../../lib/platform/host-paths.js';
import { TowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { ARCHITECT_NAME_PATTERN, MAX_ARCHITECT_NAME_LENGTH } from '../utils/architect-name.js';
import { MAX_MESSAGE_BYTES, messageLimitError } from '../utils/message-format.js';
import { dialogOfDetail, formatVerdict, isUnverifiableVerdict, isUnverifiedScreen, NO_LIVE_PTY_WAIT, NO_INPUT_BOX_WORDS, OLD_SESSION_PROCESS_WORDS, recognisedScreenKeys, REDRAW_REMEDY, TOWER_FRAME_DETAIL, TOWER_FRAME_REMEDY, TOWER_FRAME_WORDS } from '@cluesmith/codev-sdk/hold-verdict';
import { parseAddress, MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import {
  MAX_REQUEST_BODY_BYTES,
  REMOTE_HELD_ON_FAULT_ERROR,
  REMOTE_REFUSED_ERROR,
  type RemoteSendAnswer,
  type SendAllJson,
  type SendJsonRemote,
  type SendJsonResult,
  type UnverifiedCause,
} from '@cluesmith/codev-types';
import { printJson } from '../utils/json-output.js';
import { olderTowerError } from '../utils/older-tower.js';
import { namesATower } from '../utils/agent-names.js';
import {
  MACHINE_MANAGER_ENV,
  MACHINE_MANAGER_ENV_VALUE,
  RETIRED_MACHINE_MANAGER_ENV_MESSAGE,
  readMachineManagerFlag,
} from '../utils/machine-manager-identity.js';

/**
 * `--file` attachment cap. One constant with the message-body ceiling (Issue #1573): the file's
 * content is APPENDED to the message, so two independent numbers could only ever disagree.
 */
const MAX_FILE_SIZE = MAX_MESSAGE_BYTES;

/**
 * The path a builder's identity is read from: the spawn-time `CODEV_BUILDER_WORKTREE`
 * when it names a builder worktree, else the cwd (Issue #1783).
 *
 * The env var wins because identity is where the builder was spawned, not where its
 * shell happens to be: a builder that runs `cd <workspace root> && afx send architect`
 * (as the "run afx from the main root" rule tells it to) used to resolve as a
 * non-builder, so plain `architect` routed to `main` instead of its owner and the
 * `architect:<name>` spoofing guard was skipped. The value is still only a path —
 * `detectCurrentBuilderId` verifies it against global.db exactly as it does a cwd.
 */
function identityPath(): string {
  const worktree = process.env[BUILDER_WORKTREE_ENV]?.trim();
  if (worktree && namesAbsoluteBuilderWorktree(worktree)) return worktree;
  return process.cwd();
}

/**
 * Whether `value` is an absolute path inside a builder worktree. On Windows the
 * spawn env carries a native path (`C:\repo\.builders\<id>`), so the drive or
 * UNC root and either separator are accepted there.
 */
function namesAbsoluteBuilderWorktree(value: string): boolean {
  return hostPaths().isAbsoluteBuilderWorktree(value);
}

/**
 * Detect workspace root from CWD by walking up to find .git or .codev/config.json.
 * Builder worktrees are at .builders/<id>/ which is inside the workspace root;
 * a builder's spawn-time worktree (see `identityPath`) takes precedence over the cwd.
 *
 * Note: checks for .codev/config.json (not just .codev/) to avoid false
 * positives from ~/.codev/ which exists for global config.
 */
export function detectWorkspaceRoot(): string | null {
  let dir = identityPath();
  // If inside .builders/<id>/, the workspace root is the prefix before the
  // LAST `/.builders/`. Greedy `.+` (not lazy `.+?`) so a nested worktree path
  // like `<repo>/.builders/a/.builders/b` resolves the inner builder's
  // workspace, not the outer one — mirrors deriveWorkspaceFromWorktree's
  // lastIndexOf (Issue #1118 codex review). Nesting is an unsupported
  // anti-pattern, but the parse should be consistent with the rest of the code.
  // Spec 1658 (M6): returned as one spelling per directory on Windows (as found on POSIX).
  const buildersRef = parseBuilderWorktreePath(dir);
  if (buildersRef) return workspaceKey(buildersRef.workspacePath);
  // Walk up looking for markers
  for (let i = 0; i < 20; i++) {
    if (existsSync(join(dir, '.codev', 'config.json')) || existsSync(join(dir, '.git'))) return workspaceKey(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Thrown when CWD is confirmed to be inside `.builders/<id>/` but the canonical
 * builder identity cannot be verified against `global.db`.
 *
 * We refuse to fall back to the bare worktree directory name (e.g. `bugfix-774`)
 * here: that non-canonical id does not match any `builders.id` (`builder-bugfix-774`),
 * so Tower's affinity resolver (`lookupBuilderSpawningArchitect` → undefined)
 * silently drops to the "non-builder sender → main first" branch — the builder's
 * `afx send architect` lands on `main` instead of its spawning architect.
 *
 * Per "fail fast, never implement fallbacks": a fatal environmental fault must
 * surface loudly, not be laundered into a subtle misroute (issue #1094).
 */
export class BuilderIdResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BuilderIdResolutionError';
  }
}

/**
 * Build an actionable message for a `global.db` open failure, naming the likely
 * cause. A better-sqlite3 ABI mismatch (a `node` on PATH built for a different
 * NODE_MODULE_VERSION than codev's native module) is the real-world trigger
 * from issue #1094 and gets a specific reinstall hint.
 */
export function describeStateDbOpenFailure(dbPath: string, worktreeDirName: string, err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  const abiMismatch = /NODE_MODULE_VERSION|different Node\.js version|was compiled against/i.test(detail);
  const hint = abiMismatch
    ? "This is a better-sqlite3 native-module ABI mismatch: the 'node' on your PATH differs from the one codev was built for. Reinstall codev under your current node (e.g. `npm install -g @cluesmith/codev`)."
    : 'Check the file for corruption, a permissions problem, or a stale lock.';
  return (
    `Cannot resolve builder identity for worktree '${worktreeDirName}': ` +
    `failed to open global.db at ${dbPath} (${detail}). ${hint} ` +
    `Refusing to send with an unverified identity — it would silently misroute to 'main' (issue #1094).`
  );
}

/**
 * Detect the current builder ID from the worktree path (`identityPath`: spawn env, else cwd).
 *
 * Issue #1118: builders live in the single shared `global.db`, scoped by
 * `workspace_path` (per-workspace `state.db` is retired). This resolves the
 * canonical builder ID by reading `global.db` (read-only), scoped to the
 * worktree's owning workspace — NOT the singleton `getDb()`. The miss must NOT
 * fall back to the bare worktree directory name (e.g. `bugfix-774`), because the
 * canonical ID is `builder-bugfix-774` and a non-canonical id misroutes affinity
 * routing downstream (issue #774, then issue #1094 for the silent-fallback class).
 *
 * Mirrors the workspace-scoped lookup used by `lookupBuilderSpawningArchitect`
 * in state.ts.
 *
 * Contract:
 *   - Returns `null` when CWD is not inside a builder worktree (not a builder).
 *   - Returns the canonical builder ID when it can be verified against global.db.
 *   - **Throws `BuilderIdResolutionError`** when CWD *is* a builder worktree but
 *     the canonical ID cannot be verified (global.db missing, unopenable, or no
 *     matching row). Failing loud here is deliberate: returning a bare,
 *     unverified id silently misroutes `afx send architect` to `main` (#1094).
 */
export function detectCurrentBuilderId(): string | null {
  // Builder worktrees are at .builders/<dir-name>/; a nested worktree resolves
  // the INNER builder (the LAST `/.builders/`).
  const ref = parseBuilderWorktreePath(identityPath());
  if (!ref) return null;

  const { workspacePath, worktreeDirName } = ref;

  // Issue #1118: builders live in the single shared global.db, scoped by
  // workspace_path (state.db is retired). Open global.db readonly and scope the
  // query to THIS workspace — so a same-id builder in another repo can't be
  // matched. From here on we are unambiguously in a builder worktree, so any
  // inability to resolve the canonical id is an ERROR condition, not a "this
  // isn't a builder" condition (issue #1094 anti-spoofing).
  const dbPath = getGlobalDbPath();
  if (!existsSync(dbPath)) {
    throw new BuilderIdResolutionError(
      `Cannot resolve builder identity for worktree '${worktreeDirName}': ` +
        `global.db not found at ${dbPath} (has Tower ever run?). ` +
        `Refusing to send with an unverified identity — it would silently misroute to 'main' (issue #1094).`,
    );
  }

  let gdb: Database.Database;
  try {
    gdb = openDatabase(dbPath, { readonly: true });
  } catch (err) {
    rethrowIfNativeLoadFailure(err);
    throw new BuilderIdResolutionError(describeStateDbOpenFailure(dbPath, worktreeDirName, err));
  }

  try {
    // The shared matcher (Spec 1595): canonical worktree path first (most
    // precise), then a tail-segment match for legacy rows that recorded a
    // different absolute prefix. Scoped by workspace_path so only this
    // workspace's builders are considered.
    const ws = normalizeWorkspacePath(workspacePath);
    const rows = gdb
      .prepare('SELECT id, worktree FROM builders WHERE workspace_path = ? AND worktree IS NOT NULL')
      .all(ws) as BuilderWorktreeRow[];

    const row = matchBuilderRow(rows, ref);
    if (row) return row.id;

    throw new BuilderIdResolutionError(
      `Cannot resolve canonical builder id for worktree '${worktreeDirName}': ` +
        `no matching builder row in ${dbPath} for workspace ${ws} (the worktree may be stale or unregistered). ` +
        `Refusing to send with an unverified identity — it would silently misroute to 'main' (issue #1094).`,
    );
  } finally {
    gdb.close();
  }
}

/**
 * The sender identity for a message that does NOT originate in a builder worktree:
 * the *specific* architect, as the `architect:<name>` address form (issue #1478).
 *
 * Collapsing every architect sender to the bare string `architect` discarded the one
 * fact both attribution surfaces exist to show — `afx inbox`'s FROM → TO column and
 * the builder's composer header.
 *
 * **Why the env is read directly instead of via `currentArchitectName()`** (whose
 * absent-value default is `main`): Tower injects `CODEV_ARCHITECT_NAME` into EVERY
 * architect terminal it starts — `main` included (`tower-instances.ts` uses
 * `DEFAULT_ARCHITECT_NAME`; the shellper-restart path re-injects `role_id || 'main'`).
 * So a missing value does not mean "the main architect", it means "not an architect
 * terminal" (a plain shell, a script, CI). Defaulting those to `architect:main` would
 * turn today's honest ambiguity into a specific FALSE attribution — precisely the
 * laundering of an unverified identity that #1094 exists to prevent. They keep the bare
 * `architect` they send today, and every real architect terminal gains its name.
 *
 * The name is validated against `ARCHITECT_NAME_PATTERN` before it becomes an identity,
 * so a malformed env value degrades to `architect` rather than travelling into a
 * recipient's composer framing.
 *
 * The address form is deliberate: it is what Tower already accepts as an architect
 * address, it stores directly as the mailbox row's `from_agent`, and it stays outside
 * `looksLikeBuilderId`'s heuristic — so sender-affinity routing and the #1094
 * anti-spoofing warning behave exactly as they did with the generic string.
 */
export function architectSenderId(): string {
  const name = process.env.CODEV_ARCHITECT_NAME?.trim();
  if (!name || name.length > MAX_ARCHITECT_NAME_LENGTH || !ARCHITECT_NAME_PATTERN.test(name)) {
    return 'architect';
  }
  return `architect:${name}`;
}

/** Who a send, or an address-book read, is from: the sender's id and its workspace. */
export interface SenderIdentity {
  from: string;
  /** The workspace addresses are read in; absent for a sender in none, the Machine Manager included. */
  workspace: string | undefined;
}

/**
 * The sender of this terminal, in `afx whoami`'s order (Spec 2041): a builder worktree, then
 * the Machine Manager, then this terminal's architect (or the bare `architect` of a plain shell).
 *
 * The Machine Manager sends as `manager` and with NO workspace, wherever its shell has gone: it
 * belongs to none, so Tower reads every address it writes as naming its own workspace, and a
 * bare `architect` or id from it is refused with "name the workspace", never guessed from the
 * directory it stands in. Its identity variable is what Tower put in its terminal, as an
 * architect's name is (#1214); a value Tower never writes, or both identity variables at once,
 * is refused rather than read either way. Throws on any identity it will not send under.
 */
export function detectSender(env: NodeJS.ProcessEnv = process.env): SenderIdentity {
  const machineManager = readMachineManagerFlag(env);
  if (machineManager.state === 'retired') throw new Error(`Refusing to send: ${RETIRED_MACHINE_MANAGER_ENV_MESSAGE}.`);
  if (machineManager.state === 'invalid') {
    throw new Error(
      `Refusing to send: ${MACHINE_MANAGER_ENV} is '${machineManager.value}', and Tower only ever sets it to ` +
        `'${MACHINE_MANAGER_ENV_VALUE}' (issue #1094).`,
    );
  }
  const architectName = env.CODEV_ARCHITECT_NAME?.trim();
  if (machineManager.state === 'set' && architectName) {
    throw new Error(
      `Refusing to send: both ${MACHINE_MANAGER_ENV} and CODEV_ARCHITECT_NAME ('${architectName}') are set, and ` +
        'Tower sets only one of them in a terminal (issue #1094).',
    );
  }
  const builderId = detectCurrentBuilderId();
  if (builderId !== null) return { from: builderId, workspace: detectWorkspaceRoot() ?? undefined };
  if (machineManager.state === 'set') return { from: MACHINE_MANAGER_ADDRESS, workspace: undefined };
  return { from: architectSenderId(), workspace: detectWorkspaceRoot() ?? undefined };
}

/**
 * Read file content for --file (and, #1950, --message-file), with size validation.
 */
function readFileContent(filePath: string, label: string, toAnotherTower: boolean): string {
  if (!existsSync(filePath)) {
    throw new Error(`${label} not found: ${filePath}`);
  }
  const fileBuffer = readFileSync(filePath);
  // A message for another Tower is sized by Tower's sender, in the contract's order and on
  // the body once normalised (Spec 1967). A file no request could carry is refused before it
  // is sent; the SDK measures the request itself, which is the exact check.
  if (toAnotherTower && fileBuffer.length > MAX_REQUEST_BODY_BYTES) {
    throw new Error(`${label} too large: ${fileBuffer.length} bytes (Tower takes no request over ${MAX_REQUEST_BODY_BYTES} bytes)`);
  }
  if (!toAnotherTower && fileBuffer.length > MAX_FILE_SIZE) {
    throw new Error(
      `${label} too large: ${fileBuffer.length} bytes (max ${MAX_FILE_SIZE} bytes / 48KB)`
    );
  }
  return fileBuffer.toString('utf-8');
}

/**
 * #1950: what one send came to, for `--exit-code`. `unverified` is a delivery Tower could
 * not confirm arrived clean — the header was never seen, input raced the write, or the write
 * was not serialized. It is recorded as delivered and is never re-sent, so it gets its own code.
 */
export type SendOutcome = 'delivered' | 'scheduled' | 'held' | 'unverified' | 'failed';

/** Exit code per outcome under `--exit-code`. Without the flag, exits are unchanged. */
export const SEND_EXIT_CODES: Readonly<Record<SendOutcome, number>> = {
  delivered: 0,
  scheduled: 0,
  failed: 1,
  held: 3,
  unverified: 4,
};

/** Least to most severe; `--all` reports the most severe outcome across recipients. */
const SEVERITY: readonly SendOutcome[] = ['delivered', 'scheduled', 'held', 'unverified', 'failed'];

export function worstOutcome(a: SendOutcome, b: SendOutcome): SendOutcome {
  return SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b;
}

type SendResult = Awaited<ReturnType<TowerClient['sendMessage']>>;

function classify(result: SendResult): SendOutcome {
  if (!result.ok) return 'failed';
  if (result.scheduled) return 'scheduled';
  if (result.held) return 'held';
  if (result.unverifiedCause || result.verified === false || result.degraded) return 'unverified';
  return 'delivered';
}

/**
 * Issue #2263: one send as `afx send --json` prints it. The outcome is {@link classify}'s, with a
 * failed send told apart: `held` when Tower stored it on a fault (`REMOTE_HELD_ON_FAULT`), `refused`
 * when Tower answered with a code, and `unknown` when there was no answer to read. Every reason is
 * the code Tower gave, never its words.
 */
export function sendJsonResult(to: string, result: SendResult): SendJsonResult {
  const { outcome, reason } = jsonOutcome(result);
  return {
    to,
    resolvedTo: result.resolvedTo ?? null,
    outcome,
    reason,
    detail: outcome === 'held' ? (result.detail ?? null) : null,
    messageId: result.mailboxId ?? result.refusal?.mailboxId ?? null,
    remote: remoteJson(to, result),
  };
}

/** The outcome and its code, from {@link classify}'s outcome with a failure told apart. */
function jsonOutcome(result: SendResult): Pick<SendJsonResult, 'outcome' | 'reason'> {
  const outcome = classify(result);
  switch (outcome) {
    case 'delivered':
    case 'scheduled':
      return { outcome, reason: null };
    case 'held':
      return { outcome, reason: result.reason ?? null };
    case 'unverified':
      return { outcome, reason: unverifiedCause(result) };
    case 'failed':
      if (result.errorCode === REMOTE_HELD_ON_FAULT_ERROR) return { outcome: 'held', reason: REMOTE_HELD_ON_FAULT_ERROR };
      if (result.errorCode === undefined) return { outcome: 'unknown', reason: null };
      return { outcome: 'refused', reason: result.refusal?.reason ?? result.errorCode };
  }
}

/** Why a delivery is unverified, as {@link classify} found it: the cause Tower named, a header not seen, or an unserialized write. */
function unverifiedCause(result: SendResult): UnverifiedCause | string | null {
  if (result.unverifiedCause !== undefined) return result.unverifiedCause;
  if (result.verified === false) return 'no-echo';
  return result.degradedReason ?? null;
}

/** For a recipient on another Tower, what is known of the far end; `null` for one on this Tower. */
function remoteJson(to: string, result: SendResult): SendJsonRemote | null {
  const { remote, refusal } = result;
  if (remote === undefined && refusal === undefined && !namesATower(to)) return null;
  return {
    tower: remote?.peer ?? refusal?.peer ?? null,
    heldWhere: remote?.heldWhere ?? null,
    ahead: remote?.ahead ?? null,
    duplicate: remote?.duplicate ?? null,
    refusedBy: refusal?.refusedBy ?? null,
    retryAfterSec: refusal?.retryAfterSec ?? null,
  };
}

/** Backoff before retry `n` (1-based): 1s, 2s, 4s, then 8s. */
export function retryDelayMs(n: number): number {
  return Math.min(1000 * 2 ** (n - 1), 8000);
}

/**
 * #1950 `--retry`: one budget of retries for the whole invocation. A retry is spent only on a
 * request that provably never reached Tower; each one is announced on stderr before the wait.
 */
function retryBudget(retries: number): (what: string) => Promise<boolean> {
  let used = 0;
  return async (what) => {
    if (used >= retries) return false;
    used++;
    const ms = retryDelayMs(used);
    console.error(`[retry] ${what} Retry ${used}/${retries} in ${ms / 1000}s.`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    return true;
  };
}

type SendMessageOptions = Parameters<TowerClient['sendMessage']>[2];

/** The request's options for one recipient, from the sender and the command's flags: one place for every send path. */
function messageOptions(from: string, workspace: string | undefined, options: SendOptions): SendMessageOptions {
  return {
    from,
    workspace,
    fromWorkspace: workspace,
    raw: options.raw,
    noEnter: options.noEnter,
    interrupt: options.interrupt,
    force: options.force,
    // Spec 1307: each target's delivery is scheduled independently.
    deliverAfter: options.delay,
  };
}

/**
 * Send once, resending only after a refused connection: the request never reached Tower, so
 * nothing can be duplicated. A held, refused or timed-out request is returned as it came —
 * the mailbox may already hold it.
 */
async function sendWithRetry(
  client: TowerClient,
  to: string,
  message: string,
  opts: SendMessageOptions,
  retry: (what: string) => Promise<boolean>,
): Promise<SendResult> {
  for (;;) {
    const result = await client.sendMessage(to, message, opts);
    if (result.ok || !result.connectionRefused) return result;
    if (!(await retry(`Tower refused the connection; the message to ${to} was not sent.`))) return result;
  }
}

/** Whether `to` is written `<workspace>:architect:<name>`, the form Spec 1940 added. */
function namesAnArchitectInAWorkspace(to: string): boolean {
  const parsed = parseAddress(to);
  if (!parsed.ok) return false;
  const { address } = parsed;
  return (
    address.tower === undefined &&
    address.workspace !== undefined &&
    address.kind === 'architect' &&
    address.name !== undefined
  );
}

/**
 * Whether a failed send failed because the running Tower is from before Spec 1940.
 *
 * Such a Tower reads `<workspace>:architect:<name>` with its own parser, as a builder
 * called `architect:<name>`, and answers that it was not found: true of the address it
 * read, and no help to someone who has just upgraded and typed the new form. So when that
 * form comes back not found, Tower is asked its version on the liveness route, which costs it
 * nothing (#1977). That route shipped after the address form, in the same release, so a Tower
 * that reports its version there knows the form and its not-found stands; a Tower that answers
 * 404 has no such route and is the older one.
 *
 * Only on that failure, so a send that succeeds, or fails any other way, costs nothing more.
 *
 * Returns what to report in place of the Tower's not-found, or null when it stands. A Tower
 * that gives no answer to the question at all is busy, not older, and its not-found cannot be
 * judged either way, so that is said instead (#1901).
 */
async function explainNotFound(
  client: TowerClient,
  to: string,
  result: SendResult,
): Promise<string | null> {
  if (result.errorCode !== 'NOT_FOUND' || !namesAnArchitectInAWorkspace(to)) return null;
  const live = await client.getLiveness();
  if (live.ok) return null;
  if (live.unknownRoute) return olderTowerError('does not know an address of the form <workspace>:architect:<name>');
  if (live.unanswered) {
    return (
      `Tower did not answer the version check (${live.error}) needed to tell whether ${to} is ` +
      `missing or this Tower predates that address form; it appears to be up, retry`
    );
  }
  return null;
}

/**
 * The stage 1 carry-over hint (Spec 1940, "Helpful failures"; Spec 1967): `devvm:codev:architect`
 * is malformed, since a local address has at most a workspace before `architect`. When the
 * first of the two components before `architect` is one of my Towers, the address meant is
 * `afx://devvm/codev:architect`, and the failure says so.
 *
 * Only on that failure: Tower's peer list is asked then, and not otherwise. Returns what to
 * report in place of Tower's error, or null when it stands.
 */
async function explainMalformed(client: TowerClient, to: string, result: SendResult): Promise<string | null> {
  if (result.errorCode !== 'MALFORMED_ADDRESS') return null;
  const parsed = parseAddress(to);
  if (parsed.ok || parsed.error.code !== 'TOO_MANY_BEFORE_ARCHITECT') return null;
  const [first, ...rest] = to.trim().toLowerCase().split(':');
  const meant = `afx://${first}/${rest.join(':')}`;
  if (!parseAddress(meant).ok) return null;
  const peers = await client.getPeerTowers();
  if (!peers.ok) return null;
  const mine = peers.result.towerName === first || peers.result.towers.some((tower) => tower.name === first);
  if (!mine) return null;
  return `Malformed address: ${parsed.error.message}; \`${first}\` is one of your Towers, so write ${meant}`;
}

/**
 * A send to another Tower that is held, for the person who sent it (Spec 1967, Decision 5):
 * where it waits, why, and what happens next.
 */
export function remoteHeldLine(resolvedTo: string, remote: RemoteSendAnswer, reason?: string, mailboxId?: string): string {
  const id = mailboxId ? ` — message id ${mailboxId}` : '';
  if (remote.heldWhere === 'this-tower') {
    const ahead = !remote.ahead
      ? ''
      : remote.ahead === 1
        ? ` 1 held message for ${remote.peer} goes before it.`
        : ` ${remote.ahead} held messages for ${remote.peer} go before it.`;
    const next =
      reason === 'tower-offline'
        ? `It is sent when ${remote.peer} returns.`
        : `It is sent to ${remote.peer} when it can be, within 30 days.`;
    return `Message held on this Tower (${reason ?? 'queued'})${id}.${ahead} ${next}`;
  }
  const next =
    reason === 'held-for-release'
      ? `It waits there until a human on ${remote.peer} releases it.`
      : reason === 'no-live-pty'
        ? `The recipient has no live terminal there; ${remote.peer} delivers it when that agent is running again.`
        : `${remote.peer} delivers it when the recipient's prompt is clear.`;
  return `Message held on ${remote.peer} for ${resolvedTo} (${reason ?? 'pending'})${id}. ${next}`;
}

/**
 * Read message from stdin
 */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf-8').trim();
}

/**
 * Send a message to all builders via Tower API.
 */
interface SendToAllResults {
  /** #1950: the most severe outcome across recipients, for `--exit-code`. */
  worst: SendOutcome;
  delivered: string[];
  held: Array<{ id: string; reason?: string; detail?: string; mailboxId?: string; note?: string }>;
  /** Spec 1307 `--delay`: accepted for later delivery, not sent now. */
  scheduled: string[];
  failed: string[];
  /** Issue #2263: each recipient's outcome, as `--json` prints it, in the order sent. */
  entries: SendJsonResult[];
}

async function sendToAll(
  client: TowerClient,
  message: string,
  workspace: string | undefined,
  from: string,
  options: SendOptions,
  retry: (what: string) => Promise<boolean>,
): Promise<SendToAllResults> {
  // Bugfix #826: loadState is workspace-scoped (for the architect read).
  // Builders are global per state.db; use the detected workspace root as
  // scope. `process.cwd()` is a safe fallback when detection fails — the
  // architect read returns [] and `--all` only uses `state.builders`.
  const state = loadState(detectWorkspaceRoot() ?? process.cwd());
  // Spec 1307 `--delay` + Spec 1313 mailbox: scheduled (delayed) and held
  // (persisted, awaiting a clean prompt) are tracked separately from delivered.
  // Reporting either as "Delivered" would claim a delivery that hasn't happened.
  const results: SendToAllResults = { worst: 'delivered', delivered: [], held: [], scheduled: [], failed: [], entries: [] };

  if (state.builders.length === 0) {
    // Under --json, stdout carries only the object.
    if (options.json) console.error('No active builders found.');
    else logger.warn('No active builders found.');
    // #1950: a broadcast that reached nobody is not a success. Only `--exit-code` reads this.
    results.worst = 'failed';
    return results;
  }

  for (const builder of state.builders) {
    let entered = false;
    try {
      const result = await sendWithRetry(client, builder.id, message, messageOptions(from, workspace, options), retry);
      results.entries.push(sendJsonResult(builder.id, result));
      entered = true;
      if (!result.ok) {
        throw new Error(result.error || 'Unknown error');
      }
      results.worst = worstOutcome(results.worst, classify(result));
      // Distinct outcomes, kept distinct (Spec 1307 `--delay` + Spec 1313 mailbox):
      // a scheduled (delayed) or held (persisted, awaiting a clean prompt) message
      // has NOT been delivered now — classifying either as "delivered" would claim a
      // delivery that has not happened.
      if (result.scheduled) {
        results.scheduled.push(builder.id);
      } else if (result.held) {
        results.held.push({
          id: builder.id,
          reason: result.reason,
          detail: result.detail, // Issue #1482: which kind of hold, not just that it held
          mailboxId: result.mailboxId,
          note: result.interruptNote,
        });
      } else {
        results.delivered.push(builder.id);
      }
    } catch (error) {
      logger.error(`Failed to send to ${builder.id}: ${error instanceof Error ? error.message : String(error)}`);
      // A send that threw has no answer to read: what became of it is not known.
      if (!entered) {
        results.entries.push({ to: builder.id, resolvedTo: null, outcome: 'unknown', reason: null, detail: null, messageId: null, remote: null });
      }
      results.failed.push(builder.id);
      results.worst = 'failed';
    }
  }

  return results;
}

/**
 * Main send command handler.
 *
 * Delegates to Tower's POST /api/send for address resolution, formatting,
 * and terminal writing. Supports [project:]agent addressing.
 *
 * Returns the outcome (with `--all`, the most severe across recipients) for `--exit-code`.
 */
export async function send(options: SendOptions): Promise<SendOutcome> {
  // Issue #2263: under --json a send that cannot be made throws, and the CLI prints `{ "error": … }`.
  // Typed on the const, so the compiler reads each call as one that never returns.
  const fail: (why: string) => never = (why) => {
    if (options.json) throw new Error(why);
    return fatal(why);
  };
  // Determine the message
  let message = options.message;
  let target = options.builder;
  // With --all the one positional is the message, and every recipient is on this Tower.
  const toAnotherTower = !options.all && target !== undefined && namesATower(target);

  // #1950 --message-file: the body comes from the file, never through a shell. With --all the
  // first positional IS the message, so any positional there is a second message. Only the one
  // line ending that terminates the file is dropped: it is the file's, not the message's, and
  // under `--raw --no-enter` it would otherwise submit the line.
  if (options.messageFile) {
    if (message !== undefined || (options.all && target !== undefined)) {
      fail('Give the message on the command line or with --message-file, not both.');
    }
    message = readFileContent(options.messageFile, 'Message file', toAnotherTower).replace(/\r?\n$/, '');
  }

  // When using --all, the first positional arg (builder) is actually the message
  if (options.all && target && !message) {
    message = target;
    target = undefined;
  }

  // Handle stdin input (message is "-")
  if (message === '-' && !options.messageFile) {
    message = await readStdin();
  }

  // Validate inputs
  if (!message) {
    fail('No message provided. Usage: afx send <builder> "message" or afx send --all "message"');
  }

  if (!options.all && !target) {
    fail('Must specify a builder ID or use --all flag. Usage: afx send <builder> "message"');
  }

  if (options.all && target) {
    fail('Cannot use --all with a specific builder ID.');
  }

  // Append file content to message if --file specified
  if (options.file) {
    const fileContent = readFileContent(options.file, 'File', toAnotherTower);
    message = message + '\n\nAttached content:\n```\n' + fileContent + '\n```';
  }

  // Mirror Tower's body ceiling here (Issue #1573) so the refusal is local, immediate and
  // identically worded, instead of a 400 the user has to interpret. Checked AFTER the --file
  // append because that content travels in the same body and counts against the same limit.
  // A recipient on another Tower is sized by Tower's sender, in the contract's order of
  // refusals and on the body once normalised (Spec 1967), so it is not checked here.
  const tooLarge = toAnotherTower ? null : messageLimitError(message);
  if (tooLarge) fail(tooLarge);

  if (!options.json) logger.header('Sending Instruction');

  // Detect sender identity and its workspace: builder ID if in a worktree, the Machine Manager
  // (no workspace, Spec 2041), otherwise this terminal's architect — `architect:<name>` when
  // the terminal names one, else the bare `architect` (issue #1478; see architectSenderId for
  // why it never guesses a name). In a confirmed builder worktree, detectCurrentBuilderId
  // throws when the canonical id can't be verified — abort loudly here rather than send an
  // unverified `from` that Tower would silently route to 'main' (issue #1094).
  let from: string;
  let workspace: string | undefined;
  try {
    ({ from, workspace } = detectSender());
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  // `--all` is every builder of the sender's workspace, and the Machine Manager has none.
  if (options.all && from === MACHINE_MANAGER_ADDRESS && workspace === undefined) {
    fail(
      'The Machine Manager belongs to no workspace, so it has no builders for --all to reach. ' +
        'Send to each by its address: afx send <workspace>:<id> "…" (`afx workspace list` shows them).',
    );
  }

  // Ensure Tower is running. The health probe sends nothing, so under --retry every failure of
  // it may be retried. One loop owns the retrying (#1901): with --retry it is that budget, and
  // the gate probes once per attempt; without it, the gate's own single retry applies.
  const client = new TowerClient();
  const retry = retryBudget(options.retry ?? 0);
  const gate = (options.retry ?? 0) > 0 ? { retries: 0 } : {};
  let tower = await checkTower(client, gate);
  while (tower.state !== 'running') {
    const why = tower.state === 'not-running' ? 'Tower is not running' : `Tower did not answer ${tower.route} (${tower.error})`;
    if (!(await retry(`${why}; nothing has been sent.`))) {
      fail(tower.message);
    }
    tower = await checkTower(client, gate);
  }

  if (options.all) {
    // Broadcast to all builders
    const results = await sendToAll(client, message, workspace, from, options, retry);
    if (options.json) {
      for (const { note } of results.held) if (note) console.error(note);
      const all: SendAllJson = { results: results.entries };
      printJson(all);
      return results.worst;
    }

    if (results.delivered.length > 0) {
      logger.success(`Delivered to ${results.delivered.length} builder(s): ${results.delivered.join(', ')}`);
    }
    if (results.held.length > 0) {
      const detail = results.held
        .map((h) => `${h.id} (${formatVerdict(h.reason, h.detail, 'pending')})`)
        .join(', ');
      logger.info(
        `Held for ${results.held.length} builder(s): ${detail}. ` +
          `Each delivers automatically when its prompt is clear.`,
      );
      for (const { note } of results.held) if (note) logger.warn(note);
    }
    if (results.scheduled.length > 0) {
      logger.success(
        `Scheduled for ${results.scheduled.length} builder(s) (+${options.delay}s): ${results.scheduled.join(', ')}`,
      );
      logger.info('Each is persisted and durable across a Tower restart; delivers onto a clear prompt when due. Inspect/cancel: afx inbox.');
    }
    if (results.failed.length > 0) {
      logger.error(`Failed for ${results.failed.length} builder(s): ${results.failed.join(', ')}`);
    }
    return results.worst;
  } else {
    if (options.json) return sendOneJson(client, target!, message, messageOptions(from, workspace, options), retry);
    // Send to specific target (architect, builder, or cross-project address)
    try {
      const result = await sendWithRetry(client, target!, message, messageOptions(from, workspace, options), retry);

      if (!result.ok) {
        const explained =
          (await explainNotFound(client, target!, result)) ??
          (await explainMalformed(client, target!, result));
        // What the receiving Tower said, for a person, after the words this Tower wrote.
        const said = result.refusal?.detail ? ` (${result.refusal.peer ?? 'the receiving Tower'} says: ${result.refusal.detail})` : '';
        throw new Error((explained ?? (result.error || 'Unknown error')) + said);
      }

      // Report the real first outcome (Spec 1307 `--delay` + Spec 1313 mailbox). A
      // scheduled message is deferred to a future time; a held message is persisted
      // in the mailbox and delivers automatically once the target's prompt is clear
      // (empty and render-verified) — neither is a failure, and neither has been
      // delivered yet.
      if (result.scheduled) {
        logger.success(
          `Message scheduled for ${result.resolvedTo ?? target} (+${options.delay}s)` +
            `${result.mailboxId ? ` — message id ${result.mailboxId}` : ''}`,
        );
        logger.info('Persisted and durable across a Tower restart; delivers onto a clear prompt when due. Inspect/cancel: afx inbox.');
      } else if (result.held && result.remote) {
        logger.info(remoteHeldLine(result.resolvedTo ?? target!, result.remote, result.reason, result.mailboxId));
        if (result.remote.detail) logger.info(`${result.remote.peer} says: ${result.remote.detail}`);
      } else if (result.held) {
        logger.info(
          `Message held for ${result.resolvedTo ?? target} (${formatVerdict(result.reason, result.detail, 'pending')})` +
            `${result.mailboxId ? ` — message id ${result.mailboxId}` : ''}. ` +
            // Issue #2182: with no session there is no prompt to clear; it waits for a resume.
            (result.reason === 'no-live-pty'
              ? `It is kept ${NO_LIVE_PTY_WAIT}.`
              : `It delivers automatically when the prompt is clear.`),
        );
        // Issue #2300: an interrupt whose key went and whose message could not follow.
        if (result.interruptNote) logger.warn(result.interruptNote);
        // Spec 2041: why the Machine Manager cannot take it now (not ready, stopped, …), as Tower
        // says it. It names the cause and the remedy, so it stands in for the warning below.
        if (result.recipientNote) {
          logger.warn(result.recipientNote);
        } else if (result.noInputBox === true) {
          // Issue #2214: no input box on its screen for a while; what Tower knows, and what to do.
          // Issue #1897: for a session process older than #2234's fix, the words with its remedy.
          logger.warn(`${result.predatesOutputFix === true ? OLD_SESSION_PROCESS_WORDS : NO_INPUT_BOX_WORDS}.`);
        } else if (result.detail === TOWER_FRAME_DETAIL) {
          // Issue #2427: Tower's own message is on that line, not a person's draft, and nothing
          // clears it by itself. Tower sends no key there; say what a person does.
          logger.warn(`${TOWER_FRAME_WORDS[0].toUpperCase()}${TOWER_FRAME_WORDS.slice(1)}, so this hold will not clear by itself: ${TOWER_FRAME_REMEDY}.`);
        } else if (dialogOfDetail(result.detail) !== null) {
          // Issue #2146: it waits for a person's choice at a Claude Code dialog; say what a key
          // sent there would do, so nobody sends one to "clear" it.
          logger.warn(`It delivers once a person has chosen, in that terminal. ${recognisedScreenKeys(result.detail)}`);
        } else if (isUnverifiableVerdict(result.reason, result.detail)) {
          // Issue #1482: a hold the gate could not classify will NOT clear on its own, so saying
          // "it delivers automatically" and stopping there would be misleading for exactly the
          // case that needs a human. Say so, once, only for that case.
          // Issue #2164: for a screen the gate could not verify, name the remedy too. Tower has
          // already asked the app to redraw if the gate had read no composer on it since Tower
          // adopted it, and asks once more 10 s later (Issue #2234); a hold here means that has
          // not brought a prompt into view yet.
          const head = `The render gate could not verify that composer (${result.detail ?? result.reason}), ` +
            'so this hold will not clear by itself';
          logger.warn(
            isUnverifiedScreen(result.detail)
              ? `${head}. To clear it, ${REDRAW_REMEDY}; 'afx inbox' lists it.`
              : `${head} — inspect with 'afx inbox'.`,
          );
        }
      } else {
        // Issue #1573: report WHAT was sent, not just that a send happened. The failures this
        // echo exists for (#1564: a ~1,900-char message arriving as its final ~30) all read as
        // an unqualified success at the sender.
        const size = result.bodyLength !== undefined ? ` (${result.bodyLength} bytes)` : '';
        // Issue #1584: say so when the bytes were accepted but the terminal never showed them.
        // Tower records that row as delivered and does NOT re-write it — re-writing is what
        // re-injected one message dozens of times in #1583 — so this line is the only place the
        // sender learns the delivery was unconfirmed. `verified` absent (older Tower, or a body
        // with no header worth matching) keeps today's wording.
        // Issue #1473: `verified === false` was the wrong condition on its own. The case that
        // most needs saying — a human's Enter submitting our half-written body — has the header
        // on screen, so `verified` is `true` or absent, and this printed a plain success to the
        // one person standing there. Drive the qualifier off the CAUSE, and keep the old
        // `verified === false` wording as the fallback for an older Tower that sends no cause.
        const unverified =
          result.unverifiedCause === 'input-raced'
            ? ' (unconfirmed — the terminal received input mid-write)'
            : result.unverifiedCause === 'not-submitted'
              ? ' (unverified — not seen to leave its input line after Enter)'
              : result.unverifiedCause === 'no-echo' || result.verified === false
                ? ' (unverified — header not seen on the terminal)'
                : '';
        logger.success(`Message delivered to ${result.resolvedTo ?? target}${size}${unverified}`);
        if (result.remote?.detail) logger.info(`${result.remote.peer} says: ${result.remote.detail}`);
        if (result.unverifiedCause === 'not-submitted') {
          // Issue #2427: the header reached the input line, but Tower did not see it go after the
          // Enter. It may be sitting there unsubmitted; nothing sends it again (#1584).
          logger.warn(
            `Tower did not see this message leave ${result.resolvedTo ?? target}'s input line after its Enter, so ` +
              `it may be there, not submitted. It is recorded as delivered and will NOT be sent again: ` +
              `${TOWER_FRAME_REMEDY}.`,
          );
        }
        if (result.unverifiedCause === 'input-raced') {
          logger.warn(
            `That terminal received input while this message was being written, so the body may ` +
              `have been truncated, submitted early, or had the input absorbed into it. It is ` +
              `recorded as delivered and will NOT be re-sent — check the agent's prompt before ` +
              `assuming it read cleanly.`,
          );
        }
        // Issue #1365: an interrupt/escape that gave up waiting for the terminal's submission
        // lock wrote unserialized, so its bytes may have interleaved with the delivery it
        // skipped. The row is claimed `delivered` before the write (un-claiming would risk a
        // double delivery), so without this the sender would read an unqualified success for a
        // possibly-mangled body. Warn rather than fail: the write did happen.
        if (result.degraded) {
          logger.warn(
            `...but it was NOT serialized against a write already in flight on that terminal ` +
              `(${result.degradedReason ?? 'wait ceiling expired'}), so it may have interleaved. ` +
              `Check the agent's prompt before assuming it read cleanly.`,
          );
        }
      }
      return classify(result);
    } catch (error) {
      fatal(error instanceof Error ? error.message : String(error));
    }
  }
}

/**
 * Issue #2263: one send under `--json`. The object is printed whatever the outcome; the exit is the
 * CLI's, as without `--json`. A not-found that means the running Tower is older than the address
 * form it was given is no answer about the message, so it is thrown, and printed as `{ "error": … }`.
 */
async function sendOneJson(
  client: TowerClient,
  target: string,
  message: string,
  opts: SendMessageOptions,
  retry: (what: string) => Promise<boolean>,
): Promise<SendOutcome> {
  const result = await sendWithRetry(client, target, message, opts, retry);
  if (!result.ok) {
    const older = await explainNotFound(client, target, result);
    if (older !== null) throw new Error(older);
    // A refusal by another Tower without its reason and refuser is half an answer, as in `peer show`.
    if (result.errorCode === REMOTE_REFUSED_ERROR && result.refusal === undefined) {
      throw new Error(result.error || 'The message was refused, without the reason.');
    }
  }
  if (result.interruptNote) console.error(result.interruptNote); // a notice for a person: stdout has only the object
  printJson(sendJsonResult(target, result));
  return classify(result);
}
