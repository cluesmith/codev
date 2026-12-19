/**
 * Overview endpoint for Tower dashboard Work view.
 * Spec 0126: Project Management Rework — Phase 4
 *
 * Aggregates builder state, cached PR list, and cached issue backlog
 * into a single JSON response for the dashboard. Supports degraded
 * mode when the `gh` CLI is unavailable.
 */

import fs from 'node:fs';
import path from 'node:path';
import { UNCATEGORIZED_AREA } from '@cluesmith/codev-sdk/constants';
import {
  fetchForOverview,
  overviewBackend,
  overviewPlan,
  parseLinkedIssue,
  parseLabelDefaults,
  parseArea,
} from '../../lib/github.js';
import type { ForgePR, ForgeIssueListItem, OverviewConcept } from '../../lib/github.js';
import type { MergedPrItem, OverviewBundleOpen, OverviewBundleRecent, OverviewBundleSections } from '../../lib/forge-contracts.js';
import { ForgeRateLimiter, budgetKeyFor, type RateLimitProbe } from '../../lib/forge-rate-limit.js';
import { loadProtocol } from '../../commands/porch/protocol.js';
import { ResolvedEnrichmentCache } from './resolved-enrichment-cache.js';
import type {
  PlanPhase,
  OverviewBuilder,
  OverviewPR,
  OverviewBacklogItem,
  OverviewRecentlyClosed,
  OverviewData,
  IssueIdKind,
  HeldAgentReason,
} from '@cluesmith/codev-types';
import Database from 'better-sqlite3';
import { openDatabase } from '../../lib/sqlite.js';
import { getGlobalDbPath } from '../db/index.js';
import { countHeldForRelease, heldSummaryForWorkspace } from '../db/mailbox.js';
import { countWaitingForPeer } from '../peer/surfaces.js';
import { normalizeWorkspacePath } from './tower-utils.js';
import { CANONICAL_KEY_SOURCE, ISSUE_KEY_SOURCE, canonicalIssueId, isIssueKey } from '../../lib/issue-id.js';
import { resolveIssueIdKind, loadForgeConfig, resolveForgeBackend } from '../../lib/forge.js';
import { gateEnded, gatePrNumber, prStateFromLists, prStateWords, type PrState } from '../../lib/pr-state.js';
import { RATE_LIMITED_REASON, readPrState } from '../../lib/pr-state-read.js';
import { LIST_TTL_MS, SEARCH_TTL_MS, USER_TTL_MS, INVALIDATE_DEBOUNCE_MS, OPEN_PR_STATE_TTL_MS } from '../../lib/overview-budget.js';
import { buildAgentName } from '../utils/agent-names.js';
import { builderLaunchFields } from '../utils/builder-launch-record.js';
import { readEstimate, type EstimateRecord } from '../../lib/builder-estimate.js';
import { isUtcInstant } from '../../lib/utc-instant.js';
import { getBuilder } from '../state.js';
import { SharedBuilds } from './shared-builds.js';

export { SHARED_BUILD_REUSE_MS, SHARED_BUILD_INFLIGHT_LIMIT_MS } from './shared-builds.js';

// =============================================================================
// Status YAML parser (lightweight, no library dependency)
// =============================================================================

interface ParsedStatus {
  id: string;
  title: string;
  protocol: string;
  phase: string;
  currentPlanPhase: string;
  gates: Record<string, string>;
  gateRequestedAt: Record<string, string>;
  gateApprovedAt: Record<string, string>;
  /** Spec 1229 (contract 1): each gate's recorded `pr`, the PR it decides; absent for a legacy gate. */
  gatePr: Record<string, number>;
  planPhases: PlanPhase[];
  startedAt: string;
  /**
   * Spec 2492: porch's `phase_since`, when the current phase (or plan phase) began; `null` when the
   * state carries none (written by an older porch) or carries something that is not a UTC instant.
   */
  phaseSince: string | null;
  /**
   * Mirror of porch's `pr_ready_for_human` status.yaml field (Issue #872).
   * `null` when the field is absent in the yaml (legacy state from before
   * the field shipped) so `derivePrReady` can choose between the explicit
   * value and the v3.1.3 fallback derivation.
   */
  prReadyForHuman: boolean | null;
  /**
   * Whether the PR tied to the current `pr` gate has already been merged
   * (Issue #966). Read from the LAST entry of porch's `pr_history` list — the
   * most-recent PR is the one the current `pr` gate was requested for. The
   * last-entry semantics handle SPIR/PIR checkpoint workflows where an earlier
   * PR merged but a later PR is still open and awaiting review.
   *
   * `derivePrReady` consults this so a merged-but-gate-still-pending builder
   * (porch left the gate pending after an out-of-band merge — see #966) no
   * longer reads as a PR awaiting human review. Defaults to `false` when
   * `pr_history` is absent or its last entry has no `merged: true`.
   */
  merged: boolean;
  /**
   * Spec 2045: the `pr_number` of the LAST `pr_history` entry, the entry `merged` is read from;
   * `null` when `pr_history` is absent or its last entry has no number.
   */
  prNumber: number | null;
}

/**
 * Parse a porch status.yaml file into structured data.
 * Uses line-based parsing (same pattern as gate-status.ts).
 */
export function parseStatusYaml(content: string): ParsedStatus {
  const result: ParsedStatus = {
    id: '',
    title: '',
    protocol: '',
    phase: '',
    currentPlanPhase: '',
    gates: {},
    gateRequestedAt: {},
    gateApprovedAt: {},
    gatePr: {},
    planPhases: [],
    startedAt: '',
    phaseSince: null,
    prReadyForHuman: null,
    merged: false,
    prNumber: null,
  };

  const lines = content.split('\n');
  let section: 'none' | 'gates' | 'plan_phases' | 'pr_history' = 'none';
  let currentGate = '';
  let currentPlanPhase: Partial<PlanPhase> | null = null;

  for (const line of lines) {
    // Top-level scalar fields
    const idMatch = line.match(/^id:\s*'?(\S+?)'?\s*$/);
    if (idMatch) { result.id = idMatch[1]; section = 'none'; continue; }

    const titleMatch = line.match(/^title:\s*(\S.*?)\s*$/);
    if (titleMatch) { result.title = titleMatch[1]; section = 'none'; continue; }

    const protocolMatch = line.match(/^protocol:\s*(\S+)/);
    if (protocolMatch) { result.protocol = protocolMatch[1]; section = 'none'; continue; }

    const phaseMatch = line.match(/^phase:\s*(\S+)/);
    if (phaseMatch) { result.phase = phaseMatch[1]; section = 'none'; continue; }

    const planPhaseMatch = line.match(/^current_plan_phase:\s*(\S+)/);
    if (planPhaseMatch) { result.currentPlanPhase = planPhaseMatch[1]; section = 'none'; continue; }

    const startedMatch = line.match(/^started_at:\s*'?(.+?)'?\s*$/);
    if (startedMatch) { result.startedAt = startedMatch[1]; section = 'none'; continue; }

    const phaseSinceMatch = line.match(/^phase_since:\s*'?(.+?)'?\s*$/);
    if (phaseSinceMatch) {
      result.phaseSince = isUtcInstant(phaseSinceMatch[1]) ? phaseSinceMatch[1] : null;
      section = 'none';
      continue;
    }

    const prReadyMatch = line.match(/^pr_ready_for_human:\s*(true|false)\s*$/);
    if (prReadyMatch) {
      result.prReadyForHuman = prReadyMatch[1] === 'true';
      section = 'none';
      continue;
    }

    // Section headers
    if (/^gates:\s*$/.test(line)) {
      if (currentPlanPhase) { pushPlanPhase(result, currentPlanPhase); currentPlanPhase = null; }
      section = 'gates';
      continue;
    }

    if (/^plan_phases:\s*$/.test(line)) {
      section = 'plan_phases';
      continue;
    }

    if (/^pr_history:\s*$/.test(line)) {
      if (currentPlanPhase) { pushPlanPhase(result, currentPlanPhase); currentPlanPhase = null; }
      section = 'pr_history';
      continue;
    }

    // Stop section at next top-level key
    if (/^\S/.test(line) && line.trim() !== '') {
      if (currentPlanPhase) { pushPlanPhase(result, currentPlanPhase); currentPlanPhase = null; }
      section = 'none';
    }

    // Gates section
    if (section === 'gates') {
      const gateNameMatch = line.match(/^\s{2}(\S+):\s*$/);
      if (gateNameMatch) {
        currentGate = gateNameMatch[1];
        continue;
      }

      const statusMatch = line.match(/^\s{4}status:\s*(\S+)/);
      if (statusMatch && currentGate) {
        result.gates[currentGate] = statusMatch[1];
      }

      const requestedMatch = line.match(/^\s{4}requested_at:\s*'?(.+?)'?\s*$/);
      if (requestedMatch && currentGate) {
        const val = requestedMatch[1];
        if (val !== 'null' && val !== '~') {
          result.gateRequestedAt[currentGate] = val;
        }
      }

      const approvedMatch = line.match(/^\s{4}approved_at:\s*'?(.+?)'?\s*$/);
      if (approvedMatch && currentGate) {
        const val = approvedMatch[1];
        if (val !== 'null' && val !== '~') {
          result.gateApprovedAt[currentGate] = val;
        }
      }

      const gatePrMatch = line.match(/^\s{4}pr:\s*'?(\d+)'?\s*$/);
      if (gatePrMatch && currentGate) {
        result.gatePr[currentGate] = Number(gatePrMatch[1]);
      }
    }

    // Plan phases section
    if (section === 'plan_phases') {
      const itemIdMatch = line.match(/^\s{2}-\s+id:\s*(\S+)/);
      if (itemIdMatch) {
        if (currentPlanPhase) { pushPlanPhase(result, currentPlanPhase); }
        currentPlanPhase = { id: itemIdMatch[1] };
        continue;
      }

      const itemTitleMatch = line.match(/^\s{4}title:\s*(.+?)\s*$/);
      if (itemTitleMatch && currentPlanPhase) {
        currentPlanPhase.title = itemTitleMatch[1];
        continue;
      }

      const itemStatusMatch = line.match(/^\s{4}status:\s*(\S+)/);
      if (itemStatusMatch && currentPlanPhase) {
        currentPlanPhase.status = itemStatusMatch[1];
        continue;
      }
    }

    // pr_history section (#966). Each list item is one PR/stage. We only need the
    // merged status and number (Spec 2045) of the LAST entry (the PR the current
    // `pr` gate was requested for). On a new list item we reset both to their
    // defaults (`false`, `null`); a `merged: true` or `pr_number: N` line within the
    // entry sets them. The final values therefore reflect the last entry — so an
    // earlier merged checkpoint PR followed by a later still-open PR correctly
    // reads as not-merged, with the later PR's number.
    if (section === 'pr_history') {
      const itemStartMatch = line.match(/^\s{2}-\s+(.*)$/);
      if (itemStartMatch) {
        result.merged = false;
        result.prNumber = null;
        // The dash line carries the entry's first key/value; handle the (unusual)
        // case where that first key is `merged` or `pr_number` itself.
        const firstKv = itemStartMatch[1].match(/^merged:\s*(true|false)\s*$/);
        if (firstKv) result.merged = firstKv[1] === 'true';
        const firstNumber = itemStartMatch[1].match(/^pr_number:\s*'?(\d+)'?\s*$/);
        if (firstNumber) result.prNumber = Number(firstNumber[1]);
        continue;
      }

      const mergedMatch = line.match(/^\s{4}merged:\s*(true|false)\s*$/);
      if (mergedMatch) {
        result.merged = mergedMatch[1] === 'true';
        continue;
      }

      const numberMatch = line.match(/^\s{4}pr_number:\s*'?(\d+)'?\s*$/);
      if (numberMatch) {
        result.prNumber = Number(numberMatch[1]);
        continue;
      }
    }
  }

  // Flush last plan phase if we were in that section
  if (currentPlanPhase) { pushPlanPhase(result, currentPlanPhase); }

  return result;
}

