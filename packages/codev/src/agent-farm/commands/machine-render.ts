/**
 * What `afx machine`, `afx machine agents`, `afx machine decisions` and `afx machine quota` print for a
 * person (Spec 2041; Spec 2125 section 7; Issue #2452). Pure: each takes its report and returns lines.
 *
 * {@link renderMachineStatus} prints the local machine report and a `machine` read alike: a read
 * leaves some of the report's fields out (reasons a harness or the OS gave, which can carry an
 * account or a path), and a field that is absent is not printed. So `afx machine --tower` and
 * `afx machine` are printed by one renderer and cannot drift.
 */

import type {
  AllTowersReadOutcome,
  DecisionRequest,
  DecisionsFileProblem,
  MachineLoad,
  MachineManagerStateName,
  MachineRequestCounts,
  MachineWorkspaceMemory,
  PeerAgentsBuilder,
  PeerAgentsRead,
  PeerAgentState,
  PeerDecisionItem,
  PeerDecisionsRead,
  PeerDecisionsWorkspace,
  PeerQuotaHarness,
  PeerQuotaRead,
  PeerQuotaWindow,
  PeerReadRemote,
  StuckTerminal,
} from '@cluesmith/codev-types';
import { describePeerNeedsInput, formatAge } from '@cluesmith/codev-sdk/builder-helpers';
import { formatBytes } from '../../lib/migration-backup-audit.js';
import { requestTitle } from '../servers/attention/snapshot.js';
import { describeMachineManagerState } from './manager.js';

/**
 * What `afx machine` prints: the local machine report (`MachineStatus`), or a `machine` read
 * (`PeerMachineRead`), which leaves some of its fields out. Every field a read leaves out is
 * optional here.
 */
export interface MachineStatusView {
  codevVersion: string;
  codevCommit?: string;
  load: MachineLoad | null;
  loadReason?: string | null;
  cpus: number;
  memory: {
    total: number;
    available: number | null;
    availableBasis?: string;
    availableReason?: string | null;
    fleetRss: number | null;
    byWorkspace: MachineWorkspaceMemory[] | null;
    reason?: string | null;
  };
  volumes: Array<{ path: string; free: number | null; total: number | null; reason?: string | null; agentFarm: boolean; workspaces: string[] }>;
  workspaces: Array<{
    path: string;
    name: string;
    running: boolean;
    agents: Array<{ kind: 'architect' | 'builder' | 'shell'; name: string; predatesOutputFix?: boolean }>;
    repository: string | null;
    repositoryReason?: string | null;
    decisionsFile: boolean | null;
    openDecisions: number | null;
    /** Issue #2437: the ids of items its Decisions file holds outside `## Open`; absent with none, from an older Tower's report and from another Tower's read. */
    outsideOpen?: string[];
    /** Issue #2295; absent from an older Tower's report and from another Tower's read. */
    openRequests?: MachineRequestCounts | null;
    decisionsReason?: string | null;
  }>;
  harnesses: MachineHarnessView[];
  machineManager: {
    state: MachineManagerStateName;
    harness?: string | null;
    reason?: string | null;
    readinessKnown?: boolean;
    signInNotChecked?: string | null;
  };
}

interface MachineHarnessView {
  name: string;
  installed: boolean | null;
  signedIn: boolean | null;
  /** The plan its sign-in reports; absent from another Tower's read. */
  plan?: string | null;
  reason?: string | null;
  checkedAt: string | null;
  error?: string | null;
}

/**
 * A figure, or why it is not known: its reason when the report gave one, "no reason given" when it
 * gave none, and nothing more when the reason is not part of what was read.
 */
function orReason(value: string | null, reason: string | null | undefined): string {
  if (value !== null) return value;
  if (reason === undefined) return 'unknown';
  return `unknown (${reason ?? 'no reason given'})`;
}

/** "3m ago", "just now", or the time itself when its age cannot be told. */
export function ago(iso: string): string {
  const age = formatAge(iso);
  return age === null ? iso : age === 'just now' ? age : `${age} ago`;
}

