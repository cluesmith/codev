# bugfix-2510 thread

## 2026-12-20 — investigate + fix

- Root cause, confirmed: `RULE` in `packages/codev/src/agent-farm/servers/first-run-screens.ts` was `/^─{10,}$/`
  (U+2500, from the 2.1.340 recording). Claude Code 2.1.353 draws the dialog's top edge as `▔` (U+2594), so
  `dialogAtBottom` found no top rule, the heading read empty, and `recognizeDialog` said `choice`. The account-dialog
  check only acts on `account`, and said nothing for `choice` unless it was the #2382 confirming screen.
- Reproduced with task-lfVM's scrubbed capture (200x40, placeholder addresses), copied as
  `__tests__/fixtures/dialogs/claude-account-dialog-2.1.353-200x40.rows.txt`: before the fix 5 of the 8 new tests
  failed (`expected 'choice' to be 'account'`), after it all pass.
- Fix: `RULE` accepts `─` or `▔` runs. The confirming screen goes through the same `dialogAtBottom`, so it is covered
  by the same change (tested on the stand-in with a `▔` rule; the real one was never captured).
- Not silent: new `namesAccountDialog()`. With the setting on, a `choice` dialog whose last 20 lines above the footer
  carry "belongs to another account", or both "Exit Claude Code" and "Change login", gets one WARN log line and one
  notice per appearance (reset when the input box is read again). No keys, no account named.
- Process slip, mine: I wrote the test and fix before running `porch done` on investigate. Reported it in the PR.
- No Tower restart, no account switch: unit tests and fixtures only, per the architect.

## 2026-12-20 — porch `tests` check blocked

- Full suite on this machine: 4 failures in files this PR does not touch. Three were the IDE PATH tests, which used
  `/usr/bin` as "another directory" and fail where Node lives in `/usr/bin` (here). Fixed in place: a stand-in dir.
- The fourth, `conversation/__tests__/stream.test.ts` "a page that stops in the middle of a large window…"
  (`expected 0 to be greater than 6291456`), fails here every run, alone too; Spec 2105 recorded it as passing in CI
  and failing locally. Not a small clear fix and outside this bug, so porch's `tests` check cannot pass here:
  asked the architect.

## 2026-12-20 — unblocked by sibling test fixes (architect's instruction)

- Reverted my own IDE PATH test fix (revert commit, no rewrite) and cherry-picked, so every PR carries identical changes:
  459603ae5 (builder/aspir-2492: IDE PATH tests + the stream.test.ts large-window test), b7c4bbb03 (builder/aspir-2496:
  racy shellper spawn test), 7c55e686c (builder/aspir-2496: flaky comparer test; its thread-file change dropped).
- With them in, stream.test.ts passes here, alone and with the others.
