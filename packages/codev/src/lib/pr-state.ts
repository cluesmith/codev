/**
 * What the forge says about a PR, and whether a gate tied to it is still waiting (Spec 1229).
 *
 * Pure: no imports, no IO. Every reader that decides "is this gate waiting on a human" (porch
 * pending, porch status, Tower's overview, afx status, the machine read) applies `gateEnded`
 * from here, so they cannot disagree. `codev check` normalizes the forge's state word with the
 * same `normalizePrState`.
 */

/**
 * A PR's state as one forge read reported it. `not checked` is a read that failed or answered
 * with nothing usable; it never stands for "open" or "absent".
 */
export type PrState =
  | { state: 'open'; headSha?: string }
  | { state: 'merged'; mergedAt: string; headSha?: string }
  | { state: 'closed'; headSha?: string }
  | { state: 'not checked'; reason: string };

/**
 * How much earlier than the forge's `mergedAt` a non-`pr` gate must have been requested to count
 * as ended by the merge (contract 2). A gate requested after the merge (a legacy post-merge
 * `verify-approval`) must never be hidden by a local clock running behind the forge's.
 */
export const MERGE_CLOCK_MARGIN_MS = 300_000;

/** The forge's state word, normalized: upper-cased, `OPENED` → `OPEN`, and `MERGED` once merged. */
export function normalizePrState(state: string, mergedAt: string | null): string {
  if (mergedAt) return 'MERGED';
  const upper = state.toUpperCase();
  return upper === 'OPENED' ? 'OPEN' : upper;
}

/** A full commit id: 40 (SHA-1) or 64 (SHA-256) lowercase hexadecimal characters. */
export function isFullCommitId(s: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s);
}

function isTimestamp(value: string): boolean {
  return Number.isFinite(Date.parse(value));
}

/**
 * A `pr-view` answer as a `PrState`. The presets for every forge report `state` and `mergedAt`
 * (GitHub `MERGED`, GitLab `merged`, Gitea `closed` with a merge time). An answer with no usable
 * state, or merged with no usable merge time, is `not checked` with the reason: a reader must not
 * guess from it.
 */
export function prStateFromView(data: unknown): PrState {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { state: 'not checked', reason: 'pr-view returned something other than a JSON object' };
  }
  const view = data as Record<string, unknown>;
  if (typeof view.state !== 'string' || view.state === '') {
    return { state: 'not checked', reason: 'pr-view returned no state' };
  }
  let mergedAt: string | null = null;
  if (view.mergedAt !== undefined && view.mergedAt !== null && view.mergedAt !== '') {
    if (typeof view.mergedAt !== 'string' || !isTimestamp(view.mergedAt)) {
      return { state: 'not checked', reason: `pr-view returned mergedAt ${JSON.stringify(view.mergedAt)}, not a timestamp` };
    }
    mergedAt = view.mergedAt;
  }
  const head = typeof view.headRefOid === 'string' && isFullCommitId(view.headRefOid) ? { headSha: view.headRefOid } : {};
  const normalized = normalizePrState(view.state, mergedAt);
  if (normalized === 'MERGED') {
    if (mergedAt === null) return { state: 'not checked', reason: 'pr-view reported the PR merged with no merge time' };
    return { state: 'merged', mergedAt, ...head };
  }
  if (normalized === 'OPEN') return { state: 'open', ...head };
  if (normalized === 'CLOSED') return { state: 'closed', ...head };
  return { state: 'not checked', reason: `pr-view returned state ${JSON.stringify(view.state)}` };
}

/**
 * PR N's state from lists already fetched: the open-PR list and the recently-merged list. Only
 * membership is evidence; a PR in neither list is `null` (unknown), never closed or merged, because
 * the lists are bounded. A PR in both is merged: a merge is final, and the two lists are fetched
 * and held on their own clocks, so the open one may predate the merge.
 */
export function prStateFromLists(
  n: number,
  open: ReadonlyArray<{ number: number }> | null,
  merged: ReadonlyArray<{ number: number; mergedAt?: string }> | null,
): PrState | null {
  const hit = merged?.find((pr) => pr.number === n);
  if (hit && typeof hit.mergedAt === 'string' && isTimestamp(hit.mergedAt)) return { state: 'merged', mergedAt: hit.mergedAt };
  if (open?.some((pr) => pr.number === n)) return { state: 'open' };
  return null;
}

function isPrNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0;
}

/**
 * The PR a project's merge-deciding gate is tied to: the gate's recorded `pr`, else the last
 * `pr_history` entry, which is the PR that gate is (or will be) asked for. Null with neither.
 */
export function prOnRecord(
  gate: { pr?: number } | undefined,
  prHistory: ReadonlyArray<{ pr_number: number }> | undefined,
): number | null {
  if (isPrNumber(gate?.pr)) return gate.pr;
  const last = prHistory?.[prHistory.length - 1];
  return last && isPrNumber(last.pr_number) ? last.pr_number : null;
}

/**
 * The PR a gate decides: its recorded `pr`; for a legacy `pr` gate without one, the last
 * `pr_history` entry, which is the PR that gate is asked for. Any other legacy gate is tied to
 * no PR.
 */
export function gatePrNumber(
  gateName: string,
  gate: { pr?: number } | undefined,
  prHistory: ReadonlyArray<{ pr_number: number }> | undefined,
): number | null {
  if (gateName === 'pr') return prOnRecord(gate, prHistory);
  return isPrNumber(gate?.pr) ? gate.pr : null;
}

/**
 * Contract 2: whether a pending, requested gate has ended, given its PR's state. A closed PR ends
 * any gate. A merged PR ends the `pr` gate always, and any other gate only when it was requested
 * at least `MERGE_CLOCK_MARGIN_MS` before the merge. An open PR, a failed read, or a request time
 * that cannot be read ends nothing.
 */
export function gateEnded(gateName: string, requestedAt: string | undefined, prState: PrState): boolean {
  if (prState.state === 'closed') return true;
  if (prState.state !== 'merged') return false;
  if (gateName === 'pr') return true;
  if (requestedAt === undefined) return false;
  const requested = Date.parse(requestedAt);
  const merged = Date.parse(prState.mergedAt);
  if (!Number.isFinite(requested) || !Number.isFinite(merged)) return false;
  return requested <= merged - MERGE_CLOCK_MARGIN_MS;
}

/** The words every reader shows for PR N's state. */
export function prStateWords(n: number, prState: PrState): string {
  if (prState.state === 'not checked') return `PR state not checked: ${prState.reason}`;
  return `PR #${n} ${prState.state}`;
}

/**
 * One line naming PR N and its state, for a listing that shows several PRs (`porch pending`,
 * `porch status`): the merge time when merged, and the PR's number beside a failed read.
 */
export function prStateLine(n: number, prState: PrState): string {
  if (prState.state === 'not checked') return `PR #${n} — ${prStateWords(n, prState)}`;
  if (prState.state === 'merged') return `${prStateWords(n, prState)} ${prState.mergedAt}`;
  return prStateWords(n, prState);
}