function pushPlanPhase(result: ParsedStatus, partial: Partial<PlanPhase>): void {
  if (partial.id) {
    result.planPhases.push({
      id: partial.id,
      title: partial.title || '',
      status: partial.status || 'pending',
    });
  }
}

// =============================================================================
// Progress and blocked detection
// =============================================================================

/**
 * Calculate progress percentage (0-100) based on protocol phase.
 *
 * SPIR/spider: nuanced sub-progress with gate awareness and plan phase tracking.
 * Other protocols: even split derived from protocol.json phases array.
 */
export function calculateProgress(parsed: ParsedStatus, workspaceRoot?: string): number {
  const protocol = parsed.protocol;

  if (protocol === 'spir' || protocol === 'spider' || protocol === 'aspir') {
    return calculateSpirProgress(parsed);
  }

  if (!protocol || !workspaceRoot) return 0;

  // Load phase list dynamically from protocol.json
  const phases = loadProtocolPhases(workspaceRoot, protocol);
  if (!phases) return 0;

  return calculateEvenProgress(parsed.phase, phases);
}

function calculateSpirProgress(parsed: ParsedStatus): number {
  const gateRequested = (gate: string) =>
    parsed.gates[gate] === 'pending' && !!parsed.gateRequestedAt[gate];

  switch (parsed.phase) {
    case 'specify':
      return gateRequested('spec-approval') ? 20 : 10;
    case 'plan':
      return gateRequested('plan-approval') ? 45 : 35;
    case 'implement': {
      // A phase a human skipped (#1900) is dropped from the plan: it counts in
      // neither the total nor the completed — matching the builder card's (n/m).
      const phases = parsed.planPhases.filter(p => p.status !== 'skipped');
      const total = phases.length;
      if (total === 0) return 70;
      const completed = phases.filter(p => p.status === 'complete').length;
      return 50 + Math.round((completed / total) * 40);
    }
    case 'review':
      return gateRequested('pr') ? 95 : 92;
    case 'verify':
      return 98;
    case 'verified':
    case 'complete': // backward compat
      return 100;
    default:
      return 0;
  }
}

/**
 * Even-split progress for protocols with fixed phase lists.
 * Each phase gets an equal share of 100%, with 'verified'/'complete' always = 100.
 */
export function calculateEvenProgress(phase: string, phases: string[]): number {
  if (phase === 'verified' || phase === 'complete') return 100;
  const idx = phases.indexOf(phase);
  if (idx === -1) return 0;
  return Math.round(((idx + 1) / (phases.length + 1)) * 100);
}

/** Cache of protocol phase IDs keyed by protocol name */
const protocolPhaseCache = new Map<string, string[]>();

/**
 * Load phase IDs from a protocol's protocol.json file.
 * Cached per protocol name for the lifetime of the process.
 */
function loadProtocolPhases(workspaceRoot: string, protocolName: string): string[] | null {
  const cached = protocolPhaseCache.get(protocolName);
  if (cached) return cached;

  try {
    const protocol = loadProtocol(workspaceRoot, protocolName);
    const phases = protocol.phases.map(p => p.id);
    protocolPhaseCache.set(protocolName, phases);
    return phases;
  } catch {
    return null;
  }
}

/**
 * Detect if a builder is blocked on a gate (requested but not approved).
 *
 * Generic over gate names (#1777): ANY gate in `status.yaml` with
 * `status: pending` and a `requested_at` timestamp is a human gate porch is
 * holding the lane at, so it surfaces on `OverviewBuilder.blocked` and the
 * downstream UIs (VSCode Agents tree/toast/status bar, dashboard
 * NeedsAttentionList, Tower hub attention rows) whatever protocol emitted it.
 * The earlier allowlist made EXPERIMENT's `experiment-complete` (and
 * MAINTAIN/RESEARCH's gates) invisible.
 *
 * `GATE_LABELS` supplies display labels and the scan priority for the bundled
 * gates; an unlisted gate is still detected, labelled from its own name.
 */
const GATE_LABELS: Record<string, string> = {
  'spec-approval': 'spec review',
  'plan-approval': 'plan review',
  'dev-approval': 'dev review',
  'pr': 'PR review',
  // Post-merge human gate on SPIR/ASPIR's `verify` phase (#927). A pending
  // verify-approval genuinely needs human action, so it surfaces wherever
  // `detectBlocked` is consumed (dashboard gate rows, VSCode tree/toast/status
  // bar). The `pr` gate stays mapped here too (VSCode depends on it); the
  // dashboard alone excludes `pr` from its gate rows since it renders PR rows.
  'verify-approval': 'verify review',
  'experiment-complete': 'experiment review',
  'maintain-complete': 'maintenance review',
  'scope-approval': 'scope review',
  'research-complete': 'research review',
};

/** Display label for a gate: the mapped label, else derived from its name. */
function gateLabel(gate: string): string {
  return GATE_LABELS[gate] ?? `${gate.replace(/-(approval|complete|review)$/, '').replace(/-/g, ' ')} review`;
}

/**
 * Every gate that is pending with a `requested_at`, in blocking priority: known gates first
 * (preserving their priority order), then any other gate in `status.yaml` order.
 */
function pendingRequestedGates(parsed: ParsedStatus): string[] {
  const gates = new Set([...Object.keys(GATE_LABELS), ...Object.keys(parsed.gates)]);
  return [...gates].filter(gate => parsed.gates[gate] === 'pending' && !!parsed.gateRequestedAt[gate]);
}

/**
 * Canonical name of the gate the builder is blocked on, as the file alone says, or null: the
 * first of `pendingRequestedGates`.
 */
function findBlockedGate(parsed: ParsedStatus): string | null {
  return pendingRequestedGates(parsed)[0] ?? null;
}

/** Human-readable label for the gate the builder is blocked on, or null. */
export function detectBlocked(parsed: ParsedStatus): string | null {
  const gate = findBlockedGate(parsed);
  if (!gate) return null;
  return gateLabel(gate);
}

/**
 * Canonical gate name (e.g. "plan-approval") for the gate the builder is
 * blocked on. Sibling to `detectBlocked` which returns the display label.
 * Returns null if the builder isn't blocked.
 */
export function detectBlockedGate(parsed: ParsedStatus): string | null {
  return findBlockedGate(parsed);
}

/**
 * Detect when the current blocked gate was first requested.
 * Returns the ISO timestamp string or null if not blocked.
 *
 * Shares `findBlockedGate` with `detectBlocked` / `detectBlockedGate` so the
 * gate set lives in exactly one place (#927 removed a previously-separate
 * hardcoded array, which was a silent drift hazard).
 */
export function detectBlockedSince(parsed: ParsedStatus): string | null {
  const gate = findBlockedGate(parsed);
  if (!gate) return null;
  return parsed.gateRequestedAt[gate];
}

/**
 * Compute the canonical "PR ready for human review" signal for a builder.
 *
 * Gate-authoritative (#927): a PR is waiting on a human exactly when its
 * builder's `pr` gate is genuinely pending — `status: pending` AND a
 * `requested_at` timestamp is present. Porch requests the `pr` gate (writing
 * `requested_at`) after the PR phase / CMAP completes, for EVERY bundled
 * PR-producing protocol (BUGFIX, AIR, SPIR, ASPIR, PIR — #887 gave BUGFIX a
 * `pr` gate). The `pr` gate going pending is therefore the uniform,
 * post-CMAP "ready for human" signal across all protocols.
 *
 * The `requested_at` conjunct is load-bearing: porch initializes every gate to
 * `status: pending` with NO `requested_at` at project creation, so a bare
 * `=== 'pending'` check would mark freshly-initialized projects PR-ready.
 *
 * This deliberately no longer consults `pr_ready_for_human` (coincident with
 * the gate by construction; reading the gate directly removes the sticky-`false`
 * rollback hazard from #919) nor the old `bugfix && phase === 'verified'`
 * fallback (a crutch for a gateless BUGFIX variant — gateless PR-producing
 * protocols do not surface PR rows, by design).
 *
 * The `!parsed.merged` conjunct (#966) handles the case where porch left the
 * `pr` gate `pending` after the PR already merged (an out-of-band GitHub merge
 * plus a resume can scramble the ordering). A merged PR lives in
 * `recentlyClosed`, never `pendingPRs`. Once merged, it is no longer "a PR
 * awaiting human review": derivePrReady returns false, and the still-pending
 * `pr` gate surfaces the builder via the gate-row path. (A stale `prReady: true`
 * once made NeedsAttentionList drop the builder outright; since #2361 it lists
 * a PR-ready builder whose PR the list does not hold by its own gate row.)
 *
 * Spec 1229: this is the file-only first pass. Where the forge's word on the
 * gate's PR is known, `applyGatePrOverlay` re-derives `prReady` (with
 * `blocked`, `blockedGate` and `blockedSince`) from it: a `pr` gate whose PR
 * merged or closed is not waiting, and is not a PR awaiting review.
 */
export function derivePrReady(parsed: ParsedStatus): boolean {
  return parsed.gates['pr'] === 'pending' && !!parsed.gateRequestedAt['pr'] && !parsed.merged;
}

/**
 * Compute total idle time (ms) from gate wait periods.
 * Includes completed gate waits (requested_at → approved_at) and
 * any currently-pending gate wait (requested_at → now).
 */
export function computeIdleMs(parsed: ParsedStatus): number {
  let idle = 0;
  const allGates = new Set([
    ...Object.keys(parsed.gateRequestedAt),
    ...Object.keys(parsed.gateApprovedAt),
  ]);

  for (const gate of allGates) {
    const requested = parsed.gateRequestedAt[gate];
    if (!requested) continue;

    const approved = parsed.gateApprovedAt[gate];
    const start = new Date(requested).getTime();
    const end = approved ? new Date(approved).getTime() : Date.now();

    if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) {
      idle += end - start;
    }
  }

  return idle;
}

// =============================================================================
// Gate PR overlay (Spec 1229)
// =============================================================================

/**
 * What a reader knows of PR N's state: a state, or `undefined` when it holds no read of it (the
 * builder is then shown as its file says).
 */
export type PrStateLookup = (n: number) => PrState | undefined;

/** The PR a gate decides (contract 1): its recorded `pr`, else for the `pr` gate the last `pr_history` entry. */
function gatePrOf(gate: string, parsed: ParsedStatus): number | null {
  const recorded = parsed.gatePr[gate];
  return gatePrNumber(
    gate,
    recorded === undefined ? undefined : { pr: recorded },
    parsed.prNumber === null ? undefined : [{ pr_number: parsed.prNumber }],
  );
}

/**
 * The PRs whose state decides whether this file's gates are waiting: each pending, requested
 * gate's PR. `afx status` reads these when Tower cannot judge them for it.
 */
