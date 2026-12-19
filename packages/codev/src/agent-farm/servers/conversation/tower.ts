/**
 * The conversation view's parts wired to Tower's own registries (Spec 2136): the agent directory
 * over Tower's terminals, the harness definitions (Spec 2410, R2) for the homes Tower's environment
 * names, the record readers, and the streams. Made on first use, so a Tower whose setting stays off builds nothing
 * beyond the directory `/api/state` never asks while the setting is off.
 *
 * The Machine Manager's conversation (Spec 2245) is its own case: it belongs to no workspace, so it
 * has its own lookup (`machine-agent.ts`), its own store (the machine-scope one), and its own streams,
 * live cards and interrupt watch over them, served by the root route pair alone. The workspace pieces
 * never find it, and the machine pieces find nothing else. Only the record readers, the counters, the
 * setting and the harness definitions are shared: they are keyed by record path or harness and hold no
 * agent.
 */

import { readFileSync } from 'node:fs';
import type http from 'node:http';
import { join } from 'node:path';
import type { ConversationReporterCase } from '@cluesmith/codev-types';
import { processes } from '../../../lib/platform/processes.js';
import type { PtySession } from '../../../terminal/pty-session.js';
import { getGlobalDb } from '../../db/index.js';
import { getArchitectByName, getArchitects, getMachineManagerRecord, setArchitectSessionId } from '../../state.js';
import { SessionLineage } from '../../utils/session-lineage.js';
import { normalizeWorkspacePath } from '../../utils/workspace-path.js';
import { InterruptWatch } from '../agent-state/interrupt-watch.js';
import { MACHINE_SCOPE_KEY, machineManagerAgentState } from '../agent-state/machine-scope.js';
import { agentStateStore, type AgentStateStore } from '../agent-state/store.js';
import { machineManagerPresence } from '../machine-manager-presence.js';
import { resolveProfileForSession } from '../mailbox-wiring.js';
import { getTerminalManager, getWorkspaceTerminals, logTerminal } from '../tower-terminals.js';
import { ConversationAgentDirectory, type ConversationAgentInfo } from './agents.js';
import { conversationCounters } from './counters.js';
import { handleConversationEntries } from './entries-route.js';
import { codexHome } from '../../utils/codex-home.js';
import {
  CODEX_DECLARATIONS_ENV, CODEX_REPORTER_SCRIPT_NAME, codexDeclarationsHash, codexHookDeclarations, codexMarkHome, codexTrusts,
} from '../../utils/codex-lifecycle-reporter.js';
import { lifecycleReporterDir } from '../../utils/lifecycle-reporter.js';
import { createClaudeHarness, createCodexHarness, HarnessRegistry } from './harnesses/index.js';
import type { InputProfile } from './input/profiles.js';
import { claudeHome } from './record-location.js';
import { RecordReaderRegistry } from './record-reader.js';
import { conversationViewSetting } from './setting.js';
import { LiveCards, liveExtractionOn } from './live/tracker.js';
import { MachineManagerAgentLookup } from './machine-agent.js';
import { RememberedRecords, RememberedRecordWriter } from './remembered-record.js';
import { SessionFollow } from './session-follow.js';
import { followAgentSession, rememberFollow } from './session-record.js';
import { ConversationStreams, type ConversationDeps, type ConversationLog } from './stream.js';

/**
 * The most streams of the Machine Manager's conversation Tower holds open at once: a handful of pages
 * on one agent. Apart from the workspace streams' cap, so the two together stay bounded.
 */
export const MACHINE_CONVERSATION_STREAM_CAP = 16;

/**
 * Which route a terminal connection came by (Spec 2245): a workspace's (`/workspace/…/ws/terminal/:id`),
 * or the machine's root route (`/ws/terminal/:id`). It decides which agent may take the view's lines.
 */
export type TerminalScope = { kind: 'workspace' } | { kind: 'machine' };

