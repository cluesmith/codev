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

Known limit: at phone width the last choice wraps, so Tower leaves the dialog to the person. How Claude
Code draws it there was never recorded.
