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


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — Most iteration-1 findings are fixed, but reconnect refresh can still reuse a stale pre-gap setting read.
- claude: APPROVE — Both of Codex's findings and all five of Claude's accepted points are fixed at every instance, with tests that would fail against the prior code; the two deferrals are correctly argued and the load-time setting window should stay open because SC1.1 requires a single read.

### Builder Response to Iteration 2
# Phase 7 (`page_stream_and_switch`), iteration 2: responses to the reviews

Codex asked for changes on one point; Claude approved. I agree with Codex's point and fixed it in
commit 0a7e53243.

## Codex (REQUEST_CHANGES): a read after a gap could reuse a read begun before it

**Agreed; fixed.** `ConversationSettingStore.load()` shared any read in flight. Say the page's first
read was still out when the stream came back after a gap. The post-gap `connected` then reused that
read, whose answer could predate a change made in the gap, and the page stayed stale.

- `load(begunNow)`: a caller that needs a read begun after now gets one more read, begun once the
  one in flight answers. The post-gap `connected` asks for this. Two gaps while one read is out share
  that one further read, since it begins after both. Any other load (`retry`) still shares the read
  in flight.
- The test that kept the old behaviour ("a read already out is shared, not repeated") now covers only
  a plain load sharing a read.
- New test, as asked: a read begun before the gap answers `off`, the read after it answers `on`, and
  the page ends on `on` after two reads. It fails when the post-gap `connected` shares the read in
  flight.
- Added in porch's iteration-3 pass (its checklist: every new error path has a named test): a read out
  at the gap that *fails* is still followed by the read after the gap, and the page ends ready with
  Tower's value. It fails if a failed read stops the follow-up.
- apps/web: vitest 87 files, 1426 passed and 1 skipped; `pnpm check-types` clean.

## Claude (APPROVE)

No changes asked for.
- On the open question, Claude agrees to leave the load-time window as it is. SC1.1 requires one
  read of the setting on a normal load, and reading on every `connected` would make it two.
- Its one note, for the PR: a cut in an option or todo past the 20th row is marked only after
  "Show all", as the value it belongs beside is hidden too. That is unchanged from before this
  iteration (`todos.*.content` behaved the same way). It will be named in the PR.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration


---

## The builder's brief for iteration 3

**Please review the changes since iteration 2:** `git show 0a7e53243 3701371ee`, in
`apps/web/src/conversation/useConversationSetting.ts` and its test.

- **Codex's iteration-2 point** (a setting read wanted after an event-stream gap could share a read
  begun before the gap).
  - `load(begunNow)`: the post-gap `connected` asks for a read begun after now. When a read is in
    flight, one more read begins once it answers, whether it succeeded or failed.
  - Two gaps while one read is out share that one further read, since it begins after both. A plain
    load (`retry`) still shares the read in flight.
- **Tests** (`__tests__/conversation/useConversationSetting.test.ts`):
  - a read begun before the gap answers `off`, the read after it answers `on`, and the page ends on
    `on` after two reads;
  - the same, with the read begun before the gap failing; the page ends ready with `on`;
  - a plain load still shares the read in flight.

  Each of the first two fails against the code without its part of the fix.
- **Unchanged since iteration 2:** everything else in the phase. Claude approved iteration 2, and
  agreed the load-time window stays open, since SC1.1 requires one read on a normal load.

Tests: apps/web vitest 87 files, 1426 passed and 1 skipped (Node 26 here needs
`NODE_OPTIONS=--localstorage-file=…`); `pnpm check-types` clean; Playwright 50 passed at iteration 1,
with no browser-facing change since.
