/**
 * The one judgment of whether a terminal is stuck: it cannot go on without a person (Spec 2294).
 *
 * Three readers use it, so they cannot disagree: the agent's served state (`live-agents.ts`), the Stuck
 * item (`stuck-terminals.ts`), and the owner notice, whose rule and words it shares (`held-words.ts`).
 * Nothing here is a new detector. The causes, in the order that names a terminal with several, are a
 * screen Tower recognises as one only a person answers, an ask the agent reported, no input box for a
 * while with mail held, and mail held past the time Tower reports it.
 *
 * It has two steps. {@link judgeState} reads the screen and the report, and decides the served state with
 * no query. It also tells the report store when the screen shows that a reported ask has been answered,
 * which Claude Code does not report (#1851). {@link stuckRecord} adds the held mail, which its caller
 * reads once for every terminal, and words the record. Both run on read: no timer, no process, nothing
 * stored. The only memory is how long a terminal has shown a screen ({@link seenScreens}), held with the
 * session and gone with it, and the readings that show an ask to be past, held with its report and gone
 * with that.
 */

import type { NeedsInputDetail, ServedAgentState, StuckTerminal, StuckTerminalKind } from '@cluesmith/codev-types';
import { describeNeedsInput } from '@cluesmith/codev-sdk/builder-helpers';
import {
  NO_INPUT_BOX,
  NO_INPUT_BOX_SCREEN,
  OLD_SESSION_PROCESS,
  recognisedScreenChoices,
  recognisedScreenWords,
} from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../terminal/pty-session.js';
import type { MailScope, StarvingAgent } from '../db/mailbox.js';
import type { SessionAgent } from './agent-profile.js';
import { MACHINE_SCOPE_KEY, machineManagerAgentState } from './agent-state/machine-scope.js';
import { serveAgentState, type AgentPorchFacts } from './agent-state/serve.js';
import { agentStateStore, type AgentStateStore } from './agent-state/store.js';
import { boxSession, readBoxBack } from './conversation/input/composer.js';
import { CLAUDE_INPUT } from './conversation/input/profiles.js';
import { isWholeFrame } from './conversation/live/contract.js';
import { CLAUDE_PROFILE, noProfileHold } from './gate-profiles.js';
import { holdWords, isStuckHold } from './held-words.js';
import {
  getMailboxDrainer,
  holdFactsFor,
  noInputBoxFor,
  noInputBoxRunFor,
  predatesOutputFixFor,
  resolveProfileForSession,
} from './mailbox-wiring.js';
import { peekRecognisedScreen, saysWhatItAsks, withRecognisedScreen, type ServedScreen } from './recognised-screen.js';

/** An agent as the judgment names it: `name` is its name in `scope`, as messages address it. */
export interface JudgedAgent {
  kind: StuckTerminalKind;
  scope: MailScope;
  name: string;
}

/** What stops an agent, read off its screen or from its own report, and since when (epoch ms). */
export type StateCause =
  | { cause: 'screen' | 'no-input-box'; since: number; screen: ServedScreen }
  | { cause: 'asks'; since: number; needsInput: NeedsInputDetail | undefined };

/** An agent's served state, and the cause behind it when it is stopped. */
export interface StateJudgment {
  served: ServedAgentState | null;
  cause: StateCause | null;
}

/** How far apart two readings without a remembered screen must be to end it, when neither is a whole frame. */
const GONE_READINGS_APART_MS = 1_000;

/** A screen a session shows, since when, and when a reading first found it gone (null while it is there). */
interface SeenScreen {
  screen: ServedScreen;
  since: number;
  goneSince: number | null;
}

/**
 * The screen each session shows, so that a redraw, a resize or a person opening the terminal does not
 * restart its age. Keyed by the session object: a closed session leaves nothing.
 */
const seenScreens = new WeakMap<PtySession, SeenScreen>();

/**
 * What the judgment calls the agent when it asks which app its terminal runs. Also the identity the
 * machine's agents read resolves a row's harness by (Issue #2492), so the two reads agree.
 */
export function sessionAgentOf(agent: JudgedAgent): SessionAgent {
  return { kind: agent.kind === 'shell' ? null : agent.kind, scope: agent.scope, name: agent.name };
}

/**
 * The screen `session` is stopped at, and since when; null for none.
 *
 * The first reading that finds a screen takes the time of the session's last output, so a screen drawn
 * while nobody was looking has its true age. The same screen then keeps that time. It ends at a whole
 * frame without it, or at two readings without it {@link GONE_READINGS_APART_MS} apart: a redraw read
 * half-way neither ends it nor restarts its age, and while output is unparsed it stands. With no mail
 * held any more, "no input box" ends at once, since Tower no longer looks for one.
 */
