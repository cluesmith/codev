/**
 * `afx self-refresh` — the builder-side command surface (Spec 1470, Phase 4).
 *
 * Deliberately thin, exactly like `reset.ts`: resolve identity, bind real
 * implementations to the orchestrator's ports, print the report. Every decision,
 * every ordering rule and every refusal lives in `reset/self.ts`, where it is
 * testable without Tower, a PTY, or a live builder.
 *
 * ## Why this is a separate command, not a flag on `afx refresh`
 *
 * `afx refresh <builder>` takes a target. This one takes **no positional
 * argument at all**, and that is a safety property rather than a style choice:
 * with nothing to pass, there is nothing to point at another session. A
 * `--self` flag on the existing command would have left the target parameter
 * present and merely ignored, which is a rule that can be broken by a future
 * edit. `--begin` is a MODE flag, not a target, so the two-step handshake
 * preserves the property.
 *
 * ## Identity is derived, never supplied
 *
 * `detectCurrentBuilderId()` resolves from the worktree path against the shared
 * `global.db` and THROWS rather than falling back — the #1094 anti-spoofing
 * path, built because a silent bare-name fallback once misrouted builder
 * messages to `main`. Refusing here is right: a refresh that cannot prove whose
 * context it is about to destroy must not proceed.
 *
 * ## What Phase 3's reviews told this file to do
 *
 * - Always pass `expectedBoundary`. An optional guard is opt-in, and an opt-in
 *   guard protects nobody by default.
 * - Validate every safety flag at the boundary, as `afx refresh` does. Each one
 *   tunes a gate, so a bad value disables a protection while still reporting
 *   success. The core validates too; the two catch different mistakes (a human
 *   typing a flag versus code passing an argument).
 * - Introduce NO Tower call that can fail AFTER the clear. `scheduleReentry` is
 *   the only Tower touch before it, and that is load-bearing: a call added later
 *   in the sequence could fail once the context is already gone.
 */

