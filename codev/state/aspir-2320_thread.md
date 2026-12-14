# aspir-2320: Tower answers Claude Code's account dialog on a machine setting

## Specify

Read before writing: the recogniser (`first-run-screens.ts`), the gate, the submit lock, the conversation
view's keys, the machine config, and the three neighbouring branches (#2310, #2300, #2294).

Decisions, and why:

- **The setting names the choice and the accounts**, under `tower` in the machine's config:
  `claudeAccountDialog: { choose, accounts }`. One supported `choose`. "Copy to … and continue" is left
  out: it seems to make a second copy of the session, and no one can try here what that does to Tower's
  records.
- **A stricter reading on top of the existing recogniser.** `recognizeDialog` is tolerant on purpose,
  because naming a dialog wrongly only relabels a hold. Sending keys needs the opposite, so Tower acts
  only on the eight recorded lines, word for word, with the same two accounts everywhere they appear.
- **A check every 10 s, not the terminal's "went quiet" signal.** The likeliest first use is a person
  adding the setting with twenty dialogs already up, and no signal comes from those.
- **One Down at a time, each one seen to move the mark.** Sending them together would put Enter on a
  screen nobody had read. It also covers a screen copy that has fallen behind: the mark would not move.
- **The mark must start on "Exit Claude Code".** Anywhere else, a person moved it.
- **Tower stops answering after the first attempt that does not close the dialog.** What the choice does
  has never been seen, so a surprise must not be repeated on every agent.
- **The record is a file beside the terminal logs**, not Tower's log: it holds screen text and account
  names, and Tower's log is what people paste into reports.

**After the architect's word and the two reviews:**

- **Narrow terminals are handled, by widening.** The first draft left them to the person. Now Tower sets
  the terminal to 168 columns for the moment of the answer, the width at which Claude Code was recorded
  drawing this dialog whole after a resize, and puts the width back afterwards. Reading a wrapped choice
  was the other way; no recording of one exists, and I found none in this workspace's terminal logs.
- **The width goes back only once the dialog is gone.** A resize makes Claude Code draw again. If that put
  the mark back on "Exit" before it had taken the Enter, the Enter would end the session.
- **No periodic screen reading exists to share.** Agent state and the Stuck item are read on request, the
  drainer reads only agents with held mail, and the 5-second sweep looks at processes. So there is one new
  timer, and only a config read when the setting is absent.
- **`afx attach` is the one writer Tower cannot see.** It does take the terminal's size when typed in, so
  an attach holding the size means someone is there, and Tower leaves the dialog.
- The same address on both account lines is left to the person: the dialog then cannot say which is which.

## Plan

Five phases: the setting and the strict reading; the temporary width; one answer with its record; the
10-second check with its rules and words; the trial Tower and the docs. Nothing in Tower calls any of it
before the fourth. Codex approved; Claude found real holes, all fixed in the plan:

- **The 5 seconds were only a check before each key, not a bound on the lock.** The widening now has its own
  limit (2 s), a first key needs 2.5 s left, and no wait inside the hold is open-ended. I did not race the
  hold against a timer: the loser would go on running without the lock.
- **One slow program would have stopped Tower answering everywhere.** A time-out after a Down leaves the
  dialog unchanged and nothing chosen, so it no longer does. This narrows the rule the architect agreed to;
  told them.
- One check of 80 terminals takes about 17 ms.
- **An attempt cut short by time is gone on with** (the architect's idea). Tower knows how many Downs it
  sent and saw land, so at a later check it can go on if the mark is exactly there. Never with a Down that
  has not landed: after the last choice a late Down could take the mark round to "Exit".

## Implement

**Phase 1, the setting and the strict reading.** `readAccountDialog` sits on the recogniser's own
`dialogAtBottom`; the only change there is that it also hands back the footer and what is under it.
Porch's first check of the phase failed on two tests of `bugfix-1871-cloud-identity` only: they waited for
the system's report of a file change, which was slow. Not this change's. On the architect's word the fix of
builder-aspir-2294 is cherry-picked here (test file only, c7b6a8d12 on its branch), and main is merged
(PRs #2306, #2312).
The second check failed on one test of `bugfix-2193-clean-stop` only, also known and not this change's. Its
test-only fix from the same branch (e74a06f90) is cherry-picked too, as the architect said to.
The third check passed whole.

**Phase 2, the temporary width.** `PtySession.widen` uses the repaint nudge's own flag and restore, so no
nudge or redraw starts while a terminal is wide, and no window is told of the width.
Phase 2's check passed whole.

Phases 3 to 5 were written ahead in a scratch copy while the checks ran: one check over 80 terminals costs
about 16 ms with no dialog and 43 ms with all of them at it, and the trial on a throwaway Tower with a
stand-in program passes. Each rule that keeps a key out of the dialog was broken on purpose once, and a
test failed each time. Committed phase by phase, each through porch's check.

**Phase 5, the trial Tower and the docs.** The trial-Tower test (`spec-2320-account-dialog.e2e.test.ts`, five
cases) runs a stand-in that draws the recorded dialog under a command named `claude`; it passed whole, and
porch's check passed whole. The docs are in both trees' command reference and in arch.md's dialogs
paragraph. Main was merged again after it (#2318); that merge carries the same fix of the cloud-identity
test that was cherry-picked here, so that cherry-pick is now a no-op. The clean-stop one is not on main yet.

**Screenshots** (`codev/reviews/2320-tower-answers-claude-code-s-th/`), from a throwaway Tower whose Machine
Manager is the stand-in, on Tower's page at 390×844: the dialog with its last choice wrapped at 53 columns;
the same terminal while Tower has it at 168 columns, drawn wrapped in the narrow window, the mark moving;
and after, the input box back at 53 columns with the notice. The program received Down, Down, Down, Enter
and nothing else. Two things a headless browser needs for these: WebGL off (its canvas screenshots blank),
and a device scale of 1. A script that starts a test Tower outside vitest must also point
`CODEV_AGENT_FARM_DIR` at a scratch folder before codev-core loads, as the suites' setup does; otherwise the
helper copies the machine's own local key into the test Tower's folder.

## Review

Reread the implementation against the spec, criterion by criterion; the review file maps each to its test.
One gap: the record gave the terminal log's byte position but not the log's name, nor where the part before a
rotation goes, which the plan promised. Fixed: the record now names `<id>.log` and `<id>.log.1`. arch.md also
gets the plan's missing sentence in "One size, one holder" (the moment of width is not a size event), and the
exceptions to the machine-wide stop. Two lessons to the cold file: bound a lock's hold by bounded waits inside
it, never a race against a timer; and a script that starts a test Tower outside vitest must point
`CODEV_AGENT_FARM_DIR` at scratch before codev-core loads. The Stuck item's screenshots wait for #2294.
