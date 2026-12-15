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