function harnessLine(h: MachineHarnessView): string {
  const why = h.reason ? ` (${h.reason})` : '';
  let state: string;
  if (h.installed === null) state = `not known${why}`;
  else if (!h.installed) state = h.reason ?? 'not installed';
  else if (h.signedIn === true) state = `installed, signed in${h.plan ? ` · ${h.plan}` : ''}`;
  else if (h.signedIn === false) state = `installed, not signed in${why}`;
  else state = `installed, sign-in not known${why}`;
  const parts = [`${h.name.padEnd(9)} ${state}`];
  if (h.checkedAt) parts.push(`[checked ${ago(h.checkedAt)}]`);
  if (h.error) parts.push(`[last check failed: ${h.error}]`);
  return parts.join(' ');
}

/**
 * What waits on the owner in a workspace's Decisions file (Spec 2045; Spec 2209: the one count, items
 * with nothing under their word): the count, or why it is not known; and beside it, when there are any,
 * the requests its architect is responding to (Issue #2295). None for a workspace with no Decisions
 * file, which is not an error, unless it has an open request or its requests could not be read.
 * Issue #2437: items its file holds outside `## Open` are named after the count, and with none counted
 * the line never says "0 waiting" beside them.
 */
function decisionsLine(w: MachineStatusView['workspaces'][number]): string | null {
  const { waiting, responding } = w.openRequests ?? { waiting: 0, responding: 0 };
  const beside = responding > 0 ? `, ${responding} responding` : '';
  if (w.openDecisions !== null) {
    if (w.outsideOpen === undefined || w.outsideOpen.length === 0) return `${w.openDecisions} waiting${beside}`;
    const counted = w.openDecisions > 0 ? [`${w.openDecisions} waiting${beside}`] : responding > 0 ? [`${responding} responding`] : [];
    return [...counted, fileProblemWords('items-outside-open', w.outsideOpen)].join('; ');
  }
  if (w.decisionsFile === false && w.openRequests !== null) return waiting + responding > 0 ? `${waiting} waiting${beside}` : null;
  return `${orReason(null, w.decisionsReason)}${beside}`;
}

