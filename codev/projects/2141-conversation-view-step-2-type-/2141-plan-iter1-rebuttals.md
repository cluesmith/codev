# Plan 2141, review round 1: answers

Both reviewers asked for changes. Every point is taken except where said; the plan is revised in place
(nine phases now: phases 2 and 3 of the first draft are each split in two).

## Codex

1. **R9 is in the spec but only outlined here.** The split into two pull requests is the owner's to rule,
   and this plan goes to him before anything is built (the architect's brief). Answering cannot be planned
   in full yet: the spec's detail 10 makes what it builds depend on phase 1's measurement, possibly
   nothing. The plan now says so: with two pull requests, answering is planned in its own project after the
   measurement; with one, it is planned after phase 1 and comes back to the owner as an addition to this
   plan before any of it is built.
2. **Safety checks must be redone inside the lock, just before the write.** Agreed. Lines and keys both
   decide on a settled reading taken inside their hold, and write in the same synchronous step as that
   reading (phases 3 and 6), so a turn that ends, a dialog that opens or a box that changes before the
   write is seen. Keys no longer go through `submitUnlessRecognisedScreen`: C2's screens are read from the
   same reading (`recognisedScreenDetail`). Race tests added (phase 6): the turn ends while Stop waits; the
   box changes while Press Enter or Clear it waits.
3. **The channel would sit in the lazy chunk while the eager `AgentPane` builds it.** Agreed. A small
   `TerminalLink` (send a control frame, hear frames and state, reconnect) lives in the main chunk; the
   line channel is built on it inside the lazy view. `Terminal` reads the link through a ref, so a link
   given later neither remounts it nor reconnects; a test pins that (phase 4).
4. **A late report from the interrupted turn can set it working again; all input sources; 5 s against
   2 s.** Agreed. `store.interrupted()` closes the turn: until a later `turn-started`, the session's
   `tool-activity`, `needs-input` and `turn-ended` reports change nothing, whatever their hook time; tests
   for delayed reports. Inputs: the page's Stop, `afx interrupt`, `afx send --interrupt`, and a lone Esc
   or Ctrl+C from any terminal connection (dashboard, VS Code). `afx attach` writes to the shellper
   directly, bypassing Tower: it is covered by the record's interrupt marker while a page streams that
   agent, otherwise it keeps today's behaviour, and the review will say so. The watch ends the turn as soon
   as it sees the sign, so 2 s is met wherever the sign appears within 1.5 s; 5 s is only when it gives up.
5. **Exactly one result, and async failures.** Agreed. The delivery runs in `try`/`catch`/`finally`: an
   error before the first byte answers `rejected`, after it `dropped`, logged by id; tests for both, for no
   unhandled rejection, and that nothing is typed (phase 3).

## Claude

1. **The 0.8 s write bound holds only for pasted framing.** Agreed. Typed framing is used only up to the
   length that writes within 0.8 s at the measured pace; a longer line is pasted, with the box's note. The
   spec's detail 11 gains that sentence.
2. **SC2.19 has no ground truth, and no capture holds text in the box.** Agreed. Phase 1 records a
   `draft-while-working` capture and the four `stop-*` captures, each with the box's timeline from the
   script's own keys (when the box held text, when it was empty). `composer.test.ts` checks every settled
   reading against that timeline, and `deliver-line.test.ts` uses the draft capture for `composer-busy`.
3. **Record phase 5's captures in phase 1's session.** Agreed. One session now covers the measurement and
   the captures; the second real-Claude-Code session is only for the evidence and the contract check
   before the pull request.
4. **Phase 4 (now 6) depends on phase 1; unmatchable box text.** Agreed: phase 1 is listed, and a box whose
   text cannot be matched to the line is not that line (Press Enter answers `not-ready` with Open
   terminal; the hand-back's notice says only that the box holds text).
5. **`session-submit.ts`'s header contract.** Agreed. `SubmissionKind` gains `'line'`; the header is
   amended to list the new holder and say why it alone reads the screen under the lock (bounded, and the
   only way the reading and the write are one step). An operator's ceiling may pass a line, so Stop
   always works; a line's hold is bounded under 2 s, so this happens only if that bound breaks, and the
   line is then reported `interrupted`. Tested both ways.
6. **Where `workingOnScreen` runs; two meanings of "settled".** Agreed: one meaning, `readBox`'s (detail
   8, the 300 ms input settle included), for lines and keys alike, read in the hold (item 2 above).
7. **`input-ready` before `pong`, and a Tower that answers neither.** Agreed: `input-ready` is sent
   synchronously before any await; with neither answered within 5 s the channel is `not-connected` and
   the next Send reconnects.
8. **Feeding 400 KB a byte at a time is slow for the parse, not the classify.** Agreed. Output is fed whole
   up to each stretch where the cursor is shown, then a byte at a time through it. Inside a hidden stretch
   every reading is `unsettled` by definition, so cutting there tests nothing.
9. **Phase 3 is too big.** Agreed, and phase 2 too: the holder and the reading (2), the delivery (3), the
   page's channel with no visible change (4), the box (5).
10. **Phase 5's criterion assumes the sign is always on screen.** Agreed: the criterion now holds where a
    capture shows the sign, and the review names any capture that shows none.
11. **The stand-in must reuse `conversation-screen.ts`.** Agreed: it draws with `ClaudeScreen`, adding only
    keys, the queue, Esc, the record and the reports.
