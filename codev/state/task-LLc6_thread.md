# task-LLc6 — Spec 2017 (SPIR, no porch)

Issue #2017: collapse the four per-workspace overview forge calls into one GraphQL query.
Artifact name: `2017-overview-bundle`.

## Log (UTC)

- 2026-11-29T14:50Z — ENTER specify.
- 2026-11-29T14:57Z — Research done. The issue names `servers/overview-budget.ts` /
  `projectHourlyForgeCalls` and a doctor spend report; neither exists on main (the #1645
  rebuild dropped the doctor budget check). Measured on cluesmith/codev with
  `rateLimit(dryRun:true)`: today's four calls cost 1 + 2×2 + 1 + 1 = 7 GraphQL points per
  full refresh. A bundle with newest 100 + oldest 100 open issues costs 5; newest 100 only
  costs 3. codev has 434 open issues, and one GraphQL connection returns at most 100, so
  the 200-issue cap of `issue-list` cannot be kept in one request. `gh api graphql` fills
  `{owner}`/`{repo}` inside `-F` values and exits 1 on any GraphQL `errors`, partial data
  included. Sent the architect two questions (whether to build the projection module and the
  doctor line; the issue-list cap) and am waiting for the answers before drafting.
- 2026-11-29T14:58Z — Architect answers. (1) This project creates the overview-budget module
  (it owns the TTLs and `projectHourlyForgeCalls`) and doctor prints an informational line with
  no warning threshold. (2) The issue list uses the newest 100 + oldest 100 open issues via
  `first:`/`last:`. Both go into the spec as decisions with their alternatives, so the owner can
  overrule them at the gate. The spec must say plainly what changes above 200 open issues.
  #1647 (same title, still open) is the original issue. The ≤60 gh/h across 13 workspaces
  figure from #1645 was assigned to it; the spec records that figure as an open question.
