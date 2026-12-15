import type { AgentLaunchFields, ArchitectState, NeedsInputDetail, OverviewBuilder, OverviewData, PeerNeedsInput, ServedAgentState } from '@cluesmith/codev-types';
import { NO_INPUT_BOX_SCREEN, NO_INPUT_BOX_SUMMARY, noInputBoxScreenWords, recognisedScreenWords } from './hold-verdict.js';

// For the workspace view, which imports only this module of the sdk.
export { NO_INPUT_BOX_LABEL, NO_INPUT_BOX_WORDS } from './hold-verdict.js';

/**
 * Threshold (ms) for treating a builder as "idle, likely waiting on input".
 *
 * If Tower last received output from the builder's shellper longer than this
 * ago — and the builder isn't blocked at a gate or completed — it's likely
 * paused at a clarifying question. 5 minutes is conservative enough that
 * legitimate long agent "thinking" pauses rarely false-positive, but short
 * enough that a real wait surfaces while the user is still on-task.
 *
 * Lives here (not in `@cluesmith/codev-types`) because it's *application
 * policy* — the UI rule for interpreting `lastDataAt`. The types
 * package describes the wire contract; this constant decides what the
 * VSCode extension and the web dashboard *do* with it. Co-locating both
 * surfaces' threshold here prevents silent UI drift where one says
 * "waiting" and the other says "active" for the same builder.
 */
export const IDLE_WAITING_THRESHOLD_MS = 5 * 60 * 1000;

/**
 * Issue #2036: the `OverviewData` fields that change on almost every fetch without anything else
 * changing. `idleMs` is computed against Tower's clock on every request, `lastDataAt` moves on
 * each PTY output frame, and an agent state's `activityAt` on each accepted lifecycle report. A
 * client that skips a redraw when a refetch is unchanged compares the overview without these
 * (and with whatever it renders from them). Tower's tests assert that two consecutive responses
 * for an unchanged workspace differ only in these, so a new per-request field fails a test
 * instead of silently restoring a redraw per event.
 */
export const OVERVIEW_VOLATILE_FIELDS: readonly string[] = ['idleMs', 'lastDataAt', 'activityAt'];

/** The attention class of an agent, as the shared classifier sees it. */
export type AgentAttentionState = 'blocked' | 'needs-input' | 'idle' | 'dead' | 'working';

/** True when an ISO timestamp is older than `thresholdMs`. Absent or unparseable is never stale. */
function olderThan(iso: string | null | undefined, thresholdMs: number, now: number): boolean {
  if (!iso) { return false; }
  return now - new Date(iso).getTime() > thresholdMs;
}

/**
 * Apply the `working` staleness rule to a served state. A reported `working` is trusted only while
 * the agent's PTY output is fresher than `IDLE_WAITING_THRESHOLD_MS` (the TUI repaints while a turn
 * runs). Past it the agent reads as `idle`, so a turn end that never arrived (an interrupt, a report
 * lost while Tower was down) behaves as today's silence rule would (SC6). One with `backgroundWork` is
 * `idle` at once: its turn ended, and only its background task runs (Issue #2336). A Tower since then
 * serves that as `idle` itself; an older one, which a client can be newer than, serves `working`. A
 * `null` or absent state is `null`.
 */
function classifyServedState(
  agentState: ServedAgentState | null | undefined,
  lastDataAt: string | null | undefined,
  now: number,
): AgentAttentionState | null {
  if (!agentState) { return null; }
  if (agentState.state !== 'working') { return agentState.state; }
  if (agentState.backgroundWork || olderThan(lastDataAt, IDLE_WAITING_THRESHOLD_MS, now)) { return 'idle'; }
  return 'working';
}

/**
 * Issue #2336: what every surface puts beside an idle agent that left its own background work running
 * when it ended its turn. A detail in words, never a state: the agent does nothing until that work wakes
 * it, or a person does.
 */
export const BACKGROUND_WORK_WORDS = 'background task running';

/** {@link BACKGROUND_WORK_WORDS} for an agent that left some running, else `null`. For a row drawn as idle only. */
export function describeBackgroundWork(agentState: Pick<ServedAgentState, 'backgroundWork'> | null | undefined): string | null {
  return agentState?.backgroundWork ? BACKGROUND_WORK_WORDS : null;
}

/**
 * The attention class of an architect from its served state: the same rule `deriveAttention`
 * applies to architects (a stale `working` reads as `idle`). `null` when Tower serves no state.
 * Exported so a client can tell when an architect's rendered state changed without re-deriving
 * it (Issue #2036).
 */
