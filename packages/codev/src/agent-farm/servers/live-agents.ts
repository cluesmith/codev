/**
 * The live facts of a workspace's agents, applied by every read that lists them: the workspace
 * overview (`/api/overview`), the dashboard state (`/api/state`, its architects) and the machine's
 * agents read (`/api/machine/agents`, Spec 2045). One copy of this code serves all three, so an
 * agent's served state, last output and the set of live architects are the same facts everywhere.
 *
 * Each read first takes the workspace's terminals entry after rehydrating it
 * (`getRehydratedTerminalsEntry`, Bugfix #718), lists its builders filtered to
 * `liveBuilderRoleIds(entry)`, then applies `applyLiveAgentFacts`.
 */

import type { ArchitectState, OverviewBuilder } from '@cluesmith/codev-types';
import type { TerminalManager } from '../../terminal/pty-manager.js';
import type { AgentPorchFacts } from './agent-state/serve.js';
import { architectLaunchFields } from './architect-launch.js';
import { judgeState } from './stuck.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { isSessionPersistent } from './tower-terminals.js';
import type { WorkspaceTerminals } from './tower-types.js';
import { normalizeWorkspacePath } from './tower-utils.js';

/** The part of Tower's terminal manager these facts read: a terminal's PTY session. */
export type SessionLookup = Pick<TerminalManager, 'getSession'>;

/**
 * The lowercased role ids of the builders a workspace has terminals for: the set builder discovery
 * is filtered to, and the key the agent-state store and liveness use.
 */
export function liveBuilderRoleIds(entry: WorkspaceTerminals): Set<string> {
  const roleIds = new Set<string>();
  for (const key of entry.builders.keys()) {
    roleIds.add(key.toLowerCase());
  }
  return roleIds;
}

/** An architect's terminal on a workspace's terminals entry, with its live session. */
export interface LiveArchitectTerminal {
  name: string;
  terminalId: string;
  session: PtySession;
}

/**
 * A workspace's architects whose PtySession is live, built from the (rehydrated)
 * terminals entry: one per registered architect (stale or racing registrations
 * whose session is gone are skipped), with `main` moved to index 0.
 */
export function liveArchitectTerminals(entry: WorkspaceTerminals, manager: SessionLookup): LiveArchitectTerminal[] {
  const live: LiveArchitectTerminal[] = [];
  for (const [name, terminalId] of entry.architects) {
    const session = manager.getSession(terminalId);
    if (session) live.push({ name, terminalId, session });
  }
  const mainIdx = live.findIndex(a => a.name === 'main');
  if (mainIdx > 0) live.unshift(...live.splice(mainIdx, 1));
  return live;
}

/**
 * The dashboard's tab id for the architect listed at `index` by {@link liveArchitectTerminals}:
 * `architect` for the first (`main` whenever it is running), `architect:<name>` for the others.
 */
export function architectTabId(name: string, index: number): string {
  return index === 0 ? 'architect' : `architect:${name}`;
}

/**
 * List a workspace's live architects ({@link liveArchitectTerminals}), `main` first, so
 * consumers can rely on `architects[0]` as the default architect.
 *
 * The live-terminal sibling of state.ts's `getArchitects` (which reads the
 * persisted `architect` table): this one reflects which architects actually have
 * a running session right now. Single source of truth (Issue 1104) shared by the
 * dashboard-state handler (`/api/state`), the overview handler (`/api/overview`)
 * and the machine's agents read, so the payloads list an identical set and can't drift.
 *
 * Spec 1595: each architect also carries its served `agentState` (read by
 * `(workspace, name)` from the agent-state store and liveness, projected per
 * request) and its session's `lastDataAt`, for the sdk's staleness rule. Spec 2294: an agent
 * that cannot go on without a person is served `needs-input`, by the judgment the Stuck items
 * and the stuck notice share (`stuck.ts`).
 *
 * Spec 2178 (R7): each also carries what it was started on (`profile`, `harness`, or why its record
 * could not be read), from one read of the workspace's `architect` rows per call; never its command.
 */
