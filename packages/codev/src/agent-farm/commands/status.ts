/**
 * Status command - shows status of all agents
 *
 * Phase 3 (Spec 0090): Uses tower API for workspace status.
 */

import { loadState } from '../state.js';
import { logger } from '../utils/logger.js';
import { getConfig } from '../utils/config.js';
import { getTowerClient } from '../lib/tower-client.js';
import { checkTower, type TowerCheck } from '../lib/tower-check.js';
import { readTowerBuild, renderInstalledBuild, renderTowerBuild, type TowerBuildRead } from '../lib/tower-build.js';
import { getTypeColor } from '../utils/display.js';
import { currentArchitectName } from '../utils/architect-name.js';
import {
  applyGatePrOverlay,
  discoverBuildersWithStatus,
  waitingGatePrs,
  type StoredBuilderIdentity,
} from '../servers/overview.js';
import { noProfileHold } from '../servers/gate-profiles.js';
import { readPrStates } from '../../lib/pr-state-read.js';
import type { EstimateRecord } from '../../lib/builder-estimate.js';
import { gatherBuilderActivity, type BuilderActivity } from '../lib/builder-activity.js';
import type { ArchitectState, Builder } from '../types.js';
import type { AgentLaunchFields, OverviewBuilder, OverviewData, ServedAgentState } from '@cluesmith/codev-types';
import { formatAge, launchLabel } from '@cluesmith/codev-sdk/builder-helpers';
import { launchFieldsOf, launchNotStarted, notStartedWords, unrecordedArchitectNotice } from '../utils/launch-profiles.js';
import { builderLaunchFields } from '../utils/builder-launch-record.js';
import { isRecognisedScreen, noInputBoxScreenWords, noSessionHold, NO_INPUT_BOX_WORDS, OLD_SESSION_PROCESS_WORDS, recognisedScreenWords } from '@cluesmith/codev-sdk/hold-verdict';
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { join } from 'node:path';
import { loadConfig } from '../../lib/config.js';
import { renderRemoteMessagingLine } from './peer-status.js';
import { renderMachineManagerUnderTower } from './manager.js';
import { printable, readHolds, type HoldsRead } from '../lib/worktree-hold.js';
import { comparablePath } from '../lib/builder-scaffold.js';
import { formatCopyNotice, type ArchitectNotStarted, type HeldStart, type MachineManagerState, type SignInNotChecked } from '@cluesmith/codev-types';
import chalk from 'chalk';

/**
 * Options for `afx status` (Spec 1057).
 *
 * - `json`:      emit a machine-readable payload instead of the human table.
 * - `architect`: only show builders spawned by this architect.
 * - `mine`:      only show builders spawned by the *current* architect, resolved
 *                from `CODEV_ARCHITECT_NAME` (see `currentArchitectName`).
 * - `activity`:  also gather each builder's session transcript and running test
 *                or review processes (#1893) — slower, so opt-in.
 */
export interface StatusOptions {
  json?: boolean;
  architect?: string;
  mine?: boolean;
  activity?: boolean;
}

/** Placeholder shown for builders whose spawning architect is unknown (legacy rows). */
const UNKNOWN_OWNER = '—';

/**
 * Resolve the owner (spawning-architect) filter from CLI options (Spec 1057).
 * An explicit `--architect` wins over `--mine`; absent both, no filter.
 */
function resolveOwnerFilter(options: StatusOptions): string | undefined {
  if (options.architect) return options.architect;
  if (options.mine) return currentArchitectName();
  return undefined;
}

/** Keep only builders spawned by `owner` (no-op when `owner` is undefined). */
function filterByOwner(builders: Builder[], owner: string | undefined): Builder[] {
  if (!owner) return builders;
  return builders.filter((b) => b.spawnedByArchitect === owner);
}

/**
 * Stable sort builders by owner so same-owner rows cluster together. Unknown
 * owners (legacy rows with no `spawnedByArchitect`) sort last. Array.sort is
 * stable, so within an owner the input order (started_at) is preserved.
 */
function sortByOwner(builders: Builder[]): Builder[] {
  return [...builders].sort((a, b) => {
    const oa = a.spawnedByArchitect;
    const ob = b.spawnedByArchitect;
    if (oa === ob) return 0;
    if (!oa) return 1; // unknown owner sorts last
    if (!ob) return -1;
    return oa < ob ? -1 : 1;
  });
}

/** A builder is considered "running" when it has a live terminal session. */
function isBuilderRunning(builder: Builder): boolean {
  return !!builder.terminalId;
}

/** A builder's live porch state, read from its own worktree's status.yaml (#1893). */
interface PorchState {
  /** Protocol phase (`implement`, `review`, `complete`, …); null when the worktree has no porch project. */
  phase: string | null;
  /** The human gate the builder is waiting at, and since when. */
  gate: { name: string; since: string | null } | null;
  /**
   * Spec 1229: the PR-state words beside the gate (`OverviewBuilder.gatePrNote`): the waiting
   * gate's `PR state not checked: <reason>`, or with no gate waiting, `PR #N merged` / `closed`.
   */
  gatePrNote: string | null;
  /**
   * Spec 2458: the builder's own estimate and when it set it, read from its worktree's record like
   * the rest of this state, with or without Tower; null when it has said none.
   */
  estimate: EstimateRecord | null;
}

/** Bound on each forge read `afx status` makes itself, when Tower cannot judge a gate for it (Spec 1229). */
export const STATUS_PR_READ_MS = 5_000;
/** Bound on all of those reads together. */
const STATUS_PR_DEADLINE_MS = 10_000;
/** Those reads in flight at once. */
const STATUS_PR_CONCURRENCY = 4;

/**
 * What `afx status` shows for a builder beyond its state.db row (#1893). The
 * state.db `status` / `phase` are written once at spawn ('implementing' /
 * 'init') and never updated, so they cannot say whether a builder is working,
 * waiting on a human, or done.
 */
