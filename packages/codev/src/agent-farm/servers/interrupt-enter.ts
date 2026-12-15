/**
 * The Enter after an interrupt's Esc (Issue #2290).
 *
 * `afx interrupt` writes Esc, then Enter: once the Esc has ended the turn, the Enter lets through what
 * was queued in the input box (Spec 1273). The Enter used to follow 50 ms later whatever was on screen.
 * On Claude Code 2.1.346's `/config` the Esc only leaves the panel's search field, so that Enter would
 * land on the first setting of the list. So the Enter is written only on a screen Tower reads an input
 * box on, looked at after the Esc, and in the same synchronous step as that look.
 *
 * "Reads an input box" is, on Claude Code, the conversation view's own reading (`readBox`), which knows
 * its panels, dialogs and asks. On another app it is the render gate's verdict of an empty one, or a box
 * holding text with the shown cursor in it. An app with no profile has no box Tower can read, and gets
 * no Enter.
 *
 * Nor is it written once anything else was put in after the Esc, typed or by another writer: the box
 * would hold that draft. The Esc and this Enter are two holds of the terminal's submit lock, so the second
 * is queued, and the input counted, in the step that writes the Esc: the lock is never free between them
 * (a mail delivery, which declines a lock that is taken, stays out), and what a writer already queued
 * behind the Esc puts in is seen in the count.
 */

import type { PtySession } from '../../terminal/pty-session.js';
import { BOX_LOOK_INTERVAL_MS, BOX_LOOK_MS, readBox, realBoxClock, type BoxClock } from './conversation/input/composer.js';
import { CLAUDE_PROFILE } from './gate-profiles.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from './mailbox-delivery.js';
import { classifyBuffer, cursorInBox, isLocated, locateComposerRegion, type GateProfile } from './render-gate.js';
import { LINE_LOCK_WAIT_MS, holdSessionToRead } from './session-submit.js';

export type EnterSession = Pick<PtySession, 'gateScreen' | 'lastInputAt' | 'inputSeq' | 'write'>;

/** Whether the app's input box is on screen, every byte parsed and the last input (the Esc) settled. */
function showsInputBox(session: EnterSession, profile: GateProfile, now: number): boolean {
  if (profile === CLAUDE_PROFILE) {
    const reading = readBox(session, now);
    return reading.settled && reading.box !== 'none';
  }
  const view = session.gateScreen?.peek() ?? null;
  if (view === null || !(now - session.lastInputAt >= INPUT_SETTLE_BEFORE_WRITE_MS)) return false;
  const verdict = classifyBuffer(view.term, view.cols, view.rows, profile);
  if (verdict.clean) return true;
  if (verdict.detail !== 'user-text' || session.gateScreen?.cursorHidden !== false) return false;
  const box = locateComposerRegion(view.term, view.rows, profile);
  return isLocated(box) && cursorInBox(box);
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
    const until = clock.now() + BOX_LOOK_MS;
    for (;;) {
      if (session.inputSeq !== inputAfterEsc) return false;
      if (showsInputBox(session, profile, clock.now())) return session.write('\r');
      const left = until - clock.now();
      if (left <= 0) return false;
      await clock.sleep(Math.min(BOX_LOOK_INTERVAL_MS, left));
    }
  }, { waitMs: LINE_LOCK_WAIT_MS, clock });
  return held.status === 'held' && held.value;
}