export function architectAttentionState(a: ArchitectState, now: number = Date.now()): AgentAttentionState | null {
  return classifyServedState(a.agentState, a.lastDataAt, now);
}

/** True when the builder's lane is finished: it never counts as waiting or dead (SC14). */
function isFinished(b: OverviewBuilder): boolean {
  return b.phase === 'complete' || b.phase === 'verified';
}

/**
 * Spec 1595: the single attention classifier over a builder's served state. Returns `null` for a
 * complete or verified builder, and for a builder Tower serves no state for (unknown: the caller
 * falls back to the PTY-silence rule). Otherwise the served state, with a stale `working` read as
 * `idle`. A served `blocked` is returned so callers can keep it on their existing gate path.
 */
export function agentAttentionState(b: OverviewBuilder, now: number = Date.now()): AgentAttentionState | null {
  if (isFinished(b)) { return null; }
  return classifyServedState(b.agentState, b.lastDataAt, now);
}

/**
 * True iff the builder is waiting on a human: its served state is `needs-input`, `idle` or `dead`
 * (a stale `working` reads as `idle`). With no served state, the PTY-silence rule: silent past
 * `IDLE_WAITING_THRESHOLD_MS` while still able to make progress (not blocked at a gate, not
 * completed/verified, and Tower has a `lastDataAt` timestamp for it).
 *
 * Canonical predicate for the third "needs me" state alongside `blocked`.
 * UI surfaces should call this rather than reimplementing the threshold
 * check.
 */
export function isIdleWaiting(b: OverviewBuilder, now: number = Date.now()): boolean {
  if (isFinished(b)) { return false; }
  // A porch gate is the human's move on the gate path, whatever the served state says.
  if (b.blocked) { return false; }
  const state = agentAttentionState(b, now);
  if (state !== null) { return isWaitingState(state); }
  if (!b.lastDataAt) { return false; }
  return now - new Date(b.lastDataAt).getTime() > IDLE_WAITING_THRESHOLD_MS;
}

/**
 * Spec 1595: the phrase every surface shows for what a `needs-input` agent is waiting on, so the
 * extension and the dashboard word it identically: `at a permission prompt: <tool> <summary>`,
 * `asking a question`, a dialog's words (Issue #2146), that no input box was found (Issue #2214), or
 * `needs input` when the detail is absent or of another kind. The tool and summary are copied verbatim; callers render the result as plain
 * text, never as markup (SC19).
 */
export function describeNeedsInput(detail: NeedsInputDetail | undefined): string {
  if (detail === undefined) { return 'needs input'; }
  if (foundNoInputBox(detail)) { return NO_INPUT_BOX_SUMMARY; }
  // Issue #2146: Tower read a dialog on the agent's screen; its words are the summary.
  if (detail.kind === 'dialog') { return detail.summary || 'waiting at a dialog in its terminal'; }
  if (detail.kind === 'question') { return 'asking a question'; }
  if (detail.kind !== 'permission') { return 'needs input'; }
  const subject = [detail.tool, detail.summary].filter((part): part is string => !!part).join(' ');
  if (subject === '') { return 'at a permission prompt'; }
  return `at a permission prompt: ${subject}`;
}

/**
 * Issue #2214: whether a detail says that Tower has found no input box in the agent's terminal for a
 * while. It is of the `dialog` kind, because an older Tower refuses a read carrying a kind it does
 * not know, but it may be no dialog at all, so a surface that names the wait asks this first.
 */
export function foundNoInputBox(detail: NeedsInputDetail | undefined): boolean {
  return detail?.kind === 'dialog' && detail.screen === NO_INPUT_BOX_SCREEN;
}

/** Issue #2191: what a reader says for an agent at a screen whose id it does not know. */
export const NEEDS_A_PERSON = 'needs a person';

/**
 * Issue #2191: the words for what a `needs-input` agent waits on, read from another Tower (or
 * this one's read) by identifiers only. A dialog's screen id is worded here, by the reader, from
 * the same words Tower serves locally. An id this reader does not know reads as
 * {@link NEEDS_A_PERSON}. Any other kind gets {@link describeNeedsInput}'s words for that kind
 * with no detail, because a read carries none. No detail at all also reads as
 * {@link NEEDS_A_PERSON}: an older Tower sends none, and an agent may report `needs-input` without
 * one.
 */