export function liveArchitects(entry: WorkspaceTerminals, manager: SessionLookup, workspacePath: string): ArchitectState[] {
  const agentWorkspace = normalizeWorkspacePath(workspacePath);
  const launchOf = entry.architects.size > 0 ? architectLaunchFields(workspacePath) : null;
  return liveArchitectTerminals(entry, manager).map(({ name, terminalId, session }) => ({
    name,
    port: 0,
    pid: session.pid || 0,
    terminalId,
    persistent: isSessionPersistent(terminalId, session),
    agentState: judgeState(
      { kind: 'architect', scope: agentWorkspace, name },
      session,
    ).served,
    lastDataAt: Number.isFinite(session.lastDataAt) ? new Date(session.lastDataAt).toISOString() : null,
    ...launchOf!(name),
  }));
}

/** The porch facts of a discovered builder that its served state is projected from. */
export function porchFactsOf(builder: Pick<OverviewBuilder, 'blocked' | 'blockedSince' | 'phase'>): AgentPorchFacts {
  return { blocked: builder.blocked !== null, blockedSince: builder.blockedSince, phase: builder.phase };
}

/** What `applyLiveAgentFacts` found beside the facts it wrote onto the builders. */
export interface LiveAgentFacts {
  /** The workspace's live architects, `main` first (`liveArchitects`). */
  architects: ArchitectState[];
  /**
   * Each listed builder's dashboard tab id, its terminal registry key as registered, by lowercased
   * role id; only for builders whose PTY session is live (the dashboard opens a tab for those).
   */
  builderTabIds: Map<string, string>;
  /**
   * Issue #2492: each listed builder's terminal, by lowercased role id: its registry key as registered
   * (the name the judgment and the profile resolver know it by), its terminal id and its live session;
   * only for builders whose PTY session is live.
   */
  builderTerminals: Map<string, LiveBuilderTerminal>;
}

/** A builder's terminal on a workspace's terminals entry, with its live session. */
export interface LiveBuilderTerminal {
  /** Its registry key, as registered. */
  name: string;
  terminalId: string;
  session: PtySession;
}

/**
 * Apply the live facts to a workspace's discovered builders (already filtered to
 * `liveBuilderRoleIds(entry)`), and list its live architects.
 *
 * - `lastDataAt`: the wall-clock time Tower last received a DATA frame from
 *   each builder's shellper. The UI uses it to flag builders silent past a
 *   threshold as "waiting for input" (separate from formal porch gates, which
 *   `blocked` already covers). The registry (`entry.builders`, role id → PTY
 *   session id) is walked and matched back to the discovery list by `roleId`;
 *   a builder with no attached session keeps `lastDataAt = null` (the
 *   discover-time default).
 * - `agentState` (Spec 1595): projected over EVERY listed builder, not inside
 *   the walk above, which skips a builder whose session is gone (the case
 *   liveness reports as dead). Every listed builder is registered: the list is
 *   filtered to `entry.builders`, and its `roleId` is the lowercased registry
 *   key, the same key the store and liveness use. `blocked` reuses the gate
 *   discovery already detected (no second parse of status.yaml). Spec 2294: the judgment in
 *   `stuck.ts` decides `needs-input`, as it does for an architect.
 * - `architects` (Issue 1104): the live architects, main first, through
 *   `liveArchitects`, the same set the dashboard-state handler lists.
 */
export function applyLiveAgentFacts(
  builders: OverviewBuilder[],
  entry: WorkspaceTerminals,
  manager: SessionLookup,
  workspaceRoot: string,
): LiveAgentFacts {
  const agentWorkspace = normalizeWorkspacePath(workspaceRoot);
  const builderTabIds = new Map<string, string>();
  const terminals = new Map<string, LiveBuilderTerminal>();
  for (const [builderId, terminalId] of entry.builders) {
    const ptySession = manager.getSession(terminalId);
    if (!ptySession) { continue; }
    const builder = builders.find(b => b.roleId === builderId.toLowerCase());
    if (!builder) { continue; }
    builder.lastDataAt = new Date(ptySession.lastDataAt).toISOString();
    builderTabIds.set(builder.roleId!, builderId);
    terminals.set(builder.roleId!, { name: builderId, terminalId, session: ptySession });
  }

  for (const builder of builders) {
    if (!builder.roleId) continue;
    const terminal = terminals.get(builder.roleId);
    builder.agentState = judgeState(
      { kind: 'builder', scope: agentWorkspace, name: terminal?.name ?? builder.roleId },
      terminal?.session,
      porchFactsOf(builder),
    ).served;
  }

  return { architects: liveArchitects(entry, manager, workspaceRoot), builderTabIds, builderTerminals: terminals };
}
