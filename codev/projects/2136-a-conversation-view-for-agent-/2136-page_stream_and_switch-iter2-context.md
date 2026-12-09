### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 7 is largely sound, but one setting-refresh race remains; phase 6’s clipping fixes leave cut markers detached from three newly rendered values.
- claude: APPROVE — Phase 6's round-3 findings are each fixed for every instance, and phase 7 meets its deliverables with strong unit and scenario coverage; only minor style/robustness notes remain.

### Builder Response to Iteration 1
# Phase 7 (`page_stream_and_switch`), iteration 1: responses to the reviews

Codex asked for changes (two points); Claude approved, with seven minor points. I agree with both of
Codex's points and fixed them. I also fixed five of Claude's seven in place, and left two as they are,
with reasons below. Every fix has a test that I watched fail against the code before it.

## Codex (REQUEST_CHANGES)

### 1. Commit e81cb81a9: cut marks for a question's header, an option's label and a todo's state

**Agreed; fixed.** Those three values were drawn with the size rule, but their paths were not among the
paths their renderers declare. So a cut in one was listed at the bottom of the call, not beside the
value, against R4.3 ("marked where it happens").

- `QUESTION` now declares `questions.*.header` and `questions.*.options.*.label`; `TodoWrite`
  declares `todos.*.status` (`tools/index.tsx`).
- A cut header's mark is the first thing under the header. It does not go inside the label, whose
  uppercase style is not the mark's. A cut option label's mark comes after the label.
- A todo's state is now in a `div`, so a cut state's mark sits in it beside the word. `ClippedInline`
  takes a `cut`, as `ClippedPlain` does.
- Test: `tools.test.tsx`, "marks a cut question header under it, a cut option label after it and a cut
  todo state beside it", checks each mark's place. The exactly-once matrix still covers every path.
- With the three paths taken out of the declarations again, the placement test and the matrix's five
  cases for those paths fail: each mark is then drawn twice.

### 2. The setting could stay stale after the page was hidden

**Agreed; fixed, and wider than reported.** `useSSE` set `reconnected` only from the second
*answered* connection. That misses two cases:

- the page is hidden before Tower answers its first connection (Codex's case);
- the page loads in a background tab and makes no connection until shown (the same gap, not named in
  the review).

In both, the first `connected` frame said `reconnected: false`, so the store did not read the setting
again, and a change made in the gap was missed until the next reload.

- `SSEFrameInfo.reconnected` is now `afterGap`: the connection followed a time without the stream.
  The flag is set when the page hides (answered or not), when a connect is skipped because the page is
  hidden, and when a stream ends or fails. It is cleared when a connection is answered.
- An unmount's close is not a gap. React's StrictMode closes and reopens at mount, so a page whose
  stream opened at once still reads the setting once (SC1.1's counts are unchanged).
- The store reads again on `connected` with `afterGap`.
- New test file `__tests__/useSSE.gap.test.ts`, with a fresh module per test:
  - the flag's five cases: opened at once (under StrictMode), hidden before the first answer, loaded
    hidden, Tower refusing a connection (503) before the retry is answered, and the next connection
    after a gap;
  - the setting end to end for both of the gap cases, and the read-once case.
- With the two hidden cases no longer counted as gaps, five tests fail. With a refused connection no
  longer counted as one, its own test fails. Every hook is unmounted after its test, pass or fail, so
  one failure cannot spill into the next test.

**Left as is, and named in the review:** at load, a change made between the page's first read and the
stream's first `connected` (milliseconds) is still missed until the next gap. Reading again on every
`connected` would close it, at the cost of a second read on every page load.

## Claude (APPROVE): the seven minor points

1. **`.cv-body` declared twice. Fixed.** The view's wrapper is `cv-view-body`. `.cv-body` is again
   only an opened item's body.
2. **Any `hello` reset the backoff. Fixed.**
   - The delay starts afresh only when the dropped stream had been open `STEADY_MS` (15 s, the
     backoff's ceiling) after its `hello`. One that drops sooner keeps doubling, so a Tower that says
     `hello` and drops is not asked every second.
   - In the existing backoff test, the stream now lives 15 s before it drops.
   - New test: "a stream that drops soon after its hello keeps doubling the delay". It fails when any
     `hello` resets the delay.
   - The dedupe test's second wait is now 2 s, as its stream drops soon after `hello`.
3. **Hide messages and the fold position not shared between panes. Fixed.** R5.3 and R5.13 both
   say "remembered per device".
   - `usePrefs.ts` keeps one copy per page, shared by every view through `useSyncExternalStore`.
   - A position moved in one view moves the other's too, and resets that view's own toggles, as
     `setPosition` does in the view where it was moved.
   - Each view's own toggles stay its own. The store reads storage again once every view has gone.
   - Another browser tab on the same device still takes a change at its next mount, as before.
   - Test: `__tests__/conversation/usePrefs.test.ts`. Two of its three cases fail against the old
     per-view hook.
4. **The Conversation control is under the `inert` cover in Conversation mode. Not changed; it will
   be named in the PR.**
   - R2.4 puts the control in the terminal's floating controls. While the view covers the terminal,
     those controls are covered too: the cover makes the hidden terminal and everything in it unable
     to take a key or a click.
   - The view's header gives the same two things: the Conversation | Terminal switch, and "Turn off
     the conversation view (every agent, every device)" in its menu.
5. **The covered terminal's blur. Kept.** The plan asks for it. It is named in the PR as a cost on
   phones to measure in phase 8's phone pass.
6. **Root-level tests outside `check-types`. Fixed.**
   - `tsconfig.json` now includes `AgentPane.test.tsx`, `App.agent-pane-off.test.tsx`,
     `useSSE.payload.test.ts`, `useSSE.gap.test.ts`, and `setup.ts` for jest-dom's matchers.
   - `pnpm check-types` passes.
   - The other root tests stay out, as before: some have type errors from before this project.
7. **`ConversationAgentDirectory`'s memo never pruned. Fixed.**
   - When it makes a fresh entry, the directory drops expired ones, at most once per
     `AGENT_MEMO_MS`. Dropping an expired entry loses nothing: it would be asked afresh anyway.
   - `/api/state` gains no work per request (the ruling's condition): at most one pass over a
     handful of entries every 5 s.
   - Test: `agents.test.ts`, "drops what it remembered of a terminal that has gone, once that has
     expired". It fails without the sweep.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration


---

## The builder's brief for iteration 2


Iteration 1 covered commits e81cb81a9 (phase 6's round-3 fixes), 6f1cda381, ed8bbe155 and 1e695c9ca.
Codex asked for changes; Claude approved, with seven minor points. My response to each point, with
the tests and the breakages they caught, is in `2136-page_stream_and_switch-iter1-rebuttals.md`.

**Please review the changes since iteration 1:**
`git show e2a7d8b00 5a0e82d8f` (code and tests). Commit cdac48f72 holds the responses and the thread.

1. **Cut marks beside a question's header, an option's label and a todo's state** (Codex 1, R4.3).
   - `tools/index.tsx`: the paths each renderer now declares.
   - `tools/Question.tsx` and `tools/Todo.tsx`: where each mark is drawn.
   - `Foldable.tsx`: `ClippedInline` takes a `cut`.
   - Test: `tools.test.tsx`, the placement test; the exactly-once matrix is unchanged.
2. **The setting read again after any gap in the dashboard's event stream** (Codex 2, R2.7, R13.5).
   - `hooks/useSSE.ts`: `SSEFrameInfo.afterGap` replaces `reconnected`. A gap is the page hiding,
     a connect skipped while hidden, or a stream that ended, failed or was refused. An unmount's close
     is not one.
   - `conversation/useConversationSetting.ts`: the store reads again on `connected` after a gap.
   - Tests: `__tests__/useSSE.gap.test.ts` (new), with the payload and store tests updated for the
     renamed field.
   - Open to your view: at load, a change made between the page's first read and its stream's first
     `connected` (milliseconds) is still missed until the next gap. Reading on every `connected` would
     close it, at the cost of a second read on every load.
3. **Hide messages and the fold position shared by every view on the page** (Claude 3, R5.3, R5.13:
   "remembered per device").
   - `conversation/usePrefs.ts`: one copy per page via `useSyncExternalStore`. Each view's own
     opened and closed items stay its own, and start afresh when the position moves.
   - Test: `__tests__/conversation/usePrefs.test.ts` (new).
4. **The backoff starts afresh only after a steady stream** (Claude 2, R3.7).
   - `conversation/streams.ts`: `STEADY_MS` is 15 s after `hello`.
   - Tests: `streams.test.ts`. The backoff test's last stream lives 15 s before it drops; a new test
     shows a stream dropping soon after `hello` keeps doubling the delay.
5. **Tower's agent memo drops expired entries** (Claude 7).
   - `servers/conversation/agents.ts`: at most one pass per `AGENT_MEMO_MS`, made only when a fresh
     entry is, so `/api/state` gains no work per request.
   - Test: `agents.test.ts`.
6. **Smaller changes.**
   - The view's wrapper is `.cv-view-body`, not `.cv-body` (Claude 1).
   - `apps/web/tsconfig.json` includes Spec 2136's root-level tests and `setup.ts`, so
     `pnpm check-types` covers them (Claude 6).

Not changed, and to be named in the PR:
- In Conversation mode, R2.4's control is under the cover; the view's header gives the same switch
  and Turn off (Claude 4).
- The covered terminal's blur stays, as the plan asks (Claude 5).

**Also done since iteration 1: the architect's condition (2).** The dashboard Playwright suites passed on
the branch with the setting off (`dashboard-e2e.yml` run 48308960266, at 2cae001fc):
- main config: 61 passed, 4 skipped;
- decisions: 18 passed;
- peers: 17 passed;
- machine-manager: 75 passed, 2 skipped.

These are the same counts and skips as main's latest nightly.

Tests: apps/web vitest 87 files, 1424 passed and 1 skipped (Node 26 here needs
`NODE_OPTIONS=--localstorage-file=…`); Playwright 50 passed; `pnpm check-types` clean.