/** The machine report, or a `machine` read of it, as lines for a person. Pure. */
export function renderMachineStatus(machine: MachineStatusView): string[] {
  const lines: string[] = [];
  lines.push(`Machine (Codev ${machine.codevVersion}${machine.codevCommit === undefined ? '' : `, ${machine.codevCommit}`})`);

  const load = machine.load ? `${machine.load.one.toFixed(2)} ${machine.load.five.toFixed(2)} ${machine.load.fifteen.toFixed(2)} (1, 5, 15 min)` : null;
  lines.push(`  Load:        ${orReason(load, machine.loadReason)}; ${machine.cpus} CPUs`);

  const m = machine.memory;
  if (m.available === null) {
    const why = m.availableReason === undefined ? '' : ` (${m.availableReason ?? 'no reason given'})`;
    lines.push(`  Memory:      available not known${why}; ${formatBytes(m.total)} in all`);
  } else {
    const basis = m.availableBasis === undefined ? '' : `, by ${m.availableBasis}`;
    lines.push(`  Memory:      ${formatBytes(m.available)} available of ${formatBytes(m.total)}${basis}`);
  }
  lines.push(`  Fleet RSS:   ${orReason(m.fleetRss === null ? null : formatBytes(m.fleetRss), m.reason)}`);
  for (const w of m.byWorkspace ?? []) lines.push(`    ${formatBytes(w.rss).padStart(9)}  ${w.workspace}`);

  lines.push('');
  lines.push('Volumes');
  for (const v of machine.volumes) {
    const space = v.free !== null && v.total !== null ? `${formatBytes(v.free)} free of ${formatBytes(v.total)}` : orReason(null, v.reason);
    const holds = [
      ...(v.agentFarm ? ['the agent-farm directory'] : []),
      ...(v.workspaces.length > 0 ? [`${v.workspaces.length} workspace${v.workspaces.length === 1 ? '' : 's'}`] : []),
    ];
    lines.push(`  ${v.path}: ${space}${holds.length > 0 ? ` (${holds.join(', ')})` : ''}`);
    for (const w of v.workspaces) lines.push(`    ${w}`);
  }

  lines.push('');
  lines.push('Workspaces');
  if (machine.workspaces.length === 0) lines.push('  none');
  for (const w of machine.workspaces) {
    lines.push(`  ${w.name} (${w.running ? 'running' : 'stopped'}): ${w.path}`);
    // Issue #2156: nothing of a stopped workspace is read, so there is nothing more to show.
    if (!w.running) continue;
    const noRepository = w.repositoryReason === undefined ? 'none' : `none (${w.repositoryReason ?? 'no reason given'})`;
    lines.push(`    repository: ${w.repository ?? noRepository}`);
    if (w.agents.length > 0) lines.push(`    agents: ${w.agents.map((a) => `${a.kind} ${a.name}`).join(', ')}`);
    // Issue #1897: which of them still run on a session process from before Tower's fix for lost
    // output, so a person can plan when to move each to a new one.
    const oldProcess = w.agents.filter((a) => a.predatesOutputFix === true);
    if (oldProcess.length > 0) {
      lines.push(
        `    on a session process older than Tower's fix for lost output (Issue #2234): ` +
          `${oldProcess.map((a) => `${a.kind} ${a.name}`).join(', ')} ` +
          '(stop its terminal and start the agent again to move it to a new one)',
      );
    }
    const decisions = decisionsLine(w);
    if (decisions !== null) lines.push(`    attention: ${decisions}`);
  }

  lines.push('');
  lines.push('Harnesses');
  for (const h of machine.harnesses) lines.push(`  ${harnessLine(h)}`);

  lines.push('');
  const mm = machine.machineManager;
  lines.push(`Machine Manager: ${describeMachineManagerState(mm)}${mm.reason ? ` (${mm.reason})` : ''}`);
  // Spec 2104 S1: started without a sign-in check, its command naming no harness Codev knows.
  if (mm.signInNotChecked) lines.push(`  ${mm.signInNotChecked}`);
  return lines;
}

/** Pages read further apart than this have each page's time shown. */
const PAGE_TIMES_SHOWN_PAST_MS = 60_000;

/** The line that names the Tower a read came from, and when (Spec 2125 section 7). */
export function remoteLine(remote: PeerReadRemote, pageTimes: readonly string[] = []): string {
  const line = `Read from ${remote.tower} at ${remote.readAt}`;
  const times = pageTimes.map((time) => Date.parse(time));
  // Each page's time, when the pages were read more than a minute apart (Spec 2125 section 6).
  if (times.length < 2 || times.some((time) => !Number.isFinite(time)) || Math.max(...times) - Math.min(...times) <= PAGE_TIMES_SHOWN_PAST_MS) return line;
  return `${line} (pages at ${pageTimes.join(', ')})`;
}

/** What a read left out because a value of theirs did not fit its bound; null when it left out none. */
export function unlistedLine(unlisted: number, what: string): string | null {
  if (unlisted === 0) return null;
  return `${unlisted} ${what} not listed: a value of theirs does not fit what a read may carry.`;
}

function stateOf(agentState: PeerAgentState | null): string | null {
  return agentState === null ? null : agentState.state;
}

/** A builder's protocol and phase, as one phrase: `spir implement (reads_asker)`. */
function builderPhase(b: PeerAgentsBuilder): string | null {
  const phase = b.phase !== null && b.protocolPhase !== null && b.phase !== b.protocolPhase ? `${b.protocolPhase} (${b.phase})` : (b.protocolPhase ?? b.phase);
  const parts = [b.protocol, phase].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(' ');
}