export function waitingGatePrs(parsed: ParsedStatus): number[] {
  const numbers = new Set<number>();
  for (const gate of pendingRequestedGates(parsed)) {
    const n = gatePrOf(gate, parsed);
    if (n !== null) numbers.add(n);
  }
  return [...numbers];
}

/** Every PR the overlay looks up for this file: the waiting gates' PRs and the latest PR (`pr.state`). */
export function overlayPrNumbers(parsed: ParsedStatus): number[] {
  const numbers = new Set(waitingGatePrs(parsed));
  if (parsed.prNumber !== null) numbers.add(parsed.prNumber);
  return [...numbers];
}

/**
 * The state that judges gate PR N: the forge's word when a read answered. When none answered
 * (not read, or the read failed), an older porch's `--merged` record on the latest PR still
 * counts (contract 12), as the merge of that PR: it ends the `pr` gate, the gate the merge decides,
 * and no other gate, as no forge merge time is known to judge another by.
 */
function judgedState(gate: string, n: number, parsed: ParsedStatus, read: PrState | undefined): PrState | undefined {
  if (read !== undefined && read.state !== 'not checked') return read;
  // The `pr` gate ends at any merge time (`gateEnded`), so the record needs none.
  if (gate === 'pr' && parsed.merged && parsed.prNumber === n) return { state: 'merged', mergedAt: '' };
  return read;
}

/**
 * Apply the forge's word on a builder's PRs to its row (contract 2). The gates are scanned in
 * `findBlockedGate`'s order, and the first still waiting under `gateEnded` is the one the builder
 * is blocked on; `prReady` is the `pr` gate still waiting. A gate whose PR read failed, or was not
 * read, is waiting: nothing is hidden on missing evidence.
 *
 * Sets `blocked`, `blockedGate`, `blockedSince`, `prReady`, `gatePrNote` (the waiting gate's
 * not-checked words, or with nothing waiting, `PR #N merged` / `closed` for the gate the PR
 * ended), `prGatePr`, and the latest PR's `state`, `reason` and `merged`.
 */
export function applyGatePrOverlay(row: OverviewBuilder, parsed: ParsedStatus, lookup: PrStateLookup): void {
  let waiting: string | null = null;
  let waitingNote: string | null = null;
  let endedNote: string | null = null;
  let prGateWaiting = false;
  for (const gate of pendingRequestedGates(parsed)) {
    const n = gatePrOf(gate, parsed);
    const read = n === null ? undefined : lookup(n);
    const judged = n === null ? undefined : judgedState(gate, n, parsed, read);
    if (n !== null && judged !== undefined && gateEnded(gate, parsed.gateRequestedAt[gate], judged)) {
      endedNote ??= prStateWords(n, judged);
      continue;
    }
    if (gate === 'pr') prGateWaiting = true;
    if (waiting === null) {
      waiting = gate;
      if (n !== null && read?.state === 'not checked') waitingNote = prStateWords(n, read);
    }
  }
  row.blocked = waiting === null ? null : gateLabel(waiting);
  row.blockedGate = waiting;
  row.blockedSince = waiting === null ? null : parsed.gateRequestedAt[waiting];
  row.prReady = prGateWaiting;
  row.gatePrNote = waiting === null ? endedNote : waitingNote;
  row.prGatePr = gatePrOf('pr', parsed);
  if (parsed.prNumber !== null) row.pr = latestPrField(parsed.prNumber, parsed.merged, lookup(parsed.prNumber));
}

/** The latest PR's field: the forge's state when read, its `merged` the forge's word when it answered. */
function latestPrField(number: number, fileMerged: boolean, read: PrState | undefined): NonNullable<OverviewBuilder['pr']> {
  if (read === undefined) return { number, merged: fileMerged };
  if (read.state === 'not checked') return { number, merged: fileMerged, state: read.state, reason: read.reason };
  return { number, merged: read.state === 'merged', state: read.state };
}

// =============================================================================
// Builder discovery
// =============================================================================

/** `task-<short id>` / `worktree-<short id>`: base64url, so '-' and '_' can appear. */
const SHORT_ID_NAME_TASK = /^task-([a-z0-9_-]+)$/;
const SHORT_ID_NAME_WORKTREE = /^worktree-([a-z0-9_-]+)$/;

/** `<protocol>-<KEY>` at the start of a worktree name, optionally followed by `-slug`. */
const WORKTREE_KEY_NAME = new RegExp(`^([a-z]+)-(${ISSUE_KEY_SOURCE})(?:-|$)`, 'i');

/**
 * The issue id a porch project id names: `ENG-123` / `bugfix-ENG-123` → the
 * key; numeric forms → the trailing number without zero padding
 * (`bugfix-315` → "315", `0042` → "42"). Null when it names no issue.
 */
function issueIdFromProjectId(projectId: string): string | null {
  // `bugfix-315` is itself key-shaped, so the numeric forms go first.
  if (/^(?:bugfix-)?\d+$/i.test(projectId)) return String(Number(projectId.replace(/^bugfix-/i, '')));
  const key = projectId.match(new RegExp(`^(?:bugfix-)?(${ISSUE_KEY_SOURCE})$`, 'i'));
  if (key) return canonicalIssueId(key[1]);
  const trailingNum = projectId.match(/(\d+)$/);
  if (trailingNum) return String(Number(trailingNum[1]));
  return null;
}

/** What global.db records for a builder, by worktree path (#1740). */
export interface StoredBuilderIdentity {
  /** The builder id, which is its terminal role id. */
  roleId: string;
  /** The issue it was spawned for, or null for task/protocol/worktree builders. */
  issueNumber: string | null;
  /** The architect that spawned it (Spec 823), or null. */
  spawnedByArchitect: string | null;
}

/**
 * Map a worktree directory name to its expected terminal role_id.
 * Must match what buildAgentName() produces during spawn so we can
 * cross-reference worktrees against active terminal sessions.
 *
 * All values are lowercased to match buildAgentName() convention.
 *
 * Examples:
 *   spir-126-slug         → "builder-spir-126"
 *   tick-130-slug         → "builder-tick-130"
 *   bugfix-296-slug       → "builder-bugfix-296"
 *   task-NAvW             → "builder-task-navw"
 *   worktree-foIg         → "worktree-foig"
 *   0110-legacy           → "builder-spir-110"
 *   pir-ENG-123-slug      → "builder-pir-eng-123"   (tracker key, #1740)
 *   experiment-AbCd       → "builder-experiment-abcd"
 *
 * This is the fallback: discoverBuilders prefers the builder id stored in
 * global.db, which is the role id itself.
 */
export function worktreeNameToRoleId(dirName: string): string | null {
  const lower = dirName.toLowerCase();

  // SPIR: spir-126-slug → builder-spir-126
  const spirMatch = lower.match(/^spir-(\d+)/);
  if (spirMatch) return `builder-spir-${Number(spirMatch[1])}`;

  // Legacy compat: TICK protocol removed (spec 653), but old worktrees may still exist
  const tickMatch = lower.match(/^tick-(\d+)/);
  if (tickMatch) return `builder-tick-${Number(tickMatch[1])}`;

  // Bugfix: bugfix-296-slug → builder-bugfix-296
  const bugfixMatch = lower.match(/^bugfix-(\d+)/);
  if (bugfixMatch) return `builder-bugfix-${Number(bugfixMatch[1])}`;

  // PIR: pir-1298-slug → builder-pir-1298
  const pirMatch = lower.match(/^pir-(\d+)/);
  if (pirMatch) return `builder-pir-${Number(pirMatch[1])}`;

  // Task: task-NAvW → builder-task-navw. The whole remainder is the short id:
  // base64url short ids can contain '-' and '_' (task-Ab-3 → builder-task-ab-3;
  // #1740). Named through buildAgentName, as spawn names the terminal, so an
  // all-digit short id loses its leading zeros the same way (task-0042 →
  // builder-task-42; #1844).
  const taskMatch = lower.match(SHORT_ID_NAME_TASK);
  if (taskMatch) return buildAgentName('task', taskMatch[1]);

  // Worktree: worktree-foIg → worktree-foig (no builder- prefix). Spawn names
  // this terminal `worktree-<short id>` directly, not via buildAgentName, so
  // leading zeros stay.
  const worktreeMatch = lower.match(SHORT_ID_NAME_WORKTREE);
  if (worktreeMatch) return `worktree-${worktreeMatch[1]}`;

  // Legacy numeric: 0110-slug → builder-spir-110 (assume spir)
  const numericMatch = lower.match(/^(\d+)(?:-|$)/);
  if (numericMatch) return `builder-spir-${Number(numericMatch[1])}`;

  // Tracker key (#1740): pir-ENG-123[-slug] → builder-pir-eng-123. After every
  // numeric form, so a name that resolves today resolves identically.
  const keyMatch = lower.match(WORKTREE_KEY_NAME);
  if (keyMatch) return `builder-${keyMatch[1]}-${keyMatch[2]}`;

  // Generic protocol: experiment-1560[-slug] → builder-experiment-1560 (a
  // numbered spawn), else experiment-AbCd → builder-experiment-abcd, where the
  // whole remainder is the issue-less spawn's short id, '-'/'_' included
  // (maintain-x_9Q → builder-maintain-x_9q; #1740). Named through
  // buildAgentName, as spawn names the terminal, so leading zeros go the same
  // way (experiment-0042 → builder-experiment-42; #1844).
  const genericMatch = lower.match(/^([a-z]+)-(.+)$/);
  if (genericMatch) {
    const numbered = genericMatch[2].match(/^(\d+)(?:-|$)/);
    return buildAgentName('protocol', numbered ? numbered[1] : genericMatch[2], genericMatch[1]);
  }

  return null;
}

/**
 * Extract project ID from a worktree directory name.
 * Used to match worktrees to their correct codev/projects/{ID}-* directory.
 *
 * Returns the project dir prefix (to match `{ID}-*`) or null for soft-mode builders.
 */