export function describePeerNeedsInput(needsInput: PeerNeedsInput | undefined): string {
  if (needsInput === undefined) return NEEDS_A_PERSON;
  if (needsInput.kind === 'dialog') {
    return recognisedScreenWords(needsInput.screen) ?? noInputBoxScreenWords(needsInput.screen) ?? NEEDS_A_PERSON;
  }
  return describeNeedsInput({ kind: needsInput.kind });
}

/**
 * Issue #2146: whether Tower reads the agent at a dialog only a person answers, or (Issue #2214) has
 * found no input box in its terminal for a while: a served `needs-input` whose detail is Tower's
 * `dialog`. Such an agent is stopped whatever its porch gate says, so surfaces show it even beside a
 * gate. To name which, see {@link foundNoInputBox}.
 */
export function isAtDialog(agent: { agentState?: ServedAgentState | null }): boolean {
  return agent.agentState?.state === 'needs-input' && agent.agentState.needsInput?.kind === 'dialog';
}

/**
 * Spec 2178 (R7): how every surface (`afx status`, VS Code, the web dashboard) shows what an agent
 * was started on. `name` is what a tag shows, where {@link launchTag} gives one; `full` is what a
 * tooltip and `afx status` show.
 */
export interface LaunchLabel {
  /** `recorded` for a record, `unrecorded` for an older agent (R6), `unreadable` for a record that could not be read. */
  kind: 'recorded' | 'unrecorded' | 'unreadable';
  /** The profile's name, `unrecorded`, or `unreadable`. */
  name: string;
  /** `<profile> · <harness>` (`(none named)` for a `default` naming none), `unrecorded`, or why it could not be read. */
  full: string;
  /** The harness the record names; null when it names none, or there is no record that could be read. */
  harness: string | null;
}

/**
 * An agent's {@link LaunchLabel}, from the launch fields Tower serves with it. Null when they are
 * absent (a Tower that predates them), so a surface shows nothing it did not show before. An
 * unreadable record is said to be one, never shown as unrecorded.
 */
export function launchLabel(agent: AgentLaunchFields): LaunchLabel | null {
  if (typeof agent.launchUnreadable === 'string') {
    return { kind: 'unreadable', name: 'unreadable', full: `launch record unreadable: ${agent.launchUnreadable}`, harness: null };
  }
  if (agent.profile === undefined) return null;
  if (agent.profile === null) return { kind: 'unrecorded', name: 'unrecorded', full: 'unrecorded', harness: null };
  const harness = agent.harness ?? null;
  return { kind: 'recorded', name: agent.profile, full: `${agent.profile} · ${harness ?? '(none named)'}`, harness };
}

/**
 * Issue #2229: the program a harness name stands for, by the rules that identify one from a command
 * (`detectHarnessFromCommand`, and agy or Antigravity for Gemini): Claude Code, Codex, Gemini, or
 * `other` for any other (opencode, a harness named for someone's own setup). The match is by what
 * the name contains, as loose as those rules on purpose (`wagyu-runner` contains `agy`): change
 * them together or not at all.
 */
export type LaunchProgram = 'claude-code' | 'codex' | 'gemini' | 'other';

const PROGRAM_NAMES: Record<Exclude<LaunchProgram, 'other'>, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
};

export function launchProgram(harness: string): LaunchProgram {
  const name = harness.toLowerCase();
  if (name.includes('claude')) return 'claude-code';
  if (name.includes('codex')) return 'codex';
  if (name.includes('gemini') || name.includes('agy') || name.includes('antigravity')) return 'gemini';
  return 'other';
}

/**
 * Issue #2229: a compact place's tag. It shows as {@link LaunchTag.icon}, never as words; what the
 * words were is its accessible name and its hover title, {@link LaunchTag.iconLabel}.
 */
export interface LaunchTag extends LaunchLabel {
  /** The program the agent runs, or `unreadable` for a record that could not be read. */
  icon: LaunchProgram | 'unreadable';
  /** `<program> (profile <profile> · <harness>)`, or why the record could not be read. */
  iconLabel: string;
}

/**
 * What a compact place (an architect's tab, the terminal toolbar, a builder's row) tags an agent
 * with: the icon of the program it runs, for every agent with a record, the workspace's `default`
 * included (Issue #2229, the owner's ruling); a warning for a record that could not be read; null,
 * and no tag, for an agent started before profiles (`unrecorded`) or one a Tower that predates the
 * fields serves. The hover title and `afx status` say the rest.
 */