interface BuilderLiveView {
  porch: PorchState;
  /**
   * The builder's terminal, from Tower: whether it has a live session (null when Tower
   * could not be asked) and the ISO time of its last output (null when unknown).
   */
  terminal: { live: boolean | null; lastDataAt: string | null };
  /** Held mail addressed to the builder (Spec 1313); 0 when unknown. */
  heldCount: number;
  /** Spec 2104 (F1): the words for the first-run screen its held mail waits on, else null. */
  waiting: string | null;
  /** Session and process activity; null unless `--activity`. */
  activity: BuilderActivity | null;
  /** Spec 2178 (R7): what it was started on, read from its worktree's record. */
  launch: Required<AgentLaunchFields>;
}

/**
 * Read each builder's porch state from its own worktree. The workspace root's
 * copies of status.yaml go stale (#1229, #1703), so the worktree is the only
 * live source. Reuses the overview's discovery, so `afx status` reads the same
 * file the same way the dashboard does, with or without Tower.
 *
 * Spec 1229 (contract 3): a gate is judged by its PR's state. Where Tower's overview row judged it
 * (a Tower carrying `prGatePr`), its gate and note are used, matched by role id. Otherwise (Tower
 * down, an older Tower, or a builder Tower does not list) `afx status` reads each waiting gate's PR
 * itself, once per distinct PR and bounded, and applies the same overlay. Tower being down is not a
 * failed read; a read that fails or runs past its bound is, and the gate stays waiting with the note.
 */
async function readPorchStates(workspacePath: string, builders: Builder[], overview: OverviewData | null): Promise<Map<string, PorchState>> {
  const stored = new Map<string, StoredBuilderIdentity>(builders.map((b) => [b.worktree, {
    roleId: b.id,
    issueNumber: b.issueNumber != null ? String(b.issueNumber) : null,
    spawnedByArchitect: b.spawnedByArchitect ?? null,
  }]));
  const judgedByTower = new Map<string, OverviewBuilder>();
  for (const row of overview?.builders ?? []) {
    if (row.roleId && row.prGatePr !== undefined) judgedByTower.set(row.roleId.toLowerCase(), row);
  }
  const towerRow = (b: OverviewBuilder) => (b.roleId === null ? undefined : judgedByTower.get(b.roleId.toLowerCase()));

  const found = discoverBuildersWithStatus(workspacePath, stored);
  const local = found.filter(({ builder, parsed }) => parsed !== null && towerRow(builder) === undefined);
  const numbers = local.flatMap(({ parsed }) => waitingGatePrs(parsed!));
  if (numbers.length > 0) {
    const states = await readPrStates(numbers, {
      workspaceRoot: workspacePath,
      cwd: workspacePath,
      perReadMs: STATUS_PR_READ_MS,
      concurrency: STATUS_PR_CONCURRENCY,
      deadlineMs: STATUS_PR_DEADLINE_MS,
    });
    for (const { builder, parsed } of local) applyGatePrOverlay(builder, parsed!, (n) => states.get(n));
  }

  const byWorktree = new Map<string, PorchState>();
  for (const { builder, estimate } of found) {
    const judged = towerRow(builder) ?? builder;
    byWorktree.set(builder.worktreePath, {
      phase: builder.protocolPhase || null,
      gate: judged.blockedGate ? { name: judged.blockedGate, since: judged.blockedSince } : null,
      gatePrNote: judged.gatePrNote ?? null,
      estimate,
    });
  }
  return byWorktree;
}

/**
 * Assemble each builder's live view, keyed by builder id. Terminal activity and
 * held counts reuse the overview payload, matched by its `roleId` (lowercased),
 * which equals the state.db builder `id` — the key Tower's terminal registry and
 * the mailbox both use. A null overview means Tower could not be asked.
 */
async function buildLiveViews(
  workspacePath: string,
  builders: Builder[],
  overview: OverviewData | null,
  activity: Map<string, BuilderActivity> | null,
): Promise<Map<string, BuilderLiveView>> {
  const porch = await readPorchStates(workspacePath, builders, overview);
  const fromTower = new Map<string, OverviewBuilder>();
  for (const b of overview?.builders ?? []) {
    if (b.roleId) fromTower.set(b.roleId.toLowerCase(), b);
  }
  const views = new Map<string, BuilderLiveView>();
  for (const builder of builders) {
    const live = fromTower.get(builder.id.toLowerCase());
    views.set(builder.id, {
      porch: porch.get(builder.worktree) ?? { phase: null, gate: null, gatePrNote: null, estimate: null },
      terminal: { live: overview ? live !== undefined : null, lastDataAt: live?.lastDataAt ?? null },
      heldCount: live?.heldCount ?? 0,
      waiting: screenWaiting(live?.agentState) ?? heldScreenWaiting(overview, builder.id),
      activity: activity?.get(builder.id) ?? null,
      launch: builderLaunchFields(builder.worktree),
    });
  }
  return views;
}

/**
 * Spec 2104 (F1), Issue #2146: the words for the first-run screen or dialog `agent`'s held mail
 * waits on, read from the gate detail on its newest held row (`OverviewData.heldDetails`); null
 * when it names none, or when Tower could not be asked.
 */
function heldScreenWaiting(overview: OverviewData | null, agent: string): string | null {
  return recognisedScreenWords(overview?.heldDetails?.[agent.toLowerCase()]);
}

/**
 * Issue #2146: the words for the dialog or first-run screen Tower reads on an agent's screen now,
 * from its served state, mail or no mail; null when it shows none. Issue #2214: the full words when
 * Tower finds no input box on it, of which the served state carries a short line.
 */
function screenWaiting(agentState: ServedAgentState | null | undefined): string | null {
  const detail = agentState?.needsInput;
  return detail?.kind === 'dialog' ? (noInputBoxScreenWords(detail.screen) ?? detail.summary ?? null) : null;
}

/** Issue #2146: the words for what architect `name` waits at, from its served state, else its held mail. */
function architectWaiting(overview: OverviewData | null, name: string): string | null {
  const served = overview?.architects?.find((a) => (a.name ?? 'main') === name)?.agentState;
  return screenWaiting(served) ?? heldScreenWaiting(overview, name);
}