let directory: ConversationAgentDirectory<PtySession> | null = null;
let harnesses: HarnessRegistry | null = null;
let deps: ConversationDeps | null = null;
let streams: ConversationStreams | null = null;
let live: LiveCards | null = null;
let interrupts: InterruptWatch | null = null;
let sessionFollow: SessionFollow | null = null;
let rememberedRecords: RememberedRecords | null = null;
let rememberedWriter: RememberedRecordWriter | null = null;

let machineLookup: MachineManagerAgentLookup<PtySession> | null = null;
let machineDeps: ConversationDeps | null = null;
let machineStreams: ConversationStreams | null = null;
let machineLive: LiveCards | null = null;
let machineInterrupts: InterruptWatch | null = null;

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

/** Tower's Machine Manager lookup (Spec 2245): its live terminal, and nothing else. */
export function machineConversationAgent(): MachineManagerAgentLookup<PtySession> {
  machineLookup ??= new MachineManagerAgentLookup<PtySession>({
    // Through the presence module: the Machine Manager's own module imports the mailbox wiring this
    // module does, so importing it here would close a cycle (`machine-manager-presence.ts`).
    liveTerminalId: () => machineManagerPresence()?.terminalId() ?? null,
    sessionOf: terminalId => getTerminalManager().getSession(terminalId),
    harnessOf: session => resolveProfileForSession(session, { kind: 'machine-manager', scope: null, name: null })?.app ?? null,
    recordSessionId: () => getMachineManagerRecord()?.sessionId ?? null,
    conversationUndetermined: () => machineManagerPresence()?.conversationUndetermined?.() ?? false,
  });
  return machineLookup;
}

/** Whether `terminalId` is the live Machine Manager's terminal. */
function isMachineManagerLive(terminalId: string): boolean {
  return machineManagerPresence()?.terminalId() === terminalId;
}

/** Live cards over one store and the directory that finds its agents. */
function liveCards(
  store: AgentStateStore,
  agents: { findByStateKey(workspacePath: string, agentId: string): ConversationAgentInfo | null },
  log: ConversationLog,
): LiveCards {
  return new LiveCards({
    setting: conversationViewSetting,
    store,
    agents,
    screenOf: terminalId => getTerminalManager().getSession(terminalId)?.gateScreen ?? null,
    counters: conversationCounters,
    log,
    extraction: liveExtractionOn(process.env),
    interrupted: (terminalId, at) => interruptWritten(terminalId, at),
  });
}

/**
 * The live cards (R6), started with Tower so a turn's mark is set while no page is open yet: the
 * workspaces' cards, returned, and the Machine Manager's on the machine-scope store (Spec 2245). They
 * do nothing while the setting is off. `CODEV_CONVERSATION_LIVE_EXTRACTION=off` in Tower's environment
 * forces every card to the fallback (SC1.12); it is read here, once.
 */
export function startConversationLive(log: ConversationLog): LiveCards {
  live ??= liveCards(agentStateStore, conversationAgents(), log);
  startMachineConversationLive(log);
  startSessionFollow(log);
  startRememberedRecords(log);
  return live;
}

/** Spec 2410, R5.5: the table of agents' last records kept across restarts, over Tower's database. */
function remembered(): RememberedRecords {
  rememberedRecords ??= new RememberedRecords({ db: getGlobalDb(), startTime: pid => processes().startTime(pid) });
  return rememberedRecords;
}

/**
 * Spec 2410, R5.5: each applied report of an agent whose harness remembers its record (Codex) is kept
 * where a restarted Tower reads it, whether or not the view's setting is on: a page opened after the
 * restart shows the conversation the agent was in.
 */
function startRememberedRecords(log: ConversationLog): void {
  if (rememberedWriter !== null) return;
  rememberedWriter = new RememberedRecordWriter({
    store: agentStateStore,
    agents: conversationAgents(),
    definitionOf: agent => towerHarnesses().forAgent(agent),
    records: remembered(),
    log,
  });
  rememberedWriter.start();
}

/**
 * Spec 2410, R5.5: after Tower's terminal reconcile at start, delete each remembered record whose terminal
 * is gone or no longer records the process it was bound to. Never throws.
 */
