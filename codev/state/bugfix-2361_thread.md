# bugfix-2361 thread

Issue #2361: on the Work tab a builder at its `pr` gate has no row when the PR list was read but
does not hold its PR. Neighbour of #2315 (PR #2356, merged on this branch's base).

## 2026-12-15 — investigate

**Where the row is decided.** `buildItems` in
`packages/workspace-views/src/components/NeedsAttentionList.tsx`, the one list the dashboard
(desktop and phone) and the VS Code Work webview all render through `WorkView`.

- (A) PR rows: for each open PR in `pendingPRs`, the builders "linked" to it are those whose
  `issueId` equals the PR's `linkedIssue` (parsed by Tower from `Fixes #N` / `[Spec N]` /
  `[Bugfix #N]` / `[PIR N]` / tracker keys). Of those, the ones whose gate decides it
  (`gateDecides`: `prGatePr` equals the PR's number, or `prGatePr` is null/absent) make it a gated
  PR: a row aged from the gate when one of them is `prReady`, else no row (still in CMAP). A PR
  no builder decides is listed on its own terms (`REVIEW_REQUIRED`, aged from `createdAt`).
- (B) Gate rows: `if (b.prReady && prs !== null) continue;` (#2315's form of #927's
  no-stand-in rule). So once the list is read, a `prReady` builder never gets its own row,
  whether or not (A) emitted its PR's row.

**Root cause.** (B) skips a `prReady` builder on "the list was read", not on "the list holds its
PR". When the list is read but lacks the PR (pagination, stale cache, a PR not listed yet), (A)
emits nothing for it and (B) skips it: no row. The old #927 comment in (A) even says so ("nothing
is emitted here; the next refresh surfaces it").

**How a builder is matched to its PR.** By the issue link only, then filtered by `prGatePr`.
Two consequences besides the issue's case:
- A builder whose gate records PR N, where N's body/title links no issue or another one: (A)
  does not treat N as gated (lists it on its own terms if `REVIEW_REQUIRED`, aged from the PR's
  creation) and (B) skips the builder. With only (B) fixed it would get two rows for one PR,
  which the issue rules out. So the match must be the gate's PR by number when that is known.
- A builder with no issue (`issueId` null) never matches any PR: at the `pr` gate it had no row.

**No recorded PR number yet** (`prGatePr` null, or absent from an older Tower): matched to any
listed PR linked to its issue, as before PRs were tied to gates. No such PR in the list → today no
row; with the fix, its gate row.

**PR closed or merged.** Tower's `applyGatePrOverlay` judges the `pr` gate by the forge's state
of the gate's PR: merged (gate ended by the merge) or closed → the gate is not waiting,
`prReady` false, `blocked` moves to the next waiting gate or null. Such a builder is not
`prReady`; no PR row (the open list never holds a closed PR) and a gate row only for another
waiting gate. If the PR's state could not be read, the gate counts as waiting ("nothing is hidden
on missing evidence"): `prReady` true, PR absent from the open list → today no row; with the fix,
its gate row, matching the server's stance.

**Plan (one rule, extending #2315's).** One predicate, "this PR is the one the builder's `pr`
gate decides": `prGatePr` by number when known, else the PR linked to its issue. (A) uses it to
find a PR's deciding builders; (B) becomes `if (b.prReady && the list holds its PR) continue;`.
`prs === null` holds nothing, so #2315's case is the same rule. Nothing new on screen: the gate
row is #2315's (issue ref, title, `PR review`, unlinked). Size: ~20 lines of code plus tests.

The two #927-era tests that assert "PR absent ⇒ no row" for a builder at the `pr` gate (and
#2315's `buildItems([], …) → []`) assert the bug; they change to one gate row.

Reproduction: next, with deps installed, `buildItems([unrelatedPR], [builder at pr gate, its PR
#100 not listed])` → `[]` on this base.

**Reproduced** (throwaway vitest file, removed after): builder at the `pr` gate, `prGatePr` 100.
- List read, holding only an unrelated PR #7 → `[]`: no row. The bug.
- List unread (`null`) → `["gate-bugfix-42"]`: #2315's row.
- List holds #100 whose body links no issue → `pr-100` aged from the PR's creation, not the gate
  (treated as gateless); fixing (B) alone would add the builder's gate row beside it.

Deps: `pnpm install --offline --frozen-lockfile`; types and sdk built for vitest to resolve them.
Investigate done; next, the fix and the tests.

## 2026-12-15 — fix

Architect agreed the one predicate used by both parts; asked (1) the comment above (A) to say who
now keeps a merged PR off the list, with a test, and (2) at the gate, whether the forge state
behind `prReady` and the PR list can be read at different times, and for how long a just-merged PR
can show a gate row.

Commits: Fix (`gateDecides` = the builder's PR by `prGatePr` number, else issue link; (A) finds a
PR's builders with it; (B) skips a `prReady` builder only when `prs` holds its PR) and Test
(three #927-era cases and one #2315 assertion flipped to the gate row, a merged-PR case, six
#2361 cases, one WorkView case). Against the base component 10 fail, 58 pass; with the fix 68/68.
The merged case passes both ways, as it should: Tower already keeps that one off. Adjacent comment
in `overview.ts` (`derivePrReady`) said a stale `prReady` made the builder vanish: corrected.

**(1) Who keeps a merged PR off.** The open list never holds it, and Tower's gate overlay
(`applyGatePrOverlay`) ends the `pr` gate when the forge says its PR merged (or closed): `prReady`
false, `blocked` cleared or moved to the next waiting gate. So no PR row and no gate row.

**(2) Can `prReady` and the list disagree after a merge?** Within one overview build both come
from the same `pr-list` read: `resolvePrStates` asks the recently-merged list first, then the open
list just fetched, then its PR-state cache, then one `pr-view`. A PR the open list holds is
judged open from that list, so a stale open list gives the PR row, never a gate row. A gate row
for a just-merged PR needs the fresh open list to lack it while the recently-merged list (cached
up to `SEARCH_TTL_MS` = 10 min, not cleared by `invalidate()`) does not show it yet, and then:
- no cache entry (the usual case: a listed PR's `open` is never cached) → one `pr-view` now →
  `merged` → no row at all;
- an `open` answer held from an earlier `pr-view` (the PR had been outside the open list, the very
  case this issue is about; held up to `OPEN_PR_STATE_TTL_MS` = 1 h) → gate row until the
  recently-merged list is fetched again: **at most 10 minutes**;
- the `pr-view` failed → the gate counts as waiting, the card says "PR state not checked" →
  gate row, the failure held `LIST_TTL_MS` = 3 min, then read again.
And only for a merge made out of band: in porch's own flow the `pr` gate is approved before the
merge, so the builder is not `prReady` when its PR merges.

Next: build (porch check), then the browser look via a new peers e2e
(`bugfix-2361-pr-not-listed.test.ts`, the #2315 harness), 390 first.

## 2026-12-15 — browser look and the suite

Build passed. New peers e2e `bugfix-2361-pr-not-listed.test.ts` (fresh throwaway Tower via
`playwright.peers.config.ts`, own port and temp dirs, Machine Manager off; routes mocked: the PR
list read with one unrelated PR #57, one builder at the `pr` gate on PR #131, not listed). Phone
390 first, then 1280: "#31 Test 31 · PR review · 20m" listed once beside "#57 · PR review · 2h",
no read-error line. 2/2 (`--grep "Issue #2361"`). Pictures in `codev/reviews/bugfix-2361/`.
apps/web `WorkView.dashboard-host` + `App.workview-scroll`: 4/4.

Seen, not changed (as in #2315's picture): at 390 a row whose age is wider ("20m" vs "2h") wraps
the age to a second line (the phone media query's `flex-wrap` with the title held at 60%).

Whole suite: first start stopped on the architect's word (machine overloaded), one SIGTERM each
to my porch/npm/vitest tree, nothing left, no failure logged before the stop. Restarted after two
5-minute readings under 30: `porch done` build ✓ (50s), tests ✓ (12 min), first complete run.

Next: push, open the PR, CMAP (codex, claude), dashboard-e2e on the gate head.

## 2026-12-15 — PR and CMAP

PR #2368 open (recorded with porch). CMAP, first pass: codex APPROVE (high, no issues), claude
APPROVE (high, no issues; two minor notes).
- A builder with neither an issue nor a recorded PR number can get its gate row beside its own
  PR's row (nothing ties the two). Narrow; before, it had no row. Not changed; named at the gate.
- A builder not yet `prReady` whose `prGatePr` names a listed PR that links no issue: that PR's
  row now waits for the gate, as a linked one always did (#927). Added to the PR body; no change.

Next: `porch done` (requests the `pr` gate, pushes this), dashboard-e2e on the gate head, then
the gate report to the architect with the checks on that head.

## 2026-12-15 — at the pr gate

Gate requested; gate head `9b8186f9f`. Checks on it, first run, all green: Tests (Unit, Tower
Integration, CLI Integration, Web Terminal Browser, Artifact-Canvas Browser, Package Install,
Tunnel), CLI Tests (macOS, Ubuntu), push-kind. dashboard-e2e dispatched once on the gate head:
run 49608663773, success, attempt 1 (peers step 57 passed, #2315's run had 55: the two #2361
cases ran).

Gate report sent to the architect (PRFT, the 390 picture, not checked, the merged-PR window: at
most 10 minutes, only for an out-of-band merge of a PR Tower had read by `pr-view` as open).
Waiting for the human's word; nothing runs from my folder.

## 2026-12-15 — approved

The owner approved PR #2368 at 19:03 UTC (relayed by the architect); `porch approve` run. Next:
porch's final record, then the merge of the head it names once `codev check pr` is CLEAR.
