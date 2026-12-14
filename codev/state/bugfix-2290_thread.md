# bugfix-2290: the contract check stops at /config, and what Tower reads on an open panel

## Investigate

Three findings, the first two from the failed release run's own files, with nothing started.

1. **The Esc was not ignored.** Claude Code 2.1.346's `/config` opens with its search field focused, footer
   "esc to go back". The first Esc moves to the list and the footer becomes "esc to close"; the next one
   closes it. The terminal log's last write is about 0.1 s after the check's Esc and is exactly that change.
   So it is Claude Code's behaviour, not the check's timing. Spec 2141's review says the Esc "drew nothing in
   8 s": mistaken. Whether older versions did the same is not known (2.1.341 passed before this item existed).
2. **Tower reads an open panel as an input box holding text.** Claude Code echoes the command above the panel
   (`❯ /config`) and the panel starts with a rule: to the gate's locator that is a box holding "/config".
   On the real bytes the view's Clear it would write Ctrl+U into the panel, and Press Enter (and sending the
   same line again) would write Enter when the panel came from a line of the view's own. Spec 2141's review
   says all of these are refused on a panel; so did my first answer to the architect, which I had not run.
   Corrected to them the same hour. Typing from the view is not in 4.0.0.
3. **`/agents` with "no menu" is right**: Claude Code removed that interface after 2.1.197 and prints a
   reminder instead.

Next to it: the view's list of refused commands has 9 names and Claude Code has more that open a panel
(`/settings` is another name for `/config`); and `afx interrupt` writes Esc and then, 50 ms later, an Enter
onto whatever is there.

The architect's words on 2026-12-14: the check may send a second Esc, only when the first changed the screen
and the footer now reads "esc to close"; fix the list and the interrupt here too; never an Enter, a space or
a letter into a panel on a real Claude Code.

## Fix

- **The view's reader** (`composer.ts`): a box holding text has the cursor in it; a screen ending in a panel's
  footer is no box, cursor hidden or not. The second rule came from the real run's recording: 2.1.346 hides
  the cursor on most panels, where the view used to say "the terminal was busy", and `/rewind` draws no echo
  and selects its row with the box's own marker. All twelve panels of that run now read as no box.
- **The render gate is untouched.** Measured first on every recorded screen: the cursor rule there would have
  turned two real Windows Claude Code screens that deliver today into holds. The architect agreed.
- **`afx interrupt`**: the Enter goes only onto a box read after the Esc, and not once someone typed since; the
  answer says whether it went (`enterSent`), and the command prints it.
- **The refusal list**: 9 names to 39, from what the real run opened and the command reference's own words.
- **The contract check on the real 2.1.346 ran to its end: PASS** (2026-12-14), with the two fixes above in the
  build. The second Esc closed `/config`. Asked to try commands not on the list, it opened `/help`, `/theme`,
  `/memory`, `/export`, `/tasks`, `/workflows` (each closed by one Esc), `/diff` (a card over a box that stays
  usable) and `/rewind`, whose panel it did not recognise: no further key, and the run ended there. The check
  now opens an explicit set only, and stops at once when the box does not come back.
- Not changed, and told to the architect: `afx send --interrupt` writes ^C, the message and Enter without this
  look. It keeps its own refusal at dialogs.
- **Browser check** on a throwaway Tower with a stand-in: a command the view does not know opens a panel, and
  every line after it is refused with Open terminal (`codev/reviews/bugfix-2290/`, 390 and 1280 wide).
- First `porch done`: two failures of 17,326. Mine: the edited `afx` skill needed its shipped-hash history
  regenerated. Not mine: `record-reader.test.ts` "reads the same entries both ways…" timed out at 5 s on a
  busy machine; alone it passes.
- The pull request's browser tests found two faults in scenarios, none in the product: one sent `/cost` as a
  command that prints, which the view now refuses (it opens the usage panel), and my own expected a notice to
  go away on typing. Both fixed; the input suite passes whole. On Windows the only failure of this branch was the
  skill hash, fixed; `air-2282-machine-manager-role` and one `attention` test in `tower-routes` fail on `main` too.
- Paused for a quarter of an hour on the owner's word, then resumed on it: pushes and porch's steps as before.
- Third `porch done`: the suite hit porch's 30-minute limit, with 5-second timeouts in tests that start newly
  written scripts. On this Mac the malware scanner checks each new script on its first run, and with several
  suites running at once that took about 3 seconds each (10 ms the second time). GitHub's checks are green on
  the same commit.
- Full suite passed on the retry, with a suite slot; phase `pr`, PR #2302.
- **Reviews.** Codex: request changes; right. Between `afx interrupt`'s Esc and its Enter the terminal's lock went
  free, so another writer could put a draft in the box that the Enter then sent. Reproduced, and for mail too.
  Now the Enter is queued in the step that writes the Esc, so the lock never goes free, and what an already
  queued writer puts in is seen. Claude: approve. Its question, whether 1 s is long enough for the box to come
  back: yes, Claude Code keeps the box drawn through a turn (17 settled readings during one in the real run).
  Its small points are done: the check refuses to start if it would open a name that is not on the list.
- Codex reviewed the fix again: approve. **Contract check on the real Claude Code 2.1.346 with the reviewed code:
  PASS to its end**, first try: 47 items, 11 panels opened and closed, `/config` by the second Esc.
- Before the gate: `main` merged in and the skill hashes regenerated (no further change). On the reviewed head the
  Dashboard browser suite passed, and Windows failed only the 8 tests that fail on `main`. Every check of the
  pull request is green on the merged head. Gate `pr` requested.
- The owner approved the `pr` gate on 2026-12-14 for head `d0f6cb644`, relayed by the architect. The merge follows
  porch's merge task. `afx send --interrupt` is the follow-up, #2300.