/** Spec 2178 (R7): one architect as `afx status` prints it: its Profile cell, and the lines under it. */
interface ArchitectLaunchLines {
  cell: string;
  notes: string[];
}

/**
 * Spec 2178 (R6, R7): how to print each architect's launch, by name, from the rows `afx status`
 * already read (`loadState`). One with no row is unrecorded. An unrecorded one started on another
 * program than the workspace default says it will not come back on it.
 */
function architectLaunchLines(architects: ArchitectState[], workspacePath: string): (name: string) => ArchitectLaunchLines {
  const byName = new Map(architects.map((a) => [a.name ?? 'main', a]));
  return (name) => {
    const row = byName.get(name);
    const fields = launchFieldsOf(row?.launch);
    const notes = [launchNote(fields), row && !row.launch ? unrecordedNote(name, row.cmd, workspacePath) : null];
    return { cell: launchCell(fields), notes: notes.filter((note): note is string => note !== null) };
  };
}

/** Spec 2178: what an architect that has yet to start waits for, from its row alone (Tower is not there to ask); null for one that has. */
function notStartedOnRecord(architect: ArchitectState): string | null {
  const waits = launchNotStarted(architect);
  return waits === null ? null : notStartedWords(waits);
}

/** R6's notice for an unrecorded architect, or why the workspace default could not be read for it. */
function unrecordedNote(name: string, command: string, workspacePath: string): string | null {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(workspacePath);
  } catch (err) {
    return `could not tell whether it comes back as it is once it exits: config could not be read (${(err as Error).message})`;
  }
  return unrecordedArchitectNotice(name, command, config);
}

/**
 * The Profile cell (R7): `<profile> · <harness>`, or `unreadable` for a record that could not be
 * read (its reason goes on a line of its own, `launchNote`). Empty for an agent started before
 * profiles (Issue #2229): nothing is out of the ordinary to say. Never the command (R9).
 */
function launchCell(fields: AgentLaunchFields): string {
  const label = launchLabel(fields)!;
  if (label.kind === 'unreadable') return chalk.yellow(label.name);
  if (label.kind === 'unrecorded') return '';
  return label.full;
}

/** The line under an agent whose launch record could not be read, saying why; null otherwise. */
function launchNote(fields: AgentLaunchFields): string | null {
  const label = launchLabel(fields)!;
  return label.kind === 'unreadable' ? label.full : null;
}

/** `"6m ago"` / `"just now"` for an ISO time; `"unknown"` when it cannot be read. */
function ago(iso: string | null): string {
  const age = formatAge(iso);
  if (age === null) return 'unknown';
  return age === 'just now' ? age : `${age} ago`;
}

function lastActivityCell(terminal: BuilderLiveView['terminal']): string {
  if (terminal.live === false) return chalk.gray('stopped');
  if (terminal.lastDataAt === null) return chalk.gray('unknown');
  return ago(terminal.lastDataAt);
}

/**
 * The Gate column: the waiting gate and its age, with the PR-state words when its PR could not be
 * read; with no gate waiting because a merge or close ended it, `PR #N merged` / `PR #N closed`.
 */
/** Spec 2458: the Estimate cell, `40%`, or empty when the builder has said none. */
function estimateCell(estimate: EstimateRecord | null): string {
  return estimate === null ? '' : `${estimate.estimate}%`;
}

function gateCell(porch: PorchState): string {
  const { gate, gatePrNote } = porch;
  if (!gate) return gatePrNote ? chalk.green(gatePrNote) : chalk.gray('—');
  const age = formatAge(gate.since);
  const cell = age ? `${gate.name} (${age})` : gate.name;
  return chalk.yellow(gatePrNote ? `${cell} — ${gatePrNote}` : cell);
}

/**
 * Workspace-level held-mail summary + remedy hint (Spec 1313 round 3). Held mail that has
 * crossed the escalation age signals an autonomous builder is STARVING — a stray character on
 * its composer classifies busy and holds ALL its mail (cron nudges included). `afx status` is
 * the reachable surface that names it and the fix; escalation was previously SSE/log-only.
 * Reuses the overview payload (`heldCount` / `mailboxEscalated`) — no re-derivation.
 *
 * Issue #2189: the remedy follows each escalated agent's hold reason (`heldReasons`). A hold with
 * no running session (`no-live-pty`) gets one line per agent, in the words the owner notice uses
 * (the sdk's `noSessionHold`). Those lines never name an interrupt, because there is no session to
 * interrupt. Nor does a `no-profile` hold's line, in the notice's words (`noProfileHold`): no
 * screen is ever read, so no interrupt delivers it. A screen only a person answers keeps #2146's lines, and any other hold (a stuck
 * composer) keeps the interrupt line, each judged by its own agent's newest held row, both when
 * both are held. A Tower older than #2189 serves no reasons, so every escalated hold is read as
 * before. Issue #2214: a hold Tower serves as `noInputBox` gets its own line, in the sdk's words,
 * and no interrupt line.
 */