function builderLine(b: PeerAgentsBuilder): string {
  const parts: string[] = [];
  if (b.issueId !== null) parts.push(`issue ${b.issueId}`);
  const phase = builderPhase(b);
  if (phase !== null) parts.push(phase);
  // Spec 2458: the builder's own estimate, when it has said one; the computed `progress` is not shown.
  if (typeof b.estimate === 'number') parts.push(`${b.estimate}%`);
  if (b.blockedGate !== null) parts.push(`waiting at ${b.blockedGate}`);
  const state = stateOf(b.agentState);
  if (state !== null) parts.push(state);
  if (b.pr !== null) parts.push(`PR ${b.pr.number}${b.pr.merged ? ' (merged)' : ''}`);
  return `${b.id}: ${parts.join(', ')}`;
}

/** Issue #2449: a stuck agent's cause, as the reader words the identifier the read carries. */
const STUCK_CAUSE_WORDS: Readonly<Record<string, string>> = {
  screen: 'at a screen only a person answers',
  asks: 'asks for a person',
  'no-input-box': 'shows no input box',
  'messages-held': 'its messages are held',
};

/**
 * The `agents` read as lines for a person: the builders waiting at a human gate first, under
 * "Waiting at a gate", then the agents that need a person (Issue #2191), under "Needs a person", then
 * the agents Tower lists as stuck (Issue #2449), under "Stuck" when there are any, then each workspace
 * with its architects and builders. Pure.
 */
export function renderMachineAgents(read: PeerAgentsRead): string[] {
  const lines: string[] = ['Waiting at a gate'];
  const waiting = read.workspaces.flatMap((w) => w.builders.filter((b) => b.blockedGate !== null).map((b) => ({ w, b })));
  if (waiting.length === 0) lines.push('  none');
  for (const { w, b } of waiting) {
    const since = b.blockedSince === null ? '' : `, since ${ago(b.blockedSince)}`;
    lines.push(`  ${w.name}: ${b.id} at ${b.blockedGate}${since}`);
  }

  // Issue #2191: worded here, by the reader, from the identifiers the read carries.
  lines.push('');
  lines.push('Needs a person');
  const needing = read.workspaces.flatMap((w) => [
    ...w.architects.map((a) => ({ w, kind: 'architect', name: a.name, agentState: a.agentState })),
    ...w.builders.map((b) => ({ w, kind: 'builder', name: b.id, agentState: b.agentState })),
  ]);
  let needs = 0;
  for (const { w, kind, name, agentState } of needing) {
    // Every agent at needs-input, with or without the detail: an older Tower sends none.
    if (agentState?.state !== 'needs-input') continue;
    needs++;
    lines.push(`  ${w.name}: ${kind} ${name}: ${describePeerNeedsInput(agentState.needsInput)}, since ${ago(agentState.since)}`);
  }
  if (needs === 0) lines.push('  none');

  // Issue #2449: the agents Tower lists as stuck, worded here from the cause's identifier. Shown only
  // when one is: a Tower older than #2449 sends none, so "none" here could not be told from it.
  const stuck: string[] = [];
  for (const w of read.workspaces) {
    const agents = [
      ...w.architects.map((a) => ({ kind: 'architect', name: a.name, stuck: a.stuck })),
      ...w.builders.map((b) => ({ kind: 'builder', name: b.id, stuck: b.stuck })),
    ];
    for (const { kind, name, stuck: item } of agents) {
      if (item === undefined) continue;
      stuck.push(`  ${w.name}: ${kind} ${name}: ${STUCK_CAUSE_WORDS[item.cause] ?? item.cause}, since ${ago(item.since)}`);
    }
  }
  if (stuck.length > 0) lines.push('', 'Stuck', ...stuck);

  lines.push('');
  lines.push('Workspaces');
  if (read.workspaces.length === 0) lines.push('  none');
  for (const w of read.workspaces) {
    const notes = [w.running ? 'running' : 'stopped', ...(w.unreadable ? ['its agents could not all be read'] : [])];
    lines.push(`  ${w.name} (${notes.join(', ')}): ${w.path}`);
    const architects = w.architects.map((a) => {
      const state = stateOf(a.agentState);
      return state === null ? a.name : `${a.name} (${state})`;
    });
    lines.push(`    architects: ${architects.length === 0 ? 'none' : architects.join(', ')}`);
    if (w.builders.length === 0) lines.push('    builders: none');
    else {
      lines.push('    builders:');
      for (const b of w.builders) lines.push(`      ${builderLine(b)}`);
    }
  }
  return lines;
}

