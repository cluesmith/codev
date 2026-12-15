/**
 * One draft with Claude Code's input box (Issue #2260): the draft lives where the person is. Pure: what
 * the box does with each answer to a take or a put (`lineChannel.ts` `draft`), and what it says.
 *
 * - **Take**, on entering the view (shown, visible again, focus in the box, a line refused because
 *   Claude Code's box holds text): the terminal's draft comes into an empty box and Tower empties
 *   Claude Code's. When both hold text and they differ, the notice offers Use the terminal's and Keep this
 *   one; whichever text leaves goes to the typing history, so nothing typed is lost. Text Tower cannot
 *   read whole is said, never guessed: the box stays as it is.
 * - **Put**, on flipping to this agent's terminal: the box's draft is typed into Claude Code's empty box,
 *   and this box shows it gone there. Anything else leaves the draft here and says why; so does a draft
 *   that would go as a paste (`lineIsPasted`), which Claude Code shows only as a placeholder, and a draft
 *   with images attached (Spec 2337 R5.8), which stays here whole.
 *
 * A take that finds nothing to do says nothing: it runs at every entry.
 */

import type { DraftAnswer } from './lineChannel.js';
import type { BoxNotice } from './notices.js';

/** Why a take was asked: entering the view, a refused line, or one of the differing notice's actions. */
export type TakeWhy = 'enter' | 'composer-busy' | 'theirs' | 'mine';

/** What the box does with a take's answer. */
export interface TakeEffect {
  /** Into the box (when it is still as it was when the take went; else into the history). */
  box?: string;
  /** Into the typing history: the text that left the box, or the terminal's text dropped. */
  remember?: string;
  /** Show this notice; `clear` removes a notice about the draft's place; absent leaves the notice. */
  notice?: BoxNotice | 'clear';
  /** The draft the view put there is no longer in Claude Code's box. */
  forgetPut?: boolean;
  /** Claude Code's box was emptied here: a notice saying it holds text (with Clear it) goes too. */
  emptied?: true;
}

export const UNREADABLE_TEXT = "Claude Code's input box holds text this view cannot show.";
export const STILL_THERE_TEXT = "Claude Code's input box still holds this draft too: it could not be emptied there.";
export const PUT_TEXT = "Your draft is in Claude Code's input box.";
export const TO_HISTORY_TEXT = "Claude Code's draft is in your typing history: press Up in an empty box for it.";

/** The notice when both boxes hold text and they differ. */
export function differsNotice(theirs: string): BoxNotice {
  return { text: `Claude Code's input box holds other text: “${theirs}”.`, openTerminal: false, draft: true, differs: { theirs } };
}

/**
 * A draft that would go as a paste stays here: Claude Code would show only its placeholder. Said as the view
 * is left, so it is read on coming back: not a `draft` notice, which that entering's take would clear.
 */
export const PASTED_STAYS: BoxNotice = {
  text: "Your draft stayed here: Claude Code's input box would show it only as a placeholder.",
  openTerminal: false,
};

/** Spec 2337 R5.8: with images attached, the draft is not put into Claude Code's box. Read on coming back, as above. */
export const IMAGES_STAY: BoxNotice = {
  text: 'Your draft and its images stay in the conversation view.',
  openTerminal: false,
};

const UNREADABLE: BoxNotice = { text: UNREADABLE_TEXT, openTerminal: true, draft: true };
const STILL_THERE: BoxNotice = { text: STILL_THERE_TEXT, openTerminal: true, clearIt: true, draft: true };

/** Keep this one, and Claude Code's box could not be emptied of its other text. */
function stillHolds(theirs: string): BoxNotice {
  return { text: `Claude Code's input box still holds its other text: “${theirs}”. It could not be emptied there.`, openTerminal: true, clearIt: true, draft: true };
}

