# Plan: Tower answers Claude Code's account dialog on a machine setting

**Specification**: [codev/specs/2320-tower-answers-claude-code-s-th.md](../specs/2320-tower-answers-claude-code-s-th.md)

## Executive Summary

The spec's Approach 1: one small part of Tower looks at each live terminal every 10 seconds while the
setting is present, and answers the dialog one key at a time, each key written in the same step as the
reading that allows it.

It is built in five steps, each on what the one before delivered:

1. the setting, and a strict reading of the dialog on top of the recogniser Tower has;
2. a terminal made wide for a moment and put back, on top of the one-row resize Tower already does;
3. one answer, from the checks before the first key to the outcome, with its record file;
4. the 10-second check, the rules on when not to answer, and what is said, wired into Tower;
5. the whole path on a trial Tower with a stand-in program, and the documentation.

Until step 4 nothing in Tower calls any of it, so steps 1 to 3 change no behaviour.

### What the round costs

Measured on the development machine with the code that exists (`peekRecognisedScreen`, 80 screens, 50
rounds):

| 80 terminals | One round |
|---|---|
| none at the dialog, 168x83 each | 17 ms |
| all at the dialog, 98x46 each | 19 ms |

That is about 0.2 ms a terminal, so every 10 seconds about 0.2% of one core. The round gives way to
Tower's other work between terminals, so nothing waits for more than one screen. A terminal whose output
is still being parsed is skipped, not waited for. With the setting absent a check reads one small config
file and nothing else. Step 4 measures the finished check the same way, and the review reports it.

### There is no periodic reading to share

Looked for, as the architect asked. Tower's timers and what they read:

- `servers/mailbox-delivery.ts`, 1.5 s: the screens of agents with a held message only;
- `servers/agent-state/liveness.ts`, 5 s: the process list, no screens;
- `servers/sign-in-gate.ts`, 30 s: only while a start is held back;
- the rest (`tower-server.ts`: partials, sweeps, SSE, harness checks, load, tokens) read no screen.