export function launchTag(label: LaunchLabel | null | undefined): LaunchTag | null {
  if (!label || label.kind === 'unrecorded') return null;
  if (label.kind === 'unreadable') return { ...label, icon: 'unreadable', iconLabel: label.full };
  // Only a `default` whose command names no harness has none: which program that command runs is
  // not known, so it gets the generic icon and says so, never a guess.
  const icon = label.harness === null ? 'other' : launchProgram(label.harness);
  const program = icon !== 'other' ? PROGRAM_NAMES[icon] : (label.harness ?? 'Unnamed program');
  return { ...label, icon, iconLabel: `${program} (profile ${label.full})` };
}

/**
 * The tag a text-only place shows (the VS Code tree's row description, which holds no icon): the
 * profile's name where it is out of the ordinary, a profile someone chose, a one-off or `unreadable`;
 * null for `default` and `unrecorded`, whose words take room and say nothing (Issue #2226). Issue
 * #2229's icon for every recorded agent is for places that can draw one.
 */
export function launchWord(label: LaunchLabel | null | undefined): string | null {
  const tag = launchTag(label);
  return tag === null || (tag.kind === 'recorded' && tag.name === 'default') ? null : tag.name;
}

/** The classifier states that mean "the human's move". */
function isWaitingState(state: AgentAttentionState): state is 'needs-input' | 'idle' | 'dead' {
  return state === 'needs-input' || state === 'idle' || state === 'dead';
}

/**
 * The "what needs a human right now" roll-up, projected from the overview cache — the same
 * cross-client UI policy `isIdleWaiting` embodies, one level up. Lives here (not in
 * `@cluesmith/codev-types`, which is wire-contracts-only) so every client that renders an attention
 * view — the VSCode contextual panel today, the web dashboard / Stream Deck tomorrow — shares one
 * definition of "attention" and cannot drift. Pure and environment-agnostic: it reads fields already
 * on the overview wire and adds no Tower/types surface.
 */

/** A builder an attention row is about (id + its issue, for the row label). */
export interface AttentionBuilderRef {
  builderId: string;
  issueId: string | null;
  issueTitle: string | null;
}

/** A builder parked on a human gate (a blocked porch gate, or a PR awaiting review). */
export interface GateItem extends AttentionBuilderRef {
  /** Display gate label (e.g. "plan review", or "PR review" for a pending PR). */
  gate: string;
  /** Canonical porch gate id (e.g. `plan-approval`; `pr` for a pending PR) — the key a UI maps to
   *  an icon. `null` when Tower reported a blocked label without its gate id. Optional so existing
   *  code constructing a `GateItem` keeps compiling; `deriveAttention` always sets it. */
  gateId?: string | null;
  /** ISO timestamp the builder became blocked, when known (`null` for the PR-ready signal). */
  since: string | null;
}

/** A builder waiting on a human (`isIdleWaiting`): at a prompt, idle, dead, or silent past the threshold. */
export interface WaitingItem extends AttentionBuilderRef {
  /** Spec 1595: what the builder is waiting in, when Tower served a state. Absent when the item
   *  comes from the PTY-silence fallback. */
  state?: 'needs-input' | 'idle' | 'dead';
  /** ISO timestamp the wait began, for an age display: the served state's `since` for a served
   *  needs-input, idle or dead; otherwise the builder's last output (`lastDataAt`). */
  since: string | null;
  /** Issue #2336: present on an `idle` builder whose own background work still runs. */
  backgroundWork?: true;
}

/** Spec 1595: an architect waiting on a human, at a prompt or with its agent dead. An idle
 *  architect is its normal resting state and is never listed. */
export interface ArchitectAttentionItem {
  /** The architect's name (`ArchitectState.name`). */
  architect: string;
  state: 'needs-input' | 'dead';
  /** ISO time the served state began. */
  since: string | null;
}

/** A builder with a countable pending item (held mail rows, or queued review comments). */
export interface CountItem extends AttentionBuilderRef {
  count: number;
}

/**
 * The render-ready attention roll-up. Lists preserve `OverviewData.builders` order (deterministic;
 * no sorting). `isEmpty` is the single flag a UI reads to choose an empty state over the sections.
 */
