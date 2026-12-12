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
import { InterruptWatch } from '../agent-state/interrupt-watch.js';
import { agentStateStore } from '../agent-state/store.js';
import { resolveProfileForSession } from '../mailbox-wiring.js';
import { getTerminalManager, getWorkspaceTerminals, logTerminal } from '../tower-terminals.js';
import { ConversationAgentDirectory } from './agents.js';
import { conversationCounters } from './counters.js';
import { handleConversationEntries } from './entries-route.js';
import { claudeHome } from './record-location.js';
import { RecordReaderRegistry } from './record-reader.js';
import { conversationViewSetting } from './setting.js';
import { LiveCards, liveExtractionOn } from './live/tracker.js';
import { ConversationStreams, type ConversationDeps, type ConversationLog } from './stream.js';

let directory: ConversationAgentDirectory<PtySession> | null = null;
let deps: ConversationDeps | null = null;
let streams: ConversationStreams | null = null;
let live: LiveCards | null = null;
let interrupts: InterruptWatch | null = null;

/** Tower's agent directory. */
export function conversationAgents(): ConversationAgentDirectory<PtySession> {
  directory ??= new ConversationAgentDirectory<PtySession>({
    entryOf: workspacePath => getWorkspaceTerminals().get(workspacePath),
    workspaces: () => getWorkspaceTerminals().keys(),
    sessionOf: terminalId => getTerminalManager().getSession(terminalId),
    harnessOf: (session, agent) => resolveProfileForSession(session, agent)?.app ?? null,
    architectSessionId: (workspacePath, name) => getArchitectByName(workspacePath, name)?.sessionId ?? null,
    readFile: path => readFileSync(path, 'utf8'),
    normalizeWorkspace: normalizeWorkspacePath,
  });
  return directory;
}

/**
 * The live cards (R6), started with Tower so a turn's mark is set while no page is open yet. They do
 * nothing while the setting is off. `CODEV_CONVERSATION_LIVE_EXTRACTION=off` in Tower's environment
 * forces every card to the fallback (SC1.12); it is read here, once.
 */
export function startConversationLive(log: ConversationLog): LiveCards {
  live ??= new LiveCards({
    setting: conversationViewSetting,
    store: agentStateStore,
    agents: conversationAgents(),
    screenOf: terminalId => getTerminalManager().getSession(terminalId)?.gateScreen ?? null,
    counters: conversationCounters,
    log,
    extraction: liveExtractionOn(process.env),
    interrupted: (terminalId, at) => interruptWritten(terminalId, at),
  });
  return live;
}

/**
 * Tower's interrupt watch (Spec 2141 R7.5, #2128), made on first use. It acts on any Claude Code
 * terminal, whether or not the view's setting is on: the served state it corrects is everyone's (the
 * dashboard, `afx status`).
 */
function interruptWatch(): InterruptWatch {
  interrupts ??= new InterruptWatch({
    store: agentStateStore,
    targetOf: terminalId => {
      const agent = conversationAgents().agentOfTerminal(terminalId);
      if (agent === null || agent.harness !== 'claude') return null;
      const session = getTerminalManager().getSession(terminalId);
      if (session === undefined) return null;
      return { workspacePath: agent.stateKey.workspacePath, agentId: agent.stateKey.agentId, session };
    },
    log: logTerminal,
  });
  return interrupts;
}

/**
 * An Esc or Ctrl+C reached `terminalId` (through Tower, after the write; `at` now by default), or the
 * record of its agent shows an interrupt at `at`: the interrupt watch looks for the turn's end on the
 * screen. Nothing happens for a terminal that is not Claude Code's or an agent in no turn.
 * Never throws.
 */
export function interruptWritten(terminalId: string, at?: number): void {
  interruptWatch().arm(terminalId, at);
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
      live: startConversationLive(log),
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
 * The harness of the agent behind each terminal, for `/api/state` (R2.1, R2.4), whether the setting
 * is on or off (the architect's ruling of 2026-12-09, 12:21 UTC, over plan point 3): the page offers
 * the view, and with the setting off "Turn on", only on Claude Code tabs. Null for a terminal whose
 * agent Tower identifies as none, or cannot identify now (warned once, `servedHarness`).
 */
export function harnessOfTerminal(workspacePath: string, terminalId: string, log: ConversationLog): string | null {
  return conversationAgents().servedHarness(workspacePath, terminalId, log);
}

/**
 * Whether Tower identifies the agent behind a terminal as Claude Code: the only terminals that take a
 * line or a key from the view (Spec 2141, detail 6). False for a shell and for a terminal no workspace
 * registers; throws when the identification itself fails.
 */
export function isClaudeCodeTerminal(terminalId: string): boolean {
  return conversationAgents().agentOfTerminal(terminalId)?.harness === 'claude';
}

/** End every stream, stop the live cards, the interrupt watch and every reader (Tower shutting down). */
export function stopConversationView(): void {
  streams?.stop();
  live?.stop();
  interrupts?.stop();
  deps?.registry.stopAll();
  streams = null;
  live = null;
  interrupts = null;
  deps = null;
}
