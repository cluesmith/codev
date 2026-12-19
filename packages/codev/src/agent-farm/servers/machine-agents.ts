/**
 * The machine's agents (Spec 2045), for `GET /api/machine/agents`: every workspace Tower knows and, for
 * each running one, its architects and builders with exactly the facts the landing page's Machine view
 * shows in its tree, in one machine-scope read, so the page never calls a workspace's overview.
 *
 * Built from the functions the workspace overview runs, so a builder's phase, gate, owner, served
 * state and PR are the same facts the dashboard and the VS Code sidebar show:
 * - the rehydrated terminals entry (`getRehydratedTerminalsEntry`);
 * - the builders table and builder discovery, filtered to the live role ids
 *   (`listWorkspaceBuilders`);
 * - the live facts: last output, served state, live architects (`applyLiveAgentFacts`).
 *
 * It never waits on the forge. Issue titles, PR draft flags and PR states come from what the overview
 * cache already holds (`OverviewCache.peekForgeFacts`); otherwise a title falls back to the builder's
 * `status.yaml` title, as the dashboard's does on a cold cache, and a draft flag is null. Spec 1229:
 * a builder's gate and its PR's `merged` are judged by the PR states held (`applyGatePrOverlay`),
 * and a PR whose state is not held is shown as its file says: nothing is hidden on missing evidence.
 * The build
 * spawns no process and makes no network call. Issue #2492: each live agent's harness is resolved from
 * its session as the Stuck items resolve it (`resolveProfileForSession`), from what Tower already holds. The report's IDE field is read per request, outside
 * it: through Codev Cloud that is one loopback check of the IDE's port, its answer held for 10 s
 * (`machineIdeAvailability`).
 *
 * One workspace that cannot be read (its builders directory, its terminals) never fails the read:
 * its own `error` says why, and every other workspace is answered as usual. When only its builders
 * cannot be read, its live architects are still listed.
 */

import path from 'node:path';
import type {
  ArchitectState,
  OverviewBuilder,
  MachineAgentsReport,
  MachineAgentsWorkspace,
  MachineArchitectRow,
  MachineBuilderRow,
  MachineIdeAvailability,
} from '@cluesmith/codev-types';
import { workspaceKey } from '../utils/workspace-path.js';
import { architectsNotStarted } from './architects-not-started.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { applyLiveAgentFacts, architectTabId, liveBuilderRoleIds, type LiveBuilderTerminal, type SessionLookup } from './live-agents.js';
import { resolveProfileForSession } from './mailbox-wiring.js';
import { sessionAgentOf, type JudgedAgent } from './stuck.js';
import { listWorkspaceBuilders, type HeldForgeFacts, type OverviewCache } from './overview.js';
import { SharedBuilds } from './shared-builds.js';
import { getInstances } from './tower-instances.js';
import { getRehydratedTerminalsEntry, getTerminalManager } from './tower-terminals.js';
import type { WorkspaceTerminals } from './tower-types.js';
import { normalizeWorkspacePath } from './tower-utils.js';

/** A workspace as Tower lists it (the fields of `InstanceStatus` the agents read uses). */
export interface MachineAgentsWorkspaceSource {
  workspacePath: string;
  workspaceName: string;
  running: boolean;
  lastUsed?: string;
}

/** What the agents read reads, so tests can stand in for Tower. */
export interface MachineAgentsSources {
  /**
   * Every workspace Tower knows, running or not: the landing page's list (`getInstances`), which
   * never holds the Machine Manager's machine-scope rows (Spec 2041) or a builder worktree.
   */
  workspaces(): Promise<MachineAgentsWorkspaceSource[]>;
  /** A workspace's terminals entry, rehydrated from SQLite and the shellpers first. */
  terminals(workspaceRoot: string): Promise<WorkspaceTerminals>;
  /** Tower's terminal manager, for each terminal's PTY session. */
  sessions(): SessionLookup;
  /** What the overview cache already holds of the workspace's forge; never fetches. */
  forgeFacts(workspaceRoot: string): HeldForgeFacts;
  /**
   * Issue #2492: the harness `session` runs, as Tower identifies it for `agent` (the identity the Stuck
   * items use, `sessionAgentOf`); null when it is not identified.
   */
  harnessOf(session: PtySession, agent: JudgedAgent): string | null;
  now(): Date;
}