/**
 * The `decisions` read, with what this Tower's own adds (Spec 2296): the owner's open requests, tracked ones
 * included, and the code that names each item and request in a message to the Machine Manager. Another
 * Tower's read has neither.
 */
export interface AttentionRead extends Omit<PeerDecisionsRead, 'workspaces'> {
  workspaces: AttentionWorkspace[];
}

export interface AttentionWorkspace extends Omit<PeerDecisionsWorkspace, 'items'> {
  items: Array<PeerDecisionItem & { code?: string }> | null;
  /**
   * Null when they could not be read, since the workspace stopped meanwhile. `setAside`: one in the Tracking list
   * (Spec 2299), which waits on nobody until it is answered again.
   */
  requests?: Array<DecisionRequest & { code: string; setAside: boolean }> | null;
  /** Its Stuck items (Spec 2294), with their codes; absent where Tower does not read them. Never the Machine Manager's own. */
  stuck?: Array<StuckTerminal & { code: string }>;
  /**
   * Issue #2437: its Decisions file's problems, and the ids of the items the file holds outside `## Open`, which are
   * not listed; absent where they are not read: another Tower's read carries neither.
   */
  problems?: DecisionsFileProblem[];
  outsideOpen?: string[];
}

/** A file problem in the words the Attention tab uses for it (`decisionsFileProblemText`), as plain text. */
export function fileProblemWords(problem: DecisionsFileProblem, outsideOpen: readonly string[]): string {
  switch (problem) {
    case 'open-missing':
      return 'the file has no ## Open section, so there is nothing to rule on';
    case 'open-multiple':
      return 'the file has more than one ## Open section; every item is read-only until there is one';
    case 'ruled-multiple':
      return 'the file has more than one ## Ruled section; only the first is read';
    case 'items-outside-open': {
      if (outsideOpen.length === 0) return 'the file has items outside ## Open, not shown here';
      const count = outsideOpen.length === 1 ? '1 item' : `${outsideOpen.length} items`;
      return `the file has ${count} outside ## Open, not shown here: ${outsideOpen.join(', ')}`;
    }
  }
}

const coded = (code: string | undefined, text: string): string => (code === undefined ? text : `[${code}] ${text}`);

/** Whom a request waits on, and who answered it last. */
function requestState(request: DecisionRequest & { setAside: boolean }): string {
  if (request.setAside) return 'set aside until it is answered again';
  if (request.waitingOn === 'owner') {
    const by = request.qa.filter((entry) => entry.kind === 'answer').at(-1)?.name;
    return `answered${by === undefined ? '' : ` by ${by}`}, waiting for your word`;
  }
  const to = request.qa.filter((entry) => entry.kind === 'asked').at(-1)?.to;
  return `waiting for ${to === undefined ? 'an' : `${to}'s`} answer`;
}

/** One item's lines, at `indent`: its question, where it stands, and its recommended word and Impact line. */
function itemLines(item: NonNullable<AttentionWorkspace['items']>[number], indent: string): string[] {
  const lines = [`${indent}${coded(item.code, `${item.id}: ${item.question}`)}`];
  const asked = item.askedAt === null ? '' : `, asked ${ago(item.askedAt)}`;
  // Issue #2449: Tower's own record of when it first saw the item; absent from an older Tower.
  const seen = typeof item.firstSeenAt === 'string' ? `, first seen ${ago(item.firstSeenAt)}` : '';
  // Spec 2496: an item on ice waits on nobody until it is back.
  const state = item.onIce ? `on ice since ${ago(item.onIce.since)}, ${item.onIce.until === null ? 'until you say' : `until ${item.onIce.until}`}`
    : item.currentRuling === '' ? 'waiting for your word' : `your word: ${item.currentRuling}`;
  lines.push(`${indent}  ${state}${asked}${seen}`);
  // Issue #2435: absent from a Tower older than it, and then not shown.
  if (typeof item.recommended === 'string' && item.recommended !== '') lines.push(`${indent}  recommended: ${item.recommended}`);
  if (typeof item.impact === 'string') lines.push(`${indent}  impact: ${item.impact}`);
  return lines;
}

