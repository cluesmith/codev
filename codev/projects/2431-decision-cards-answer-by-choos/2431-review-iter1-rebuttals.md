# PR 2434, review round 1: answers

Codex asked for changes on one distinction, which I rebut below. Claude approved with three minor
points, and all three are fixed in this round.

## Codex (REQUEST_CHANGES)

1. **"A writable item with no words is not a card that takes a word, so the focus should skip it
   after a ruling."** Rebutted. "Takes a word" is the project's own term, and
   `resources/decision-protocol.md` (both trees) defines it: "While nothing follows it [the
   `**Your word:**` line], the card takes a word … Once any text follows the line … takes no new
   word." That is exactly `item.writable`. It does not depend on how many words the item offers. A
   writable item with no words still waits on the owner: it is in the waiting count, and its card has
   the ruling form and a send button (`Send note`, the spec's last row of the button table). The
   owner's answer is written under that same line. The issue asks that "the next open decision takes
   the focus", and that item is open and waiting. Skipping it would move the focus past something
   the list still counts as waiting on the owner.
2. **"`askUnder` puts the question box behind Ask its architect on wordless note-only cards."**
   Rebutted for the same reason. The issue places the question control as "the second button,
   'Ask its architect', beside the send button". A writable card with no words has that send button
   (`Send note`), so the second button belongs beside it. The spec's exception, "a card that takes no
   word but can be asked … shows the box as today", is for a card with no ruling form, so no send
   button to sit beside (the spec's example is an unknown kind). The box still shows by itself whenever
   it holds text, a question in flight or a refusal, so nothing typed is hidden on either kind of card.
3. **CI queued; the review sandbox could not run vitest.** N/A. The files this round touches were
   run locally (below), and CI runs on the PR's head.

No change for Codex's points. The decision-protocol definition above is what the spec means by the
term. The spec's button table gives a writable item with no words a send button (`Send note`), so its
card is one with a ruling form.

## Claude (APPROVE), minor points, all fixed

1. **A late answer to press N could be taken while press N+1 is in flight**: `takes()` fell back
   to `submitting` without checking the press. Fixed in `rulingState.ts`. The store records each
   item's latest press, and the fallback now holds only while this press is the latest. New test
   in `DecisionsView.answer.test.tsx`, "is dropped while a later press is out, which keeps its own
   answer". It fails with the guard removed and passes with it.
2. **`Clear choice` sat inside the `role="radiogroup"` fieldset.** Fixed. It now follows the
   fieldset, and both sit in one wrapper (`.decisions-words`) that carries the fieldset's old bottom
   margin, so nothing moves on screen. The tab order is unchanged (words, Clear choice, note). New
   test in `decisionsPieces.test.tsx`: the group does not contain Clear choice, and Clear choice
   follows the group.
3. **No whitespace between the word, its tag and its meaning, so copied text ran together.** Fixed. A
   space now separates the parts. The label is a grid, so a whitespace-only text node is not drawn, and
   the radio's name and description come from `aria-labelledby` / `aria-describedby`, so neither
   changes. The parts test now also checks the copied text (`approve Recommended merge it`).

Runs, one file each: `DecisionsView.answer.test.tsx` 71 passed, `decisionsPieces.test.tsx` 74 passed.