function screenStoppedAt(session: PtySession, agent: JudgedAgent, now: number): SeenScreen | null {
  const mirror = session.gateScreen;
  let before = seenScreens.get(session) ?? null;
  if (before !== null && (!mirror || (before.screen === NO_INPUT_BOX_SCREEN && !noInputBoxRunFor(agent.scope, agent.name)))) {
    seenScreens.delete(session);
    before = null;
  }
  if (!mirror || mirror.peek() === null) return before;

  const shown: ServedScreen | null =
    peekRecognisedScreen(session, sessionAgentOf(agent)) ??
    (noInputBoxFor(agent.scope, agent.name, session) ? NO_INPUT_BOX_SCREEN : null);
  if (shown !== null) {
    if (before?.screen === shown) {
      before.goneSince = null;
      return before;
    }
    const seen: SeenScreen = { screen: shown, since: Number.isFinite(session.lastDataAt) ? session.lastDataAt : now, goneSince: null };
    seenScreens.set(session, seen);
    return seen;
  }
  if (before === null) return null;
  before.goneSince ??= now;
  if (!isWholeFrame(mirror.cursorHidden) && now - before.goneSince < GONE_READINGS_APART_MS) return before;
  seenScreens.delete(session);
  return null;
}

/**
 * Whether Tower serves the agent as exited. Its last screen outlives it and says nothing about now. At a
 * porch gate the served state is `blocked` whatever its process does, so `alive` says it there.
 */
function servedAsExited(served: ServedAgentState | null): boolean {
  return served?.state === 'dead' || (served?.state === 'blocked' && served.alive === false);
}

/** Whether the agent is served at an ask that says a person is needed, which kind `other` does not. */
function isAsk(served: ServedAgentState | null): served is ServedAgentState & { state: 'needs-input' } {
  return served?.state === 'needs-input' && served.needsInput?.kind !== 'other';
}

/**
 * Where an agent's reports are held, and its key there. The Machine Manager's are in a store of their
 * own, and no liveness sweep covers it (Spec 2245).
 */
function reportsOf(agent: JudgedAgent): { store: AgentStateStore; workspacePath: string; agentId: string; swept: boolean } {
  if (agent.scope === null) {
    return { store: machineManagerAgentState().store, workspacePath: MACHINE_SCOPE_KEY, agentId: MACHINE_SCOPE_KEY, swept: false };
  }
  // A builder reports under its role id, the lower-case form of the name it is registered by.
  const agentId = agent.kind === 'builder' ? agent.name.toLowerCase() : agent.name;
  return { store: agentStateStore, workspacePath: agent.scope, agentId, swept: true };
}

const NO_GATE: AgentPorchFacts = { blocked: false, blockedSince: null, phase: '' };

/**
 * Step one: the agent's served state, and the cause when it is stopped. The state starts from its report,
 * its porch gate (`porch`; null for none) and its process (`serveAgentState`). It is `needs-input` in the
 * answer exactly when there is a cause, with one exception: an ask of kind `other` keeps its state and is
 * no cause, because it does not say that a person is needed.
 *
 * An ask that Claude Code's screen shows to be past is served as working or idle, and is no cause. One
 * that stands and says what it asks names the agent before "no input box found" does: a prompt is what
 * hides the box, and the agent's own words for it say more. One with no detail says only "needs input",
 * so there the missing box names it, by the served state's own rule ({@link saysWhatItAsks}).
 *
 * Judging records a reading of the box (`store.inputBoxRead`), and two readings a second apart end an ask.
 * So one read takes one `now` and passes it to every call: an agent judged twice in one read must not
 * count as read twice, however long the read takes.
 */
export function judgeState(
  agent: JudgedAgent,
  session: PtySession | null | undefined,
  porch: AgentPorchFacts | null = null,
  now: number = Date.now(),
): StateJudgment {
  const { store, workspacePath, agentId, swept } = reportsOf(agent);
  const reported = store.get(workspacePath, agentId);
  if (session?.gateScreen && reported?.activity === 'needs-input' && reported.needsInput?.kind !== 'other'
    && resolveProfileForSession(session, sessionAgentOf(agent))?.app === CLAUDE_PROFILE.app) {
    const box = readBoxBack(boxSession(session, CLAUDE_INPUT), now);
    if (box !== null) store.inputBoxRead(workspacePath, agentId, box, now);
  }
  const served = serveAgentState(workspacePath, agentId, porch ?? NO_GATE, {
    store,
    now: () => now,
    ...(swept ? {} : { liveness: () => undefined }),
  });

  if (session && servedAsExited(served)) {
    seenScreens.delete(session);
  } else if (session) {
    const stopped = screenStoppedAt(session, agent, now);
    if (stopped !== null && !(stopped.screen === NO_INPUT_BOX_SCREEN && saysWhatItAsks(served))) {
      return {
        served: withRecognisedScreen(served, stopped.screen, stopped.since),
        cause: { cause: stopped.screen === NO_INPUT_BOX_SCREEN ? 'no-input-box' : 'screen', since: stopped.since, screen: stopped.screen },
      };
    }
  }
  if (isAsk(served)) {
    return { served, cause: { cause: 'asks', since: Date.parse(served.since), needsInput: served.needsInput } };
  }
  return { served, cause: null };
}