function renderMailboxSummary(heldCount: number, escalated: boolean, overview: OverviewData | null): void {
  if (heldCount === 0) {
    logger.kv('Held messages', chalk.gray('none'));
    return;
  }
  logger.kv('Held messages', escalated ? chalk.yellow(`${heldCount} (escalated)`) : String(heldCount));
  if (!escalated) return;
  const details = overview?.heldDetails ?? {};
  const reasons = overview?.heldReasons;
  const held = Object.entries(reasons ?? {}).filter(([, r]) => r.escalated);
  const noSession = held.filter(([, r]) => r.reason === 'no-live-pty');
  for (const [, r] of noSession) {
    // Tower serves the registry's facts with every no-live-pty hold (`withHeldFacts`). One
    // without them is a contract break, not a stuck composer to offer an interrupt for.
    if (r.session === undefined) throw new Error(`Tower served a no-live-pty hold for ${printable(r.agent)} without its session facts`);
    const words = noSessionHold(r.session);
    const state = words.stuck ? `${chalk.yellow('stuck')}: ${words.state}` : words.state;
    logger.info(`  ${chalk.cyan(printable(r.agent))}: ${state}. ${words.remedy}.`);
  }
  // A no-profile hold: no screen is ever read, so no interrupt can deliver it. Worded as the owner
  // notice words it, from the agent kind Tower serves with it (`withHeldFacts`).
  const noProfile = held.filter(([, r]) => r.reason === 'no-profile');
  for (const [, r] of noProfile) {
    if (r.agentKind === undefined) throw new Error(`Tower served a no-profile hold for ${printable(r.agent)} without its agent kind`);
    logger.info(`  ${chalk.cyan(printable(r.agent))}: ${noProfileHold(r.agentKind)}. 'afx inbox' lists them.`);
  }
  // Issue #2214: no input box on its screen for a while, so a person looks at it. An interrupt
  // would end the agent's turn and leave an open panel open, so none is offered.
  const noInputBox = held.filter(([, r]) => r.noInputBox === true);
  for (const [, r] of noInputBox) {
    // Issue #1897: on a session process older than #2234's fix, the words with its remedy.
    const words = r.predatesOutputFix === true ? OLD_SESSION_PROCESS_WORDS : NO_INPUT_BOX_WORDS;
    logger.info(`  ${chalk.cyan(printable(r.agent))}: ${words}. 'afx inbox' lists them.`);
  }
  // The other escalated holds, each by its own agent's newest detail: at a screen, or not (a stuck
  // composer); both lines when both kinds are held. A Tower older than #2189 serves no reasons, so
  // every escalated hold is read as before, at a screen if any agent's newest held row is.
  let atScreen: boolean;
  let stuck: boolean;
  if (reasons === undefined) {
    atScreen = Object.values(details).some((detail) => isRecognisedScreen(detail));
    stuck = !atScreen;
  } else {
    const others = held.filter(([, r]) => r.reason !== 'no-live-pty' && r.reason !== 'no-profile' && r.noInputBox !== true);
    atScreen = others.some(([key]) => isRecognisedScreen(details[key]));
    stuck = others.some(([key]) => !isRecognisedScreen(details[key]));
  }
  if (atScreen) {
    // Issue #2146: some wait at a dialog or first-run screen (the ↳ lines name it), where an
    // interrupt's keys would answer it for the person, so this names no interrupt for them.
    logger.info('  Messages have been held past their escalation age; some wait at a screen only a person answers (the ↳ lines above).');
    logger.info(`  A person answers it in that agent's terminal; send it no keys.   ·   Inspect: ${chalk.cyan('afx inbox')}`);
  }
  if (stuck) {
    logger.info('  Messages have been held past their escalation age — a stuck composer may be starving delivery.');
    // An interrupt is an Esc, which ends the session at some dialogs: only for a screen someone has looked at (Issue #2286).
    logger.info(`  Look at that agent's terminal first. Only if it shows its normal input box, clear it: ${chalk.cyan('afx interrupt <id>')}   ·   Inspect: ${chalk.cyan('afx inbox')}`);
  }
}

/**
 * Render the owner-aware Builders table (Spec 1057). Sourced from `state.db`
 * (the canonical home of `spawnedByArchitect`), so it works identically whether
 * or not Tower is running. The Owner column is second; ID stays first.
 *
 * #1893: Phase and Gate come from the builder's live worktree status.yaml, Last active from
 * Tower's terminal sessions; the state.db Status/Phase pair (frozen at spawn) is not shown.
 *
 * Spec 2458: Estimate is the builder's own figure (`40%`), from the same worktree; an empty cell,
 * not Phase's `—`, when it has said none, so a figure never stands in for "not said".
 *
 * Spec 1313 round 3: when `showHeld` (the workspace has held mail), a trailing `Held` column
 * shows each builder's held-mail count so a starving builder is visible at a glance.
 */
function renderBuilders(
  visible: Builder[],
  ownerFilter: string | undefined,
  views: Map<string, BuilderLiveView>,
  showHeld: boolean,
): void {
  if (visible.length === 0) {
    if (ownerFilter) {
      logger.info(`Builders: none owned by ${chalk.cyan(ownerFilter)}`);
    } else {
      logger.info('Builders: none');
    }
    return;
  }

  logger.info('Builders:');
  // A profile's name is the person's own, up to 32 characters: the column is as wide as its longest.
  const profiles = visible.map((b) => stripVTControlCharacters(launchCell(views.get(b.id)!.launch)).length);
  const widths = [20, 14, 8, Math.max(18, ...profiles), 12, 9, 20, 12, ...(showHeld ? [6] : [])];
  const header = ['ID', 'Owner', 'Type', 'Profile', 'Phase', 'Estimate', 'Gate', 'Last active'];
  const rule = ['──', '─────', '────', '───────', '─────', '────────', '────', '───────────'];
  if (showHeld) { header.push('Held'); rule.push('────'); }
  logger.row(header, widths);
  logger.row(rule, widths);

  for (const builder of visible) {
    const view = views.get(builder.id)!;
    const typeColor = getTypeColor(builder.type || 'spec');
    const owner = builder.spawnedByArchitect;
    const ownerCell = owner ? chalk.cyan(owner) : chalk.gray(UNKNOWN_OWNER);

    const cells = [
      builder.id,
      ownerCell,
      typeColor(builder.type || 'spec'),
      launchCell(view.launch),
      view.porch.phase ?? chalk.gray('—'),
      estimateCell(view.porch.estimate),
      gateCell(view.porch),
      lastActivityCell(view.terminal),
    ];
    if (showHeld) {
      const n = view.heldCount;
      cells.push(n > 0 ? chalk.yellow(String(n)) : chalk.gray('0'));
    }
    logger.row(cells, widths);
    if (view.waiting) logger.info(`  ${chalk.yellow(`↳ ${view.waiting}`)}`);
    const note = launchNote(view.launch);
    if (note) logger.info(`  ${chalk.yellow(`↳ ${printable(note)}`)}`);
  }
}

