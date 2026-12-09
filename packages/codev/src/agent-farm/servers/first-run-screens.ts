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
 */

import type { FirstRunScreen } from '@cluesmith/codev-sdk/hold-verdict';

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
