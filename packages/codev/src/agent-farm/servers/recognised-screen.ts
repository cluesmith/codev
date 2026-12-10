/**
 * The screen only a person answers that a live agent shows now (Issue #2146): a Claude Code
 * first-run screen or dialog, read off the session's screen mirror. Three readers use it: the
 * served agent state (an agent at one is `needs-input` on every surface, whatever it last
 * reported), Tower's refusal to write keys into one (`afx interrupt`, `afx send --interrupt`), and
 * the held-mail notice, which says who else shows the same dialog.
 *
 * The answer is always the render gate's own verdict: a screen is named only when the gate reads
 * it as not clean and names it, so this can never call a clean empty prompt a dialog. The text is
 * checked first, so the agent's profile (which may read its launch script) is resolved only when a
 * dialog is on screen.
 */

import type { ServedAgentState } from '@cluesmith/codev-types';
import {
  isRecognisedScreen,
  recognisedScreenKeys,
  recognisedScreenWords,
  type RecognisedScreenDetail,
} from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../terminal/pty-session.js';
import type { ScreenView } from '../../terminal/session-screen.js';
import { classifyBuffer, recognisedScreenDetail } from './render-gate.js';
import { resolveAgentProfile } from './gate-profiles.js';
import { sessionProfileSources, type SessionAgent } from './agent-profile.js';

/** The only harness whose screens are recognized (`first-run-screens.ts`). */
const CLAUDE_APP = 'claude';

/** What these readers need of a live session: its identity and its screen mirror. */
export type ScreenSession = Pick<PtySession, 'command' | 'launchArgs' | 'cwd' | 'gateScreen'>;

function detailOn(view: ScreenView, session: ScreenSession, agent: SessionAgent | undefined): RecognisedScreenDetail | null {
  if (recognisedScreenDetail(view.term, view.rows, CLAUDE_APP) === null) return null;
  const profile = resolveAgentProfile(sessionProfileSources(session, agent));
  if (profile?.app !== CLAUDE_APP) return null;
  const verdict = classifyBuffer(view.term, view.cols, view.rows, profile);
  return !verdict.clean && isRecognisedScreen(verdict.detail) ? verdict.detail : null;
}

/** The screen `session` shows, from its mirror as parsed so far; null when none, or while output is unparsed. */
export function peekRecognisedScreen(session: ScreenSession, agent?: SessionAgent): RecognisedScreenDetail | null {
  const view = session.gateScreen?.peek();
  return view ? detailOn(view, session, agent) : null;
}

/** The screen `session` shows once every byte it has written is parsed: for a decision to write keys. */
export async function readRecognisedScreen(session: ScreenSession, agent?: SessionAgent): Promise<RecognisedScreenDetail | null> {
  const screen = session.gateScreen;
  return screen ? detailOn(await screen.read(), session, agent) : null;
}

/**
 * The served state of an agent whose screen shows `detail`: `needs-input`, with the screen's words
 * as a `dialog` detail. Unchanged when it shows none, and for a dead agent, whose last screen
 * outlives it.
 */
export function withRecognisedScreen(
  served: ServedAgentState | null,
  detail: RecognisedScreenDetail | null,
  now: number = Date.now(),
): ServedAgentState | null {
  if (detail === null || served?.state === 'dead') return served;
  return {
    state: 'needs-input',
    since: served?.since ?? new Date(now).toISOString(),
    source: 'tower',
    alive: served?.alive ?? null,
    activity: served?.activity ?? null,
    activityAt: served?.activityAt ?? null,
    backgroundWork: served?.backgroundWork ?? false,
    needsInput: { kind: 'dialog', summary: recognisedScreenWords(detail) ?? undefined },
  };
}

/**
 * Why Tower did not write `keys` into `agent`'s terminal, which shows `detail` (Issue #2146): what
 * the screen is, what a key would do there, what to do instead, and, last, how to force it. A
 * refused `afx send --interrupt` also says its message can wait instead (`withMessage`).
 */
export function keysRefusedMessage(agent: string, detail: RecognisedScreenDetail, keys: string, withMessage = false): string {
  const waits = withMessage ? 'Sent without --interrupt, the message waits and is delivered once they have. ' : '';
  return (
    `Not sent: '${agent}' is ${recognisedScreenWords(detail)}. ${recognisedScreenKeys(detail)} ` +
    `Instead, open its terminal (the Tower dashboard, or 'afx attach') and let the person answer it there. ${waits}` +
    `To send ${keys} anyway, repeat with --force.`
  );
}

/** A live terminal, with the workspace and agent it belongs to when it is one of a workspace's agents. */
export interface ScreenPeer {
  terminalId: string;
  workspacePath: string | null;
  agent: string | null;
  session: ScreenSession;
  /** Who the session is, when known, so its app is identified as its own reads identify it. */
  sessionAgent?: SessionAgent;
}

/** Who else shows a screen: agents of the same workspace by name, and how many terminals elsewhere on the machine. */
export interface OthersAtScreen {
  sameWorkspace: string[];
  elsewhere: number;
}

/**
 * The other terminals showing `detail` now, as the held-mail notice reports them: the agents of
 * `workspacePath` by name, and only a count for the rest of the machine, because a workspace never
 * sees another's sessions. `self` (a terminal id) is left out. `workspacePath` and each peer's are
 * compared as given, so the caller passes them in one spelling: the terminal registry's keys.
 */
export function othersAtScreen(
  detail: RecognisedScreenDetail,
  peers: Iterable<ScreenPeer>,
  workspacePath: string,
  self: string | null,
): OthersAtScreen {
  const names: string[] = [];
  let elsewhere = 0;
  for (const peer of peers) {
    if (peer.terminalId === self) continue;
    if (peekRecognisedScreen(peer.session, peer.sessionAgent) !== detail) continue;
    if (peer.workspacePath === workspacePath && peer.agent !== null) {
      names.push(peer.agent);
    } else {
      elsewhere++;
    }
  }
  return { sameWorkspace: names.sort(), elsewhere };
}
