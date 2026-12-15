# Review: Tower answers Claude Code's account dialog on a machine setting

## Summary

With `tower.claudeAccountDialog` in the machine's own config, Tower now answers Claude Code's "This
session belongs to another account" dialog by taking "Continue, and don't ask again", for the accounts the
person listed. It sends one key at a time, and writes each key in the same step as the reading of the
screen that allows it. It does this once for each time the dialog appears. Without the setting nothing
changes. The work came in five plan phases: the setting and a strict reading; a terminal made wide for a
moment; one answer with its record; the 10-second check with its rules and notices; and a trial-Tower test
with the docs. Every agent writer still refuses the dialog, as before.

## Spec Compliance

- [x] Setting absent: no key, no screen read, nothing logged or shown beyond today (Phase 4: check test
      "lists no terminal, reads no screen and says nothing", whose terminals fail if touched; Phase 5: e2e,
      several checks with the dialog up and nothing sent).
- [x] Setting present, account listed: the program receives exactly Down, Down, Down, Enter, once (Phase 3
      answer test; Phase 5 e2e, where the stand-in reports the mark at 0, 1, 2, 3 as each key arrived).
- [x] Account not listed: nothing is received, and Tower says the same words about the agent as without the
      setting (Phase 3 answer test; Phase 5 e2e; Phase 4 route case).
- [x] Which screens are acted on: both recorded sizes and the known line under the dialog are acted on.
      Every variant in the criterion gets no key (Phase 1 reading test, plus the wide-terminal cases in the
      Phase 3 answer test).
- [x] Narrow terminals (47 and 70 columns): the same four keys, after one redraw at 168, and then the
      window's own size again. No redraw means no key, the size goes back, and after three tries a notice
      says to open a wider window (Phase 2 widen test, Phase 3 answer test, Phase 4 check test; Phase 5 e2e
      at 47 columns).
- [x] A window's own resize during the widening applies, stays, and stops the keys (Phase 2 widen test;
      Phase 3 "a window resizing it between two keys").
- [x] No further key, Enter included, when the dialog changes, the mark moves elsewhere, the size changes or
      input arrives between two keys. No key at all while an `afx attach` holds the size (Phase 3 answer
      test, each case after Down 1 and after Down 2).
- [x] One attempt per appearance, also when it ends "still there" or "stopped". A dialog that comes back
      within 10 minutes is left; after that it is answered (Phase 4 check test; Phase 5 e2e "back at once").
- [x] An attempt whose time ran out after one or two Downs is finished at a later check with only the missing
      keys. It is not gone on with while a Down has not landed, after anyone's input, with the mark elsewhere,
      or past three tries (Phase 3 answer test; Phase 4 check test).
- [x] After an outcome other than "closed", no other terminal is answered until the setting changes in
      meaning or is removed and put back. The exceptions are someone else's input or resize, and a time-out
      (Phase 4 check test; Phase 5 e2e).
- [x] Each attempt leaves a record with the screens before and after, a log line and a notice. No log line
      or notice holds an account. The record is 0600, including when the file already existed with wider
      access (Phase 3 record test; Phase 4 check test; Phase 5 e2e checks the mode and that `example.com`
      appears in neither the log nor the notices).
- [x] A project's config that sets the key has no effect, and an edit to the machine's config takes effect at
      the next check (Phase 1 setting test; Phase 5 e2e, where the setting is added while Tower runs).
