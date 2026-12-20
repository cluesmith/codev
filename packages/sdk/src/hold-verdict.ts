/**
 * Rendering the mailbox hold verdict — `reason` plus its gate `detail` (Issue #1482).
 *
 * The render gate has always known the difference between a composer that is legitimately
 * OCCUPIED (`user-text` — a human is at the line; the hold is correct and clears when they
 * finish) and a composer it CANNOT VERIFY (`no-region-end` / `no-composer-marker` — a drifted
 * profile, a torn frame, or a mirror rendered at dims the real TUI never adopted; the hold is
 * a defect and never clears on its own). Issue #1473 added a fourth, `recent-input` — the
 * rendered composer classified EMPTY, but the terminal took input within the settle window, so
 * the real composer may already have changed under the gate; like `user-text` it clears on its
 * own. Issue #1664 added a fifth on the same self-clearing side, `composer-redraw` — the
 * composer classified EMPTY but its rendered region moved within the settle window, so it is
 * still being painted; the recipient producing output ELSEWHERE on its screen is no longer a
 * hold at all. Until #1482 that distinction
 * died in memory, and
 * every operator surface printed a bare `busy` for both — which is exactly why the dimension
 * divergence this issue is named for stayed latent.
 *
 * One formatter, shared by the CLI (`afx inbox`, `afx send`) and the server logs, so those
 * surfaces can never drift into describing the same row two different ways. Deliberately
 * typed on `string | null` rather than the DB unions: the CLI reads these values back out of
 * JSON, where they are plain strings, and a formatter is not the right place to re-assert a
 * constraint the database and `MailboxGateDetail` already carry.
 */

import type { NoSessionFacts } from '@cluesmith/codev-types';

/**
 * The reason a row held for a human's release reports (Spec 1967): remote mail that a
 * hold-for-release grant admitted, or whose grant or switch no longer allowed delivery. Not a
 * gate verdict, and never paired with a detail.
 */
export const HELD_FOR_RELEASE = 'held-for-release';

/**
 * The harness first-run screens the render gate names (Spec 2104 F1, #2047), Claude Code's only:
 * its folder-trust question, its onboarding (theme) screen, its bypass-permissions warning and its
 * sign-in screen. Recognized in `servers/first-run-screens.ts`; worded here, once, for every
 * surface: the CLI, the server's state and notices, and the page.
 */
export const FIRST_RUN_SCREENS = ['folder-trust', 'onboarding', 'bypass-permissions-warning', 'sign-in'] as const;
export type FirstRunScreen = (typeof FIRST_RUN_SCREENS)[number];

/** The gate detail a hold on each screen records (`mailbox.detail`): the screen behind `first-run:`, and `sign-in` as itself. */
const FIRST_RUN_GATE_DETAILS = {
  'folder-trust': 'first-run:folder-trust',
  onboarding: 'first-run:onboarding',
  'bypass-permissions-warning': 'first-run:bypass-permissions-warning',
  'sign-in': 'sign-in',
} as const satisfies Record<FirstRunScreen, string>;
export type FirstRunGateDetail = (typeof FIRST_RUN_GATE_DETAILS)[FirstRunScreen];

/** What the harness asks on each screen the person answers, as the words after `waiting for your answer in its terminal:`. */
const FIRST_RUN_QUESTIONS: Record<Exclude<FirstRunScreen, 'sign-in'>, string> = {
  'folder-trust': 'Claude Code asks whether to trust this folder',
  onboarding: "Claude Code's first-run setup asks you to choose its theme",
  'bypass-permissions-warning': 'Claude Code asks you to accept its bypass-permissions warning',
};

/** Whether `value` names one of {@link FIRST_RUN_SCREENS} (a value read back from JSON is a plain string). */
export function isFirstRunScreen(value: unknown): value is FirstRunScreen {
  return typeof value === 'string' && (FIRST_RUN_SCREENS as readonly string[]).includes(value);
}

/** The gate detail a hold on `screen` records. */
export function firstRunGateDetail(screen: FirstRunScreen): FirstRunGateDetail {
  return FIRST_RUN_GATE_DETAILS[screen];
}

/** The screen a gate detail names, or null for every other detail (and none). */
export function firstRunScreenOfDetail(detail: string | null | undefined): FirstRunScreen | null {
  for (const screen of FIRST_RUN_SCREENS) {
    if (FIRST_RUN_GATE_DETAILS[screen] === detail) return screen;
  }
  return null;
}