export function extractProjectIdFromWorktreeName(dirName: string): string | null {
  // SPIR: spir-386-slug → try both "386" and "0386" (porch may or may not zero-pad)
  const spirMatch = dirName.match(/^spir-(\d+)/);
  if (spirMatch) return spirMatch[1];

  // Legacy compat: TICK protocol removed (spec 653), but old worktrees may still exist
  const tickMatch = dirName.match(/^tick-(\d+)/);
  if (tickMatch) return tickMatch[1];

  // AIR: air-633-slug → "633"
  const airMatch = dirName.match(/^air-(\d+)/);
  if (airMatch) return airMatch[1];

  // ASPIR: aspir-633-slug → "633"
  const aspirMatch = dirName.match(/^aspir-(\d+)/);
  if (aspirMatch) return aspirMatch[1];

  // Bugfix: bugfix-382-slug → "bugfix-382" (porch uses this, not "builder-bugfix-382")
  const bugfixMatch = dirName.match(/^bugfix-(\d+)/);
  if (bugfixMatch) return `bugfix-${bugfixMatch[1]}`;

  // PIR: pir-1298-slug → "1298" (porch project ID is just the issue
  // number, aligning with SPIR's convention so artifacts land in
  // codev/{plans,reviews}/<N>-<slug>.md without a protocol prefix).
  // Worktree dir keeps the `pir-` prefix for namespace separation.
  const pirMatch = dirName.match(/^pir-(\d+)/);
  if (pirMatch) return pirMatch[1];

  // task-NAvW, worktree-foIg → null (soft mode). Checked before the generic
  // case below because a short id can be all digits (task-1234).
  if (/^(task|worktree)-/.test(dirName)) return null;

  // Any other numbered protocol spawn (experiment/maintain/research, #1777):
  // experiment-1560 → "1560" (porch project dir is 1560-slug, like SPIR).
  const genericMatch = dirName.match(/^[a-z]+-(\d+)(?:-|$)/);
  if (genericMatch) return genericMatch[1];

  // Legacy numeric: 0110 or 0110-slug → "0110"
  const numericMatch = dirName.match(/^(\d+)(?:-|$)/);
  if (numericMatch) return numericMatch[1];

  // Tracker key (#1740), after every numeric form: bugfix-ENG-123[-slug] →
  // "bugfix-ENG-123" (porch's bugfix convention), pir-ENG-123[-slug] →
  // "ENG-123". Canonical upper case, the spelling spawn now records.
  const keyMatch = dirName.match(WORKTREE_KEY_NAME);
  if (keyMatch) {
    const key = canonicalIssueId(keyMatch[2]);
    if (keyMatch[1].toLowerCase() === 'bugfix') return `bugfix-${key}`;
    return key;
  }

  // task-NAvW, worktree-foIg → null (soft mode)
  return null;
}

/**
 * The porch project id for a worktree. A key-shaped directory name is
 * ambiguous: an issue-less protocol spawn is named `<protocol>-<short id>`, and
 * a base64url short id can look like a key (`maintain-Ab-3`). So when the
 * stored row says the builder has no issue, a key-shaped name is not read as
 * one. Numeric names are trusted as before.
 */
export function projectIdForWorktree(dirName: string, storedIdentity: StoredBuilderIdentity | undefined): string | null {
  const projectId = extractProjectIdFromWorktreeName(dirName);
  if (projectId === null || storedIdentity === undefined) return projectId;
  const keyed = isIssueKey(projectId.replace(/^bugfix-/i, ''));
  if (keyed && storedIdentity.issueNumber === null) return null;
  return projectId;
}

/**
 * The stored builder id as a terminal role id, when it has the shape
 * buildAgentName() produces (`builder-…`, `worktree-…`). Rows written by older
 * versions can carry a legacy id (`bugfix-42`) that is not the role id; those
 * fall back to parsing the directory name, as before.
 */
function storedRoleId(storedId: string | undefined): string | null {
  if (!storedId) return null;
  const id = storedId.toLowerCase();
  if (id.startsWith('builder-') || id.startsWith('worktree-')) return id;
  return null;
}

/**
 * A builder's lowercased role id: the stored builder id when it has the role-id
 * shape, else the id derived from its worktree directory name; `null` when
 * neither yields one. The one derivation shared by overview discovery and
 * Tower's agent-state key (Spec 1595), so the two cannot diverge.
 */
export function builderRoleId(storedId: string | undefined, worktreeDirName: string): string | null {
  return storedRoleId(storedId) ?? worktreeNameToRoleId(worktreeDirName);
}

/**
 * Read each builder's stored identity (builder id, issue) from global.db for
 * this workspace, keyed by worktree path. Empty when the DB is missing or
 * unreadable, so discovery falls back to parsing directory names.
 */
export function loadStoredBuilderIdentities(workspaceRoot: string): Map<string, StoredBuilderIdentity> {
  const result = new Map<string, StoredBuilderIdentity>();
  try {
    const dbPath = getGlobalDbPath();
    if (!fs.existsSync(dbPath)) return result;
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const rows = db.prepare(
        'SELECT worktree, id, issue_number, spawned_by_architect FROM builders WHERE workspace_path = ?',
      ).all(normalizeWorkspacePath(workspaceRoot)) as Array<{
        worktree: string; id: string; issue_number: string | null; spawned_by_architect: string | null;
      }>;
      for (const row of rows) {
        result.set(row.worktree, {
          roleId: row.id,
          issueNumber: row.issue_number,
          spawnedByArchitect: row.spawned_by_architect,
        });
      }
    } finally {
      db.close();
    }
  } catch {
    // DB not available: discovery parses directory names instead.
  }
  return result;
}

/** The workspace's issue-id kind from its forge config, or undefined when unknown. */
function issueIdKindFor(workspaceRoot: string): IssueIdKind | undefined {
  try {
    return resolveIssueIdKind(loadForgeConfig(workspaceRoot));
  } catch {
    return undefined;
  }
}

/**
 * What discovery does when a workspace's `.builders/` exists but cannot be read: the overview
 * lists no builders (`'empty'`); the machine's agents read (Spec 2045) reports it as that workspace's
 * error (`'throw'`), so an unreadable directory is never shown as a workspace with no builders.
 */
export type UnreadableBuildersDir = 'empty' | 'throw';

/** A discovered builder's row, and the porch file it was read from (null in soft mode). */
export interface DiscoveredBuilder {
  builder: OverviewBuilder;
  parsed: ParsedStatus | null;
  /** Spec 2458: the builder's estimate as porch recorded it (null when unset, and in soft mode). */
  estimate: EstimateRecord | null;
}

/**
 * The folder of a worktree's porch project: the first entry of `<worktree>/codev/projects/`, in
 * `readdirSync` order, that is a directory, is named for `projectId` (plainly, zero-padded as
 * `0386-…`, or for an issue key, case-insensitively) and holds a `status.yaml`. A matching folder
 * without one is passed over. `null` when none does, or the folder cannot be read.
 *
 * Porch may create dirs with or without zero-padding (e.g. "386-slug" or "0386-slug"), and bugfix
 * dirs may be "bugfix-382-slug" or "builder-bugfix-382-slug". Shared by discovery and the
 * builder → architect header (Spec 2458), so both find the same project.
 */
export function findProjectFolder(worktreePath: string, projectId: string): string | null {
  const projectsDir = path.join(worktreePath, 'codev', 'projects');
  const paddedId = /^\d+$/.test(projectId) ? projectId.padStart(4, '0') : null;
  // Keys compare case-insensitively: a project spawned as `eng-123` before
  // spawn canonicalized keys still matches `ENG-123`.
  const keyed = isIssueKey(projectId.replace(/^bugfix-/i, ''));
  let projectEntries: fs.Dirent[];
  try {
    if (!fs.existsSync(projectsDir)) return null;
    projectEntries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const projEntry of projectEntries) {
    if (!projEntry.isDirectory()) continue;
    const name = projEntry.name;
    const matches = (keyed && name.toLowerCase().startsWith(`${projectId.toLowerCase()}-`))
      || name.startsWith(`${projectId}-`)
      || (paddedId && name.startsWith(`${paddedId}-`));
    if (!matches) continue;
    const folder = path.join(projectsDir, name);
    if (fs.existsSync(path.join(folder, 'status.yaml'))) return folder;
  }
  return null;
}

/**
 * The builder's estimate as the builder → architect header carries it (Spec 2458), or `null` when
 * there is none to show. It finds the figure exactly as discovery does for the pages: the builder's
 * registered worktree, the stored identity discovery reads for it, the project id that gives, the
 * project folder {@link findProjectFolder} finds, and {@link readEstimate}'s validated record. So
 * the header and the page never disagree about which figure is a builder's. Any miss (no such
 * builder, no project, no figure, an unreadable registry or folder) is `null`. It never throws: a
 * message is never held or refused because of the figure.
 */
export function builderEstimateFor(workspacePath: string, builderId: string): number | null {
  try {
    const builder = getBuilder(builderId, workspacePath);
    if (!builder) return null;
    const identity = loadStoredBuilderIdentities(workspacePath).get(builder.worktree);
    const projectId = projectIdForWorktree(path.basename(builder.worktree), identity);
    if (!projectId) return null;
    const projectDir = findProjectFolder(builder.worktree, projectId);
    if (!projectDir) return null;
    return readEstimate(projectDir)?.estimate ?? null;
  } catch {
    return null;
  }
}

/**
 * Discover builders by scanning .builders/ directory and reading status.yaml. The rows are the
 * file-only first pass; their parsed files let a reader apply `applyGatePrOverlay`.
 */
export function discoverBuildersWithStatus(
  workspaceRoot: string,
  stored: ReadonlyMap<string, StoredBuilderIdentity> = new Map(),
  ifUnreadable: UnreadableBuildersDir = 'empty',
): DiscoveredBuilder[] {
  const buildersDir = path.join(workspaceRoot, '.builders');
  if (!fs.existsSync(buildersDir)) return [];

  const builders: DiscoveredBuilder[] = [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(buildersDir, { withFileTypes: true });
  } catch (err) {
    if (ifUnreadable === 'throw') {
      throw new Error(`could not read its builders directory: ${err instanceof Error ? err.message : String(err)}`);
    }
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const worktreePath = path.join(buildersDir, entry.name);
    // #1740: the stored builder row is the source of truth where it exists;
    // parsing the directory name is the fallback for rows that don't.
    const storedIdentity = stored.get(worktreePath);
    const projectId = projectIdForWorktree(entry.name, storedIdentity);
    // Compute the canonical roleId once per worktree — used both as a
    // filter key (against entry.builders.keys()) and as the bridge to
    // PtySession at request time, so callers don't re-run the regex.
    const roleId = builderRoleId(storedIdentity?.roleId, entry.name);

    if (!projectId) {
      // No ID extracted (task-*, worktree-*) → soft mode
      builders.push({ parsed: null, estimate: null, builder: {
        id: entry.name,
        issueId: null,
        issueTitle: null,
        phase: '',
        protocolPhase: '',
        mode: 'soft',
        gates: {},
        worktreePath,
        roleId,
        protocol: '',
        planPhases: [],
        progress: 0,
        estimate: null,
        estimateAt: null,
        estimateChangedAt: null,
        phaseSince: null,
        blocked: null,
        blockedGate: null,
        blockedSince: null,
        startedAt: null,
        idleMs: 0,
        lastDataAt: null,
        spawnedByArchitect: null,
        area: UNCATEGORIZED_AREA,
        prReady: false,
        pr: null,
      } });
      continue;
    }

    // The project folder holding a status.yaml, found by project ID prefix.
    const projectDir = findProjectFolder(worktreePath, projectId);
    let found = false;
    if (projectDir) {
      try {
        const content = fs.readFileSync(path.join(projectDir, 'status.yaml'), 'utf-8');
        const parsed = parseStatusYaml(content);

        // "bugfix-315" → "315", "0042" → "42", "ENG-123" → "ENG-123"
        let issueId: string | null = parsed.id || null;
        if (issueId) issueId = issueIdFromProjectId(issueId) ?? issueId;

        const estimate = readEstimate(projectDir);
        builders.push({ parsed, estimate, builder: {
          id: parsed.id || entry.name,
          issueId,
          issueTitle: parsed.title || null,
          phase: (parsed.currentPlanPhase && parsed.currentPlanPhase !== 'null')
            ? parsed.currentPlanPhase
            : parsed.phase,
          // Coarse protocol phase, uncollapsed — high-level UIs (#810) read
          // this so they never surface plan sub-phase ids.
          protocolPhase: parsed.phase,
          mode: 'strict',
          gates: parsed.gates,
          worktreePath,
          roleId,
          protocol: parsed.protocol,
          planPhases: parsed.planPhases,
          progress: calculateProgress(parsed, workspaceRoot),
          estimate: estimate?.estimate ?? null,
          estimateAt: estimate?.setAt ?? null,
          estimateChangedAt: estimate?.estimateChangedAt ?? null,
          phaseSince: parsed.phaseSince,
          blocked: detectBlocked(parsed),
          blockedGate: detectBlockedGate(parsed),
          blockedSince: detectBlockedSince(parsed),
          startedAt: parsed.startedAt || null,
          idleMs: computeIdleMs(parsed),
          lastDataAt: null,
          spawnedByArchitect: null,
          area: UNCATEGORIZED_AREA,
          prReady: derivePrReady(parsed),
          pr: parsed.prNumber === null ? null : { number: parsed.prNumber, merged: parsed.merged },
        } });
        found = true;
      } catch {
        // An unreadable status.yaml reads as soft mode, as before.
      }
    }

    if (!found) {
      // No matching project dir → soft mode, but extract issue ID from dir name
      const issueId = issueIdFromProjectId(projectId);
      builders.push({ parsed: null, estimate: null, builder: {
        id: entry.name,
        issueId,
        issueTitle: null,
        phase: '',
        protocolPhase: '',
        mode: 'soft',
        gates: {},
        worktreePath,
        roleId,
        protocol: '',
        planPhases: [],
        progress: 0,
        estimate: null,
        estimateAt: null,
        estimateChangedAt: null,
        phaseSince: null,
        blocked: null,
        blockedGate: null,
        blockedSince: null,
        startedAt: null,
        idleMs: 0,
        lastDataAt: null,
        spawnedByArchitect: null,
        area: UNCATEGORIZED_AREA,
        prReady: false,
        pr: null,
      } });
    }
  }

  return builders;
}

