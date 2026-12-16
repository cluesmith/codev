/**
 * Spec 2045 Phase 5: fixed reports for the Machine view's model tests. Every time is relative to
 * `NOW`, which the tests pass in place of the clock.
 */
import type {
  DecisionItem,
  DecisionOption,
  DecisionQaEntry,
  DecisionRequest,
  DecisionRequests,
  ServedAgentState,
  MachineAgentsReport,
  MachineAgentsWorkspace,
  MachineArchitectRow,
  MachineBuilderRow,
  MachineCoordinatorQuestion,
  MachineDecisionsReport,
  MachineDecisionsWorkspace,
  StuckTerminal,
} from '@cluesmith/codev-types';

export const NOW = Date.parse('2026-12-02T12:00:00.000Z');
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export function ago(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

/** A served state; `since` defaults to 2 minutes ago, the raw facts to what that state implies. */
export function served(state: ServedAgentState['state'], extra: Partial<ServedAgentState> = {}): ServedAgentState {
  const activity = state === 'working' || state === 'needs-input' || state === 'idle' ? state : null;
  return {
    state,
    since: ago(2 * MIN),
    source: 'harness',
    alive: state === 'dead' ? false : true,
    activity,
    activityAt: ago(2 * MIN),
    backgroundWork: false,
    ...extra,
  };
}

export function architect(name: string, extra: Partial<MachineArchitectRow> = {}): MachineArchitectRow {
  return {
    name,
    tabId: name === 'main' ? 'architect' : `architect:${name}`,
    agentState: served('idle'),
    lastDataAt: ago(10 * MIN),
    ...extra,
  };
}

export function builder(id: string, extra: Partial<MachineBuilderRow> = {}): MachineBuilderRow {
  const issueId = /(\d+)$/.exec(id)?.[1] ?? null;
  return {
    id,
    tabId: `builder-${id}`,
    issueId,
    issueTitle: issueId ? `Issue ${issueId}` : null,
    protocol: 'aspir',
    phase: 'implement',
    protocolPhase: 'implement',
    planPhases: [],
    progress: 50,
    blockedGate: null,
    blockedSince: null,
    spawnedByArchitect: 'main',
    worktreePath: `/repo/.builders/${id}`,
    pr: null,
    agentState: served('working'),
    lastDataAt: ago(10_000),
    ...extra,
  };
}

export function workspace(name: string, extra: Partial<MachineAgentsWorkspace> = {}): MachineAgentsWorkspace {
  const running = extra.running ?? true;
  return {
    path: `/Users/dev/${name}`,
    name,
    running,
    lastUsed: ago(HOUR),
    error: null,
    architects: running ? [architect('main')] : [],
    builders: [],
    ...extra,
  };
}

export function agentsReport(workspaces: MachineAgentsWorkspace[], ide = { available: true, reason: null as string | null }): MachineAgentsReport {
  return { generatedAt: new Date(NOW).toISOString(), ide, workspaces };
}

export function option(word: string, recommended = false): DecisionOption {
  return { word, description: '', recommended };
}

export function item(id: string, extra: Partial<DecisionItem> = {}): DecisionItem {
  return {
    id,
    stamp: { raw: '2 Dec 2026 11:00 UTC', instant: ago(HOUR) },
    question: `Question ${id}?`,
    bodyMarkdown: `Body of ${id}.`,
    options: [option('approve', true), option('check-first')],
    currentRuling: '',
    qa: [],
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
    ...extra,
  };
}

export function decisionsWorkspace(name: string, items: DecisionItem[], extra: Partial<MachineDecisionsWorkspace> = {}): MachineDecisionsWorkspace {
  return {
    path: `/Users/dev/${name}`,
    name,
    hasFile: true,
    filePath: 'codev/state/pending-decisions.md',
    open: { path: 'codev/state/pending-decisions.md', version: `v-${name}`, items, problems: [] },
    reason: null,
    ...extra,
  };
}

export function decisionsReport(workspaces: MachineDecisionsWorkspace[], extra: Partial<MachineDecisionsReport> = {}): MachineDecisionsReport {
  return { generatedAt: new Date(NOW).toISOString(), workspaces, ...extra };
}

/** Spec 2294: an architect whose terminal has stood at a screen only a person answers for `msAgo`. */
export function stuckTerminal(agent: string, msAgo: number, extra: Partial<StuckTerminal> = {}): StuckTerminal {
  return {
    id: `stuck.architect.${agent}`,
    kind: 'architect',
    agent,
    cause: 'screen',
    since: ago(msAgo),
    why: `${agent} is at a sign-in screen.`,
    action: 'Sign in there.',
    heldMessages: 0,
    tabId: agent === 'main' ? 'architect' : `architect:${agent}`,
    terminalId: `term-${agent}`,
    harness: 'claude',
    ...extra,
  };
}

/** Spec 2294: the Machine Manager's. */
export function stuckManager(msAgo: number, extra: Partial<StuckTerminal> = {}): StuckTerminal {
  return stuckTerminal('manager', msAgo, { id: 'stuck.manager', kind: 'machine-manager', tabId: null, ...extra });
}

/** Spec 2388: the account's coordinator question, `hub` named under this Tower's registration, remote messaging off. */
export function coordinatorQuestion(extra: Partial<MachineCoordinatorQuestion> = {}): MachineCoordinatorQuestion {
  return {
    name: 'hub',
    towerId: '01JHUB0000000000000000000A',
    registration: { serverUrl: 'https://cloud.example', towerId: '01JSELF0000000000000000AAA' },
    remoteMessaging: 'off',
    ...extra,
  };
}

/** Spec 2269: the owner's question `number` on a request, `msAgo` before `NOW`; with `main` and unanswered unless said. */
export function askedEntry(number: number, markdown: string, msAgo: number, extra: Partial<Extract<DecisionQaEntry, { kind: 'asked' }>> = {}): DecisionQaEntry {
  return { kind: 'asked', number, markdown, time: 't', instant: ago(msAgo), to: 'main', answered: false, delivery: 'delivered', ...extra };
}

/** Spec 2269: `main`'s answer to question `number`. */
export function answerEntry(number: number, markdown: string, msAgo: number): DecisionQaEntry {
  return { kind: 'answer', name: 'main', number, markdown, time: 't', instant: ago(msAgo) };
}

/** Spec 2269: a request first asked `msAgo` before `NOW`: waiting on main, or (`answered`) answered and waiting on the owner. */
export function request(id: string, words: string, msAgo: number, answered = false): DecisionRequest {
  return answered
    ? { id, qa: [askedEntry(1, words, msAgo, { answered: true }), answerEntry(1, `Answer to ${id}.`, msAgo - MIN)], waitingOn: 'owner' }
    : { id, qa: [askedEntry(1, words, msAgo)], waitingOn: 'architect' };
}

/** Spec 2269: a workspace's open requests as Tower lays them over its read. */
export function requestsOf(name: string, open: DecisionRequest[], to: string | null = 'main'): DecisionRequests {
  return { to, workspaceName: name, open };
}

/** Spec 2299: a workspace's requests from a Tower that tracks them: the open ones, and those the owner set aside a minute ago. */
export function trackedOf(name: string, open: DecisionRequest[], tracked: DecisionRequest[]): DecisionRequests {
  return { ...requestsOf(name, open), tracked: tracked.map((each) => ({ ...each, trackedAt: ago(MIN) })) };
}