An agent's state and the Stuck item (#2294: "no timer") are read off the screen when a page asks. So the
check has a timer of its own.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "setting_and_reading", "title": "The setting and a strict reading of the dialog"},
    {"id": "temporary_width", "title": "A terminal made wide for a moment and put back"},
    {"id": "answer_and_record", "title": "One answer: checks, keys, outcome, record"},
    {"id": "check_and_say", "title": "The 10-second check, its rules, and what is said"},
    {"id": "trial_and_docs", "title": "The whole path on a trial Tower, and the documentation"}
  ]
}
```

Paths below are under `packages/codev/src/` unless they begin with `codev`.

## Phase Breakdown

### Phase 1: The setting and a strict reading of the dialog

**Dependencies**: None

#### Objective

Tower can read the setting (R1), and can say of a screen whether it is exactly the recorded dialog, which
accounts it names and where the mark is (R2).

#### Files to Create / Modify

- `lib/config.ts`: `tower.claudeAccountDialog?: { choose: string; accounts: string[] }`, the one
  supported `choose`, and its check in `validateTowerConfig`. Messages name the key and never quote the
  value, as `reportTimeExclude`'s does not.
- `agent-farm/servers/first-run-screens.ts`: `dialogAtBottom` also returns the lines from the top rule to
  the footer and the lines below the footer. New `readAccountDialog(harness, screenText)`: null unless
  `recognizeDialog` says `account`; otherwise the two accounts as shown, the mark's choice, and `exact`,
  which is R2's eight lines. No second recogniser: both start from `dialogAtBottom`.
- `agent-farm/servers/render-gate.ts`: `readAccountDialogOn(term, rows, app)`, over the same
  `screenLines` the gate reads, which it exports for the record's screen text.
- `agent-farm/servers/recognised-screen.ts`: `lockedAccountDialog(session, agent)`: the gate's own
  verdict (and the agent's profile) and then the strict reading, both from one `peek()`. Answers the
  reading, `none` or `unread`. Never waits, so a key can be written in the same step.
- `agent-farm/__tests__/spec-2320-account-dialog-reading.test.ts`,
  `agent-farm/__tests__/spec-2320-account-dialog-setting.test.ts` (new).

#### Deliverables

- [ ] The setting's type and check
- [ ] The strict reading, and its synchronous form for use under the lock
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Both recorded screens, and the one with the known line under it, read `exact` with the mark on Exit
      and the recorded accounts.
- [ ] Not exact: each of the eight lines changed in turn; a fifth choice; a missing one; another order;
      numbered choices; another footer; an unknown line under the footer; accounts that differ between
      lines; line 7 wrapped, and cut; the mark on no choice or on two. Null: the quoted dialog; the same
      text under another app.
- [ ] The mark is read on each of the four choices.
- [ ] Every malformed form of the setting throws, names `tower.claudeAccountDialog`, and the message
      holds no account. Absent and an empty list are valid. A project's config that sets it changes
      nothing (`loadMachineConfig` reads no project file).
- [ ] The existing dialog tests (#2146, #2286) pass unchanged.

#### Test Plan

Unit, from the recorded fixtures through a real `SessionScreen`, and from variants written from them in
the test (the fixtures folder's own list is asserted by an existing test, so no file is added there). The
setting's tests write a machine config in a scratch home, as `spec-2041-machine-manager-config.test.ts`
does.

### Phase 2: A terminal made wide for a moment and put back

**Dependencies**: None (used by Phase 3)

#### Objective

A terminal can be given more columns for a moment without anything else taking that for its size (R3).

#### Files to Create / Modify

- `terminal/pty-session.ts`: `widen(cols, timing)`. It refuses (null) while a nudge or redraw is in
  progress, the process is not running, or the resize cannot be sent. Otherwise it applies the columns
  with `applyGeometry`, marks the session as at a temporary size (the flag the one-row resize uses, so
  `settledSize` keeps telling windows their own size and no nudge starts meanwhile), and waits for the
  program's redraw and its end with `waitForOutputAfter` and `waitForQuiet`. Its timing is its own, not
  the nudge's: at most 1.5 seconds to the first output and 2 seconds in all. It returns:
  - `drew`: whether the program drew anything;
  - `stands()`: whether the size is still the one applied, with no resize since (`committedResizes`);
  - `restore()`: back to the requested size through `restoreRequestedGeometry`, with `retryRestore` when
    that fails. It may be called twice.
- `terminal/size-holder.ts`: `heldByAttach`, whether an `afx attach` holds the size.
- `terminal/__tests__/pty-session-widen.test.ts` (new); `terminal/__tests__/size-holder.test.ts` (one
  case).

#### Deliverables

- [ ] `widen` and its handle
- [ ] `heldByAttach`
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Widening sends one resize, windows get no `size` frame, and `settledSize` stays the window's.
- [ ] `restore()` sends the size last requested. If a window resized meanwhile, that size stands, is not
      undone, and `stands()` is false.
- [ ] A window that reports the size it already had during the widening does not end it and is right
      after it.
- [ ] A restore that cannot be sent is retried and then left outstanding for the next attach, as the
      nudge's is.
- [ ] A reconnect to the session process during the widening puts the requested size back, and
      `stands()` is false.
- [ ] No nudge and no viewer redraw runs while it stands; both run after it.
- [ ] The repaint-nudge, resize and size-holder suites pass unchanged.

#### Test Plan

Unit, with the fake session-process client the repaint-nudge tests use and their short timings.

#### What survives a restart

If Tower stops in an orderly way, Phase 4's stop puts the width back first. If it is killed, the session
process stays wide, and the new Tower takes the size it finds as the size. The first window to open the
terminal sets its own. Nothing else depends on it.

### Phase 3: One answer: checks, keys, outcome, record

**Dependencies**: Phases 1 and 2

#### Objective

Given one terminal and the setting, Tower answers the dialog or says why not (R3, R5, R6, R7, R9). Nothing
calls it yet.

#### Files to Create / Modify

- `agent-farm/servers/account-dialog/answer.ts` (new): `answerAccountDialog(terminal, accounts, deps)`.
- `agent-farm/servers/account-dialog/record.ts` (new): the record file.
- `agent-farm/servers/session-submit.ts`: header only. `holdSessionToRead` gains a holder that keeps the
  lock up to 5 seconds, and the text that says every holder is under 2 seconds must say so.
- `agent-farm/__tests__/spec-2320-account-dialog-answer.test.ts`,
  `agent-farm/__tests__/spec-2320-account-dialog-record.test.ts` (new).

#### How it goes

1. **Look**, without the lock: the reading, the account (whole, or the beginning of a listed one when the
   dialog is not exact and the terminal has fewer than 168 columns), the two accounts differing, the mark
   on Exit, no input for 5 seconds (`lastInputAt`), no attach holding the size. A "no" here is a reason to
   leave it, and nothing is opened or sent.
2. **Open the record.** On failure, leave it.
3. **Hold the lock** with `holdSessionToRead(id, 'operator', …)`, only if `isSubmissionInFlight` says it
   is free in the same step. The 5 seconds start here.
4. **Widen** where needed (Phase 2), 2 seconds at most. No redraw, or `stands()` false: put back, answer
   "could not read".
5. **Look again**, every check of 1 in full, then the screen goes into the record. With less than 2.5 of
   the 5 seconds left, put back and answer "look again later": a first key must leave time for the rest.
6. **Down, three times.** Before each key, in one synchronous step: the reading is exact with the same
   accounts, the mark is where it must be, `inputSeq` is what it was right after Tower's last key,
   `watchBypasses` saw nothing pass the lock, no attach holds the size, the size has not changed, the
   session runs, Tower is not stopping, the 5 seconds are not over. Then the write. Between keys it looks
   every 50 ms. The mark still on the line before means wait; anything else that is not the expected
   screen stops the attempt once the terminal has been quiet for 150 ms, so a frame half drawn is not
   taken for a change.
7. **Enter**, in the same step as the reading that shows the mark on the last choice. The lock is let go.
8. **Watch**, reading only, for up to 30 seconds: `closed` (no recognised screen, and `readBox` finds the
   input box), `still there`, `something else`. The width goes back as soon as the dialog is gone, or
   when the watch ends.
9. 30 seconds after the Enter the screen is written once more when the outcome came earlier.

The result says which of these it was: look again later; left, with the reason; could not read it wide;
not finished, with the progress; or an attempt, with its outcome and whether someone's own input or resize
stopped it.

**How the lock is let go in time.** No wait inside the hold is open-ended: the widening ends by itself
after 2 seconds, the loop looks with `peek()` and never waits for the screen, and each turn of it begins
by asking whether the 5 seconds are over. The hold is not raced against a timer instead, because the
loser of such a race would still be running with the lock gone, and could write.

**When the time runs out after a Down.** The dialog is as it was, or has Tower's own mark move in it, and
nothing was chosen. The answer then returns `not finished` with its progress: how many Downs it sent, the
two accounts, and the `inputSeq` right after the last one. Given that progress at a later check, the same
code starts from there: the mark must be as many choices down as Downs were sent (so every one has
landed), the accounts and `inputSeq` the same. With no progress the number is 0, which is "the mark on
Exit", so there is one rule and not two. In a narrow terminal the marked choice may be wrapped, so after two
Downs the mark is judged on the widened screen. It does not stop Tower answering the others (spec R8).

**Where the terminal's log stood** is `PtySession.diskLogLength`, which exists, with the log's file name
and the time. The log starts again at 0 when it is rotated (50 MB); the record then says the second
number is smaller than the first because of that, and that the first part is in `<id>.log.1`.

Tower's keys are written as any outside write is, so they count as input. Right after each one Tower
takes the new `inputSeq` as its own, in the same step, so any other input shows. No new kind of write is
added to `PtySession`.

#### Deliverables

- [ ] The answer and its result
- [ ] The record: created 0600, an existing file set to 0600, refused when it is not an ordinary file
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] The terminal receives exactly `ESC [ B` three times and `CR`, in that order, each only after the
      screen showed the mark move, from the recorded screens and from 47 and 70 columns after a widening.
- [ ] Nothing at all is sent when any check of step 1 fails, the record cannot be opened, the lock is
      held, or the widened screen is not exact.
- [ ] No further key, Enter included, after: the mark not moving, moving two lines or back; the dialog
      closing, changing a word or an account; input through Tower; a write that passed the lock; an attach
      taking the size; a window's resize; the session ending; a failed write; 5 seconds.
- [ ] The hold never lasts longer than 5 seconds and one look (50 ms): for a program that redraws late
      after the widening, one that never does, and one that stops answering after the first and the second
      Down. The first key is not sent with less than 2.5 seconds left.
- [ ] Time running out after one Down, after two, and after three: given its progress, the next call sends
      only the keys still missing. It sends nothing while a Down has not landed, after other input, with
      the mark elsewhere, or with other accounts.
- [ ] While it holds the lock a delivery declines (`trySubmitToSession` is false) and an operator's write
      waits for it. The lock is free during the 30-second watch.
- [ ] The width is put back in every ending, and after an Enter not before the dialog has gone.
- [ ] Each outcome of R7 is told apart: an empty box, a box with text, the dialog still there, another
      dialog, a sign-in screen, an unreadable screen, an ended session.
- [ ] The record holds what R9 lists, and is 0600 also when it was there with wider access (POSIX; on
      Windows the test checks the content only).

#### Test Plan

Unit, with a scripted screen: a real `SessionScreen` fed the recorded bytes, and a fake terminal that
answers each Down by redrawing in Claude Code's own byte form, with a clock the test moves. Each of the
conditions above is one case. The lock is the real `session-submit.ts`.

### Phase 4: The 10-second check, its rules, and what is said

**Dependencies**: Phase 3

#### Objective

With the setting present, Tower answers dialogs by itself, once each, and says so (R4, R8, R10). After
this phase the feature works.

#### Files to Create / Modify

- `agent-farm/servers/account-dialog/check.ts` (new): `AccountDialogCheck`, with its timer, its memory
  and its words; `startAccountDialogCheck` and `stopAccountDialogCheck`.
- `agent-farm/servers/mailbox-wiring.ts`: `screenPeers` is exported, and not changed: what it says of the
  Machine Manager also goes into the held-mail notice's count. The check itself names a terminal that no
  workspace owns with `resolveAgentForSession`, which knows the Machine Manager.
- `agent-farm/servers/tower-server.ts`: start after the reconcile and before boot completes, beside the
  sign-in gate; stop in the shutdown, before the terminals go. The interval is 10 seconds, or
  `CODEV_ACCOUNT_DIALOG_CHECK_MS` for a test Tower, as `SHELLPER_HUSK_GRACE_MS` is for the husk sweep.
- `agent-farm/__tests__/spec-2320-account-dialog-check.test.ts` (new).

#### The rules, as kept in memory

For each terminal: whether this appearance was attempted, its unfinished progress, how often it was tried
and widened (three each), when the last attempt was, and the reason last logged. For the machine: whether Tower has stopped answering, after which agent,
and the setting it stopped under. The appearance ends when a check, or the watch of Phase 3, has read the
input box. An entry goes with its terminal. The setting is compared by its choice and its set of accounts
in lower case.

#### Deliverables

- [ ] The check, wired into Tower's start and stop
- [ ] The log lines and the two notices
- [ ] The measured cost of the finished check with 80 terminals, for the review
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Setting absent: no terminal is listed, no screen is read and nothing is logged, over several checks
      (the test's terminals fail if touched).
- [ ] Setting added while dialogs are up: they are answered at the next check, one after another, and a
      check that is still running is not started again.
- [ ] One attempt for an appearance, for each outcome. A dialog back within 10 minutes is left, recorded
      and logged; after 10 minutes it is answered.
- [ ] After an outcome that is not `closed`, no other terminal is answered, until the choice or the set of
      accounts changes or the setting is removed and put back. Not so after someone's own input or resize,
      nor when the time ran out with the dialog otherwise unchanged. That one is gone on with at the next
      checks, three tries in all, and then left with a notice.
- [ ] Three widenings that could not be read, no fourth, and then the notice of R10 once.
- [ ] One notice for a check with keys sent, naming at most three agents and counting the rest. No log
      line and no notice holds an account, for every reason and outcome, and for a config file that does
      not parse (the parser's own message can quote the file, so it is not passed on).
- [ ] Each reason for leaving is logged once, and again when it changes.
- [ ] `stop` during an answer: no further key, the width put back, no timer left.
- [ ] `afx send`, `afx interrupt`, `afx send --interrupt` and the conversation view's line and keys are
      held or refused at the dialog with the same words with the setting present, and write nothing: the
      existing route tests' cases for this dialog, run with the setting in the machine config.

#### Test Plan

Unit, with Phase 3's fake terminals, an injected setting reader, clock, log and notifier. Files:
the check's test above, and a case each in `tower-routes.test.ts` and the conversation input's tests for
the last criterion.

### Phase 5: The whole path on a trial Tower, and the documentation

**Dependencies**: Phase 4

#### Objective

The user's path works in a real Tower with real terminals, and the setting is documented.

#### Files to Create / Modify

- `agent-farm/__tests__/helpers/account-dialog-stand-in.mjs` (new): a program run under the name `claude`
  that draws the recorded dialog in Claude Code's byte form at the terminal's width (the last choice
  wrapped when narrow), redraws whole on a resize, moves its mark on Down, and writes every byte it is
  sent and every resize it sees to a file. Enter on the last choice closes the dialog and draws an input
  box; Enter on Exit ends it. It can be told to ignore the Enter or not to redraw.
- `agent-farm/__tests__/helpers/machine-manager-test-tower.ts`: `claudeNamedStub` takes the script to run
  (today it is fixed to the Machine Manager's). The gate knows an app by its command's name, so a wrapper
  called `claude` is read as Claude Code, for the Machine Manager and for a workspace's architects alike.
- `agent-farm/__tests__/spec-2320-account-dialog.e2e.test.ts` (new), on `TestTower`
  (`helpers/machine-manager-test-tower.ts`): its own port, agent-farm folder, socket folder and home.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`: the
  section R14 asks for, beside `tower.quotaCalls`, and one sentence where this dialog is described.
- `codev/resources/arch.md`: the "Claude Code dialogs" paragraph, the `afx attach` sentence of the write
  lock paragraph if it needs it, and the temporary width in "One size, one holder".
- `codev/reviews/2320-tower-answers-claude-code-s-th/` for the screenshots.

The `afx` skill and the refusal words do not change, so no skill hash changes.

#### Deliverables

- [ ] The trial-Tower test
- [ ] The documentation, in both trees
- [ ] Screenshots at phone width first: the notice, and a phone-width window during and after a widening
- [ ] The Windows workflow and the dashboard browser suite run on the branch

#### Acceptance Criteria

- [ ] Account listed: the stand-in's file holds exactly the four keys, once. Absent or not listed: it
      holds nothing.
- [ ] At 47 columns with a window connected: the same four keys, the sizes the program saw are the
      window's, 168, and the window's again, and the window got no `size` frame for it.
- [ ] A window resizes during the widening: its size stands and no further key comes.
- [ ] A message sent while the dialog is up is held, and delivered once after it has closed.
- [ ] Added to the machine's config while Tower runs, the setting takes effect without a restart.
- [ ] A key written straight to the session process, as `afx attach` writes, during the sequence moves the
      mark, and no Enter follows.
- [ ] The record is there after the attempt, with both screens.
- [ ] No process is left running from the test's folders.

#### Test Plan

One trial Tower for the whole file, with several terminals, and a 1-second check, so it adds well under a
minute to the job. The file's access, the retention and the project's config are left to the unit tests
of Phases 1 and 3, which settle them.

The e2e file runs in CI's "Tower integration tests" (Linux) and here as a single file. It is skipped on
native Windows, as every `TestTower` test is; the unit tests of Phases 1 to 4 run there in the workflow's
unit suite. Screenshots come from a trial Tower in a browser, never the machine's own.

## Success criteria and their tests

| Spec criterion | Where |
|---|---|
| Absent: nothing sent, read, logged or shown | check test; e2e |
| Listed: exactly the four keys, once | answer test; e2e |
| Not listed: nothing, same words | check test; e2e |
| Which screens are acted on | reading test |
| Narrow: 47 and 70 columns | answer test; e2e at 47 |
| A window's own resize | widen test; answer test; e2e |
| Change, input, resize or attach between keys | answer test; e2e for the attach |
| One attempt; back within 10 minutes | check test |
| No other terminal after a bad outcome, and the exception | check test |
| Record, log line, notice, no account, file access | record test; check test; e2e for the record |
| Machine config only, read each time | setting test; e2e for the second |
| Other writers unchanged | check phase's route and conversation cases |
| Held message delivered once | e2e |
| Windows | the workflow run |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The temporary-size flag is shared by three users (nudge, viewer redraw, widening) and one clears it for another | Medium | Medium | Each refuses to start while it is set, and only its setter clears it; a test for each pair |
| A window's "same size" report during the widening is taken for a change | Low | Low | `settledSize` is the window's own size throughout; a test |
| #2310 changes `footerAtBottom`'s signature and the gate around it | High | Low | One call site here; main is merged in as it lands and both suites run again |
| #2294 moves code out of `mailbox-wiring.ts` | High | Low | Only `screenPeers` is used from there |
| #2300 rewrites `interrupt-enter.ts` and parts of `session-submit.ts` | High | Low | Nothing is called from the first; the second is a header change |
| The fake terminal agrees with the code and not with Claude Code | Medium | Medium | It draws in the recorded byte form. What was never recorded (Down, the Enter's effect) is named in the spec's assumptions and fails to "no key" |
| A busy machine redraws slower than the limits, before the first key | Medium | Low | Nothing is sent; looked at again, up to three times where a widening was needed |
| The same after a Down, so the mark is off "Exit" | Low | Low | At least 2.5 seconds for three small redraws; the attempt is gone on with at later checks, three tries in all; it does not stop Tower answering the others |
| A late Down lands after Tower's last reading and moves the mark off the choice before the Enter | Very low | High | No key is sent while a Down has not been seen to land, so no Down is ever outstanding when the Enter goes |

## Documentation Updates

Command reference in both trees, `arch.md` (Phase 5). Lessons, if any, in the review.
