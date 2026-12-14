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
