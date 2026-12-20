/**
 * Harness first-run screens, named (Spec 2104 F1, #2047).
 *
 * A fresh machine stops every unwatched Claude Code at a screen only a person can answer: its
 * folder-trust question, its onboarding (theme) screen, its bypass-permissions warning, or its
 * sign-in screen. The render gate holds mail to it as `busy` either way; this module tells which
 * screen it is, so every surface can say `waiting for your answer in its terminal: …` or
 * `waiting for you to sign in` instead of only "not ready".
 *
 * Positive identification only. Each screen is recognized from more than one of its own lines,
 * every one matched whole, and only when the screen ends in the dialog itself (its last non-empty
 * line is the dialog's): a transcript that quotes the trust question has a composer and a status
 * line below it, so it is never read as the question. Anything not recognized is null, and every
 * surface keeps today's wording for it. Codex, agy and OpenCode screens are never recognized.
 *
 * The words are the sdk's (`@cluesmith/codev-sdk/hold-verdict`), so the CLI, the server and the
 * page all say the same thing.
 *
 * Issue #2146 adds Claude Code's dialogs that wait for a choice outside first run
 * ({@link recognizeDialog}): its "This session belongs to another account" dialog by its words,
 * and any dialog of the same shape as a class. Both are anchored to the live bottom of the screen:
 * under the dialog there may be only the few lines Claude Code draws there itself (Issue #2286).
 */

import type { Dialog, FirstRunScreen } from '@cluesmith/codev-sdk/hold-verdict';

/** The one harness whose first-run screens are recognized: Claude Code, as the render gate's profile names it. */
const CLAUDE_APP = 'claude';

/** Box borders and the space around them, which a boxed dialog draws on either side of each line. */
const EDGE = /^[\s│┃╭╮╰╯]+|[\s│┃╭╮╰╯]+$/gu;

/** A line as the recognizer compares it: borders off, runs of whitespace as one space. */
function normalizeLine(line: string): string {
  return line.replace(EDGE, '').replace(/\s+/gu, ' ');
}

