import { agentAttentionState, describeBackgroundWork, describeNeedsInput, isAtDialog, isIdleWaiting, launchLabel, launchTag } from '@cluesmith/codev-sdk/builder-helpers';
import type { OverviewBuilder } from '@cluesmith/codev-types';
import { issueRef } from '../lib/issueIds.js';
import { LaunchIcon } from './LaunchIcon.js';

interface BuilderCardProps {
  builder: OverviewBuilder;
  onOpen?: (builder: OverviewBuilder) => void;
  /**
   * Number of architects in the workspace. Used to gate the inline attribution
   * tag — rendered only when `architectCount > 1` per Spec 823 (baked decision
   * 2b: separator + name, no "spawned by" prefix label). N=1 renders identical
   * to pre-823 DOM.
   */
  architectCount?: number;
}

/**
 * The card's attention state, through the shared sdk classifier (Spec 1595): a porch gate first,
 * then the served agent state (a stale `working` reads as idle), then, when Tower serves no state,
 * the PTY-silence predicate (`waiting`).
 */
type CardState = 'blocked' | 'needs-input' | 'idle' | 'dead' | 'waiting' | 'pr-ended' | 'active';

/**
 * Spec 1229 (S1): the words for a gate its PR's merge or close ended (`PR #N merged` /
 * `PR #N closed`), carried on an unblocked row's `gatePrNote`; null when there are none. Tower sets
 * them only when no gate is waiting, so a blocked row's note is never read here.
 */
function endedGateNote(builder: OverviewBuilder): string | null {
  if (builder.blocked) return null;
  return builder.gatePrNote || null;
}

function cardState(builder: OverviewBuilder): CardState {
  // Issue #2146: a dialog only a person answers stops the builder whatever its gate says.
  if (isAtDialog(builder)) return 'needs-input';
  if (builder.blocked) return 'blocked';
  const served = agentAttentionState(builder);
  if (served === 'needs-input' || served === 'dead' || served === 'blocked') return served;
  // The gate the PR ended is what the human was last asked about, so its words stand where the
  // phase would, and in place of an idle agent too: an agent left at a gate sits idle, and "Idle"
  // would hide that the PR merged (S1). An agent asking for input or exited still says so first.
  if (endedGateNote(builder) !== null) return 'pr-ended';
  if (served === 'idle') return served;
  if (served === null && isIdleWaiting(builder)) return 'waiting';
  return 'active';
}

/** "Needs input: <what>", or bare "Needs input" when the reporter sent no detail. */
function needsInputLabel(builder: OverviewBuilder): string {
  const detail = builder.agentState?.needsInput;
  if (!detail || detail.kind === 'other') return 'Needs input';
  return `Needs input: ${describeNeedsInput(detail)}`;
}

/**
 * `Blocked: <label>`, and beside it the gate's PR-state words when Tower could not read that PR
 * (Spec 1229 S2: `PR state not checked: <reason>`): the gate is shown waiting on missing evidence,
 * and the card says the evidence is missing.
 */
function blockedLabel(builder: OverviewBuilder): string {
  const label = `Blocked: ${builder.blocked ?? 'gate'}`;
  return builder.gatePrNote ? `${label} — ${builder.gatePrNote}` : label;
}

function stateLabel(builder: OverviewBuilder, state: CardState): string {
  if (state === 'blocked') return blockedLabel(builder);
  if (state === 'pr-ended') return endedGateNote(builder) ?? '';
  if (state === 'needs-input') return needsInputLabel(builder);
  if (state === 'idle') return 'Idle';
  if (state === 'dead') return 'Agent exited';
  if (state === 'waiting') return 'Waiting on input';
  if (builder.mode === 'soft') return 'running';
  if (!builder.phase) return 'starting';
  // A skipped plan phase (#1900) is dropped from the plan, so it counts in
  // neither n nor m.
  const phases = builder.planPhases.filter(p => p.status !== 'skipped');
  if (phases.length === 0) return builder.phase;
  const idx = phases.findIndex(p => p.id === builder.phase);
  if (idx === -1) return builder.phase;
  return `${builder.phase} (${idx + 1}/${phases.length})`;
}

/**
 * The state text's class: a distinct one for a dead agent, the shared "needs me" one for the waits.
 * A gate its PR ended asks nothing of the human, so it reads as a running card does. A blocked
 * label carrying its PR's not-checked reason is long, so it is clipped like a needs-input summary
 * (the full text is the `title`), keeping the State column, and the titles' share, as they were.
 */
