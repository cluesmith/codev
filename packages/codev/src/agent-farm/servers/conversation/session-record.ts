/**
 * Which session the conversation view shows for an agent, and where its record is (Spec 2136,
 * R3.1, R3.2). One answer for the stream and the entries route alike.
 *
 * - The session is the agent's current harness session as Tower serves it (the agent-state store,
 *   Spec 1595), else the session it was launched with.
 * - Its record is the path the reporter gave for that session when R3.1's check accepts it, else
 *   the one found where resume looks, under the same check. A refused path is ignored and counted.
 */

import type { AgentStateStore } from '../agent-state/store.js';
import type { ConversationAgentInfo } from './agents.js';
import { countRejectedRecord, type ConversationCounters } from './counters.js';
import { acceptReportedRecord, discoverRecord } from './record-location.js';

/**
 * The agent's current session id: the served one, else the launch one; null when Tower knows
 * neither. Throws when the launch session is needed and cannot be read.
 */
export function currentSessionId(agent: ConversationAgentInfo, store: AgentStateStore): string | null {
  const stored = store.get(agent.stateKey.workspacePath, agent.stateKey.agentId);
  return stored?.sessionId ?? agent.launchSessionId();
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
 * The resolved path of session `sessionId`'s record for `agent`, or null while there is none that
 * R3.1 accepts (the record not written yet, or every candidate refused and counted).
 */
export function findSessionRecord(
  agent: ConversationAgentInfo,
  sessionId: string,
  store: AgentStateStore,
  claudeHome: string,
  counters: ConversationCounters,
): string | null {
  const stored = store.get(agent.stateKey.workspacePath, agent.stateKey.agentId);
  if (stored !== undefined && stored.sessionId === sessionId && stored.record !== null) {
    const reported = acceptReportedRecord(stored.record, sessionId, claudeHome);
    if ('path' in reported) return reported.path;
    countRejectedRecord(counters, reported.rejected);
  }
  const found = discoverRecord(agent.cwd, sessionId, claudeHome);
  if ('path' in found) return found.path;
  if (found.rejected !== 'not-found') countRejectedRecord(counters, found.rejected);
  return null;
}
