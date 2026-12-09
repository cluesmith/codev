# Phase 7 (`page_stream_and_switch`), iteration 2: what to review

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
