/**
 * What an interrupt writes besides its key, and where: the Enter after `afx interrupt`'s Esc (Issue
 * #2290), and the Ctrl+C, the message and its Enter of `afx send --interrupt` (Issue #2300).
 *
 * `afx interrupt` writes Esc, then Enter: once the Esc has ended the turn, the Enter lets through what
 * was queued in the input box (Spec 1273). The Enter used to follow 50 ms later whatever was on screen.
 * On Claude Code 2.1.346's `/config` the Esc only leaves the panel's search field, so that Enter would
 * land on the first setting of the list. `afx send --interrupt` wrote its message 100 ms after the Ctrl+C
 * the same way. So both are written only on a screen Tower reads an input box on, looked at after the
 * first key, and in the same synchronous step as that look.
 *
 * "Reads an input box" is, on Claude Code, the conversation view's own reading (`readBox`), which knows
 * its panels, dialogs and asks. On another app it is the render gate's verdict of an empty one, or a box
 * holding text with the shown cursor in it. An app with no profile has no box Tower can read, and gets
 * no Enter after an Esc.
 *
 * Nor is it written once anything else was put in after the first key, typed or by another writer: the
 * box would hold that draft. The Esc and its Enter are two holds of the terminal's submit lock, so the
 * second is queued, and the input counted, in the step that writes the Esc: the lock is never free between
 * them (a mail delivery, which declines a lock that is taken, stays out), and what a writer already queued
 * behind the Esc puts in is seen in the count.
 *
 * A Ctrl+C that stops the app's work and then leaves the message unwritten is worse than no interrupt. So
 * `afx send --interrupt` looks BEFORE its Ctrl+C too, and sends nothing unless it sees the box it will
 * write on, or an ask's dialog, which the Ctrl+C declines. An app with no profile cannot be looked at:
 * it is written to only when the sender chose to write without looking. Both looks, the Ctrl+C and the
 * message are ONE hold of the lock: a second interrupt's Ctrl+C straight after the first one's would make
 * an idle Claude Code exit.
 */

import { isRecognisedScreen, recognisedScreenWords, type RecognisedScreenDetail } from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../terminal/pty-session.js';
import { BOX_LOOK_INTERVAL_MS, BOX_LOOK_MS, cursorInBox, readBox, realBoxClock, type BoxClock } from './conversation/input/composer.js';
import { CLAUDE_PROFILE } from './gate-profiles.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from './mailbox-delivery.js';
import { writeMessageToSession, writeStrategyForApp } from './message-write.js';
import { classifyBuffer, isLocated, locateComposerRegion, type GateProfile } from './render-gate.js';
import { LINE_LOCK_WAIT_MS, holdSessionToRead } from './session-submit.js';

export type EnterSession = Pick<PtySession, 'gateScreen' | 'lastInputAt' | 'inputSeq' | 'write'>;

/**
 * What was there instead of an input box: a screen only a person answers (its gate detail), an ask's
 * dialog (`ask`), any other screen with no box (`no-box`: a panel, a menu), one that could not be read in
 * time (`unread`), an app with no profile (`no-profile`), or input put in since the first key (`input`).
 */
export type NoInputBox = RecognisedScreenDetail | 'ask' | 'no-box' | 'unread' | 'no-profile' | 'input';

/** What is on screen instead of the app's input box, or null when it is there: every byte parsed and the last input settled. */
function insteadOfInputBox(session: EnterSession, profile: GateProfile, now: number): NoInputBox | null {
  if (profile === CLAUDE_PROFILE) {
    const reading = readBox(session, now);
    if (!reading.settled) return 'unread';
    if (reading.box !== 'none') return null;
    return reading.screen ?? (reading.ask ? 'ask' : 'no-box');
  }
  const view = session.gateScreen?.peek() ?? null;
  if (view === null || !(now - session.lastInputAt >= INPUT_SETTLE_BEFORE_WRITE_MS)) return 'unread';
  const verdict = classifyBuffer(view.term, view.cols, view.rows, profile);
  if (verdict.clean) return null;
  if (verdict.detail !== 'user-text' || session.gateScreen?.cursorHidden !== false) return 'no-box';
  const box = locateComposerRegion(view.term, view.rows, profile);
  return isLocated(box) && cursorInBox(box) ? null : 'no-box';
}

