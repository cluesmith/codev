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
