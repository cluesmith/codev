/**
 * Context-refresh boundary resolution and task emission (Spec 1470).
 *
 * ## What a boundary is, and why it is recorded rather than inferred
 *
 * A boundary is a moment porch already transitions the state machine, at which a
 * builder's context can be discarded without losing anything: the spec, the plan,
 * `status.yaml`, the thread narrative and git carry the durable state, so a
 * refreshed builder re-orients from disk rather than from memory.
 *
 * The refresh is DESTRUCTIVE — it ends in `/clear`, which has no undo — so it must
 * clear at most once per boundary. Porch transitions can loop: issue #1408 saw
 * verify-approval reset every plan phase back to `pending`, which would replay
 * every plan-phase advance. A side effect that wipes context cannot be guarded by
 * inferring "we must already have done this" from phase or iteration; it has to be
 * a RECORDED FACT. That is what `context_refreshes` in `status.yaml` is.
 *
 * ## Where offered-once actually comes from
 *
 * Not from a lock or a guard, but from control flow. Each transition site mutates
 * the phase fields AND appends the boundary record in ONE `writeStateAndCommit`,
 * then returns the refresh task INSTEAD of recursing into `next()`. A transition
 * re-walked later finds the boundary recorded ({@link isRecorded}) and offers
 * nothing. There is no window in which the record and the transition disagree,
 * because they are the same write.
 *
 * ## Offered is not done (#1758)
 *
 * The boundary is recorded when the task is OFFERED, and that record is what
 * stops a transition offering it twice. It is not a record that the refresh
 * happened. Until porch records an outcome, the boundary is OWED and `porch
 * next` serves the refresh task again instead of the next build task. Two
 * outcomes end it:
 *
 *   - DONE (`acknowledged_at`): porch found the receipt `afx self-refresh` leaves
 *     as it clears, its challenge marked consumed for this boundary. The builder
 *     side still never writes `status.yaml`; porch reads the receipt on the
 *     builder's next `porch next` and records it.
 *   - SKIPPED (`skipped_at` + `skip_reason`): `porch skip-refresh`, for a refresh
 *     that cannot be done or that the architect said to pass over.
 *
 * Before #1758 the offer WAS the outcome, and the next `porch next` stamped
 * `acknowledged_at` because a builder had asked for work. So a re-run that
 * skipped past the task consumed the boundary and showed it done. Records from
 * then carry `at`, not `offered_at`, and are read under that contract: never
 * served again, outcome not recorded.
 *
 * Clears stay at most one per boundary: a refresh that clears leaves the receipt
 * that settles its boundary, and one that refuses clears nothing.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { selfRefreshInvocation } from '../../lib/self-refresh-invocation.js';
import {
  CHALLENGE_FILE_NAME,
  DEFAULT_REENTRY_DELAY_SECONDS,
} from '../../agent-farm/commands/reset/constants.js';
import type { ContextRefreshConfig, PorchTask, ProjectState, Protocol } from './types.js';

// ============================================================================
// Boundary identifiers
// ============================================================================

/**
 * Identifier for entering a protocol phase.
 *
 * Derived from the transition rather than from a configured label, so the record
 * in `status.yaml` cannot drift from the event that produced it.
 */
export function enterBoundary(phaseId: string): string {
  return `enter:${phaseId}`;
}

/** Identifier for advancing INTO a given plan phase. */
export function planPhaseBoundary(planPhaseId: string): string {
  return `plan-phase:${planPhaseId}`;
}

// ============================================================================
// Declaration lookup
// ============================================================================

/**
 * Is a phase-entry boundary declared for this protocol?
 *
 * Inspects the FIELDS, never the presence of the `context_refresh` object.
 * `context_refresh: {}` is valid and declares nothing, so a truthiness check on
 * the object would report every boundary as declared for a protocol that opted
 * into none of them.
 */
