# air-2364 thread — Overview: Claude's 5-hour window off the Harnesses block

## 2026-12-15 — implement

- The issue and the architect's brief agree: one Claude-only filter in
  `apps/web/src/machine/harnesses.ts` that both the bars and another account's line go through.
- Found how the window is named: Tower's Claude reader labels `five_hour` as `'5-hour'`
  (`claude-usage.ts`, `parseClaudeUsage`). The page has no shared constant for it, so the filter
  matches that label, for Claude only.
- Nothing else on the Overview reads the quota windows: `harnesses.ts` is the one reader;
  `machineReads.ts` reads only each quota's `state` (to re-read sooner while one is `reading`). So
  there is no warning or summary to take out.
- `shownGroups(harness, account)` drops the window and any group it leaves empty, so a Claude
  reading of only that window renders the head (sign-in, plan, account, as of) with no list, no
  group box and no note: the same shape as a quiet row, nothing in a warning tone.
- Side effect worth knowing: only Claude's null `five_hour` ever produced `usedPercent: null`, so the
  "no window open" text and the empty bar are now unreachable from Tower's current readers. Kept:
  the type still allows null, and the issue keeps the types and the read as they are.
- The reset-since unit test used Claude's 5-hour window; moved it to Codex's, which still shows.
- Dependencies installed with `pnpm install --offline` (the local store; nothing downloaded).

## 2026-12-15 — checks and pictures

- `spec-2093-overview.test.ts` (the Machine Manager config, its own trial Towers on throwaway ports
  with scratch agent-farm and socket dirs): 6/6 pass with Claude's windows now `58%`, `17%` and 8
  bars in the block, not 9.
- Pictures (`codev/reviews/air-2364/harnesses-390.png`, `harnesses-1280.png`): taken on that suite's
  usage Tower (stub figures) by a temporary spec, deleted after, not committed. The account address
  is masked. Claude shows weekly and weekly · Opus; Codex and Gemini keep their 5-hour bars. At
  390 px "weekly · Opus" wraps its reset under the bar, as it did before.
- apps/web's whole unit run on this Mac: 265 failures, none in this change. All are `localStorage`
  undefined: Node 26.15 here turns on its own experimental `localStorage` global, which hides
  jsdom's. With `NODE_OPTIONS=--no-experimental-webstorage` the same files pass; without it they
  fail, the base commit included. The two changed test files: 84/84.

## 2026-12-15 — gate and merge

- PR #2366 on head `39a1a92`: every CI check passed on its first attempt; `dashboard-e2e`,
  dispatched once on that head, passed. CMAP skipped (a small, page-only change).
- The owner approved the `pr` gate through the Attention page; the architect relayed it, and the
  approval is recorded with `porch approve`. Next: porch's final record, then the merge of exactly
  the head porch names once `codev check pr` is CLEAR on it.