/**
 * Look every {@link BOX_LOOK_INTERVAL_MS} for {@link BOX_LOOK_MS}, under the terminal's submit lock,
 * which the caller holds, until `stopper` finds nothing in the way, and call `act` in the same synchronous
 * step. Otherwise: what was in the way at the last look; at once for `input`, which does not go away.
 */
async function onceClear<T>(
  stopper: () => NoInputBox | null,
  act: () => T,
  clock: BoxClock,
): Promise<{ clear: true; value: T } | { clear: false; saw: NoInputBox }> {
  const until = clock.now() + BOX_LOOK_MS;
  for (;;) {
    const saw = stopper();
    if (saw === null) return { clear: true, value: act() };
    const left = until - clock.now();
    if (saw === 'input' || left <= 0) return { clear: false, saw };
    await clock.sleep(Math.min(BOX_LOOK_INTERVAL_MS, left));
  }
}

/** What stops a write on the input box after a first key, `inputSince` being the input count right after that key. */
function stopperAfterKey(session: EnterSession, profile: GateProfile, inputSince: number, clock: BoxClock): () => NoInputBox | null {
  return () => (session.inputSeq === inputSince ? insteadOfInputBox(session, profile, clock.now()) : 'input');
}

/**
 * Write the Enter that follows an interrupt's Esc, once the screen shows the app's input box: looked
 * for during {@link BOX_LOOK_MS} under the terminal's submit lock. Call it in the step that writes the Esc,
 * while that holds the lock. False when none was seen, something else was put in, the lock was not free in
 * {@link LINE_LOCK_WAIT_MS}, or the terminal took no bytes: no Enter was written.
 */
export async function enterAfterEscape(
  terminalId: string,
  session: EnterSession,
  profile: GateProfile | null,
  clock: BoxClock = realBoxClock,
): Promise<boolean> {
  if (profile === null) return false;
  const inputAfterEsc = session.inputSeq;
  const held = await holdSessionToRead(terminalId, 'operator', async () => {
    const look = await onceClear(stopperAfterKey(session, profile, inputAfterEsc, clock), () => session.write('\r'), clock);
    return look.clear && look.value;
  }, { waitMs: LINE_LOCK_WAIT_MS, clock });
  return held.status === 'held' && held.value;
}

/**
 * What stops an interrupt's Ctrl+C on the screen as it is, or null: an input box is there, or an ask's
 * dialog, which the Ctrl+C declines. A key pressed a moment ago does not: only the Ctrl+C goes on this look.
 */
function ctrlCStopper(session: EnterSession, profile: GateProfile): NoInputBox | null {
  const saw = insteadOfInputBox(session, profile, Infinity);
  return saw === 'ask' ? null : saw;
}

/**
 * Whether a Ctrl+C whose message waits in the inbox (`afx send --interrupt --delay`) would leave that
 * message unwritten for sure: Tower has no profile for the app, or sees a screen with no input box. A
 * screen only a person answers is the caller's check (`lockedScreen`), which it makes first.
 */
export function ctrlCWouldStrandMail(session: EnterSession, profile: GateProfile | null): 'no-profile' | 'no-box' | null {
  if (profile === null) return 'no-profile';
  return ctrlCStopper(session, profile) === 'no-box' ? 'no-box' : null;
}

/**
 * Why an interrupt's message was not written: no input box to write it on after the Ctrl+C, or the
 * terminal stopped taking bytes: at the Ctrl+C, so nothing went (`no-ctrl-c`), or at the message, part of
 * which may have gone in (`dropped`).
 */
export type NotWritten = NoInputBox | 'no-ctrl-c' | 'dropped';

/** What an interrupt came to. `refused`: Tower wrote nothing, by its look. `held`: the message waits in the inbox. */
export type InterruptOutcome =
  | { status: 'written' }
  | { status: 'refused'; saw: NoInputBox }
  | { status: 'held'; saw: NotWritten };

export interface InterruptWrite {
  /** Writes the Ctrl+C: false when the terminal did not take it. */
  ctrlC: () => boolean;
  message: string;
  noEnter: boolean;
  /** The sender's choice, for an app with no profile only: write without looking. */
  withoutLooking: boolean;
}

