/**
 * Every stuck terminal of this machine (Spec 2294): each running workspace's architects, builders and
 * shells, and the Machine Manager, judged by `stuck.ts`.
 *
 * One read ({@link startStuckRead}) makes one query of the message store, however many terminals are
 * live, starts no process and makes no network call. A workspace's builders are read from disk only when
 * one of them has a cause, to learn whether it is at a porch gate or finished. It takes no request and no
 * page, so it can be called on a timer: an item appearing or clearing is the difference between two
 * answers, by `id` and `since`. A stopped workspace has no item, and nothing of it is read.
 */

import type { OverviewBuilder, ServedAgentState, StuckTerminal } from '@cluesmith/codev-types';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { isMachineFinishedBuilder, machineActivityState } from '@cluesmith/codev-sdk/builder-helpers';
import { getGlobalDb } from '../db/index.js';
import { findStarvingAgents, type MailScope, type StarvingAgent } from '../db/mailbox.js';
import { MACHINE_SCOPE_KEY, machineManagerAgentState } from './agent-state/machine-scope.js';
import { serveAgentState, type AgentPorchFacts } from './agent-state/serve.js';
import {
  architectTabId,
  liveArchitectTerminals,
  liveBuilderRoleIds,
  porchFactsOf,
  type SessionLookup,
} from './live-agents.js';
import { machineManagerPresence } from './machine-manager-presence.js';
import { listWorkspaceBuilders, type HeldForgeFacts, type OverviewCache } from './overview.js';
import { judgeState, stuckRecord, type StuckSubject } from './stuck.js';
import { getInstances } from './tower-instances.js';
import { getRehydratedTerminalsEntry, getTerminalManager } from './tower-terminals.js';
import type { WorkspaceTerminals } from './tower-types.js';
import { normalizeWorkspacePath } from './tower-utils.js';
import { workspaceKey } from '../utils/workspace-path.js';

/** A workspace as Tower lists it (the fields this read uses). */
export interface StuckWorkspaceSource {
  workspacePath: string;
  workspaceName: string;
  running: boolean;
}

/** What this read reads, so tests can stand in for Tower. */
export interface StuckSources {
  /** Every workspace Tower knows, running or not. */
  workspaces(): Promise<StuckWorkspaceSource[]>;
  /** A workspace's terminals entry, rehydrated first. */
  terminals(workspaceRoot: string): Promise<WorkspaceTerminals>;
  /** Tower's terminal manager, for each terminal's session. */
  sessions(): SessionLookup;
  /** The PR states the overview cache holds for the workspace; never fetches. */
  prStates(workspaceRoot: string): HeldForgeFacts['prStates'];
  now(): number;
}

/** The stuck terminals of one running workspace. */
export interface StuckWorkspace {
  path: string;
  name: string;
  stuck: StuckTerminal[];
}

/** The stuck terminals of the machine. */
export interface StuckTerminals {
  workspaces: StuckWorkspace[];
  /** The Machine Manager's record; null when it is not stuck, or not running. */
  machineManager: StuckTerminal | null;
}

/** A terminal's record, and whether it is a finished builder's, which makes no item. */
export interface JudgedTerminal {
  record: StuckTerminal;
  finished: boolean;
}

/** One read: its records all come from the same moment's held mail. */
export interface StuckRead {
  /** Every terminal of a workspace that has a record, finished builders among them. */
  judge(workspaceRoot: string, entry: WorkspaceTerminals): JudgedTerminal[];
  /** The workspace's stuck terminals, oldest first: the items. */
  inWorkspace(workspaceRoot: string, entry: WorkspaceTerminals): StuckTerminal[];
  machineManager(): StuckTerminal | null;
}

const NO_GATE: AgentPorchFacts = { blocked: false, blockedSince: null, phase: '' };