export function declaresEnter(protocol: Protocol, phaseId: string): boolean {
  const config: ContextRefreshConfig | undefined = protocol.context_refresh;
  return Array.isArray(config?.on_enter) && config.on_enter.includes(phaseId);
}

/** Is the plan-phase-advance boundary declared for this protocol? */
export function declaresPlanPhaseAdvance(protocol: Protocol): boolean {
  return protocol.context_refresh?.on_plan_phase_advance === true;
}

// ============================================================================
// The record
// ============================================================================

export type RefreshRecord = NonNullable<ProjectState['context_refreshes']>[number];

/** Has this boundary been offered to this project, under either contract? */
export function isRecorded(state: ProjectState, boundary: string): boolean {
  return (state.context_refreshes ?? []).some(r => r.boundary === boundary);
}

/**
 * Record the offer on the state object.
 *
 * Mutates rather than writing: the caller folds this into the SAME
 * `writeStateAndCommit` as the transition itself, which is what makes the record
 * and the transition atomic. A separate write here would open exactly the window
 * this design closes.
 */
export function recordOffer(state: ProjectState, boundary: string, now: string): void {
  if (!state.context_refreshes) state.context_refreshes = [];
  if (isRecorded(state, boundary)) return;
  state.context_refreshes.push({ boundary, offered_at: now });
}

/** When the boundary was offered: `offered_at`, or a legacy record's `at`. */
export function offeredAt(record: RefreshRecord): string | undefined {
  return record.offered_at ?? record.at;
}

/**
 * What porch knows about a boundary.
 *
 * `legacy` is a record written before #1758 (`at`, no `offered_at`), when the
 * offer and the outcome were one fact. It is never served again, and porch
 * cannot say whether it ran: its `acknowledged_at`, if any, meant only that a
 * builder asked for work afterwards.
 */
export type RefreshOutcome = 'done' | 'skipped' | 'owed' | 'legacy';

export function refreshOutcome(record: RefreshRecord): RefreshOutcome {
  if (record.offered_at === undefined) return 'legacy';
  if (record.skipped_at !== undefined) return 'skipped';
  if (record.acknowledged_at !== undefined) return 'done';
  return 'owed';
}

/**
 * The boundary whose refresh is owed, if any: offered, neither done nor skipped.
 *
 * At most one exists in practice. While one is owed `porch next` serves it and
 * makes no transition, so no second boundary can be offered behind it.
 */
export function owedRefresh(state: ProjectState): RefreshRecord | undefined {
  return (state.context_refreshes ?? []).find(r => refreshOutcome(r) === 'owed');
}

// ============================================================================
// The receipt
// ============================================================================

/**
 * Where `afx self-refresh` leaves its receipt: the challenge file, at the root
 * of the worktree that owns `status.yaml`.
 */
export function refreshReceiptPath(root: string): string {
  return join(root, CHALLENGE_FILE_NAME);
}

export type ReceiptCheck = { done: true } | { done: false; why: string };

/**
 * Has the owed refresh been done? Porch's only evidence is the receipt.
 *
 * `afx self-refresh` marks its challenge consumed (`consumedAt`) before it sends
 * the clear, and leaves it in place. A consumed challenge naming this boundary,
 * consumed after the offer, is that run's report of success. The mark precedes
 * the clear, so an ambiguous `clear-failed` also reads as done: counting it
 * avoids a second clear of a context that may already be gone.
 *
 * Anything short of that leaves the boundary owed, and `why` says which, so the
 * served task can tell the builder what porch could not see.
 */