/** From the Ctrl+C to the message when nothing is looked at between them. */
const UNSEEN_MESSAGE_DELAY_MS = 100;

/**
 * Write an interrupt: its Ctrl+C, then its message and Enter, each only on a screen that has been looked
 * at (see the header). Run it inside one hold of the terminal's submit lock, held until it settles.
 */
export async function writeInterrupt(
  session: EnterSession,
  profile: GateProfile | null,
  { ctrlC, message, noEnter, withoutLooking }: InterruptWrite,
  clock: BoxClock = realBoxClock,
): Promise<InterruptOutcome> {
  let dropped = false;
  const tracked = {
    write: (data: string): boolean => {
      const took = session.write(data);
      if (!took) dropped = true;
      return took;
    },
  };
  // Issue #1567: the write strategy of the recipient's app, as the gated path uses.
  const writeMessage = (delay: number): number => writeMessageToSession(tracked, message, noEnter, delay, writeStrategyForApp(profile?.app));

  let doneIn: number;
  if (profile === null) {
    if (!withoutLooking) return { status: 'refused', saw: 'no-profile' };
    if (!ctrlC()) return { status: 'held', saw: 'no-ctrl-c' };
    doneIn = writeMessage(UNSEEN_MESSAGE_DELAY_MS);
  } else {
    const before = await onceClear(() => ctrlCStopper(session, profile), () => ({ took: ctrlC(), inputSince: session.inputSeq }), clock);
    if (!before.clear) return { status: 'refused', saw: before.saw };
    if (!before.value.took) return { status: 'held', saw: 'no-ctrl-c' };
    const after = await onceClear(stopperAfterKey(session, profile, before.value.inputSince, clock), () => writeMessage(0), clock);
    if (!after.clear) return { status: 'held', saw: after.saw };
    doneIn = after.value;
  }
  await clock.sleep(doneIn); // the last of it, scheduled before this sleep, goes out first
  return dropped ? { status: 'held', saw: 'dropped' } : { status: 'written' };
}

/** Why Tower sent nothing at all of an interrupt to `agent`, and what the sender can do instead. */
export function interruptRefusedNote(agent: string, saw: 'no-box' | 'no-profile'): string {
  if (saw === 'no-profile') {
    return (
      `Not sent, not even the Ctrl+C: Tower cannot read the screen of the app running in '${agent}' (it reads Claude ` +
      'Code, codex and agy), so it cannot see whether an input box is there to write the message in. To write without ' +
      'looking, repeat with --force: the Ctrl+C, the message and Enter then go to whatever is on that screen, a dialog included.'
    );
  }
  return (
    `Not sent, not even the Ctrl+C: Tower sees no input box on '${agent}''s screen. A panel or menu is probably open there ` +
    '(or the app has ended), and the message and its Enter would go into that. Look at its terminal (the Tower dashboard, ' +
    "or 'afx attach'). Sent without --interrupt, the message waits and is delivered once the input box is back. " +
    '--force does not override this.'
  );
}

/** What was there instead of an input box, for {@link notWrittenNote}; a recognised screen has its own words. */
const INSTEAD: Record<Exclude<NoInputBox, RecognisedScreenDetail>, string> = {
  ask: 'it is still at a permission prompt or a question',
  'no-box': 'its screen then showed no input box, so a panel or menu is probably open there',
  unread: 'Tower could not read its screen after that',
  'no-profile': 'Tower cannot read the screen of the app running there',
  input: 'something else was typed there after it',
};

/** Tells the sender of an interrupt to `agent` why its message was not written after the Ctrl+C, and that it waits. */
export function notWrittenNote(agent: string, saw: NotWritten): string {
  if (saw === 'no-ctrl-c') return `'${agent}''s terminal did not take the Ctrl+C, so nothing was sent. The message waits in the inbox.`;
  if (saw === 'dropped') {
    return `'${agent}''s terminal stopped taking input during the interrupt, so the message may not have arrived whole. It waits in the inbox.`;
  }
  const why = isRecognisedScreen(saw) ? `it is now ${recognisedScreenWords(saw)}` : INSTEAD[saw];
  return `The Ctrl+C was sent to '${agent}', but not the message: ${why}. The message waits in the inbox.`;
}