/**
 * The `decisions` read as lines for a person: each workspace's open items, its question, its
 * ruling, its recommended word and its Impact line, and on this Tower its requests, under how many wait on the owner (Spec 2209: the count every
 * other place gives), and its Decisions file's problems (Issue #2437); when Tower first saw each item, and the
 * owner's recent answers in their own words (Issue #2449). Items on ice (Spec 2496) are out of the count and listed
 * after the others, under "On ice". Pure.
 */
export function renderMachineDecisions(read: AttentionRead): string[] {
  const lines: string[] = ['Attention'];
  if (read.workspaces.length === 0) lines.push('  no workspaces');
  for (const w of read.workspaces) {
    const requests = w.requests ?? [];
    // Spec 2496: an item on ice waits on nobody; it is listed after the others, under "On ice".
    const iced = (w.items ?? []).filter((item) => item.onIce);
    const listed = (w.items ?? []).filter((item) => !item.onIce);
    const waiting =
      listed.filter((item) => item.currentRuling === '').length
      + requests.filter((request) => !request.setAside && request.waitingOn === 'owner').length;
    // Issue #2437: never "nothing waiting" while the file holds items outside ## Open; its file problem line, next, names them.
    const hidden = (w.problems ?? []).includes('items-outside-open');
    const notes = [
      ...(w.items === null ? [w.hasFile === false ? 'no Decisions file' : 'its Decisions file could not be read'] : []),
      // With no items to count, what waits is said only when a request does.
      ...(waiting > 0 ? [`${waiting} waiting`] : w.items === null || hidden ? [] : ['nothing waiting']),
    ];
    lines.push(`  ${w.name}: ${w.path}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`);
    for (const problem of w.problems ?? []) lines.push(`    file problem: ${fileProblemWords(problem, w.outsideOpen ?? [])}`);
    for (const item of listed) lines.push(...itemLines(item, '    '));
    if (iced.length > 0) lines.push('    On ice');
    for (const item of iced) lines.push(...itemLines(item, '      '));
    // Issue #2449: your recent answers in your own words, newest first; absent from an older Tower.
    for (const answer of w.ownWords ?? []) {
      const heading = answer.question === null ? '' : `: ${answer.question}`;
      const word = answer.word === null ? '' : ` (${answer.word})`;
      lines.push(`    your words on ${answer.id}${heading}${word}, ${ago(answer.answeredAt)}`, `      ${answer.words}`);
    }
    for (const request of requests) {
      const tracked = request.trackedAt === undefined ? '' : ' (tracked)';
      lines.push(`    ${coded(request.code, `your request${tracked}: ${requestTitle(request)}`)}`, `      ${requestState(request)}`);
    }
    for (const followup of w.followups ?? []) {
      lines.push(`    ${followup.architect} follows up: ${followup.title} (${followup.id})`);
      lines.push(`      owes: ${followup.owes}`);
      if (followup.dueAt !== null) lines.push(`      due: ${followup.dueAt}`);
      if (followup.latestNewsAt !== null) lines.push(`      latest news: ${followup.latestNewsAt}`);
    }
    for (const terminal of w.stuck ?? []) {
      lines.push(`    ${coded(terminal.code, `${terminal.kind} ${terminal.agent} became stuck ${ago(terminal.since)}`)}`, `      ${terminal.why}`);
    }
    if (w.requests === null) lines.push('    its requests could not be read: it stopped meanwhile');
  }
  return lines;
}