export function sweepRememberedRecords(log: ConversationLog): void {
  try {
    const deleted = remembered().sweep();
    if (deleted > 0) log('INFO', `conversation: forgot ${deleted} remembered record(s) of agents whose terminal or process is gone`);
  } catch (err) {
    log('WARN', `conversation: remembered records not swept: ${(err as Error).message}`);
  }
}

/**
 * Issue #2274: each applied report naming another session is written where a restart reads the agent's
 * session (the architect's row, the builder's pinned file), whether or not the view's setting is on:
 * a crash relaunch resumes from there too.
 */
function startSessionFollow(log: ConversationLog): void {
  if (sessionFollow !== null) return;
  sessionFollow = new SessionFollow({
    store: agentStateStore,
    agents: conversationAgents(),
    architectSessionId: (workspacePath, name) => getArchitectByName(workspacePath, name)?.sessionId ?? null,
    setArchitectSessionId,
    readFile: path => readFileSync(path, 'utf8'),
    follows: agent => towerHarnesses().forAgent(agent)?.sessionFollow === true,
    resumable: (agent, sessionId) => {
      const definition = towerHarnesses().forAgent(agent);
      if (definition === null || definition.discoverRecord === undefined) return false;
      return 'path' in definition.discoverRecord(agent.cwd, sessionId);
    },
    skipResume: () => process.env['CODEV_SKIP_RESUME'] === '1',
    log,
  });
  sessionFollow.start();
}

function startMachineConversationLive(log: ConversationLog): LiveCards {
  machineLive ??= liveCards(machineManagerAgentState().store, machineConversationAgent(), log);
  return machineLive;
}

/** An interrupt watch over one store, for the terminals `agentOf` finds. */
function watchOver(store: AgentStateStore, agentOf: (terminalId: string) => ConversationAgentInfo | null): InterruptWatch {
  return new InterruptWatch({
    store,
    targetOf: terminalId => {
      const agent = agentOf(terminalId);
      if (agent === null || towerHarnesses().forAgent(agent)?.interruptWatch !== true) return null;
      const session = getTerminalManager().getSession(terminalId);
      if (session === undefined) return null;
      return { workspacePath: agent.stateKey.workspacePath, agentId: agent.stateKey.agentId, session };
    },
    log: logTerminal,
  });
}

/**
 * Tower's interrupt watch (Spec 2141 R7.5, #2128), made on first use. It acts on any Claude Code
 * terminal, whether or not the view's setting is on: the served state it corrects is everyone's (the
 * dashboard, `afx status`).
 */
function interruptWatch(): InterruptWatch {
  interrupts ??= watchOver(agentStateStore, terminalId => conversationAgents().agentOfTerminal(terminalId));
  return interrupts;
}

/** The Machine Manager's interrupt watch (Spec 2245), on the machine-scope store, made on first use. */
function machineInterruptWatch(): InterruptWatch {
  machineInterrupts ??= watchOver(machineManagerAgentState().store, terminalId => machineConversationAgent().agentOfTerminal(terminalId));
  return machineInterrupts;
}

/**
 * An Esc or Ctrl+C reached `terminalId` (through Tower, after the write; `at` now by default), or the
 * record of its agent shows an interrupt at `at`: the interrupt watch looks for the turn's end on the
 * screen. The live Machine Manager's terminal arms the machine watch, any other the workspaces' (Spec
 * 2245). Nothing happens for a terminal that is not Claude Code's or an agent in no turn.
 * Never throws.
 */
export function interruptWritten(terminalId: string, at?: number): void {
  (isMachineManagerLive(terminalId) ? machineInterruptWatch() : interruptWatch()).arm(terminalId, at);
}

/**
 * Whether the agent of `terminalId` has itself reported, through its harness's hooks, that it waits on a
 * permission or a question, and nothing since (Issue #2300). A report that does not say on what is one:
 * Claude Code's own notice of a permission. False for a terminal that is no agent's, for an agent that
 * has reported nothing, and for one whose harness's asks do not count (Spec 2410, R4.7: Codex's).
 */
