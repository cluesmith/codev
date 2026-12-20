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

## 2026-12-20 — CMAP and the architect's two changes

- CMAP iter 1: gemini APPROVE, claude APPROVE (none blocking). Taken: ▔ in NEVER_BELOW_DIALOG and RULE_GLYPHS (also the
  architect's change 2), a dialog → box → dialog reset test, a choices-only test, the RULE comment softened (the 2.1.340
  sign-in fixture already draws ▔). Claude's doubt about "5 of 8 fail without the fix" does not hold: the test never
  imports namesAccountDialog, so it ran on the unfixed code. "Never silently" is bounded to a dialog the gate still
  names `choice`; the PR title and body say so.
- Architect change 1: waiting for task-lfVM's capture of the real 2.1.353 confirming screen before the one push.
- Confirming screen captured by task-lfVM (second throwaway run, choice taken by hand): ▔ top rule again, same words,
  "Go Back" preselected, footer `enter to confirm · esc to cancel`. Copied as
  `fixtures/dialogs/claude-account-confirm-2.1.353-200x40.rows.txt`. It reads exact with the fix; an end-to-end test
  drives both captured screens through the stand-in (Down×3, Enter, Up from "Go Back", Enter → closed). With RULE
  reverted, 5 of the 15 tests fail, these among them. Then the one push.
- Re-review (Codex, via architect): the unknown-look notice now joins the check's one notice through tell() (4-terminal test: one notice, three named + "And 1 more", one WARN line each); stale test header fixed. One push.

## 2026-12-20 — approved and merging

- pr gate approved by the human (relayed by the architect, 01:32Z, covering head 2a351b0). Porch writes its final record, then the merge of exactly the head its task names, on CLEAR.