/**
 * The `--activity` section (#1893): per builder, when its session transcript was
 * last written, whether its last reply was an API error, its last few transcript
 * lines, and the test or review processes running under its terminal. A field
 * that could not be read says "unknown".
 */
function renderActivity(visible: Builder[], views: Map<string, BuilderLiveView>): void {
  if (visible.length === 0) return;
  logger.info('Activity:');
  for (const builder of visible) {
    const activity = views.get(builder.id)!.activity;
    if (!activity) continue;
    let apiError = 'unknown';
    if (activity.apiError !== null) apiError = activity.apiError ? chalk.red('yes') : 'no';
    logger.info(`  ${chalk.cyan(builder.id)}  session write: ${ago(activity.sessionWrittenAt)}  ·  API error: ${apiError}`);
    if (activity.lastTurns === null) {
      logger.info(`    turns: ${chalk.gray('unknown')}`);
    } else if (activity.lastTurns.length === 0) {
      logger.info(`    turns: ${chalk.gray('none')}`);
    } else {
      for (const turn of activity.lastTurns) logger.info(`    ${chalk.gray('>')} ${turn}`);
    }
    if (activity.processes === null) {
      logger.info(`    running: ${chalk.gray('unknown')}`);
    } else if (activity.processes.length === 0) {
      logger.info(`    running: ${chalk.gray('none')}`);
    } else {
      for (const p of activity.processes) logger.info(`    running: ${p.kind} ${p.command} (pid ${p.pid})`);
    }
  }
}

/** One hold as `afx status --json` reports it (Spec 1448). `null` fields are unknown for a foreign lock. */
interface HoldJson {
  worktree: string;
  builderId: string | null;
  by: string | null;
  at: string | null;
  reason: string;
  foreign: boolean;
}

/**
 * The holds for `afx status` (Spec 1448): every locked worktree under `.builders/`, with or
 * without a registry row, matched to its row by path. Owner filters never hide a hold: it
 * matters to whoever might remove the worktree.
 */
function holdsJson(read: HoldsRead, builders: Builder[]): HoldJson[] | null {
  if (!read.ok) return null;
  return read.holds.map(({ path, hold }) => {
    const wanted = comparablePath(path);
    const row = builders.find((b) => b.worktree && comparablePath(b.worktree) === wanted);
    const builderId = row?.id ?? null;
    if (hold.kind === 'codev') {
      return { worktree: path, builderId, by: hold.record.by, at: hold.record.at, reason: hold.record.reason, foreign: false };
    }
    return { worktree: path, builderId, by: null, at: null, reason: hold.text, foreign: true };
  });
}

/** `2026-12-04T18:00:00Z` as `2026-12-04 18:00Z`; anything unparseable as written. */
function sinceCell(at: string): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return at;
  const iso = new Date(time).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

/**
 * The `Holds:` section. Printed only when a worktree is held, so a missing section always means
 * no holds; a list that could not be read says so instead of looking empty.
 */
function renderHolds(read: HoldsRead): void {
  if (!read.ok) {
    logger.blank();
    logger.info(`Holds: ${chalk.yellow('could not be read')}: ${printable(read.reason)}`);
    return;
  }
  if (read.holds.length === 0) return;
  logger.blank();
  logger.info('Holds:');
  const width = Math.max(...read.holds.map((h) => `.builders/${h.key}`.length));
  for (const { key, hold } of read.holds) {
    const where = `.builders/${key}`.padEnd(width);
    if (hold.kind === 'codev') {
      logger.info(`  ${where}  by ${chalk.cyan(hold.record.by)}  since ${sinceCell(hold.record.at)}  ${hold.record.reason}`);
    } else {
      logger.info(`  ${where}  locked outside Codev: ${hold.text === '' ? chalk.gray('(no reason given)') : printable(hold.text)}`);
    }
  }
}

/**
 * Emit the machine-readable status payload (Spec 1057). Returns early in
 * `status()` before any human chrome, so this is the only thing written to
 * stdout in `--json` mode — safe for tooling to `JSON.parse`.
 */
