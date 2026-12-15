# bugfix-2315 thread

Issue #2315: the Work tab hides waiting builders and architects when the PR list cannot be read.

## 2026-12-15 — investigate

Branch base is current main (8b8b1887d); the WorkView read is the one on main tonight.

**Root cause.** `packages/workspace-views/src/components/WorkView.tsx`, section "Pull requests and
builders": `overview.errors.prs ? <p>{error}</p> : <NeedsAttentionList …/>`. The error branch
replaces the whole list, and the list also carries rows that never come from the forge: builders
at a porch gate (row kind B) and builders/architects at a prompt, a dialog, or dead (row kind C).

A second gap behind the first: a builder at the `pr` gate is `prReady`, and `buildItems` shows it
only as its PR's row (#927, no builder stand-in). With the PR list unread there is no PR row, so
that builder would still vanish once the list is shown. The server keeps such a gate waiting on
missing evidence ("nothing is hidden on missing evidence", `applyGatePrOverlay`), so the view
dropping it is the only loss.

`errors.prs` is also set for a workspace with the forge concept disabled
("forge concept disabled — PRs unavailable"), so such a workspace never saw waiting agents here.

**Surfaces.** The dashboard (desktop and phone layout via MobileLayout) and the VS Code Work
webview all render the one shared `WorkView`; one fix covers the three. The VS Code PR tree
(`apps/vscode/src/views/pull-requests.ts`) reads `errors.prs` only to skip pruning: not affected.

**Plan (architect's brief: least UI).** Error as one line above the list; the list always shown.
`NeedsAttentionList`/`buildItems` take `prs: null` for "not read": then a `prReady` builder gets
its gate row (no link), and the empty text says "No builders waiting" instead of claiming no
pull requests.

Next step: deps install (offline), run the repro tests in WorkView.test.tsx (expect fail), then
`porch done` investigate.

## 2026-12-15 — fix

Architect agreed the plan (all four points); the pr-gate builder's own row while PRs are unread is
the part that matters most.

Commits: Fix (WorkView + NeedsAttentionList, `prs: null` = unread) and Test (3 WorkView cases, 2
buildItems cases). Checked against the pre-fix components: 4 new tests fail, the #927 guard passes
both ways, as it should. With the fix: WorkView + NeedsAttentionList files 61/61.

Next step: build (porch check) and the browser look — trial Tower or Playwright with a routed
`/api/overview` carrying `errors.prs` and one waiting builder; screenshots at 390 then wide, into
the review folder. Whole `npm test` needs the architect's "go" first.