export function checkRefreshReceipt(root: string, record: RefreshRecord): ReceiptCheck {
  const receiptPath = refreshReceiptPath(root);
  let raw: string;
  try {
    raw = readFileSync(receiptPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        done: false,
        why:
          `There is no refresh receipt at \`${receiptPath}\`. Either this refresh has not run, or ` +
          'the receipt was removed after it ran: by hand, or by an `afx` older than this porch, ' +
          'which deletes it as it clears.',
      };
    }
    return {
      done: false,
      why: `The refresh receipt at \`${receiptPath}\` could not be read: ${(err as Error).message}.`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { done: false, why: `The refresh receipt at \`${receiptPath}\` is not valid JSON.` };
  }
  const receipt = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;

  if (receipt.boundary !== record.boundary) {
    const named = typeof receipt.boundary === 'string' ? `\`${receipt.boundary}\`` : 'no boundary';
    return {
      done: false,
      why:
        `The refresh receipt at \`${receiptPath}\` is for ${named}, not \`${record.boundary}\`, ` +
        'so it is not evidence of this refresh.',
    };
  }
  if (typeof receipt.consumedAt !== 'number') {
    return {
      done: false,
      why:
        'A refresh for this boundary was begun but did not reach its clear (its execute step has ' +
        `not run, or refused): the challenge at \`${receiptPath}\` is not marked consumed.`,
    };
  }
  // An offer time porch cannot parse does not reject the receipt: the boundary
  // and the consumed mark already tie it to this refresh.
  const offered = Date.parse(offeredAt(record) ?? '');
  if (!Number.isNaN(offered) && receipt.consumedAt < offered) {
    return {
      done: false,
      why: `The refresh receipt at \`${receiptPath}\` was consumed before this boundary was offered.`,
    };
  }
  return { done: true };
}

/**
 * How long a refresh may legitimately take before silence means trouble.
 *
 * A refresh is not instant: the builder writes a save (minutes, for a real one),
 * the re-entry is held by Tower for {@link DEFAULT_REENTRY_DELAY_SECONDS}, the
 * mailbox waits for a clean prompt, and only then does the builder run `porch
 * next`. Ten minutes is comfortably past all of that and still far sooner than a
 * human would otherwise notice a builder sitting cleared and idle.
 */
export const REFRESH_STALL_GRACE_MS = 10 * 60 * 1000;

/**
 * Boundaries offered and still owed — the raw fact, no timing applied.
 *
 * Legacy records are not here: under the contract they were written with, the
 * offer consumed them, so nothing about them is owed.
 *
 * Use this for HISTORY. For deciding whether to warn a human, use
 * {@link stalledRefreshes}, which adds the grace period.
 */
export function owedRefreshes(
  state: ProjectState,
): Array<{ boundary: string; at: string }> {
  return (state.context_refreshes ?? [])
    .filter(r => refreshOutcome(r) === 'owed')
    .map(r => ({ boundary: r.boundary, at: offeredAt(r) ?? '' }));
}

/**
 * Owed boundaries old enough that silence is a problem.
 *
 * ## Why a grace period
 *
 * A healthy refresh is owed for a few minutes: the builder writes its save,
 * clears, and comes back through the delayed re-entry. Warning on any owed
 * boundary would fire on every one of them. Past the grace period the boundary
 * means one of two things a human should know: the builder has not run the
 * refresh, or it cleared and nothing brought it back.
 *
 * A signal that fires during normal operation is not a signal.
 */
export function stalledRefreshes(
  state: ProjectState,
  now: number,
  graceMs = REFRESH_STALL_GRACE_MS,
): Array<{ boundary: string; at: string; ageMs: number }> {
  return owedRefreshes(state)
    .map(r => ({ ...r, ageMs: now - Date.parse(r.at) }))
    // An unparseable timestamp yields NaN, and every NaN comparison is false —
    // so it would never warn. Treat it as stalled rather than silently ignoring
    // it: a record we cannot age is a record we cannot vouch for.
    .filter(r => Number.isNaN(r.ageMs) || r.ageMs >= graceMs);
}

// ============================================================================
// Decision
// ============================================================================

