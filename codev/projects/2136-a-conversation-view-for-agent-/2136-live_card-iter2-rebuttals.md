# Phase 4 (live_card), iteration 2: response to the reviews

Codex: REQUEST_CHANGES (1 point). Claude: APPROVE, with 4 non-blocking comments. The builder took
every point, including Claude's four, and disputes none.

## Codex

### The swap key froze at the card's first reading (R6.8) — changed

The reviewer is right. The key was computed from the first anchored reading and recomputed only while
it was empty. A first reading of `⏺ I` left the key as "I", so any other text block of the turn that
starts with "I" would end the card. R6.8 says the key is "the card's first 200 normalised characters".

`send()` now recomputes the key from the held text after every reading, until the key has 200
characters (`SWAP_PREFIX_CHARS`). After that it is fixed, because the held text only grows at its end.

The same cause reached one more place, which the builder fixed too. Since iteration 1, every recorded
block of the turn was remembered for the "recorded before any reading found it" check, including a
block a text card had already taken. A later reply whose first reading was a short prefix of that
block ("I" after "I will read the file first.") was then taken as already recorded and never got a
card. Now only blocks that no text card took are remembered; the fallback taking a block still counts.

Tests, in `tracker.test.ts`, "the swap key grows with the card (R6.8)":
- The first reading is `⏺ I` and the card then grows past 200 characters. "I will read the file
  first." does not end it, and its own reply does.
- After card 1 was swapped for "I will read the file first.", a new reply whose first reading is `⏺ I`
  becomes card 2.

Mutation check: with the old line put back, each of the two tests fails, and only that test.

## Claude (APPROVE): its four comments, all taken

1. **A page that throws turned extraction off for every page of the agent.** Every event to a stream
   now goes through `deliver(sink, event)`. A stream that throws is logged once at ERROR, and the
   other streams, and that same stream's later events, are still sent. `guard` now only covers the live
   card's own work (the reading, the mark, the held text, the swap, the give-up timer). A failure there
   still turns extraction off for that agent, so its cards show the fallback (R6.6).
   - The stream-failure tests are now "a page whose stream throws", with four tests: one per place a
     stream is sent to (a card's text, the swap's end, the give-up's end, the open cards on `ready`).
     Each asserts the other pages keep their text and their ends.
   - The `guard` tests now use faults inside the live card: `screenOf` throwing during a reading, and
     an entry whose content is not an array in the swap.

   Writing the reading test found a real bug, fixed here: a reading that threw before it scheduled the
   next one stopped all readings of that agent, so the card never got its closing line. The read timer
   now schedules after every reading; when the reading already scheduled one, this does nothing.
2. **`no-prompt` gave up the mark after one reading.** It now uses the same `MARK_TRIES` budget as
   `part-frame` and `no-input-box`. Test: "the turn's mark: waits for the turn's prompt when the first
   reading still shows the turn before". The first reading shows the finished previous turn and the
   prompt echo is drawn a frame later; the card gets the reply's text and nothing of the earlier turn.
   With the old line, this test fails.
3. **`CSI ? 2 J` (DECSED) did not advance `redrawGeneration`.** The erase handler is now registered for
   the `?` prefix too. `session-screen-generations.test.ts` asserts that `CSI ? 2 J` advances it, and
   that `CSI ? 1 J` and `CSI ? K` do not.
4. **A non-MCP tool name with a space is not matched.** No capture draws one, so the rule is not widened
   on a guess. Widening it would also take replies opening with Title Case words for labels. The shape
   is now documented in `TOOL_LABEL`'s comment as known and unmatched, and phase 9's contract check
   asserts the label form.
