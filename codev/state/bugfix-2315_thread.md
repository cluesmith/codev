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

## 2026-12-15 — browser look

Build (`npm run build` in packages/codev, the porch check's command) passed.

New e2e `bugfix-2315-forge-error.test.ts` in the peers suite (fresh throwaway Tower, its own port
and temp state/socket/home dirs; routes mocked: a forge outage, PRs and issues unread, one builder
at the `pr` gate). Phone 390 first, then 1280: the PR error is one line above the list, and
"#31 Test 31 · PR review · 20m" is listed under it. Pictures in `codev/reviews/bugfix-2315/`.
The first run's file filter did not narrow, so the whole peers suite ran with it: 55/55. The
second run (`--grep "Issue #2315"`) ran only the two cases: 2/2. Nothing left running after.

Seen, not changed (before this fix too): at 390 the Builders table's title column truncates
("T…") and the row runs past the right edge.

Next step: ask the architect for a "go" on the whole `npm test` (porch's tests check), then
`porch done` fix, dispatch dashboard-e2e on the branch, open the PR, CMAP.

## 2026-12-15 — waiting for the suite slot

Architect: whole suite not yet (5-minute load 31, limit under 30); the slot is mine next, on their
"go". Nothing heavy meanwhile.

apps/web `WorkView.dashboard-host.test.tsx` fails 3/3 here, on the pre-fix components too:
`localStorage` is undefined under this Mac's Node 26, so the overview read fails before render.
Already tracked as #2006 (open); CI runs Node 22. Not touched here. `App.workview-scroll` 1/1.

Next step: on the architect's "go", `porch done bugfix-2315` (build + whole `npm test` in
packages/codev), then `porch next` for the PR phase.

## 2026-12-15 — PR

Whole suite on the architect's "go": `porch done` build ✓ (57s), tests ✓ (npm test in
packages/codev, 14 min), first run. Slot freed (told the architect).

PR #2356 opened, recorded with `porch done --pr`. CMAP (codex, claude) running.

Next step: read both verdicts, address any REQUEST_CHANGES, push; then dispatch dashboard-e2e on
the gate head, send the architect PRFT + pictures + checks, `porch done` (fires the `pr` gate), stop.

CMAP iter 1: codex APPROVE (no issues), claude APPROVE (minor, non-blocking):
- "No builders waiting" does not name architects — kept: the architect agreed the wording, and
  the old text did not name them either.
- The pre-existing #927 gap: a pr-gate builder whose PR is absent from a list that WAS read
  (pagination, cache miss) still has no row. Out of this fix's scope; changing the #927 rule is a
  design decision — raised with the architect at the gate, with an offer to file it.
- dashboard-e2e not yet run — dispatched on the gate head next.
No code change from CMAP. Codex warned the repo moved during its review: it was only my own
thread commit (one file), checked in the reflog. Lesson: no commits while a review runs.

Next step: `porch done` (gate-requested commit = the gate head), dispatch dashboard-e2e on it,
wait for it and the PR checks (first run), then send the architect PRFT + pictures + checks; stop.

## 2026-12-15 — at the gate, waiting on CI

Gate `pr` requested; gate head 55038642d. dashboard-e2e run 49543959233 dispatched on it (in
progress); PR checks: CLI Tests ×2 and push-kind ×2 pass, seven pending (runners backed up).
Architect (to all builders): push only when a step is complete; never re-run or re-dispatch.
This entry stays uncommitted until the next complete step, so the head does not move under CI.

Next step: when the watcher reports, send the architect the gate report (PRFT, pictures, not
checked, checks on 55038642d, first run). Then stop; no `porch approve` without the human's word.

Gate with the owner (architect: 11 checks + dashboard-e2e green on 55038642d, first run). The
#927 read-list gap from CMAP: the architect filed it as its own issue; not in this PR.

Next step: on the architect's relay of the owner's approval, `porch approve bugfix-2315 pr
--a-human-explicitly-approved-this`, commit this thread entry, push, `porch next` for the merge task.

## 2026-12-15 — restart notice

Saved for the Mac's restart. State: PR #2356, gate `pr` requested and with the owner; nothing
approved yet. Nothing running from this folder.

EXACT NEXT STEP after resume: read this file; wait. Do nothing until the architect relays the
owner's word on the `pr` gate (and one line from the architect before any whole suite). On that
word: `porch approve bugfix-2315 pr --a-human-explicitly-approved-this`, then `porch next` and
follow its merge task (`codev check pr 2356` CLEAR on the head it names; merge commit, never
squash, never --delete-branch).

## 2026-12-15 — approved; merge

The owner approved the `pr` gate (relayed by the architect, for PR #2356 on head 605eaf5c5).
Recorded with `porch approve bugfix-2315 pr --a-human-explicitly-approved-this`. No code after
the approval: only porch's record and this entry. Next: porch's final record and merge task;
merge once `codev check pr 2356` is CLEAR on the head it names (merge commit, never squash, no
--delete-branch). Last entry: nothing is recorded after the merge.
