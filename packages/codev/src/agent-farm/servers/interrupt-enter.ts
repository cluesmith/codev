/**
 * What an interrupt writes besides its key, and where: the Enter after `afx interrupt`'s Esc (Issue
 * #2290), and the key, the message and its Enter of `afx send --interrupt` (Issue #2300).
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
 * An interrupt that stops the app's work and then leaves the message unwritten is worse than none. So
 * `afx send --interrupt` looks BEFORE its key too, and the look chooses it: Ctrl+C on an input box; Esc on
 * an ask's dialog, which the Esc declines. One Ctrl+C does not (recorded on Claude Code 2.1.347: it shows
 * "ctrl+c again to cancel" for 800 ms and the dialog stays), and a second could end an idle Claude Code.
 * The screen alone does not say it is an ask: a panel can end in a question's very footer ("enter to select ·
 * esc to cancel"), and reads as one. So the Esc also needs Claude Code's own report that it waits on one (`askReported`);
 * without it such a screen counts as a panel.
 * On any other screen nothing is sent. An app with no profile cannot be looked at: it is written to only
 * when the sender chose to write without looking. Both looks, the key and the message are ONE hold of the
 * lock: a second interrupt's Ctrl+C straight after the first one's would make an idle Claude Code exit.
 *
 * Claude Code's Ctrl+C clears the box; Esc does not. So after an Esc the message goes only onto an EMPTY box: on
 * a draft left there from before the ask, its Enter would send both. On any other app the message goes only onto
 * an EMPTY box after the Ctrl+C too (Issue #2427): a box Tower reads holding text, with the cursor in it, was
 * counted as there, so the message went in after whatever the Ctrl+C left on the line and its Enter sent both,
 * or, if that Enter was taken as a newline, left both there. `--force` does not change this: it writes without
 * looking only to an app Tower has no profile for.
 */

import { isRecognisedScreen, recognisedScreenWords, type RecognisedScreenDetail } from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../terminal/pty-session.js';
import { BOX_LOOK_INTERVAL_MS, BOX_LOOK_MS, boxSession, readBox, realBoxClock, type BoxClock } from './conversation/input/composer.js';
import { CLAUDE_INPUT } from './conversation/input/profiles.js';
import { CLAUDE_PROFILE } from './gate-profiles.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from './mailbox-delivery.js';
import { writeMessageToSession, writeStrategyForApp, type PacedWrite } from './message-write.js';
import { classifyBuffer, cursorInBox, isLocated, locateComposerRegion, type GateProfile } from './render-gate.js';
import { LINE_LOCK_WAIT_MS, holdSessionToRead } from './session-submit.js';

export type EnterSession = Pick<PtySession, 'gateScreen' | 'lastInputAt' | 'lastResizeAt' | 'inputSeq' | 'write'>;

/**
 * What was there instead of an input box: a screen only a person answers (its gate detail), an ask's
 * dialog (`ask`), any other screen with no box (`no-box`: a panel, a menu), one that could not be read in
 * time (`unread`), an app with no profile (`no-profile`), input put in since the first key (`input`), or,
 * where only an empty box will do, a box holding text (`draft`).
 */
export type NoInputBox = RecognisedScreenDetail | 'ask' | 'no-box' | 'unread' | 'no-profile' | 'input' | 'draft';