/** The terminal a record is about. */
export interface StuckSubject {
  agent: JudgedAgent;
  session: PtySession | null | undefined;
  terminalId: string;
  /** Its tab on its workspace's page, or null. */
  tabId: string | null;
}

/**
 * Step two: the record of a stuck terminal, or null when it is not stuck. `held` is its row in the one
 * query of deliverable held mail (`findStarvingAgents`), if it has one.
 */
export function stuckRecord(
  subject: StuckSubject,
  cause: StateCause | null,
  held: StarvingAgent | null | undefined,
  now: number = Date.now(),
): StuckTerminal | null {
  const { agent, session } = subject;
  const named = cause !== null ? stateWords(agent, session, cause) : heldWords(agent, held ?? null, now);
  if (named === null) return null;
  return {
    id: agent.kind === 'machine-manager' ? 'stuck.manager' : `stuck.${agent.kind}.${agent.name}`,
    kind: agent.kind,
    agent: agent.name,
    cause: named.cause,
    since: new Date(named.since).toISOString(),
    why: capitalised(named.why),
    action: capitalised(named.action),
    heldMessages: held?.count ?? 0,
    tabId: subject.tabId,
    terminalId: session?.writable ? subject.terminalId : null,
    harness: session ? resolveProfileForSession(session, sessionAgentOf(agent))?.app ?? null : null,
  };
}

interface NamedCause {
  cause: 'screen' | 'asks' | 'no-input-box' | 'messages-held';
  since: number;
  /** Whole sentences, but for an ask's, which ends in the agent's own words and so takes no full stop. */
  why: string;
  action: string;
}

/**
 * What a person does at a prompt the agent reported. Tower has not read that prompt, so this says what
 * it knows and names no key (Issue #2286's rule).
 */
const ASK_ACTION =
  'read the prompt in its terminal and answer it there. Tower has only the agent\'s report of it, so it cannot ' +
  'say what a key does there.';

function stateWords(agent: JudgedAgent, session: PtySession | null | undefined, cause: StateCause): NamedCause {
  if (cause.cause === 'asks') {
    return { cause: 'asks', since: cause.since, why: describeNeedsInput(cause.needsInput), action: ASK_ACTION };
  }
  if (cause.screen === NO_INPUT_BOX_SCREEN) {
    // The verdict this cause stands for; which one of the two it was changes no words.
    const old = predatesOutputFixFor(agent.scope, agent.name, 'no-composer-marker', session);
    const { found, action } = old ? OLD_SESSION_PROCESS : NO_INPUT_BOX;
    return { cause: 'no-input-box', since: cause.since, why: `${found}.`, action: `${action}.` };
  }
  return { cause: 'screen', since: cause.since, why: `${recognisedScreenWords(cause.screen)}.`, action: screenAction(cause.screen) };
}

/** What a person does at a screen Tower recognises, and what its keys do there. */
function screenAction(screen: string): string {
  return `answer it in its terminal. ${recognisedScreenChoices(screen)}.`;
}

/** `messages-held`: mail held past the reporting time, in a way Tower words as stuck. */
function heldWords(agent: JudgedAgent, held: StarvingAgent | null, now: number): NamedCause | null {
  // The Machine Manager's senders are told of its held mail, in words that do not call it stuck.
  if (held === null || agent.scope === null || agent.kind === 'machine-manager') return null;
  if (!getMailboxDrainer().isPastReporting(held.stuckSince, now, held.detail)) return null;
  const hold = holdFactsFor(agent.scope, agent.name, held.reason, held.detail);
  if (!isStuckHold(hold)) return null;
  const named = { cause: 'messages-held', since: held.stuckSince } as const;
  const screen = recognisedScreenWords(held.detail);
  if (screen !== null) return { ...named, why: `its messages are held: it is ${screen}.`, action: screenAction(held.detail!) };
  if (agent.kind === 'shell' && held.reason === 'no-profile') {
    // A shell runs no agent, so the remedy for an agent's hold (which harness it starts) is not its.
    return { ...named, why: `its messages are held. ${noProfileHold(null)}.`, action: "'afx inbox' lists them, to read or dismiss." };
  }
  const { why, action } = holdWords(hold);
  // Some explanations end at the words that join them to the remedy in a notice, not at a full stop.
  return { ...named, why: `its messages are held. ${why.replace(/\.?$/, '.')}`, action };
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
