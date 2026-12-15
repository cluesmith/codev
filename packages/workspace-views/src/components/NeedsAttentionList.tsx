import { deriveAttention, describeNeedsInput, foundNoInputBox, NO_INPUT_BOX_LABEL, NO_INPUT_BOX_WORDS } from '@cluesmith/codev-sdk/builder-helpers';
import type { OverviewPR, OverviewBuilder, ArchitectState, NeedsInputDetail } from '@cluesmith/codev-types';
import { issueRef } from '../lib/issueIds.js';
import { hostLinkClick } from '../lib/links.js';

interface NeedsAttentionListProps {
  /** The open PRs, or null when the PR list could not be read (#2315). */
  prs: OverviewPR[] | null;
  builders: OverviewBuilder[];
  /** Spec 1595: the overview's architects, so one at a prompt or dead is listed under its name. */
  architects?: ArchitectState[];
  /** Open an issue or PR link. Without it, the link is a plain one the page opens itself. */
  onOpenExternal?: (url: string) => void;
}

interface AttentionItem {
  key: string;
  issueOrPR: string;
  title: string;
  kind: string;
  kindClass: string;
  /** The kind in full words, shown on hover (Issue #2146: what a dialog asks, and who answers). */
  kindDetail?: string;
  waitingSince: string;
  url?: string;
}

/**
 * Map an OverviewBuilder.blocked label to a CSS class. The labels come from
 * `detectBlocked` in packages/codev/src/agent-farm/servers/overview.ts. The five
 * core gates each get their own colour; the non-core protocol gates (experiment /
 * maintain / scope / research, #1779) and any unknown gate Tower reports (it
 * surfaces every pending gate since #1777) share the neutral `--other` styling,
 * so an unrecognised gate never masquerades as a plan review.
 */
function gateKindClass(blocked: string): string {
  switch (blocked) {
    case 'spec review': return 'attention-kind--spec';
    case 'plan review': return 'attention-kind--plan';
    case 'dev review': return 'attention-kind--dev';
    case 'PR review': return 'attention-kind--pr';
    case 'verify review': return 'attention-kind--verify';
    case 'experiment review':
    case 'maintenance review':
    case 'scope review':
    case 'research review': return 'attention-kind--other';
    default: return 'attention-kind--other';
  }
}