/** Why a take the person asked for, or a put, did nothing: the end of a sentence. */
function whyNot(answer: DraftAnswer): string {
  switch (answer.status) {
    case 'busy':
      return 'the terminal was busy (a message being delivered, a Stop being answered, or its screen still changing)';
    case 'not-ready':
      return 'Claude Code is showing something in the terminal';
    case 'not-writable':
      return 'the terminal is not taking input';
    case 'rejected':
      return 'Tower did not take it';
    case 'not-sent':
      if (answer.reason === 'busy') return 'the draft was still being moved';
      return answer.reason === 'unsupported' ? 'this Tower does not move drafts' : 'not connected';
    default:
      return "Claude Code's input box holds other text";
  }
}

/**
 * What the box does with a take's answer. `own` is the box's text when the take went; `discard`, for
 * Keep this one, the terminal's text dropped.
 */
export function takeEffect(answer: DraftAnswer, own: string, why: TakeWhy, discard?: string): TakeEffect {
  const empty = own.trim() === '';
  const asked = why === 'theirs' || why === 'mine';
  switch (answer.status) {
    case 'taken':
    case 'not-cleared': {
      const done: TakeEffect = answer.status === 'taken' ? { notice: 'clear', forgetPut: true, emptied: true } : { notice: STILL_THERE, forgetPut: true };
      const text = answer.text ?? '';
      if (why === 'theirs') return { ...done, box: text, remember: empty ? undefined : own };
      // Keep this one, and Claude Code's box still holds its other text: said, and nothing kept of it.
      if (why === 'mine' && answer.status === 'not-cleared' && text !== own) return { notice: stillHolds(text) };
      if (why === 'mine') return { ...done, remember: discard };
      return empty ? { ...done, box: text } : done;
    }
    case 'empty':
      return { notice: 'clear', forgetPut: true, emptied: true };
    case 'differs':
      return { notice: differsNotice(answer.text ?? '') };
    case 'unreadable':
      // After a refused line its notice already says Claude Code's box holds text, with Clear it.
      return why === 'composer-busy' ? {} : { notice: UNREADABLE };
    case 'unknown':
      // Not known whether Claude Code's box was emptied: nothing changes here, and the next entry reads it.
      return asked ? { notice: { text: 'The connection dropped: try again.', openTerminal: false, draft: true } } : {};
    default:
      // Entering the view, a refusal says nothing: there may be no draft at all. An action says why.
      return asked ? { notice: { text: `Not done: ${whyNot(answer)}. Try again.`, openTerminal: false, draft: true } } : {};
  }
}

/** What the box does with a put's answer. */
export interface PutEffect {
  /** The draft is in Claude Code's box: this box empties (when it still holds what was put). */
  moved: boolean;
  /** Claude Code's box may hold this draft, whole: a later take counts it as the view's own. */
  put?: string;
  notice: BoxNotice | null;
}

/** What the box does with the answer to a put of `text`. */
export function putEffect(answer: DraftAnswer, text: string): PutEffect {
  switch (answer.status) {
    case 'put':
      return { moved: true, put: text, notice: { text: PUT_TEXT, openTerminal: false, draft: true } };
    case 'dropped':
      return { moved: false, notice: { text: "Part of your draft may be in Claude Code's input box too. All of it is still here.", openTerminal: true, draft: true } };
    case 'unknown':
      return { moved: false, put: text, notice: { text: "The connection dropped: your draft may be in Claude Code's input box too. It is still here.", openTerminal: true, draft: true } };
    case 'not-sent':
      // An older Tower moves no drafts: as before this change, the box keeps its own.
      if (answer.reason === 'unsupported') return { moved: false, notice: null };
      return { moved: false, notice: { text: `Your draft stayed here: ${whyNot(answer)}.`, openTerminal: false, draft: true } };
    default:
      return { moved: false, notice: { text: `Your draft stayed here: ${whyNot(answer)}.`, openTerminal: false, draft: true } };
  }
}
