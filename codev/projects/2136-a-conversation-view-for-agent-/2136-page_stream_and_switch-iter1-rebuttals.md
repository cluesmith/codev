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