import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { TowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { logger, fatal } from '../utils/logger.js';
import { getBuilder } from '../state.js';
import { getConfig } from '../utils/index.js';
import { loadConfig } from '../../lib/config.js';
import { fetchIssue as fetchForgeIssue } from '../../lib/github.js';
import { loadForgeConfig } from '../../lib/forge.js';
import { buildPromptFromTemplate, buildResumeNotice } from './spawn-roles.js';
import { detectWorkspaceRoot, detectCurrentBuilderId } from './send.js';
import { buildContextFsPort, HarnessCannotResetError, resolveBuilderContext } from './reset/context.js';
import {
  DEFAULT_REENTRY_DELAY_SECONDS,
  MIN_ALLOWED_CHALLENGE_MAX_AGE_MS,
  MIN_ALLOWED_MIN_BYTES,
  MIN_ALLOWED_REENTRY_DELAY_SECONDS,
  MIN_ALLOWED_STABILITY_WINDOW_MS,
} from './reset/constants.js';
import {
  beginSelfRefresh,
  formatSelfRefreshReport,
  runSelfRefresh,
  type SelfGitPort,
  type SelfRefreshClockPort,
  type SelfRefreshFsPort,
  type SelfTerminalPort,
} from './reset/self.js';
import type { IssuePayload } from './reset/reorient.js';
import type { CustomHarnessConfig } from '../utils/harness.js';
import { selfRefreshInvocation } from '../../lib/self-refresh-invocation.js';
import type { SelfRefreshOptions } from '../types.js';

// ============================================================================
// Entry point
// ============================================================================

/**
 * Re-exported from `reset/context.ts`, where the single implementation lives.
 * Kept as a named re-export so existing importers do not have to care which
 * module owns it — what matters is that there is exactly one.
 */
export { buildContextFsPort };

export async function selfRefresh(options: SelfRefreshOptions): Promise<void> {
  logger.header(options.begin ? 'Context Refresh — Begin' : 'Context Refresh');

  // ------------------------------------------------------------------
  // Flag validation, before anything reads state.
  // ------------------------------------------------------------------
  // Same reasoning `afx refresh` documents for its own flags: every one of
  // these tunes a SAFETY GATE, so a bad value does not degrade the run — it
  // disables a protection while still reporting success. `--min-bytes 0`
  // accepts an empty save; a non-positive stability window collapses the
  // two-observation check into one read.
  // FLOORS, not merely positivity. A small positive value neuters the gate it
  // configures while still reporting success — and `--delay 0.001` is the fatal
  // direction, because the re-entry and the clear then race for the same clean
  // prompt. If the re-entry lands first it is delivered and immediately wiped:
  // a cleared builder with nobody coming back.
  const minBytes = boundedInt(options.minBytes, '--min-bytes', MIN_ALLOWED_MIN_BYTES);
  const delaySeconds = boundedInt(
    options.delay,
    '--delay',
    MIN_ALLOWED_REENTRY_DELAY_SECONDS,
  );
  const stabilityWindowMs = boundedInt(
    options.stabilityWindow,
    '--stability-window',
    MIN_ALLOWED_STABILITY_WINDOW_MS,
  );
  const challengeMaxAgeMs = boundedInt(
    options.challengeMaxAge,
    '--challenge-max-age',
    MIN_ALLOWED_CHALLENGE_MAX_AGE_MS,
  );

  // ------------------------------------------------------------------
  // Identity — derived from the worktree, never supplied.
  // ------------------------------------------------------------------
  const workspace = detectWorkspaceRoot() ?? undefined;

  let builderId: string | null;
  try {
    builderId = detectCurrentBuilderId();
  } catch (err) {
    // BuilderIdResolutionError carries the specific reason (#1094). Surface it
    // verbatim: "could not resolve identity" alone would leave the operator
    // guessing between a stale worktree, a missing DB, and an unregistered row.
    fatal(err instanceof Error ? err.message : String(err));
    return;
  }

  if (!builderId) {
    fatal(
      'afx self-refresh must be run from inside a builder worktree — this is a builder ' +
        'refreshing ITSELF. To refresh a different builder from outside, use `afx refresh <builder>`.',
    );
    return;
  }

  // Look the row up scoped to the PARENT workspace, not `getConfig().workspaceRoot`.
  //
  // This is the one place `afx refresh`'s pattern cannot be copied. That command
  // runs from the main workspace root, where `getConfig().workspaceRoot` and the
  // workspace the registry rows are keyed by are the same directory, so
  // `findBuilderById` works. This one runs INSIDE `.builders/<id>/`, where
  // `findWorkspaceRoot()` returns the WORKTREE (it has its own `codev/`) while
  // rows are keyed by the parent — so `findBuilderById` would scope the query to
  // a workspace that owns no builders and report "no matching row" for every
  // valid builder.
  //
  // `detectWorkspaceRoot()` is the same resolver `detectCurrentBuilderId()` used
  // to derive the id a line above, so identity and lookup now agree by
  // construction rather than by coincidence.
  if (!workspace) {
    fatal(
      'Could not determine the parent workspace for this worktree. Refusing to refresh ' +
        'against unresolved state.',
    );
    return;
  }

  const builder = getBuilder(builderId, workspace);
  if (!builder) {
    fatal(
      `Resolved builder id '${builderId}' from this worktree, but no matching registry row ` +
        `exists in workspace ${workspace}. Refusing to refresh against unresolved state.`,
    );
    return;
  }
  if (!builder.worktree || !builder.branch) {
    fatal(
      `Builder '${builderId}' has an incomplete registry row (worktree='${builder.worktree}', ` +
        `branch='${builder.branch}'). Refusing to refresh against unresolved state.`,
    );
    return;
  }

  // The registry row must describe THIS worktree.
  //
  // `detectCurrentBuilderId` falls back to a tail-segment match for legacy rows,
  // so a row whose `worktree` points somewhere else can still resolve. Every
  // path downstream — the challenge, the state file, the re-orientation — is
  // built from `builder.worktree`, so a mismatch would read and write in a
  // DIFFERENT worktree and then abort with "state file missing", which sends the
  // reader looking for a save they did write, in a place nobody looked.
  // Path CONTAINMENT, not string prefix.
  //
  // `startsWith` is not a containment test: `/a/b-other` starts with `/a/b`, so
  // a registry row pointing at a sibling directory would sail through the very
  // check meant to catch a mismatched row. It also refuses legitimate runs when
  // one side is a symlink and the other is its physical target — the worktree
  // path in the registry and the one `process.cwd()` reports need not be spelled
  // the same way.
  //
  // `realpathSync` canonicalises both sides; `relative()` then answers the real
  // question — is cwd at or below the worktree — component by component rather
  // than character by character.
  if (!isInside(builder.worktree, process.cwd())) {
    fatal(
      `Registry row for '${builderId}' points at ${builder.worktree}, but this command is ` +
        `running in ${process.cwd()}. Refusing to refresh: every path below is built from the ` +
        `registry worktree, so continuing would read and write in the wrong tree and then fail ` +
        `with a misleading "state file missing".`,
    );
    return;
  }

  // NOTE: `getConfig().workspaceRoot` resolves to the WORKTREE here, not the
  // parent — that is the ambiguity that produced the registry-lookup defect
  // earlier in this phase. It is correct for the three uses below (loading the
  // worktree's own config, resolving its prompt templates, and reading its
  // forge config), all of which genuinely want worktree-local files. The
  // registry lookup above deliberately uses `workspace` instead.
  const config = getConfig();
  const userConfig = loadConfig(config.workspaceRoot);
  const fs = buildFsPort();

  // ------------------------------------------------------------------
  // begin — mint the challenge and print what to write.
  // ------------------------------------------------------------------
  if (options.begin) {
    // No Tower needed: begin writes one file and prints. Requiring a live Tower
    // here would make the harmless half of the handshake fail for a reason that
    // only matters to the destructive half.
    //
    // `--dry-run` is honoured here too. It is documented as writing and
    // consuming nothing, and minting a challenge would both write a file and
    // INVALIDATE any challenge already outstanding — so a rehearsal would
    // silently break the real handshake it was rehearsing.
    const result = beginSelfRefresh({
      fs: options.dryRun ? { ...fs, write: () => {} } : fs,
      clock: realClock,
      worktree: builder.worktree,
      boundary: options.boundary,
    });

    if (options.dryRun) {
      logger.info('DRY RUN — no challenge was written and none was invalidated.');
      logger.info(`Would write the challenge to: ${result.challengePath}`);
      logger.warn(
        `The nonce below (${result.nonce}) is ILLUSTRATIVE — no challenge carries it. A save ` +
          `written against it would be refused as wrong-nonce. Re-run without --dry-run to get a ` +
          `real one.`,
      );
      console.log('');
      console.log(result.saveRequest);
      return;
    }

    logger.success(`Challenge issued (${result.nonce}).`);
    logger.info(`Write your working state to: ${result.statePath}`);
    console.log('');
    console.log(result.saveRequest);
    console.log('');
    // The follow-up MUST carry --boundary through.
    //
    // Printing a bare `afx self-refresh` would hand the operator an instruction
    // that silently drops the stale-boundary guard: `expectedBoundary` becomes
    // undefined, and a challenge left over from an aborted refresh could then
    // clear the builder at a LATER boundary against a superseded save. The same
    // omission had already made the guard inert once, in porch's task text —
    // fixing that and leaving this would be the same mistake at a second
    // instructed workflow.
    logger.info(
      `When the file is written, run: ${selfRefreshInvocation(options.boundary).execute}`,
    );
    return;
  }

  // ------------------------------------------------------------------
  // execute — verify, assemble, schedule, clear.
  // ------------------------------------------------------------------
  // Checked before the dry-run branch too, deliberately. A rehearsal whose point
  // is "would this refresh proceed?" must answer honestly, and it would not
  // proceed with Tower down — reporting a clean dry run in that state would be
  // the rehearsal lying about the thing most likely to stop the real run.
  const client = new TowerClient();
  const tower = await checkTower(client);
  if (tower.state !== 'running') {
    fatal(
      `${tower.message}\nThe post-clear re-entry cannot be scheduled, so refusing to clear — ` +
        'a cleared builder with no re-entry is a builder nobody is coming back for.',
    );
    return;
  }

  let context: ReturnType<typeof resolveBuilderContext>;
  try {
    context = resolveBuilderContext({
      fs: buildContextFsPort(),
      builderId: builder.id,
      worktree: builder.worktree,
      branch: builder.branch,
      issueNumber: builder.issueNumber === undefined ? undefined : String(builder.issueNumber),
      taskText: builder.taskText,
      modeOverride: options.mode,
      customHarnesses: userConfig?.harness as Record<string, CustomHarnessConfig> | undefined,
    });
  } catch (err) {
    if (err instanceof HarnessCannotResetError) {
      fatal(harnessCannotRefreshMessage(err, options.boundary));
      return;
    }
    throw err;
  }

  const result = await runSelfRefresh({
    fs,
    clock: realClock,
    terminal: buildSelfTerminalPort(client, builder.id, workspace),
    git: buildGitPort(builder.worktree),
    context,
    buildSpawnPrompt: (protocol, templateContext) =>
      buildPromptFromTemplate(config, protocol, templateContext),
    buildResumeNotice,
    issue: await fetchIssuePayload(context.issueNumber, config.workspaceRoot),
    addendum: options.note,
    minBytes,
    stabilityWindowMs,
    challengeMaxAgeMs,
    reentryDelaySeconds: delaySeconds,
    dryRun: options.dryRun,
    allowDirty: options.allowDirty,
    // ALWAYS passed, never conditional. An optional guard that callers may omit
    // is a guard that protects nobody by default; when the caller has no
    // boundary, `undefined` is an explicit "no expectation" rather than a
    // forgotten argument.
    expectedBoundary: options.boundary,
  });

  console.log(formatSelfRefreshReport(result));

  if (result.outcome === 'dry-run') {
    // Report every side effect the real run WOULD have, not just the frame.
    // A rehearsal that shows one of three actions invites the reader to assume
    // the other two do not exist.
    console.log('');
    // The list must match `runSelfRefresh`'s real order, including the
    // challenge rewrite — that is a pre-clear write and a safety-critical one
    // (it is what makes the challenge single-use), not housekeeping. Omitting it
    // would tell a reader the rehearsal covers every mutation when it does not.
    // The consumed challenge is then left in place as porch's receipt (#1758),
    // so there is no deletion to list.
    logger.info(`WOULD WRITE             ${result.reorientPath}`);
    logger.info(`WOULD SEND              delayed re-entry (+${delaySeconds ?? DEFAULT_REENTRY_DELAY_SECONDS}s)`);
    logger.info('WOULD REWRITE           the challenge as consumed (porch reads it as the receipt)');
    logger.info('WOULD SEND              /clear as raw input to this terminal');
    console.log('');
    logger.info('--- inline re-entry (what would arrive after the clear) ---');
    console.log(result.payload?.inline ?? '');
    console.log('');
    logger.info(`--- long form that would be written to ${result.reorientPath} ---`);
    console.log(result.payload?.longForm ?? '');
    return;
  }

  if (result.outcome === 'aborted') {
    // Non-zero even though refusing is the SAFE outcome: silence here would let
    // a caller read "refused to clear" as "cleared and fine".
    process.exitCode = 1;
    return;
  }
}

// ============================================================================
// The refusal no retry can fix
// ============================================================================

/**
 * What to say when this builder's harness has no in-session clear.
 *
 * Porch serves an owed refresh again on every `porch next` until it is done or
 * skipped (#1758), and this refusal will repeat on every attempt. So at a porch
 * boundary the message hands over the skip with its reason already written,
 * rather than leaving the builder to circle. Run from inside the worktree, so
 * porch finds the project without an id.
 */
export function harnessCannotRefreshMessage(err: HarnessCannotResetError, boundary?: string): string {
  const head =
    `Harness '${err.harnessName}' has no in-session clear, so this builder cannot refresh ` +
    'itself. Nothing was cleared; your context is intact.';
  if (!boundary) return `${head}\n${err.message}`;
  return [
    head,
    `This refresh cannot be done. Record that, so porch stops serving it, then carry on:`,
    `  porch skip-refresh --reason "harness ${err.harnessName} has no in-session clear"`,
    '  porch next',
  ].join('\n');
}

// ============================================================================
// Flag validation
// ============================================================================

/**
 * Reject a safety flag that is non-numeric, fractional, or below its floor.
 *
 * Modelled on `afx refresh`'s guard and extended past it. That one checks
 * positivity, which is VALIDITY; these gates need SANITY. `--min-bytes 1`
 * reduces the substance check to "contains the nonce"; `--stability-window 1`
 * makes the sleep a single event-loop tick, which detects nothing; and
 * `--delay 0.001` risks the unrecoverable outcome the whole ordering exists to
 * avoid.
 *
 * Integers only, despite `Number` accepting `0.001` happily — every one of these
 * is a count of bytes, milliseconds or seconds, and a fractional value is a typo
 * rather than an intent.
 */
function boundedInt(
  raw: string | number | undefined,
  flag: string,
  floor: number,
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(parsed)) {
    fatal(`${flag} must be a whole number, got '${raw}'`);
  }
  if (parsed < floor) {
    fatal(
      `${flag} must be at least ${floor}, got '${raw}'. Values below that disable the ` +
        `protection this flag configures instead of failing loudly.`,
    );
  }
  return parsed;
}

