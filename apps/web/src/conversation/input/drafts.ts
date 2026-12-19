/**
 * One draft with the agent's input box (Issue #2260): the draft lives where the person is. Pure: what
 * the box does with each answer to a take or a put (`lineChannel.ts` `draft`), and what it says. Every
 * text names the tab's program (`program`, as "Claude Code" or "Codex": Spec 2414, R2.2).
 *
 * - **Take**, on entering the view (shown, visible again, focus in the box, a line refused because
 *   the program's box holds text): the terminal's draft comes into an empty box and Tower empties
 *   the program's. When both hold text and they differ, the notice offers Use the terminal's and Keep this
 *   one; whichever text leaves goes to the typing history, so nothing typed is lost. Text Tower cannot
 *   read whole is said, never guessed: the box stays as it is.
 * - **Put**, on flipping to this agent's terminal: the box's draft goes into the program's empty box,
 *   and this box shows it gone there. Anything else leaves the draft here and says why; so does a draft
 *   the program would show only as a placeholder (`ProgramWords.staysAsPlaceholder`), and a draft with
 *   images attached (Spec 2337 R5.8), which stays here whole.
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
  /** The draft the view put there is no longer in the program's box. */
  forgetPut?: boolean;
  /** The program's box was emptied here: a notice saying it holds text (with Clear it) goes too. */
  emptied?: true;
}

export function unreadableText(program: string): string {
  return `${program}'s input box holds text this view cannot show.`;
}

export function stillThereText(program: string): string {
  return `${program}'s input box still holds this draft too: it could not be emptied there.`;
}

export function putText(program: string): string {
  return `Your draft is in ${program}'s input box.`;
}

export function toHistoryText(program: string): string {
  return `${program}'s draft is in your typing history: press Up in an empty box for it.`;
}

/** The notice when both boxes hold text and they differ. */
export function differsNotice(theirs: string, program: string): BoxNotice {
  return { text: `${program}'s input box holds other text: “${theirs}”.`, openTerminal: false, draft: true, differs: { theirs } };
}

/**
 * A draft the program would show only as a placeholder stays here. Said as the view is left, so it is read
 * on coming back: not a `draft` notice, which that entering's take would clear.
 */
export function pastedStays(program: string): BoxNotice {
  return { text: `Your draft stayed here: ${program}'s input box would show it only as a placeholder.`, openTerminal: false };
}

/** Spec 2337 R5.8: with images attached, the draft is not put into the program's box. Read on coming back, as above. */
export const IMAGES_STAY: BoxNotice = {
  text: 'Your draft and its images stay in the conversation view.',
  openTerminal: false,
};

/** Keep this one, and the program's box could not be emptied of its other text. */
function stillHolds(theirs: string, program: string): BoxNotice {
  return { text: `${program}'s input box still holds its other text: “${theirs}”. It could not be emptied there.`, openTerminal: true, clearIt: true, draft: true };
}

/** Why a take the person asked for, or a put, did nothing: the end of a sentence. */
function whyNot(answer: DraftAnswer, program: string): string {
  switch (answer.status) {
    case 'busy':
      return 'the terminal was busy (a message being delivered, a Stop being answered, or its screen still changing)';
    case 'not-ready':
      return `${program} is showing something in the terminal`;
    case 'not-writable':
      return 'the terminal is not taking input';
    case 'rejected':
      return 'Tower did not take it';
    case 'not-sent':
      if (answer.reason === 'busy') return 'the draft was still being moved';
      return answer.reason === 'unsupported' ? 'this Tower does not move drafts' : 'not connected';
    default:
      return `${program}'s input box holds other text`;
  }
}

/**
 * What the box does with a take's answer. `own` is the box's text when the take went; `program` the tab's
 * program's name; `discard`, for Keep this one, the terminal's text dropped.
 */
export function takeEffect(answer: DraftAnswer, own: string, why: TakeWhy, program: string, discard?: string): TakeEffect {
  const empty = own.trim() === '';
  const asked = why === 'theirs' || why === 'mine';
  switch (answer.status) {
    case 'taken':
    case 'not-cleared': {
      const stillThere: BoxNotice = { text: stillThereText(program), openTerminal: true, clearIt: true, draft: true };
      const done: TakeEffect = answer.status === 'taken' ? { notice: 'clear', forgetPut: true, emptied: true } : { notice: stillThere, forgetPut: true };
      const text = answer.text ?? '';
      if (why === 'theirs') return { ...done, box: text, remember: empty ? undefined : own };
      // Keep this one, and the program's box still holds its other text: said, and nothing kept of it.
      if (why === 'mine' && answer.status === 'not-cleared' && text !== own) return { notice: stillHolds(text, program) };
      if (why === 'mine') return { ...done, remember: discard };
      return empty ? { ...done, box: text } : done;
    }
    case 'empty':
      return { notice: 'clear', forgetPut: true, emptied: true };
    case 'differs':
      return { notice: differsNotice(answer.text ?? '', program) };
    case 'unreadable':
      // After a refused line its notice already says the program's box holds text, with Clear it.
      return why === 'composer-busy' ? {} : { notice: { text: unreadableText(program), openTerminal: true, draft: true } };
    case 'unknown':
      // Not known whether the program's box was emptied: nothing changes here, and the next entry reads it.
      return asked ? { notice: { text: 'The connection dropped: try again.', openTerminal: false, draft: true } } : {};
    default:
      // Entering the view, a refusal says nothing: there may be no draft at all. An action says why.
      return asked ? { notice: { text: `Not done: ${whyNot(answer, program)}. Try again.`, openTerminal: false, draft: true } } : {};
  }
}

/** What the box does with a put's answer. */
export interface PutEffect {
  /** The draft is in the program's box: this box empties (when it still holds what was put). */
  moved: boolean;
  /** The program's box may hold this draft, whole: a later take counts it as the view's own. */
  put?: string;
  notice: BoxNotice | null;
}

/** What the box does with the answer to a put of `text` into `program`'s box. */
export function putEffect(answer: DraftAnswer, text: string, program: string): PutEffect {
  switch (answer.status) {
    case 'put':
      return { moved: true, put: text, notice: { text: putText(program), openTerminal: false, draft: true } };
    case 'dropped':
      return { moved: false, notice: { text: `Part of your draft may be in ${program}'s input box too. All of it is still here.`, openTerminal: true, draft: true } };
    case 'unknown':
      return { moved: false, put: text, notice: { text: `The connection dropped: your draft may be in ${program}'s input box too. It is still here.`, openTerminal: true, draft: true } };
    case 'not-sent':
      // An older Tower moves no drafts: as before this change, the box keeps its own.
      if (answer.reason === 'unsupported') return { moved: false, notice: null };
      return { moved: false, notice: { text: `Your draft stayed here: ${whyNot(answer, program)}.`, openTerminal: false, draft: true } };
    default:
      return { moved: false, notice: { text: `Your draft stayed here: ${whyNot(answer, program)}.`, openTerminal: false, draft: true } };
  }
}
