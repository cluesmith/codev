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

## Main merged at the gate (d6c09d295: the panel fix #2317, Explain #2316)

Four files conflicted. Main's rules are kept exactly in the two gate files; this branch's additions sit beside them.

- `render-gate.ts`: only the import line. Main imports `isCursorHidden` and `panelOn`; this branch imports
  `readAccountDialog` and `AccountDialogReading`. All four kept. Against main the file differs only by those
  imports, `screenLines` exported, and `readAccountDialogOn`. Main's `isTypedText`, `cursorInBox` and
  `classifyBuffer` are untouched. A recognised dialog's name still overrides `isTypedText`'s answer, so the
  account dialog stays `dialog:account`.
- `first-run-screens.ts`: `dialogAtBottom`'s first two lines. Main made `footerAtBottom` take the footer
  pattern (`DIALOG_FOOTER`, beside the new `PANEL_FOOTER` and `panelOn`); this branch made `dialogAtBottom`
  return the footer and the lines under it (`BottomDialog`). Kept: main's call,
  `footerAtBottom(lines, DIALOG_FOOTER)`, with this branch's return type. `PANEL_FOOTER`, `panelOn` and
  `footerAtBottom` are main's, unchanged.
- `config.ts`: both `tower` keys kept, main's `explainCommands` and this branch's `claudeAccountDialog`. This
  branch's change that stops quoting the `tower` section now also keeps Explain's settings out of that error.
- `lessons-learned.md`: both Testing lessons kept, main's [From 2289] and then this branch's [From 2320].

On the merged tree, all passing:
- tsc;
- this branch's test files: the five spec-2320 unit files, the widen and size-holder tests, the routes test and the conversation keys test;
- the panel fix's tests: render-gate, composer, open-panel, bugfix-2214 and spec-2178's recorded-screens comparison;
- the #2146 and #2286 dialog tests, and spec-2104's first-run screens;
- Explain's config and secrets tests, and the #2277 guard (sh-script stubs);
- the trial-Tower e2e, 5 of 5.

Two files at first failed to load: `CREDENTIAL_SHAPES` was undefined. That was this worktree's old build of
`codev-types`; main added the export. After rebuilding the types and sdk packages, both pass.

## Main merged again (d6836b86f: Track, #2324)

One conflict, in `lessons-learned.md`: both sides added Architecture lessons at the same place. Kept main's three
[From 2299] lessons, then this branch's [From 2320]. No code file conflicted. Track also changed seven files this
branch touches, and git merged them without conflict. Each was checked against main:
- `mailbox-wiring.ts` still differs only by `screenPeers` exported;
- `tower-routes.test.ts` differs only by this branch's case;
- `bugfix-2193-clean-stop.test.ts` is now identical to main, so that cherry-pick is a no-op too;
- `arch.md` and both command references differ only by this branch's paragraphs.
Track changed the types and sdk packages, which were rebuilt before the tests.

Coming: Explain a command is being removed (issue 2335). That deletes the `explainCommands` type, which sits just under
`claudeAccountDialog` in `lib/config.ts`. Whichever lands second merges main once more, keeping this branch's lines and
dropping the explain ones.
On the merged tree: tsc; 21 test files, 1127 tests (this branch's, the panel fix's, the dialog tests, the 2041 mailbox
scope test, clean-stop, the #2277 guard); trial-Tower e2e 5 of 5. All pass.

## Main merged a third time (9b143e08e: the out-of-memory fix #2333, Explain removed #2341)

The architect relayed the owner's approval of the PR (main-298), and porch recorded it. On the architect's word the
Explain removal merged first.
- **`lib/config.ts`, the one conflict:** kept `claudeAccountDialog` and dropped the `explainCommands` lines, as told.
  Against main the file now differs only by this branch's setting, its check, and the unquoted `tower` error.
- **Other files:** main touched four other files this branch also changes (`arch.md`, both command references,
  `lessons-learned.md`). Git merged them without conflict, and each differs from main only by this branch's text.
  No skill file changed on either side.

**A correction.** The trial-Tower e2e starts its Tower from `packages/codev/dist`, and this worktree's `dist` was last
built before the PR review fixes. So my local e2e runs after those fixes, including the "5 of 5" reported on the
first two merges, ran the new test file against an older Tower build. The unit tests read source and were
unaffected. CI builds fresh: its Tower Integration job ran this e2e on 2f1289b40 and passed 5 of 5. On this merge:
- I built the package from the merged tree;
- the build holds the review fixes;
- the e2e passes 5 of 5 against it;
- the unit batch passes too: 21 files, 1127 tests.

## Verify: the PR's head running

**What I ran.** The merged head (c50634dbd's tree), built fresh with `pnpm build`. A throwaway Tower started from
that build, with its own port, its own agent-farm folder and its own home, never the machine's Tower. Its Machine
Manager was the stand-in program named `claude`, drawing the recorded dialog. Tower's page was open at phone width
(390x844) in a headless browser, so the terminal was 53 columns. Once the dialog was up, the setting went into
that Tower's own home config with the made-up account `robin@example.com`; the machine's real config was not
touched. The driver was `tmp/2320-drafts/verify.mts`.

**What I saw.**
- Within about a second of the setting going in, the terminal went to 168 columns. The phone window drew the wide
  dialog wrapped, with the mark moving down to "Continue, and don't ask again".
- The terminal came back to 53 columns as soon as the dialog had gone.
- The stand-in program received exactly Down, Down, Down, Enter, and nothing else.
- Tower's page showed the notice "Claude Code's account dialog: the Machine Manager: answered, and the dialog
  closed." and the input box.
- The record file, mode 600, held:
  - the narrow screen, then the 168-column screen before the first key;
  - each key with the mark's place;
  - the width coming back;
  - the outcome "closed" 0.3 s after the Enter, with that screen;
  - where the terminal's own log stood, by its file name.
- Tower's log said the same in one line that names no account.
- Nothing was left running and no scratch folder was left over.