- [x] With the setting present, `afx send`, `afx interrupt`, `afx send --interrupt` and the conversation view
      are held or refused with the same words, and write nothing (Phase 4: a case in `tower-routes.test.ts`
      and in the conversation input's `keys.test.ts`).
- [x] A message held while the dialog was up is delivered once after it closes, onto an empty input box
      (Phase 5 e2e: every byte of the message arrived while the input box was on the screen).
- [ ] The terminal and gate suites pass on Windows on this branch: the on-demand Windows workflow is
      dispatched on the PR's head, and its run is linked in the PR.

Measured cost of the finished check, 80 terminals (the plan's deliverable): about 16 ms median per check
with no dialog up, and about 43 ms with all 80 at the dialog, every 10 seconds. With the setting absent a
check reads the config file and nothing else.

Screenshots, at phone width (390×844), from a throwaway Tower whose Machine Manager is the stand-in
program. The page says "Starting (claude)." because the stand-in never reports ready; that is not part of
this change. The stand-in received Down, Down, Down, Enter and nothing else:

1. The dialog, its last choice wrapped at 53 columns:
   ![before](2320-tower-answers-claude-code-s-th/1-phone-dialog-before.png)
2. While Tower has the terminal at 168 columns, drawn wrapped in the narrow window, with the mark moving:
   ![during](2320-tower-answers-claude-code-s-th/2-phone-during-widening.png)
3. After: the input box back at 53 columns, and the notice "Claude Code's account dialog: the Machine
   Manager: answered, and the dialog closed.":
   ![after](2320-tower-answers-claude-code-s-th/3-phone-after-notice.png)

## Deviations from Plan

- **An attempt cut short by time is gone on with** (the architect's idea, added to spec R5/R8 and to the plan
  before Phase 3). Tower knows how many Downs it sent and saw land, so at a later check it goes on from
  there, but only if the mark is exactly there, nothing else was put into the terminal, and every Down has
  landed. That makes three tries for one appearance. Such a time-out does not stop Tower answering other
  terminals.
- **Phase 5's e2e covers less than the plan listed.** Two of its listed cases are covered by unit tests on a
  real `SessionScreen` and the real lock instead: a window resizing during the widening (widen test, and
  the answer test's "between two keys"), and a key from an `afx attach` that moves the mark during the
  sequence (the answer test's "the mark jumping two choices"). The e2e has five cases: absent, then added
  with the dialog already up; phone width; not listed, moved mark and reworded choice; a held message; and
  the stop after a dialog that stayed.
- **Phase 5's docs did not touch the `afx` skill**, as planned, so no skill hash changed.
- **In review:** the record now names the terminal's own log file beside its byte position and says where
  the part before a rotation is (`<id>.log.1`), as the plan said it would. The code had only the number. I
  also added two sentences to `arch.md`: the temporary width in "One size, one holder", which the plan
  listed but Phase 5 had missed, and the exceptions to the machine-wide stop.
- **Screenshots of the Stuck item** before and after are not taken: #2294's Stuck item is not on `main`
  yet. The three phone-width screenshots of the dialog, the widening and the notice are taken.
- **Two test-only cherry-picks**, on the architect's word, for flaky tests that blocked porch's checks (see
  Flaky Tests): `bugfix-1871-cloud-identity` (69f5446e0, from builder/aspir-2294; `main` now has the same
  file via #2318, so it is a no-op after the merge) and `bugfix-2193-clean-stop` (975d36f61, from the same
  branch; `main` now carries the same file too, so after the merge of d6836b86f neither changes anything).

## Consultation Feedback

This workspace's `porch.consultation` runs two reviewers, Codex and Claude. Gemini was not run. Implement
phases had no consultation, which is ASPIR's default.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `afx attach` writes straight to the session process, past the lock and the input counter →
  **Addressed**: an attach that holds the terminal's size keeps Tower from starting (R5) and stops it
  between keys (R6). The case that remains, a key typed in an idle attach in the milliseconds before the
  Enter, is stated as accepted in R6 and in Risks.
- **Concern**: "nothing able to run between them" overstated what the lock covers → **Addressed**: R6 now
  says nothing *in Tower* can run between a reading and its key, and lists which writers are covered, which
  are only seen, and which are not seen.
- **Concern**: the success criterion left out R8's exception → **Addressed**.
- **Concern**: the record's "user only" access was untested → **Addressed**: R9 covers creation, an existing
  file, a path that is not an ordinary file, and Windows, and these are now in the criteria.
- **Concern**: "setting changed" was unclear → **Addressed**: another choice or another set of accounts.
- **Concern**: the same screen stored twice → **Addressed**: an outcome decided at 30 seconds is stored once.

#### Claude (REQUEST_CHANGES)
- **Concern**: a 5 s hold is longer than the 2 s that other holders keep to → **Addressed** by stating it:
  Tower holds the lock as an operator does, for at most 5 s, and R6 says what each other writer sees. It is
  not cut under 2 s, because the widening has to fit inside it. The architect agreed.
- **Concern**: the spec described #2294's Stuck item as if it were today's behaviour → **Addressed**: R13
  says what "the Stuck item" means until #2294 lands.
- **Concern**: the machine-wide stop is lost on a restart → **Addressed**: stated and accepted in Risks.
- **Concern**: the same address on both account lines → **Addressed**: Tower leaves that dialog (R2).
- **Concern**: the shipped words "no key may be sent to it" → **Addressed**: R12 keeps them and says why
  they stay true for agents.
- **Concern**: 0600 is new, not inherited → **Addressed**: R9 says so, and what it means on Windows.
- **Comment**: read only terminals whose verdict Tower already remembers → **Rebutted**: that verdict exists
  only for agents with held mail or a page open, so dialogs would be missed. Reading every terminal costs
  little (measured).

### Plan Phase (Round 1)

#### Codex (APPROVE)
- No concerns raised.

#### Claude (REQUEST_CHANGES)
- **Concern**: the 5 s limit was checked only before each key, not enforced across the hold →
  **Addressed**: `widen` has its own limits, a first key needs 2.5 s left, and every wait is bounded, with
  a test on the hold's length. Racing the hold against a timer was not taken (see Lessons).
- **Concern**: a time-out after a Down used up the attempt and stopped Tower answering everywhere →
  **Addressed**: R8's second exception, and the architect was told, since they had agreed the rule.
- **Concern**: nothing could tell where the terminal's log stood → **Rebutted** in part:
  `PtySession.diskLogLength` already exists. The point about rotation stood, and the record now says it.
- **Concern**: exporting `screenPeers` with a change would alter the held-mail count → **Addressed**: it is
  exported unchanged, and the check names the Machine Manager through `resolveAgentForSession`.
- **Concern**: the e2e needs a shorter interval → **Addressed**: `CODEV_ACCOUNT_DIALOG_CHECK_MS`. The file
  access, retention and project-config cases are left to unit tests.
- **Concern**: `claudeNamedStub` was fixed to one script → **Addressed**: it takes the script as a
  parameter.

### PR Review (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: accounts in the setting were trimmed before matching, but R1 says the comparison ignores
  only letter case → **Addressed**: no trimming, either in matching (wide or narrow) or in telling whether
  the setting changed. A listed account with spaces around it names no account. New tests cover both
  widths.
- **Concern**: a stop that began during the widening could still let the first Down through, because
  `sendKeys` checked for it only between keys → **Addressed**: it now checks before every write, the
  first included, and the look after the widening also ends on a stop. A new test stops Tower during
  the widening: no key is sent, the width comes back and the lock is free.

#### Claude (COMMENT)
- **Concern**: the new `tower-routes.test.ts` case set only `HOME`, and `os.homedir()` reads
  `USERPROFILE` on Windows → **Addressed**: both are set and restored.
- **Concern**: `watch()` had no `finally` around putting the width back. A throw there would leave the
  terminal wide with the repaint nudge's flag set, and leak the record's file → **Addressed**: an error
  reading the screen after the Enter is now the attempt's outcome ("something else", the screen could
  not be read). It is never a reason to try again. The width and the record are always seen to in a
  `finally`. Tested.
- **Concern**: `underLock`'s catch called every error "no record" → **Addressed**: the record throws its
  own `AccountDialogRecordError`. Anything else rejects after the width, record and lock are seen to.
  Tested.
- **Concern**: the "not finished" log line said "the time ran out" also when Tower's last Down had not yet
  landed → **Addressed**: it now names both causes.
- **Concern**: `configError` cleaned only the JSON-parse message, so `tower … must be an object, got <JSON>`
  could quote accounts → **Addressed** at the source: that message no longer quotes the `tower` section.
  Tested.
- **Concern**: the shutdown comment's "about 2 seconds" was optimistic → **Addressed** by the stop check
  above. A stop during the widening now ends the hold once `widen` returns (2 s at most).
- **Concern**: a check waits out each answer's 30 s watch, so many dialogs at once make a long pass →
  **N/A**: this is what the spec asks for (R4, one terminal at a time; R7, the watch). It holds no lock,
  and the next check is skipped, not stacked.

## Lessons Learned

### What Went Well

- **A strict reading on top of the recogniser, not a second one.** `recognizeDialog` is tolerant on
  purpose, because a wrong name only relabels a hold. Sending keys needs the opposite. So
  `readAccountDialog` starts from the same `dialogAtBottom` and adds the exact eight lines, and both
  existing dialog suites passed unchanged.
- **Each rule that keeps a key out of the dialog was broken on purpose once, and a test failed each
  time.** This was done while the later phases were written ahead in a scratch copy.
- **The stand-in program under the name `claude`.** The gate knows an app by its command's name, so a
  small script that draws the recorded bytes made a real Tower, real PTYs and the real gate run the whole
  path without a real account dialog, which the standing orders forbid touching.

### Challenges Encountered

- **What the choice does cannot be observed here.** Taking it on a real dialog would change a real login.
  So the record file is built to judge the first real use: screens before and after, each key with the
  mark's place, the log position. The docs say plainly that it has not been observed.
- **Narrow terminals.** Nobody has recorded how Claude Code wraps its last choice. Widening to the
  recorded 168 columns reads only a layout that is known. The cost is a second of wide drawing for
  anyone watching, and the width can only go back once the dialog is gone, since a resize may move the
  mark.
- **Flaky tests on a loaded machine** blocked porch's check twice in Phase 1. Both were pre-existing, slow
  file-change reports, fixed on a sibling branch and cherry-picked on the architect's word.

### What Would Be Done Differently

- Point the screenshot driver at a scratch agent-farm folder from its first line. Twice the test-Tower
  helper copied the machine's local key into the trial folder, because the env var was set after
  codev-core had loaded. The copies were deleted and the real key was not changed.

### Methodology Improvements

- A plan deliverable that is "for the review" (here, the measured cost) is easy to lose in a context
  refresh. The state file that the refresh keeps carried it this time. It would help if porch's review
  task listed the plan's review-bound deliverables.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, Agent Farm Internals, after "Claude Code dialogs": a new
  paragraph, "Tower's own answer to the account dialog" (Phase 5). It covers the module layout, the
  10-second check, the one-attempt rules and the halt with its exceptions, the keys written with their
  reading, the 5 s operator hold, the widening, and the 0600 record.
- Routed: cold — `arch.md`, "One size, one holder": Tower's moment of width is not a size event either.
  No window is told, a window's own resize applies and stands, and the size comes back as the nudge's does.
- No hot-tier change. This is one subsystem's behaviour behind an opt-in setting, not a cross-cutting fact
  that every builder must know first. The submit-lock fact in `arch-critical.md` still holds, since Tower
  takes the lock like any writer.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2320] Bound a lock's hold by bounded waits inside it, never by racing
  the hold against a timer: the side that loses the race keeps running without the lock and can still
  write.
  - Applies when: a lock guards writes and its holder waits on something outside it; does not apply when:
    the hold only reads.
  - Came from: something that went wrong (in the plan, caught by the Claude plan review).
- Routed: cold — Testing — [From 2320] A script that starts a test Tower outside vitest must set
  `CODEV_AGENT_FARM_DIR` to a scratch folder before codev-core loads. Headless terminal screenshots need
  `--disable-webgl` and a device scale of 1.
  - Applies when: an ad-hoc script drives a test Tower or the terminal page; does not apply when: the vitest
    suites run, since their setup pins the folder.
  - Came from: something that went wrong.
- No hot-tier change: both are narrow recipes, and `lessons-critical.md` is at its cap with broader lessons.

## Flaky Tests

Both are pre-existing, unrelated to this change, left running and not skipped. The architect has been told.
Each was fixed (tests only) on builder/aspir-2294 and cherry-picked here.

- `bugfix-1871-cloud-identity` (`packages/codev/src/agent-farm/__tests__/bugfix-1871-cloud-identity.test.ts`):
  two tests failed with "until: timed out" in Phase 1's first porch check, waiting for the system's report
  of a file change, which was slow on a loaded machine.
- `bugfix-2193-clean-stop` (`packages/codev/src/agent-farm/__tests__/bugfix-2193-clean-stop.test.ts`):
  one test measured 1275 ms where it expected at least 1450 ms, in Phase 1's second porch check.

Neither recurred in the porch checks of Phases 2 to 5.

## Follow-up Items

- **"Copy to <account> and continue"** as a second value of `choose`, once someone has seen what it does to
  the session and to Tower's records of it.
- **Reading a wrapped last choice instead of widening**, if the first real use records how Claude Code draws
  the dialog narrow (the record keeps the screen from before the widening).
- **A key typed in an idle `afx attach`** in the milliseconds before the Enter can still move the mark. Closing
  that needs the session process to take part in the lock, which old session processes would not do.
- **Screenshots of the Stuck item** before and after, once #2294 is on `main`.
- **The first real occurrence is the proof** of what "Continue, and don't ask again" does. Its record file
  should be read then, and the docs' "not observed" sentence updated.