function timeAgo(dateStr: string): string {
  const ms = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/**
 * Whether the builder's `pr` gate decides this PR (Spec 1229, contract 11): its `prGatePr` (the
 * gate's recorded PR, else the last `pr_history` entry) names it, or is unknown — `null`, or
 * absent from an older Tower — in which case the builder's PR is taken to be the linked one, as it
 * was before PRs were tied to gates.
 */
function gateDecides(builder: OverviewBuilder, pr: OverviewPR): boolean {
  return builder.prGatePr == null || String(builder.prGatePr) === pr.id;
}

/**
 * When an open PR's row began waiting, or null when the PR waits on no human yet.
 *
 * - **Its builder's gate (#927).** A builder whose `pr` gate decides this PR is `prReady` exactly
 *   when porch has asked a human about it: the row is aged from the gate request (`blockedSince`).
 *   Until then (the PR still in CMAP review) it gets no row.
 * - **No gate of its own.** A PR with no linked builder, or whose linked builders' `pr` gates all
 *   decide other PRs (a follow-on PR, Spec 1229 contract 11 / S20), has no porch signal: it is
 *   listed when GitHub says a review is outstanding, aged from the PR's own `createdAt`, never
 *   from an earlier gate.
 *
 * The `?? pr.createdAt` on the gate branch is an unreachable type guard — a `prReady` builder
 * always carries `blockedSince` (#927) — not the old gateless BUGFIX fallback.
 */
function prRowSince(pr: OverviewPR, linked: OverviewBuilder[]): string | null {
  const deciding = linked.filter(b => gateDecides(b, pr));
  if (deciding.length > 0) {
    const ready = deciding.find(b => b.prReady);
    return ready ? (ready.blockedSince ?? pr.createdAt) : null;
  }
  return pr.reviewStatus === 'REVIEW_REQUIRED' ? pr.createdAt : null;
}

export function buildItems(
  prs: OverviewPR[] | null,
  builders: OverviewBuilder[],
  architects: ArchitectState[] = [],
  now: number = Date.now(),
): AttentionItem[] {
  const items: AttentionItem[] = [];

  // A PR is waiting on a human exactly when its builder's `pr` gate is pending
  // (#927) — surfaced as the gate-authoritative `prReady` flag from the
  // overview server, aged from the `pr` gate's `requested_at` (carried on
  // `blockedSince`). Group the builders by issue so the PR loop can match each
  // open PR to the builders linked to it.
  const buildersByIssue = new Map<string, OverviewBuilder[]>();
  for (const b of builders) {
    if (!b.issueId) continue;
    const linked = buildersByIssue.get(b.issueId);
    if (linked) linked.push(b);
    else buildersByIssue.set(b.issueId, [b]);
  }

  // (A) PR rows: open PRs whose linked builder has a pending `pr` gate, plus
  // PRs with no porch gate of their own that have an outstanding GitHub review.
  // A PR is surfaced ONLY as a PR row — never as a builder standing in for it.
  // If a pr-ready builder's PR is absent from `prs` (cache miss / pagination /
  // merged), nothing is emitted here; the next refresh surfaces it once
  // `pendingPRs` includes the open PR.
  for (const pr of prs ?? []) {
    const linked = pr.linkedIssue === null ? [] : (buildersByIssue.get(pr.linkedIssue) ?? []);
    const waitingSince = prRowSince(pr, linked);
    if (waitingSince === null) continue;
    items.push({
      key: `pr-${pr.id}`,
      issueOrPR: `#${pr.id}`,
      title: pr.title,
      kind: 'PR review',
      kindClass: 'attention-kind--pr',
      waitingSince,
      url: pr.url,
    });
  }

  // (B) Gate rows: builders blocked on a genuine human-approval gate
  // (spec/plan/dev/verify-approval). PR-ready builders are excluded — they
  // surface ONLY as PR rows above (the dashboard-local "no builder stand-in"
  // rule, #927). Skipping them here also keeps the `pr` gate out of the
  // gate-row path: `pr` remains in the shared GATE_LABELS (VSCode depends on
  // it), but a pr-gate-pending builder is `prReady`, so it never reaches the
  // gate-row emission below. #2315: while the PR list could not be read there
  // is no PR row, so a PR-ready builder gets its own gate row here: it is still
  // waiting on a person.
  for (const b of builders) {
    if (b.prReady && prs !== null) continue;
    if (!b.blocked || !b.blockedSince) continue;
    const label = b.issueId ? issueRef(b.issueId) : b.id;
    items.push({
      key: `gate-${b.id}`,
      issueOrPR: label,
      title: b.issueTitle || b.id,
      kind: b.blocked,
      kindClass: gateKindClass(b.blocked),
      waitingSince: b.blockedSince,
    });
  }

  // (C) Agent rows (Spec 1595): builders and architects at a prompt or with their agent dead, from
  // the shared `deriveAttention`, so an agent at a prompt appears here as well as on its card. An idle
  // agent is not listed: it is the card's state, not an ask. `deriveAttention` already omits a
  // builder whose porch gate row (B) covers it.
  items.push(...agentItems(builders, architects, now));

  // Sort by waiting time (oldest first)
  items.sort((a, b) =>
    new Date(a.waitingSince).getTime() - new Date(b.waitingSince).getTime()
  );

  return items;
}

/**
 * The row kind and class for an agent's wait. Issue #2146: an agent Tower reads at a dialog only a
 * person answers says so, with the dialog's words on hover. Issue #2214: one in whose terminal Tower
 * finds no input box may be at no dialog, so it is named only as that, with what to do on hover.
 */
function agentKind(
  state: 'needs-input' | 'dead',
  needsInput: NeedsInputDetail | undefined,
): { kind: string; kindClass: string; kindDetail?: string } {
  if (state === 'dead') return { kind: 'Agent exited', kindClass: 'attention-kind--dead' };
  if (foundNoInputBox(needsInput)) {
    return { kind: NO_INPUT_BOX_LABEL, kindClass: 'attention-kind--needs-input', kindDetail: NO_INPUT_BOX_WORDS };
  }
  if (needsInput?.kind === 'dialog') {
    return { kind: 'At a dialog', kindClass: 'attention-kind--needs-input', kindDetail: describeNeedsInput(needsInput) };
  }
  return { kind: 'Needs input', kindClass: 'attention-kind--needs-input' };
}

/** Needs-input and dead rows for builders and architects, through `deriveAttention`. */
function agentItems(builders: OverviewBuilder[], architects: ArchitectState[], now: number): AttentionItem[] {
  const attention = deriveAttention({
    builders,
    architects,
    pendingPRs: [],
    backlog: [],
    recentlyClosed: [],
    heldCount: 0,
    mailboxEscalated: false,
    queuedFeedback: {},
    feedbackMode: 'forward',
  }, now);
  const fallbackSince = new Date(now).toISOString();
  const items: AttentionItem[] = [];
  for (const wait of attention.waiting) {
    if (wait.state !== 'needs-input' && wait.state !== 'dead') continue;
    items.push({
      key: `agent-${wait.builderId}`,
      issueOrPR: wait.issueId ? issueRef(wait.issueId) : wait.builderId,
      title: wait.issueTitle || wait.builderId,
      ...agentKind(wait.state, builders.find((b) => b.id === wait.builderId)?.agentState?.needsInput),
      waitingSince: wait.since ?? fallbackSince,
    });
  }
  for (const architect of attention.architects) {
    items.push({
      key: `architect-${architect.architect}`,
      issueOrPR: 'architect',
      title: architect.architect,
      ...agentKind(architect.state, architects.find((a) => a.name === architect.architect)?.agentState?.needsInput),
      waitingSince: architect.since ?? fallbackSince,
    });
  }
  return items;
}

export function NeedsAttentionList({ prs, builders, architects = [], onOpenExternal }: NeedsAttentionListProps) {
  const items = buildItems(prs, builders, architects);

  if (items.length === 0) {
    // #2315: with the PR list unread, say nothing of pull requests.
    return <p className="work-empty">{prs === null ? 'No builders waiting' : 'No pull requests or builders waiting'}</p>;
  }

  return (
    <div className="attention-rows">
      {items.map(item => {
        const inner = (
          <>
            <span className="attention-row-id">{item.issueOrPR}</span>
            <span className="attention-row-title">{item.title}</span>
            <span className={`attention-row-kind ${item.kindClass}`} title={item.kindDetail}>{item.kind}</span>
            <span className="attention-row-age">{timeAgo(item.waitingSince)}</span>
          </>
        );

        if (item.url) {
          return (
            <a key={item.key} className="attention-row" href={item.url} target="_blank" rel="noopener noreferrer" onClick={hostLinkClick(onOpenExternal, item.url)}>
              {inner}
            </a>
          );
        }

        return (
          <div key={item.key} className="attention-row">
            {inner}
          </div>
        );
      })}
    </div>
  );
}