/** The agents read's answer, all but the IDE's availability, which depends on the request. */
export type MachineAgentsBuild = Omit<MachineAgentsReport, 'ide'>;

/** Build the agents read once (unshared): every known workspace, each running one with its agents. */
export async function readMachineAgents(sources: MachineAgentsSources): Promise<MachineAgentsBuild> {
  const known = await sources.workspaces();
  const workspaces: MachineAgentsWorkspace[] = [];
  for (const workspace of known) {
    workspaces.push(await readWorkspaceAgents(sources, workspace));
  }
  return { generatedAt: sources.now().toISOString(), workspaces };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readWorkspaceAgents(sources: MachineAgentsSources, source: MachineAgentsWorkspaceSource): Promise<MachineAgentsWorkspace> {
  const workspace: MachineAgentsWorkspace = {
    path: source.workspacePath,
    name: source.workspaceName,
    running: source.running,
    lastUsed: source.lastUsed ?? null,
    error: null,
    architects: [],
    builders: [],
  };
  if (!source.running) return workspace;
  try {
    // Spec 1658 (M6): the spelling the overview keys its reads and its cache by.
    const root = workspaceKey(source.workspacePath);
    const entry = await sources.terminals(root);
    // Read first: the builders are judged by the PR states it holds (Spec 1229).
    const forge = sources.forgeFacts(root);
    let builders: OverviewBuilder[] = [];
    try {
      builders = listWorkspaceBuilders(root, liveBuilderRoleIds(entry), 'throw', (n) => forge.prStates.get(n));
    } catch (err) {
      // Its builders cannot be read: that is the workspace's error, and its live architects,
      // the way into it, are still listed.
      workspace.error = message(err);
    }
    const sessions = sources.sessions();
    const live = applyLiveAgentFacts(builders, entry, sessions, root);
    const scope = normalizeWorkspacePath(root);
    workspace.architects = live.architects.map((architect, index) => ({
      ...architectRow(architect, index),
      ...liveTerminalFields(
        architect.terminalId === undefined ? undefined : sessions.getSession(architect.terminalId),
        architect.terminalId,
        { kind: 'architect', scope, name: architect.name },
        sources,
      ),
    }));
    const notStarted = architectsNotStarted(root, (name) => live.architects.some((a) => a.name === name));
    if (notStarted.length > 0) workspace.architectsNotStarted = notStarted;
    workspace.builders = builders.map((builder) => {
      const terminal = builder.roleId === null ? undefined : live.builderTerminals.get(builder.roleId);
      return { ...builderRow(builder, live.builderTabIds, forge), ...builderTerminalFields(terminal, scope, sources) };
    });
  } catch (err) {
    workspace.error = message(err);
    workspace.architects = [];
    workspace.builders = [];
  }
  return workspace;
}

/** An architect's row, with the tab id the dashboard gives it. */
function architectRow(architect: ArchitectState, index: number): MachineArchitectRow {
  return {
    name: architect.name,
    tabId: architectTabId(architect.name, index),
    agentState: architect.agentState ?? null,
    lastDataAt: architect.lastDataAt ?? null,
  };
}

/** The live terminal fields of a row (Issue #2492). */
type LiveTerminalFields = Pick<MachineArchitectRow, 'terminalId' | 'harness'>;

/**
 * Issue #2492: an agent's live terminal fields, by the Stuck items' rule (`stuckRecord`): `terminalId`
 * only while its session is writable; `harness`, deliberately narrower than there, only beside it and
 * only when identified. Absent, never null.
 */
function liveTerminalFields(
  session: PtySession | null | undefined,
  terminalId: string | undefined,
  agent: JudgedAgent,
  sources: Pick<MachineAgentsSources, 'harnessOf'>,
): LiveTerminalFields {
  if (!session?.writable || terminalId === undefined) return {};
  const harness = sources.harnessOf(session, agent);
  return harness === null ? { terminalId } : { terminalId, harness };
}

function builderTerminalFields(
  terminal: LiveBuilderTerminal | undefined,
  scope: string,
  sources: Pick<MachineAgentsSources, 'harnessOf'>,
): LiveTerminalFields {
  if (terminal === undefined) return {};
  return liveTerminalFields(terminal.session, terminal.terminalId, { kind: 'builder', scope, name: terminal.name }, sources);
}

/**
 * Issue #2492: a copy of the report without any row's `terminalId` or `harness`, for a read path whose
 * caller may not open those terminals. The input (the shared build) is left as it was.
 */
export function withoutLiveTerminals<T extends MachineAgentsBuild>(report: T): T {
  return {
    ...report,
    workspaces: report.workspaces.map((workspace) => ({
      ...workspace,
      architects: workspace.architects.map(({ terminalId: _terminalId, harness: _harness, ...row }) => row),
      builders: workspace.builders.map(({ terminalId: _terminalId, harness: _harness, ...row }) => row),
    })),
  };
}

function builderRow(builder: OverviewBuilder, tabIds: ReadonlyMap<string, string>, forge: HeldForgeFacts): MachineBuilderRow {
  const heldTitle = builder.issueId === null ? undefined : forge.issueTitles?.get(builder.issueId);
  return {
    id: path.basename(builder.worktreePath),
    roleId: builder.roleId,
    tabId: builder.roleId === null ? null : tabIds.get(builder.roleId) ?? null,
    issueId: builder.issueId,
    issueTitle: heldTitle ?? builder.issueTitle,
    protocol: builder.protocol,
    phase: builder.phase,
    protocolPhase: builder.protocolPhase,
    planPhases: builder.planPhases,
    progress: builder.progress,
    estimate: builder.estimate ?? null,
    estimateAt: builder.estimateAt ?? null,
    estimateChangedAt: builder.estimateChangedAt ?? null,
    phaseSince: builder.phaseSince ?? null,
    blockedGate: builder.blockedGate,
    blockedSince: builder.blockedSince,
    spawnedByArchitect: builder.spawnedByArchitect,
    worktreePath: builder.worktreePath,
    pr: builder.pr ? { number: builder.pr.number, merged: builder.pr.merged, draft: forge.prDrafts?.get(builder.pr.number) ?? null } : null,
    agentState: builder.agentState ?? null,
    lastDataAt: builder.lastDataAt,
  };
}

/**
 * The agents read shared across callers (Issue #2036's pattern): one build in flight at a time,
 * and a settled one reused for `SHARED_BUILD_REUSE_MS`, so several open pages, or a burst of
 * events, cost one build. Tower drops it on every broadcast, as it drops the overview's, so the
 * refetch an event triggers sees state from after it.
 */
export class SharedMachineAgentsRead {
  private readonly builds: SharedBuilds<MachineAgentsBuild>;

  constructor(private readonly sources: MachineAgentsSources, now?: () => number) {
    this.builds = new SharedBuilds<MachineAgentsBuild>(now);
  }

  read(): Promise<MachineAgentsBuild> {
    return this.builds.get('machine', () => readMachineAgents(this.sources));
  }

  drop(): void {
    this.builds.drop();
  }
}

/** The full report: the shared build, and the IDE's availability for this request. */
export async function machineAgentsReport(
  shared: SharedMachineAgentsRead,
  ide: () => Promise<MachineIdeAvailability>,
): Promise<MachineAgentsReport> {
  const [build, availability] = await Promise.all([shared.read(), ide()]);
  return { generatedAt: build.generatedAt, ide: availability, workspaces: build.workspaces };
}

/** Tower's workspaces, terminals and overview cache, as the agents read reads them. */
export function towerMachineAgentsSources(overviewCache: OverviewCache): MachineAgentsSources {
  return {
    workspaces: () => getInstances(),
    terminals: (workspaceRoot) => getRehydratedTerminalsEntry(workspaceRoot),
    sessions: () => getTerminalManager(),
    forgeFacts: (workspaceRoot) => overviewCache.peekForgeFacts(workspaceRoot),
    harnessOf: (session, agent) => resolveProfileForSession(session, sessionAgentOf(agent))?.app ?? null,
    now: () => new Date(),
  };
}
