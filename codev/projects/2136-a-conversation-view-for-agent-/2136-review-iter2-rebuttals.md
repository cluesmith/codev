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
   - Rerun against Claude Code 2.1.341 on the final build, at the architect's second integration
     review: PASS. One passed text held a reminder, one reminder's words were checked, and none reached
     the stream. The report in the review's SC1.20 replaces the earlier run's.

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

## The architect's second integration review (on 4e54d179a): REQUEST_CHANGES

1. **The bound was bypassable.** Agreed. `overQueued()` added the last window's size to the bound for
   the life of the stream. A page that had read a large opening window and stalled later could queue
   that many bytes again on top of the 1 MiB. The allowance is for the window while it is in the queue,
   not for ever.
   - **Changed.** The first check that finds the queue at or under 1 MiB drops the allowance
     (`windowBytes = 0`). A window still in the queue keeps it. The log line now says how much of the
     bound was a window's allowance: "past N (1 MiB, plus W for a window still queued)".
   - **Test: read, then stalled** (`stream.test.ts`). A 4 MiB window read in full, then nothing: ended at
     1,050,304 queued against 1,048,576, after 62 of the largest cards; the allowance in its log line is 0.
   - **Test: stalled during the window.** The page reads 64 KiB of a 6 MiB window, then nothing. With
     more than 1 MiB of the window queued, fifty small writes leave the stream open and log nothing. Only
     1 MiB more beyond the window ends it, and the line's allowance is the window's size.
   - Without the drop, the first test and the earlier small-opening test fail (checked by removing the
     line).
   - The real-Tower test's log assertion now expects a bound of 1,048,576 with no allowance, since the
     page had read its opening.
   - **Found on Windows** (run 48483732072 failed the second test; 48486831748 measured it). After the
     page stopped 64 KiB into the 6 MiB window, Tower's queue held 10 bytes: the kernel took the window
     whole. The test had required the window to be in Tower's queue. It now requires that only on
     macOS and Linux, where it is. On every platform it checks that the stream is not ended for the
     window alone, and that the end line's allowance matches where the window was: the window's size
     on macOS (6,292,369), 0 on Windows. Both report their numbers.

2. **2.1.341 was listed as verified by a check it had not passed.** Agreed. Of the two ways offered, I
   took the rerun.
   - Run on the final build (the change above compiled), plain, `haiku` by `--model`, a scratch Tower on
     port 14339 with its own state, sockets and HOME. It read only its own session's record. The
     `model` key in `~/.claude/settings.json` was unchanged. Load 2.9 at the start.
   - **PASS**, every item, on Claude Code 2.1.341 at 05:57 UTC. The stronger reminder item: 42 record
     entries hold the tag; one text Tower passes holds one, balanced and on the stream; one reminder's
     words checked, none on the stream.
   - The report replaces the 01:15 UTC one in the review's SC1.20. `claude-contract-versions.ts` is
     unchanged: 2.1.341 now stands on a run of the check as it is.

## Merging main at 9027c79e2 (#2165, the cloud-link fixes for #2161), at the architect's word

- One conflict: `packages/codev/playwright.config.ts`'s `testIgnore`, where main added
  `PASTE_LIMIT_SUITE` and this branch `CONVERSATION_SUITE`. Both kept.
- `Terminal.tsx` merged without conflict. Main changed paste handling: a capture-phase paste listener, a
  failure notice, and an image paste's propagation stopped. This branch's covered terminal (the prop, the
  fit and replay guards) is on other lines. apps/web's vitest (1,477) and the stub Playwright specs (77,
  Chromium and terminal-in-agent-pane) pass on the merge.
- Main now refuses an oversized request body with `refuseOversizedBody`, so the client receives the 413
  instead of a reset, and its routes rethrow `BodyTooLargeError`. This branch's one body-reading route,
  the conversation setting's PUT, still answered 413 itself and ended the response under a client still
  sending. It now uses the helper, and its test checks the 413 with `Connection: close` (52ebf4e8a).
  This branch's other routes read no body.

## Merging main at 5d7b30c8d (#2171, messages held after a Tower restart), at the architect's word

- One conflict, `packages/codev/src/terminal/pty-session.ts`.
  - Fields: this branch's `committedResizes` and main's repaint-nudge arm and in-flight flag, all kept.
  - `resize()`: main split it into `resize()`, which records the request, and `applyGeometry()`,
    which commits a resize that landed; #2164's repaint nudge calls `applyGeometry` to shrink a row and
    restore. Taken as main has it, with `resizeCount` counted in `applyGeometry`: the nudge's two
    resizes reach the process, and `resizeCount` is documented as the resizes that do. A test in main's
    nudge file now says so (two for a nudge that drew, none for a shrink that did not land).
  - The live card already drops a turn mark when the mirror is resized (`live/mark.ts`), so a nudge
    is treated as any viewer's resize.
- The SDK's build had to be refreshed for codev to see main's new `hold-verdict` exports; nothing in
  this branch uses them.

## A timing bound on Windows

Windows run 48487633115 (on 52ebf4e8a) failed one test, this branch's own: the 50 MB record's window
read took 329 ms against a 200 ms bound. The earlier Windows runs passed it; this Mac takes 8 ms. The
200 ms was mine, ten times tighter than SC1.8's 2 s for the whole page to open. The guard against
reading the record forward is structural (the window reads under a fifth of the record, `bytesRead`),
and it stays. The time is now held to half of SC1.8's budget, 1,000 ms, and reported in the test's
meta.

## Merging main at e2558407d (#2168, the account's coordinator, Spec 2125): migration v28

- Spec 2125 merged first and holds migration v27, so `owner_settings` is now v28 and
  `GLOBAL_CURRENT_VERSION` is 28, per the architect's ruling of 00:27 UTC (whichever merges second takes
  the next number).
- Conflicts: `db/migrations.ts` (both import lists kept; main's step stays v27, this branch's follows it
  as v28) and six migration tests that each named v27 as the step after theirs, now v27 (Spec 2125) then
  v28 (Spec 2136), their version assertions at 28. Main's check that v27's line is logged last now
  checks the last two lines, v27's then v28's.
- The upgrade paths: `spec-2136-migration-v28.test.ts` takes a database at 27 (this step alone, one log
  line, markers 1 to 28) and one at 26 (v27's line, then v28's, markers 1 to 28, both tables made).
  `peer-storage-migration.test.ts` walks a v20 database on real tables through both, in order.
- No tunnel or peer file overlapped. Both sides changed `tower-routes.ts`, `tower-server.ts`,
  `schema.ts` and the types' `api.ts` and `index.ts`, on different lines.
