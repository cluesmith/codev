# bugfix-2270 thread: Claude plan shown as "max" for an Ultra login

## Investigate (2026-12-13)

**Reproduced.** On a login on the Ultra plan, `claude auth status --json` (claude 2.1.346) reports
`subscriptionType: max`, `planTier: max_20x`. Codev reads only `subscriptionType`, so the machine
page shows "Max" (it capitalises the raw value) and consult's `[CLAUDE] auth:` line says `(max)`.

**What each source carries** (field names and plan values only):

| Source | Plan fields |
|---|---|
| `claude auth status --json` | `subscriptionType: max`, `planTier: max_20x` |
| credentials file `claudeAiOauth` (the usage reader's source) | `subscriptionType: max`, `rateLimitTier: default_claude_max_20x`; no `planTier` |
| the CLI's account cache, `oauthAccount` | `planDisplayName: Ultra`, `organizationType: claude_max`, `organizationRateLimitTier: default_claude_max_20x` |

The CLI's code is shipped as bytecode, so how it derives `planTier` cannot be read; its string table
holds the rate tiers `default_claude_max_5x`, `default_claude_max_20x`, `default_claude_zero`.
`planTier` is evidently `rateLimitTier` without `default_claude_`.

**Anthropic's names today:** claude.com/pricing lists Free, Pro, Max ($100, 5x Pro), Ultra ($200),
Team, Enterprise. The help article "What is the Ultra plan?" says "The Max 20x plan is now called the
Ultra plan. Existing Max 20x subscribers move to Ultra automatically, with no price change."

**Root cause:** the raw `subscriptionType` is the plan everywhere:
`lib/harness-checks.ts` (`plan: status.subscriptionType`), `servers/quota/claude-usage.ts`
(`parseCredential`), `lib/claude-cli.ts` (`describeClaudeAuth`). `subscriptionType` is `max` for
both Max and Ultra, so it cannot tell them apart. `codev doctor` and `afx machine` show no plan at
all today; the issue's acceptance needs them to.

**Scope:** fits BUGFIX. Sent the values and proposed names to the architect before building the
mapping, as asked; waiting for the word. Asked too whether to prefer `planDisplayName` from the
CLI's cache (Anthropic's own word) over a table.

**Architect's word (03:07Z):** go with the table. Do not read the CLI's cache file (undocumented, not
ours to depend on). A `planTier` the table does not know falls through to the `subscriptionType`
name; `max` with no known tier stays `max` as reported (pin both with tests). Doctor's Claude row and
`afx machine`'s claude line each gain the plan, one word. Cite the help article in the PR.

## Fix (2026-12-13)

- `lib/claude-plan.ts`: `claudePlanName({ subscriptionType, planTier })`, the one naming function. Known
  `max` tiers: `max_20x` → Ultra, `max_5x` → Max. Other subscriptions: `pro` → Pro, `team` → Team,
  `enterprise` → Enterprise. Anything else as reported. The table is keyed by the pair, so a `team`
  login reporting some tier is still Team.
- The usage reader's credentials carry `rateLimitTier`, not `planTier`: `planTierFromRateLimitTier`
  maps only `default_claude_max_20x` / `default_claude_max_5x`, then the same function. Both readers
  name the same login alike (pinned by a test).
- Readers: the harness check's `plan` (machine page, `afx machine`), consult's `[CLAUDE] auth:` line,
  `codev doctor`'s Claude row (`logged in (claude.ai) · Ultra`), `afx machine`'s claude line
  (`installed, signed in · Ultra`). The machine page no longer capitalises Claude's plan, because
  that would turn a raw `max` into "Max"; Codex's is still capitalised.
- Regression: with the six source files put back to base, 11 new or changed tests fail; with the fix,
  all pass.
- Real login, through the built code (only `claude --version` and `claude auth status`):
  the harness check gives `plan: "Ultra"`; `afx machine`'s line reads `claude    installed, signed in ·
  Ultra`; the auth line reads `claude.ai (Ultra) — stored claude login`. I didn't run the full
  `codev doctor`, because it also runs codex and agy.
- Local only: `MachineView.test.tsx` "mounts the view once…" fails on this Mac because Node 26
  leaves `localStorage` undefined (`reading 'getItem'`); CI runs Node 22. It doesn't touch my change.
- The first `porch done` for the fix phase: build ok; full suite 16854 passed, 1 failed:
  `skill-refresh.test.ts` "lists the current version of every shipped skill". Editing the consult
  skill's example changed its hash. I regenerated `shipped-skill-hashes.ts` and that test now
  passes. Re-running `porch done` waits for the architect's word: the machine's load is over 30
  and the Tower install is coming.
- The second `porch done` (load 25–29): 3 tests hit the 5 s timeout, all unrelated: two in
  `spec-1951-forge-read-concepts.test.ts`, one in `spec-2104-sign-in-gate.test.ts`. They pass alone
  and passed in the first run. I reported them to the architect as flaky and waited for the load to
  drop under 25. The third `porch done`: build ✓, tests ✓. Advanced to the PR phase.

## PR (2026-12-13)

- PR #2278 opened. Dashboard browser suite dispatched on the branch: run 49211374298.
- CMAP: codex APPROVE, claude APPROVE. Claude's minor points:
  1. a `planTier` with no `subscriptionType` showed the raw tier (and the usage reader could reach
     that with a derived `max_20x`): **fixed**, so no subscription means no plan, as before the fix;
  2. a non-string `planTier` fails the auth read: **kept**, because the other display fields are
     validated the same way and the project's rule is to fail fast;
  3. doctor puts the plan into `version`: **kept**, because the alternative changes
     `printStatus`'s signature.
- Trial merge of main (b5c0249a2) into head 1dafa7e9a, at the architect's ask: clean, and
  `skill-refresh.test.ts` passed 23/23 on the result. Aborted; nothing committed.
- **Gate:** the owner approved the `pr` gate (relayed by the architect, 05:30Z 14 December). I ran
  `porch approve`. I merge from porch's merge task once `codev check pr` reports CLEAR: a merge commit
  with `--admin`, because GitHub's review-required rule refuses porch's own merge (the architect's
  instruction), bound to the head porch names.
