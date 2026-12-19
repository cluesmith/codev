# Review: Conversation view for Codex agents, type and send from the page

## Summary

A Codex architect's or builder's conversation view now has the box a Claude Code agent's has, in the
same place, with the same controls: a line (which steers a running turn, as Codex's own Enter does),
images, Stop, Press Enter, Clear it and drafts. The line "Codex takes typing in its terminal." is gone.
It is Spec 2141's one line path. What differs between the two programs is held in an input profile on
each harness definition (Spec 2410's seam), not in `isClaudeCode` branches. Every Codex rule is taken
from measurements of a real Codex 0.177.4, made before the spec on the architect's word and replayed by
the tests; no test launches Codex. Built in five plan phases. Answering Codex's approvals and the live
card stay out of scope, as the spec says.

## Spec Compliance

- [x] SC1: a Codex tab shows the same box in the same place, and no longer shows "Codex takes typing in
  its terminal." (Phase 4). Screenshots are in `codev/reviews/2414-conversation-view-for-codex-ag/`,
  taken at phone width (390 px) first and then wide (1280 px): a typed line, the box while Codex works
  (Stop on) and a line refused because Codex's box holds text, with Clear it and Open terminal. The real
  Tower e2e SC-PAGE-4 (`spec-2136-conversation.test.ts`) asserts the box and the start-up card's Open
  terminal on two scratch Towers. It passed in the review phase (1 passed, 10.8 s, port 4731, both
  Towers stopped after).
- [x] SC2: a line is one bracketed paste with Enter 80 ms after it, written only on a settled reading of
  an empty box inside a `'line'` hold. It is refused on text and on no box. A box that holds exactly
  this line gets Enter alone. A frame still being drawn (cursor hidden) is read again, not refused
  (Phases 1, 3; `codex-box.test.ts` reads every cut of all nine captures, `codex-line.test.ts`).
- [x] SC3: Stop writes Esc only on a reading that shows `esc to interrupt`. It refuses on the idle box,
  after `esc again to edit previous message` and on the approval dialog. No reading in any capture is an
  ask (Phase 3).
- [x] SC4: the stopped line comes back with its images once the agent is idle. It does not come back in
  any of the seven cases SC4 lists. A Stop from the terminal gives the line back as a page Stop does
  (Phase 5; `stopped.test.ts` has 26 tests on the captured early timeline and timelines built from it,
  plus three component tests in `codex-tab.test.tsx`).
- [x] SC5: Press Enter, Clear it, take, put and images behave on the captured screens. Clear it empties
  the unknown command left with the cursor at its start (Ctrl+E first). It refuses a cursor above the
  box's last row as `caret-not-at-end` (Phase 3).
- [x] SC6: a reading within a resize's quiet is unsettled. Codex's next frame ends the quiet only when
  nothing was written to Codex during it, and otherwise only the 3 s do (amended, see Deviations). A
  look that starts in the quiet waits for its end and then writes (Phase 2).
- [x] SC7: every notice and word on a Codex tab's box names Codex. The words test pins each Claude Code
  text, then checks that Codex's is the same text naming Codex (Phase 4).
- [x] SC8: Claude Code's tests pass. Its test files changed only where a word constant became a function
  of the program's name (`'Claude Code'` passed in) or a call or fake session gained Claude Code's
  input profile. No assertion about Claude Code changed (every phase; checked line by line before each
  commit). The Codex no-box tests now assert R1.
- [x] SC9: no test launches Codex, Claude Code or a Tower on 4100. The captures stand in for Codex, and
  the e2e uses its own scratch Towers.
- [x] SC10: the dashboard browser suite (`dashboard-e2e.yml`) passed on 7bcfaec6b, the last code change
  before the gate (run 50346558009): every part green, with no retries, and the conversation suite 190
  passed. Commits after it change only this review. An earlier run on 0aa264962 found the one test fixed
  in 7bcfaec6b (Deviations, Review phase).
- [x] SC11: sending, stopping and a notice's buttons leave the selected tab unchanged. The Playwright
  Codex scenarios check this at phone and desktop sizes (Phase 4).
- [ ] SC12: the verify phase, with a real Codex on a scratch Tower, needs the architect's word to
  launch Codex. Not run yet. It also settles the spec's one assumption: whether Codex's reporter reports
  a turn stopped before its prompt was recorded.

## Deviations from Plan

**Spec amendments made during implementation.** Each one was found by replaying the captures.
- **The working sign (M4, R4.3; Phase 3).** The spec named the footer's `esc to interrupt` alone. That
  text is missing for the first 0.8 to 3.3 s of every captured turn. Until the reply streams, Codex says
  it in its `• Working (0s • esc to interrupt)` row above the box. Codex's profile now reads either one,
  taking the row only as the nearest row above the box. With the footer alone, a Stop in the first
  second of a turn would have been refused.
- **The resize quiet (M5, R4.4, SC6; Phase 2).** The plan said Codex's first frame after a resize
  settles the reading. In the `edges` capture, that frame drew the box empty while Codex still held a
  paste written 0.8 s earlier, and the paste was drawn 2 ms later. Input written during the quiet (a
  person's keys or a message) now keeps it from ending at a frame; only the 3 s end it.
  `SessionScreen.noteInput()` is called from `PtySession.write`. A terminal's own reply to Codex's
  queries is not counted.

**Per phase.**
- **Phase 1:** the line-session adapter is its own module (`line-session.ts`), because a Tower test mocks
  `deliver-line.js` whole. The replay asks the mirror for the cursor's state, because a cursor show
  split across two writes fooled a stretch cutter.
- **Phase 2:** as amended above.
- **Phase 3:**
  - The page kept a fixed list of the key refusals it knows, and would have shown the new
    `caret-not-at-end` as the generic refusal. The list is now a `Record` over `KeyRefusal`.
  - `input-ready` now says `{}` for a terminal with no profile (it said `drafts: true`).
  - The seam test's toy harness gained `input: null`, a type gap only.
- **Phase 4:**
  - `startupOpensTerminal` was removed rather than set true for Codex. The start-up card shows Open
    terminal by `harness.capabilities.input`, as the waiting card already did, so the two cards cannot
    disagree.
  - The caret refusal names the program ("the cursor in Codex's input box").
  - `App.agent-pane-off.test.tsx` asserted Spec 2410's "a Codex tab lends no link"; it now asserts the
    link is lent.
  - `FixtureInputDriver` gained a harness parameter.
  - The e2e SC-PAGE-4 now expects the box.
- **Phase 5:** read stricter than the plan, both failing safe:
  - Condition 2 needs a served state at the send. A null state is not "showed not working".
  - Condition 4 needs `idle` now. `needs-input` is a turn still running.

  A "reply" in condition 5 is any entry the agent wrote, thoughts and tool steps included. This can
  only keep a line from coming back.
- **Review phase:**
  - Claude's PR review found that a Stop on Codex's idle box holding text was refused as Claude Code's
    `box-holds-text`. It is now `not-working` (R5.2), through the profile's `workingShownWithText`.
  - The dashboard browser suite found one more test asserting that a Codex terminal takes no line or
    key: Spec 2141's real-Tower `spec-2141-input.test.ts` (SC2.25), which SC8's list missed. It now
    asserts R8.1. By its workspace's route, the Codex stub's terminal answers `not-ready` or `busy` and
    has nothing written to it (the stub draws no Codex box). A shell, and any terminal by the machine's
    root route, are still `rejected`.
  - `codex-box.test.ts` replayed all nine captures in one `beforeAll`, which ran past its 60 s limit
    under CI's coverage run. It is now one hook per capture.

## Consultation Feedback

This workspace's `porch.consultation` names two reviewers, Codex and Claude, so Gemini ran in no round.
ASPIR has no review per plan phase. No round had a `CONSULT_ERROR`.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: R5.4 does not tie an unmatched line to the interrupt that should restore it →
  **Addressed**: R5.4 now has six conditions, every one needed.
- **Concern**: record-timeline tests for the edge cases → **Addressed**: SC4 names each case. Phase 5
  tests each one.

#### Claude (REQUEST_CHANGES)
- **Concern**: Esc could answer Codex's approval "No" through Claude Code's ask rule → **Addressed**: a
  Codex reading never reports an ask (R4.6), so Stop is refused there by construction.
- **Concern**: R3.4 (a `/` line) was not measured → **Addressed**: measured (runs 8 and 9, no model
  turn). An unknown command stays in the box with the cursor at its start, so Clear it leads with
  Ctrl+E (R6.2).
- **Concern**: a pasted `/st` showed no popup → **Rebutted**: the capture shows Codex's filtered command
  list. The row is in M1.
- **Concern**: the hidden-cursor rule was looser than Claude Code's → **Addressed**: narrowed to Codex's
  approval dialog, and only to refuse.
- **Concern**: R3.1 contradicted Issue #2260's Enter-alone case → **Addressed**: kept for Codex.
- **Concern**: the 2 s resize quiet exceeds the 1 s look → **Addressed**: a look in the quiet waits for
  its end, at most 3 s more.
- **Concern**: R5.4 could double a line → **Addressed**: conditions 2 and 5 exclude the known cases. R5.4
  says what is drawn if the prompt shows up anyway.
- **Concern**: SC8 could not hold literally → **Addressed**: reworded.
- **Concern** (the reviewer's suggested cut): drop R5.4 → **Rebutted**: without it the stopped line
  would stay drawn as sent forever.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Phase 2 (now 3) could not pass on its own → **Addressed**: Tower's one source is the
  harness definition. Phase 4 flips the table and ties the two together with a test.
- **Concern**: the Windows workflow is needed → **Addressed**: it is dispatched on the branch and linked
  in the PR.
- **Concern**: keep `TerminalTyping` → **Addressed**: kept, for a listed harness without input.
- **Concern**: SC4's two-page case needs a named test → **Addressed**: Phase 5's component test.

#### Claude (REQUEST_CHANGES)
- **Concern**: removing the typing line takes away the start-up card's Open terminal → **Addressed**: the
  card shows it by `capabilities.input` (see Deviations, Phase 4).
- **Concern**: Clear it's refusal would render Stop's notice → **Addressed**: Clear it has its own
  `caret-not-at-end`.
- **Concern**: Claude Code's `/` menu commands would apply on Codex tabs → **Addressed**:
  `ProgramWords.menuCommand` is per program, and Codex has none.
- **Concern**: a region-end false clean → **Addressed**: the rule-below guard. In all 221 boxes located in
  the captures, the region ends at the rule.
- **Concern**: where `lastResizeAt` is set → **Addressed**: in `applyGeometry`. A dropped resize sets
  nothing.
- **Concern**: `CSI ?25h` with several parameters → **Addressed**: the parameter list is tested.
- **Concern**: the box's marker came from Claude Code's → **Addressed**: it is the profile's
  `markerPattern`.
- **Concern**: the Enter delay → **N/A**: already 80 ms.
- **Concern**: `workingAtSend` already exists → **Addressed**: reused. Only `turnSeen` is new.
- **Concern**: comparing an ISO time with epoch milliseconds → **Addressed**: `Date.parse`, and a time
  that does not parse refuses the return.
- **Concern**: Phase 1 is too large → **Addressed**: the resize quiet became Phase 2.

### Review Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: SC10, the dashboard browser suite on the gate head, is not yet run or named →
  **Addressed**: it was run on the gate head (run 50346558009, on 7bcfaec6b), passed, and is named in
  the PR body.
- **Concern**: the review's Review Phase section was a placeholder, and the PR's testing evidence needed
  updating → **Addressed**: this section, and the PR body's SC10 line.

#### Claude (APPROVE)
- **Concern**: a Stop on Codex's idle box holding text answered `box-holds-text`, whose words are false
  for Codex, where R5.2 says `not-working` → **Addressed**: a new input-profile field,
  `workingShownWithText` (Codex true), makes it `not-working`. There are tests on the two captured idle
  screens holding text, and both fail with the field set back to false. Claude Code is unchanged.
- **Concern**: SC10 → **Addressed**, as above.
- **Concern**: `deliver-line.ts`'s "the lock is held under 2 s" is wrong for Codex after a resize →
  **Addressed**: the comment states the longer hold (about 5 s at most) and the `busy` it can give an
  operator behind it, which R4.4 accepts.
- **Concern**: the experiment's README still had the resize finding as first read → **Addressed**:
  corrected, with a note that the replay found it.
- **Concern**: a condition in `composer.ts` reads as redundant → **Addressed**: reordered, with the
  same meaning.

## Lessons Learned

### What Went Well

- **Measuring before writing the spec.** About 2.9 minutes of a real Codex, confined, on the architect's
  word, decided every rule the spec gives for Codex. The captures became the tests' Codex, so no test
  launches it.
- **Replaying captures cut at every byte.** The replay found two facts that the measurement summary had
  wrong (the working sign, the resize quiet), before anything shipped.
- **One line path with a profile per program.** Making the profile a required argument meant that every
  caller the change reached was named by the compiler. Claude-only callers (interrupt watch, account
  dialog, Stuck, interrupt-Enter) name Claude Code's profile explicitly, and Claude Code's behaviour
  stayed byte for byte.

### Challenges Encountered

- **A program's screen speaks in more than one place.** Codex says it is working in a row above the box,
  then in the footer, and in neither for a few milliseconds around a steer. Read off still frames, the
  footer looked like the only sign.
- **A first frame is not proof after a resize.** Codex draws its resize before the input it held, so
  "has drawn since the resize" was not enough. The fix needed the screen mirror to learn about input
  written to the terminal, from both the person's keys and the message writer.
- **The stopped line.** Codex neither records nor returns a prompt stopped in its first 0.2 to 0.55 s.
  The page has to decide this from what it already holds, with six conditions that each fail safe.

### What Would Be Done Differently

- Replay the captures against the draft spec's rules before the spec is reviewed, not while writing the
  phase's tests. Both amendments would then have been in the spec the reviewers read.

### Methodology Improvements

- A measurement experiment's README could carry a "replayed against" line for each rule taken from it,
  so a spec states which rules a byte-cut replay has checked and which were read off screens.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, Conversation view, Codex paragraph. The Page bullet now has
  the box. A new bullet, "Typing to Codex (Spec 2414)", covers the input profile per harness, Codex's
  reading and working rules, the paste-always framing, Clear it's Ctrl+E, the resize quiet, the
  per-program words, and the stopped line's return. The line channel's "Who takes them" bullet and the
  images wire's `input-ready` now say a harness with an input profile, not Claude Code alone.
- No hot-tier change: the input profile is subsystem detail of the conversation view, not a cross-cutting
  invariant every builder needs up front.

## Lessons Learned Updates

- Routed: cold — Testing — [From 2414] Replay a capture cut at every byte against a rule before trusting
  what was read off its screens.
  - Applies when: a rule reads a third-party program's screen, and its measurements are captured as raw
    output. Does not apply when: the rule reads a format the program documents.
  - Came from: something that went wrong (the spec had two rules read off screens), caught before merge.
- Routed: cold — Architecture — [From 2414] When a path written for one program is made to serve a
  second, make the per-program profile a required argument, never a default.
  - Applies when: generalising a single-program code path. Does not apply when: the second program's
    rules are, by measurement, the same.
  - Came from: something that went right.
- Routed: cold — UI/UX — [From 2414] A page's list of the refusals it knows drops a new one without a
  word; key it by the union type, so a new member fails to compile.
  - Applies when: a page maps a wire enum to words or controls. Does not apply when: unknown values are
    meant to fall back to a generic message by design.
  - Came from: something that went wrong, caught in implementation.
- No hot-tier change: all three are subsystem-level, and the hot file is at its cap with stronger
  entries.

## Flaky Tests

- `apps/web/playwright/conversation-view.spec.ts`, Issue #2226's long press on the icon (desktop): failed
  once in the full run of the five conversation suites, passed alone 4 of 4. It is on a Claude Code
  tab.
- `apps/web/playwright/conversation-view.spec.ts`, SC1.8 "Show earlier" (desktop): the icon's bounding
  box was null in the full run, passed alone 4 of 4. It is on a Claude Code tab.
- `apps/web/playwright/conversation-input.spec.ts`, C3 second Stop 4 s after a Stop (desktop): one Esc
  of two in the full run, passed alone 4 of 4. It is on a Claude Code tab.

All three were left running. They are load-sensitive under the full run, and none touches a Codex tab.

## Follow-up Items

- Queue for after the turn (Codex's Tab) from the page, if the owner wants it. It would be a new control.
- Answering Codex's approvals from the page (out of this issue's scope; the issue says why).
- The live card for Codex (needs Codex's streaming screen read).
- Each new Codex release: re-run the experiment's `measure.mts` and replay, as 2410's format check does
  for the record.
