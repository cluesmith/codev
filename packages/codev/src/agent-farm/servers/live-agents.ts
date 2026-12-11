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
import { NO_INPUT_BOX_SCREEN } from '@cluesmith/codev-sdk/hold-verdict';
import { serveAgentState } from './agent-state/serve.js';
import { architectLaunchFields } from './architect-launch.js';
import { peekRecognisedScreen, withRecognisedScreen, type ServedScreen } from './recognised-screen.js';
import { noInputBoxFor } from './mailbox-wiring.js';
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

/**
 * List a workspace's architects whose PtySession is live, built from the
 * (rehydrated) terminals entry: one entry per registered architect (stale or
 * racing registrations whose session is gone are skipped), with `main` moved to
 * index 0 so consumers can rely on `architects[0]` as the default architect.
 *
 * The live-terminal sibling of state.ts's `getArchitects` (which reads the
 * persisted `architect` table): this one reflects which architects actually have
 * a running session right now. Single source of truth (Issue 1104) shared by the
 * dashboard-state handler (`/api/state`), the overview handler (`/api/overview`)
 * and the machine's agents read, so the payloads list an identical set and can't drift.
 *
 * Spec 1595: each architect also carries its served `agentState` (read by
 * `(workspace, name)` from the agent-state store and liveness, projected per
 * request) and its session's `lastDataAt`, for the sdk's staleness rule. Issue #2146: an agent
 * whose screen shows a dialog only a person answers is served `needs-input` with its words.
 *
 * Spec 2178 (R7): each also carries what it was started on (`profile`, `harness`, or why its record
 * could not be read), from one read of the workspace's `architect` rows per call; never its command.
 */
export function liveArchitects(entry: WorkspaceTerminals, manager: SessionLookup, workspacePath: string): ArchitectState[] {
  const agentWorkspace = normalizeWorkspacePath(workspacePath);
  const architects: ArchitectState[] = [];
  const launchOf = entry.architects.size > 0 ? architectLaunchFields(workspacePath) : null;
  for (const [architectName, terminalId] of entry.architects) {
    const session = manager.getSession(terminalId);
    if (!session) continue;
    let lastDataAt: string | null = null;
    if (Number.isFinite(session.lastDataAt)) lastDataAt = new Date(session.lastDataAt).toISOString();
    architects.push({
      name: architectName,
      port: 0,
      pid: session.pid || 0,
      terminalId,
      persistent: isSessionPersistent(terminalId, session),
      agentState: withRecognisedScreen(
        serveAgentState(agentWorkspace, architectName, { blocked: false, blockedSince: null, phase: '' }),
        servedScreen(session, agentWorkspace, architectName, 'architect'),
        session.lastDataAt,
      ),
      lastDataAt,
      ...launchOf!(architectName),
    });
  }
  const mainIdx = architects.findIndex(a => a.name === 'main');
  if (mainIdx > 0) {
    const [mainEntry] = architects.splice(mainIdx, 1);
    architects.unshift(mainEntry);
  }
  return architects;
}

/**
 * The screen an agent is served as waiting at: a screen only a person answers (Issue #2146), else
 * (Issue #2214) one Tower has found no input box on for a while, holding its mail (`noInputBoxFor`).
 */
function servedScreen(
  session: PtySession,
  workspace: string,
  agent: string,
  kind: 'architect' | 'builder',
): ServedScreen | null {
  return peekRecognisedScreen(session, { kind, scope: workspace, name: agent })
    ?? (noInputBoxFor(workspace, agent, session) ? NO_INPUT_BOX_SCREEN : null);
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
 *   discovery already detected (no second parse of status.yaml). Issue #2146: a builder whose
 *   screen shows a dialog only a person answers is served `needs-input` with its words.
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
  const screens = new Map<string, { screen: ServedScreen; drawnAt: number }>();
  for (const [builderId, terminalId] of entry.builders) {
    const ptySession = manager.getSession(terminalId);
    if (!ptySession) { continue; }
    const builder = builders.find(b => b.roleId === builderId.toLowerCase());
    if (!builder) { continue; }
    builder.lastDataAt = new Date(ptySession.lastDataAt).toISOString();
    builderTabIds.set(builder.roleId!, builderId);
    const screen = servedScreen(ptySession, agentWorkspace, builderId, 'builder');
    if (screen !== null) screens.set(builder.roleId!, { screen, drawnAt: ptySession.lastDataAt });
  }

  for (const builder of builders) {
    if (builder.roleId === null) continue;
    builder.agentState = withRecognisedScreen(
      serveAgentState(agentWorkspace, builder.roleId, {
        blocked: builder.blocked !== null,
        blockedSince: builder.blockedSince,
        phase: builder.phase,
      }),
      screens.get(builder.roleId)?.screen ?? null,
      screens.get(builder.roleId)?.drawnAt,
    );
  }

  return { architects: liveArchitects(entry, manager, workspaceRoot), builderTabIds };
}