/** Discover builders as rows only (`discoverBuildersWithStatus`'s file-only first pass). */
export function discoverBuilders(
  workspaceRoot: string,
  stored: ReadonlyMap<string, StoredBuilderIdentity> = new Map(),
  ifUnreadable: UnreadableBuildersDir = 'empty',
): OverviewBuilder[] {
  return discoverBuildersWithStatus(workspaceRoot, stored, ifUnreadable).map(found => found.builder);
}

/**
 * A workspace's builders as the overview lists them (shared with the machine's agents read, Spec
 * 2045): discovered from `.builders/`, filtered to `activeBuilderRoleIds` when given (the lowercased
 * role ids of live sessions; omitted, every discovered worktree is listed), with each one's issue id
 * and spawner taken from the builders table where it records them.
 *
 * One read of the builders table (#1740) feeds both discovery (role id, project id) and that
 * enrichment, protocol-agnostic (fixes #664 for issueId; adds spawnedByArchitect per Spec 823).
 * Issue #1118: builders live in the single shared global.db, scoped by workspace_path; it is read
 * read-only and scoped to this workspace. Spec 823: soft-mode builders (issue_number=null) also
 * take their spawnedByArchitect; each field is applied only where its row's value is non-null.
 *
 * Spec 1229: given `lookup`, the PR states the caller already holds, each row is judged by them
 * (`applyGatePrOverlay`); without it the rows are the file-only first pass.
 */
export function listWorkspaceBuilders(
  workspaceRoot: string,
  activeBuilderRoleIds?: Set<string>,
  ifUnreadable: UnreadableBuildersDir = 'empty',
  lookup?: PrStateLookup,
): OverviewBuilder[] {
  const found = listDiscoveredBuilders(workspaceRoot, activeBuilderRoleIds, ifUnreadable);
  if (lookup) {
    for (const { builder, parsed } of found) {
      if (parsed) applyGatePrOverlay(builder, parsed, lookup);
    }
  }
  return found.map(({ builder }) => builder);
}

/** `listWorkspaceBuilders` before any overlay, each row with its parsed file. */
function listDiscoveredBuilders(
  workspaceRoot: string,
  activeBuilderRoleIds: Set<string> | undefined,
  ifUnreadable: UnreadableBuildersDir,
): DiscoveredBuilder[] {
  const stored = loadStoredBuilderIdentities(workspaceRoot);
  let found = discoverBuildersWithStatus(workspaceRoot, stored, ifUnreadable);
  if (activeBuilderRoleIds) {
    // roleId is precomputed by discovery — no regex per call.
    found = found.filter(({ builder: b }) => b.roleId !== null && activeBuilderRoleIds.has(b.roleId));
  }
  for (const [worktree, row] of stored) {
    const builder = found.find(({ builder: b }) => b.worktreePath === worktree)?.builder;
    if (!builder) continue;
    // Canonical spelling (#1740): a row written before spawn canonicalized keys
    // holds `eng-123`, which would fail to match the forge's `ENG-123`.
    if (row.issueNumber != null) builder.issueId = canonicalIssueId(String(row.issueNumber));
    if (row.spawnedByArchitect != null) builder.spawnedByArchitect = row.spawnedByArchitect;
  }
  // Spec 2178 (R7): what each listed builder was started on, one read of its worktree's record.
  for (const { builder } of found) Object.assign(builder, builderLaunchFields(builder.worktreePath));
  return found;
}

// =============================================================================
// Backlog derivation
// =============================================================================

// Upper case only: artifacts are named from the canonical (upper-case) id, and
// a case-insensitive match would read `bugfix-1436-slug.md` as key BUGFIX-1436.
const ARTIFACT_KEY_PREFIX = new RegExp(`^(${CANONICAL_KEY_SOURCE})(?:-|\\.md$)`);

/**
 * Scan a codev artifact directory and return a map of issue id → filename.
 */
function scanArtifactDir(dirPath: string): Map<string, string> {
  const result = new Map<string, string>();
  if (!fs.existsSync(dirPath)) return result;
  try {
    const files = fs.readdirSync(dirPath);
    for (const file of files) {
      if (!file.endsWith('.md')) continue;
      // Tracker keys first (#1740): `ENG-123-slug.md` → "ENG-123".
      const key = file.match(ARTIFACT_KEY_PREFIX);
      if (key) {
        result.set(canonicalIssueId(key[1]), file);
        continue;
      }
      const idStr = file.split('-')[0];
      if (/^\d+$/.test(idStr)) result.set(String(Number(idStr)), file);
    }
  } catch {
    // Silently continue
  }
  return result;
}

/**
 * Count a builder's pending review-comments by reading its queue file
 * (`<worktree>/.codev/pending-comments.json`, the single source of truth the
 * VSCode ReviewQueueStore owns, #1037). This is a READ of that file, never a
 * write — the same pattern `discoverBuilders` uses to read worktree state.
 * Tolerant: a missing / unreadable / corrupt file, or a non-array `comments`,
 * reads as 0. Returns the count only, never bodies (#1410).
 */
export function countQueuedFeedback(worktreePath: string): number {
  try {
    const raw = fs.readFileSync(path.join(worktreePath, '.codev', 'pending-comments.json'), 'utf8');
    const data = JSON.parse(raw) as { comments?: unknown };
    return Array.isArray(data.comments) ? data.comments.length : 0;
  } catch {
    return 0;
  }
}

/**
 * The workspace's review-feedback delivery mode, read from the VSCode
 * `codev.diffCodelensMode` workspace setting in `<root>/.vscode/settings.json`
 * (`comment` → `'queue'`; anything else, or unreadable, → `'forward'`, matching
 * VSCode's own default). Single-folder workspaces only — a multi-root
 * `.code-workspace` or a user-level override isn't at this path and reads as the
 * default. Tolerant of the JSONC (comments / trailing commas) VSCode may leave
 * in the file: strict parse first, then a comment-stripped retry (#1410).
 */
export function readFeedbackMode(workspaceRoot: string): 'forward' | 'queue' {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(workspaceRoot, '.vscode', 'settings.json'), 'utf8');
  } catch {
    return 'forward'; // no settings file — the setting is at its default
  }
  const value = readSettingValue(raw, 'codev.diffCodelensMode');
  return value === 'comment' ? 'queue' : 'forward';
}

/** Parse a settings.json string (strict, then JSONC-tolerant) and return one
 *  key's value, or `undefined` when the file can't be parsed or lacks the key. */
