# aspir-2141: conversation view, step 2 (type and answer from the page)

## 2026-12-11: specify

- The architect's brief: the spec file is a short statement that this is step 2 of approved Spec 2136,
  with any change to it flagged at the top; then the plan; then **hold** for the owner's word on the plan.
  First thing to ship: the box, working end to end at phone width. R9 (asks) after. Nothing that runs a
  real Claude Code starts before the architect's word on exact commands, model, directories and cost.
- Read: Spec 2136 and its review, step 1's code, the per-terminal lock, the render gate, the size holder
  (Spec 2202), #2146's dialog guard, the lifecycle reporter.
- Found while reading, now in the spec:
  - Issue 2141's own comment (typing must not take the terminal's size) is answered by the approved
    transport: `line` and `key` are control frames, and only data frames, `resize` and `take` reach the
    size holder. SC2.17 asserts it.
  - R8.6's single look at Claude Code's box can land inside a redraw (about 40% of PTY pieces end in
    one): C1 makes it look between redraws, for up to a second.
  - Stop must not write Esc into the account dialog (#2146): C2. A second Esc at an idle Claude Code
    opens its rewind list, unseen: C3.
  - Under the view, a terminal connection that gave up after six tries has no way back on a phone (its
    Refresh button is covered). Spec detail 2.
  - Claude Code records a long delivered message inside `<pasted_content>` tags. R8.6 writes every long
    or multi-line line as a paste, so a long dictated prompt may reach the model as pasted text. To be
    measured (open question 2).
- Spec review (codex, claude): both REQUEST_CHANGES. Answered in place: part two (R9) is now decided for
  every outcome of the measurement (detail 10); the framing of a long line likewise (detail 11); "settled
  reading" defined by state (detail 8); Stop only when Claude Code shows working (C3, detail 9); Press
  Enter only when the box holds that line (C4); SC2.22-SC2.27 added. Not taken: reusing the mailbox's
  composer-stability clock (#1664) for lines, which is time-based and cannot be tested byte by byte.
- Merged origin/main for PR 2222 (the signalling fix); the two excluded test files are safe again.

## 2026-12-11: plan

- Plan written: nine phases. Phase 1 is one session of a real Claude Code (measurement plus the captures
  later phases replay), on the architect's word. Then Tower's half (the lock's line holder and a settled
  reading; the delivery), the page's half (the channel with no visible change; the box at phone width),
  Stop, #2128, history and guards, the real-Tower suite and contract check.
- Recommended to the owner: two pull requests as two projects (porch merges a project once, at its end);
  answering asks gets its own issue after the measurement.
- Plan review (codex, claude): both REQUEST_CHANGES, all taken. The main ones: every key and line decides
  on a reading taken in the same synchronous step as its write; `store.interrupted()` closes the turn so a
  late report cannot set it working again; a small `TerminalLink` in the main chunk so the input code stays
  in the view's lazy chunk; typed framing capped by the 0.8 s write bound; SC2.19 gets ground truth from
  the box's timeline in phase 1's captures.
- Found: `tower-websocket.ts`'s message handler types any frame whose handling throws into the terminal
  as raw input. The new frames are dispatched outside that `try`, with a test.
- Holding for the owner's word on the plan and the architect's word on phase 1's session. `porch done`
  for the plan waits for that word, so porch does not move to implement.
