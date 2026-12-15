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
  dialogGateDetail,
  isRecognisedScreen,
  NO_INPUT_BOX_SCREEN,
  NO_INPUT_BOX_SUMMARY,
  recognisedScreenKeys,
  recognisedScreenWords,
  type Dialog,
  type RecognisedScreenDetail,
} from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../terminal/pty-session.js';
import type { ScreenView } from '../../terminal/session-screen.js';
import type { AccountConfirmReading, AccountDialogReading } from './first-run-screens.js';
import { classifyBuffer, readAccountConfirmOn, readAccountDialogOn, recognisedScreenDetail } from './render-gate.js';
import { resolveAgentProfile } from './gate-profiles.js';
import { sessionProfileSources, type SessionAgent } from './agent-profile.js';
import { submitToSession, type LockedWrite, type SubmitOptions } from './session-submit.js';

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
 * The screen `session` shows, read synchronously inside a terminal's submission lock, right before
 * keys are written there: a recognised screen, `clear`, or `unread` while output is still being
 * parsed, which is never taken for clear (a dialog may be in those bytes). A session with no mirror
 * has nothing to read and is `clear`.
 */
export function lockedScreen(session: ScreenSession, agent?: SessionAgent): RecognisedScreenDetail | 'clear' | 'unread' {
  const screen = session.gateScreen;
  if (!screen) return 'clear';
  const view = screen.peek();
  if (!view) return 'unread';
  return detailOn(view, session, agent) ?? 'clear';
}

/**
 * The account dialog `session` shows (Spec 2320), read as {@link lockedScreen} reads and from one look:
 * the gate must name it on the same frame the strict reading is of. `none` for any other screen, and for
 * a session with no mirror, where there is no dialog to answer.
 */
export function lockedAccountDialog(session: ScreenSession, agent?: SessionAgent): AccountDialogReading | 'none' | 'unread' {
  return lockedReading(session, agent, 'account', readAccountDialogOn);
}

/**
 * Claude Code's confirming screen after the account dialog (Issue #2382), read as {@link lockedAccountDialog} reads
 * the dialog: the gate names it a dialog of no known kind on the same frame.
 */
export function lockedAccountConfirm(session: ScreenSession, agent?: SessionAgent): AccountConfirmReading | 'none' | 'unread' {
  return lockedReading(session, agent, 'choice', readAccountConfirmOn);
}

function lockedReading<T>(
  session: ScreenSession,
  agent: SessionAgent | undefined,
  dialog: Dialog,
  read: (term: ScreenView['term'], rows: number, app: string) => T | null,
): T | 'none' | 'unread' {
  const screen = session.gateScreen;
  if (!screen) return 'none';
  const view = screen.peek();
  if (!view) return 'unread';
  if (detailOn(view, session, agent) !== dialogGateDetail(dialog)) return 'none';
  return read(view.term, view.rows, CLAUDE_APP) ?? 'none';
}

/** How many times a key write flushes the screen and takes the lock again while the screen stays unread. */
const SCREEN_READ_ATTEMPTS = 3;

/**
 * Write keys into `session` under its terminal's submission lock only when a read of its screen
 * inside that same lock is clear (Issue #2146): a dialog drawn while the write waited behind
 * another submission stops it too. Each attempt flushes the mirror first, so an uncontended lock
 * reads a whole frame (output is fed on the PTY's data callbacks, never between the flush and the
 * locked write); output that arrived during a contended wait makes it unread, and the write tries
 * again. Returns what stopped it, or null once written; `bypassed` is whether the write that ran
 * gave up waiting for the lock (`options.waitCeilingMs`).
 */
export async function submitUnlessRecognisedScreen(
  terminalId: string,
  session: ScreenSession,
  agent: SessionAgent | undefined,
  write: LockedWrite,
  options: Omit<SubmitOptions, 'wroteBytes'> = {},
): Promise<{ refused: RecognisedScreenDetail | 'unread' | null; bypassed: boolean }> {
  for (let attempt = 0; attempt < SCREEN_READ_ATTEMPTS; attempt++) {
    await session.gateScreen?.read();
    let found = 'unread' as RecognisedScreenDetail | 'clear' | 'unread';
    let bypassed = false;
    await submitToSession(
      terminalId,
      (bytesGo) => {
        found = lockedScreen(session, agent);
        return found === 'clear' ? write(bytesGo) : 0;
      },
      undefined,
      {
        ...options,
        onCeilingExpired: (waitedMs) => {
          bypassed = true;
          options.onCeilingExpired?.(waitedMs);
        },
        wroteBytes: () => found === 'clear',
      },
    );
    if (found === 'clear') return { refused: null, bypassed };
    if (found !== 'unread') return { refused: found, bypassed: false };
  }
  return { refused: 'unread', bypassed: false };
}