export function askReported(terminalId: string): boolean {
  const machine = isMachineManagerLive(terminalId);
  const agent = (machine ? machineConversationAgent() : conversationAgents()).agentOfTerminal(terminalId);
  // Only a harness that says its asks do not count is left out: an agent whose harness is not identified
  // keeps the answer it always had.
  if (agent === null || towerHarnesses().byHarness(agent.harness)?.asksReported === false) return false;
  const store = machine ? machineManagerAgentState().store : agentStateStore;
  const stored = store.get(agent.stateKey.workspacePath, agent.stateKey.agentId);
  return stored?.activity === 'needs-input' && ['permission', 'question'].includes(stored.needsInput?.kind ?? 'permission');
}

/**
 * The harness definitions the view reads by (Spec 2410, R2), each for its home as Tower's environment
 * names it, made on first use: Claude Code's and Codex's.
 */
function towerHarnesses(): HarnessRegistry {
  harnesses ??= new HarnessRegistry([
    createClaudeHarness({ home: claudeHome(process.env) }),
    createCodexHarness({ home: codexHome(process.env) }),
  ]);
  return harnesses;
}

function towerDeps(log: ConversationLog): ConversationDeps {
  if (deps === null) {
    const home = towerHarnesses().byHarness('claude')!.home;
    const lineage = new SessionLineage();
    // Each fork a view's chain stopped at is logged once, not at every session check.
    const forksLogged = new Set<string>();
    deps = {
      setting: conversationViewSetting,
      agents: conversationAgents(),
      store: agentStateStore,
      registry: new RecordReaderRegistry({ log, claudeHome: home, counters: conversationCounters }),
      harnesses: towerHarnesses(),
      counters: conversationCounters,
      log,
      live: startConversationLive(log),
      remembered: { recall: terminalId => remembered().recall(terminalId) },
      reporterCase: agent => codexReporterCase(agent),
      follow: rememberFollow((agent, sessionId) => followAgentSession(
        lineage, home, agent, sessionId,
        () => getArchitects(agent.stateKey.workspacePath)
          .filter(row => row.name !== agent.id && row.sessionId)
          .map(row => row.sessionId as string),
        (at, children) => {
          const key = `${agent.kind}\0${agent.id}\0${at}`;
          if (forksLogged.has(key)) return;
          if (forksLogged.size >= 1_000) forksLogged.clear();
          forksLogged.add(key);
          log('INFO', `conversation: ${agent.kind} '${agent.id}': its conversation continued in ${children} records from session ${at.slice(0, 8)}…; the view shows that session and follows none of them`);
        },
      )),
    };
  }
  return deps;
}

/**
 * Spec 2410 (R7.6): a Codex agent's start-up case. `launched` when its launch carried Codev's reporter
 * (an architect's arguments hold the declarations; a builder's launch script exports their hash), else
 * `set-up-since` when the trust mark for the current declarations and this Codex home is there now, else
 * `not-set-up`. Undefined for every other harness.
 */
export function codexReporterCase(
  agent: ConversationAgentInfo,
  readFile: (path: string) => string = path => readFileSync(path, 'utf8'),
  env: NodeJS.ProcessEnv = process.env,
): ConversationReporterCase | undefined {
  if (agent.harness !== 'codex') return undefined;
  if (launchedWithReporter(agent, readFile)) return 'launched';
  const hash = codexDeclarationsHash(codexHookDeclarations(join(lifecycleReporterDir(), CODEX_REPORTER_SCRIPT_NAME)));
  return codexTrusts(hash, codexMarkHome(env)) ? 'set-up-since' : 'not-set-up';
}

