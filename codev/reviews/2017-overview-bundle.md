# Review: One forge call per workspace for the Tower overview

Spec: [codev/specs/2017-overview-bundle.md](../specs/2017-overview-bundle.md), approved 2026-11-29
at 857bb4260. Plan: [codev/plans/2017-overview-bundle.md](../plans/2017-overview-bundle.md),
approved 2026-11-29 at 3c84cbc34. Issue #2017. #1647 asks for the same change; its closure is left
to the architect.

## Summary

Tower's overview used to make four forge calls per watched workspace per refresh: `pr-list`,
`issue-list`, `recently-closed` and `recently-merged`. On a GitHub workspace it now makes one, a
new `overview-bundle` concept. Its GitHub script answers all four sections from a single
`gh api graphql` request.

| Per watched GitHub workspace | Before (four calls) | After (bundle) |
|---|---|---|
| `gh` GraphQL calls per hour, steady / ceiling | 52 / 132 | 20 / 60 |
| `gh` REST calls per hour (identity) | 1 | 1 |
| GraphQL points per hour, steady (≤100 / >100 open issues) | 72 / 112 | 60 / 100 |

Calls fall by 62 %; GraphQL points by 11–17 %.

The other presets (gitlab, gitea, linear, jira) disable the concept, so their overview makes the
same four calls as before. So does a project that overrides or disables any of the four. A
project can supply its own bundle on any provider. Everything goes through the existing #1645
spend controls: negative cache with escalating backoff, per-budget suspension, single-flight and
debounced invalidation.

`codev doctor` now prints one informational line with the path a workspace takes and the
overview's projected calls per hour per budget. The projection is computed from the same
constants the cache uses (`agent-farm/servers/overview-budget.ts`).

**What changes for a user.**
- **Backlog above 200 open issues.** The backlog shows the newest 100 and the oldest 100 open
  issues instead of the newest 200 (Decision 1, as approved). Up to 200, it is unchanged.
- **The 24 h windows.** Closed and merged now hold up to 100 items each instead of 1,000.
- **Latency.** The dispatching poll is about 0.7–1.3 s slower per refresh (one heavier request
  instead of four in parallel). See *Things to look at*.

## Spec Compliance

| Success criterion | Evidence |
|---|---|
| One forge command per refresh on a default GitHub workspace; identity keeps its 1 h schedule | `spec-2017-overview-bundle-path.test.ts` "one bundle per refresh" |
| 40 rate-limited polls → one bundle + one identity call, then zero until the suspension lifts (real cache, forge layer and script; fake `gh`) | `bugfix-1645-gh-quota.test.ts` bundle-path test (deltas: +1 graphql, +1 user; +1 after 15 min) |
| 20/h steady; ≤ 1 + 5 over 300 s under churn; A never suppresses B | bundle-path suite: "one simulated hour … 20 bundles", "sustained invalidation" (A = 6, B = 3) |
| Mapped output equals the four contracts (reviewers, `reviewDecision`, dedupe, 24 h) | `spec-2017-overview-bundle-script.test.ts` (fake `gh`, real jq); the equivalence test runs the same data through both paths: `pendingPRs`, `backlog` and `recentlyClosed` match |
| Adaptive oldest slice (first fetch, ≤100 → omit, >100 → include) | bundle-path suite, "adaptive oldest-issue slice" (also: a failure keeps the count; per-workspace) |
| gitlab/gitea/linear/jira take four calls, and the GitHub script never runs | `forge.test.ts` preset matrix, `resolveOverviewPath` table, path-selection tests through `getOverview` with real configs |
| `overview-bundle: null`, constituent override or disable → four calls; explicit bundle → bundle | same tables (including gitlab + explicit bundle → bundle) |
| A failed bundle is one cached failure with the escalating window; every non-contract output fails; all four sections unavailable; no four-call retry; a rate limit suspends `gh` | `spec-2017-overview-bundle-parse.test.ts` (each violation), the fetch test, and the bundle-path "outside the contract" and "rate-limited" tests |
| Every #1645 invariant holds on both paths, each pinned by a test that fails without its guard; the existing suite stays on four calls | The existing suites are pinned (the `afterEach` asserts zero bundle calls). **13 guards revert-checked in 14 runs** (11 in Phase 3, two new ones after review, and one re-run), each failing with its guard removed (below) |
| `projectHourlyForgeCalls`: bundle 20/60 + REST 1/1; four-call 52/132 + 1/1; a disabled constituent drops out | `spec-2017-overview-budget.test.ts` (also Linear gh 26/66 and linear 27/67; see Deviations) |
| Doctor: the concept in the table; the path, reason and projection printed; never a warning | `doctor.test.ts` "overview spend line (#2017)" (including a revert-check: a bare `warnings++` beside the line fails it). The built `codev doctor` was run on this repo (`✓ overview-bundle  default  gh`; `○ overview  bundle path (overview-bundle) · per watched workspace: gh 20–60/h, gh REST 1–1/h`) and on a temp gitlab repo (`○ overview-bundle  disabled`; `○ overview  four-call path, 4 concepts (overview-bundle not implemented by provider gitlab) · per watched workspace: glab 53–133/h`). None of either run's warnings came from the forge section's new lines |
| Docs: forge.md, both skill twins, arch.md list | `codev/resources/commands/forge.md` "Tower Overview"; `.claude`/`.codex` `skills/forge/SKILL.md` (byte-identical); `arch.md` |
| Real GitHub check, with results recorded | Live checks 1 and 2 (below) |
| Build and unit suite | Each phase: build OK and the full suite green. The final run is in *Test Results* |