/**
 * The words for an agent at `screen`: `waiting for your answer in its terminal: <what the harness
 * asks>`, and `waiting for you to sign in` for the sign-in screen (Spec 2104 F1).
 */
export function firstRunScreenWords(screen: FirstRunScreen): string {
  if (screen === 'sign-in') return 'waiting for you to sign in';
  return `waiting for your answer in its terminal: ${FIRST_RUN_QUESTIONS[screen]}`;
}

/** The words for a gate detail that names a first-run screen, else null. */
export function firstRunWords(detail: string | null | undefined): string | null {
  const screen = firstRunScreenOfDetail(detail);
  return screen === null ? null : firstRunScreenWords(screen);
}

/**
 * The Claude Code dialogs the render gate names outside first run (Issue #2146): `account`, its
 * "This session belongs to another account" dialog, recognized by its words, and `choice`, any
 * other dialog of the same shape (a selected choice above its `enter to confirm` footer, ending
 * the screen). Recognized in `servers/first-run-screens.ts`; worded here for every surface.
 */
export const DIALOGS = ['account', 'choice'] as const;
export type Dialog = (typeof DIALOGS)[number];

/** The gate detail a hold at each dialog records: `busy:dialog`, and the account dialog by name. */
const DIALOG_GATE_DETAILS = {
  account: 'dialog:account',
  choice: 'dialog',
} as const satisfies Record<Dialog, string>;
export type DialogGateDetail = (typeof DIALOG_GATE_DETAILS)[Dialog];

/** A gate detail that names a screen only a person answers: a first-run screen or a dialog. */
export type RecognisedScreenDetail = FirstRunGateDetail | DialogGateDetail;

/** What the agent is waiting at, as the words after the hold's name. */
const DIALOG_WORDS: Record<Dialog, string> = {
  account:
    'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal',
  choice: 'waiting at a Claude Code dialog that asks for a choice; a person must choose in its terminal',
};

/** What each choice does and what Enter or Esc would do (`choices`), and why no agent may send one (`whose`). */
const DIALOG_KEYS: Record<Dialog, { choices: string; whose: string }> = {
  account: {
    choices:
      'Its choices: Exit Claude Code (preselected) ends the session; Change login signs this machine in again; ' +
      "Copy to the new account and continue, and Continue and don't ask again, keep the session going under the " +
      'account now logged in. Enter (which takes the preselected Exit) or Esc ends the session',
    whose: "which account the session runs under is the person's choice.",
  },
  choice: {
    choices: 'Enter takes whichever choice is selected and Esc exits or cancels the dialog',
    whose: "the choice is the person's.",
  },
};

/** The same for a first-run screen. */
const FIRST_RUN_KEYS = {
  choices: 'Enter would answer it with whatever is selected and Esc would cancel or exit it',
  whose: 'only a person answers it.',
};

/** The gate detail a hold at `dialog` records. */
export function dialogGateDetail(dialog: Dialog): DialogGateDetail {
  return DIALOG_GATE_DETAILS[dialog];
}

/** The dialog a gate detail names, or null for every other detail (and none). */
export function dialogOfDetail(detail: string | null | undefined): Dialog | null {
  for (const dialog of DIALOGS) {
    if (DIALOG_GATE_DETAILS[dialog] === detail) return dialog;
  }
  return null;
}

/** The words for an agent at `dialog`: `waiting at a Claude Code dialog …; a person must choose in its terminal`. */
export function dialogWords(dialog: Dialog): string {
  return DIALOG_WORDS[dialog];
}

/** Whether a gate detail names a screen only a person answers (a first-run screen or a dialog). */
export function isRecognisedScreen(detail: string | null | undefined): detail is RecognisedScreenDetail {
  return firstRunScreenOfDetail(detail) !== null || dialogOfDetail(detail) !== null;
}

/** The words for a gate detail that names a first-run screen or a dialog, else null. */
export function recognisedScreenWords(detail: string | null | undefined): string | null {
  const dialog = dialogOfDetail(detail);
  return dialog === null ? firstRunWords(detail) : DIALOG_WORDS[dialog];
}

/**
 * What a key sent to the screen a gate detail names would do, and so why none may be sent
 * (Issue #2146); null for a detail that names no such screen. For the account dialog: what each
 * choice means, and that Enter or Esc ends the session.
 */
export function recognisedScreenKeys(detail: string | null | undefined): string | null {
  const keys = screenKeys(detail);
  return keys === null ? null : `${keys.choices}, so no key may be sent to it: ${keys.whose}`;
}

