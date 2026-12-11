# aspir-2141: conversation view, step 2 (type and answer from the page)

## 2026-12-11: specify

- The architect's brief: the spec file is a short statement that this is step 2 of approved Spec 2136,
  with any change to it flagged at the top; then the plan; then **hold** for the owner's word on the plan.
  First thing to ship: the box, working end to end at phone width. R9 (asks) after. Nothing that runs a
  real Claude Code starts before the architect's word on exact commands, model, directories and cost.
- Read: Spec 2136 and its review, step 1's code, the per-terminal lock, the render gate, the size holder
  (Spec 2202), #2146's dialog guard, the lifecycle reporter.
- Found while reading, now in the spec:
  - Issue 2141's own comment (typing must not take the terminal's size) is answered by the approved
    transport: `line` and `key` are control frames, and only data frames, `resize` and `take` reach the
    size holder. SC2.17 asserts it.
  - R8.6's single look at Claude Code's box can land inside a redraw (about 40% of PTY pieces end in
    one): C1 makes it look between redraws, for up to a second.
  - Stop must not write Esc into the account dialog (#2146): C2. A second Esc at an idle Claude Code
    opens its rewind list, unseen: C3.
  - Under the view, a terminal connection that gave up after six tries has no way back on a phone (its
    Refresh button is covered). Spec detail 2.
  - Claude Code records a long delivered message inside `<pasted_content>` tags. R8.6 writes every long
    or multi-line line as a paste, so a long dictated prompt may reach the model as pasted text. To be
    measured (open question 2).
- Spec review (codex, claude): both REQUEST_CHANGES. Answered in place: part two (R9) is now decided for
  every outcome of the measurement (detail 10); the framing of a long line likewise (detail 11); "settled
  reading" defined by state (detail 8); Stop only when Claude Code shows working (C3, detail 9); Press
  Enter only when the box holds that line (C4); SC2.22-SC2.27 added. Not taken: reusing the mailbox's
  composer-stability clock (#1664) for lines, which is time-based and cannot be tested byte by byte.
- Merged origin/main for PR 2222 (the signalling fix); the two excluded test files are safe again.

## 2026-12-11: plan

- Plan written: nine phases. Phase 1 is one session of a real Claude Code (measurement plus the captures
  later phases replay), on the architect's word. Then Tower's half (the lock's line holder and a settled
  reading; the delivery), the page's half (the channel with no visible change; the box at phone width),
  Stop, #2128, history and guards, the real-Tower suite and contract check.
- Recommended to the owner: two pull requests as two projects (porch merges a project once, at its end);
  answering asks gets its own issue after the measurement.
- Plan review (codex, claude): both REQUEST_CHANGES, all taken. The main ones: every key and line decides
  on a reading taken in the same synchronous step as its write; `store.interrupted()` closes the turn so a
  late report cannot set it working again; a small `TerminalLink` in the main chunk so the input code stays
  in the view's lazy chunk; typed framing capped by the 0.8 s write bound; SC2.19 gets ground truth from
  the box's timeline in phase 1's captures.
- Found: `tower-websocket.ts`'s message handler types any frame whose handling throws into the terminal
  as raw input. The new frames are dispatched outside that `try`, with a test.
- Holding for the owner's word on the plan and the architect's word on phase 1's session. `porch done`
  for the plan waits for that word, so porch does not move to implement.

## 2026-12-11: phase 1, the measurement (on the architect's word, while the plan is with the owner)

- Script 1 (the measurement, `--dangerously-skip-permissions`) stopped at start-up on Claude Code's
  bypass-permissions warning: the scratch run leaves the owner's user settings out, and those carry
  `skipDangerousModePermissionPrompt`. No key sent. The architect's word: the same key in the scratch
  workspace's own settings (done in `measure.mts`), not yet rerun.
- Script 2 (five captures) ran its 5 turns but saved nothing: its privacy scan found the account's plan
  name in a 40-column redraw of the start banner. The guard worked.
- During it Claude Code showed "You're now using usage credits · Your weekly limit resets …": every
  turn is paid from usage credits. Both scripts are held until the owner decides (decision main-236).
- Fixed without running Claude Code: the scrubber is its own module (`scripts/lib/capture-scrub.mts`)
  with tests over invented bytes. It replaces values across frame boundaries, across colour and cursor
  sequences, a plan's words on their own, and the usage notices (time and zone included, also when cut
  short with …). Anything it cannot replace is still found in the drawn rows, and nothing is saved.
- Left behind: two folder-trust entries in `~/.claude.json` (`/private/tmp/c2136-14341/sample-project`,
  `/private/tmp/c2136-14342/sample-project`), untouched.

## 2026-12-11: plan approved (main-235), measurement run (main-236: go on with usage credits)

- `porch done` for the plan after the owner's word; the architect's additions D1–D3 folded into the
  spec (its second table, SC2.28–SC2.29) and the plan (phases 5, 6, 8). origin/main merged with
  PR #2228 (terminal by default, one conversation icon): no conflict.
- Bypass warning: Claude Code ignores `skipDangerousModePermissionPrompt` in a project's own settings;
  it takes it from the `--settings` file, merged for the run only into the reporter's file in the run
  folder. No key ever went to the warning.
- **A fault of mine, reported:** 2.1.345 writes the question dialog's footer in lower case; script 1 did
  not recognise it and sent 12 presses of Ctrl+U/Backspace into it (scratch session, nothing chosen).
  Fixed: unknown dialog footers stop the script with no key; the box is cleared only when Tower's reading
  says it holds typed text.
- **Detail 10: first branch, all three kinds** (permission under an ask rule, question, plan reach
  PermissionRequest, dialog drawn during the hold, the hook's answer taken). Part two = its own project.
- **Detail 11: second branch.** A 1,119-byte six-line paste is recorded in `<pasted_content>`; typed in
  100-byte pieces 15 ms apart with LF for new lines it is recorded as typed. Lines are typed; tab or
  over ~5,000 bytes stays a paste with the note.
- Esc: the turn's prompt goes back into the box, nothing recorded, no Stop hook, Tower serves "working"
  6 s on: #2128 on every such turn. With a queued line, Esc interrupts and the queued line runs.
- Script 2 needed three runs: the scrubber missed the notice drawn word by word with absolute cursor
  moves and in diff-redraw pieces. Now replaced by pieces-in-order matching, with tests; a refused
  capture is kept in the run folder for `--rescrub`. Third run clean; 353 rows read; five captures saved.
- Turns since the owner's word: script 1 20, script 2 10 (plus 5 before the hold): over the ~24 named,
  because of my two faults above.

## 2026-12-11: phase 2, the lock's line holder and the box's reading

- origin/main merged at the start (PR #2227, issue 2210: Refresh asks Tower for a real redraw): no
  conflict, nothing in this step changes.
- `holdSessionToRead(sessionId, kind, hold, { waitMs })` in `session-submit.ts`: joins the chain at once,
  waits at most 2 s for what is ahead (operators too), then answers `busy` having run nothing, its link
  still waiting for what it waited for. `'line'` is not counted as an operator; the view's keys hold as
  `'operator'`. `submitToSession`'s bookkeeping moved into two helpers it now shares (`claimOperator`,
  `joinChain`), behaviour unchanged (104 existing lock tests pass).
- `readBox(session, now)` and `lookForSettledBox(session, until, act, clock)` in
  `conversation/input/composer.ts`. **Plan deviations:** no `agent` argument (only Claude Code terminals
  take lines, detail 6, so the box is always read with its one profile); `lookForSettledBox` calls `act`
  with the settled reading in the same synchronous step, rather than returning it for the caller to act
  on after an `await`.
- **Found building it, decided by me (spec detail 8 amended):** Claude Code draws every dialog (an ask,
  the first-run screens, the account dialog) with the cursor hidden and leaves it hidden while it waits.
  Under detail 8 as written, a dialog would never give a settled reading, and every line or Stop during
  one would answer `busy` instead of naming the screen (Desired State, C2, detail 5, SC2.20). So a
  reading with the cursor hidden counts when it shows one of those screens. It can only refuse: no box.
- **Found in the captures (spec detail 9 notes it, phase 6's to handle):** while text sits in Claude
  Code's box mid-reply, it shows neither the status line nor "esc to interrupt", so that screen does not
  read as working. And the `stop-queued` capture's Esc landed after its turn had ended (the script waited
  for a quiet screen first): it is an Esc at an idle Claude Code, useful for C3.
- Tests: the holder on a fake clock (12); the box over all eleven captures read after every byte of each
  cursor-shown stretch, under a second (each box text read is the typed or delivered text or its start;
  the timelines; working while a turn runs and not after Esc; the permission dialog), the first-run and
  account-dialog recordings named, the settle rules, `lookForSettledBox` (69); `cleanLine` (8).
  Trusting half-drawn frames fails 17 of them.