/**
 * Should this transition offer a refresh at `boundary`: declared, and never offered?
 *
 * Deliberately does NOT consider how much context the builder has used. The spec
 * fixes always-fire-at-configured-boundaries over threshold triggering:
 * thresholds would need harness introspection porch does not have, and would make
 * the behavior non-deterministic and untestable. An unnecessary refresh at a
 * clean boundary costs a re-read of artifacts the builder can already see.
 */
export function shouldRefresh(
  state: ProjectState,
  declared: boolean,
  boundary: string,
): boolean {
  return declared && !isRecorded(state, boundary);
}

// ============================================================================
// The task
// ============================================================================

/**
 * The single task emitted at a boundary, and served again while it is owed.
 *
 * Deliberately does NOT instruct `porch done`. A refresh is not a build: `porch
 * done` would validate checks and advance the build state, which is wrong at a
 * moment when nothing was built. The builder refreshes and then re-enters through
 * `porch next`, which is also what the post-clear re-entry frame says — so both
 * paths converge on the same next command whether or not the clear lands.
 *
 * `owedBecause` is set when the task is served AGAIN: it says what porch could
 * not see, so a builder that did refresh (and whose receipt is gone) records
 * that instead of clearing a second time.
 */
export function buildRefreshTask(
  boundary: string,
  projectId: string,
  owedBecause?: string,
): PorchTask {
  // Single source: see `lib/self-refresh-invocation.ts` for why this is not
  // typed out here. Two hand-written copies have already dropped the flag.
  const invocation = selfRefreshInvocation(boundary);
  const skip = (reason: string) => `porch skip-refresh ${projectId} --reason "${reason}"`;
  const lines = [`CONTEXT REFRESH BOUNDARY: \`${boundary}\``, ''];
  if (owedBecause) {
    lines.push(
      `This refresh is still owed. ${owedBecause}`,
      '',
      'If you have not refreshed at this boundary, run the procedure below. If you HAVE (your',
      'context was cleared and you came back through the automatic re-entry), do not refresh',
      'a second time. Record what happened instead:',
      '',
      '```bash',
      skip(`refreshed at ${boundary}; porch could not read the receipt`),
      '```',
      '',
    );
  }
  lines.push(
    'You have reached a protocol boundary where your context can be safely refreshed.',
    'Your durable state is already on disk — the spec, the plan, `status.yaml`, your',
    'thread narrative and git history — so a fresh context re-orients from artifacts',
    'rather than from memory.',
    '',
    'Run the builder-refresh procedure:',
    '',
    '```bash',
    `${invocation.begin}   # issue the challenge`,
    '# ...write your working state to the file it names...',
    `${invocation.execute}   # verify, then clear and re-orient`,
    '```',
    '',
    'Pass `--boundary` on BOTH commands. It binds the challenge to this boundary, so a',
    'challenge left behind by an aborted refresh cannot be used to clear you at a later',
    'one — against a save describing work that has since moved on.',
    '',
    'If your harness provides the `/builder-refresh` skill, invoke that instead — it',
    'sequences the same steps.',
    '',
    'IMPORTANT:',
    '- Every `porch next` serves this task again until the refresh is done or skipped.',
    '  Porch records it done when it finds the receipt the execute step leaves as it clears.',
    '- Do NOT run `porch done` for this task. A refresh is not a build.',
    '- If the refresh REFUSES (it fails safe rather than clearing on an unverified',
    '  save), you keep your context. Fix what it names and run both commands again.',
    '- Skip only a refresh that cannot be done (a refusal you cannot fix) or one the',
    `  architect told you to pass over: \`${skip('<why>')}\`.`,
    '  The reason is shown in `porch status`; tell the architect.',
    `- A harness with no in-session clear cannot refresh; self-refresh refuses and says so. Run: \`${skip('harness has no in-session clear')}\`.`,
    '- After a successful refresh your next instruction arrives automatically. It will',
    '  tell you to run `porch next`.',
  );
  return {
    subject: 'Refresh your context',
    activeForm: 'Refreshing context',
    description: lines.join('\n'),
    sequential: true,
  };
}