/** An answer of a menu, whole: an optional selection marker, check mark and number, then `text`. */
function option(text: string): RegExp {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^(?:[❯›>] )?(?:✔ )?(?:\\d+\\. )?${escaped}$`, 'u');
}

/** Claude Code's confirm footer under its dialogs. */
const CONFIRM_FOOTER = /^Enter to confirm · Esc to (?:cancel|exit)$/u;
/** The footer under its sign-in screen, which has no confirm step of its own. */
const CANCEL_FOOTER = /^Esc to cancel$/u;

interface ScreenSignature {
  screen: FirstRunScreen;
  /** Every pattern must match a line of the screen. */
  lines: readonly RegExp[];
  /** The screen's last non-empty line must match one of these: it ends in the dialog itself. */
  bottom: readonly RegExp[];
}

const TRUST_YES = option('Yes, I trust this folder');
const NO_EXIT = option('No, exit');
const BYPASS_YES = option('Yes, I accept');
const SIGN_IN_OPTIONS = [
  /^(?:[❯›>] )?(?:\d+\. )?Claude account with subscription(?: · .*)?$/u,
  /^(?:[❯›>] )?(?:\d+\. )?Anthropic Console account(?: · .*)?$/u,
  /^(?:[❯›>] )?(?:\d+\. )?3rd-party platform(?: · .*)?$/u,
];
const THEME_OPTIONS = [option('Dark mode'), option('Light mode'), option('Auto (match terminal)')];

/**
 * Claude Code's screens, each from a live recording (`__tests__/fixtures/first-run/`, Claude Code
 * 2.1.340, signed out in a scratch home, no key sent): the folder-trust question, the onboarding
 * theme screen, the bypass-permissions warning, and the sign-in method screen as `/login` draws
 * it. Spec 2041's older recordings (2.1.334) read the same.
 */
const CLAUDE_SCREENS: readonly ScreenSignature[] = [
  {
    screen: 'folder-trust',
    lines: [/^(?:Quick safety check: )?Is this a project you created or one you trust\?/u, TRUST_YES, NO_EXIT],
    bottom: [CONFIRM_FOOTER, TRUST_YES, NO_EXIT],
  },
  {
    screen: 'bypass-permissions-warning',
    lines: [/^WARNING: Claude Code running in Bypass Permissions mode$/u, BYPASS_YES, NO_EXIT],
    bottom: [CONFIRM_FOOTER, BYPASS_YES, NO_EXIT],
  },
  {
    screen: 'onboarding',
    lines: [/^Choose the text style that looks best with your terminal$/u, /^To change this later, run \/theme$/u, ...THEME_OPTIONS],
    bottom: [/^Syntax theme: .+$/u, ...THEME_OPTIONS, option('Dark mode (colorblind-friendly)'), option('Light mode (ANSI colors only)')],
  },
  {
    screen: 'sign-in',
    lines: [/^Select login method:$/u, SIGN_IN_OPTIONS[0], SIGN_IN_OPTIONS[1]],
    bottom: [CANCEL_FOOTER, ...SIGN_IN_OPTIONS],
  },
];

/**
 * The first-run screen `screenText` shows, for `harness` (the render gate's app id, as
 * `GateProfile.app` names it), or null when it is not one this recognizes. `screenText` is the
 * rendered viewport, one line per row.
 */
export function recognizeFirstRunScreen(harness: string, screenText: string): FirstRunScreen | null {
  if (harness !== CLAUDE_APP) return null;
  const lines = screenText.split(/\r?\n/u).map(normalizeLine).filter((line) => line !== '');
  if (lines.length === 0) return null;
  const last = lines[lines.length - 1];
  for (const signature of CLAUDE_SCREENS) {
    if (!signature.bottom.some((pattern) => pattern.test(last))) continue;
    if (signature.lines.every((pattern) => lines.some((line) => pattern.test(line)))) return signature.screen;
  }
  return null;
}

/**
 * The footer under Claude Code's choice dialogs, in either case: 2.1.340 draws the account dialog's
 * as `enter to confirm · esc to exit`, its first-run dialogs' as `Enter to confirm · Esc to cancel`.
 */
const DIALOG_FOOTER = /^enter to confirm · esc to (?:cancel|exit)$/iu;
/** A dialog's selected choice: Claude Code's selection mark, then the choice. */
const SELECTED_CHOICE = /^❯ \S/u;
/**
 * A rule across the screen: the top edge of a dialog, or an edge of the composer. Claude Code draws a panel's top
 * edge in either glyph, by screen and by version: `─` (U+2500) for the account dialog in 2.1.340, `▔` (U+2594) for it
 * in 2.1.353 (Issue #2510) and for the sign-in panel already in 2.1.340.
 */
const RULE = /^(?:─{10,}|▔{10,})$/u;
/** How far above its footer (in non-empty lines) a dialog's selected choice may sit: its choices, wrapped. */
const MAX_CHOICE_LINES = 12;

/**
 * How many non-empty lines Claude Code may have drawn under a dialog's footer (Issue #2286). Seen:
 * one, `Background update waiting while this panel is open`, some blank rows below it. The rest is
 * room for that line wrapped, and for a status line left under the dialog.
 */
const MAX_LINES_BELOW_DIALOG = 6;
/**
 * A line never found under a live dialog: an edge or the `❯` of the composer (or of another panel),
 * or a row of the transcript, which Claude Code draws above its dialogs. A dialog quoted in a reply
 * has the composer's below it. An edge is either rule {@link RULE} takes (Issue #2510).
 */
const NEVER_BELOW_DIALOG = /^(?:─{10,}|▔{10,}|[❯⏺⎿])/u;

/** The account dialog's words (Claude Code 2.1.340), each matched whole. */
const ACCOUNT_HEADING = [/^This session belongs to another account$/u, /^Started as .+$/u, /^Logged in as .+$/u];
const ACCOUNT_CHOICES = [option('Exit Claude Code'), option('Change login')];

/** The index of the `footer` the screen ends in, allowing for the lines drawn under a dialog; -1 when none. */
function footerAtBottom(lines: readonly string[], footer: RegExp): number {
  const last = lines.length - 1;
  for (let i = last; i >= Math.max(0, last - MAX_LINES_BELOW_DIALOG); i--) {
    if (footer.test(lines[i])) return i;
    if (NEVER_BELOW_DIALOG.test(lines[i])) return -1;
  }
  return -1;
}

/** A dialog ending the screen, by its non-empty lines ({@link dialogAtBottom}). */
interface BottomDialog {
  /** From the top rule to the selected choice; empty when no top rule is on screen. */
  heading: readonly string[];
  /** From the top rule (or, without one, the selected choice) to the footer. */
  choices: readonly string[];
  footer: string;
  /** What Claude Code drew under the footer. */
  below: readonly string[];
}

/**
 * A panel's footer (Issue #2290): the last row of every panel a command opened in the 2.1.346 recording
 * says what Esc does there. Claude Code's own box never ends in one: its footer says "esc to interrupt".
 * An ask's dialog ends in one too.
 */
const PANEL_FOOTER = /\besc to (?:cancel|close|exit|go back)\b/iu;

/**
 * Whether the screen ends in a panel's footer, as drawn by Claude Code: the last row, but for the lines it
 * draws under an open panel ({@link footerAtBottom}). `rows` is the viewport's.
 */
export function panelOn(rows: readonly string[]): boolean {
  return footerAtBottom(rows.map(normalizeLine).filter((line) => line !== ''), PANEL_FOOTER) !== -1;
}

/**
 * The dialog ending the screen, split into its heading and its choices, or null when the screen
 * does not end in one. Only the live bottom of the screen counts (Issue #2146): the footer is the
 * last line but for what Claude Code draws under a dialog ({@link footerAtBottom}, Issue #2286), the
 * selected choice is in the list directly above it with no rule between them, and the heading runs
 * from that choice up to the dialog's top rule (none without one). A reply or scrollback that quotes
 * a dialog has Claude Code's composer and status lines drawn below it, and a quote above the top
 * rule is outside the heading.
 */
function dialogAtBottom(lines: readonly string[]): BottomDialog | null {
  const footer = footerAtBottom(lines, DIALOG_FOOTER);
  if (footer < 1) return null;
  let selected = -1;
  for (let i = footer - 1; i >= Math.max(0, footer - MAX_CHOICE_LINES); i--) {
    if (RULE.test(lines[i])) return null;
    if (SELECTED_CHOICE.test(lines[i])) {
      selected = i;
      break;
    }
  }
  if (selected === -1) return null;
  let top = selected - 1;
  while (top >= 0 && !RULE.test(lines[top])) top--;
  // With no top rule on screen the dialog's heading cannot be told from the transcript above it,
  // so it has none: the shape still names a dialog, but never by words that may only be quoted.
  // The choices run from the top of the box, so a selection moved down the list still has the
  // choices above it (CMAP).
  const below = lines.slice(footer + 1);
  if (top < 0) return { heading: [], choices: lines.slice(selected, footer), footer: lines[footer], below };
  return { heading: lines.slice(top + 1, selected), choices: lines.slice(top + 1, footer), footer: lines[footer], below };
}

/**
 * The Claude Code dialog `screenText` ends in, for `harness`, or null (Issue #2146): `account` for
 * "This session belongs to another account", recognized from its heading and its choices, and
 * `choice` for any other dialog of its shape. The caller asks only after the first-run screens,
 * whose dialogs share the shape. `screenText` is the rendered viewport, one line per row.
 */
export function recognizeDialog(harness: string, screenText: string): Dialog | null {
  if (harness !== CLAUDE_APP) return null;
  const lines = screenText.split(/\r?\n/u).map(normalizeLine).filter((line) => line !== '');
  const dialog = dialogAtBottom(lines);
  if (dialog === null) return null;
  const isAccount =
    ACCOUNT_HEADING.every((pattern) => dialog.heading.some((line) => pattern.test(line))) &&
    ACCOUNT_CHOICES.every((pattern) => dialog.choices.some((line) => pattern.test(line)));
  return isAccount ? 'account' : 'choice';
}

/** The account dialog's heading, in any letter case: as words only, not anchored to a line. */
const ACCOUNT_WORDS = /\bbelongs to another account\b/iu;
/** How far above its footer (in non-empty lines) {@link namesAccountDialog} looks: a dialog's heading and choices. */
const MAX_DIALOG_LINES = 20;

/**
 * Whether `screenText` ends in a dialog of no known kind whose text names the account dialog's words (Issue #2510):
 * its heading, or both its first choices. Claude Code changing how the dialog looks makes it this, so a caller set to
 * answer the dialog can say so rather than skip it. Only for saying so: nothing is answered from it.
 */
export function namesAccountDialog(harness: string, screenText: string): boolean {
  if (recognizeDialog(harness, screenText) !== 'choice') return false;
  const lines = screenText.split(/\r?\n/u).map(normalizeLine).filter((line) => line !== '');
  const footer = footerAtBottom(lines, DIALOG_FOOTER);
  const dialog = lines.slice(Math.max(0, footer - MAX_DIALOG_LINES), footer);
  return (
    dialog.some((line) => ACCOUNT_WORDS.test(line)) ||
    ACCOUNT_CHOICES.every((pattern) => dialog.some((line) => pattern.test(line)))
  );
}

/** The account dialog's choices (Spec 2320), from the top. */
export type AccountChoice = 'exit' | 'change-login' | 'copy' | 'continue';

/** What the account dialog on a screen says (Spec 2320), for the one writer that may answer it. */
export interface AccountDialogReading {
  /** As drawn after "Started as" and "Logged in as"; only their beginning where a narrow terminal wraps them. */
  startedAs: string;
  loggedInAs: string;
  /** The choice the mark is on; null when that line is not one of the four, or more than one is marked. */
  mark: AccountChoice | null;
  /** Whether it is the recorded dialog, line for line ({@link readAccountDialog}). */
  exact: boolean;
}

/** The one line known to be drawn under the account dialog (Issue #2286). */
const KNOWN_BELOW_ACCOUNT_DIALOG = 'Background update waiting while this panel is open';
const MARK = '❯ ';

/**
 * The account dialog `screenText` ends in, for `harness` (Spec 2320), or null when {@link recognizeDialog}
 * does not name it. That recogniser forgives a changed choice or an added line, because naming a screen
 * only relabels a hold. Keys need the opposite, so this also says whether the dialog is `exact`: from the
 * top rule to the footer the eight lines Claude Code 2.1.340 was recorded drawing, in that order and no
 * others, the same two accounts wherever they appear, one choice marked, and nothing under the footer but
 * the line known to be drawn there. Blank lines and the spacing between words are not compared.
 */
export function readAccountDialog(harness: string, screenText: string): AccountDialogReading | null {
  if (recognizeDialog(harness, screenText) !== 'account') return null;
  const dialog = dialogAtBottom(screenText.split(/\r?\n/u).map(normalizeLine).filter((line) => line !== ''));
  if (dialog === null) return null;
  const after = (label: string): string => dialog.heading.find((line) => line.startsWith(label))?.slice(label.length) ?? '';
  const startedAs = after('Started as ');
  const loggedInAs = after('Logged in as ');

  const choices: ReadonlyArray<readonly [AccountChoice, string]> = [
    ['exit', 'Exit Claude Code'],
    ['change-login', 'Change login'],
    ['copy', `Copy to ${loggedInAs} and continue`],
    ['continue', `Continue, and don't ask again for ${startedAs} → ${loggedInAs}`],
  ];
  const marked = dialog.choices.filter((line) => line.startsWith(MARK));
  const mark = marked.length === 1 ? choices.find(([, words]) => marked[0] === MARK + words)?.[0] ?? null : null;
  const expected = [
    'This session belongs to another account',
    `Started as ${startedAs}`,
    `Logged in as ${loggedInAs}`,
    ...choices.map(([choice, words]) => (choice === mark ? MARK + words : words)),
  ];
  const exact =
    mark !== null &&
    dialog.choices.length === expected.length &&
    dialog.choices.every((line, i) => line === expected[i]) &&
    dialog.footer === 'enter to confirm · esc to exit' &&
    (dialog.below.length === 0 || (dialog.below.length === 1 && dialog.below[0] === KNOWN_BELOW_ACCOUNT_DIALOG));
  return { startedAs, loggedInAs, mark, exact };
}