/**
 * The first part of {@link recognisedScreenKeys}, for the person who answers the screen (Spec 2294):
 * what its choices do and what Enter or Esc would do there, with no word about sending keys. Null for
 * a detail that names no such screen.
 */
export function recognisedScreenChoices(detail: string | null | undefined): string | null {
  return screenKeys(detail)?.choices ?? null;
}

function screenKeys(detail: string | null | undefined): { choices: string; whose: string } | null {
  const dialog = dialogOfDetail(detail);
  if (dialog !== null) return DIALOG_KEYS[dialog];
  return firstRunScreenOfDetail(detail) === null ? null : FIRST_RUN_KEYS;
}

/**
 * Issue #2427: the gate detail of a hold whose input line starts with the header of a message Tower
 * itself delivered to that agent. It was left there unsubmitted, or the app put it back (codex puts
 * messages it had not yet run back on its input line, as text, when a turn is interrupted). No person
 * typed it, so it is not `user-text`, and it does not clear by itself. Tower sends no key there; a
 * person submits or clears it.
 */
export const TOWER_FRAME_DETAIL = 'tower-frame';

/** What Tower found, for a {@link TOWER_FRAME_DETAIL} hold. */
export const TOWER_FRAME_WORDS = 'a message Tower delivered is on its input line, not submitted';

/** What a person does about a {@link TOWER_FRAME_DETAIL} hold. */
export const TOWER_FRAME_REMEDY =
  "open its terminal (the dashboard, or 'afx attach') and look at the input line: press Enter there to " +
  'submit what is on it, or clear it. Tower sends no key there itself; the held messages then deliver by themselves';

/**
 * `reason:detail` when a gate detail is present, else the bare reason.
 *
 * `busy:user-text`, `busy:recent-input`, `busy:composer-redraw`, `busy:no-region-end`,
 * `busy:no-composer-marker`,
 * `no-live-pty`, and {@link HELD_FOR_RELEASE} by its own name (Spec 1967). `fallback` (default
 * `'held'`) covers a row with no reason recorded yet; a row held for release always reports
 * its reason, so it never falls back to a bare `held`.
 *
 * A detail that names a harness first-run screen (Spec 2104 F1) renders as its words instead:
 * `waiting for your answer in its terminal: …` or `waiting for you to sign in`. A detail that
 * names a Claude Code dialog (Issue #2146) renders as `busy:dialog (<its words>)`, and a hold on
 * one of Tower's own messages left on the line (Issue #2427) as `busy:tower-frame (<its words>)`.
 */
export function formatVerdict(
  reason: string | null | undefined,
  detail: string | null | undefined,
  fallback = 'held',
): string {
  const words = firstRunWords(detail);
  if (words !== null) return words;
  const base = reason ?? fallback;
  const dialog = dialogOfDetail(detail);
  if (dialog !== null) return `${base}:dialog (${DIALOG_WORDS[dialog]})`;
  if (detail === TOWER_FRAME_DETAIL) return `${base}:${detail} (${TOWER_FRAME_WORDS})`;
  return detail ? `${base}:${detail}` : base;
}

/**
 * Why a message to `agent` is held, for the person waiting on that agent (Spec 2209): an agent with
 * no running session is named as one that is not running, and every other hold reads as the inbox
 * lists it ({@link formatVerdict}).
 */
export function heldForAgentWords(agent: string, reason: string | null | undefined, detail: string | null | undefined): string {
  return reason === 'no-live-pty' ? `${agent} is not running` : formatVerdict(reason, detail);
}

/**
 * Is this verdict one the classifier could not resolve (Issue #1482)?
 *
 * True for the defect class — `no-profile` (the app is unrecognized) and the two
 * can't-verify details — and false for `user-text` (a human at the line), `recent-input`
 * (Issue #1473 — the terminal took input a moment ago; it settles by itself), `composer-redraw`
 * (Issue #1664 — the composer is mid-repaint; it settles by itself too) and
 * `no-live-pty` (no session at all). This is the "will it clear on its own?" question, and
 * the answer decides which remedy an operator should reach for.
 *
 * The delivery module's `isClassifierStuck` DELEGATES to this — it is a thin wrapper typed on
 * the DB/gate unions, kept because it reads naturally beside the escalation policy it serves.
 * This is the single definition of "will this hold clear on its own?", and it must stay that
 * way: an escalation policy and an operator-facing remedy that disagree about the same row is
 * the failure mode the sharing exists to prevent.
 */
