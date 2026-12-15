# Spec 2338, review iteration 1: answers to the PR's reviews

Codex asked for changes; Claude approved with notes. Each point was checked against the code first. Both reviews warn
that `.builder-state.md` changed while they ran: that is the builder's untracked working-state file, written by the
builder, and touches nothing they reviewed. Changes are in `517e7ebb4`.

## Codex (REQUEST_CHANGES)

1. **History cards are not inert: links go to `openExternal`, pictures to `showImage`, `<details>` still fold.**
   Rebutted, with a test and one spec line added. The issue and the spec define read-only as "nothing in History
   can be ruled, answered or reopened". Opening a link outside the page, or a picture full size, reads and writes
   nothing, exactly as on the open card the History card is drawn from; and the issue asks for the card "with its
   pictures", which on a phone means a tap to see one whole. Making them inert would make History worse to read and
   no safer. What the reviewer is right about is that the tests did not show it: a new test in
   `DecisionsView.history.test.tsx` opens a card on a host that has every acting member (`ask`, `sendRequest`,
   `endRequest`, `trackRequest`, and `rule`), clicks a link and a picture in its text, sees `openExternal` and
   `showImage` called once each, and sees no acting member called. Spec section 5 now says, in one line, that a
   link or a picture does what it does on an open card and writes nothing, and `HistoryCard`'s comment says the
   same. A markdown `<details>` in an item's own text is part of that text, and folding it changes nothing.

2. **The dashboard browser suite on the gate's head has not run.** N/A at this round. By the plan and the architect's
   standing instruction it is dispatched once, on the gate's head, after this consultation settles, so the run is on
   the head the human decides on. Its result, and whether any test was retried, go in the PR and the gate message.

## Claude (APPROVE), notes

- **`## Ruled` with a fence, table or multi-paragraph note renders split across rows.** N/A: within the spec ("one
  row a line"), and the protocol writes each entry as one line. Recorded in the review as an accepted limitation.
- **A read with no search still selects each entry's text and every thread row.** N/A: thread rows are needed for a
  request's title, and the measured medians are 106 to 149 ms against 500. Recorded in the review as a possible
  later saving.
- **An unreachable state throws and empties the group rather than one row.** Kept: fail fast is this project's rule.
  Each state is unreachable by how the log writes, and the route's error shows as History's message.
- **An empty word drew an empty code pill.** Addressed: the row says "ruled". Tested; the test fails without the fix.
- **The title is a `<span onClick>`.** Kept: the labelled chevron button beside it is the keyboard's and the screen
  reader's control; the title is a larger target for a finger.

## Also in this round

A view test this PR added (`DecisionsView.history.test.tsx`, the quarter-second read) failed once in a whole run of
the views suite: it asserted a one-millisecond boundary on a fake clock that also follows real time. It now checks
that the read is not made at the keystroke and is made after the pause; the exact quarter second stays pinned in
`useHistory.test.ts`. Three whole runs after: 563 passed each.