function emitStatusJson(params: {
  tower: TowerCheck;
  // #2322: the running Tower's build, and the line when the installed one is not live; null when
  // Tower is down.
  towerBuild: TowerBuildRead | null;
  // `name` is explicitly nullable (not optional): an unregistered workspace
  // must still emit `"name": null` so the machine-readable contract is stable
  // for tooling — `JSON.stringify` would otherwise drop an `undefined` key.
  workspace: { path: string; name: string | null; active: boolean };
  architects: ArchitectState[];
  // Spec 2104 (F1): each architect's first-run screen words (by name lowercased), from the overview.
  overview: OverviewData | null;
  ownerFilter: string | undefined;
  // Issue #1227: null (not omitted) when Tower is down or the running Tower
  // predates these fields — same nullable-not-optional contract as `workspace.name`.
  fleet: { rssKb: number | null; unregisteredShellperCount: number | null };
  // Spec 1313 round 3: workspace held-mail summary (reused from the overview payload).
  // Defaults (0 / false) when Tower is down.
  mailbox: { heldCount: number; escalated: boolean };
  // Spec 2041: the Machine Manager's state; null when Tower is down or predates it.
  machineManager: MachineManagerState | null;
  // Spec 2104 (S1): architects held back because their harness reports signed out; null when
  // Tower is down or predates it.
  heldForSignIn: HeldStart[] | null;
  // Spec 2178: architects that have yet to start, as Tower says; null when Tower is down, predates
  // it, or does not know the workspace, and the rows then say.
  architectsNotStarted: ArchitectNotStarted[] | null;
  // Spec 2104 (S1): architects started without a sign-in check (their command names no known
  // harness); null when Tower is down or predates it.
  signInNotChecked: SignInNotChecked[] | null;
  visible: Builder[];
  views: Map<string, BuilderLiveView>;
  // Spec 1448: every held worktree under .builders/ (owner filters do not apply); null with
  // `holdsError` when the worktree list could not be read, so an empty list always means none.
  holds: HoldJson[] | null;
  holdsError: string | null;
}): void {
  const { tower, towerBuild, workspace, architects, overview, visible, views, ownerFilter, fleet, mailbox, machineManager, heldForSignIn, architectsNotStarted, signInNotChecked, holds, holdsError } = params;

  const payload = {
    // `running: false` covers both a Tower that is down and one that took the connection but did
    // not answer; `state` tells them apart and `error` says why it did not answer (#1901).
    tower: {
      running: tower.state === 'running',
      state: tower.state,
      error: tower.state === 'unresponsive' ? tower.error : null,
      build: towerBuild?.build ?? null,
      notLive: towerBuild?.notLive ?? null,
      buildError: towerBuild?.buildError ?? null,
    },
    workspace,
    fleet,
    mailbox,
    machineManager,
    heldForSignIn,
    signInNotChecked,
    ownerFilter: ownerFilter ?? null,
    // Spec 2178 (R7): `profile` and `harness` (null when unrecorded), and `launchUnreadable`.
    architects: architects.map((a) => ({
      name: a.name ?? 'main',
      waiting: architectWaiting(overview, a.name ?? 'main'),
      // Spec 2178: what one that has yet to start waits for; null for one that has started.
      notStarted: architectsNotStarted === null
        ? notStartedOnRecord(a)
        : architectsNotStarted.find((n) => n.name === (a.name ?? 'main'))?.words ?? null,
      ...launchFieldsOf(a.launch),
    })),
    builders: visible.map((b) => ({
      id: b.id,
      name: b.name,
      type: b.type ?? null,
      status: b.status,
      phase: b.phase,
      spawnedByArchitect: b.spawnedByArchitect ?? null,
      running: isBuilderRunning(b),
      worktree: b.worktree,
      branch: b.branch,
      issueNumber: b.issueNumber ?? null,
      protocolName: b.protocolName ?? null,
      heldCount: views.get(b.id)!.heldCount,
      // #1893: live fields. `status` / `phase` above are kept for existing scripts, but
      // they are the spawn-time state.db values; these are what the builder is doing now.
      ...liveJson(views.get(b.id)!),
    })),
    holds,
    holdsError,
  };

  console.log(JSON.stringify(payload, null, 2));
}

/** A builder's #1893 live fields for `--json`. `null` means unknown; `activity` is null without `--activity`. */
function liveJson(view: BuilderLiveView) {
  return {
    porchPhase: view.porch.phase,
    // Spec 2458: the builder's own estimate and when it was set; both null when it has said none.
    estimate: view.porch.estimate?.estimate ?? null,
    estimateSetAt: view.porch.estimate?.setAt ?? null,
    gate: view.porch.gate,
    gatePrNote: view.porch.gatePrNote,
    lastActivityAt: view.terminal.lastDataAt,
    terminalLive: view.terminal.live,
    waiting: view.waiting,
    activity: view.activity,
    // Spec 2178 (R7): `profile` and `harness` (null when unrecorded), and `launchUnreadable`.
    ...view.launch,
  };
}

/**
 * Display status of all agent farm processes
 */