### Live checks (real GitHub, `cluesmith/codev`, 2026-11-29)

These print counts and verdicts only, never titles or bodies (the architect's base-only rule).

**Part 1, the script.**

| Run | Wall-clock | Contract | prs | issues | openIssueCount | closed | merged |
|---|---|---|---|---|---|---|---|
| bundle, oldest slice | 2,045 ms | valid | 4 | 200 (unique, newest-first) | 432 | 5 | 4 |
| bundle, no oldest slice | 1,257 ms | valid | 4 | 100 | 432 | 5 | 4 |
| `pr-list.sh` / `issue-list.sh` / `recently-closed.sh` / `recently-merged.sh` | 790 / 1,984 / 731 / 701 ms | — | 4 | 200 | — | 5 | 4 |

The bundle is about level with the slowest of the four (issue-list, 1,984 ms), and far inside
the 30 s command timeout.

**Part 2, `getOverview`.** Two throwaway git directories with this repo's `origin`, one on each
path, run 4–5 s apart in both orders, never through a Tower:
- `pendingPRs` (4) and `recentlyClosed` (5) are equal.
- The backlog's 100 shared items are identical and in the same order. The bundle's other 100
  are all older than the oldest the four-call path shows: the documented >200 difference.
- The backlog counts are 200 vs 199. One open PR links an issue that sits in the 101st–200th
  range, so the four-call path hides it and the bundle never fetches it.
- Wall-clock: bundle first, 2,892 / 1,611 ms; four-call first, 2,493 / 1,781 ms (bundle /
  four-call).

### Revert-checks

Each was run on a clean, pushed tree, with the file restored from HEAD and the tree verified
clean after every check. Every guard is pinned: each removal fails at least one test.
- the bundle single-flight;
- the invalidation debounce;
- the REST budget split;
- the suspension check;
- "invalidation never clears a failure";
- the validation gate;
- the adaptive-slice condition;
- the path decision;
- the contract-failure text;
- the four-call pin in the #1645 suite;
- the script's `# forge-executable: gh` line;
- after review, two new guards: the slice-count guard (`outcome.data !== null`) weakened to `?? 0`, and a bare `warnings++` beside the doctor line;
- after review, one re-run: the contract-failure text, once its wording changed.

## Deviations from Plan

1. **Linear's projection is `linear` 27/67, not spec scenario 12's 26/66.** The plan flagged this
   and the human approved the plan with it. Linear's identity script runs `curl`, which keys to
   the provider budget, and the spec's success criterion counts every overview call per budget.
   The projection test carries the reason in a comment.
2. **The Windows launcher test's concept list moved to Phase 2, then became derived.** That test
   executes each concept's GitHub script, and a script that does not exist yet runs as `sh -c`.
   The plan's claim that nothing reads the script before Phase 2 was wrong. The list now comes
   from `getKnownConcepts()`, so a new concept cannot be missed.
3. **The contract-failure text includes the validator's reason**, for example
   `overview-bundle output does not match its contract: issues[3].number is not a number — PRs
   unavailable`. The plan had a generic line. The reason is a JSON path and a fixed phrase, never
   payload text, and it lets an adopter fix their own bundle script from the dashboard (a Phase 3
   review note).
4. **The four-call test in `bugfix-1645-gh-quota.test.ts` now counts by delta.** The plan had
   left its absolute counts untouched. Both tests now share the gh log safely in any order.
5. **The linear and jira "hybrid model guard" tests** list `overview-bundle` among the disabled
   concepts, with the reason.

## Consultation Feedback

Two lanes ran each round: Codex (`gpt-5.6-sol`) and Claude. Gemini was not used.

- **Specify.**
  - Round 1: codex REQUEST_CHANGES, claude REQUEST_CHANGES. The rounds added the contract block,
    both inputs, presets, the rates/test split, the cost arithmetic, the test migration, the
    24 h truncation risk, and the plain >200 statement.
  - Round 2: codex APPROVE, claude REQUEST_CHANGES (the live check, both currencies, Decision 4
    costing, identity per budget).
  - Round 3: codex APPROVE, claude COMMENT.
- **Plan.**
  - Round 1: codex REQUEST_CHANGES (item-level validation; the doctor call count), claude
    COMMENT (8 points; the 4-phase split).
  - Round 2: codex REQUEST_CHANGES (query syntax: the plan now carries the exact query,
    validated live), claude COMMENT.
  - Round 3: codex APPROVE, claude COMMENT (the recorded-afterEach pin, jq gate, search sort,
    doctor wording).
- **Phase 1:** codex COMMENT (stale forge.md passages, fixed), claude COMMENT (fetch test without
  a side file, `overviewPath` tests; declined: accepting `null` on optional fields. Fail fast is
  the owner's rule; the contract now says to omit, not null).
- **Phase 2:** codex APPROVE, claude APPROVE (hardening: the executable assertion, the 0755 mode,
  an empty-repo fixture, an explicit empty since).
- **Phase 3:** codex APPROVE, claude APPROVE (the reason in the error, the slice-count pin, deltas;
  the latency carried to Verify).
- **Phase 4:** codex APPROVE, claude APPROVE. Folded in from the claude review: rates printed to one decimal, a plain sort for budget keys, and a no-warning test that fails on a bare `warnings++` (revert-checked). The concept-table row from the live runs was added to the record.
- **PR, whole branch.**
  - Round 1: codex REQUEST_CHANGES, claude COMMENT, both about the record: the Windows run not
    yet recorded, the thread not committed, the Phase 1 id, the revert-check count. All fixed in
    5df6b7a28.
  - Round 2: codex APPROVE, claude APPROVE. Two of claude's non-blocking notes were fixed in
    place (typecheck and the four affected suites, 295 tests, green):
    - `invalidate()`'s comment now says the bundle path's 24 h windows refresh with the bundle;
    - the projection's concept list derives from `OVERVIEW_BUNDLE_CONSTITUENTS`.

    Declined: tightening the bundle validator to reject `mergedAt` on open PRs. It mirrors
    `PrListItem`, so both paths validate a PR the same way.

## Test Results

Final run on the finished branch (b5c12cb5f plus the docs in this commit), in `packages/codev`:
- `npm run build`: OK.
- `npm test -- --exclude='**/e2e/**'`: 487 files passed (14 skipped); **11,130 tests passed**, 116 skipped, 0 failed.

Each phase ran the build and the full suite once, as the architect asked for a machine at load
about 30:

| Phase | Full suite |
|---|---|
| 1 `bundle_concept` | 11,076 passed, 1 failed: Scenario 12b timed out at load ~65 and passed 34/34 when its file was rerun alone (see *Flaky Tests*) |
| 2 `github_bundle_script` | 11,086 passed, 0 failed |
| 3 `bundle_cache_path` | 11,112 passed, 0 failed |
| 4 `budget_projection_doctor` | 11,129 passed, 0 failed |

**Windows.** The on-demand workflow with suites ran on this branch:
[run 46293812468](https://github.com/cluesmith/codev/actions/runs/46293812468), all green.
- Jobs: unit tests (11m25s), CLI tests, install verification, and the windows-latest and
  windows-11-arm probes. The install guard and targeted jobs were not requested.
- In its unit job, every new or changed suite ran and passed:
  - `spec-2017-overview-bundle-path` (26);
  - `spec-2017-overview-bundle-parse` (25);
  - `spec-2017-overview-bundle-fetch` (8; its `sh` stubs run there);
  - `spec-2017-overview-budget` (10);
  - `forge-windows-launcher` (14, now including `overview-bundle`);
  - `bugfix-1645-gh-quota` (3, including the bundle path through the shipped script).
- `spec-2017-overview-bundle-script` (7) skips on win32 by design, as Spec 1951's script suites
  do: it needs a POSIX shell and `jq`.

## Architecture Updates

- Routed: cold. In `codev/resources/arch.md`, the forge concept list is now the full 21: it was
  "18" and missing `commit-checks`/`workflow-runs` (Spec 1951). It also gains a paragraph on the
  overview's two paths, the bundle contract's fail-fast validation, and `overview-budget.ts` as
  the one home of the overview's refresh timings and spend projection.
- Hot: no change. `arch-critical.md` is at its cap, and this is a subsystem detail, not a
  system-shape fact.

## Lessons Learned Updates

- Routed: cold, Testing. A test clock pinned to a fixed epoch silently empties any data that
  passes through a real-clock filter, here the 24 h window applied by the contract validator.
  Base the clock on `Date.now()` when a real-time filter sits on the path.
- Routed: cold, Testing. Design a guard test so that only the guard under test can block the
  outcome. A revert-check found that the "invalidate() keeps a cached failure" test polled inside
  the 60 s debounce, so the debounce alone kept it green: it could not catch the guard's removal.
- Routed: cold, Process. A builder's thread-log timestamps must come from `date -u`, never from
  an estimate. Guessed times in this project's log led to a false statement to the architect
  (that their review predated a revision); it was corrected from commit times.
- Hot: no change. `lessons-critical.md` is at its cap, and these are refinements of existing
  entries ("tests pass is not it works", "verify claims against the file").

## Things to Look At During PR Review

- **Latency.** The bundle's `getOverview` takes about 2.5–2.9 s against 1.6–1.8 s for the four
  calls. Only the poll that dispatches a refresh waits; others are served from cache, and
  single-flight joins concurrent pollers. That dispatching poll does exceed the dashboard's
  2.5 s poll interval, so the Verify-phase browser check should watch the Work view for it.
- **The >200 backlog** (Decision 1): this repo has 432 open issues, so its Work view will show
  issues #457–#1080 at the old end instead of the 101st–200th newest.
- **Blast radius.** A failed bundle makes all four sections unavailable for its failure window,
  where today a failure of a single call degrades only its own section.
  `"overview-bundle": null` switches a workspace back to four calls.

## How to Test Locally

- `cd packages/codev && npm run build && npm test -- --exclude='**/e2e/**'`.
- `node packages/codev/bin/codev.js doctor` in a GitHub workspace prints
  `○ overview  bundle path (overview-bundle) · per watched workspace: gh 20–60/h, gh REST 1–1/h`.
- `CODEV_SINCE_DATE=$(date -u -v-1d +%Y-%m-%dT%H:%M:%SZ) packages/codev/scripts/forge/github/overview-bundle.sh | jq '{prs: (.prs|length), issues: (.issues|length), openIssueCount}'`
  runs the bundle once (5 GraphQL points). The `date -v` form is macOS; on Linux use
  `date -u -d '1 day ago' +%Y-%m-%dT%H:%M:%SZ`.

## Flaky Tests

- `Scenario 12b: a commit-checks that never answers leaves checks not run within the time limit`
  (`packages/codev/src/commands/check/__tests__/check-pr-forge.test.ts`). It failed once in the
  Phase 1 full run, at load average ~65, with
  `could not read PR #7: pr-view timed out after 5s`. Rerun alone, it passed 34/34. It is
  unrelated to this change (`codev check`'s pr-view stub) and was left running. The architect has
  been told.
