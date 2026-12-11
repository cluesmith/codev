# Phase 4 (live_card), iteration 3: response to the reviews

Codex: REQUEST_CHANGES (1 point). Claude: REQUEST_CHANGES (1 point, and 2 minor ones). All taken;
none disputed.

## Codex

### Failure logs carried the error's message (R4.6) — changed

The reviewer is right. `describeError` logged `err.message`. An error thrown by a stream, or by a
parser handling a record, may carry the text it was handling, and R4.6 says Tower never logs live-card
text. The existing test threw only a fixed message, so it proved nothing.

Now a log line names only the error's class, plus its `code` when that is a plain identifier
(`ERR_STREAM_WRITE_AFTER_END`, `ENOENT`). It never includes the message.

Tests, in `tracker.test.ts`, "what a failure's log line says (R4.6)":
- One stream throws a `TypeError` whose message is the whole `live` event. Another throws an error
  whose message is the reply. A lifecycle listener throws an error with the reply in its message and
  a code. The log has the class and the code, and nothing of the reply (checked against its words).
- A code that is not a plain identifier is left out.
- Two existing assertions (a stream that throws, and a reading that fails) now match the whole line
  exactly.

Mutation check: with the message logged again, the four tests that assert log lines fail.

## Claude

### A turn whose start Tower did not see gave no card at all (R6.1–R6.3) — changed

The reviewer is right. The tracker opened a turn only on a `turn-started` notice. Two cases missed it:
- The setting was turned on mid-turn. It is off by default, so turning it on is the owner's first
  action.
- Tower restarted mid-turn, and the agent's next report was a tool call.

In both, a page got no `live` event for the rest of the turn. The spec makes the fallback the answer
for both: R6.2 covers "Tower began reading mid-reply with no anchored reading", and R6.3 covers "no turn
start seen … since Tower started".

`openUnseenTurn()` now runs when a stream becomes ready and whenever the agent's state changes. If a
page is open, no turn is known and the store says the agent is `working`, it opens a turn:
- The turn has no mark (`markTries = 0`), so its card is the fallback until the next turn starts.
- Its replies are those recorded since `activitySince`.
- Its elapsed time counts from then.

Tests, in "a turn whose start Tower did not see (R6.2, R6.3)", one per trigger:
- The setting is turned on mid-turn and a page opens. It gets only the fallback, with no text even
  though a reply is on screen, and an elapsed time from when the agent began working. The next turn,
  seen, gets its text card.
- After a restart, the page is already open when a `tool-activity` report arrives. It gets the
  fallback, and a recorded reply takes the card's place.
- A page opened while the agent waits for an answer gets nothing until the agent works again.

Mutation check: without the unseen turn, all three fail.

### (minor) SC1.12's no-turn half was untested — changed

The tests above are that half.

### (minor, no change asked) Two notes

- **`guard('swap')` turns extraction off on a record-shape failure.** This is kept on purpose. Any
  failure inside the live card's own work leaves its state (the cards, the held text, the swap's
  bookkeeping) unknown. The fallback is the one card the spec allows when Tower cannot vouch for the
  text, so every such failure leads to it. Splitting the flag by cause would let a card go on whose
  bookkeeping just failed.
- **`CSI 0 J` not advancing `redrawGeneration`.** The reasoning now lives in `session-screen.ts`, beside
  the handlers. Claude Code draws every frame with erases below the cursor. Those clear rows in place
  without disposing markers. A frame that then draws different rows under the mark is caught by the
  held text's overlap rule (R6.4), never spliced.