// ============================================================================
// Port bindings
// ============================================================================

const realClock: SelfRefreshClockPort = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
  /**
   * Monotonic, deliberately distinct from `now()`.
   *
   * `Date.now()` can step forward under NTP, which would make the measured
   * stability gap satisfy the check when no real time had passed — spoofing the
   * measurement that was introduced precisely to stop the gap being asserted on
   * faith. Timestamps still use the wall clock, because `issuedAt` is compared
   * across processes.
   */
  monotonicNow: () => performance.now(),
};

function buildFsPort(): SelfRefreshFsPort {
  return {
    read: (p: string) => safeRead(p),
    sizeOf: (p: string) => {
      try {
        return statSync(p).size;
      } catch {
        return null;
      }
    },
    write: (p: string, content: string) => writeFileSync(p, content, 'utf-8'),
  };
}

/**
 * Is `child` the same directory as `parent`, or below it?
 *
 * Exported for test: the prefix-sibling case (`/a/b-other` inside `/a/b`) is not
 * reachable through the command without constructing a real directory pair, and
 * a containment predicate is worth pinning directly.
 *
 * Falls back to lexical resolution when `realpathSync` throws — a path that does
 * not exist yet cannot be canonicalised, and refusing on that basis would turn a
 * missing directory into a confusing identity error.
 */