function stateClass(builder: OverviewBuilder, state: CardState): string {
  if (state === 'dead') return 'builder-state-dead';
  if (state === 'needs-input') return 'builder-state-blocked builder-state-needs-input';
  if (state === 'active' || state === 'pr-ended') return 'builder-state-active';
  if (state === 'blocked' && builder.gatePrNote) return 'builder-state-blocked builder-state-clipped';
  return 'builder-state-blocked';
}

/** The row modifier: blocked and dead have their own; every other wait shares `--waiting`. */
function rowModifier(state: CardState): string {
  if (state === 'blocked') return ' builder-row--blocked';
  if (state === 'dead') return ' builder-row--dead';
  if (state === 'active' || state === 'pr-ended') return '';
  return ' builder-row--waiting';
}

/**
 * Spec 2458: the builder's own estimate, `40%`, or null when it has said none (and from an older
 * Tower, which serves no field). Never the computed phase figure, and never `0%` for "not said".
 */
function estimateText(builder: OverviewBuilder): string | null {
  return typeof builder.estimate === 'number' ? `${builder.estimate}%` : null;
}

function formatMs(ms: number): string {
  if (ms < 0) return '-';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return `${hours}h ${rem}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function elapsed(startedAt: string | null, idleMs: number): string {
  if (!startedAt) return '-';
  const wallMs = Date.now() - new Date(startedAt).getTime();
  if (wallMs < 0) return '-';
  const agentMs = Math.max(0, wallMs - idleMs);
  if (idleMs === 0) return formatMs(wallMs);
  return `${formatMs(wallMs)} wc / ${formatMs(agentMs)} ag`;
}

export function BuilderCard({ builder, onOpen, architectCount = 0 }: BuilderCardProps) {
  const displayId = builder.issueId ? issueRef(builder.issueId) : builder.id;
  const displayTitle = builder.issueTitle || builder.id;
  const state = cardState(builder);
  const label = stateLabel(builder, state);
  // Issue #2336: a quiet detail under "Idle", never a state of its own.
  const background = state === 'idle' ? describeBackgroundWork(builder.agentState) : null;
  const estimate = estimateText(builder);
  // Spec 823: render attribution only when the workspace has >1 architect AND
  // the builder carries a spawning-architect name. N=1 renders identically to
  // pre-823 (no extra DOM, per baked decision 2b).
  const showAttribution = architectCount > 1 && !!builder.spawnedByArchitect;
  // Spec 2178 (R7): the profile it was started on, in the cell's title; nothing from a Tower that
  // serves none. Issue #2229: tagged with its program's icon whenever it has a record.
  const launch = launchLabel(builder);
  const launchTitle = launch ? `Profile: ${launch.full}` : undefined;
  const tag = launchTag(launch);

  // The waits reuse the blocked text color (all are "needs me" states); a dead
  // agent has its own row and text treatment (SC7).
  const rowMod = rowModifier(state);

  return (
    <tr className={`builder-row${rowMod}`}>
      <td className="builder-col-id" title={launchTitle}>
        {displayId}
        {showAttribution && (
          <span className="builder-attribution" title={`spawned by ${builder.spawnedByArchitect}`}>
            {' · '}{builder.spawnedByArchitect}
          </span>
        )}
        {tag && (
          <>
            {' '}
            <LaunchIcon tag={tag} className="builder-profile" />
          </>
        )}
      </td>
      <td className="builder-col-title">{displayTitle}</td>
      <td className="builder-col-state">
        {/* A text node and a plain `title`: a needs-input summary renders literally (SC19). */}
        <span className={stateClass(builder, state)} title={label}>
          {label}
        </span>
        {background && <span className="builder-state-detail">{background}</span>}
      </td>
      <td className="builder-col-progress">
        {estimate !== null && (
          <span className="progress-pct">
            <span className="builder-visually-hidden">Builder's estimate </span>
            {estimate}
          </span>
        )}
      </td>
      <td className="builder-col-elapsed">{elapsed(builder.startedAt, builder.idleMs ?? 0)}</td>
      <td className="builder-col-actions">
        {onOpen && (
          <button className="builder-row-open" onClick={() => onOpen(builder)}>
            Open
          </button>
        )}
      </td>
    </tr>
  );
}
