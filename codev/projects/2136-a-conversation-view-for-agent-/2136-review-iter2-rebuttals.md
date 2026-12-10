# Spec 2136, PR review round 2: answers

Run by hand on 250e4b984 at the architect's direction, because porch holds the `pr` gate and would not
hand out a round. This time both lanes had the diff, and the context file sent them to the commits no
round had seen. The architect's own integration review arrived during the round and is answered here
too.

## Codex — REQUEST_CHANGES

Codex finds both changes the architect named sound:
- the covered terminal "correctly suppress[es] resize messages while covered, preserve[s] existing
  uncovered and older-client behavior, and send[s] the flagged resize on uncovering";
- the record reader "consistently closes descriptors, checks reopened handles against the accepted
  identity, opens nothing on idle polls, and safely defers replacement recovery to the next poll".

1. **The contract check's `system-reminder` item can pass on nothing.** Agreed, and changed.
   - `written > 0` counted record entries Tower never passes. A tag renamed only in the texts Tower
     does pass would have left no sample, and the item would still pass.
   - It now also needs at least one text Tower passes to hold a reminder, and at least one reminder's
     words checked against the stream (`scripts/claude-contract-check.mts`).
   - Not yet run against a real Claude Code. On 2.1.341 one passed text held a reminder, so the first
     new condition held. Whether that reminder's words were long enough to be checked (20 characters)
     was not in the report's summary row.
   - The next release's run will show it. If no passed text holds one then, the item fails until the
     check's session has a turn that makes one: closed, not open.

## Claude — APPROVE

Claude finds both changes correct, well tested and backward compatible, and leaves four minor notes.
All four are changed.

1. **The reader's header says the record is never held between reads, but a window keeps a handle
   across its chunks.** Changed.
   - The header now says what holds the record open: a poll that finds it grown opens it for one read,
     and an idle poll opens nothing. A window or a page back holds its own handle across its chunks,
     once per stream opening, reset or "Show earlier", not every poll.
   - The test now times a window read: 1.2 ms median and 1.7 ms at most for a 414 KB record on this
     Mac. The Windows figure comes from this head's run.
2. **`flushInitialBuffer`'s covered guard is reached by no unit test.** Changed.
   - New tests feed a replay and `replay-complete`, and an empty `replay-complete`, to a covered
     terminal (no size sent, the screen drawn) and to an uncovered one (its size sent, as today).
   - Without the guard, the covered test fails (checked by removing it).
3. **A pane resized and restored while covered: on uncovering Tower skips the same-size resize, so the
   screen may stay stale until the agent redraws.** Changed at the cause.
   - The covered terminal was refitted locally as its pane changed, so xterm reflowed its screen to a
     size the program was not drawing for.
   - A covered terminal is no longer refitted as its pane changes: no debounced fit from the pane's
     size watcher, from the tab being shown again, or from the settle refit.
   - The mount's fit and the replay's are kept; the replay must be written at the settled width
     (Issue #2119). Uncovering fits it, once.
   - Sending the same-size resize anyway would not have helped: an unchanged size makes no SIGWINCH on
     Linux or macOS. A new test fails without the gate.
4. **`recordsOpened` is counted but never asserted.** Changed: the timing test asserts one open per
   read that found the record grown, and none for 200 idle polls.

## The architect's integration review — REQUEST_CHANGES

1. **`ConversationStream.write` ignores what `res.write()` returns.** A page that stops reading (a
   frozen phone tab, a stalled tunnel stream) made Tower queue without bound: up to 128 KiB a second per
   stalled stream, across up to 64 streams. Changed in this PR, with no pause and resume machinery.
   - **The rule.** Before each tick's first write, and before each nudge, Tower compares what it still
     has queued (`writableLength`) with 1 MiB beyond the stream's last window
     (`CONVERSATION_STREAM_QUEUE_BYTES`). Past that, it ends the stream and logs one line of numbers,
     never text. Ending destroys the response, which frees what it held; `end()` would wait for a page
     that is not reading. The page reconnects by cursor and gets its open cards whole. A stream that
     keeps stalling keeps being ended.
   - **Why 1 MiB.** It is about 8 s of the largest card, which is sent whole twice a second: a tab
     switch, a collection pause or a tunnel's brief stall does not end a stream. Worst case, with every
     stream stalled at once: 64 × (1 MiB + a window + one tick).
   - **Why a window does not count.** An entry is never split, and prompt and reply text are not cut, so
     one window can pass any fixed bound. Counting it would put a slow page into a reconnect loop on
     such a conversation, downloading the window again each time.
   - **Test, Tower's half** (`stream.test.ts`). A raw socket reads the opening, then nothing.
     - Tower ended the stream after 29 of the largest cards.
     - Its queue never passed the bound before a tick: at the end, 1,050,296 bytes against
       1,049,629, which is 1 MiB plus the 1,053-byte opening. After a write it was never more than one
       card past the bound.
     - The log line is checked to carry no text.
     - Its place under the cap is released: with a cap of 1, the next stream is served.
     - Back by cursor, it gets the reply recorded meanwhile once, then the card whole.
     - A page that reads keeps its stream through a 2 MiB window and 4 MiB of cards.
   - **Test, the page's half** (real Tower, `spec-2136-conversation.test.ts`, "the stream bound").
     - The prefix stand-in stops reading Tower's answer while the page stays connected, and the agent
       writes tool calls of 60 KiB.
     - Tower ends the stream with its log line. The stall then clears: the page gets what Tower sent
       before the end, sees the end and reconnects (one new stream request).
     - What it missed is more than a window, so Tower answers `reset` and the latest window (R3.7).
       Paged back with "Show earlier" to the start, the history appears once, all 72 calls once with no
       item twice, and the card whole, once; the recorded reply then replaces the card.
   - **Found while building the test.** A reader that is not reading never learns that the answer ended,
     because the end comes after the bytes still unread. Codev Cloud's tunnel reads Tower's answer with
     backpressure, so the same holds there. Tower's memory is freed at once either way. The page learns
     of the end when the stall clears, or after 45 s of silence (three missed pings) if it never does.
   - The bound is in the review's Costs measured.
