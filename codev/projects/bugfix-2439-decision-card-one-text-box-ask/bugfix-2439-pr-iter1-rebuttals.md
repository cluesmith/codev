# PR #2440, review round 1: how each point was handled

One round, codex and gemini lanes (the architect's brief).

## codex: REQUEST_CHANGES

1. **A held question is not moved into the one box, though the PR body and docs said it was.** The
   claim was wrong; the code is as meant. `reconcile` folds a live question draft (`ruling.questions`,
   typed in a no-word card's box) into the box once its item takes a word. A question already held at
   the top (#2244, `ruling.held`) stays held: it has its own Send there, and it still goes before a
   word sent on its item. Folding it in would change #2244, which the brief keeps. Fixed the PR body,
   the thread and `arch.md` to say so (commit "a question held at the top stays held").
2. **The dashboard e2e on the gate head is not run yet.** It runs once, on the gate head, as the brief
   says, and is linked in the PR and the gate message.

## gemini: APPROVE

Two non-blocking notes:

1. The same held-question wording as codex's first point: fixed as above.
2. With the empty card's longer label, `Ask its architect` wraps under the send button on a phone, and
   the page's keyboard-follow kept only the send button in sight. The local run of the keyboard suite
   (Issue #2365) caught the same thing. Fixed: `submitOf` now gives the ruling form's row of buttons, so
   the page keeps both in sight above the keyboard (commit "keep the card's whole button row in sight").
