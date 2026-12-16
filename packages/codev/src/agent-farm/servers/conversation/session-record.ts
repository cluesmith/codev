/**
 * Which session the conversation view shows for an agent, and where its record is (Spec 2136,
 * R3.1, R3.2), by its harness's definition (Spec 2410, R5). One answer for the stream and the entries
 * route alike.
 *
 * - The session is the agent's current harness session as Tower serves it (the agent-state store,
 *   Spec 1595), else, for a harness that remembers it across Tower's restarts (Spec 2410, R5.5), the one
 *   remembered, else, for a harness whose launch session counts, the session it was launched with; then,
 *   given `follow` and for a harness it applies to, the end of that session's chain of derived records
 *   (issue #2275: a conversation the background daemon moved).
 * - Its record is the path the reporter gave for that session (or, with nothing reported, the one
 *   remembered) when the harness's check accepts it, else, for a harness where looking is safe, the one
 *   found where resume looks, under the same check. A refused path is ignored and counted.
 */

import { join } from 'node:path';
import { claudeProjectDirNames } from '../../utils/claude-session-discovery.js';
import type { SessionLineage } from '../../utils/session-lineage.js';
import type { AgentStateStore } from '../agent-state/store.js';
import type { ConversationAgentInfo } from './agents.js';
import { countRejectedRecord, type ConversationCounters } from './counters.js';
import { createClaudeHarness } from './harnesses/claude.js';
import type { HarnessDefinition } from './harnesses/types.js';
import type { RememberedSession } from './remembered-record.js';

/** Spec 2410, R5.5: what Tower remembers of agents' last reports across its restarts. */
export interface RememberedSessions {
  /** The session remembered for terminal `terminalId` while its process lives, else null. */
  recall(terminalId: string): Promise<RememberedSession | null>;
}

/**
 * Spec 2410, R5.5: the session remembered for `agent`, when the store holds nothing for it and its
 * harness remembers one; null otherwise.
 */
export async function rememberedSession(
  agent: ConversationAgentInfo,
  store: AgentStateStore,
  definition: HarnessDefinition,
  remembered: RememberedSessions | undefined,
): Promise<RememberedSession | null> {
  if (remembered === undefined || !definition.remembersRecord) return null;
  if (store.get(agent.stateKey.workspacePath, agent.stateKey.agentId) !== undefined) return null;
  return remembered.recall(agent.terminalId);
}

/** Where the conversation of `agent` in `sessionId` is now: the end of that session's chain. Never throws. */
export type FollowSession = (agent: ConversationAgentInfo, sessionId: string) => string;

/**
 * Issue #2275: the end of the chain from `sessionId` among the records of the agent's project folders
 * (see `SessionLineage`). An architect's chain never enters a session a sibling's row names (read by
 * `siblingSessions`), so siblings sharing a folder never cross. The Machine Manager is not followed
 * (its session has its own lookup, #2252). A failed read keeps `sessionId`: a chain read in part could
 * stop anywhere. `onFork` hears where a chain stopped at a fork.
 */
export function followAgentSession(
  lineage: SessionLineage,
  claudeHome: string,
  agent: ConversationAgentInfo,
  sessionId: string,
  siblingSessions: () => string[],
  onFork?: (at: string, children: number) => void,
): string {
  if (agent.kind === 'machine-manager') return sessionId;
  try {
    const dirs = claudeProjectDirNames(agent.cwd).map(name => join(claudeHome, 'projects', name));
    let followed = lineage.follow(dirs, sessionId);
    // Siblings' rows are read only when the conversation went on (the walk again is from remembered heads).
    if (agent.kind === 'architect' && (followed.end !== sessionId || followed.fork !== undefined)) {
      followed = lineage.follow(dirs, sessionId, new Set(siblingSessions().filter(id => id !== sessionId)));
    }
    if (followed.fork !== undefined) onFork?.(followed.fork.at, followed.fork.children.length);
    return followed.end;
  } catch {
    return sessionId;
  }
}

/** How long a view's followed session is remembered: the stream checks every second. */
export const FOLLOW_MEMO_MS = 2_000;