/** What is on screen instead of the app's input box, or null when it is there: every byte parsed and the last input settled. */
function insteadOfInputBox(session: EnterSession, profile: GateProfile, now: number): NoInputBox | null {
  if (profile === CLAUDE_PROFILE) {
    const reading = readBox(boxSession(session, CLAUDE_INPUT), now);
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

/** The first key of `afx send --interrupt`: which one is decided by what is on the screen. */
export type InterruptKey = 'ctrl-c' | 'esc';

/** The bytes of each {@link InterruptKey}. */
export const INTERRUPT_KEY_BYTES: Record<InterruptKey, string> = { 'ctrl-c': '\x03', esc: '\x1b' };

/** Whether the app has itself reported that it waits on a permission or a question, and nothing since. */
export type AskReported = () => boolean;

/**
 * The key an interrupt writes on the screen as it is: Esc on an ask's dialog the app has reported, Ctrl+C
 * on an input box; else what is there instead. A key pressed a moment ago stops neither: only the one key
 * goes on this look.
 */
function interruptKeyNow(session: EnterSession, profile: GateProfile, askReported: AskReported): { key: InterruptKey } | { saw: NoInputBox } {
  const saw = insteadOfInputBox(session, profile, Infinity);
  if (saw === 'ask') return askReported() ? { key: 'esc' } : { saw: 'no-box' };
  return saw === null ? { key: 'ctrl-c' } : { saw };
}

export interface InterruptKeyWrite {
  /** Writes the first key: false when the terminal did not take it. */
  firstKey: (key: InterruptKey) => boolean;
  askReported: AskReported;
}

/**
 * Look for a screen an interrupt has a key for, and write that key in the same synchronous step; with the
 * input count right after it, which the look for the message starts from. Nothing is written otherwise.
 */
async function writeFirstKey(
  session: EnterSession,
  profile: GateProfile,
  { firstKey, askReported }: InterruptKeyWrite,
  clock: BoxClock,
): Promise<{ key: InterruptKey; took: boolean; inputSince: number } | { saw: NoInputBox }> {
  let key: InterruptKey = 'ctrl-c';
  const look = await onceClear(() => {
    const now = interruptKeyNow(session, profile, askReported);
    if ('saw' in now) return now.saw;
    key = now.key;
    return null;
  }, () => ({ key, took: firstKey(key), inputSince: session.inputSeq }), clock);
  return look.clear ? look.value : { saw: look.saw };
}

/**
 * Write the key alone of an interrupt whose message waits in the inbox (`afx send --interrupt --delay`),
 * by the same look; or say why none was: it would leave that message unwritten, Tower having no profile for
 * the app or seeing no input box and no reported ask. Run it inside one hold of the terminal's submit lock.
 */
export async function writeDelayedInterruptKey(
  session: EnterSession,
  profile: GateProfile | null,
  how: InterruptKeyWrite,
  clock: BoxClock = realBoxClock,
): Promise<{ key: InterruptKey; took: boolean } | { saw: NoInputBox }> {
  return profile === null ? { saw: 'no-profile' } : writeFirstKey(session, profile, how, clock);
}

/**
 * Why an interrupt's message was not written: no input box to write it on after the first key, or the
 * terminal stopped taking bytes: at that key, so nothing went (`no-key`), or at the message, part of which
 * may have gone in (`dropped`).
 */
export type NotWritten = NoInputBox | 'no-key' | 'dropped';

/** What an interrupt came to. `refused`: Tower wrote nothing, by its look. `held`: the message waits in the inbox. */
export type InterruptOutcome =
  | { status: 'written' }
  | { status: 'refused'; saw: NoInputBox }
  | { status: 'held'; key: InterruptKey; saw: NotWritten };

export interface InterruptWrite extends InterruptKeyWrite {
  message: string;
  noEnter: boolean;
  /** The sender's choice, for an app with no profile only: write without looking. */
  withoutLooking: boolean;
}

/** Whether Claude Code's input box, read to be there, holds text. Only Claude Code's asks are read, so only its box follows an Esc. */
function claudeBoxHoldsText(session: EnterSession, now: number): boolean {
  const reading = readBox(boxSession(session, CLAUDE_INPUT), now);
  return reading.settled && reading.box === 'text';
}

/**
 * Whether the input box, read to be there after an interrupt's first key, holds text the message's Enter
 * would send with it. Claude Code's box can keep text only after an Esc, its Ctrl+C clearing it, so only then
 * is it read. On any other app the key was a Ctrl+C, and only an empty box takes the message (Issue #2427):
 * there, {@link insteadOfInputBox} lets a box holding text with the cursor in it count as there, which chooses
 * the key, and this is what keeps the message off it.
 */
function boxHoldsTextAfterKey(session: EnterSession, profile: GateProfile, key: InterruptKey, now: number): boolean {
  if (profile === CLAUDE_PROFILE) return key === 'esc' && claudeBoxHoldsText(session, now);
  const view = session.gateScreen?.peek() ?? null;
  return view !== null && classifyBuffer(view.term, view.cols, view.rows, profile).detail === 'user-text';
}

/** From the first key to the message when nothing is looked at between them. */
const UNSEEN_MESSAGE_DELAY_MS = 100;

/**
 * Write an interrupt: its first key, then its message and Enter, each only on a screen that has been looked
 * at (see the header). Run it inside one hold of the terminal's submit lock, held until it settles.
 */
export async function writeInterrupt(
  session: EnterSession,
  profile: GateProfile | null,
  { firstKey, askReported, message, noEnter, withoutLooking }: InterruptWrite,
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
  const writeMessage = (delay: number): PacedWrite => writeMessageToSession(tracked, message, noEnter, delay, writeStrategyForApp(profile?.app));

  let key: InterruptKey = 'ctrl-c';
  let written: PacedWrite;
  if (profile === null) {
    if (!withoutLooking) return { status: 'refused', saw: 'no-profile' };
    if (!firstKey(key)) return { status: 'held', key, saw: 'no-key' };
    written = writeMessage(UNSEEN_MESSAGE_DELAY_MS);
  } else {
    const first = await writeFirstKey(session, profile, { firstKey, askReported }, clock);
    if ('saw' in first) return { status: 'refused', saw: first.saw };
    key = first.key;
    if (!first.took) return { status: 'held', key, saw: 'no-key' };
    const noBox = stopperAfterKey(session, profile, first.inputSince, clock);
    const inTheWay = (): NoInputBox | null => noBox() ?? (boxHoldsTextAfterKey(session, profile, key, clock.now()) ? 'draft' : null);
    const after = await onceClear(inTheWay, () => writeMessage(0), clock);
    if (!after.clear) return { status: 'held', key, saw: after.saw };
    written = after.value;
  }
  // Until the last of it has really been written (Issue #2424): on a held-up event loop it goes out later than
  // planned, and this holds the terminal's lock until then. A write the terminal drops ends it at once.
  await written.done;
  return dropped ? { status: 'held', key, saw: 'dropped' } : { status: 'written' };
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
    '(or the app has ended, or draws its input box in a way Tower does not know), and the message and its Enter would go into that. Look at its terminal (the Tower dashboard, ' +
    "or 'afx attach'). Sent without --interrupt, the message waits and is delivered once the input box is back. " +
    '--force does not override this.'
  );
}

/** What was there instead of an input box, for {@link notWrittenNote}; a recognised screen has its own words. */
const INSTEAD: Record<Exclude<NoInputBox, RecognisedScreenDetail>, string> = {
  ask: 'a permission prompt or a question is on its screen',
  'no-box': 'its screen then showed no input box, so a panel or menu is probably open there',
  unread: 'Tower could not read its screen after that',
  'no-profile': 'Tower cannot read the screen of the app running there',
  input: 'something else was typed there after it',
  draft: 'its input box holds text from before, which the message\'s Enter would send with it',
};

/** What each first key is called to the sender. An Esc goes only to an ask, and the note says so. */
const KEY_WORDS: Record<InterruptKey, string> = { 'ctrl-c': 'The Ctrl+C', esc: 'Esc' };

/** Tells the sender of an interrupt to `agent` why its message was not written after `key`, and that it waits. */
export function notWrittenNote(agent: string, key: InterruptKey, saw: NotWritten): string {
  if (saw === 'no-key') return `'${agent}''s terminal did not take the ${key === 'esc' ? 'Esc' : 'Ctrl+C'}, so nothing was sent. The message waits in the inbox.`;
  if (saw === 'dropped') {
    return `'${agent}''s terminal stopped taking input during the interrupt, so the message may not have arrived whole. It waits in the inbox.`;
  }
  const why = isRecognisedScreen(saw) ? `it is now ${recognisedScreenWords(saw)}` : INSTEAD[saw];
  const to = key === 'esc' ? `'${agent}', which was at a permission prompt or a question` : `'${agent}'`;
  return `${KEY_WORDS[key]} was sent to ${to}, but not the message: ${why}. The message waits in the inbox.`;
}
