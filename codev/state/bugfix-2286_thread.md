# bugfix-2286: the account dialog missed when a line follows it, and generic advice that says Esc is safe

## Investigate

Reproduced from a fixture, not a live agent: the recorded account dialog (`fixtures/dialogs/`, #2146)
with the status line's remains and a "1 monitor still running" row above it, and, after its footer,
fifteen blank rows and "Background update waiting while this panel is open". The architect gave that
order from what they saw. The gate reads it `busy:no-composer-marker`; the same bytes without the
last line read `dialog:account`.

Root cause, two parts:

1. `dialogAtBottom` (`servers/first-run-screens.ts`) takes the dialog only when its confirm footer is
   the LAST non-empty line. That was the anchor against a dialog quoted in a reply, and one more line
   under the footer breaks it. The composer drawn below a quote is what really tells the two apart.
2. The words for a screen Tower could not read guess at its keys: "Esc usually closes it", in five
   places, and two more offer `afx interrupt`, which sends Esc, with nothing said first.

The second matters beyond this dialog: any dialog the gate does not know falls to those words.

## Fix

- The footer may now have up to six non-empty lines under it. What tells a live dialog from a quoted
  one is what those lines are: a composer's or panel's rule, a `❯`, or a transcript row means a quote.
  Leaning tolerant on purpose: naming a dialog wrongly only relabels a hold, while missing one leaves
  `afx interrupt` free to send the Esc that ends the session.
- First-run screens keep their stricter rule: reading one as `sign-in` lets Tower restart the agent.
  A trust question with the line under it now reads as a dialog, which is right in words and in keys.
- No key is named for a screen Tower has not recognised, anywhere. `afx interrupt` (an Esc) is offered
  only for a terminal someone has looked at and seen the normal input box in.
- Considered and left out: checking that the cursor sits on the selected choice. It does in both
  recordings, but nobody recorded it for the incident's screen, so a wrong guess would miss the dialog.

## Review

CMAP on PR #2287: claude APPROVE, codex REQUEST_CHANGES. Codex found no code defect; it asked only for
the dashboard browser suite, which was still running. Taken from claude: a stale test title, and the
no-detail notice now says "before any key or interrupt" like its sibling.

Claude also said a dialog hold never reaches the owner. For a builder it does. For an ARCHITECT it was
right, and it mattered: a held architect was noticed only for a screen Tower cannot verify (#1897), so
naming this dialog would have silenced the notice one gets today. An architect at a dialog is now
noticed to the front door too, and is not counted among the "others" at it. This adds notices for
architects at the plain dialog as well; a person has to choose there, and nothing else clears it.

Browser: the dialog-state suite passes on a throwaway Tower at desktop width; screenshots at 390 and
1280 in `codev/reviews/bugfix-2286/`. At 390 the held-messages badge is not in the header, so that
suite's popover case cannot run there; this PR does not touch it.

Second pass on the head with the architect change: codex APPROVE, claude APPROVE. Taken: the six-line
limit is now pinned from both sides, and the "no Esc" check also catches "Escape". Left as it is, by
choice: the sign-in screen with a line under it still reads as an unread screen (its footer is not a
choice dialog's, and naming it lets Tower restart the agent). Its words are safe now either way.

Dashboard browser suite: green on 7af14dd27; only tests and this log changed after it.

## Merge

The human approved the `pr` gate on a82fbf872, relayed by the architect. After that head only porch's
records and this log change; no code does. Next: porch's final record, `codev check pr` CLEAR on the
head it names, then a merge commit. This is the last entry.