/**
 * Issue #2275: `follow`, remembered per agent and session for `ttlMs`, so a view's every session check
 * and page read does not list and stat the project folders again. A moved conversation is seen at
 * most `ttlMs` later.
 */
export function rememberFollow(follow: FollowSession, ttlMs: number = FOLLOW_MEMO_MS, now: () => number = Date.now): FollowSession {
  const memo = new Map<string, { sessionId: string; end: string; at: number }>();
  return (agent, sessionId) => {
    const key = `${agent.kind}\0${agent.stateKey.workspacePath}\0${agent.stateKey.agentId}`;
    const at = now();
    const known = memo.get(key);
    if (known !== undefined && known.sessionId === sessionId && at - known.at < ttlMs) return known.end;
    const end = follow(agent, sessionId);
    if (memo.size >= 1_000) memo.clear();
    memo.set(key, { sessionId, end, at });
    return end;
  };
}

/**
 * The agent's current session id: the served one, else the `remembered` one (`rememberedSession`), else
 * the launch one, followed by `follow` when given; null when Tower knows none. Given the agent's harness
 * definition, the launch session and `follow` count only where it says they do. Throws when the launch
 * session is needed and cannot be read.
 */
export function currentSessionId(
  agent: ConversationAgentInfo,
  store: AgentStateStore,
  follow?: FollowSession,
  definition?: HarnessDefinition,
  remembered: RememberedSession | null = null,
): string | null {
  const stored = store.get(agent.stateKey.workspacePath, agent.stateKey.agentId);
  const sessionId = stored?.sessionId ?? remembered?.sessionId
    ?? (definition === undefined || definition.launchSession ? agent.launchSessionId() : null);
  if (sessionId === null || follow === undefined || definition?.followsDerived === false) return sessionId;
  return follow(agent, sessionId);
}

/**
 * Issue #2252: whether Tower cannot tell which session the agent is in: no report names one, and the
 * session it would fall back to is marked undetermined. Its missing record is then a conversation not
 * found, not one not begun.
 */
export function sessionUndetermined(agent: ConversationAgentInfo, store: AgentStateStore): boolean {
  if (store.get(agent.stateKey.workspacePath, agent.stateKey.agentId) !== undefined) return false;
  return agent.sessionUndetermined?.() === true;
}

/**
 * The resolved path of session `sessionId`'s record for `agent`, by its harness's definition, or null
 * while there is none the harness accepts (the record not written yet, or every candidate refused and
 * counted). With nothing reported for the agent, the `remembered` record of that session is a candidate,
 * judged as a reported one.
 */
export function findRecord(
  definition: HarnessDefinition,
  agent: ConversationAgentInfo,
  sessionId: string,
  store: AgentStateStore,
  counters: ConversationCounters,
  remembered: RememberedSession | null = null,
): string | null {
  const stored = store.get(agent.stateKey.workspacePath, agent.stateKey.agentId);
  const record = stored !== undefined
    ? (stored.sessionId === sessionId ? stored.record : null)
    : (remembered?.sessionId === sessionId ? remembered.record : null);
  if (record !== null) {
    const reported = definition.acceptRecord(record, sessionId);
    if ('path' in reported) return reported.path;
    countRejectedRecord(counters, reported.rejected);
  }
  if (definition.discoverRecord === undefined) return null;
  const found = definition.discoverRecord(agent.cwd, sessionId);
  if ('path' in found) return found.path;
  if (found.rejected !== 'not-found') countRejectedRecord(counters, found.rejected);
  return null;
}

/**
 * The resolved path of session `sessionId`'s Claude Code record for `agent` under Claude home
 * `claudeHome` (R3.1), or null while there is none it accepts: `findRecord` with Claude Code's definition.
 */
export function findSessionRecord(
  agent: ConversationAgentInfo,
  sessionId: string,
  store: AgentStateStore,
  claudeHome: string,
  counters: ConversationCounters,
): string | null {
  return findRecord(createClaudeHarness({ home: claudeHome }), agent, sessionId, store, counters);
}