export interface AttentionSummary {
  /** Builders blocked at a porch gate, plus builders whose PR is awaiting a reviewer. */
  pendingGates: GateItem[];
  /** Builders waiting on a human (not already shown as a gate). */
  waiting: WaitingItem[];
  /** Spec 1595: architects at a prompt or with their agent dead. Counts in the waiting bucket. */
  architects: ArchitectAttentionItem[];
  /** Workspace-wide count of held mailbox rows (all recipients, including architects). */
  heldTotal: number;
  /** True when at least one held row has crossed the escalation age. */
  heldEscalated: boolean;
  /** Per-builder held-mail counts (only builders with at least one held row). */
  heldMail: CountItem[];
  /** Per-builder queued review-comment counts (only builders with at least one queued). */
  queuedFeedback: CountItem[];
  /** True when nothing needs attention: every list empty AND no mail held anywhere. */
  isEmpty: boolean;
}

/** A fresh empty summary. A function (not a shared const) so a caller can never mutate a singleton
 *  handed to the next caller — this helper is public package surface with unknown consumers. */
function emptyAttention(): AttentionSummary {
  return {
    pendingGates: [],
    waiting: [],
    architects: [],
    heldTotal: 0,
    heldEscalated: false,
    heldMail: [],
    queuedFeedback: [],
    isEmpty: true,
  };
}

/**
 * Project the overview cache into the attention roll-up.
 *
 * `data === null` (cache not yet populated, or a transient disconnect) yields the empty summary, so
 * a UI shows an honest empty state rather than stale or half-rendered content. `now` is injectable
 * for the same reason `isIdleWaiting` takes it — deterministic tests of the idle-threshold branch.
 */
export function deriveAttention(data: OverviewData | null, now: number = Date.now()): AttentionSummary {
  if (data === null) {
    return emptyAttention();
  }

  const pendingGates: GateItem[] = [];
  const waiting: WaitingItem[] = [];
  const heldMail: CountItem[] = [];
  const queuedFeedback: CountItem[] = [];

  for (const builder of data.builders) {
    const ref: AttentionBuilderRef = {
      builderId: builder.id,
      issueId: builder.issueId,
      issueTitle: builder.issueTitle,
    };

    // A blocked porch gate (plan / dev review, etc). `blocked` is the display label; `blockedSince`
    // dates it. `prReady` is the separate, uniform "PR waiting on a reviewer" gate signal — a builder
    // can present either, so both are checked independently. A lane parked at the porch `pr` gate
    // with its PR open presents both for the same gate (#1787): keep only the porch row, which
    // carries `since`. A different porch gate plus `prReady` is a real two-row case.
    const atGate = builder.blocked !== null || builder.prReady;
    if (builder.blocked !== null) {
      pendingGates.push({ ...ref, gate: builder.blocked, gateId: builder.blockedGate ?? null, since: builder.blockedSince });
    }
    const porchRowCoversPr = builder.blocked !== null && builder.blockedGate === 'pr';
    if (builder.prReady && !porchRowCoversPr) {
      pendingGates.push({ ...ref, gate: 'PR review', gateId: 'pr', since: null });
    }

    const item = waitingItem(builder, ref, atGate, now);
    if (item !== null) {
      waiting.push(item);
    }

    if (builder.heldCount !== undefined && builder.heldCount > 0) {
      heldMail.push({ ...ref, count: builder.heldCount });
    }

    const queued = data.queuedFeedback[builder.id] ?? 0;
    if (queued > 0) {
      queuedFeedback.push({ ...ref, count: queued });
    }
  }

  const architects = architectItems(data.architects ?? [], now);

  const heldTotal = data.heldCount;
  const isEmpty =
    pendingGates.length === 0 &&
    waiting.length === 0 &&
    architects.length === 0 &&
    heldMail.length === 0 &&
    queuedFeedback.length === 0 &&
    heldTotal === 0;

  return {
    pendingGates,
    waiting,
    architects,
    heldTotal,
    heldEscalated: data.mailboxEscalated,
    heldMail,
    queuedFeedback,
    isEmpty,
  };
}

/**
 * The waiting row for one builder, or `null`. Waiting is the canonical "needs me" state alongside
 * `blocked`, listed only when the builder is not already shown as that same ask:
 * - At a porch gate (`blocked`), the gate row covers it: the human's move either way. Except at a
 *   dialog only a person answers (Issue #2146): the agent cannot act on the gate until it is answered.
 * - With only `prReady`, a served `needs-input` or `dead` is a different ask from the PR review and
 *   is listed; an idle agent whose PR waits on a reviewer is expected and is not (nor is today's
 *   PTY-silence wait).
 */
