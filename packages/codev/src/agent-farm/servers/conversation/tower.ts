/**
 * The conversation view's parts wired to Tower's own registries (Spec 2136): the agent directory
 * over Tower's terminals, the record readers under Claude Code's directory as Tower's environment
 * names it, and the streams. Made on first use, so a Tower whose setting stays off builds nothing
 * beyond the directory `/api/state` never asks while the setting is off.
 */

import { readFileSync } from 'node:fs';
import type http from 'node:http';
import type { PtySession } from '../../../terminal/pty-session.js';
import { getArchitectByName } from '../../state.js';
import { normalizeWorkspacePath } from '../../utils/workspace-path.js';
import { agentStateStore } from '../agent-state/store.js';
import { resolveProfileForSession } from '../mailbox-wiring.js';
import { getTerminalManager, getWorkspaceTerminals } from '../tower-terminals.js';
import { ConversationAgentDirectory } from './agents.js';
import { conversationCounters } from './counters.js';
import { handleConversationEntries } from './entries-route.js';
import { claudeHome } from './record-location.js';
import { RecordReaderRegistry } from './record-reader.js';
import { conversationViewSetting } from './setting.js';
import { ConversationStreams, type ConversationDeps, type ConversationLog } from './stream.js';

let directory: ConversationAgentDirectory<PtySession> | null = null;
let deps: ConversationDeps | null = null;
let streams: ConversationStreams | null = null;

/** Tower's agent directory. */
export function conversationAgents(): ConversationAgentDirectory<PtySession> {
  directory ??= new ConversationAgentDirectory<PtySession>({
    entryOf: workspacePath => getWorkspaceTerminals().get(workspacePath),
    sessionOf: terminalId => getTerminalManager().getSession(terminalId),
    harnessOf: (session, agent) => resolveProfileForSession(session, agent)?.app ?? null,
    architectSessionId: (workspacePath, name) => getArchitectByName(workspacePath, name)?.sessionId ?? null,
    readFile: path => readFileSync(path, 'utf8'),
    normalizeWorkspace: normalizeWorkspacePath,
  });
  return directory;
}

function towerDeps(log: ConversationLog): ConversationDeps {
  if (deps === null) {
    const home = claudeHome(process.env);
    deps = {
      setting: conversationViewSetting,
      agents: conversationAgents(),
      store: agentStateStore,
      registry: new RecordReaderRegistry({ log, claudeHome: home, counters: conversationCounters }),
      claudeHome: home,
      counters: conversationCounters,
      log,
    };
  }
  return deps;
}

/** `GET api/conversation/{terminalId}/stream` under a workspace's base. */
export function handleConversationStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: ConversationLog,
  workspacePath: string,
  terminalId: string,
  url: URL,
): Promise<void> {
  streams ??= new ConversationStreams(towerDeps(log));
  return streams.handle(req, res, workspacePath, terminalId, url);
}

/** `GET api/conversation/{terminalId}/entries` under a workspace's base. */
export function handleConversationPage(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: ConversationLog,
  workspacePath: string,
  terminalId: string,
  url: URL,
): Promise<void> {
  return handleConversationEntries(req, res, towerDeps(log), workspacePath, terminalId, url);
}

/**
 * The harness of the agent behind each terminal, for `/api/state` while the setting is on (R2.1):
 * null for a terminal whose agent Tower identifies as none.
 */
export function harnessOfTerminal(workspacePath: string, terminalId: string): string | null {
  const lookup = conversationAgents().lookup(workspacePath, terminalId);
  return lookup.found && lookup.agent !== null ? lookup.agent.harness : null;
}

/** End every stream and stop every reader (Tower shutting down). */
export function stopConversationView(): void {
  streams?.stop();
  deps?.registry.stopAll();
  streams = null;
  deps = null;
}
