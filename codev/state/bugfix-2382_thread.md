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
- Regression: 38 unit cases in `bugfix-2382-account-confirm.test.ts`; against the pre-fix answer/check all 15
  answer/check cases fail. Plus one trial-Tower e2e case at 61 columns.

## PR (2026-12-15)

- PR #2384. Trial-Tower e2e: 6 of 6 (the new 61-column case included); porch build and full unit suite passed.
- CMAP: codex APPROVE, claude APPROVE (both HIGH). Claude's nits fixed (this count, the type imported). Its
  comments kept as designed, answered on the PR: the halt after someone's input at the confirming screen (the
  first choice was already taken; the issue keeps the halt), the watch window restarting at the second Enter
  (the box gets a full window after the key that should bring it; a realistic worst case is ~31 s), and a
  confirming screen with its rule scrolled off (read as unknown, so left with the halt: the safe direction,
  and the first screen needs its rule too).

## CI failure on the gate head, first run (2026-12-15)

- Tower Integration Tests failed on my new e2e case: its terminal was answered and closed, but it asserted that
  the trial Tower's whole log had no "Tower stopped answering", and an earlier case had halted Tower. That case
  (the phone-width one) ends its terminal as soon as its width comes back; the watch puts the width back once the
  screen is quiet without the dialog, a moment before it reads the input box, so the attempt ended as "the session
  ended" and halted. The halt is cleared by a check without the setting: case 3's `set(null)`. The line is written
  only when a check sees a dialog while halted: on CI the first check over case 3's terminals came before that
  clearing, locally after it. So it depended on order and timing.
- Fixed in the tests: my case asserts its own terminal's outcome line in the log written since it began; the
  last case (pre-existing) asserts its own halt line, naming its own two terminals, the same way; the phone-width
  case waits for its outcome before ending its terminal, so it no longer halts Tower for the cases after it. The
  first case's whole-log read stays: that no account is in the log is a property of all of it.
- The architect replayed the real confirming screen from the terminal's own output at 61 columns through
  `readAccountConfirm`: exact, mark go-back, then continue.

## Gate and merge (2026-12-16)

- All 11 PR checks passed on 581bc9232, first run. The owner approved the PR through the Attention page; the
  architect relayed it, and I ran `porch approve bugfix-2382 pr --a-human-explicitly-approved-this`.
- Merge: as porch's merge task names it, once `codev check pr 2384` is CLEAR on the head carrying porch's final
  record (this entry with it). No code after the gate.