/**
 * A screen an agent is served as waiting at: one only a person answers, or (Issue #2214) one Tower
 * has found no input box on for a while, which a person looks at. Both are served as a `dialog`, so
 * for a builder at a porch gate both come before the gate where one state is shown (Issue #2146):
 * the gate's answer reaches the builder as a message, and no message does until then.
 */
export type ServedScreen = RecognisedScreenDetail | typeof NO_INPUT_BOX_SCREEN;

/**
 * Issue #2310: whether an agent's report says what it asks (a permission or a question), so that its own words
 * stand over "no input box found": a prompt is what hides the box. An ask of kind `other`, or one with no detail
 * (Claude Code's permission notification carries none), says only "needs input", and the missing box says more.
 * The one rule for the served state here and the stuck judgment's order of causes (`stuck.ts`, Spec 2294).
 */
export function saysWhatItAsks(served: ServedAgentState | null | undefined): boolean {
  const ask = served?.state === 'needs-input' ? served.needsInput : undefined;
  return ask !== undefined && ask.kind !== 'other';
}

/**
 * The served state of an agent whose screen shows `detail`: `needs-input`, with the screen's words
 * as a `dialog` detail, since `drawnAt`: when the screen was drawn, as the judgment remembers it
 * (Spec 2294, `stuck.ts`), or now when unknown. Unchanged when it shows none, and for a dead agent,
 * whose last screen outlives it.
 */
export function withRecognisedScreen(
  served: ServedAgentState | null,
  detail: ServedScreen | null,
  drawnAt: number = Date.now(),
): ServedAgentState | null {
  if (detail === null || served?.state === 'dead') return served;
  // Issue #2310: an agent that says what it asks keeps its own words. A prompt is what hides the input box.
  if (detail === NO_INPUT_BOX_SCREEN && saysWhatItAsks(served)) return served;
  const summary = detail === NO_INPUT_BOX_SCREEN ? NO_INPUT_BOX_SUMMARY : recognisedScreenWords(detail);
  return {
    state: 'needs-input',
    since: new Date(Number.isFinite(drawnAt) ? drawnAt : Date.now()).toISOString(),
    source: 'tower',
    alive: served?.alive ?? null,
    activity: served?.activity ?? null,
    activityAt: served?.activityAt ?? null,
    backgroundWork: served?.backgroundWork ?? false,
    // Issue #2191: `screen` is the id a read from another Tower carries in place of the words.
    needsInput: { kind: 'dialog', summary: summary ?? undefined, screen: detail },
  };
}

/**
 * Why Tower did not write `keys` into `agent`'s terminal, which shows `detail` (Issue #2146): what
 * the screen is, what a key would do there, what to do instead, and, last, how to force it. A
 * refused `afx send --interrupt` says its message can wait instead (`withMessage`), and that
 * `--force` does not override the refusal (Issue #2300). For a screen that never stayed still long
 * enough to read (`unread`), it says so.
 */
export function keysRefusedMessage(agent: string, detail: RecognisedScreenDetail | 'unread', keys: string, withMessage = false): string {
  if (detail === 'unread') {
    return (
      `Not sent: '${agent}''s screen kept changing, so Tower could not read it to check for a dialog only a ` +
      `person answers (where ${keys} would answer it for them). Try again in a moment. ` +
      (withMessage ? '--force does not override this.' : `To send ${keys} without that check, repeat with --force.`)
    );
  }
  const last = withMessage
    ? 'Sent without --interrupt, the message waits and is delivered once they have. --force does not override this.'
    : `To send ${keys} anyway, repeat with --force.`;
  return (
    `Not sent: '${agent}' is ${recognisedScreenWords(detail)}. ${recognisedScreenKeys(detail)} ` +
    `Instead, open its terminal (the Tower dashboard, or 'afx attach') and let the person answer it there. ${last}`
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