function waitingItem(builder: OverviewBuilder, ref: AttentionBuilderRef, atGate: boolean, now: number): WaitingItem | null {
  if (builder.blocked !== null && !isAtDialog(builder)) { return null; }
  const state = agentAttentionState(builder, now);
  if (state === null) {
    if (atGate || !isIdleWaiting(builder, now)) { return null; }
    return { ...ref, since: builder.lastDataAt };
  }
  if (!isWaitingState(state)) { return null; }
  if (atGate && state === 'idle') { return null; }
  // A stale `working` reads as idle; its wait began at the last output, not when `working` began.
  let since: string | null = builder.lastDataAt;
  if (builder.agentState && builder.agentState.state === state) { since = builder.agentState.since; }
  if (state === 'idle' && builder.agentState?.backgroundWork) { return { ...ref, state, since, backgroundWork: true }; }
  return { ...ref, state, since };
}

/** Architects at a prompt or with their agent dead, in `OverviewData.architects` order. */
function architectItems(architects: ReadonlyArray<ArchitectState>, now: number): ArchitectAttentionItem[] {
  const items: ArchitectAttentionItem[] = [];
  for (const architect of architects) {
    const state = architectAttentionState(architect, now);
    if (state === 'needs-input' || state === 'dead') {
      items.push({ architect: architect.name, state, since: architect.agentState?.since ?? null });
    }
  }
  return items;
}

/**
 * The **canonical cross-client urgency order** over two `AttentionSummary` values: a comparator
 * that ranks "what needs a human MOST" first. This is `deriveAttention`'s policy one level up —
 * it lives here, beside it, for the same reason (attention is shared UI policy, kept out of the
 * wire-contracts-only types package) so no client re-invents the order and drifts. A workspace-list
 * view sorts its rows with this; a fleet quick-pick presents them in this order.
 *
 * Semantics (a deterministic **total preorder** — distinct summaries may tie, and both callers rely
 * on exactly that, breaking ties with a stable sort):
 *
 * 1. Each summary falls into a single **primary bucket** — the most-urgent signal it carries, in the
 *    order **pending-gate → idle-waiting → held-mail → queued-feedback → quiet**. Waiting builders
 *    and waiting architects share the idle-waiting bucket. A summary with both
 *    a pending gate and held mail is a pending-gate workspace; the lower-urgency signals don't lower
 *    its rank. Lower bucket sorts first.
 * 2. Within a bucket, the tie-break matches the bucket's meaning:
 *    - **pending-gate** and **idle-waiting**: the *oldest* item first (longest-waiting; a `null`
 *      `since` — e.g. the PR-ready signal — sorts as +∞, i.e. last within the bucket).
 *    - **held-mail**: an escalated workspace before a merely-held one; then a higher held total first.
 *    - **queued-feedback**: a higher queued total first.
 * 3. Equal summaries compare `0`. `compareAttention` never breaks a tie on anything outside the
 *    summary (it cannot see the workspace's path or label), so callers that want a stable secondary
 *    order (e.g. by disambiguated label) must **pre-order by that key and use a stable sort**.
 *
 * Pure and dependency-free (reads only the two arguments); `Array.prototype.sort` in every engine
 * Codev targets is stable, so the caller-stable-sort contract in (3) is safe to rely on.
 */
export function compareAttention(a: AttentionSummary, b: AttentionSummary): number {
  const rankA = urgencyBucket(a);
  const rankB = urgencyBucket(b);
  if (rankA !== rankB) { return rankA - rankB; }

  switch (rankA) {
    case 0: // pending gates — oldest gate first
      return ascending(oldestSince(a.pendingGates), oldestSince(b.pendingGates));
    case 1: // idle-waiting — oldest wait first, across builders and architects
      return ascending(oldestWait(a), oldestWait(b));
    case 2: // held mail — escalated first, then higher held total
      if (a.heldEscalated !== b.heldEscalated) { return escalationRank(b) - escalationRank(a); }
      return b.heldTotal - a.heldTotal;
    case 3: // queued feedback — higher total first
      return queuedTotal(b) - queuedTotal(a);
    default: // quiet — nothing to order on
      return 0;
  }
}

/** Ascending numeric compare that is safe for `Infinity`: equal values (incl. `∞ === ∞`) give 0. */
function ascending(x: number, y: number): number {
  if (x === y) { return 0; }
  if (x < y) { return -1; }
  return 1;
}