/** Start a read: the one query of the message store. */
export function startStuckRead(sources: Pick<StuckSources, 'sessions' | 'prStates' | 'now'>): StuckRead {
  const now = sources.now();
  const held = new Map(findStarvingAgents(getGlobalDb(), now).map((agent) => [heldKey(agent.workspacePath, agent.toAgent), agent]));
  const heldFor = (scope: MailScope, name: string): StarvingAgent | undefined => held.get(heldKey(scope, name));

  function judge(workspaceRoot: string, entry: WorkspaceTerminals): JudgedTerminal[] {
    const scope = normalizeWorkspacePath(workspaceRoot);
    const manager = sources.sessions();
    const found: JudgedTerminal[] = [];

    liveArchitectTerminals(entry, manager).forEach(({ name, terminalId, session }, index) => {
      const subject: StuckSubject = { agent: { kind: 'architect', scope, name }, session, terminalId, tabId: architectTabId(name, index) };
      const { cause } = judgeState(subject.agent, session, serveAgentState(scope, name, NO_GATE), now);
      const record = stuckRecord(subject, cause, heldFor(scope, name), now);
      if (record !== null) found.push({ record, finished: false });
    });

    const judgeBuilder = (name: string, terminalId: string, porch: AgentPorchFacts) => {
      const subject: StuckSubject = { agent: { kind: 'builder', scope, name }, session: manager.getSession(terminalId), terminalId, tabId: name };
      const { served, cause } = judgeState(subject.agent, subject.session, serveAgentState(scope, name.toLowerCase(), porch), now);
      return { served, session: subject.session, record: stuckRecord(subject, cause, heldFor(scope, name), now) };
    };
    // First without the porch facts, which are on disk. A gate or a finished phase only ever takes a
    // cause away, so a builder with none here has none.
    const stopped = [...entry.builders].filter(([name, terminalId]) => judgeBuilder(name, terminalId, NO_GATE).record !== null);
    const rows = stopped.length > 0 ? builderRows(workspaceRoot, entry) : new Map<string | null, OverviewBuilder>();
    for (const [name, terminalId] of stopped) {
      const row = rows.get(name.toLowerCase());
      const { served, session, record } = judgeBuilder(name, terminalId, row ? porchFactsOf(row) : NO_GATE);
      // With no row (its worktree could not be read), nothing says it is finished: it is kept.
      if (record !== null) found.push({ record, finished: row !== undefined && isFinished(row, served, session?.lastDataAt, now) });
    }

    for (const [name, terminalId] of entry.shells) {
      const subject: StuckSubject = { agent: { kind: 'shell', scope, name }, session: manager.getSession(terminalId), terminalId, tabId: name };
      const record = stuckRecord(subject, null, heldFor(scope, name), now);
      if (record !== null) found.push({ record, finished: false });
    }
    return found;
  }

  function builderRows(workspaceRoot: string, entry: WorkspaceTerminals): Map<string | null, OverviewBuilder> {
    const prStates = sources.prStates(workspaceRoot);
    const rows = listWorkspaceBuilders(workspaceRoot, liveBuilderRoleIds(entry), 'empty', (n) => prStates.get(n));
    return new Map(rows.map((row) => [row.roleId, row]));
  }

  return {
    judge,
    inWorkspace: (workspaceRoot, entry) =>
      judge(workspaceRoot, entry)
        .filter(({ finished }) => !finished)
        .map(({ record }) => record)
        .sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id)),
    machineManager: () => {
      const terminalId = machineManagerPresence()?.terminalId() ?? null;
      const session = terminalId === null ? undefined : sources.sessions().getSession(terminalId);
      if (terminalId === null || !session) return null;
      const subject: StuckSubject = {
        agent: { kind: 'machine-manager', scope: null, name: MACHINE_MANAGER_ADDRESS },
        session,
        terminalId,
        tabId: null,
      };
      // Its reports are in a store of their own, and no liveness sweep covers it (Spec 2245).
      const served = serveAgentState(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY, NO_GATE, {
        store: machineManagerAgentState().store,
        liveness: () => undefined,
      });
      return stuckRecord(subject, judgeState(subject.agent, session, served, now).cause, heldFor(null, MACHINE_MANAGER_ADDRESS), now);
    },
  };
}

function heldKey(scope: MailScope, name: string): string {
  return JSON.stringify([scope, name]);
}

/** Whether a builder is finished, by the rule that folds it away in the landing page's Workspaces tree. */
function isFinished(row: OverviewBuilder, served: ServedAgentState | null, lastDataAt: number | undefined, now: number): boolean {
  const lastOutput = lastDataAt !== undefined && Number.isFinite(lastDataAt) ? new Date(lastDataAt).toISOString() : null;
  return isMachineFinishedBuilder({
    phase: row.phase,
    protocolPhase: row.protocolPhase,
    exited: machineActivityState(served, lastOutput, now).state === 'exited',
    merged: row.pr?.merged ?? false,
  });
}

/**
 * The stuck terminals of one workspace, oldest first, from its rehydrated terminals entry. Several
 * workspaces are read by {@link stuckInWorkspaces}, which queries the message store once for all.
 */
export function stuckInWorkspace(
  sources: Pick<StuckSources, 'sessions' | 'prStates' | 'now'>,
  workspaceRoot: string,
  entry: WorkspaceTerminals,
): StuckTerminal[] {
  return startStuckRead(sources).inWorkspace(workspaceRoot, entry);
}

/** The stuck terminals of each of these workspaces, in their order, and the Machine Manager's record. */
export async function stuckInWorkspaces(
  sources: Omit<StuckSources, 'workspaces'>,
  workspacePaths: readonly string[],
): Promise<{ stuck: StuckTerminal[][]; machineManager: StuckTerminal | null }> {
  const entries: Array<{ root: string; entry: WorkspaceTerminals }> = [];
  for (const workspacePath of workspacePaths) {
    const root = workspaceKey(workspacePath);
    entries.push({ root, entry: await sources.terminals(root) });
  }
  const read = startStuckRead(sources);
  return { stuck: entries.map(({ root, entry }) => read.inWorkspace(root, entry)), machineManager: read.machineManager() };
}

/** The stuck terminals of every running workspace, and the Machine Manager, as they are now. */
export async function stuckTerminals(sources: StuckSources): Promise<StuckTerminals> {
  const running = (await sources.workspaces()).filter((workspace) => workspace.running);
  const { stuck, machineManager } = await stuckInWorkspaces(sources, running.map((workspace) => workspace.workspacePath));
  return {
    workspaces: running.map((source, i) => ({ path: source.workspacePath, name: source.workspaceName, stuck: stuck[i] })),
    machineManager,
  };
}

/** Tower's workspaces, terminals and overview cache, as this read reads them. */
export function towerStuckSources(overviewCache: OverviewCache): StuckSources {
  return {
    workspaces: () => getInstances(),
    terminals: (workspaceRoot) => getRehydratedTerminalsEntry(workspaceRoot),
    sessions: () => getTerminalManager(),
    prStates: (workspaceRoot) => overviewCache.peekForgeFacts(workspaceRoot).prStates,
    now: () => Date.now(),
  };
}