export async function status(options: StatusOptions = {}): Promise<void> {
  const config = getConfig();
  const workspacePath = config.workspaceRoot;
  const ownerFilter = resolveOwnerFilter(options);

  // Try tower API first (Phase 3 - Spec 0090)
  const client = getTowerClient();
  const tower = await checkTower(client);
  const towerRunning = tower.state === 'running';

  // Builder ownership (`spawnedByArchitect`) lives in state.db, so load it up
  // front — it's the canonical owner source whether or not Tower is running.
  // Guarded with `?.` because some unit tests leave the loadState mock unset.
  const state = loadState(workspacePath);
  const builders = state?.builders ?? [];
  const architects = state?.architects ?? [];

  // Spec 1448: holds are read from git (one local `git worktree list`), not from state.db, so
  // a held worktree with no registry row is listed too.
  const holds = await readHolds(workspacePath);

  // Spec 1313 round 3: held-mail awareness. The overview payload already carries the
  // workspace held total, the escalation attention bit, and per-builder held counts
  // (overview.ts) — reuse it rather than re-deriving from global.db. Only available when
  // Tower is up; a null overview degrades to "no held info" (0 / false / empty map).
  const overview = towerRunning ? await client.getOverview(workspacePath) : null;
  const mailboxSummary = {
    heldCount: overview?.heldCount ?? 0,
    escalated: overview?.mailboxEscalated ?? false,
  };

  // #1893: each visible builder's live phase, gate, last activity and held count, plus its
  // session/process activity when asked for (the costly part, so only behind --activity).
  const visible = sortByOwner(filterByOwner(builders, ownerFilter));
  const activity = options.activity ? await gatherBuilderActivity(workspacePath, visible) : null;
  const views = await buildLiveViews(workspacePath, visible, overview, activity);

  // Spec 2041: the Machine Manager belongs to the Tower, not to this workspace. A Tower that
  // predates it, or that does not answer, leaves it out.
  const machineManagerResult = towerRunning ? await client.getMachineManager() : null;
  const machineManager = machineManagerResult?.ok ? machineManagerResult.machineManager : null;

  const towerBuild = towerRunning ? await readTowerBuild(client) : null;

  // Machine-readable mode (Spec 1057): gather workspace metadata when Tower is
  // up, then emit JSON and return before any human-facing output.
  if (options.json) {
    let workspaceName: string | undefined;
    let workspaceActive = false;
    let fleet: { rssKb: number | null; unregisteredShellperCount: number | null } = {
      rssKb: null,
      unregisteredShellperCount: null,
    };
    let heldForSignIn: HeldStart[] | null = null;
    let architectsNotStarted: ArchitectNotStarted[] | null = null;
    let signInNotChecked: SignInNotChecked[] | null = null;
    if (towerRunning) {
      const ws = await client.getWorkspaceStatus(workspacePath);
      if (ws) {
        workspaceName = ws.name;
        workspaceActive = ws.active;
        heldForSignIn = ws.heldForSignIn ?? null;
        architectsNotStarted = ws.architectsNotStarted ?? null;
        signInNotChecked = ws.signInNotChecked ?? null;
      }
      const health = await client.getHealth();
      if (health) {
        fleet = {
          rssKb: health.fleetRssKb ?? null,
          unregisteredShellperCount: health.unregisteredShellperCount ?? null,
        };
      }
    }
    emitStatusJson({
      tower,
      towerBuild,
      workspace: { path: workspacePath, name: workspaceName ?? null, active: workspaceActive },
      architects,
      overview,
      visible,
      views,
      ownerFilter,
      fleet,
      mailbox: mailboxSummary,
      machineManager,
      heldForSignIn,
      architectsNotStarted,
      signInNotChecked,
      holds: holdsJson(holds, builders),
      holdsError: holds.ok ? null : holds.reason,
    });
    return;
  }

  logger.header('Agent Farm Status');

  if (towerRunning) {
    // Get health info
    const health = await client.getHealth();
    if (health) {
      logger.kv('Tower', chalk.green('running'));
      if (towerBuild) renderTowerBuild(towerBuild, '  Build');
      logger.kv('  Uptime', `${Math.floor(health.uptime)}s`);
      logger.kv('  Active Workspaces', health.activeWorkspaces);
      logger.kv('  Memory', `${Math.round(health.memoryUsage / 1024 / 1024)}MB`);
      // Issue #1227: fleet RSS is the real OS-level memory cost of the
      // shellper/claude process fleet — distinct from `Memory` above, which is
      // only Tower's own V8 heap. Omitted (not shown as 0) when the running
      // Tower predates these fields.
      if (health.fleetRssKb !== undefined) {
        logger.kv('  Fleet RSS', `${Math.round(health.fleetRssKb / 1024)}MB`);
      }
      if (health.unregisteredShellperCount !== undefined) {
        const count = health.unregisteredShellperCount;
        logger.kv('  Unregistered Shellpers', count > 0 ? chalk.yellow(String(count)) : String(count));
      }
    }
    if (machineManager) renderMachineManagerUnderTower(machineManager);

    showArtifactConfig(workspacePath);

    logger.blank();

    // Get workspace status from tower
    const workspaceStatus = await client.getWorkspaceStatus(workspacePath);

    if (workspaceStatus) {
      const statusText = workspaceStatus.active ? chalk.green('active') : chalk.gray('inactive');
      logger.kv('Workspace', workspaceStatus.name);
      logger.kv('  Status', statusText);
      // Spec 2104 (C1): a copy says so until `afx workspace cutover`.
      if (workspaceStatus.copyOf) logger.kv('  Copy', chalk.yellow(printable(formatCopyNotice(workspaceStatus.copyOf))));
      logger.kv('  Terminals', workspaceStatus.terminals.length);

      if (workspaceStatus.terminals.length > 0) {
        // Spec 786 Phase 5: enumerate architects explicitly first, so users see
        // ALL registered architects (not just one collapsed "Architect" row).
        // Each architect entry's `architectName`, `pid`, and optional `port`
        // come from the Tower API (per Spec 786 Phase 5's TowerWorkspaceStatus
        // extension). Spec 1057: builders move to their own owner-aware section
        // below; shells/dev remain in the general Terminals list.
        const architectTerminals = workspaceStatus.terminals.filter(t => t.type === 'architect');
        const otherTerminals = workspaceStatus.terminals.filter(
          t => t.type !== 'architect' && t.type !== 'builder',
        );

        if (architectTerminals.length > 0) {
          logger.blank();
          logger.info('Architects:');
          const launchOf = architectLaunchLines(architects, workspacePath);
          for (const term of architectTerminals) {
            const name = term.architectName || term.label;
            const pid = term.pid ? `pid=${term.pid}` : 'pid=?';
            const port = term.port ? ` port=${term.port}` : '';
            // Spec 786 Phase 5: prefer `terminalId` (the actual PtySession id)
            // over `id` (the Spec 761 tab identifier, e.g. `architect` or
            // `architect:<name>`). Falls back to `id` for older Tower versions
            // that haven't shipped the Phase 5 extension yet.
            const termIdValue = term.terminalId ?? term.id;
            const termId = ` terminal=${termIdValue}`;
            const launch = launchOf(term.architectName || 'main');
            logger.info([`  ${chalk.cyan(name)} (${pid}${port}${termId})`, launch.cell].filter(Boolean).join('  '));
            for (const note of launch.notes) logger.info(`    ${chalk.yellow(`↳ ${printable(note)}`)}`);
            // Spec 2104 (F1): the first-run screen its held mail waits on, by name.
            const waiting = architectWaiting(overview, term.architectName || 'main');
            if (waiting) logger.info(`    ${chalk.yellow(`↳ ${waiting}`)}`);
          }
        }

        if (otherTerminals.length > 0) {
          logger.blank();
          logger.info('Terminals:');
          for (const term of otherTerminals) {
            const typeColor = term.type === 'dev' ? chalk.green : chalk.gray;
            logger.info(`  ${typeColor(term.type)} - ${term.label} (${term.active ? 'active' : 'stopped'})`);
          }
        }
      }

      // Spec 2104 (S1): architects Tower holds back because their harness reports signed out.
      // Spec 2178: with those that have yet to start on their launch, each saying what it waits for.
      const heldArchitects = workspaceStatus.heldForSignIn ?? [];
      const notStarted = workspaceStatus.architectsNotStarted ?? [];
      if (heldArchitects.length > 0 || notStarted.length > 0) {
        logger.blank();
        logger.info('Architects not started:');
        for (const held of heldArchitects) {
          const launch = notStarted.find((a) => a.name === held.agent);
          if (!launch) {
            logger.info(`  ${chalk.cyan(printable(held.agent))}  ${chalk.yellow(held.words)}`);
            continue;
          }
          logger.info(`  ${chalk.cyan(printable(held.agent))}  ${chalk.yellow(launch.words)}`);
          logger.info(`    ${chalk.yellow(`↳ ${held.words}`)}`);
        }
        for (const architect of notStarted) {
          if (heldArchitects.some((h) => h.agent === architect.name)) continue;
          logger.info(`  ${chalk.cyan(printable(architect.name))}  ${chalk.yellow(architect.words)}`);
        }
      }

      // Spec 2104 (S1): architects started without a sign-in check, their command naming no
      // harness Codev knows; the words name the setting that tells Tower its harness.
      const notChecked = workspaceStatus.signInNotChecked ?? [];
      if (notChecked.length > 0) {
        logger.blank();
        logger.info('Sign-in not checked:');
        for (const note of notChecked) {
          logger.info(`  ${chalk.cyan(printable(note.agent))}  ${note.words}`);
        }
      }

      // Spec 1057: owner-aware Builders section, sourced from state.db so each
      // row carries its spawning architect (the Tower terminal list does not).
      // Spec 1313 round 3: annotate each row with its held-mail count ONLY when the
      // workspace actually has held mail — a trailing column of zeroes on every
      // `afx status` is noise; it appears precisely when there is starvation to see.
      // The workspace summary + remedy hint always print (they say "none" at zero).
      logger.blank();
      renderBuilders(visible, ownerFilter, views, mailboxSummary.heldCount > 0);
      if (options.activity) {
        logger.blank();
        renderActivity(visible, views);
      }
      renderHolds(holds);
      logger.blank();
      renderMailboxSummary(mailboxSummary.heldCount, mailboxSummary.escalated, overview);
      // Spec 1967: remote messaging in one line: the switch, peers online, and this
      // workspace's mail held for release and waiting for a peer.
      await renderRemoteMessagingLine(client, overview);

      return;
    }

    // Workspace not found in tower, show "not active"
    logger.kv('Workspace', chalk.gray('not active in tower'));
    logger.info(`Run 'afx workspace start' to activate this workspace`);
    renderHolds(holds);
    return;
  }

  // Tower not reachable - show why and fall back to local state
  if (tower.state === 'unresponsive') {
    logger.kv('Tower', chalk.yellow('not answering'));
    logger.warn(tower.message);
  } else {
    logger.kv('Tower', chalk.gray('not running'));
    logger.info(`Run 'afx tower start' to start the tower daemon`);
  }
  renderInstalledBuild();

  showArtifactConfig(workspacePath);

  logger.blank();

  // Fall back to local state for legacy display.
  // Spec 786 Phase 5: enumerate ALL architects from state.db. PID and port
  // are not available without Tower (the architect table persists pid=0,
  // port=0 — see state.ts:79, :103), so the fallback shows name + profile only. Spec 2178 (R9):
  // the profile and harness, never the command, whose arguments may carry anything.
  // Bugfix #826: scoped by workspace_path. (state/architects/builders are
  // loaded once up front — see top of status().)

  if (architects.length > 0) {
    logger.kv('Architects', chalk.green(`${architects.length} registered`));
    logger.info(`  (Tower not running — PID/port not available)`);
    const launchOf = architectLaunchLines(architects, workspacePath);
    for (const a of architects) {
      const launch = launchOf(a.name ?? 'main');
      const notStarted = notStartedOnRecord(a);
      const since = notStarted ? chalk.yellow(notStarted) : `started=${a.startedAt}`;
      logger.info(`  ${chalk.cyan(a.name ?? 'main')}: ${[launch.cell, since].filter(Boolean).join(' ')}`);
      for (const note of launch.notes) logger.info(`    ${chalk.yellow(`↳ ${printable(note)}`)}`);
    }
  } else {
    logger.kv('Architects', chalk.gray('none registered'));
  }

  logger.blank();

  // Spec 1057: owner-aware Builders table (same renderer as the Tower-up path).
  renderBuilders(visible, ownerFilter, views, false);
  if (options.activity) {
    logger.blank();
    renderActivity(visible, views);
  }
  renderHolds(holds);

  logger.blank();

  // Utils
  if (state.utils.length > 0) {
    logger.info('Utility Terminals:');
    const widths = [8, 20];

    logger.row(['ID', 'Name'], widths);
    logger.row(['──', '────'], widths);

    for (const util of state.utils) {
      logger.row([
        util.id,
        util.name.substring(0, 18),
      ], widths);
    }
  } else {
    logger.info('Utility Terminals: none');
  }

  logger.blank();

  // Annotations
  if (state.annotations.length > 0) {
    logger.info('Annotations:');
    const widths = [8, 30];

    logger.row(['ID', 'File'], widths);
    logger.row(['──', '────'], widths);

    for (const annotation of state.annotations) {
      logger.row([
        annotation.id,
        annotation.file.substring(0, 28),
      ], widths);
    }
  } else {
    logger.info('Annotations: none');
  }
}

function showArtifactConfig(workspacePath: string): void {
  let artifacts: { backend?: string; scope?: string; command?: string } | undefined;
  try {
    artifacts = loadConfig(workspacePath).artifacts;
  } catch { return; }

  if (!artifacts?.backend) return;

  logger.blank();

  if (artifacts.backend === 'cli') {
    const command = artifacts.command || '(not configured)';
    logger.kv('Artifacts', chalk.cyan(`cli (${command})`));
    if (artifacts.scope) {
      logger.kv('  Scope', artifacts.scope);
    }
    // Resolve data repo from env var or .env file
    let dataRepo = process.env.CODEV_ARTIFACTS_DATA_REPO;
    if (!dataRepo) {
      const envPath = join(workspacePath, '.env');
      try {
        const envContent = readFileSync(envPath, 'utf-8');
        const match = envContent.match(/^CODEV_ARTIFACTS_DATA_REPO=(.+)$/m);
        dataRepo = match?.[1]?.trim();
      } catch { /* .env may not exist */ }
    }
    if (dataRepo) {
      logger.kv('  Data Repo', dataRepo);
    }
  } else {
    logger.kv('Artifacts', `${artifacts.backend} (codev/specs/, codev/plans/)`);
  }
}