/** The choices of Claude Code's confirming screen (Issue #2382), from the top. */
export type AccountConfirmChoice = 'continue' | 'go-back';

/** What Claude Code's confirming screen after "Continue, and don't ask again" says (Issue #2382). */
export interface AccountConfirmReading {
  /** As its words name them; empty when it is not the recorded screen. */
  startedAs: string;
  loggedInAs: string;
  mark: AccountConfirmChoice;
  /** Whether it is the recorded screen, word for word ({@link readAccountConfirm}). */
  exact: boolean;
}

/** Its heading and body as one text: Claude Code wraps them to the width, so a line break reads as a space. */
const CONFIRM_TEXT =
  /^Continue this session as (.+)\? Continuing this conversation in a new account shares its history, including the files that Claude read, with that account\. You won't be asked again about sessions started as (.+) while you're logged in as (.+)\.$/u;
const CONFIRM_MARKED: ReadonlyArray<readonly [AccountConfirmChoice, string, string]> = [
  ['continue', `${MARK}Continue`, 'Go Back'],
  ['go-back', 'Continue', `${MARK}Go Back`],
];

/**
 * The confirming screen `screenText` ends in, for `harness` (Issue #2382), or null. Claude Code 2.1.348 draws it in
 * place of the account dialog once "Continue, and don't ask again" is taken: under the same rule, "Continue this
 * session as B?", a paragraph naming both accounts, then "Continue" and "Go Back" with the mark on "Go Back", and
 * `enter to confirm · esc to cancel`. The recogniser names it a dialog of no known kind; it is this screen when its
 * box starts with that heading and ends in those two choices, one marked. `exact` when, besides, its words are the
 * recorded ones (line breaks aside), both places name the same account logged in, the footer is the recorded one,
 * and nothing is under it but the line known to be drawn there.
 */
export function readAccountConfirm(harness: string, screenText: string): AccountConfirmReading | null {
  if (recognizeDialog(harness, screenText) !== 'choice') return null;
  const dialog = dialogAtBottom(screenText.split(/\r?\n/u).map(normalizeLine).filter((line) => line !== ''));
  // No heading means no top rule on the screen, and the box's own first line cannot be told.
  if (dialog === null || dialog.heading.length === 0) return null;
  const box = dialog.choices;
  const [upper, lower] = box.slice(-2);
  const mark = CONFIRM_MARKED.find(([, first, second]) => upper === first && lower === second)?.[0];
  const text = box.slice(0, -2).join(' ');
  if (mark === undefined || !text.startsWith('Continue this session as ')) return null;
  const words = CONFIRM_TEXT.exec(text);
  const exact =
    words !== null &&
    words[1] === words[3] &&
    dialog.footer === 'enter to confirm · esc to cancel' &&
    (dialog.below.length === 0 || (dialog.below.length === 1 && dialog.below[0] === KNOWN_BELOW_ACCOUNT_DIALOG));
  return exact ? { startedAs: words[2], loggedInAs: words[1], mark, exact } : { startedAs: '', loggedInAs: '', mark, exact };
}