// ---------------------------------------------------------------------------
// afx machine quota (Issue #2452)
// ---------------------------------------------------------------------------

/** A quota reader's state, in words: the read carries no reason, so each state says what it means. */
const QUOTA_STATE_WORDS: Readonly<Record<PeerQuotaHarness['state'], string>> = {
  read: 'read',
  reading: 'reading: no reading has finished yet',
  stale: 'stale: the sign-in has lapsed; the last reading is kept',
  refused: 'refused: the provider would not answer',
  changed: "changed: the provider's answer is of a shape Codev cannot read",
  'signed-out': 'signed out',
  unavailable: 'unavailable: there is no account quota to read',
  unreadable: 'unreadable: Tower could not read it',
  off: "off: the Tower's quota reading is turned off (tower.quotaCalls)",
};

/** "42%", "42.5%": a share as the providers give it, to a tenth. */
function percent(share: number): string {
  return `${Number.isInteger(share) ? share : share.toFixed(1)}%`;
}

function quotaWindowLine(w: PeerQuotaWindow): string {
  const used = w.usedPercent === null ? 'no window open' : `${percent(w.usedPercent)} used`;
  return `${w.label}: ${used}${w.resetsAt === null ? '' : `, resets ${w.resetsAt}`}`;
}

/**
 * The `quota` read for a person: each harness's state, and each account Tower holds a reading for,
 * current first, by its key, with when it was read and each window's share used and reset time.
 */
export function renderMachineQuota(read: PeerQuotaRead): string[] {
  const lines: string[] = ['Quota'];
  if (read.harnesses.length === 0) lines.push('  no harnesses');
  for (const h of read.harnesses) {
    const next = h.nextTryAt === null ? '' : `; next try at ${h.nextTryAt}`;
    lines.push(`  ${h.harness.padEnd(9)} ${QUOTA_STATE_WORDS[h.state]}${next}`);
    for (const account of h.accounts) {
      const key = account.accountKey === null ? 'account (no key: the provider names none)' : `account ${account.accountKey}`;
      lines.push(`    ${key}${account.current ? ' (current)' : ''}, read ${ago(account.asOf)}`);
      for (const group of account.groups) {
        const indent = group.name === null ? '      ' : '        ';
        if (group.name !== null) lines.push(`      ${group.name}`);
        if (group.windows.length === 0) lines.push(`${indent}no windows`);
        for (const w of group.windows) lines.push(`${indent}${quotaWindowLine(w)}`);
      }
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// afx machine --all-towers (Issue #2451)
// ---------------------------------------------------------------------------

/** One Tower's outcome and rendered lines for `renderAllTowersRead`. */
export interface AllTowersRenderEntry {
  tower: string;
  self: boolean;
  outcome: AllTowersReadOutcome;
  reason: string | null;
  remedy: string | null;
  /** The rendered lines of the read when `outcome` is `read`; empty otherwise. */
  lines: string[];
}

/**
 * Multi-Tower read output for a person (Issue #2451): one block per Tower, separated by a blank
 * line (this Tower first, then by name). A Tower that was not read says so in one line with its
 * remedy. Pure.
 */
export function renderAllTowersRead(entries: readonly AllTowersRenderEntry[]): string[] {
  const lines: string[] = [];
  entries.forEach((entry, index) => {
    if (index > 0) lines.push('');
    const label = entry.self ? `${entry.tower} (this Tower)` : entry.tower;
    if (entry.outcome === 'read') {
      lines.push(`=== ${label} ===`, ...entry.lines);
      return;
    }
    const reason = entry.reason ?? entry.outcome;
    const remedy = entry.remedy === null ? '' : `${/[.!?]$/.test(reason) ? ' ' : '. '}${entry.remedy}`;
    lines.push(`${label}: ${entry.outcome} — ${reason}${remedy}`);
  });
  return lines;
}