export function isInside(parent: string, child: string): boolean {
  const canon = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };

  const rel = relative(canon(parent), canon(child));
  // '' means the same directory; anything starting with '..' escapes it; an
  // absolute result means the two share no root at all.
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function safeRead(p: string): string | null {
  try {
    return readFileSync(p, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Tracked-changes check.
 *
 * `--quiet` + exit code, not porcelain parsing: we want the single boolean
 * "are there uncommitted TRACKED changes", and `git diff --quiet` answers it
 * without us classifying paths. Untracked files are invisible to it, which is
 * the behaviour the gate wants — the worktree legitimately carries untracked
 * `.builder-*` scaffold, including the two files this very command writes.
 */
function buildGitPort(worktree: string): SelfGitPort {
  return {
    hasUncommittedTrackedChanges(): boolean {
      for (const args of [
        ['diff', '--quiet'],
        ['diff', '--cached', '--quiet'],
      ]) {
        try {
          execFileSync('git', args, { cwd: worktree, stdio: 'ignore' });
        } catch {
          return true; // non-zero exit = differences exist
        }
      }
      return false;
    },
  };
}

/**
 * The two ways this command touches its own terminal.
 *
 * NOTE the deliberate absence of anything else. Phase 3's review established
 * that `scheduleReentry` must remain the ONLY Tower call before the clear: a
 * call added later in the sequence could fail once the context is already gone,
 * and there would be nothing left to report it to.
 */
function buildSelfTerminalPort(
  client: TowerClient,
  selfId: string,
  workspace: string | undefined,
): SelfTerminalPort {
  return {
    /**
     * A normal, formatted message with `deliverAfter`.
     *
     * Not `raw`: this is prose the harness should render as a message. And not a
     * bare timer — `--delay` persists the body to the durable mailbox at request
     * time, so it survives a Tower restart, and the render gate holds it until
     * the prompt is verifiably clean.
     */
    async scheduleReentry(message: string, delaySeconds: number) {
      const result = await client.sendMessage(selfId, message, {
        from: selfId,
        workspace,
        fromWorkspace: workspace,
        deliverAfter: delaySeconds,
      });
      if (!result.ok) throw new Error(result.error || 'Re-entry scheduling failed');
      // `ok` alone is not enough: a Tower that does not honour `deliverAfter`
      // reports success and delivers the frame IMMEDIATELY, which turns the
      // re-entry and the not-yet-sent `/clear` into the race the spec calls the
      // damaging direction — the frame lands, the clear wipes it, and nobody
      // comes back.
      //
      // Version skew is the realistic cause and it is about to matter: the live
      // run in Phase 8 drives a subject builder whose Tower may predate this.
      // Throwing here aborts BEFORE the clear, so an old Tower costs a refused
      // refresh rather than a lost builder.
      if (result.scheduled !== true) {
        throw new Error(
          'Tower accepted the re-entry but did not schedule it (no `scheduled` flag). ' +
            'That means it would be delivered immediately and then wiped by the clear. ' +
            'Refusing to continue — a Tower that ignores deliverAfter cannot be used for a ' +
            'self-refresh.',
        );
      }
    },
    /**
     * `raw: true`, NOT `escape: true` — the same trap `afx refresh` documents.
     *
     * Tower's escape route writes a hardcoded ESC and discards the body, so
     * binding this to `escape` would turn `/clear` into an interrupt: the run
     * would report success while the builder kept its entire context.
     */
    async sendRaw(text: string) {
      const result = await client.sendMessage(selfId, text, {
        from: selfId,
        workspace,
        fromWorkspace: workspace,
        raw: true,
      });
      if (!result.ok) throw new Error(result.error || 'Raw write failed');
    },
  };
}

// ============================================================================
// Issue metadata
// ============================================================================

async function fetchIssuePayload(
  issueNumber: string | undefined,
  workspaceRoot: string,
): Promise<IssuePayload | undefined> {
  if (!issueNumber) return undefined;
  try {
    const issue = await fetchForgeIssue(issueNumber, {
      cwd: workspaceRoot,
      forgeConfig: loadForgeConfig(workspaceRoot),
    });
    if (!issue) return undefined;
    return {
      number: issueNumber,
      title: issue.title,
      body: issue.body || '(No description provided)',
    };
  } catch {
    // A missing issue is surfaced inside the re-orientation itself, with a
    // recovery instruction. Failing the whole refresh over unreachable issue
    // metadata would trade a complete refresh for a cosmetic one.
    return undefined;
  }
}