function launchedWithReporter(agent: ConversationAgentInfo, readFile: (path: string) => string): boolean {
  if (agent.kind === 'builder') {
    try {
      return readFile(join(agent.cwd, '.builder-start.sh')).includes(`export ${CODEX_DECLARATIONS_ENV}=`);
    } catch {
      return false;
    }
  }
  return (getTerminalManager().getSession(agent.terminalId)?.launchArgs ?? []).some(arg => arg.startsWith('hooks.'));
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
 * The Machine Manager's conversation pieces (Spec 2245): its lookup and the machine-scope store, with
 * the workspaces' record readers, counters, setting and Claude Code directory. Those shared pieces are
 * made by {@link towerDeps}, so the first machine request makes the workspace deps too, if no workspace
 * page has yet. Nothing in them holds an agent. The live cards of both scopes were already started
 * with Tower (`startConversationLive`), so this starts none.
 */
function machineConversationDeps(log: ConversationLog): ConversationDeps {
  if (machineDeps === null) {
    const shared = towerDeps(log);
    machineDeps = {
      setting: shared.setting,
      agents: machineConversationAgent(),
      store: machineManagerAgentState().store,
      registry: shared.registry,
      harnesses: shared.harnesses,
      counters: shared.counters,
      log,
      streamCap: MACHINE_CONVERSATION_STREAM_CAP,
      live: startMachineConversationLive(log),
    };
  }
  return machineDeps;
}

/**
 * `GET /api/conversation/{terminalId}/stream` at the root: the live Machine Manager's conversation, and
 * nothing else (Spec 2245). Any other terminal is 404, as one of another workspace is under a workspace.
 */
export function handleMachineConversationStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: ConversationLog,
  terminalId: string,
  url: URL,
): Promise<void> {
  machineStreams ??= new ConversationStreams(machineConversationDeps(log));
  // The scope argument names no workspace: the machine lookup does not read it.
  return machineStreams.handle(req, res, MACHINE_SCOPE_KEY, terminalId, url);
}

/** `GET /api/conversation/{terminalId}/entries` at the root: the live Machine Manager's, and nothing else. */
export function handleMachineConversationPage(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: ConversationLog,
  terminalId: string,
  url: URL,
): Promise<void> {
  return handleConversationEntries(req, res, machineConversationDeps(log), MACHINE_SCOPE_KEY, terminalId, url);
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
 * The input profile of the agent Tower identifies behind a terminal, for a connection that came by
 * `scope`'s route: what the view's lines, keys and drafts read and write that terminal's box by (Spec
 * 2141, detail 6; Spec 2414 R8.1). Its one source is the harness definition that serves the agent (Spec
 * 2410's seam, `HarnessDefinition.input`): Claude Code's for a Claude Code architect, builder or Machine
 * Manager, Codex's for a Codex architect or builder. A connection's scope is its route (Spec 2245): by
 * the machine's root route only the live Machine Manager may, by a workspace's route only a workspace's
 * agent may, so neither route's page reaches the other's agent. Null for a shell, for a terminal of the
 * other scope, and for an agent no definition serves (a Codex Machine Manager, R1.2); throws when the
 * identification itself fails.
 */
export function inputProfileOfTerminal(terminalId: string, scope: TerminalScope = { kind: 'workspace' }): InputProfile | null {
  const agent = scope.kind === 'machine'
    ? machineConversationAgent().agentOfTerminal(terminalId)
    : conversationAgents().agentOfTerminal(terminalId);
  return agent === null ? null : towerHarnesses().forAgent(agent)?.input ?? null;
}

/**
 * End every stream, stop the live cards, the interrupt watches and every reader, the Machine Manager's
 * too (Tower shutting down).
 */
export function stopConversationView(): void {
  streams?.stop();
  machineStreams?.stop();
  live?.stop();
  machineLive?.stop();
  interrupts?.stop();
  machineInterrupts?.stop();
  sessionFollow?.stop();
  rememberedWriter?.stop();
  deps?.registry.stopAll();
  streams = null;
  machineStreams = null;
  live = null;
  machineLive = null;
  interrupts = null;
  machineInterrupts = null;
  sessionFollow = null;
  rememberedWriter = null;
  rememberedRecords = null;
  deps = null;
  machineDeps = null;
  harnesses = null;
  // What it remembered of the Machine Manager's harness and launch session goes with it.
  machineLookup = null;
}