/**
 * Primary urgency bucket: 0 (most urgent) … 4 (quiet). The most-urgent signal present wins.
 *
 * Held mail buckets on `heldTotal > 0` OR `heldMail.length > 0`: the two are equal today
 * (`heldTotal` is workspace-wide and per-builder rows are a subset), but bucketing on both keeps a
 * workspace that `deriveAttention` reports as non-empty (whose `isEmpty` also weighs `heldMail`)
 * from ever bucketing as quiet — the invariant `!isEmpty ⇒ bucket < 4` holds by construction.
 */
function urgencyBucket(s: AttentionSummary): number {
  if (s.pendingGates.length > 0) { return 0; }
  if (s.waiting.length > 0 || s.architects.length > 0) { return 1; }
  if (s.heldTotal > 0 || s.heldMail.length > 0) { return 2; }
  if (s.queuedFeedback.length > 0) { return 3; }
  return 4;
}

/**
 * Earliest `since` (ms) across items; a `null` since counts as +∞, an empty list as +∞. A
 * non-finite parse (a malformed timestamp → `NaN`) is treated as +∞ too, so it sorts last and never
 * reaches `ascending` as a `NaN` — which would silently break the comparator's antisymmetry.
 */
function oldestSince(items: ReadonlyArray<{ since: string | null }>): number {
  let oldest = Infinity;
  for (const item of items) {
    let ms = Infinity;
    if (item.since !== null) {
      const parsed = new Date(item.since).getTime();
      if (Number.isFinite(parsed)) { ms = parsed; }
    }
    if (ms < oldest) { oldest = ms; }
  }
  return oldest;
}

/** Earliest `since` (ms) across a summary's waiting builders and architects. */
function oldestWait(s: AttentionSummary): number {
  return Math.min(oldestSince(s.waiting), oldestSince(s.architects));
}

/** 1 when a summary's held mail has escalated, else 0 — the escalated-first ordering key. */
function escalationRank(s: AttentionSummary): number {
  if (s.heldEscalated) { return 1; }
  return 0;
}

/** Total queued review comments across a summary's per-builder counts. */
function queuedTotal(s: AttentionSummary): number {
  let total = 0;
  for (const item of s.queuedFeedback) { total += item.count; }
  return total;
}

/**
 * The canonical compact relative age for an attention timestamp: `"just now"` under a minute, then
 * `"6m"` / `"2h"` / `"3d"`. Returns `null` when the timestamp is absent, unparseable, or in the
 * future, so each client decides how to render its absence. Lives here (not per-client) so every
 * attention surface — the VS Code Tower tree and the contextual panel today, the dashboard /
 * Stream Deck tomorrow — shows the same age for the same event rather than one saying `"just now"`
 * and another `"0m"`. Pure: reads only its arguments.
 */
export function formatAge(iso: string | null, now: number = Date.now()): string | null {
  const age = ageParts(iso, now);
  if (age === null) { return null; }
  if (age === 'just now') { return age; }
  return `${age.count}${age.unit}`;
}

/** The one age computation behind {@link formatAge} and {@link formatAgeWords}. */
function ageParts(iso: string | null, now: number): 'just now' | { count: number; unit: 'm' | 'h' | 'd' } | null {
  if (iso === null) { return null; }
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) { return null; }
  const ms = now - then;
  if (ms < 0) { return null; }
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) { return 'just now'; }
  if (minutes < 60) { return { count: minutes, unit: 'm' }; }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) { return { count: hours, unit: 'h' }; }
  return { count: Math.floor(hours / 24), unit: 'd' };
}

/**
 * Spec 2045: the same relative age as {@link formatAge}, in words for a sentence: `"just now"`,
 * `"12 min"`, `"2 h"`, `"3 d"`. Beside the compact form, never instead of it: the dashboard and the
 * VS Code sidebar keep `"12m"`. The same boundaries, and `null` for the same inputs.
 */
export function formatAgeWords(iso: string | null, now: number = Date.now()): string | null {
  const age = ageParts(iso, now);
  if (age === null) { return null; }
  if (age === 'just now') { return age; }
  return `${age.count} ${age.unit === 'm' ? 'min' : age.unit}`;
}

/** Spec 2045: an agent's activity as the Tower page's Machine view shows it; see {@link machineActivityState}. */
export type MachineActivity = 'working' | 'asking' | 'idle' | 'exited';

export interface MachineActivityReading {
  state: MachineActivity;
  /** When this state began, as well as it is known (ISO 8601); null when unknown. */
  since: string | null;
  /** What it asks; present only for `asking`, and only when the agent said. */
  needsInput?: NeedsInputDetail;
  /** Issue #2336: present on an `idle` agent whose own background work still runs. */
  backgroundWork?: true;
}

