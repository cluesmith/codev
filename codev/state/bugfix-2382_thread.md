# bugfix-2382 thread

## Investigate (2026-12-15)

- Reproduced with the unit stand-in (`helpers/account-dialog-terminal.ts`) made to draw the confirming screen after
  Tower's Enter, as the architect redrew it from the terminal (footer `enter to confirm · esc to cancel`, a rule above,
  bare `Continue` / `❯ Go Back`, body wrapped to the width). `answerAccountDialog` returned
  `something-else, the screen shows dialog` after the 30 s watch, keys `Down Down Down Enter`: the same words Tower's
  log had on the real machine.
- Root cause: `answer.ts` `watch()` only reads after its Enter (the lock is let go), and judges any screen but the
  input box as `something-else`; `check.ts` `took()` then halts every terminal (`!closed && !byOthers`). Nothing in
  the code knew the choice has a second step. The gate reads the confirming screen as the generic `choice` dialog
  (`recognizeDialog`), since its heading is not the account dialog's.
- No real Claude Code was driven, no log under ~/.agent-farm/logs read (architect's rule); the screen's details are the
  architect's reading, in the issue and in their message.
- Scope: a strict reader for the confirming screen beside `readAccountDialog`, a locked second step in the watch
  (Up, read "Continue" back, Enter), a log line in `check.ts` for a terminal found there, docs. Fits BUGFIX.

## Fix (2026-12-15)

- Asked the architect for what the issue lacked (footer, rule, numbering, width, Tower's log line); they read
  the terminal and answered: footer `enter to confirm · esc to cancel`, rule above, bare choices, 61 columns,
  log said `the screen shows dialog`, one Up moves the mark to "Continue". The stand-ins are drawn from that.
- `readAccountConfirm` (first-run-screens.ts): the box from the rule to the footer, its last two lines the two
  choices with one mark, the rest joined with spaces and matched whole against the recorded words; `exact`
  needs the same account in heading and words, the recorded footer, nothing below but the known panel line.
- `answer.ts` watch: while the confirming screen is up the width stays (it is not "gone"). Once, when it reads
  it (exact, or quiet): takes the lock again (operator, no wait; busy means look again, nothing sent), reads
  it again under the lock, then refuses on any input since Tower's own Enter, an attach, other words, other
  accounts, a mark not on "Go Back". Up; reads "Continue" back in the same step as the Enter; stops at the
  hold's end or on a changed screen. A stop is `something-else` (the first Enter was taken), so the halt holds.
- `check.ts`: a terminal found at the confirming screen outside an attempt is logged once as left to a person.
- Regression: 31 unit cases in `bugfix-2382-account-confirm.test.ts`; against the pre-fix answer/check all 15
  answer/check cases fail. Plus one trial-Tower e2e case at 61 columns.