function readSettingValue(raw: string, key: string): unknown {
  for (const candidate of [raw, stripJsonComments(raw)]) {
    try {
      const data = JSON.parse(candidate) as Record<string, unknown>;
      return data[key];
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

/** Minimal JSONC → JSON: drop block/line comments and trailing commas. Good
 *  enough for a best-effort settings read (not a general JSONC parser). */
function stripJsonComments(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')      // block comments
    .replace(/(^|[^:"])\/\/.*$/gm, '$1')   // line comments (leave `://` in URLs)
    .replace(/,(\s*[}\]])/g, '$1');        // trailing commas
}

/**
 * Derive backlog from open GitHub issues cross-referenced with specs and builders.
 */
export function deriveBacklog(
  issues: ForgeIssueListItem[],
  workspaceRoot: string,
  activeBuilderIssues: Set<string>,
  prLinkedIssues: Set<string>,
): OverviewBacklogItem[] {
  const specFiles = scanArtifactDir(path.join(workspaceRoot, 'codev', 'specs'));
  const planFiles = scanArtifactDir(path.join(workspaceRoot, 'codev', 'plans'));
  const reviewFiles = scanArtifactDir(path.join(workspaceRoot, 'codev', 'reviews'));

  return issues
    .filter(issue => !prLinkedIssues.has(String(issue.number)))
    .map(issue => {
      const id = String(issue.number);
      const { type, priority } = parseLabelDefaults(issue.labels, issue.title);
      const specFile = specFiles.get(id);
      const planFile = planFiles.get(id);
      const reviewFile = reviewFiles.get(id);
      const item: OverviewBacklogItem = {
        id,
        title: issue.title,
        url: issue.url,
        type,
        priority,
        area: parseArea(issue.labels),
        hasSpec: !!specFile,
        hasPlan: !!planFile,
        hasReview: !!reviewFile,
        hasBuilder: activeBuilderIssues.has(id),
        createdAt: issue.createdAt,
        author: issue.author?.login,
      };
      const assignees = issue.assignees?.map(a => a.login) ?? [];
      if (assignees.length > 0) item.assignees = assignees;
      if (specFile) item.specPath = `codev/specs/${specFile}`;
      if (planFile) item.planPath = `codev/plans/${planFile}`;
      if (reviewFile) item.reviewPath = `codev/reviews/${reviewFile}`;
      return item;
    });
}

// =============================================================================
// OverviewCache
// =============================================================================

/** One cached concept result per workspace. `data: null` is a cached failure (#1645). */
interface CacheEntry<T> {
  data: T | null;
  fetchedAt: number;
  expiresAt: number;
  /** On a cached failure whose output broke the concept's contract: what was wrong (Spec 1647). */
  reason?: string;
}

interface FetchOutcome<T> {
  data: T | null;
  /** Set when the concept's budget was suspended at read time (data, if any, is stale). */
  rateLimitedUntil: number | null;
  backend: string | null;
  /** The failed entry's `reason`, carried on every poll inside its failure window. */
  reason?: string;
  /** The bundle succeeded but returned `null` for this section (Spec 1647). */
  nullSection?: boolean;
}

/** The four forge-backed sections, in `getOverview`'s order, whichever mode fetched them. */
type SectionOutcomes = [
  FetchOutcome<ForgePR[]>,
  FetchOutcome<ForgeIssueListItem[]>,
  FetchOutcome<ForgeIssueListItem[]>,
  FetchOutcome<MergedPrItem[]>,
];

/**
 * Turn the two bundle outcomes, open lists and searches, into the four per-section
 * outcomes the rest of `getOverview` consumes (Spec 1647). Each section shares its
 * half's suspension and backend; a failed half gives two missing sections carrying its
 * reason; a `null` section of a successful half is flagged as such.
 */
function splitBundle(open: FetchOutcome<OverviewBundleOpen>, recent: FetchOutcome<OverviewBundleRecent>): SectionOutcomes {
  const section = <B, T>(half: FetchOutcome<B>, pick: (b: B) => T | null): FetchOutcome<T> => {
    const shared = { rateLimitedUntil: half.rateLimitedUntil, backend: half.backend };
    if (half.data === null) return { ...shared, data: null, reason: half.reason };
    const data = pick(half.data);
    return data === null ? { ...shared, data: null, nullSection: true } : { ...shared, data };
  };
  return [
    section(open, b => b.prs),
    section(open, b => b.issues),
    section(recent, b => b.recentlyClosed),
    section(recent, b => b.recentlyMerged),
  ];
}

export interface OverviewCacheOptions {
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Reset probe run once per fresh suspension (Tower passes the gh probe). */
  probe?: RateLimitProbe;
}

/** Failure window: 60 s, doubling per window (not per failed command) to 15 min. */
const FAILURE_WINDOW_MIN_MS = 60_000;
const FAILURE_WINDOW_MAX_MS = 15 * 60_000;

/**
 * Spec 2045: what only the forge knows about a workspace's builders, as far as an `OverviewCache`
 * already holds it (`peekForgeFacts`). A map is null when the cache holds no such list for the
 * workspace (never fetched, its last fetch failed, or the concept is disabled): those facts are not
 * known. A key absent from a held map is not known either (a closed issue, a PR no longer open).
 */
export interface HeldForgeFacts {
  /** Open issues' titles, keyed as the overview matches a builder's `issueId` (`String(number)`). */
  issueTitles: ReadonlyMap<string, string> | null;
  /** Open PRs' draft flags, by PR number, read as the overview reads them. */
  prDrafts: ReadonlyMap<number, boolean> | null;
  /**
   * Spec 1229: the PR states the cache holds: the open list and the recently-merged list it holds,
   * then its PR-state cache (`pr-view` answers). A PR absent from the map is not known.
   */
  prStates: ReadonlyMap<number, PrState>;
}

/**
 * The newer of a list's own entry and the bundle's copy of it, among those that hold data; null
 * when neither does. Both cache modes are read, so a configuration change between modes never
 * hides a list the cache still holds.
 */
function newestHeldList<T, B>(
  own: CacheEntry<T[]> | undefined,
  bundle: CacheEntry<B> | undefined,
  pick: (half: B) => T[] | null,
): T[] | null {
  const fromBundle = bundle?.data ? pick(bundle.data) : null;
  if (own?.data && fromBundle) return bundle!.fetchedAt > own.fetchedAt ? fromBundle : own.data;
  return own?.data ?? fromBundle;
}

/** The sharing key of one overview build: the workspace and its active builder set. */
function overviewBuildKey(workspaceRoot: string, activeBuilderRoleIds: Set<string> | undefined): string {
  if (activeBuilderRoleIds === undefined) return `${workspaceRoot}\0*`;
  return `${workspaceRoot}\0${[...activeBuilderRoleIds].sort().join('\0')}`;
}

/**
 * Spec 1229 (contract 3): one PR's state held by the overview's PR-state cache, until `expiresAt`
 * (epoch ms; `Infinity` for the life of the process). `merged` is final, `closed` holds until the
 * PR shows up in the open list again, an `open` answer from `pr-view` (a PR outside the open list)
 * holds for `OPEN_PR_STATE_TTL_MS` unless the recently-merged list shows the merge first, and a
 * failed read holds for `LIST_TTL_MS`.
 */
interface PrStateEntry {
  state: PrState;
  expiresAt: number;
}

/** Bound on one `pr-view` the overview makes for a builder's PR. */
const OVERVIEW_PR_VIEW_TIMEOUT_MS = 10_000;

/** A caller's own copy of a shared build: the top level and each builder row, which callers enrich. */
function copyForCaller(data: OverviewData): OverviewData {
  return { ...data, builders: data.builders.map(builder => ({ ...builder })) };
}

export class OverviewCache {
  private prCache = new Map<string, CacheEntry<ForgePR[]>>();
  private issueCache = new Map<string, CacheEntry<ForgeIssueListItem[]>>();
  private closedCache = new Map<string, CacheEntry<ForgeIssueListItem[]>>();
  private mergedPRCache = new Map<string, CacheEntry<MergedPrItem[]>>();
  /** `overview-bundle`'s two halves, where configuration selects it (Spec 1647). */
  private bundleOpenCache = new Map<string, CacheEntry<OverviewBundleOpen>>();
  private bundleRecentCache = new Map<string, CacheEntry<OverviewBundleRecent>>();
  private currentUserCache = new Map<string, CacheEntry<string>>();
  /** Spec 1229: builders' PR states by workspace, then PR number; memory only (`PrStateEntry`). */
  private prStateCache = new Map<string, Map<number, PrStateEntry>>();
  /** Spec 1229: one `pr-view` in flight per `<workspace>:<PR>`. */
  private prViewInflight = new Map<string, Promise<PrState>>();
  /** Single-flight per `<workspace>:<concept>`, plus `:<sections>` for the bundle (#1645). */
  private inflight = new Map<string, Promise<FetchOutcome<unknown>>>();
  /** Escalating failure window per `<workspace>:<budget>`. */
  private failureWindows = new Map<string, { level: number; startedAt: number; ttl: number }>();
  /** Epoch of the last invalidate(); open-list entries fetched before it are stale once debounced. */
  private invalidatedAt = 0;
  /** Builds shared across callers, keyed by `overviewBuildKey` (Issue #2036). */
  private readonly sharedBuilds: SharedBuilds<OverviewData>;
  private readonly limiter: ForgeRateLimiter;
  private readonly now: () => number;

  constructor(options: OverviewCacheOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.limiter = new ForgeRateLimiter(options.probe);
    this.sharedBuilds = new SharedBuilds<OverviewData>(this.now);
  }
  // Cache of issue-derived builder fields (today: `area`) keyed by worktreePath,
  // so they survive refreshes where the source issue is unreachable rather than
  // snapping back to their default while the builder is still listed (PIR #907).
  // Intentionally NOT cleared by invalidate(): surviving cache invalidation is
  // the whole point. See ResolvedEnrichmentCache.
  private resolvedEnrichment = new ResolvedEnrichmentCache();

  /**
   * Build the overview response. Aggregates builder state, PRs, and backlog.
   *
   * @param activeBuilderRoleIds - Set of lowercased role_ids for builders with
   *   live terminal sessions. When provided, only worktrees matching an active
   *   session are included. When omitted, all discovered worktrees are returned
   *   (backward-compatible / unit-test friendly).
   *
   * Shared builds (Issue #2036). Building is synchronous filesystem work on Tower's event loop
   * (config, builder discovery, artifact scans), and an `overview-changed` broadcast makes every
   * connected window ask for the same workspace within a few milliseconds, so that work ran once
   * per window and stalled every relayed terminal. A build is therefore shared by every call
   * for the same workspace and active set while it is in flight **and for
   * `SHARED_BUILD_REUSE_MS` after it settles**. The in-flight half alone never engages: with the
   * forge sections served from memory a build has no real asynchronous gap, so it settles before
   * the next request is read off its socket (measured: 8 concurrent requests, 8 builds).
   *
   * Freshness: a shared build is at most `SHARED_BUILD_REUSE_MS` old once settled; an in-flight one
   * is joined for at most `SHARED_BUILD_INFLIGHT_LIMIT_MS`, so a hung build cannot capture later
   * requests indefinitely; and none survives
   * `invalidate()` or `dropSharedBuilds()`, which Tower calls on every broadcast (each one
   * makes clients refetch), so the refetch a broadcast triggers always sees state from after the change.
   * Per-request facts (`lastDataAt`, agent state, live architects) are applied by the caller
   * after this returns and are never shared.
   *
   * Each caller receives its own copy of the top-level object and of every builder row: those
   * are the only levels `handleOverview` writes (it assigns `builders[i].lastDataAt`,
   * `builders[i].agentState`, `architects` and, Spec 2209, `attention`). Nested arrays and objects
   * are shared read-only.
   */
  getOverview(workspaceRoot: string, activeBuilderRoleIds?: Set<string>): Promise<OverviewData> {
    const key = overviewBuildKey(workspaceRoot, activeBuilderRoleIds);
    return this.sharedBuilds.get(key, () => this.buildOverview(workspaceRoot, activeBuilderRoleIds)).then(copyForCaller);
  }

  /**
   * Forget every shared build, so the next request builds afresh. Tower calls this on every
   * SSE broadcast, since clients refetch on each (Issue #2036).
   */
  dropSharedBuilds(): void {
    this.sharedBuilds.drop();
  }

  private async buildOverview(workspaceRoot: string, activeBuilderRoleIds?: Set<string>): Promise<OverviewData> {
    const errors: { prs?: string; issues?: string } = {};

    // 1. Discover builders from .builders/ directory, filtered to live sessions,
    // with the builders table's issue id and spawner applied. Their gates are judged
    // by their PRs' states once the lists are in (step 2b).
    const discovered = listDiscoveredBuilders(workspaceRoot, activeBuilderRoleIds, 'empty');
    const builders = discovered.map(({ builder }) => builder);

    // Spec 1313 Phase 7: workspace held-mail summary, folded into the overview so the
    // dashboard/VSCode indicator renders count + attention state straight off
    // /api/overview. Defaults (0 / false) survive a missing or unreadable DB.
    let heldCount = 0;
    let mailboxEscalated = false;
    const heldDetails: Record<string, string> = {};
    // Issue #2189: why each agent's mail is held. Tower adds a no-live-pty hold's registry facts per request.
    const heldReasons: Record<string, HeldAgentReason> = {};
    // Spec 1967: the two other kinds of held mail, each workspace-scoped as `heldCount` is.
    let heldForReleaseCount = 0;
    let waitingForPeerCount = 0;
    try {
      const dbPath = getGlobalDbPath();
      if (fs.existsSync(dbPath)) {
        const normWs = normalizeWorkspacePath(workspaceRoot);
        const db = openDatabase(dbPath, { readonly: true });
        try {
          // Counts + escalation flag only — never bodies (redaction rule). Per-agent
          // held counts attach to the matching builder by roleId (the same
          // case-normalized key handleOverview uses to map the terminal registry).
          const held = heldSummaryForWorkspace(db, normWs);
          heldCount = held.total;
          mailboxEscalated = held.escalated;
          for (const agentCount of held.byAgent) {
            const builder = builders.find(b => b.roleId === agentCount.toAgent.toLowerCase());
            if (builder) builder.heldCount = agentCount.count;
            if (agentCount.latestDetail !== null) heldDetails[agentCount.toAgent.toLowerCase()] = agentCount.latestDetail;
            heldReasons[agentCount.toAgent.toLowerCase()] = {
              agent: agentCount.toAgent,
              reason: agentCount.latestReason,
              escalated: agentCount.escalated,
            };
          }
          heldForReleaseCount = countHeldForRelease(db, normWs);
          waitingForPeerCount = countWaitingForPeer(db, normWs);
        } finally {
          db.close();
        }
      }
    } catch {
      // DB not available — keep regex-parsed issueId, null spawnedByArchitect, and
      // the held-count defaults (0 / false).
    }

    const activeBuilderIssues = new Set(
      builders
        .map(b => b.issueId)
        .filter((id): id is string => id !== null),
    );

    // 2. Fetch PRs, issues, recently closed, merged PRs, and current user in
    //    parallel. Configuration picks one bundle entry or four independently
    //    cached sections (Spec 1647); a failed bundle is never retried as four.
    const [[prsOutcome, issuesOutcome, closedOutcome, mergedOutcome], userOutcome] = await Promise.all([
      overviewPlan(workspaceRoot).mode === 'bundled'
        ? this.fetchBundledSections(workspaceRoot)
        : this.fetchFourSections(workspaceRoot),
      this.cachedFetch<string>(this.currentUserCache, workspaceRoot, 'user-identity', USER_TTL_MS, false),
    ]);
    const prs = prsOutcome.data;
    const issues = issuesOutcome.data;
    const closed = closedOutcome.data;
    const mergedPRs = mergedOutcome.data;
    const currentUser = userOutcome.data;
    // Every forge-backed section counts, the two searches included (#1645).
    const sections = [prsOutcome, issuesOutcome, closedOutcome, mergedOutcome];
    const rateLimited = sections.find(o => o.rateLimitedUntil !== null);
    const forgeStatus: OverviewData['forgeStatus'] = rateLimited
      ? 'rate-limited'
      : sections.some(o => o.data === null) ? 'unavailable' : 'ok';
    const forgeResetAt = rateLimited ? new Date(rateLimited.rateLimitedUntil as number).toISOString() : undefined;

    // 2b. Spec 1229: judge each builder's gates by its PRs' states (contract 2), decided from
    // the lists just fetched where they hold the PR, else the PR-state cache, else one `pr-view`.
    const needed = new Set(discovered.flatMap(({ parsed }) => parsed ? overlayPrNumbers(parsed) : []));
    const prStates = await this.resolvePrStates(workspaceRoot, needed, prs, mergedPRs);
    for (const { builder, parsed } of discovered) {
      if (parsed) applyGatePrOverlay(builder, parsed, n => prStates.get(n));
    }

    // 3. Process PRs
    let pendingPRs: OverviewPR[] = [];
    if (prs === null) {
      errors.prs = describeMissing(prsOutcome, 'PRs');
    } else {
      pendingPRs = prs.map(pr => ({
        id: String(pr.number),
        title: pr.title,
        url: pr.url,
        reviewStatus: pr.reviewDecision || 'REVIEW_REQUIRED',
        linkedIssue: parseLinkedIssue(pr.body || '', pr.title),
        createdAt: pr.createdAt,
        author: pr.author?.login,
        reviewRequests: pr.reviewRequests ?? [],
        isDraft: pr.isDraft ?? false,
      }));
    }

    const prLinkedIssues = new Set(
      pendingPRs
        .map(pr => pr.linkedIssue)
        .filter((id): id is string => id !== null),
    );

    // 4. Process issues and derive backlog
    let backlog: OverviewBacklogItem[] = [];
    // `issue-list` is open-only, so a closed issue (merged via `Fixes #N`), one
    // torn down mid-cleanup, or a failed fetch (issues === null) is absent here.
    const issueAreaMap = issues
      ? new Map(issues.map(i => [String(i.number), parseArea(i.labels)]))
      : null;
    if (issues === null) {
      errors.issues = describeMissing(issuesOutcome, 'issues');
    } else {
      backlog = deriveBacklog(issues, workspaceRoot, activeBuilderIssues, prLinkedIssues);

      // Enrich builder titles from the cached issue list. (status.yaml stores a
      // slug, not the human-readable title.) Title keeps its own local fallback
      // — the slug — so it doesn't need the resolved-enrichment cache.
      const issueTitleMap = new Map(issues.map(i => [String(i.number), i.title]));
      for (const b of builders) {
        if (b.issueId === null) continue;
        const title = issueTitleMap.get(b.issueId);
        if (title) b.issueTitle = title;
      }
    }

    // Resolve issue-derived fields (today: `area`) through the enrichment cache
    // so they survive refreshes where the issue is unreachable — instead of
    // snapping back to the UNCATEGORIZED_AREA default while the builder is still
    // listed during teardown (PIR #907). Gated on issue reachability, not value
    // emptiness, so a reachable-but-unlabeled issue still resolves (and caches)
    // a genuine `Uncategorized`.
    for (const b of builders) {
      if (b.issueId === null) continue;
      const issueReachable = issueAreaMap?.has(b.issueId) ?? false;
      const area = this.resolvedEnrichment.resolve(
        b.worktreePath,
        'area',
        issueReachable,
        issueReachable ? issueAreaMap!.get(b.issueId)! : undefined,
      );
      if (area) b.area = area;
    }
    this.resolvedEnrichment.prune(new Set(builders.map(b => b.worktreePath)));

    // 5. Process recently closed issues — enrich with artifact paths and PR URLs
    let recentlyClosed: OverviewRecentlyClosed[] = [];
    if (closed !== null) {
      // Build issue→prUrl map from merged PRs
      const issueToPrUrl = new Map<string, string>();
      if (mergedPRs) {
        for (const pr of mergedPRs) {
          const linkedIssue = parseLinkedIssue(pr.body || '', pr.title);
          // `url` is optional on the recently-merged contract; a PR without one links nothing.
          if (linkedIssue !== null && pr.url) {
            issueToPrUrl.set(linkedIssue, pr.url);
          }
        }
      }

      // Scan artifact directories for spec/plan/review files
      const specFiles = scanArtifactDir(path.join(workspaceRoot, 'codev', 'specs'));
      const planFiles = scanArtifactDir(path.join(workspaceRoot, 'codev', 'plans'));
      const reviewFiles = scanArtifactDir(path.join(workspaceRoot, 'codev', 'reviews'));

      recentlyClosed = closed.map(issue => {
        const id = String(issue.number);
        const { type } = parseLabelDefaults(issue.labels);
        const specFile = specFiles.get(id);
        const planFile = planFiles.get(id);
        const reviewFile = reviewFiles.get(id);
        const item: OverviewRecentlyClosed = {
          id,
          title: issue.title,
          url: issue.url,
          type,
          closedAt: issue.closedAt!,
        };
        if (issueToPrUrl.has(id)) item.prUrl = issueToPrUrl.get(id);
        if (specFile) item.specPath = `codev/specs/${specFile}`;
        if (planFile) item.planPath = `codev/plans/${planFile}`;
        if (reviewFile) item.reviewPath = `codev/reviews/${reviewFile}`;
        return item;
      });

      // Forge search APIs return relevance ("best match") order, not closure
      // order, so sort most-recently-closed first here: one fix for every
      // forge, since `closedAt` is present on every item (issue #1191). Parse to
      // epoch millis rather than compare strings: provider scripts aren't
      // guaranteed to emit a normalized ISO form, matching the 24h-window filter.
      recentlyClosed.sort(
        (a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime(),
      );
    }

    // Per-builder queued-feedback counts (#1410): read each builder's pending
    // review-comment queue file. Only non-zero entries are carried, so the map
    // stays `{}` when nothing is queued anywhere; a builder absent from it reads
    // as 0 on every consumer.
    const queuedFeedback: Record<string, number> = {};
    for (const b of builders) {
      const count = countQueuedFeedback(b.worktreePath);
      if (count > 0) queuedFeedback[b.id] = count;
    }
    const feedbackMode = readFeedbackMode(workspaceRoot);

    // `architects` defaults to `[]` here — the filesystem/git-derived overview
    // has no view of the live terminal sessions. `handleOverview` (tower-routes.ts)
    // injects the real architect list before serialization, with each builder's
    // `lastDataAt` and served state (`applyLiveAgentFacts`, live-agents.ts).
    const result: OverviewData = { builders, pendingPRs, backlog, recentlyClosed, architects: [], heldCount, mailboxEscalated, heldDetails, heldReasons, heldForReleaseCount, waitingForPeerCount, queuedFeedback, feedbackMode, forgeStatus };
    if (forgeResetAt) {
      result.forgeResetAt = forgeResetAt;
    }
    // #1740: tell clients whether issue ids are numbers or tracker keys, so
    // they can accept `ENG-123` input on Jira/Linear workspaces only.
    const issueIdKind = issueIdKindFor(workspaceRoot);
    if (issueIdKind) {
      result.issueIdKind = issueIdKind;
    }
    if (currentUser) {
      result.currentUser = currentUser;
    }
    if (Object.keys(errors).length > 0) {
      result.errors = errors;
    }
    return result;
  }

  /**
   * Spec 2045: the issue titles and open-PR draft flags this cache already holds for
   * `workspaceRoot`, for the machine's agents read, which never waits on the forge. It reads the
   * four-section and the bundled entries alike, and never dispatches a fetch, consults the rate
   * limiter or touches a shared build. A held list is served whatever its age: the overview's own
   * reads refresh it, and a failed refresh replaces it with nothing, which reads as not known.
   */
  peekForgeFacts(workspaceRoot: string): HeldForgeFacts {
    const bundle = this.bundleOpenCache.get(workspaceRoot);
    const issues = newestHeldList(this.issueCache.get(workspaceRoot), bundle, open => open.issues);
    const prs = newestHeldList(this.prCache.get(workspaceRoot), bundle, open => open.prs);
    const merged = newestHeldList(
      this.mergedPRCache.get(workspaceRoot),
      this.bundleRecentCache.get(workspaceRoot),
      recent => recent.recentlyMerged,
    );
    // The order `resolvePrStates` consults them in: the open list, the merged list, the cache.
    const prStates = new Map<number, PrState>();
    const now = this.now();
    for (const [n, entry] of this.prStateCache.get(workspaceRoot) ?? []) {
      if (now < entry.expiresAt) prStates.set(n, entry.state);
    }
    for (const n of new Set([...(merged ?? []), ...(prs ?? [])].map(pr => pr.number))) {
      const listed = prStateFromLists(n, prs, merged);
      if (listed) prStates.set(n, listed);
    }
    return {
      // As the overview's own title enrichment: an empty title is no title.
      issueTitles: issues === null
        ? null
        : new Map(issues.filter(issue => issue.title).map(issue => [String(issue.number), issue.title])),
      prDrafts: prs === null ? null : new Map(prs.map(pr => [pr.number, pr.isDraft ?? false])),
      prStates,
    };
  }

  /**
   * Spec 1229 (contract 3, S3): the states of builders' PRs `numbers`. The recently-merged list
   * gives `merged` (it wins over the open list, which may predate the merge); the open list (`open`,
   * as just fetched; null when it is not held) gives `open`; then the PR-state cache; only a PR none
   * of them holds costs one `pr-view`. A `merged` answer, from the list or a read, is kept for the
   * life of the process; a `closed` one until the PR is in the open list again; an `open` one from
   * a read for `OPEN_PR_STATE_TTL_MS`.
   */
  private async resolvePrStates(
    workspaceRoot: string,
    numbers: Iterable<number>,
    open: ReadonlyArray<{ number: number }> | null,
    merged: ReadonlyArray<{ number: number; mergedAt?: string }> | null,
  ): Promise<Map<number, PrState>> {
    const cache = this.prStateCacheFor(workspaceRoot);
    const states = new Map<number, PrState>();
    const toRead: number[] = [];
    const now = this.now();
    for (const n of numbers) {
      const listed = prStateFromLists(n, open, merged);
      if (listed?.state === 'open') {
        // Open again: a held `closed` answer no longer holds.
        if (cache.get(n)?.state.state === 'closed') cache.delete(n);
        states.set(n, listed);
      } else if (listed?.state === 'merged') {
        cache.set(n, { state: listed, expiresAt: Infinity });
        states.set(n, listed);
      } else {
        const held = cache.get(n);
        if (held && now < held.expiresAt) states.set(n, held.state);
        else toRead.push(n);
      }
    }
    const read = await Promise.all(toRead.map(n => this.readBuilderPr(workspaceRoot, n)));
    toRead.forEach((n, i) => states.set(n, read[i]));
    return states;
  }

  private prStateCacheFor(workspaceRoot: string): Map<number, PrStateEntry> {
    let cache = this.prStateCache.get(workspaceRoot);
    if (!cache) {
      cache = new Map();
      this.prStateCache.set(workspaceRoot, cache);
    }
    return cache;
  }

  /**
   * One `pr-view` of PR `n`, single-flight per `<workspace>:<PR>`, on the backend's rate-limit
   * budget: while that budget is suspended no read is made and the state is `not checked:
   * rate-limited until <T>`; a rate-limited answer suspends it. The answer is held as
   * `PrStateEntry` says. Never rejects.
   */
  private readBuilderPr(workspaceRoot: string, n: number): Promise<PrState> {
    const key = `${workspaceRoot}:${n}`;
    const existing = this.prViewInflight.get(key);
    if (existing) return existing;
    const cache = this.prStateCacheFor(workspaceRoot);
    const backend = resolveForgeBackend('pr-view', { cwd: workspaceRoot });
    if (backend === null) {
      const disabled: PrState = { state: 'not checked', reason: 'pr-view disabled' };
      cache.set(n, { state: disabled, expiresAt: this.now() + LIST_TTL_MS });
      return Promise.resolve(disabled);
    }
    const budget = budgetKeyFor(backend, 'pr-view');
    const suspendedUntil = this.limiter.resetAt(budget, this.now());
    if (suspendedUntil !== null) {
      return Promise.resolve({ state: 'not checked', reason: `rate-limited until ${new Date(suspendedUntil).toISOString()}` });
    }
    const dispatchedAt = this.now();
    const flight = readPrState(n, {
      workspaceRoot,
      cwd: workspaceRoot,
      timeoutMs: OVERVIEW_PR_VIEW_TIMEOUT_MS,
      onForgeError: errorText => { this.limiter.noteFailure(budget, backend, workspaceRoot, errorText, this.now()); },
    }).then((read): PrState => {
      const now = this.now();
      if (read.state === 'not checked') {
        const until = read.reason === RATE_LIMITED_REASON ? this.limiter.resetAt(budget, now) : null;
        const failed: PrState = until === null ? read : { state: 'not checked', reason: `rate-limited until ${new Date(until).toISOString()}` };
        cache.set(n, { state: failed, expiresAt: now + LIST_TTL_MS });
        return failed;
      }
      this.limiter.noteSuccess(budget, dispatchedAt);
      // An open answer is the one that can go stale unseen: the PR may merge while Tower builds no
      // overview for longer than the recently-merged window, so it is read again after its hold.
      cache.set(n, { state: read, expiresAt: read.state === 'open' ? now + OPEN_PR_STATE_TTL_MS : Infinity });
      return read;
    }).finally(() => {
      // Identity check: a settling flight must never unregister a newer one.
      if (this.prViewInflight.get(key) === flight) this.prViewInflight.delete(key);
    });
    this.prViewInflight.set(key, flight);
    return flight;
  }

  /**
   * Mark the open lists (PRs, issues) stale. Porch, cleanup and the VS Code
   * review queue call this after every mutation, so it is not a human signal
   * (#1645): it never clears a suspension or a cached failure, never touches
   * the search or identity caches, and a list is refetched for it at most once
   * per `INVALIDATE_DEBOUNCE_MS` per workspace. In bundled mode only the bundle's
   * open-lists half is a list entry; its searches half is not (Spec 1647).
   */
  invalidate(): void {
    this.invalidatedAt = this.now();
    this.dropSharedBuilds();
    // Note: resolvedEnrichment is deliberately NOT cleared here. It must survive
    // invalidation so a cleanup-triggered refresh (which calls invalidate()) can
    // still fall back to a builder's resolved area instead of UNCATEGORIZED
    // (PIR #907). It self-prunes in getOverview when a builder disappears.
  }

  // ===========================================================================
  // Private cache helpers (#1645)
  // ===========================================================================

  /** `overview-bundle` as two entries: the open lists as a list, the searches as searches. */
  private async fetchBundledSections(cwd: string): Promise<SectionOutcomes> {
    const [open, recent] = await Promise.all([
      this.cachedFetch<OverviewBundleOpen>(this.bundleOpenCache, cwd, 'overview-bundle', LIST_TTL_MS, true, 'open'),
      this.cachedFetch<OverviewBundleRecent>(this.bundleRecentCache, cwd, 'overview-bundle', SEARCH_TTL_MS, false, 'recent'),
    ]);
    return splitBundle(open, recent);
  }

  /** The four per-section concepts, each cached on its own. */
  private fetchFourSections(cwd: string): Promise<SectionOutcomes> {
    return Promise.all([
      this.cachedFetch<ForgePR[]>(this.prCache, cwd, 'pr-list', LIST_TTL_MS, true),
      this.cachedFetch<ForgeIssueListItem[]>(this.issueCache, cwd, 'issue-list', LIST_TTL_MS, true),
      this.cachedFetch<ForgeIssueListItem[]>(this.closedCache, cwd, 'recently-closed', SEARCH_TTL_MS, false),
      this.cachedFetch<MergedPrItem[]>(this.mergedPRCache, cwd, 'recently-merged', SEARCH_TTL_MS, false),
    ]);
  }

  /**
   * Serve `concept` for `cwd` from cache, or dispatch exactly one fetch.
   * `listCache` entries additionally honour invalidate() (debounced).
   * `sections` selects the half of `overview-bundle`, and keys its own flight.
   */
  private cachedFetch<T>(
    cache: Map<string, CacheEntry<T>>,
    cwd: string,
    concept: OverviewConcept,
    ttl: number,
    listCache: boolean,
    sections?: OverviewBundleSections,
  ): Promise<FetchOutcome<T>> {
    const now = this.now();
    const backend = overviewBackend(concept, cwd);
    const budget = backend === null ? null : budgetKeyFor(backend, concept);
    const entry = cache.get(cwd);
    const withinTtl = entry !== undefined && now < entry.expiresAt;
    // Only a *positive* entry goes stale on invalidation: a refresh means "my
    // data may be stale", never "the forge has recovered".
    const invalidated = listCache && entry !== undefined && entry.data !== null
      && entry.fetchedAt < this.invalidatedAt && now - entry.fetchedAt >= INVALIDATE_DEBOUNCE_MS;
    const rateLimitedUntil = budget === null ? null : this.limiter.resetAt(budget, now);

    if (withinTtl && !invalidated) {
      return Promise.resolve({ data: entry.data, rateLimitedUntil, backend, reason: entry.reason });
    }
    if (rateLimitedUntil !== null) {
      // Suspended: a list still inside its TTL is served stale; an expired one is empty.
      return Promise.resolve({ data: withinTtl ? entry.data : null, rateLimitedUntil, backend });
    }
    if (backend === null || budget === null) {
      return Promise.resolve({ data: null, rateLimitedUntil: null, backend: null });
    }

    const key = sections === undefined ? `${cwd}:${concept}` : `${cwd}:${concept}:${sections}`;
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<FetchOutcome<T>>;
    const flight = this.dispatch(cache, cwd, concept, ttl, backend, budget, sections).finally(() => {
      // Identity check: a settling flight must never unregister a newer one.
      if (this.inflight.get(key) === flight) this.inflight.delete(key);
    });
    this.inflight.set(key, flight as Promise<FetchOutcome<unknown>>);
    return flight;
  }

  /** Run the concept once and record the outcome. Never rejects. */
  private async dispatch<T>(
    cache: Map<string, CacheEntry<T>>,
    cwd: string,
    concept: OverviewConcept,
    ttl: number,
    backend: string,
    budget: string,
    sections?: OverviewBundleSections,
  ): Promise<FetchOutcome<T>> {
    const dispatchedAt = this.now();
    let data: T | null = null;
    let errorText: string | null = null;
    let reason: string | undefined;
    try {
      const result = await fetchForOverview(concept, cwd, sections);
      data = result.data as T | null;
      if (result.error) errorText = `${result.error.stderr}\n${result.error.message}`;
      else if (data === null) errorText = '';
      if (result.malformed !== undefined) reason = `${concept} output malformed (${result.malformed})`;
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err);
    }
    const now = this.now();
    if (errorText !== null) {
      const suspended = this.limiter.noteFailure(budget, backend, cwd, errorText, now);
      cache.set(cwd, { data: null, fetchedAt: dispatchedAt, expiresAt: now + this.failureWindow(`${cwd}:${budget}`, now), reason });
      return { data: null, rateLimitedUntil: suspended ? this.limiter.resetAt(budget, now) : null, backend, reason };
    }
    this.limiter.noteSuccess(budget, dispatchedAt);
    this.failureWindows.delete(`${cwd}:${budget}`);
    cache.set(cwd, { data, fetchedAt: dispatchedAt, expiresAt: now + ttl });
    return { data, rateLimitedUntil: null, backend };
  }

  /** Current failure window for a key; escalates once per elapsed window, not per failure. */
  private failureWindow(key: string, now: number): number {
    const w = this.failureWindows.get(key);
    if (w && now < w.startedAt + w.ttl) return w.ttl;
    const level = w ? w.level + 1 : 0;
    const ttl = Math.min(FAILURE_WINDOW_MIN_MS * 2 ** level, FAILURE_WINDOW_MAX_MS);
    this.failureWindows.set(key, { level, startedAt: now, ttl });
    return ttl;
  }
}

/** Degraded-mode text naming the real reason and the real backend (never "GitHub" on GitLab). */
function describeMissing(outcome: FetchOutcome<unknown>, what: string): string {
  if (outcome.rateLimitedUntil !== null) {
    return `${outcome.backend} rate limited until ${new Date(outcome.rateLimitedUntil).toISOString()} — ${what} unavailable`;
  }
  if (outcome.backend === null) return `forge concept disabled — ${what} unavailable`;
  // The two bundle cases: the CLI ran fine, so "CLI unavailable" would be wrong (Spec 1647).
  if (outcome.nullSection) return `overview-bundle returned no ${what}`;
  if (outcome.reason !== undefined) return `${outcome.reason} — could not fetch ${what}`;
  return `${outcome.backend} CLI unavailable — could not fetch ${what}`;
}