export function isUnverifiableVerdict(
  reason: string | null | undefined,
  detail: string | null | undefined,
): boolean {
  // `held-for-release` (Spec 1967) is false here: it is a human's hold, not a verdict the
  // classifier failed to reach. It does not clear by itself either; its remedy is
  // `afx inbox release`, not a profile fix. A first-run screen (Spec 2104 F1) is false too: the
  // gate positively identified it, and it clears once the person answers it.
  return reason === 'no-profile' || isUnverifiedScreen(detail);
}

/**
 * Is this gate detail one where the app was recognized but its screen showed no bounded
 * composer (`no-region-end` / `no-composer-marker`)? The part of {@link isUnverifiableVerdict}
 * that a redraw of the screen can change, as opposed to `no-profile`, which no redraw changes.
 *
 * Issue #2164: after a Tower restart the screen copy the gate reads is rebuilt from the session
 * process's replay, and an idle full-screen app whose current frame is older than that replay
 * leaves the copy with no composer. Tower asks such an app to redraw (a resize wiggle), and once
 * more 10 s later if the first answer left no composer (Issue #2234); when that does not bring the
 * composer back, {@link REDRAW_REMEDY} is what a person does.
 */
export function isUnverifiedScreen(detail: string | null | undefined): boolean {
  return detail === 'no-region-end' || detail === 'no-composer-marker';
}

/**
 * The remedy for a hold on a screen the gate could not verify (Issue #2164), worded once for
 * `afx send` and `afx inbox`. Opening the terminal attaches a viewer, which resizes the
 * terminal, which makes the app redraw its whole screen; the gate then reads the redrawn
 * screen, and the message delivers if a clean prompt is showing.
 *
 * Issue #2234: a window that opens at the size the terminal already has changes no size, and so
 * asks for no redraw unless Tower owes it one (Issue #2210). The dashboard's Refresh always asks
 * the app to draw again, with no key, so it is named too.
 */
export const REDRAW_REMEDY =
  "open the agent's terminal once (in the Tower dashboard or VS Code) so it redraws its screen; " +
  "in the dashboard, Refresh in the terminal's toolbar asks it to redraw again";

/**
 * Issue #2286: what a person does at a panel or dialog on a screen Tower has not recognised. It calls
 * no key safe, because Tower cannot know what one does there: at Claude Code's account dialog Esc,
 * which closes most panels, ends the session. What a dialog's keys do is said only for a dialog Tower
 * has recognised ({@link recognisedScreenKeys}).
 */
export const OPEN_PANEL_REMEDY =
  'if a panel or dialog is open in the app, read what it asks and answer or close it as it says (on some, one key ' +
  'ends the session, so Tower sends none), and delivery resumes by itself';

/**
 * Issue #1897: what ends the losses of a session process older than Issue #2234's fix. Exiting the
 * app lets Tower relaunch it inside the SAME session process, which keeps the old code; only a new
 * terminal starts a new one.
 */
export const NEW_SESSION_PROCESS_REMEDY =
  'restart that agent on a new session process: stop its terminal and start the agent again ' +
  '(relaunching the app inside the same terminal keeps the old process)';

/**
 * Issue #1897: in place of {@link NO_INPUT_BOX_WORDS}, for an agent whose session process started
 * before Issue #2234's fix. Such a process drops its output to Tower from the moment its socket
 * backs up until it drains, without a word, so a large draw can reach Tower without its end, input
 * box included, and so can the app's answer to a redraw request. Tower therefore never asks it to
 * redraw: it rebuilds its copy of the screen from the process's replay, which holds every byte.
 * When the hold lasts anyway, that rebuilt copy shows no input box either, so what is left is what
 * the no-input-box words say, except that the remedy for a normal-looking input box is a new
 * session process, since asking for a redraw only cuts the copy again.
 */
export const OLD_SESSION_PROCESS = {
  /** What Tower found. */
  found:
    "Tower has found no input box in its terminal for a while. Its session process started before Tower's fix for " +
    'lost output (Issue #2234) and can cut a large draw short on its way to Tower, so Tower rebuilds its copy of the ' +
    "screen from that process's own record of the output whenever the app has drawn, instead of asking for a redraw",
  /** What a person does. */
  action:
    `Look at that terminal before pressing any key there: ${OPEN_PANEL_REMEDY}; if the app shows its normal input box, ` +
    NEW_SESSION_PROCESS_REMEDY,
} as const;

