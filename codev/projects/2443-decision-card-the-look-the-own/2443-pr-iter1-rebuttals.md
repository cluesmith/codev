# PR #2446, review round 1: how each point was handled

One round, the codex and claude lanes porch named.

## codex: REQUEST_CHANGES

1. **Read-only words fall under the floors.** Right. While a ruling or question was out, the words were
   dimmed to 0.6 opacity: text 3.5–5.6:1, edges about 3:1. The floors test measured only cards at rest,
   and its edge check left out an ancestor's opacity. Every opacity dimming on the Attention surface is
   gone. Read-only words and the read-only box are drawn as they are. A superseded answer (#2248) is
   dimmed by the quiet text colour, still struck through. A disabled discard button is in quiet text.
   On the Tower page's Attention rows, a disabled icon is quiet, not dimmed. The floors test now counts
   opacity for edges too. It measures a card with its question out, with its ruling out (the request
   held), with that ruling's answer lost (the alert, then Read again, which writes nothing), and with
   an answer superseded. #2248's own browser test and the stylesheet test now say how the superseded
   answer is dimmed.
2. **`dashboard-e2e` on the gate head is not run yet.** It runs once, on the gate head after this round,
   and is linked in the PR and the gate message.

## claude: APPROVE

1. **A vacuous assertion** in `DecisionsPanel.test.tsx`: the card cannot be written, so it renders no
   words, and the loop asserted nothing. It now asserts that no word is offered to press.
2. **A stale test name** in `decisions-routes.test.ts`: renamed to say an own-words submit goes as an
   answer, not as a question.
3. **The done line keeps straight quotes** (`Sent "accept".`) while the button is curly. Left as it is.
   The architect's ruling was on the button, and the done line is #2431's text. Raised at the gate.
4. **The hint stays after a word is chosen.** The issue gives that text and does not say to drop it.
   Left as it is, raised at the gate.
5. **`Sending…` was drawn as the empty outline.** Fixed: while it sends, the button stays filled
   (`data-sending`), since it is busy rather than empty. The outline means nothing to send. The
   browser test asserts the filled look while the request is held.
6. **`dashboard-e2e`:** as codex's 2.
7. **Cosmetic.** `KIND_HEAD` now takes `Decision` from `kindName` like the others. The `wordsIn` helper
   stays local to each test file, as those files keep their other helpers.
