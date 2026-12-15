# air-2374 thread — Overview: no harness's 5-hour window on the Harnesses block

## 2026-12-15 — implement

- Follow-up of #2364 (PR 2366), which left out Claude's 5-hour window with a Claude-only filter in
  `apps/web/src/machine/harnesses.ts`. This widens that one filter to every harness.
- Checked how the usage read names a 5-hour window, per harness, in Tower's readers:
  - Claude: `five_hour` → `'5-hour'` (`claude-usage.ts`, `parseClaudeUsage`).
  - Codex: `window_minutes: 300` → `'5-hour'` (`codex-quota.ts`, `codexWindowLabel`); any other
    short window is `'N-minute'`, which is not a 5-hour window and stays.
  - Gemini: agy's `5h` bucket → `'5-hour'` (`agy-quota.ts`, `windowLabel`).
  - OpenCode: no quota of its own.
  One label for all three, so `shownGroups(account)` no longer takes the harness.
- Nothing else on the Overview reads the quota windows (`harnesses.ts` is the one reader;
  `machineReads.ts` reads only each quota's `state`), so there is no warning or summary to take out.
- A group left with no window is dropped (as #2364 did), so a Gemini group of only a 5-hour window
  leaves no empty named box; an account of only 5-hour windows shows sign-in, plan, account and
  time, no bar, no note.
- Tests that leaned on Codex's 5-hour window for other behaviour (a reset within a day, a reset
  since the reading) now use weekly windows; the fixtures' other Codex account and Gemini's second
  group gained a weekly window so their lines still show a share.
- Browser suite (`spec-2093-overview.test.ts`): Codex `12%`, Gemini `35%` and `12%`, 5 bars (was 8),
  and no `5-hour` label anywhere in the block.

## 2026-12-15 — checks and pictures

- The two changed test files: 89/89 pass. Against the old Claude-only filter, 10 of the new or
  changed tests fail, so they test this change. apps/web type check passes.
- `spec-2093-overview.test.ts` (the Machine Manager config, its own trial Towers on throwaway ports
  with scratch agent-farm and socket dirs): 6/6 pass, Codex `12%`, Gemini `35%` and `12%`, 5 bars.
- Pictures (`codev/reviews/air-2374/harnesses-390.png`, `harnesses-1280.png`): taken on that suite's
  usage Tower (stub figures) by a temporary spec, deleted after, not committed. The account address
  is masked. Every harness shows its weekly windows only; Gemini's two groups each keep a weekly bar.
- Whole suites, one at a time in the architect's slot: `porch done` checks (build, the
  `packages/codev` unit suite) pass; apps/web unit suite, run as
  `NODE_OPTIONS=--no-experimental-webstorage pnpm test` (Node 26's own `localStorage` global hides
  jsdom's on this Mac, as #2364 found): 118 files, 2271 passed, 1 skipped.

## 2026-12-15 — PR

- PR opened with the review in its body. CMAP skipped: a small, page-only change that widens an
  existing filter; the issue settles every question.

## 2026-12-15 — gate and merge

- PR #2378 on gate head `beb6f97`: all 11 CI checks passed on their first attempt (two waited about
  an hour for a free runner); `dashboard-e2e`, dispatched once on that head, passed.
- The owner approved the `pr` gate through the Attention page; the architect relayed it, and the
  approval is recorded with `porch approve`. Next: porch's final record, then the merge of exactly
  the head porch names once `codev check pr` is CLEAR on it.