/** {@link OLD_SESSION_PROCESS} in one text. */
export const OLD_SESSION_PROCESS_WORDS = `${OLD_SESSION_PROCESS.found}. ${OLD_SESSION_PROCESS.action}`;

/**
 * Issue #2214: a hold on a screen the gate could not verify ({@link isUnverifiedScreen}) that has
 * lasted the liveness threshold (ten checks over at least 150 s, Issue #2505), worded once for every
 * surface that shows it, beside its reason.
 *
 * Tower knows one thing about such a screen: it found no input box on it. It cannot tell an open
 * panel or picker (which has none) from an app whose look has changed, or one that exited to a
 * shell, so the words claim only that, and send a person to look. Tower sends the app no key.
 */
export const NO_INPUT_BOX = {
  /** What Tower found. */
  found: 'Tower has found no input box in its terminal for a while',
  /** What a person does. */
  action:
    `Look at that terminal before pressing any key there: ${OPEN_PANEL_REMEDY}; if the app shows its normal input ` +
    `box, Tower is not reading it, most likely because its look has changed: ${REDRAW_REMEDY}`,
} as const;

/** {@link NO_INPUT_BOX} in one text. */
export const NO_INPUT_BOX_WORDS = `${NO_INPUT_BOX.found}. ${NO_INPUT_BOX.action}`;

/**
 * Issue #2214: the screen id a served `needs-input` carries for an agent held this way, as a
 * recognised screen's id is carried, so a reader on another Tower words it too
 * ({@link noInputBoxScreenWords}). Not a recognised screen: Tower refuses no key for it.
 */
export const NO_INPUT_BOX_SCREEN = 'no-input-box';

/** The short name of that hold, where a surface names a wait in a few words. It claims no dialog. */
export const NO_INPUT_BOX_LABEL = 'No input box found';

/**
 * The one line a served `needs-input` carries for it (`NeedsInputDetail.summary`, at most 200
 * characters). A surface with room for {@link NO_INPUT_BOX_WORDS} words the screen id instead.
 */
export const NO_INPUT_BOX_SUMMARY = 'no input box found in its terminal for a while; look there before pressing any key';

/** {@link NO_INPUT_BOX_WORDS} for {@link NO_INPUT_BOX_SCREEN}, else null. */
export function noInputBoxScreenWords(screen: string | null | undefined): string | null {
  return screen === NO_INPUT_BOX_SCREEN ? NO_INPUT_BOX_WORDS : null;
}

/**
 * What a `no-live-pty` hold waits for (Issue #2182), worded once for `afx send` and `afx inbox`.
 * The recipient has no running session: the message is kept, not stuck, nothing at a terminal
 * delivers it, and it goes once the agent runs again.
 */
export const NO_LIVE_PTY_WAIT = 'until that agent is running again; a stopped builder resumes with afx spawn <issue> --resume';

/**
 * A `no-live-pty` hold for one recipient, in words (Issues #2182 and #2189). The same words serve
 * the owner notice and `afx status`, so the two can never disagree about what holds the mail or
 * what delivers it. Neither names `afx interrupt`, because there is no session to interrupt.
 */
export interface NoSessionHold {
  /**
   * True for a builder whose listed session is not running. Its session ended without being
   * stopped, so this is a fault. A stopped builder, or a recipient that is not a builder, is
   * held by design.
   */
  stuck: boolean;
  /** Why its messages are held, as a clause. */
  state: string;
  /** What delivers them, or where to read them, as a sentence without its full stop. */
  remedy: string;
}

/**
 * The words for a `no-live-pty` hold, from what Tower's registry says about the recipient. A
 * builder must carry its resume command. Without one this throws instead of guessing.
 */
export function noSessionHold(session: NoSessionFacts): NoSessionHold {
  if (session.kind !== 'builder') {
    // Not a builder (a shell is addressable too): no resume command exists, so none is offered.
    return {
      stuck: false,
      state: 'held: it has no running session, so nothing delivers them until it runs again',
      remedy: "'afx inbox' lists them, to read or dismiss",
    };
  }
  if (session.resume === null) throw new Error('a builder held no-live-pty: its session facts carry no resume command');
  if (!session.listed) {
    return { stuck: false, state: 'held until it is resumed: it has no running session', remedy: `To deliver them: '${session.resume}'` };
  }
  return {
    stuck: true,
    state:
      'Tower lists a session for it, but that session is not running: it ended without being stopped, ' +
      'and there is no session to interrupt',
    remedy: `Remedy: '${session.resume}' starts it again and the held messages deliver`,
  };
}
