/**
 * Closing a panel Claude Code opened, for the release contract check (Issue #2290).
 *
 * One Esc does not always close one. 2.1.346's `/config` opens with its search field focused, and the
 * footer says what Esc does there: "esc to go back". The first Esc moves to the list, where the footer
 * reads "esc to close"; only the next one closes the panel.
 */

/** A menu's footer: what a full-screen menu or panel offers to leave it. */
export const MENU_FOOTER = /esc to (?:cancel|exit|go back|close)|enter to (?:select|confirm)/i;

const CLOSES = /\besc to close\b/i;

/** The last row that reads as a menu's footer, or null. */
function footerOf(rows: readonly string[]): string | null {
  return rows.findLast(row => MENU_FOOTER.test(row)) ?? null;
}

/**
 * Whether a panel still open after one Esc may have a second: only when the first changed its footer, and
 * the footer now says that Esc closes. `before` and `after` are the settled screens around the first Esc.
 * Anything else (a screen that did not change, another footer, none) is not answered with a second key.
 */
export function secondEscCloses(before: readonly string[], after: readonly string[]): boolean {
  const now = footerOf(after);
  return now !== null && CLOSES.test(now) && now !== footerOf(before);
}
