/**
 * Spec 2337: the notices on Claude Code's screen that a script driving a real session never answers or
 * carries on past (the contract check, the image session, the live captures). Kept apart from
 * `claude-session.mts`, which needs the build, so that it is unit-tested on its own.
 */

/**
 * What a screen may show that no script answers or carries on past, each with what it is called in the
 * run's report (never the words themselves, which can hold an account fact). A notice printed among the
 * replies counts as much as a dialog: Spec 2337's real run met both. On 2.1.347, "You've used N% of your
 * weekly limit · resets …", "Claude can't use thinking from another organization", "This session belongs to
 * another account, so nothing was sent" and then that account's dialog. Each is a notice's or a dialog's
 * phrase, never a settings row's: 2.1.346's `/config` lists "Continue automatically at usage limit", which
 * none matches.
 */
const NOT_OURS: ReadonlyArray<readonly [string, RegExp]> = [
  ['a usage or limit notice', /limit reached|reached (?:your|the) (?:usage )?limit|rate limit|used \d+% of your|extra usage|out of credits|(?:buy|add|using) credits|credit balance/i],
  ['an account notice', /another account|another organi[sz]ation|logged in as/i],
  ['a sign-in notice', /sign in to|signed out|please log ?in|run \/login|log ?in again|login expired/i],
  ['an update notice', /update available|update now|upgrade to/i],
];

/** What `rows` show that no script may carry on past, as the report names it, or null. Rows are read as one text, so a phrase wrapped over two still counts. */
export function notOurs(rows: readonly string[]): string | null {
  const text = rows.join(' ').replace(/\s+/gu, ' ');
  return NOT_OURS.find(([, words]) => words.test(text))?.[0] ?? null;
}