/**
 * Spec 2045: what an agent is doing, as the Tower page's Machine view shows it. Four states, each with
 * the time it is aged from:
 *
 * - `working`: a served `working` that is not stale (the {@link IDLE_WAITING_THRESHOLD_MS} rule);
 * - `asking`: a served `needs-input`, with what it asks (word it with {@link describeNeedsInput});
 * - `idle`: a served `idle`, or a stale `working`; with `backgroundWork` when its own still runs;
 * - `exited`: its process exited (served `dead`).
 *
 * Two cases the attention classifier does not cover:
 *
 * - **At a gate.** Tower serves `blocked` ahead of everything else, but the facts it was chosen over
 *   still ride on the same row (`alive`, `activity`, `activityAt`, `needsInput`), so the agent keeps
 *   its own activity state: the gate is shown beside it, never instead of it. Every gated state is
 *   aged from `activityAt`, else from the gate's `since`.
 * - **No served state.** The PTY-silence rule: idle when silent past the threshold, else working.
 */
export function machineActivityState(
  agentState: ServedAgentState | null | undefined,
  lastDataAt: string | null | undefined,
  now: number = Date.now(),
): MachineActivityReading {
  if (!agentState) { return silenceReading(lastDataAt ?? null, now); }
  const reading = agentState.state === 'blocked'
    ? gatedReading(agentState, lastDataAt ?? null, now)
    : servedReading(agentState, lastDataAt ?? null, now);
  return reading.state === 'idle' && agentState.backgroundWork ? { ...reading, backgroundWork: true } : reading;
}

/** The PTY-silence rule, for an agent Tower serves no state for (or no activity, at a gate). */
function silenceReading(lastDataAt: string | null, now: number): MachineActivityReading {
  if (lastDataAt !== null && olderThan(lastDataAt, IDLE_WAITING_THRESHOLD_MS, now)) {
    return { state: 'idle', since: lastDataAt };
  }
  return { state: 'working', since: lastDataAt };
}

/** A served state other than `blocked`, through the classifier's `working` staleness rule. */
function servedReading(agentState: ServedAgentState, lastDataAt: string | null, now: number): MachineActivityReading {
  const classified = classifyServedState(agentState, lastDataAt, now);
  switch (classified) {
    case 'working':
      return { state: 'working', since: agentState.since };
    case 'needs-input':
      return agentState.needsInput
        ? { state: 'asking', since: agentState.since, needsInput: agentState.needsInput }
        : { state: 'asking', since: agentState.since };
    case 'dead':
      return { state: 'exited', since: agentState.since };
    case 'idle':
    default:
      // A stale `working` went quiet when its output stopped, not when its turn began.
      if (agentState.state === 'working') { return { state: 'idle', since: lastDataAt ?? agentState.since }; }
      return { state: 'idle', since: agentState.since };
  }
}

/** A builder at a gate: its own activity, read from the raw facts on the served row. */
function gatedReading(agentState: ServedAgentState, lastDataAt: string | null, now: number): MachineActivityReading {
  const since = agentState.activityAt ?? agentState.since;
  if (agentState.alive === false) { return { state: 'exited', since }; }
  switch (agentState.activity) {
    case 'needs-input':
      return agentState.needsInput
        ? { state: 'asking', since, needsInput: agentState.needsInput }
        : { state: 'asking', since };
    case 'idle':
      return { state: 'idle', since };
    case 'working':
      // The staleness rule decides working or idle; the age is the gate's, as for every gated state.
      return { state: servedReading({ ...agentState, state: 'working', since }, lastDataAt, now).state, since };
    default:
      // No report: the PTY-silence rule decides working or idle, aged as above.
      return { state: silenceReading(lastDataAt, now).state, since };
  }
}

/**
 * Spec 2045: whether the Machine view folds a builder into its architect's "N finished builders" line:
 * its phase is `complete` or `verified`, or its agent exited with its PR merged. A separate rule from
 * the attention classifier's own (`isFinished`, phase only), which it leaves unchanged.
 */
export function isMachineFinishedBuilder(b: {
  phase: string;
  protocolPhase?: string;
  exited: boolean;
  merged: boolean;
}): boolean {
  const finishedPhase = (p: string | undefined) => p === 'complete' || p === 'verified';
  if (finishedPhase(b.phase) || finishedPhase(b.protocolPhase)) { return true; }
  return b.exited && b.merged;
}
